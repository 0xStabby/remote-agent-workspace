import { manager } from '../infrastructure/manager/operations.js';
import { providerDriver } from '../infrastructure/providers/index.js';
import { mountCheck } from '../infrastructure/bootstrap/isolation.js';
import { afterEach, test, expect, vi } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  cloudInit,
  environment,
  installAgent,
  templates,
} from '../infrastructure/bootstrap/guest.js';
import { accountSchema } from '../infrastructure/providers/index.js';
import { enroll, type Report } from '../infrastructure/manager/enrollment.js';
import { discoveredHosts } from '../server/host-discovery.js';
import { sshArgs, type Host } from '../server/rpc.js';

const dirs: string[] = [];
function temp() {
  const root = mkdtempSync(join(tmpdir(), 'guest-test-'));
  dirs.push(root);
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function publicKey() {
  const { publicKey } = generateKeyPairSync('ed25519');
  const blob = Buffer.concat([
    Buffer.from('0000000b7373682d6564323535313900000020', 'hex'),
    publicKey.export({ type: 'spki', format: 'der' }).subarray(-32),
  ]);
  return 'ssh-ed25519 ' + blob.toString('base64');
}
const registration = {
  workspaceIdentity: '/keys/web',
  managerIdentity: '/keys/operator',
  workspacePublicKey: publicKey(),
};
const account = {
  user: 'dev',
  provider: 'vultr',
  token: 'private-provider-token',
  instance: 'lab',
  publicKey: publicKey(),
  registration,
  source: '192.0.2.1',
  os: 2284,
  plans: ['vc2-2c-4gb'],
  regions: ['yto'],
};
test('guest templates use an unprivileged account, separate keys and manager-only setup', () => {
  for (const template of Object.keys(templates)) {
    const config = accountSchema.parse({
      ...account,
      queue: '/queue',
      environment: {
        template,
        packages: ['htop'],
        setup: 'echo setup',
        remoteControl: true,
        personality: 'pragmatic',
        network: { type: 'headscale', server: 'https://vpn.example.org' },
      },
    });
    const raw = cloudInit(config, 'demo', randomUUID());
    const data = JSON.parse(raw.slice(raw.indexOf('\n')));
    expect(data.users[0].ssh_authorized_keys).toEqual([
      account.publicKey,
      registration.workspacePublicKey,
    ]);
    expect(data.users[0].sudo).toBeUndefined();
    expect(data.packages).toContain('htop');
    expect(data.packages).toContain('tmux');
    expect(raw).not.toContain(account.token);
    expect(raw).not.toContain(registration.managerIdentity);
    expect(raw).toContain('--remote-control');
    expect(raw).toContain("--login-server='https://vpn.example.org'");
    expect(raw).not.toContain('controlplane.tailscale.com');
    expect(data.runcmd[0][2]).toContain('runuser -u dev');
    expect(spawnSync('sh', ['-n'], { input: data.runcmd[0][2] }).status).toBe(0);
    for (const file of data.write_files)
      if (file.content.startsWith('#!'))
        expect(spawnSync('sh', ['-n'], { input: file.content }).status).toBe(0);
  }
  expect(
    environment.safeParse({ network: { type: 'headscale', server: 'http://vpn.example.org' } })
      .success,
  ).toBe(false);
  expect(environment.safeParse({ packages: ['git; rm'] }).success).toBe(false);
  expect(accountSchema.safeParse({ ...account, queue: '/queue', user: 'root' }).success).toBe(
    false,
  );
});
test('agent bootstrap can resume a failed download and preserves an existing profile and login', () => {
  const home = temp(),
    bin = join(home, 'bin');
  mkdirSync(bin);
  const run = () =>
    spawnSync('/bin/sh', ['-s', '--', 'pragmatic'], {
      input: installAgent,
      env: { HOME: home, PATH: bin + ':/usr/bin:/bin' },
    });
  writeFileSync(join(bin, 'curl'), '#!/bin/sh\nexit 2\n', { mode: 0o700 });
  expect(run().status).toBe(2);
  const auth = join(home, '.codex', 'auth.json');
  writeFileSync(auth, 'unchanged');
  writeFileSync(
    join(bin, 'curl'),
    `#!/bin/sh
while [ "$1" != "-o" ];do shift;done
cat > "$2" <<'INSTALL'
set -eu
test "$CODEX_NON_INTERACTIVE" = 1
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\nexit 0\\n' > "$HOME/.local/bin/codex"
chmod 755 "$HOME/.local/bin/codex"
INSTALL
`,
  );
  expect(run().status).toBe(0);
  const profile = join(home, '.codex', 'config.toml');
  expect(readFileSync(profile, 'utf8')).toBe('personality = "pragmatic"\n');
  writeFileSync(profile, 'existing');
  writeFileSync(join(bin, 'curl'), '#!/bin/sh\nexit 2\n');
  expect(run().status).toBe(0);
  expect(readFileSync(profile, 'utf8')).toBe('existing');
  expect(readFileSync(auth, 'utf8')).toBe('unchanged');
});
function fixture(profile: 'personal' | 'dedicated' = 'personal') {
  const dir = temp(),
    queue = temp();
  mkdirSync(join(queue, 'status'));
  const config = accountSchema.parse({
    ...account,
    queue,
    environment: { profile, network: { type: 'headscale', server: 'https://vpn.example.org' } },
  });
  const job = { name: 'demo', id: randomUUID(), inventory: {} };
  const proof = join(dir, 'proof.json');
  const setPin = () =>
    writeFileSync(proof, JSON.stringify({ address: '192.0.2.12', key: publicKey() }), {
      mode: 0o600,
    });
  setPin();
  const steps: Report[] = [];
  const transport = {
    ssh: vi.fn((_host: Host, _command: string) => 0),
    probe: vi.fn(async (_host: Host) => {}),
  };
  return {
    job,
    config,
    dir,
    steps,
    setPin,
    transport,
    inventory: join(queue, 'status', 'cloud-hosts.json'),
    run: () => enroll(config, dir, job, proof, (step) => steps.push(step), transport),
  };
}
test.each(['identity', 'network', 'bootstrap', 'login', 'socket', 'connection'])(
  'enrollment stops at %s before publishing',
  async (step) => {
    const f = fixture();
    f.transport.ssh.mockImplementation(() => (f.steps.at(-1) === step ? 255 : 0));
    f.transport.probe.mockRejectedValueOnce(new Error('invalid agent response'));
    await expect(f.run()).rejects.toThrow();
    expect(f.steps.at(-1)).toBe(step);
    expect(existsSync(f.inventory)).toBe(false);
  },
);
test('sign-in resumes with the same pin and publishes one discoverable workspace identity', async () => {
  const f = fixture();
  f.transport.ssh.mockImplementation((_host, command) =>
    command.includes('login status') ? 1 : 0,
  );
  expect(await f.run()).toBe('sign-in');
  expect(f.transport.probe).not.toHaveBeenCalled();
  expect(existsSync(f.inventory)).toBe(false);
  f.transport.ssh.mockReturnValue(0);
  expect(await f.run()).toBe('ready');
  expect(await f.run()).toBe('ready');
  expect(f.transport.probe).toHaveBeenCalledWith(
    expect.objectContaining({ identity: registration.managerIdentity }),
  );
  expect(statSync(f.inventory).mode & 0o777).toBe(0o640);
  expect(readFileSync(f.inventory, 'utf8')).not.toContain(registration.managerIdentity);
  const hosts = await discoveredHosts(f.inventory, [], 'lab');
  expect(hosts).toHaveLength(1);
  expect(hosts[0]).toMatchObject({
    id: 'demo',
    identity: registration.workspaceIdentity,
    instance: 'lab',
    target: 'dev@192.0.2.12',
  });
  expect(sshArgs(hosts[0])).toEqual(
    expect.arrayContaining([
      'StrictHostKeyChecking=yes',
      'GlobalKnownHostsFile=/dev/null',
      'IdentityAgent=none',
      'UpdateHostKeys=no',
    ]),
  );
  expect(() => sshArgs({ ...hosts[0], knownHosts: undefined })).toThrow(/Missing/);
  expect(statSync(hosts[0].knownHosts!).mode & 0o777).toBe(0o640);
  f.setPin();
  await expect(f.run()).rejects.toThrow(/Pinned/);
  expect(f.transport.probe).toHaveBeenCalledTimes(2);
});

test('dedicated profile checks firewall and mounts before publishing, including on resume', async () => {
  const f = fixture('dedicated');
  f.transport.ssh.mockImplementation((_h, cmd) => (cmd.includes('raw-isolation check') ? 1 : 0));
  await expect(f.run()).rejects.toThrow(/isolation/);
  expect(existsSync(f.inventory)).toBe(false);
  expect(f.transport.probe).not.toHaveBeenCalled();
  f.transport.ssh.mockReturnValue(0);
  expect(await f.run()).toBe('ready');
  expect(JSON.parse(readFileSync(f.inventory, 'utf8'))[0]).toMatchObject({
    agentAccess: 'workspace',
    guestProfile: 'dedicated',
  });
});
test('only operator opt-in removes managed sandbox requirements, and keeps dedicated guards', () => {
  for (const allowFullAccess of [false, true]) {
    const config = accountSchema.parse({
      ...account,
      queue: '/queue',
      environment: { profile: 'dedicated', allowFullAccess },
    });
    const cloud = JSON.parse(cloudInit(config, 'demo', randomUUID()).split('\n')[1]);
    const files = new Map<string, string>(
      cloud.write_files.map((x: { path: string; content: string }) => [x.path, x.content]),
    );
    expect(files.has('/etc/codex/requirements.toml')).toBe(!allowFullAccess);
    expect(files.get('/etc/raw-guest.nft')).toContain('meta skuid != "dev"');
    expect(files.get('/etc/ssh/sshd_config.d/00-raw.conf')).toContain('DisableForwarding yes');
    expect(files.get('/etc/sudoers.d/raw-isolation')).toMatch(/raw-isolation check\n$/);
    expect(files.get('/etc/systemd/system/user@.service.d/raw.conf')).toContain(
      'Requires=raw-isolation',
    );
    expect(cloud.runcmd[0][2].indexOf('enable --now raw-isolation')).toBeLessThan(
      cloud.runcmd[0][2].indexOf('/install-agent'),
    );
  }
});

test('dedicated mount inspection permits kernel control filesystems and rejects guest shares', () => {
  const inspect = (line: string) => spawnSync('awk', [mountCheck], { input: line + '\n' }).status;
  expect(inspect('ext4 / /\nfusectl /sys/fs/fuse/connections /')).toBe(0);
  for (const mount of [
    'virtiofs /mnt/share /',
    '9p /mnt /',
    'nfs4 /media /',
    'fuse.sshfs /mnt /',
    'fuse /shared /',
    'ext4 /home/dev/Repos /shared',
    'ext4 /home /',
  ])
    expect(inspect(mount)).toBe(1);
});
test('manager disconnect preserves the guest, blocks outstanding operations and requires verified re-enrollment', async () => {
  const f = fixture();
  const { config, job, inventory } = f;
  const { queue, provider, instance } = config;
  for (const sub of ['requests', 'status'])
    mkdirSync(join(queue, sub), { recursive: true, mode: 0o750 });
  const service = manager(temp(), config, providerDriver(config));
  const dir = join(service.root, job.id);
  mkdirSync(dir, { mode: 0o700 });
  const write = (name: string, data: unknown) =>
    writeFileSync(join(dir, name), JSON.stringify(data), { mode: 0o600 });
  const record = {
    request: { id: job.id, name: job.name, size: 'small', created: 1 },
    phase: 'ready',
    inventory: { resourceId: '123' },
    allocations: ['reserved'],
  };
  write('journal.json', record);
  write('terraform.tfstate', { serial: 27 });
  await f.run();
  writeFileSync(join(dir, 'known_hosts'), readFileSync(join(f.dir, 'known_hosts')), {
    mode: 0o600,
  });
  const original = await discoveredHosts(inventory, [], instance);
  const confirm = vi.fn(async () => {});
  const view = {
    id: job.id,
    name: job.name,
    instance,
    provider,
    actions: ['stop'],
    checked: 1,
    state: 'running',
    phase: 'check',
    revision: randomUUID(),
  };
  write('power.json', { view });
  await expect(service.disconnect(job.id, confirm)).rejects.toThrow(/outstanding/);
  view.phase = 'available';
  write('power.json', { view });
  const intent = join(queue, 'requests', job.id + '.' + view.revision + '.power');
  writeFileSync(intent, '{}');
  await expect(service.disconnect(job.id, confirm)).rejects.toThrow(/outstanding/);
  rmSync(intent);
  expect(confirm).not.toHaveBeenCalled();
  await expect(
    service.disconnect(job.id, async () => {
      throw Error('cancelled');
    }),
  ).rejects.toThrow(/cancelled/);
  expect(await discoveredHosts(inventory, [], instance)).toEqual(original);
  await service.disconnect(job.id, confirm);
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining('Billing'),
    'disconnect ' + instance + ' demo ' + job.id,
  );
  expect(await service.list()).toMatchObject([{ ...record, phase: 'disconnected' }]);
  expect(readFileSync(join(dir, 'terraform.tfstate'), 'utf8')).toBe('{"serial":27}');
  expect(existsSync(join(dir, 'power.json'))).toBe(false);
  const detach = vi.fn();
  expect(await discoveredHosts(inventory, [], instance, detach)).toEqual([]);
  await discoveredHosts(inventory, original, 'other', detach);
  await discoveredHosts(inventory, original, undefined, detach);
  await discoveredHosts(
    inventory,
    [{ ...original[0], target: 'dev@192.0.2.13' }],
    instance,
    detach,
  );
  expect(detach).not.toHaveBeenCalled();
  await discoveredHosts(inventory, original, instance, detach);
  expect(detach).toHaveBeenCalledWith(original[0]);
  f.transport.probe.mockRejectedValueOnce(Error('offline'));
  await expect(service.register(job.id, () => f.run())).rejects.toThrow(/offline/);
  expect(await discoveredHosts(inventory, [], instance)).toEqual([]);
  await service.register(job.id, () => f.run());
  expect(await discoveredHosts(inventory, [], instance)).toEqual(original);
  expect(await service.list()).toMatchObject([record]);
});

test('temporary access expires on refresh without deleting the guest or allowing silent renewal', async () => {
  const f = fixture();
  const { config, job, inventory } = f;
  const { queue, instance } = config;
  for (const sub of ['requests', 'status'])
    mkdirSync(join(queue, sub), { recursive: true, mode: 0o750 });
  const service = manager(temp(), config, providerDriver(config));
  const dir = join(service.root, job.id);
  mkdirSync(dir, { mode: 0o700 });
  const request = {
    id: job.id,
    name: job.name,
    provider: 'vultr',
    region: 'yto',
    plan: 'vc2-2c-4gb',
    monthly: 10,
    created: 1,
  };
  const record = {
    request,
    phase: 'ready',
    inventory: { resourceId: randomUUID() },
    allocations: ['reserved'],
    review: { digest: 'approved', expires: 1, summary: [] },
  };
  writeFileSync(join(dir, 'journal.json'), JSON.stringify(record), { mode: 0o600 });
  writeFileSync(join(queue, 'requests', job.id + '.json'), JSON.stringify(request));
  await f.run();
  writeFileSync(join(dir, 'known_hosts'), readFileSync(join(f.dir, 'known_hosts')), {
    mode: 0o600,
  });
  const original = await discoveredHosts(inventory, [], instance);
  const confirm = vi.fn(async () => {});
  for (const minutes of [0, 1.5, 43201])
    await expect(service.lease(job.id, minutes, confirm)).rejects.toThrow();
  expect(confirm).not.toHaveBeenCalled();
  await expect(
    service.lease(job.id, 15, async () => {
      throw Error('cancelled');
    }),
  ).rejects.toThrow(/cancelled/);
  const { expiresAt } = await service.lease(job.id, 15, confirm);
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining('billing'),
    expect.stringContaining(job.id),
  );
  expect(await discoveredHosts(inventory, [], instance)).toEqual(original);
  expect(await service.list()).toMatchObject([{ ...record, expiresAt }]);
  const detach = vi.fn();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt);
  try {
    await discoveredHosts(inventory, original, instance, detach);
    expect(detach).toHaveBeenCalledExactlyOnceWith(original[0]);
    expect(await discoveredHosts(inventory, [], instance)).toEqual([]);
    await expect(service.lease(job.id, 15, confirm)).rejects.toThrow(/renewing/);
    await expect(service.register(job.id, () => f.run())).rejects.toThrow(/leased/);
    await service.disconnect(job.id, confirm);
    expect(await discoveredHosts(inventory, [], instance)).toEqual([]);
    await service.register(job.id, () => f.run());
    expect(await discoveredHosts(inventory, [], instance)).toEqual(original);
    expect(await service.list()).toMatchObject([record]);
  } finally {
    clock.mockRestore();
  }
});

for (const harness of ['hermes', 'claude'] as const) {
  test(
    harness +
      ' bootstrap is independent of compute, preserves identity and verifies sign-in before registration',
    async () => {
      const f = fixture('dedicated');
      f.config.environment = environment.parse({ ...f.config.environment, harness });
      for (const provider of ['proxmox', 'vultr', 'aws', 'digitalocean', 'hcloud']) {
        const raw = cloudInit({ ...f.config, provider }, f.job.name, f.job.id);
        const data = JSON.parse(raw.slice(raw.indexOf('\n')));
        const install = data.write_files.find((file: { path: string }) =>
          file.path.endsWith('/install-agent'),
        );
        expect(install.content).toContain(harness);
        expect(spawnSync('sh', ['-n'], { input: install.content }).status).toBe(0);
        expect(raw).not.toContain('raw-codex.service');
        expect(raw).not.toContain('/etc/codex');
        expect(raw).toContain('dedicated manual');
        expect(Buffer.byteLength(raw)).toBeLessThan(16384);
      }
      for (const flag of [
        { remoteControl: true },
        { allowFullAccess: true },
        { personality: 'friendly' },
      ])
        expect(environment.safeParse({ harness, ...flag }).success).toBe(false);
      f.transport.ssh.mockImplementation(() => (f.steps.at(-1) === 'login' ? 1 : 0));
      expect(await f.run()).toBe('sign-in');
      expect(existsSync(f.inventory)).toBe(false);
      f.transport.ssh.mockReturnValue(0);
      expect(await f.run()).toBe('ready');
      expect(await f.run()).toBe('ready');
      expect(f.steps).not.toContain('socket');
      const hosts = await discoveredHosts(f.inventory, [], 'lab');
      expect(hosts).toHaveLength(1);
      expect(hosts[0]).toMatchObject({
        harness,
        acp: expect.stringContaining(harness),
        guestProfile: 'dedicated',
      });
      expect(hosts[0].codex).toBeUndefined();
      expect(hosts[0].socket).toBeUndefined();
    },
  );
}
