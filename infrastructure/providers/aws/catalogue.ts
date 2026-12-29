import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { readRegular } from '../../manager/storage.js';
import { offer } from '../../../server/offers.js';
import type { Configuration } from '../index.js';

export const awsFields = {
  provider: z.literal('aws'),
  account: z.string().regex(/^\d{12}$/),
  credentialsFile: z.string().startsWith('/'),
  source: z.ipv4().refine((ip) => ip !== '0.0.0.0'),
  region: z.string().regex(/^[a-z]{2}-[a-z]+-\d$/),
  vpc: z.string().regex(/^vpc-[0-9a-f]{17}$/),
  subnet: z.string().regex(/^subnet-[0-9a-f]{17}$/),
  image: z.string().regex(/^ami-[0-9a-f]{17}$/),
  keyName: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/),
  disk: z.number().int().min(16).max(2048),
  plans: z
    .array(z.string().regex(/^[a-z][a-z0-9-]+\.[a-z0-9]+$/))
    .min(1)
    .max(12)
    .refine((a) => new Set(a).size === a.length),
  scheduledShutdown: z.literal(false).optional(),
};
export type Amazon = Extract<Configuration, { provider: 'aws' }>;
export function awsEnv(c: Amazon) {
  readRegular(c.credentialsFile, true);
  return {
    AWS_SHARED_CREDENTIALS_FILE: c.credentialsFile,
    AWS_CONFIG_FILE: '/dev/null',
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_PROFILE: 'default',
    AWS_MAX_ATTEMPTS: '1',
  };
}
export function awsCommand(c: Amazon, service: string, command: string, args: string[]) {
  const proc = spawnSync(
    'aws',
    [
      service,
      command,
      ...args,
      '--region',
      service === 'pricing' ? 'us-east-1' : c.region,
      '--output',
      'json',
      '--no-cli-pager',
    ],
    {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 2 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: '/nonexistent', ...awsEnv(c) },
    },
  );
  if (proc.status !== 0 || proc.error) throw Error('AWS lookup failed');
  return JSON.parse(proc.stdout);
}
const dimension = z.object({
  unit: z.string(),
  beginRange: z.literal('0'),
  endRange: z.literal('Inf'),
  pricePerUnit: z.object({
    USD: z
      .string()
      .regex(/^\d+(\.\d+)?$/)
      .transform(Number)
      .pipe(z.number().positive()),
  }),
});
const product = z.object({
  product: z.object({ sku: z.string(), attributes: z.record(z.string(), z.string()) }),
  terms: z.object({
    OnDemand: z.record(z.string(), z.object({ priceDimensions: z.record(z.string(), dimension) })),
  }),
});
function one<T>(rows: T[]) {
  if (rows.length !== 1) throw Error('Missing or ambiguous AWS result');
  return rows[0];
}
const material = (s: string) => s.trim().split(/\s+/).slice(0, 2).join(' ');
export function awsOffers(c: Amazon, run = awsCommand) {
  const { region, instance, disk } = c;
  const checked = Date.now();
  const ec2 = (cmd: string, ...args: string[]) => run(c, 'ec2', cmd, args);
  function rate(service: string, unit: string, filters: Record<string, string>, usage?: string) {
    const fields = { regionCode: region, locationType: 'AWS Region', ...filters };
    const r = run(c, 'pricing', 'get-products', [
      '--service-code',
      service,
      '--filters',
      JSON.stringify(
        Object.entries(fields).map(([Field, Value]) => ({ Type: 'TERM_MATCH', Field, Value })),
      ),
    ]);
    const rows = z
      .array(z.string())
      .parse(r.PriceList)
      .map((s) => product.parse(JSON.parse(s)));
    const item = one(
      rows.filter(
        ({ product: p }) =>
          Object.entries(fields).every(([k, v]) => p.attributes[k] === v) &&
          (!usage || p.attributes.usagetype?.endsWith(usage)),
      ),
    );
    const d = one(Object.values(one(Object.values(item.terms.OnDemand)).priceDimensions));
    if (d.unit !== unit) throw Error('Unexpected AWS price unit');
    return { sku: item.product.sku, value: d.pricePerUnit.USD };
  }
  if (run(c, 'sts', 'get-caller-identity', []).Account !== c.account)
    throw Error('AWS account mismatch');
  const key = z
    .object({
      KeyPairs: z.tuple([
        z.object({ KeyName: z.literal(c.keyName), PublicKey: z.string(), KeyPairId: z.string() }),
      ]),
    })
    .parse(ec2('describe-key-pairs', '--key-names', c.keyName, '--include-public-key')).KeyPairs[0];
  if (material(key.PublicKey) !== material(c.publicKey)) throw Error('AWS SSH key mismatch');
  const subnet = z
    .object({
      Subnets: z.tuple([
        z.object({
          SubnetId: z.literal(c.subnet),
          VpcId: z.literal(c.vpc),
          State: z.literal('available'),
          AvailableIpAddressCount: z.number().positive(),
          AvailabilityZone: z.string(),
          AssignIpv6AddressOnCreation: z.literal(false),
        }),
      ]),
    })
    .parse(ec2('describe-subnets', '--subnet-ids', c.subnet)).Subnets[0];
  const image = z
    .object({
      Images: z.tuple([
        z.object({
          ImageId: z.literal(c.image),
          OwnerId: z.literal('099720109477'),
          Name: z
            .string()
            .regex(/^ubuntu\/images\/hvm-ssd-gp3\/ubuntu-noble-24\.04-amd64-server-\d+/),
          State: z.literal('available'),
          Architecture: z.literal('x86_64'),
          RootDeviceType: z.literal('ebs'),
          RootDeviceName: z.string(),
          BlockDeviceMappings: z.tuple([
            z.object({
              DeviceName: z.string(),
              Ebs: z.object({ VolumeSize: z.number().positive().max(disk) }),
            }),
          ]),
        }),
      ]),
    })
    .parse(ec2('describe-images', '--image-ids', c.image)).Images[0];
  if (image.RootDeviceName !== image.BlockDeviceMappings[0].DeviceName)
    throw Error('Unexpected AWS root disk');
  const ip = rate('AmazonVPC', 'Hrs', { group: 'VPCPublicIPv4Address' }, 'PublicIPv4:InUseAddress');
  const volume = rate('AmazonEC2', 'GB-Mo', { volumeApiName: 'gp3' }, 'VolumeUsage.gp3');
  const zone = subnet.AvailabilityZone;
  const offers = c.plans.map((plan) => {
    const types = ec2(
      'describe-instance-type-offerings',
      '--location-type',
      'availability-zone',
      '--filters',
      'Name=location,Values=' + zone,
      'Name=instance-type,Values=' + plan,
    );
    z.object({
      InstanceTypeOfferings: z.tuple([
        z.object({ Location: z.literal(zone), InstanceType: z.literal(plan) }),
      ]),
    }).parse(types);
    const detail = z
      .object({
        InstanceTypes: z.tuple([
          z.object({
            InstanceType: z.literal(plan),
            ProcessorInfo: z.object({
              SupportedArchitectures: z.array(z.string()).refine((a) => a.includes('x86_64')),
            }),
            VCpuInfo: z.object({ DefaultVCpus: z.number() }),
            MemoryInfo: z.object({ SizeInMiB: z.number() }),
            BareMetal: z.literal(false),
            BurstablePerformanceSupported: z.literal(false),
            InstanceStorageSupported: z.literal(false),
          }),
        ]),
      })
      .parse(ec2('describe-instance-types', '--instance-types', plan)).InstanceTypes[0];
    const compute = rate('AmazonEC2', 'Hrs', {
      instanceType: plan,
      operatingSystem: 'Linux',
      tenancy: 'Shared',
      preInstalledSw: 'NA',
      capacitystatus: 'Used',
      operation: 'RunInstances',
      licenseModel: 'No License required',
    });
    const monthly = (compute.value + ip.value) * 730 + volume.value * disk;
    const fields = {
      provider: 'aws',
      image: 'ubuntu-24.04-amd64',
      region,
      plan,
      currency: 'USD',
      cores: detail.VCpuInfo.DefaultVCpus,
      memory: detail.MemoryInfo.SizeInMiB / 1024,
      disk,
      monthly: Number(monthly.toFixed(6)),
      hourly: Number((monthly / 730).toFixed(9)),
    };
    const revision = createHash('sha256')
      .update(
        JSON.stringify({
          instance,
          fields,
          ip,
          volume,
          compute,
          zone,
          image: c.image,
          subnet: c.subnet,
          key: key.KeyPairId,
          account: c.account,
        }),
      )
      .digest('hex');
    const summary = [
      'EC2 USD ' + compute.value + '/hour',
      'Public IPv4 USD ' + ip.value + '/hour',
      'Encrypted gp3 USD ' + volume.value + '/GB-month × ' + disk + ' GB',
      'Estimated USD ' +
        fields.monthly +
        ' for 730 hours before tax and usage. Billing starts on creation. Retire through AWS.',
    ];
    return { option: offer.parse({ ...fields, revision }), summary };
  });
  return {
    instance,
    checked,
    offers: offers.map((item) => item.option),
    summaries: offers.map((item) => item.summary),
  };
}
