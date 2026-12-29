import { isDeepStrictEqual as equal } from 'node:util';
import { offer } from '../../../server/offers.js';
import type { Request } from '../../manager/operations.js';
import type { ExpectedCreate } from '../../terraform/review.js';
import { awsOffers, type Amazon } from './catalogue.js';

export function awsReview(c: Amazon, job: Request, cloud_init: string, recover: boolean) {
  if (
    !('provider' in job) ||
    job.provider !== 'aws' ||
    job.region !== c.region ||
    job.disk !== c.disk ||
    !c.plans.includes(job.plan)
  )
    throw Error('Unapproved AWS option');
  if (Buffer.byteLength(cloud_init) > 16384) throw Error('EC2 user data exceeds the size limit');
  const { id, name } = job;
  const o = offer.strip().parse(job);
  const fresh = recover ? undefined : awsOffers(c);
  const index = fresh?.offers.findIndex((item) => equal(o, item)) ?? -1;
  if (fresh && index < 0) throw Error('AWS offer changed. Refresh options before approval');
  const { region, vpc, subnet, image, disk, source, account } = c;
  const guest = {
    name,
    request: id,
    region,
    plan: o.plan,
    image,
    source,
    cloud_init,
    key_name: c.keyName,
    vpc,
    subnet,
    disk,
    account,
  };
  const expected: ExpectedCreate[] = [];
  function check(type: string, matches: ExpectedCreate['matches']) {
    expected.push({
      type,
      address: type + '.guest',
      provider: 'registry.terraform.io/hashicorp/aws',
      matches,
    });
  }
  const rule = {
    description: null,
    ipv6_cidr_blocks: null,
    prefix_list_ids: null,
    security_groups: null,
    self: null,
  };
  check(
    'aws_security_group',
    (v) =>
      v.name === 'raw-' + id &&
      v.vpc_id === vpc &&
      equal(v.ingress, [
        { ...rule, protocol: 'tcp', from_port: 22, to_port: 22, cidr_blocks: [source + '/32'] },
      ]) &&
      equal(v.egress, [
        { ...rule, protocol: '-1', from_port: 0, to_port: 0, cidr_blocks: ['0.0.0.0/0'] },
      ]),
  );
  check(
    'aws_instance',
    (v) =>
      v.ami === image &&
      v.instance_type === o.plan &&
      v.subnet_id === subnet &&
      v.key_name === c.keyName &&
      v.user_data === cloud_init &&
      v.associate_public_ip_address === true &&
      v.monitoring === false &&
      v.iam_instance_profile == null &&
      equal(v.tags, { Name: name, raw: id }) &&
      equal(v.vpc_security_group_ids, [null]) &&
      [
        'ebs_block_device',
        'ephemeral_block_device',
        'network_interface',
        'primary_network_interface',
        'secondary_network_interface',
        'instance_market_options',
        'launch_template',
      ].every((k) => equal(v[k], [])) &&
      equal(v.metadata_options, [
        {
          http_endpoint: 'enabled',
          http_protocol_ipv6: null,
          http_tokens: 'required',
          http_put_response_hop_limit: 1,
          instance_metadata_tags: 'disabled',
        },
      ]) &&
      equal(v.root_block_device, [
        {
          volume_size: disk,
          volume_type: 'gp3',
          encrypted: true,
          delete_on_termination: true,
          tags: null,
        },
      ]),
  );
  return {
    guest,
    expected,
    quote: JSON.stringify(o),
    summary: [
      name,
      'AWS account ' + account,
      region,
      subnet,
      image,
      o.plan,
      'SSH from ' + source + '/32',
      ...(fresh
        ? [
            'AWS Price List API checked ' + new Date(fresh.checked).toISOString(),
            ...fresh.summaries[index],
          ]
        : []),
    ],
  };
}
