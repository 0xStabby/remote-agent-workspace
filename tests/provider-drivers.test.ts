import { test, expect, vi, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  providerDriver,
  accountSchema,
  publishedOptions,
} from '../infrastructure/providers/index.js';
import { inspectCreatePlan, inspectResizePlan } from '../infrastructure/terraform/review.js';
const common = {
  instance: 'lab',
  queue: '/srv/raw',
  token: 'test-value-only',
  user: 'dev',
  publicKey: 'ssh-ed25519 AAAA',
};
const meta = { name: 'example', id: randomUUID(), created: 100 };
const prox = accountSchema.parse({
  ...common,
  provider: 'proxmox',
  endpoint: 'https://cluster.example.org',
  node: 'lab',
  storage: 'disks',
  snippets: 'files',
  image: 'files:iso/guest.img',
  bridge: 'vmbr2',
  dns: ['192.0.2.1'],
  vlan: 200,
  extraDisks: [80],
  minimum: 4,
  slots: { example: { vmid: 1234, address: '192.0.2.10/24', gateway: '192.0.2.1' } },
});
const cloud = accountSchema.parse({
  ...common,
  provider: 'vultr',
  source: '192.0.2.10',
  os: 2284,
  regions: ['yto'],
  plans: ['vc2-2c-4gb'],
});
const localJob = {
  ...meta,
  provider: 'proxmox' as const,
  cores: 6,
  memory: 12,
  disk: 60,
  onBoot: false,
};
const cloudJob = {
  ...meta,
  provider: 'vultr' as const,
  region: 'yto',
  plan: 'vc2-2c-4gb',
  monthly: 20,
};
afterEach(() => vi.unstubAllGlobals());
test('cluster inventory and resource policy gate a custom VM at plan and approval', async () => {
  const inventory = mockHost();
  const driver = providerDriver(prox);
  const definition = await driver.define(localJob, 'plan');
  expect(definition.allocations).toEqual(['vm:1234', 'ip:192.0.2.10']);
  expect(JSON.stringify(definition.files)).not.toContain(common.token);
  expect(JSON.parse(definition.files['terraform.tfvars.json']).guest).toMatchObject({
    cores: 6,
    memory: 12,
    disk: 60,
    on_boot: false,
    extra_disks: [80],
  });
  inventory['cluster/resources'] = [{ vmid: 1234, node: 'lab', type: 'qemu' }];

  await expect(driver.define(localJob, 'approve')).rejects.toThrow(/occupied/);
  await expect(driver.define({ ...localJob, name: 'unreserved' })).rejects.toThrow(/slot/);
  expect(() =>
    driver.verifyOutput(localJob, { resource_id: { value: '999' }, addresses: { value: [] } }),
  ).toThrow(/VM ID/);
});
test('new quotes bypass the web cache and reject changed region costs before apply', async () => {
  let monthly = 20,
    disk = 60,
    stocked = true,
    option = true,
    feeChanged = false;
  vi.stubGlobal('fetch', async (url: string) =>
    url.startsWith('https://docs.vultr.com/')
      ? new Response(
          '<meta name="description" content="' +
            (feeChanged
              ? 'new rate'
              : url.includes('backups')
                ? 'Enabling Automatic Backups adds 20% to a Vultr instance&#x27;s base hourly or monthly price, prorated by uptime.'
                : 'DDoS Protection adds 10 Gbps of mitigation to a Vultr Compute instance for $10 per month, enabled at deploy or later.') +
            '">',
        )
      : Response.json(
          url.includes('/availability')
            ? { available_plans: stocked ? [cloudJob.plan] : [] }
            : url.includes('/regions')
              ? {
                  regions: [
                    {
                      id: 'yto',
                      city: 'Toronto',
                      country: 'CA',
                      options: option ? ['ddos_protection'] : [],
                    },
                  ],
                }
              : {
                  plans: [
                    {
                      id: cloudJob.plan,
                      vcpu_count: 2,
                      ram: 4096,
                      disk,
                      monthly_cost: 10,
                      location_cost: { yto: { monthly_cost: monthly } },
                      locations: ['yto'],
                      deploy_ondemand: true,
                    },
                  ],
                },
        ),
  );
  const driver = providerDriver(cloud);
  const definition = await driver.define(cloudJob, 'plan');
  expect(definition.expected).toHaveLength(3);
  expect(
    definition.expected[1].matches({
      port: '22',
      protocol: 'tcp',
      ip_type: 'v4',
      subnet: '192.0.2.10',
      subnet_size: 0,
    }),
  ).toBe(false);
  expect((await driver.define(cloudJob, 'approve')).quote).toEqual(definition.quote);
  disk = 40;
  expect((await driver.define(cloudJob, 'approve')).quote).not.toEqual(definition.quote);
  const addons = providerDriver(
    accountSchema.parse({ ...cloud, backups: true, ddosProtection: true }),
  );
  expect((await addons.define(cloudJob, 'plan')).summary.join(' ')).toContain(
    'USD 34.00 per month',
  );
  feeChanged = true;
  await expect(addons.define(cloudJob, 'approve')).rejects.toThrow(/fee/);
  feeChanged = false;
  option = false;
  await expect(addons.define(cloudJob, 'approve')).rejects.toThrow(/DDoS/);
  stocked = false;
  await expect(driver.define(cloudJob, 'approve')).rejects.toThrow(/unavailable/);
  stocked = true;
  monthly++;
  await expect(driver.define(cloudJob, 'approve')).rejects.toThrow(/price/);
  await expect(driver.define({ ...cloudJob, region: 'sao' })).rejects.toThrow(/Unapproved/);
});
test.runIf(process.env.RAW_PROVIDER_FIXTURES)(
  'Terraform mock plans match both provider policies',
  async () => {
    for (const [config, job] of [
      [prox, localJob],
      [cloud, cloudJob],
    ] as const) {
      const driver = providerDriver(config);
      const def = await driver.define(job, 'recover');
      const events = readFileSync(
        join(process.env.RAW_PROVIDER_FIXTURES!, config.provider + '-test'),
        'utf8',
      )
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s));
      const changes = events.find((x) => x.test_plan).test_plan.resource_changes;
      const plan = {
        applyable: true,
        complete: true,
        errored: false,
        format_version: '1.2',
        terraform_version: '1.15.6',
        resource_changes: changes,
      };
      expect(inspectCreatePlan(plan, def.expected)).toHaveLength(def.expected.length);
      if (config.provider === 'proxmox') {
        const changed = events.filter((x) => x.test_plan)[1].test_plan.resource_changes;
        const next = await driver.define({ ...localJob, cores: 8, memory: 16 }, 'recover');
        const state = {
          version: 4,
          serial: 1,
          lineage: randomUUID(),
          resources: changed.map(
            (r: {
              name: string;
              type: string;
              provider_name: string;
              change: { before: unknown };
            }) => ({
              mode: 'managed',
              name: r.name,
              type: r.type,
              provider: 'provider["' + r.provider_name + '"]',
              instances: [{ attributes: r.change.before }],
            }),
          ),
        };
        const verify = (items: unknown) =>
          inspectResizePlan(
            { ...plan, resource_changes: items },
            state,
            def.expected,
            next.expected,
          );
        expect(verify(changed)).toEqual(['proxmox_virtual_environment_vm.guest']);
        for (const diff of [
          { actions: ['delete', 'create'] },
          { after_unknown: { disk: [{ size: true }] } },
          { actions: ['no-op'] },
        ]) {
          const altered = structuredClone(changed);
          Object.assign(
            altered.find((r: { type: string }) => r.type === 'proxmox_virtual_environment_vm')
              .change,
            diff,
          );
          expect(() => verify(altered)).toThrow();
        }
        for (const diff of [
          { cpu: [{ type: 'other', cores: 6 }] },
          { memory: [{ dedicated: 12288, floating: 1 }] },
          { tags: ['different'] },
          { started: false },
          { network_device: [{ model: 'virtio', bridge: 'vmbr2', vlan_id: 202 }] },
        ]) {
          const altered = structuredClone(plan);
          Object.assign(
            altered.resource_changes.find(
              (x: { type: string }) => x.type === 'proxmox_virtual_environment_vm',
            ).change.after,
            diff,
          );
          expect(() => inspectCreatePlan(altered, def.expected)).toThrow();
        }
      }
      if (config.provider === 'vultr') {
        const extra = events.filter((x) => x.test_plan)[1].test_plan.resource_changes;
        const plus = await providerDriver({
          ...config,
          backups: true,
          ddosProtection: true,
        }).define(job, 'recover');
        const withExtras = { ...plan, resource_changes: extra };
        expect(inspectCreatePlan(withExtras, plus.expected)).toHaveLength(3);
        expect(() => inspectCreatePlan(withExtras, def.expected)).toThrow();
      }
    }
  },
);

function mockHost() {
  const gib = 1024 ** 3;
  const inventory: Record<string, unknown[]> = {
    nodes: [{ node: 'lab', status: 'online', maxcpu: 8, mem: 4 * gib, maxmem: 32 * gib }],
    'nodes/lab/storage': [
      { storage: 'files', enabled: 1, active: 1, avail: gib, content: 'iso,snippets' },
      {
        storage: 'disks',
        enabled: 1,
        active: 1,
        avail: 220 * gib,
        total: 500 * gib,
        content: 'images',
      },
    ],
    'nodes/lab/network': [{ iface: 'vmbr2', type: 'bridge', active: 1 }],
    'nodes/lab/storage/files/content': [{ volid: 'files:iso/guest.img' }],
    'cluster/resources': [],
  };
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json({
      data: new URL(url).pathname.endsWith('/config')
        ? (inventory[
            new URL(url).pathname.slice('/api2/json/'.length) + new URL(url).search
          ]?.[0] ?? {})
        : inventory[new URL(url).pathname.slice('/api2/json/'.length)],
    }),
  );
  return inventory;
}
test('approval rechecks physical headroom, all disks, node, bridge, snippets and image', async () => {
  const driver = providerDriver(prox);
  const inventory = mockHost();
  await driver.define(localJob, 'plan');
  for (const [path, patch, reason] of [
    ['nodes', { status: 'offline' }, /node/],
    ['nodes', { maxcpu: 5 }, /CPU/],
    ['nodes', { mem: 19 * 1024 ** 3 }, /memory/],
    ['nodes/lab/network', { active: 0 }, /Bridge/],
    ['nodes/lab/storage/files/content', { volid: 'files:iso/wrong.img' }, /image/],
    ['nodes/lab/storage', { content: 'iso' }, /Snippet/],
  ] as const) {
    const saved = inventory[path];
    inventory[path] = [{ ...(saved[0] as object), ...patch }, ...saved.slice(1)];
    await expect(driver.define(localJob, 'approve')).rejects.toThrow(reason);
    inventory[path] = saved;
  }
  for (const avail of [undefined, 12, 140, 165]) {
    inventory['nodes/lab/storage'][1] = {
      storage: 'disks',
      enabled: true,
      active: true,
      avail: avail && avail * 1024 ** 3,
      total: 500 * 1024 ** 3,
      content: 'images',
    };
    await expect(driver.define(localJob, 'approve')).rejects.toThrow(/storage/);
  }
  vi.stubGlobal('fetch', () => {
    throw new Error('must stay offline');
  });
  await expect(driver.define(localJob, 'recover')).resolves.toHaveProperty('files');
});
test('reserved slots reject duplicate IDs, IP aliases, network addresses and invalid gateways', () => {
  const first = { vmid: 101, address: '192.0.2.10/24', gateway: '192.0.2.1' };
  for (const second of [
    { vmid: 101, address: 'dhcp' },
    { vmid: 102, address: '192.0.2.10/25' },
    { vmid: 102, address: '192.0.2.1/24' },
    { vmid: 102, address: '192.0.2.0/24' },
    { vmid: 102, address: '192.0.2.255/24' },
    { vmid: 102, address: '192.0.2.11/24', gateway: '198.51.100.1' },
  ])
    expect(accountSchema.safeParse({ ...prox, slots: { first, second } }).success).toBe(false);
});
test('operator choices bind placement, guest template and reserved address through approval', async () => {
  mockHost();
  const settings = accountSchema.parse({
    ...prox,
    environment: { setup: 'echo operator-only' },
    layouts: [
      {
        id: 'web',
        label: 'Browser testing',
        template: 'web',
        node: 'lab',
        storage: 'disks',
        snippets: 'files',
        image: 'files:iso/guest.img',
        bridge: 'vmbr2',
        dns: ['192.0.2.1'],
        extraDisks: [24],
        minimum: 6,
        cpu: 'x86-64-v2',
        tags: ['web'],
      },
    ],
  });
  if (settings.provider !== 'proxmox') throw Error('wrong provider');
  const options = publishedOptions(settings)!;
  const safe = JSON.stringify(options);
  for (const secret of [
    common.token,
    common.publicKey,
    'operator-only',
    settings.endpoint,
    common.queue,
  ])
    expect(safe).not.toContain(secret);
  const driver = providerDriver(settings);
  const job = { ...localJob, layout: 'web', revision: options.revision };
  for (const bad of [
    localJob,
    { ...job, layout: 'unknown' },
    { ...job, revision: '0'.repeat(64) },
    { ...job, memory: 4 },
  ]) {
    await expect(driver.define(bad, 'plan')).rejects.toThrow(/configuration/);
  }
  const def = await driver.define(job, 'plan');
  const guest = JSON.parse(def.files['terraform.tfvars.json']).guest;
  expect(guest).toMatchObject({
    vlan: null,
    minimum: 6,
    cpu: 'x86-64-v2',
    extra_disks: [24],
    tags: ['web'],
    address: '192.0.2.10/24',
  });
  expect(def.summary).toContain('web environment');
  const changed = providerDriver({
    ...settings,
    layouts: settings.layouts!.map((l) => ({ ...l, vlan: 12 })),
  });
  await expect(changed.define(job, 'approve')).rejects.toThrow(/configuration/);
  const output = (ips: string[]) => ({
    resource_id: { value: '1234' },
    addresses: { value: [ips] },
  });
  expect(() => driver.verifyOutput(job, output(['192.0.2.11']))).toThrow(/reserved/);
  expect(driver.verifyOutput(job, output(['192.0.2.11', '192.0.2.10'])).address).toBe('192.0.2.10');
});
test('reject static IPv4 collisions on the node or in current and pending guest configurations', async () => {
  const inventory = mockHost();
  const driver = providerDriver(prox);
  for (const [type, key, current] of [
    ['qemu', 'ipconfig0', 0],
    ['lxc', 'net0', 1],
  ] as const) {
    inventory['cluster/resources'] = [{ type, node: 'other', vmid: 456 }];
    const path = 'nodes/other/' + type + '/456/config?current=' + current;
    inventory[path] = [{ [key]: 'name=eth0,ip=192.0.2.10/25,gw=192.0.2.1' }];
    await expect(driver.define(localJob, 'approve')).rejects.toThrow(/occupied/);
    inventory[path] = [{ [key]: 'ip=dhcp' }];
    await expect(driver.define(localJob, 'plan')).resolves.toHaveProperty('files');
  }
  inventory['nodes/lab/network'].push({ iface: 'vmbr3', type: 'bridge', cidr: '192.0.2.10/24' });
  await expect(driver.define(localJob, 'plan')).rejects.toThrow(/occupied/);
});
