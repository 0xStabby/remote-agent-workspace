import { expect, test, vi, afterEach } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineRoutes } from '../server/machines.js';
import { accountSchema, providerDriver } from '../infrastructure/providers/index.js';
import { awsOffers, awsEnv } from '../infrastructure/providers/aws/catalogue.js';
import { awsReview } from '../infrastructure/providers/aws/review.js';
import { publishOffers } from '../infrastructure/providers/offers.js';
import { inspectCreatePlan } from '../infrastructure/terraform/review.js';
import { manager } from '../infrastructure/manager/operations.js';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function setup() {
  const queue = mkdtempSync(join(tmpdir(), 'raw-aws-'));
  dirs.push(queue);
  for (const sub of ['requests', 'status']) mkdirSync(join(queue, sub), { mode: 0o750 });
  const credentialsFile = join(queue, 'secret');
  writeFileSync(credentialsFile, 'fixture-only', { mode: 0o600 });
  const c = accountSchema.parse({
    provider: 'aws',
    instance: 'lab',
    user: 'dev',
    publicKey: 'ssh-ed25519 AAAA',
    credentialsFile,
    queue,
    region: 'us-east-1',
    account: '123456789012',
    vpc: 'vpc-0123456789abcdef0',
    subnet: 'subnet-0123456789abcdef0',
    keyName: 'dev',
    image: 'ami-0123456789abcdef0',
    source: '192.0.2.1',
    plans: ['m6i.large'],
    disk: 32,
  });
  if (c.provider !== 'aws') throw Error();
  const plan = c.plans[0],
    zone = c.region + 'a';
  const records = {
    'get-caller-identity': { Account: c.account },
    'describe-key-pairs': {
      KeyPairs: [{ KeyName: c.keyName, KeyPairId: 'key-1', PublicKey: c.publicKey }],
    },
    'describe-subnets': {
      Subnets: [
        {
          SubnetId: c.subnet,
          VpcId: c.vpc,
          State: 'available',
          AvailableIpAddressCount: 2,
          AvailabilityZone: zone,
          AssignIpv6AddressOnCreation: false,
        },
      ],
    },
    'describe-images': {
      Images: [
        {
          ImageId: c.image,
          OwnerId: '099720109477',
          Name: 'ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-20260101',
          Architecture: 'x86_64',
          State: 'available',
          RootDeviceType: 'ebs',
          RootDeviceName: '/dev/sda1',
          BlockDeviceMappings: [{ DeviceName: '/dev/sda1', Ebs: { VolumeSize: 8 } }],
        },
      ],
    },
    'describe-instance-type-offerings': {
      InstanceTypeOfferings: [{ Location: zone, InstanceType: plan }],
    },
    'describe-instance-types': {
      InstanceTypes: [
        {
          InstanceType: plan,
          ProcessorInfo: { SupportedArchitectures: ['x86_64'] },
          VCpuInfo: { DefaultVCpus: 2 },
          MemoryInfo: { SizeInMiB: 8192 },
          BareMetal: false,
          BurstablePerformanceSupported: false,
          InstanceStorageSupported: false,
        },
      ],
    },
  };
  const mock = (amount = '0.1') => {
    writeFileSync(
      join(queue, 'aws'),
      `#!${process.execPath}
const [service,op,...args]=process.argv.slice(2);
if(!process.env.AWS_SHARED_CREDENTIALS_FILE||process.env.AWS_EC2_METADATA_DISABLED!=='true')process.exit(2);
const records=${JSON.stringify(records)};
if(op!=='get-products'){console.log(JSON.stringify(records[op]));process.exit(0)}
const attributes=Object.fromEntries(JSON.parse(args[args.indexOf('--filters')+1]).map(f=>[f.Field,f.Value]));
if(attributes.instanceType&&attributes.capacitystatus!=='Used')process.exit(1)
const disk=!!attributes.volumeApiName,ip=!!attributes.group;
attributes.usagetype=disk?'EBS:VolumeUsage.gp3':ip?'PublicIPv4:InUseAddress':'BoxUsage:m6i.large';
const dimension={unit:disk?'GB-Mo':'Hrs',pricePerUnit:{USD:disk?'0.05':ip?'0.01':${JSON.stringify(amount)}},beginRange:'0',endRange:'Inf'};
console.log(JSON.stringify({PriceList:[JSON.stringify({product:{sku:attributes.usagetype,attributes},terms:{OnDemand:{one:{priceDimensions:{one:dimension}}}}})]}));`,
      { mode: 0o700 },
    );
  };
  mock();
  vi.stubEnv('PATH', queue + ':' + process.env.PATH);
  const job = {
    ...awsOffers(c).offers[0],
    id: '11111111-1111-4111-8111-111111111111',
    name: 'example',
    created: 10,
  };
  return { c, queue, job, mock, records };
}
test('AWS verifies ownership, stock, user data, key and credential file permissions', () => {
  const { c, job, records, mock } = setup();
  expect(job.monthly).toBeCloseTo(0.11 * 730 + 32 * 0.05);
  expect(() => awsReview(c, job, 'X'.repeat(16385), true)).toThrow(/size/);
  records['get-caller-identity'].Account = '000000000000';
  mock();
  expect(() => awsOffers(c)).toThrow(/account/);
  records['get-caller-identity'].Account = c.account;
  records['describe-key-pairs'].KeyPairs[0].PublicKey = 'different';
  mock();
  expect(() => awsOffers(c)).toThrow(/key mismatch/);
  records['describe-key-pairs'].KeyPairs[0].PublicKey = c.publicKey;
  records['describe-instance-type-offerings'].InstanceTypeOfferings = [];
  mock();
  expect(() => awsOffers(c)).toThrow();
  chmodSync(c.credentialsFile, 0o644);
  expect(() => awsEnv(c)).toThrow(/Unsafe/);
}, 15000);
test('EC2 queues a published offer, refuses pricing drift, then verifies registration with a fresh review', async () => {
  const { c, queue, mock, job } = setup();
  const data = await publishOffers(c);
  expect(JSON.stringify(data)).not.toContain(c.account);
  expect(JSON.stringify(data)).not.toContain(c.credentialsFile);
  writeFileSync(join(queue, 'status', 'offers.json'), JSON.stringify(data));
  const app = Fastify();
  machineRoutes(app, undefined, () => [], [
    { queue, id: c.instance, label: 'Amazon', provider: 'aws' },
  ]);
  try {
    const post = (monthly: number) =>
      app.inject({
        method: 'POST',
        url: '/api/machines',
        payload: { ...data.offers[0], name: job.name, instance: c.instance, monthly },
      });
    expect((await post(1)).statusCode).toBe(409);
    const response = await post(job.monthly);
    expect(response.statusCode).toBeLessThan(300);
    const { id } = response.json();
    const apply = vi.fn();
    const service = manager(join(queue, 'data'), c, providerDriver(c), () => ({
      prepare: () => ['aws_instance.guest'],
      inputs: () => ({ plan: Buffer.from('plan'), state: null }),
      inspect: () => [],
      apply,
      reconcile: vi.fn(),
      output: () => ({
        resource_id: { value: 'i-0123456789abcdef0' },
        addresses: { value: [['192.0.2.20']] },
      }),
    }));
    const review = await service.execute('plan', id);
    if (!('digest' in review)) throw Error();
    expect(review.summary.join(' ')).toContain('730 hours');
    mock('0.2');
    await expect(service.execute('approve', id, review.digest)).rejects.toThrow(/changed/);
    expect(apply).not.toHaveBeenCalled();
    mock();
    const fresh = await service.execute('plan', id);
    if (!('digest' in fresh)) throw Error();
    await service.execute('approve', id, fresh.digest);
    await service.register(
      id,
      async (_dir, guest, progress) => {
        expect(guest.inventory).toMatchObject({
          resourceId: 'i-0123456789abcdef0',
          address: '192.0.2.20',
        });
        progress('registered');
        return 'ready';
      },
      true,
    );
    expect((await app.inject('/api/machines')).json().requests[0]).toMatchObject({
      provider: 'aws',
      phase: 'ready',
      mobile: 'pending',
    });
    expect(apply).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
}, 30000);
test.runIf(process.env.RAW_PROVIDER_FIXTURES)(
  'AWS pinned Terraform policy rejects security group, metadata, disk and image drift',
  async () => {
    const { c, job } = setup();
    const d = await providerDriver(c).define(job, 'recover');
    const changes = JSON.parse(
      readFileSync(join(process.env.RAW_PROVIDER_FIXTURES!, 'aws-test'), 'utf8'),
    ).test_plan.resource_changes;
    const plan = {
      resource_changes: changes,
      applyable: true,
      complete: true,
      errored: false,
      format_version: '1.2',
      terraform_version: '1.15.6',
    };
    const host = changes.find((x: { type: string }) => x.type === 'aws_instance');
    host.change.after.user_data = JSON.parse(d.files['terraform.tfvars.json']).guest.cloud_init;
    expect(inspectCreatePlan(plan, d.expected)).toHaveLength(2);
    for (const [old, next] of [
      ['192.0.2.1/32', '0.0.0.0/0'],
      ['"required"', '"optional"'],
      ['"encrypted":true', '"encrypted":false'],
      [c.image, 'ami-other'],
    ]) {
      expect(() =>
        inspectCreatePlan(JSON.parse(JSON.stringify(plan).replace(old, next)), d.expected),
      ).toThrow();
    }
  },
  15000,
);
