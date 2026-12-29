import { resize } from '../infrastructure/manager/resize.js';
import { approvalDigest } from '../infrastructure/terraform/review.js';
import { checkpoint } from '../infrastructure/manager/checkpoints.js';
import { powerTarget } from '../infrastructure/providers/power.js';
import { journal } from '../infrastructure/manager/operations.js';
import { test, expect, vi, afterEach } from 'vitest';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { accountSchema, providerDriver } from '../infrastructure/providers/index.js';
import { power } from '../infrastructure/manager/power.js';
import { machineRoutes } from '../server/machines.js';
import { backup, restore } from '../infrastructure/manager/snapshot.js';
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(cloud = false) {
  const parent = mkdtempSync(join(tmpdir(), 'power-'));
  dirs.push(parent);
  const queue = join(parent, 'queue'),
    root = join(parent, 'private'),
    id = randomUUID(),
    dir = join(root, id);
  for (const folder of [join(queue, 'requests'), join(queue, 'status'), dir])
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  const name = 'demo',
    instance = 'lab',
    endpoint = 'https://lab.example.org',
    common = { name, id, created: 1 };
  const request = cloud
    ? { ...common, provider: 'vultr', region: 'yto', plan: 'vc2-2c-4gb', monthly: 20 }
    : { ...common, size: 'small' };
  const spec = { queue, instance, token: 'test-only', user: 'dev', publicKey: 'ssh-ed25519 AAAA' };
  const config = accountSchema.parse(
    cloud
      ? {
          ...spec,
          provider: 'vultr',
          regions: ['yto'],
          plans: ['vc2-2c-4gb'],
          os: 1,
          source: '192.0.2.1',
        }
      : {
          ...spec,
          provider: 'proxmox',
          node: 'lab',
          storage: 'store',
          image: 'files:iso/guest.img',
          snippets: 'files',
          bridge: 'vmbr1',
          dns: ['192.0.2.1'],
          slots: { demo: { vmid: 123, address: 'dhcp' } },
          endpoint,
        },
  );
  const resourceId = cloud ? randomUUID() : '123';
  const mac = '12:34:56:78:90:ab';
  const entry = {
    request,
    phase: 'ready',
    allocations: [],
    inventory: { resourceId, ...(cloud ? {} : { vmid: 123 }) },
    review: { digest: 'approved', expires: 1, summary: [] },
  };
  const guest = { name, net0: 'virtio=' + mac + ',bridge=vmbr1', digest: 'configuration' };
  const state = {
    version: 4,
    serial: 1,
    lineage: randomUUID(),
    resources: [
      {
        name: 'guest',
        mode: 'managed',
        type: cloud ? 'vultr_instance' : 'proxmox_virtual_environment_vm',
        provider:
          'provider["registry.terraform.io/' + (cloud ? 'vultr/vultr' : 'bpg/proxmox') + '"]',
        instances: [
          {
            attributes: cloud
              ? { id: resourceId, label: name, region: 'yto', plan: 'vc2-2c-4gb' }
              : {
                  id: resourceId,
                  name,
                  node_name: 'lab',
                  vm_id: 123,
                  network_device: [{ mac_address: mac }],
                },
          },
        ],
      },
    ],
  };
  const write = (path: string, obj: unknown) =>
    writeFileSync(path, JSON.stringify(obj), { mode: 0o600 });
  const save = () => {
    write(join(dir, 'journal.json'), entry);
    write(join(dir, 'terraform.tfstate'), state);
  };
  save();
  write(join(dir, 'terraform.tfvars.json'), { guest: { name, endpoint } });
  write(join(queue, 'requests', id + '.json'), request);
  write(join(queue, 'status', id + '.json'), { phase: 'ready' });
  const runtime = { state: 'running', pending: false, available: 10 * 1024 ** 3, fail: false };
  const posts: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error');
    const path = new URL(url).pathname;
    if (init.method === 'POST') {
      posts.push(path);
      if (runtime.fail) throw Error('lost response');
      return cloud
        ? new Response(null, { status: 204 })
        : Response.json({ data: 'UPID:lab:task:' });
    }
    if (cloud)
      return Response.json({
        instance: {
          id: resourceId,
          label: name,
          region: 'yto',
          plan: 'vc2-2c-4gb',
          power_status: runtime.state,
          status: 'active',
          server_status: 'ok',
          default_password: 'private',
        },
      });
    const data = path.endsWith('/snapshot')
      ? [{ name: 'current' }]
      : path.endsWith('/status/current')
        ? { name, vmid: 123, status: runtime.state, maxmem: 2147483648 }
        : path.endsWith('/pending')
          ? runtime.pending
            ? [{ pending: 0 }]
            : []
          : path.endsWith('/config')
            ? guest
            : path.endsWith('/storage/store/status')
              ? { active: 1, avail: runtime.available, total: 100 * 1024 ** 3 }
              : { memory: { available: runtime.available } };
    return Response.json({ data });
  });
  const app = Fastify();
  machineRoutes(app, undefined, () => [], [
    { id: instance, label: 'Lab', queue, provider: config.provider },
  ]);
  const list = async () => (await app.inject('/api/machines')).json().requests[0].power;
  const post = async (action: string, patch: object = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/machines/power',
      payload: { action, id, instance, revision: (await list())?.revision, ...patch },
    });
  const run = (
    command: string,
    confirm: () => Promise<void> = async () => {},
    unchanged = () => true,
  ) => power(root, config, id, command, confirm, unchanged);
  return {
    id,
    run,
    post,
    list,
    posts,
    app,
    guest,
    runtime,
    save,
    entry,
    state,
    config,
    root,
    parent,
    resourceId,
  };
}
for (const cloud of [true, false])
  test(
    'operator-reviewed transitions, replay protection and reconciliation on ' +
      (cloud ? 'Vultr' : 'Proxmox'),
    async () => {
      const f = fixture(cloud);
      try {
        expect(await f.list()).toBeUndefined();
        await f.run('power-sync');
        expect((await f.list()).actions).toEqual(['stop', 'restart']);
        expect((await f.post('start')).statusCode).toBe(409);
        expect((await f.post('destroy')).statusCode).toBe(400);
        expect((await f.post('stop', { instance: 'other' })).statusCode).toBe(403);
        expect((await f.post('stop', { target: 'unexpected' })).statusCode).toBe(400);
        const revision = (await f.list()).revision;
        expect((await f.post('stop')).statusCode).toBe(202);
        expect((await f.post('restart')).statusCode).toBe(409);
        expect(f.posts).toHaveLength(0);
        await expect(
          f.run('power-review', async () => {
            throw Error('cancelled');
          }),
        ).rejects.toThrow('cancelled');
        await expect(
          f.run(
            'power-review',
            async () => {},
            () => false,
          ),
        ).rejects.toThrow('changed');
        expect(f.posts).toHaveLength(0);
        await f.run('power-review');
        expect(f.posts).toEqual([
          cloud
            ? '/v2/instances/' + f.resourceId + '/halt'
            : '/api2/json/nodes/lab/qemu/123/status/shutdown',
        ]);
        expect((await f.list()).phase).toBe('check');
        await expect(f.run('power-review')).rejects.toThrow(/resolve/);
        await expect(f.run('power-resolve')).rejects.toThrow(/not confirmed/);
        f.runtime.state = 'stopped';
        await f.run('power-resolve');
        expect((await f.list()).actions).toEqual(['start']);
        expect((await f.post('start', { revision })).statusCode).toBe(409);
        expect((await f.post('start')).statusCode).toBe(202);
        await f.run('power-review');
        expect(f.posts[1]).toMatch(/\/start$/);
        f.runtime.state = 'running';
        await f.run('power-resolve');
        expect((await f.post('restart')).statusCode).toBe(202);
        f.runtime.fail = true;
        await expect(f.run('power-review')).rejects.toThrow('lost response');
        await expect(f.run('power-sync')).rejects.toThrow(/resolve/);
        await f.run('power-failed');
        expect((await f.list()).phase).toBe('declined');
        expect(f.posts[2]).toMatch(/\/reboot$/);
        expect(f.posts).toHaveLength(3);
        expect(JSON.stringify(await f.list())).not.toContain('private');
      } finally {
        await f.app.close();
      }
    },
  );
test('refuse stale or unsafe guest identities, capacity, pending configuration and mutated state', async () => {
  const f = fixture();
  try {
    f.runtime.available = 1;
    await f.run('power-sync');
    expect((await f.list()).actions).toEqual(['stop']);
    f.runtime.available = 10 * 1024 ** 3;
    await f.run('power-sync');
    await f.post('restart');
    await expect(
      f.run('power-review', async () => {
        f.guest.digest = 'changed';
      }),
    ).rejects.toThrow(/changed/);
    await f.run('power-decline');
    expect((await f.list()).phase).toBe('declined');
    f.runtime.pending = true;
    await expect(f.run('power-sync')).rejects.toThrow(/pending/);
    f.runtime.pending = false;
    await f.post('stop');
    f.state.serial++;
    f.save();
    await expect(f.run('power-review')).rejects.toThrow(/Stale/);
    f.guest.net0 = 'virtio=02:00:00:00:00:01';
    await expect(f.run('power-sync')).rejects.toThrow(/identity/);
    f.entry.phase = 'enroll';
    f.save();
    await expect(f.run('power-review')).rejects.toThrow(/registered/);
    expect(f.posts).toHaveLength(0);
  } finally {
    await f.app.close();
  }
});
test('restoring a backup never reauthorizes a queued operation', async () => {
  const f = fixture();
  try {
    await f.run('power-sync');
    await f.post('stop');
    const dest = join(f.parent, 'snapshot'),
      target = join(f.parent, 'restored');
    await backup(f.root, f.config, dest);
    mkdirSync(target, { mode: 0o700 });
    await restore(target, f.config, dest);
    await expect(
      power(
        target,
        f.config,
        f.id,
        'power-review',
        async () => {},
        () => true,
      ),
    ).rejects.toThrow(/No queued/);
    expect(f.posts).toHaveLength(0);
    expect(JSON.parse(readFileSync(join(target, f.id, 'power.json'), 'utf8')).view.actions).toEqual(
      [],
    );
  } finally {
    await f.app.close();
  }
});

function scheduled(cloud = false) {
  const f = fixture(cloud);
  const t = Math.floor(Date.now() / 1000) * 1000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(t);
  const stopAt = t + 3600000;
  const timer = {
    revision: undefined as string | undefined,
    arm: vi.fn((_id: string, key: string) => {
      timer.revision = key;
    }),
    cancel: vi.fn(),
  };
  const prompt = vi.fn(async () => {});
  const run = (command: string) =>
    power(f.root, f.config, f.id, command, prompt, () => true, timer);
  async function request() {
    f.config.scheduledShutdown = true;
    await f.run('power-sync');
    expect((await f.post('stop', { stopAt })).statusCode).toBe(202);
  }
  return { ...f, request, timer, prompt, stopAt, clock, execute: run };
}
for (const cloud of [true, false])
  test(
    'approved shutdown is revision-bound, single use and reconciled ' +
      (cloud ? 'Vultr' : 'Proxmox'),
    async () => {
      const f = scheduled(cloud);
      try {
        await f.run('power-sync');
        expect((await f.post('stop', { stopAt: f.stopAt })).statusCode).toBe(409);
        await f.request();
        await f.execute('power-review');
        expect(f.prompt).toHaveBeenCalledWith(
          expect.stringContaining(new Date(f.stopAt).toISOString()),
          expect.stringMatching(/^SCHEDULE /),
        );
        const state = await f.list();
        expect(state).toMatchObject({ actions: [], stopAt: f.stopAt, phase: 'scheduled' });
        expect(f.timer.arm).toHaveBeenCalledWith(f.id, state.revision, f.stopAt);
        await expect(f.execute('power-sync')).rejects.toThrow(/Cancel/);
        await expect(f.execute('power-run')).rejects.toThrow(/not due/);
        f.clock.mockReturnValue(f.stopAt);
        f.timer.revision = randomUUID();
        await expect(f.execute('power-run')).rejects.toThrow(/revision/);
        f.timer.revision = state.revision;
        expect(f.posts).toHaveLength(0);
        await f.execute('power-run');
        expect(f.posts).toHaveLength(1);
        expect(f.posts[0]).toMatch(cloud ? /halt$/ : /shutdown$/);
        await expect(f.execute('power-run')).rejects.toThrow();
        expect(f.posts).toHaveLength(1);
        expect((await f.list()).phase).toBe('check');
        f.runtime.state = 'stopped';
        await f.run('power-resolve');
        expect((await f.list()).phase).toBe('confirmed');
      } finally {
        f.clock.mockRestore();
        await f.app.close();
      }
    },
  );
test.each(['cancel', 'late', 'changed', 'disabled', 'lost', 'restore', 'arm-failure'] as const)(
  'shutdown handles %s without replay',
  async (mode) => {
    const f = scheduled();
    try {
      await f.request();
      if (mode === 'arm-failure') {
        f.timer.arm.mockImplementationOnce(() => {
          throw Error('timer unavailable');
        });
        await expect(f.execute('power-review')).rejects.toThrow(/timer unavailable/);
        expect((await f.list()).queued).toBe(true);
        return;
      }
      await f.execute('power-review');
      if (mode === 'cancel') {
        await f.execute('power-cancel');
        expect(f.timer.cancel).toHaveBeenCalledWith(f.timer.revision);
      }
      if (mode === 'changed') f.guest.digest = 'changed';
      if (mode === 'lost') f.runtime.fail = true;
      if (mode === 'disabled') f.config.scheduledShutdown = false;
      f.clock.mockReturnValue(f.stopAt + (mode === 'late' ? 300000 : 0));
      if (mode === 'restore') {
        const dest = join(f.parent, 'backup'),
          target = join(f.parent, 'restored');
        await backup(f.root, f.config, dest);
        mkdirSync(target, { mode: 0o700 });
        await restore(target, f.config, dest);
        await expect(
          power(target, f.config, f.id, 'power-run', f.prompt, () => true, f.timer),
        ).rejects.toThrow(/No active/);
        expect(f.posts).toHaveLength(0);
        return;
      }
      await expect(f.execute('power-run')).rejects.toThrow();
      await expect(f.execute('power-run')).rejects.toThrow();
      expect(f.posts).toHaveLength(mode === 'lost' ? 1 : 0);
      expect((await f.list()).phase).toBe(
        mode === 'lost' ? 'check' : mode === 'cancel' ? 'cancelled' : 'missed',
      );
    } finally {
      f.clock.mockRestore();
      await f.app.close();
    }
  },
);

test('removal requires owned disks and cannot perform power actions', async () => {
  const f = fixture();
  const target = () =>
    powerTarget(f.config, journal.parse({ ...f.entry, phase: 'disconnected' }), f.state, 'removal');
  Object.assign(f.guest, {
    scsi0: 'store:vm-123-disk-1',
    efidisk0: 'store:vm-123-disk-0',
    ide2: 'store:vm-123-cloudinit,media=cdrom',
  });
  await expect((await target()).submit('stop')).rejects.toThrow();
  for (const extra of [
    { protection: 1 },
    { unused0: 'foreign' },
    { scsi0: 'store:vm-999-disk-0' },
    { ide2: 'other:cloudinit' },
  ]) {
    const old = { ...f.guest };
    Object.assign(f.guest, extra);
    await expect(target()).rejects.toThrow(/attached/);
    Reflect.deleteProperty(f.guest, Object.keys(extra)[0]);
    Object.assign(f.guest, old);
  }
  expect(f.posts).toEqual([]);
});

function offline() {
  const f = fixture();
  const { config, id, root, entry, guest, runtime } = f;
  entry.phase = 'disconnected';
  f.save();
  runtime.state = 'stopped';
  Object.assign(guest, {
    scsi0: 'store:vm-123-disk-1',
    efidisk0: 'store:vm-123-disk-0',
    ide2: 'store:vm-123-cloudinit,media=cdrom',
  });
  config.registration = {
    workspacePublicKey: 'ssh-ed25519 BBBB',
    workspaceIdentity: '/private/web',
    managerIdentity: '/private/manager',
  };
  const status = join(config.queue, 'status'),
    dir = join(root, id),
    pin = join(status, id + '.known_hosts');
  const write = (path: string, data: unknown) =>
    writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
  write(join(dir, 'terraform.tfvars.json'), {
    guest: { name: 'demo', vmid: 123, endpoint: 'https://lab.example.org' },
  });
  for (const file of [pin, join(dir, 'known_hosts')])
    writeFileSync(file, '192.0.2.5 ssh-ed25519 ' + 'A'.repeat(68) + '\n', { mode: 0o600 });
  write(join(status, 'cloud-hosts.json'), [
    {
      name: 'demo',
      id: 'demo',
      vmid: 123,
      target: 'dev@192.0.2.5',
      pinOnly: true,
      knownHosts: pin,
      roots: ['/home/dev/Repos'],
      socket: '/socket',
      codex: '/agent',
      disconnected: true,
    },
  ]);
  const rows: {
    name: string;
    description: string;
    parent?: string;
    vmstate: number;
    snaptime: number;
  }[] = [];
  const control = {
    parent: undefined as string | undefined,
    supported: true,
    outcome: 'OK',
    lost: false,
    altered: false,
    task: 'stopped',
    act: true,
  };
  const base = globalThis.fetch;
  const task = 'UPID:lab:task:';
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    const path = new URL(url).pathname;
    let data: unknown;
    if (opts.method === 'POST') {
      const params = opts.body as URLSearchParams;
      expect(runtime.state).toBe('stopped');
      f.posts.push(path);
      if (path.endsWith('/snapshot')) {
        expect(params.get('description')).toBe('RAW ' + id);
        expect(params.get('vmstate')).toBe('0');
        if (control.act) {
          const name = params.get('snapname')!;
          rows.push({
            name,
            description: 'RAW ' + id,
            vmstate: 0,
            parent: control.parent,
            snaptime: Math.floor(Date.now() / 1000),
          });
          control.parent = name;
        }
      } else {
        expect(path.endsWith('/rollback')).toBe(true);
        expect(params.toString()).toBe('start=0');
        if (control.act) control.parent = path.split('/').at(-2);
      }
      if (control.lost) throw Error('lost');
      data = task;
    } else if (path.endsWith('/snapshot'))
      data = [...rows, { name: 'current', description: 'You are here!', parent: control.parent }];
    else if (path.endsWith('/feature')) data = { hasFeature: control.supported };
    else if (path.includes('/tasks/'))
      data = { upid: task, status: control.task, exitstatus: control.outcome };
    else if (path.includes('/snapshot/') && path.endsWith('/config')) {
      const row = rows.find((r) => r.name === path.split('/').at(-2))!;
      data = {
        ...guest,
        description: row.description,
        snaptime: row.snaptime,
        ...(control.altered ? { hookscript: 'unexpected' } : {}),
      };
    } else return base(url, opts);
    return Response.json({ data });
  });
  const run = (op: string, name?: string, confirm = async () => {}) =>
    checkpoint(root, config, id, 'snapshot-' + op, name, confirm, () => true);
  const read = () => journal.parse(JSON.parse(readFileSync(join(dir, 'journal.json'), 'utf8')));
  const create = async () => {
    await run('create');
    await run('resolve');
    return rows.at(-1)!.name;
  };
  return { ...f, control, rows, read, run, create };
}
test('offline snapshots and restore require reviewed tasks, a recovery point and matching configuration', async () => {
  const f = offline();
  const first = await f.create();
  await expect(f.run('restore', first)).rejects.toThrow(/fresh/);
  const second = await f.create();
  f.control.altered = true;
  await expect(f.run('restore', first)).rejects.toThrow(/configuration/);
  f.control.altered = false;
  await f.run('restore', first);
  expect(f.read().checkpoint?.parent).toBe(second);
  expect(f.read().phase).toBe('snapshot-check');
  await expect(f.run('restore', first)).rejects.toThrow(/pending/);
  await expect(f.run('failed')).rejects.toThrow(/outcome/);
  f.control.task = 'running';
  await expect(f.run('resolve')).rejects.toThrow();
  f.control.task = 'stopped';
  await f.run('resolve');
  expect(f.read().phase).toBe('disconnected');
  expect(f.control.parent).toBe(first);
  await expect(f.run('restore', second)).rejects.toThrow(/fresh/);
  expect(f.read().checkpoints).toHaveLength(2);
  expect(f.posts).toHaveLength(3);
  expect(f.posts.at(-1)).toContain('/snapshot/' + first + '/rollback');
});
test('refuse unsupported, running, low-capacity or changed guests and altered snapshots', async () => {
  const f = offline();
  f.runtime.state = 'running';
  await expect(f.run('create')).rejects.toThrow(/Stop/);
  f.runtime.state = 'stopped';
  f.control.supported = false;
  await expect(f.run('create')).rejects.toThrow(/support/);
  f.control.supported = true;
  f.runtime.available = 0;
  await expect(f.run('create')).rejects.toThrow(/capacity/);
  f.runtime.available = 10 * 1024 ** 3;
  await expect(
    f.run('create', undefined, async () => {
      throw Error('cancel');
    }),
  ).rejects.toThrow(/cancel/);
  await expect(
    f.run('create', undefined, async () => {
      f.guest.digest = 'other';
    }),
  ).rejects.toThrow(/changed/);
  expect(f.posts).toEqual([]);
  const name = await f.create();
  f.rows[0].vmstate = 1;
  await expect(f.run('restore', name)).rejects.toThrow();
  f.rows[0].vmstate = 0;
  f.rows[0].description = 'unknown';
  await expect(f.run('create')).rejects.toThrow(/unmanaged/);
  expect(f.posts).toHaveLength(1);
});
test('snapshot timeout never replays and reconciliation distinguishes failed and completed tasks', async () => {
  const f = offline();
  f.control.lost = true;
  await expect(f.run('create')).rejects.toThrow(/Uncertain/);
  expect(f.read().checkpoint?.receipt).toBeUndefined();
  await expect(f.run('create')).rejects.toThrow(/pending/);
  await expect(f.run('failed')).rejects.toThrow(/outcome/);
  await f.run('resolve');
  f.control.lost = false;
  f.control.act = false;
  f.control.outcome = 'failed';
  await f.run('create');
  await expect(f.run('resolve')).rejects.toThrow(/outcome/);
  await f.run('failed');
  expect(f.posts).toHaveLength(2);
  expect(f.read().phase).toBe('disconnected');
});

async function expandable() {
  const f = offline();
  const { config, id, entry, guest, root, runtime } = f;
  const dir = join(root, id);
  const definition = await providerDriver(config).define(journal.parse(entry).request, 'recover');
  const original = Buffer.from('original');
  entry.review.digest = approvalDigest({
    instance: 'proxmox/lab',
    request: Buffer.from(JSON.stringify(entry.request)),
    state: null,
    configuration: Buffer.from(
      JSON.stringify([config, definition.files, definition.credentials, definition.allocations]),
    ),
    plan: original,
    expires: 1,
  });
  f.save();
  writeFileSync(join(dir, 'review.tfplan'), original, { mode: 0o600 });
  for (const [name, value] of Object.entries(definition.files))
    writeFileSync(join(dir, name), value, { mode: 0o600 });
  const vm = {
    ...f.state.resources[0].instances[0].attributes,
    started: true,
    on_boot: true,
    cpu: [{ cores: 2, type: 'host' }],
    memory: [{ dedicated: 4096, floating: 0 }],
    agent: [{ enabled: true }],
    tags: ['raw'],
    disk: [{ size: 32, interface: 'scsi0', datastore_id: 'store', file_id: 'files:iso/guest.img' }],
    network_device: [{ mac_address: '12:34:56:78:90:ab', bridge: 'vmbr1', model: 'virtio' }],
    initialization: [
      {
        datastore_id: 'store',
        dns: [{ servers: ['192.0.2.1'] }],
        ip_config: [{ ipv4: [{ address: 'dhcp' }] }],
        user_data_file_id: 'files:snippets/raw-demo-123.yaml',
      },
    ],
  };
  const snippet = {
    node_name: 'lab',
    datastore_id: 'files',
    overwrite: false,
    id: 'files:snippets/raw-demo-123.yaml',
  };
  const resource = f.state.resources[0];
  const state = {
    ...f.state,
    resources: [
      { ...resource, instances: [{ attributes: vm }] },
      {
        ...resource,
        name: 'init',
        type: 'proxmox_virtual_environment_file',
        instances: [{ attributes: snippet }],
      },
    ],
  };
  writeFileSync(join(dir, 'terraform.tfstate'), JSON.stringify(state));
  runtime.state = 'running';
  const observed = { cores: 2, memory: 4, available: 10 * 1024 ** 3 };
  const base = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(init.method).toBe('GET');
    const path = new URL(url).pathname;
    if (path.endsWith('/status/current'))
      return Response.json({
        data: {
          name: 'demo',
          status: 'running',
          vmid: 123,
          cpus: observed.cores,
          maxmem: observed.memory * 1024 ** 3,
        },
      });
    if (path.endsWith('/config'))
      return Response.json({
        data: { ...guest, cores: observed.cores, memory: observed.memory * 1024 },
      });
    if (path.endsWith('/lab/status'))
      return Response.json({
        data: { cpuinfo: { cpus: 12 }, memory: { available: observed.available } },
      });
    return base(url, init);
  });
  const tf = join(f.parent, 'terraform');
  writeFileSync(
    tf,
    `#!/usr/bin/python3
import json,os,sys,pathlib,copy
os.umask(0o077)
root=pathlib.Path('..')
args=sys.argv[1:]
assert 'prevent_destroy = true' in open('main.tf').read()
assert not os.path.exists('terraform.tfstate')
state=json.load(open(root/'terraform.tfstate'))
guest=json.load(open('terraform.tfvars.json'))['guest']
if args[0]=='init':
 assert args[-1]=='-backend-config=path='+str(root.resolve()/'terraform.tfstate')
elif args[0]=='plan':
 assert '-destroy' not in args
 open('resize.tfplan','w').write('reviewed')
elif args[0]=='show':
 changes=[]
 for resource in state['resources']:
  before=resource['instances'][0]['attributes']
  after=copy.deepcopy(before)
  action='no-op'
  if resource['name']=='guest':
   action='update'
   after['cpu'][0]['cores']=guest['cores']
   after['memory'][0]['dedicated']=guest['memory']*1024
   if os.path.exists(root/'bad'):after['disk'][0]['size']=999
  changes.append(dict(address=resource['type']+'.'+resource['name'],type=resource['type'],mode='managed',provider_name='registry.terraform.io/bpg/proxmox',change=dict(actions=[action],before=before,after=after)))
 print(json.dumps(dict(format_version='1.2',terraform_version='1.15.6',complete=True,applyable=True,errored=False,resource_changes=changes)))
elif args[0]=='apply':
 assert args[-1]=='resize.tfplan'
 assert json.load(open(root/'journal.json'))['phase']=='resize-check'
 open(root/'attempts','a').write('1')
 if os.path.exists(root/'lost'):sys.exit(1)
 state['serial']+=1
 vm=state['resources'][0]['instances'][0]['attributes']
 vm['cpu'][0]['cores']=guest['cores']
 vm['memory'][0]['dedicated']=guest['memory']*1024
 json.dump(state,open(root/'terraform.tfstate','w'))
else:raise Exception()
`,
    { mode: 0o700 },
  );
  vi.stubEnv('PATH', f.parent + ':' + process.env.PATH);
  const change = (mode = 'resize', args = ['4', '8'], confirm = async () => {}) =>
    resize(root, config, id, mode, args, confirm, () => true);
  return { ...f, observed, dir, change };
}
test('CPU and RAM only resize keeps the original approval and reconciles the live VM before updating variables', async () => {
  const f = await expandable();
  await expect(f.change('resize', ['13', '8'])).rejects.toThrow(/capacity/);
  await expect(f.change('resize', ['2', '4'])).rejects.toThrow(/Unexpected/);
  await expect(
    f.change('resize', ['4', '8'], async () => {
      f.guest.digest = 'changed';
    }),
  ).rejects.toThrow(/changed/);
  await f.change();
  await expect(f.change()).rejects.toThrow(/pending/);
  await expect(f.change('resize-resolve')).rejects.toThrow(/live/);
  Object.assign(f.observed, { cores: 4, memory: 8 });
  await f.change('resize-resolve');
  expect(f.read()).toMatchObject({
    phase: 'disconnected',
    resources: { cores: 4, memory: 8 },
    request: { size: 'small' },
  });
  expect(
    JSON.parse(readFileSync(join(f.dir, 'terraform.tfvars.json'), 'utf8')).guest,
  ).toMatchObject({ cores: 4, memory: 8, disk: 32 });
  await f.change('resize', ['3', '6']);
  Object.assign(f.observed, { cores: 3, memory: 6 });
  await f.change('resize-resolve');
  expect(f.read().resources).toEqual({ cores: 3, memory: 6 });
  expect(readFileSync(join(f.dir, 'attempts'), 'utf8')).toBe('11');
}, 15000);
test('resize refuses unrelated disk plans and blocks replay after an uncertain apply', async () => {
  const f = await expandable();
  writeFileSync(join(f.dir, 'bad'), '');
  await expect(f.change()).rejects.toThrow(/identity|Unrelated/);
  rmSync(join(f.dir, 'bad'));
  writeFileSync(join(f.dir, 'lost'), '');
  await expect(f.change()).rejects.toThrow(/Uncertain/);
  await expect(f.change()).rejects.toThrow(/pending/);
  await expect(f.change('resize-resolve')).rejects.toThrow(/authoritative/);
  await f.change('resize-failed');
  expect(f.read().phase).toBe('disconnected');
  expect(readFileSync(join(f.dir, 'attempts'), 'utf8')).toBe('1');
}, 15000);
