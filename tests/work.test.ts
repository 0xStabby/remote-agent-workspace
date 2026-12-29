import { maintain } from '../infrastructure/manager/maintenance.js';
import { removeGuest } from '../infrastructure/manager/remove.js';
import { removalPlan } from '../infrastructure/terraform/removal.js';
import { approvalDigest } from '../infrastructure/terraform/review.js';
import { providerDriver } from '../infrastructure/providers/index.js';
import { journal } from '../infrastructure/manager/operations.js';
import { test, expect, afterEach, vi } from 'vitest';
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  readlinkSync,
  statSync,
  appendFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { work } from '../infrastructure/manager/work.js';
import { accountSchema } from '../infrastructure/providers/index.js';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'raw-save-'));
  dirs.push(dir);
  const id = randomUUID(),
    queue = join(dir, 'queue'),
    root = join(dir, 'state', 'vultr', 'lab'),
    local = join(root, id),
    status = join(queue, 'status'),
    source = join(dir, 'Repos'),
    repo = join(source, 'demo'),
    archive = join(dir, 'archive'),
    restore = join(dir, 'restored');
  for (const d of [local, status, repo]) mkdirSync(d, { recursive: true, mode: 0o700 });
  const config = accountSchema.parse({
    provider: 'vultr',
    queue,
    instance: 'lab',
    token: 'fixture',
    user: 'dev',
    publicKey: 'ssh-ed25519 AAAA',
    source: '192.0.2.1',
    os: 1,
    regions: ['yto'],
    plans: ['vc2-2c-4gb'],
    registration: {
      workspacePublicKey: 'ssh-ed25519 BBBB',
      managerIdentity: '/private/manager',
      workspaceIdentity: '/private/web',
    },
  });
  const write = (path: string, obj: unknown) =>
    writeFileSync(path, JSON.stringify(obj), { mode: 0o600 });
  const journal = {
    request: {
      name: 'demo',
      id,
      provider: 'vultr',
      region: 'yto',
      plan: 'vc2-2c-4gb',
      monthly: 10,
      created: 1,
    },
    phase: 'ready',
    allocations: [],
    inventory: { resourceId: randomUUID() },
    review: { digest: 'approved', expires: 1, summary: [] },
  };
  write(join(local, 'journal.json'), journal);
  const pin = join(status, id + '.known_hosts');
  for (const file of [pin, join(local, 'known_hosts')])
    writeFileSync(file, '192.0.2.2 ssh-ed25519 ' + 'A'.repeat(68) + '\n', { mode: 0o600 });
  write(join(status, 'cloud-hosts.json'), [
    {
      id: 'demo',
      name: 'demo',
      target: 'dev@192.0.2.2',
      identity: '/private/web',
      knownHosts: pin,
      pinOnly: true,
      roots: ['/home/dev/Repos'],
      socket: '/socket',
      codex: '/agent',
    },
  ]);
  const run = (op: string, dest?: string) => work(root, config, id, op, archive, dest);
  const ssh = join(dir, 'ssh');
  writeFileSync(
    ssh,
    `#!/usr/bin/python3
import sys,os,subprocess
args=sys.argv[1:]
assert 'StrictHostKeyChecking=yes' in args and 'IdentityAgent=none' in args
assert '/private/manager' in args and '/private/web' not in args
assert args[-2]=='dev@192.0.2.2'
cmd=args[-1].replace('/home/dev/Repos','${source}').replace('cat /etc/raw-request','echo ${id}').replace('hostname -s','echo demo')
if os.path.exists('${dir}/change'):open('${repo}/change','a').write('x')
sys.exit(subprocess.run(['sh','-c',cmd]).returncode)
`,
    { mode: 0o700 },
  );
  vi.stubEnv('PATH', dir + ':' + process.env.PATH);
  return { dir, root, config, source, repo, archive, restore, id, run, pin, local };
}
test('preserve local commits, staged and unstaged edits, ignored files, empty folders and relative links', async () => {
  const f = fixture();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(f.repo, 'init', '-q');
  writeFileSync(join(f.repo, 'first'), 'base');
  writeFileSync(join(f.repo, '.gitignore'), 'ignored\n');
  git(f.repo, 'add', '.');
  git(f.repo, '-c', 'user.name=Test', '-c', 'user.email=dev@example.org', 'commit', '-qm', 'local');
  writeFileSync(join(f.repo, 'first'), 'staged');
  git(f.repo, 'add', 'first');
  writeFileSync(join(f.repo, 'first'), 'edited');
  writeFileSync(join(f.repo, 'ignored'), 'secret');
  writeFileSync(join(f.repo, 'run'), 'echo ok', { mode: 0o700 });
  symlinkSync('first', join(f.repo, 'link'));
  mkdirSync(join(f.repo, 'empty'));
  await f.run('work-save');
  expect(statSync(join(f.archive, 'work.tar')).mode & 0o777).toBe(0o600);
  await f.run('work-check');
  await expect(f.run('work-save')).rejects.toThrow();
  writeFileSync(join(f.repo, 'first'), 'new changes');
  await expect(f.run('work-check')).rejects.toThrow(/changed/);
  rmSync(f.root, { recursive: true });
  await f.run('work-verify');
  await f.run('work-restore', f.restore);
  const repo = join(f.restore, 'demo');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(f.repo, 'rev-parse', 'HEAD'));
  expect(git(repo, 'show', ':first')).toBe('staged');
  expect(readFileSync(join(repo, 'first'), 'utf8')).toBe('edited');
  expect(readFileSync(join(repo, 'ignored'), 'utf8')).toBe('secret');
  expect(readlinkSync(join(repo, 'link'))).toBe('first');
  expect(statSync(join(repo, 'run')).mode & 0o100).toBeTruthy();
  expect(statSync(join(repo, 'empty')).isDirectory()).toBe(true);
  await expect(f.run('work-restore', f.restore)).rejects.toThrow();
  appendFileSync(join(f.archive, 'work.tar'), 'x');
  await expect(f.run('work-verify')).rejects.toThrow(/incomplete/);
});
test.each(['changed', 'pin', 'escape', 'fifo', 'worktree', 'alternates'])(
  'refuses incomplete preservation on %s',
  async (mode) => {
    const f = fixture();
    if (mode === 'worktree') {
      const outside = join(f.dir, 'outside');
      execFileSync('git', ['init', '-q', '--separate-git-dir', outside, f.repo]);
    }
    if (mode === 'alternates') {
      const db = join(f.repo, '.git/objects/info');
      mkdirSync(db, { recursive: true });
      writeFileSync(join(db, 'alternates'), '/outside');
    }
    if (mode === 'changed') writeFileSync(join(f.dir, 'change'), '');
    if (mode === 'pin') writeFileSync(f.pin, 'other');
    if (mode === 'escape') symlinkSync('../../outside', join(f.repo, 'link'));
    if (mode === 'fifo') execFileSync('mkfifo', [join(f.repo, 'pipe')]);
    await expect(f.run('work-save')).rejects.toThrow();
    expect(existsSync(f.archive)).toBe(false);
  },
);
test('rejects an escaping archive even if its manifest was replaced and matches the bytes', async () => {
  const f = fixture();
  await f.run('work-save');
  const file = join(f.archive, 'work.tar'),
    meta = join(f.archive, 'manifest.json');
  const outside = join(f.dir, 'outside');
  symlinkSync('../../outside', join(f.repo, 'bad'));
  execFileSync('tar', ['-cf', file, '-C', f.source, '.']);
  const bytes = readFileSync(file);
  writeFileSync(
    meta,
    JSON.stringify({
      ...JSON.parse(readFileSync(meta, 'utf8')),
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }),
  );
  await expect(f.run('work-restore', f.restore)).rejects.toThrow(/Unsupported/);
  expect(existsSync(f.restore)).toBe(false);
  expect(existsSync(outside)).toBe(false);
});

vi.mock('../infrastructure/terraform/removal.js', () => ({ removalPlan: vi.fn() }));
async function retiring() {
  const f = fixture();
  await f.run('work-save');
  const { local, config, id, root, archive, pin } = f;
  const path = join(local, 'journal.json'),
    inventory = join(config.queue, 'status', 'cloud-hosts.json');
  const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
  const write = (path: string, data: unknown) =>
    writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
  const entry = journal.parse(read(path));
  entry.phase = 'disconnected';
  const rows = read(inventory);
  rows[0].disconnected = true;
  write(inventory, rows);
  const definition = await providerDriver(config).define(entry.request, 'recover');
  mkdirSync(join(config.queue, 'requests'));
  write(join(config.queue, 'requests', id + '.json'), entry.request);
  const plan = Buffer.from('fixture');
  writeFileSync(join(local, 'review.tfplan'), plan, { mode: 0o600 });
  for (const [name, value] of Object.entries(definition.files))
    writeFileSync(join(local, name), value, { mode: 0o600 });
  entry.review!.digest = approvalDigest({
    instance: 'vultr/lab',
    request: Buffer.from(JSON.stringify(entry.request)),
    configuration: Buffer.from(
      JSON.stringify([config, definition.files, definition.credentials, definition.allocations]),
    ),
    state: null,
    plan,
    expires: 1,
  });
  write(path, entry);
  const group = {
    id: randomUUID(),
    description: 'RAW SSH - demo',
    instance_count: 1,
    rule_count: 1,
  };
  const guest = {
    id: entry.inventory!.resourceId,
    region: 'yto',
    plan: 'vc2-2c-4gb',
    os_id: 1,
    label: 'demo',
    hostname: 'demo',
    backups: 'disabled',
    ddos_protection: false,
    enable_ipv6: false,
    firewall_group_id: group.id,
  };
  const rule = {
    id: '1',
    subnet: '192.0.2.1',
    subnet_size: 32,
    port: '22',
    protocol: 'tcp',
    ip_type: 'v4',
    firewall_group_id: group.id,
  };
  const resource = (type: string, name: string, attributes: object) => ({
    type,
    name,
    mode: 'managed',
    provider: 'provider["registry.terraform.io/vultr/vultr"]',
    instances: [{ attributes }],
  });
  const state = {
    version: 4,
    serial: 1,
    lineage: randomUUID(),
    resources: [
      resource('vultr_firewall_group', 'guest', group),
      resource('vultr_firewall_rule', 'ssh', rule),
      resource('vultr_instance', 'guest', guest),
    ],
  };
  const stateFile = join(local, 'terraform.tfstate');
  write(stateFile, state);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(init.method).toBe('GET');
    return Response.json(
      url.includes('/firewalls/')
        ? { firewall_group: group }
        : {
            instance: {
              ...guest,
              power_status: 'running',
              status: 'active',
              server_status: 'ok',
              tags: ['raw', 'terraform'],
            },
          },
    );
  });
  const empty = { ...state, serial: 2, resources: [] };
  const apply = vi.fn(() => write(stateFile, empty));
  vi.mocked(removalPlan).mockReturnValue({
    addresses: definition.expected.map((e) => e.address),
    digest: 'fixture',
    check: () => [],
    cleanup: vi.fn(),
    apply,
  });
  const destroy = (prompt = async () => {}) =>
    removeGuest(root, config, id, 'destroy', archive, prompt, () => true);
  const finish = () =>
    removeGuest(
      root,
      config,
      id,
      'destroy-confirm',
      undefined,
      async () => {},
      () => true,
    );
  return {
    ...f,
    group,
    read,
    write,
    rows,
    inventory,
    stateFile,
    empty,
    apply,
    destroy,
    finish,
    path,
    pin,
  };
}
test('disconnection, dedicated firewall, explicit approval and unchanged work are all required', async () => {
  const f = await retiring();
  f.write(f.inventory, [{ ...f.rows[0], disconnected: undefined }]);
  await expect(f.destroy()).rejects.toThrow(/Disconnected/);
  f.write(f.inventory, f.rows);
  f.group.instance_count = 2;
  await expect(f.destroy()).rejects.toThrow(/shared/);
  f.group.instance_count = 1;
  await expect(
    f.destroy(async () => {
      throw Error('cancel');
    }),
  ).rejects.toThrow(/cancel/);
  await expect(
    f.destroy(async () => {
      writeFileSync(join(f.repo, 'late'), 'save');
    }),
  ).rejects.toThrow(/changed/);
  expect(f.apply).not.toHaveBeenCalled();
});
test('lost provider reply prevents replay and requires state reconciliation', async () => {
  const f = await retiring();
  f.apply.mockImplementation(() => {
    throw Error('lost');
  });
  await expect(f.destroy()).rejects.toThrow(/Uncertain/);
  await expect(f.destroy()).rejects.toThrow();
  await expect(f.finish()).rejects.toThrow(/incomplete/);
  f.write(f.stateFile, { ...f.empty, lineage: randomUUID() });
  await expect(f.finish()).rejects.toThrow(/incomplete/);
  expect(f.apply).toHaveBeenCalledTimes(1);
});
test('confirmation retires only the disconnected row and matching pin, leaving the archive and audit record', async () => {
  const f = await retiring();
  await f.destroy();
  expect(f.read(f.path).phase).toBe('removal-check');
  const pin = readFileSync(f.pin);
  writeFileSync(f.pin, 'changed');
  await expect(f.finish()).rejects.toThrow(/Pin changed/);
  writeFileSync(f.pin, pin);
  await f.finish();
  expect(f.read(f.inventory)).toEqual([]);
  expect(existsSync(f.pin)).toBe(false);
  expect(f.read(f.path).phase).toBe('removed');
  writeFileSync(f.pin, pin);
  await f.finish();
  expect(existsSync(f.pin)).toBe(false);
  await f.run('work-verify');
  await expect(f.destroy()).rejects.toThrow();
  expect(f.apply).toHaveBeenCalledTimes(1);
});

test('agent change requires a disconnected Codex guest and rechecks its pinned identity after approval', async () => {
  const f = await retiring();
  const run = (version: string, prompt = async () => {}) =>
    maintain(f.root, f.config, f.id, 'agent-install', version, prompt, () => true);
  await expect(run('latest')).rejects.toThrow();
  await expect(run('1.0.0')).rejects.toThrow(/Disconnect/);
  f.rows[0].harness = 'codex';
  f.write(f.inventory, f.rows);
  const log = join(f.dir, 'calls');
  writeFileSync(
    join(f.dir, 'ssh'),
    `#!/usr/bin/python3
import sys,shlex
assert 'IdentityAgent=none' in sys.argv and '/private/manager' in sys.argv
args=shlex.split(sys.argv[-1])
assert args[:5]==['sh','-s','--','${f.id}','demo']
assert '/etc/raw-request' in sys.stdin.read()
open('${log}','a').write(args[5]+'\\n')
if args[5]=='inspect':print('a'*64)
else:
 assert args[5:]==['agent-install','1.0.0','a'*64]
 print('verified')
`,
  );
  await expect(
    run('1.0.0', async () => {
      throw Error('cancelled');
    }),
  ).rejects.toThrow(/cancelled/);
  expect((await run('1.0.0')).phase).toBe('disconnected');
  await expect(
    run('1.0.0', async () => {
      for (const path of [f.pin, join(f.local, 'known_hosts')])
        writeFileSync(path, '192.0.2.2 ssh-ed25519 ' + 'B'.repeat(68) + '\n');
    }),
  ).rejects.toThrow(/changed/);
  expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
    'inspect',
    'inspect',
    'agent-install',
    'inspect',
  ]);
});
