import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  rmSync,
  statfsSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { quote, sshArgs } from '../../server/rpc.js';
import { inventoryHost } from '../../server/host-discovery.js';
import { powerState } from '../../server/power.js';
import type { Configuration } from '../providers/index.js';
import { journal } from './operations.js';
import { atomic, locked, optional, readRegular, requireDirectory } from './storage.js';

const manifest = z
  .object({
    format: z.literal(1),
    id: z.uuid(),
    instance: z.string(),
    provider: z.string(),
    name: z.string(),
    resource: z.string(),
    pin: z.string(),
    created: z.number().int(),
    bytes: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
type Manifest = z.infer<typeof manifest>;
const limit = 64 * 1024 ** 3;
function space(dir: string) {
  const s = statfsSync(dir);
  return Math.min(limit, s.bavail * s.bsize - 1024 ** 3);
}
function destination(root: string, config: Configuration, dir: string) {
  if (
    resolve(dir) !== dir ||
    [dirname(dirname(root)), config.queue, process.cwd()].some(
      (base) => dir === base || dir.startsWith(base + '/'),
    )
  )
    throw Error('Choose a separate absolute work destination');
  requireDirectory(dirname(dir), 0o077);
  mkdirSync(dir, { mode: 0o700 });
}
// Read an uncompressed archive sequentially. Never allow archive metadata to select
// owners, special devices, absolute paths or an existing output file. Links go last.
const unpack = String.raw`
import os,sys,tarfile,shutil,resource
resource.setrlimit(resource.RLIMIT_AS,(512*1024**2,512*1024**2))
dest=sys.argv[1]
seen=set()
directories=set()
links=[]
with tarfile.open(fileobj=sys.stdin.buffer,mode='r|') as archive:
 for m in archive:
  name=m.name
  if not seen and (name!='.' or not m.isdir()):raise ValueError()
  if name!='.':
   if not name.startswith('./') or any(x in ('','.','..') for x in name[2:].split('/')):raise ValueError()
   if os.path.dirname(name) not in directories:raise ValueError()
  if name in seen or len(seen)>=1000000 or len(name)>4096:raise ValueError()
  path=os.path.join(dest,name)
  if m.isdir():
   directories.add(name)
   if dest and name!='.':os.mkdir(path,0o700)
  elif m.isfile() and not m.issparse():
   if dest:
    with archive.extractfile(m) as src,open(path,'xb') as out:
     shutil.copyfileobj(src,out)
     os.fchmod(out.fileno(),0o700 if m.mode & 0o111 else 0o600)
     out.flush()
     os.fsync(out.fileno())
  elif m.issym():
   if os.path.isabs(m.linkname) or '..' in os.path.normpath(os.path.join(os.path.dirname(name),m.linkname)).split('/'):raise ValueError()
   links.append((path,m.linkname))
  else:raise ValueError()
  seen.add(name)
if not seen or len(links)>100000:raise ValueError()
if dest:
 for path,target in links:os.symlink(target,path)
 for path,_ in links:
  if os.path.commonpath([dest,os.path.realpath(path)])!=dest:raise ValueError()
`;
async function inspect(dir: string, expected: Manifest, dest = '') {
  requireDirectory(dir, 0o077);
  const file = join(dir, 'work.tar');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      stat.size !== expected.bytes ||
      stat.size > limit
    )
      throw Error('Unsafe or incomplete work archive');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file, { fd, autoClose: false, start: 0 }))
      hash.update(chunk);
    if (hash.digest('hex') !== expected.sha256) throw Error('Damaged work archive');
    if (dest && space(dest) < stat.size) throw Error('Insufficient recovery space');
    const result = spawnSync('python3', ['-I', '-c', unpack, dest], {
      stdio: [fd, 'ignore', 'ignore'],
      timeout: 1800000,
      env: { PATH: '/usr/bin:/bin' },
    });
    if (result.status !== 0) throw Error('Unsupported or damaged work archive');
  } finally {
    closeSync(fd);
  }
}
export function managedGuest(
  root: string,
  c: Configuration,
  id: string,
  checking: 'snapshot-check' | 'resize-check' | undefined = undefined,
) {
  const dir = join(root, id);
  requireDirectory(dir, 0o077);
  const entry = journal.parse(JSON.parse(readRegular(join(dir, 'journal.json'), true).toString()));
  if (
    !entry.inventory ||
    !entry.review ||
    entry.request.id !== id ||
    (!['ready', 'disconnected'].includes(entry.phase) && checking !== entry.phase) ||
    ('provider' in entry.request ? entry.request.provider : 'proxmox') !== c.provider ||
    !c.registration
  )
    throw Error('Expected an enrolled managed guest');
  const control = optional(join(dir, 'power.json'));
  if (
    control &&
    ['check', 'scheduled'].includes(powerState.parse(JSON.parse(control.toString()).view).phase)
  )
    throw Error('Resolve power operations first');
  const status = join(c.queue, 'status'),
    name = entry.request.name;
  const pin = join(dir, 'known_hosts');
  const data = readRegular(pin, true);
  const address = z.ipv4().parse(data.toString().split(' ')[0]);
  const hosts = z
    .array(inventoryHost.strict())
    .max(500)
    .parse(
      JSON.parse(readRegular(join(status, 'cloud-hosts.json'), false, 1024 * 1024).toString()),
    );
  const rows = hosts.filter(
    (h) => h.id === name || h.knownHosts === join(status, id + '.known_hosts'),
  );
  const host = rows[0],
    path = '/home/' + c.user + '/Repos';
  if (
    rows.length !== 1 ||
    host.id !== name ||
    host.name !== name ||
    host.vmid !== entry.inventory.vmid ||
    host.target !== c.user + '@' + address ||
    host.roots.length !== 1 ||
    host.roots[0] !== path ||
    !host.pinOnly ||
    host.knownHosts !== join(status, id + '.known_hosts') ||
    !data.equals(readRegular(host.knownHosts)) ||
    !new RegExp('^ssh-ed25519 [A-Za-z0-9+/]{68}\\n$').test(
      data.toString().slice(address.length + 1),
    )
  )
    throw Error('Guest inventory or SSH pin changed');
  const identity = {
    id,
    instance: c.instance,
    provider: c.provider,
    name,
    resource: entry.inventory.resourceId,
    pin: createHash('sha256').update(data).digest('hex'),
  };
  return {
    identity,
    entry,
    host,
    manager: { ...host, identity: c.registration.managerIdentity, knownHosts: pin },
  };
}
function guest(root: string, c: Configuration, id: string) {
  const { identity, manager } = managedGuest(root, c, id);
  const name = identity.name,
    path = manager.roots[0];
  const validate =
    'python3 -I -c ' +
    quote(String.raw`
import os,sys,stat
root=os.getcwd()
def inside(path):
 resolved=os.path.realpath(path)
 if os.path.commonpath([root,resolved])!=root:raise ValueError()
 return resolved
def fail(error):raise error
if any(row.split()[4].startswith(root+'/') for row in open('/proc/self/mountinfo')):raise ValueError()
def pointer(path):
 if not stat.S_ISREG(os.lstat(path).st_mode):raise ValueError()
 with open(path,'rb') as f:line=f.read(4097)
 if not line or len(line)>4096:raise ValueError()
 return os.fsdecode(line.rstrip(b'\r\n'))
for base,dirs,files in os.walk(root,onerror=fail):
 for name in dirs+files:
  p=os.path.join(base,name)
  mode=os.lstat(p).st_mode
  if stat.S_ISLNK(mode):inside(p)
  elif not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):raise ValueError()
  if p.endswith('/objects/info/alternates'):raise ValueError()
  if name=='.git' and not stat.S_ISDIR(mode):
   link=pointer(p)
   if not link.startswith('gitdir: '):raise ValueError()
   gitdir=inside(os.path.join(base,link[8:]))
   if not os.path.isdir(gitdir):raise ValueError()
   shared=os.path.join(gitdir,'commondir')
   if os.path.lexists(shared):
    common=inside(os.path.join(gitdir,pointer(shared)))
    if not os.path.isdir(common):raise ValueError()
  if name=='gitdir' and os.path.basename(os.path.dirname(base))=='worktrees':
   inside(os.path.join(base,pointer(p)))
`);
  const command = [
    'set -eu',
    'test "$(cat /etc/raw-request)" = ' + quote(id),
    'test "$(hostname -s)" = ' + quote(name),
    'cd ' + quote(path),
    'test "$(pwd -P)" = ' + quote(path),
    'export LC_ALL=C',
    'unset TAR_OPTIONS',
    validate,
    'exec tar --sort=name --format=gnu --hard-dereference --numeric-owner --owner=0 --group=0 -cf - .',
  ].join('; ');
  return {
    identity,
    args: [...sshArgs(manager), command],
  };
}
async function capture(args: string[], max: number, fd?: number) {
  const p = spawn('ssh', args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 1800000,
    killSignal: 'SIGKILL',
  });
  const done = new Promise<boolean>((r) => {
    p.once('error', () => r(false));
    p.once('close', (code) => r(code === 0));
  });
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    for await (const chunk of p.stdout) {
      bytes += chunk.length;
      if (bytes > max) throw Error('Work archive exceeds available space or size limit');
      hash.update(chunk);
      if (fd !== undefined) {
        let sent = 0;
        while (sent < chunk.length) sent += writeSync(fd, chunk, sent, chunk.length - sent);
      }
    }
    if (!(await done) || bytes < 1024 || bytes % 512 !== 0)
      throw Error('Check guest identity, access and project files');
    return { bytes, sha256: hash.digest('hex') };
  } finally {
    if (p.exitCode === null) p.kill('SIGKILL');
  }
}
export async function work(
  root: string,
  c: Configuration,
  key: string,
  mode: string,
  dir: string,
  restore?: string,
) {
  const id = z.uuid().parse(key);
  const manifestPath = join(dir, 'manifest.json');
  if (mode === 'work-save' || mode === 'work-check')
    return locked(root, async () => {
      if (mode === 'work-check') return compareWork(root, c, id, dir);
      const { identity, args } = guest(root, c, id);
      destination(root, c, dir);
      try {
        const fd = openSync(join(dir, 'work.tar'), 'wx', 0o600);
        let result;
        try {
          result = await capture(args, space(dir), fd);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        const record: Manifest = { format: 1, ...identity, ...result, created: Date.now() };
        await inspect(dir, record);
        const again = guest(root, c, id);
        if (
          JSON.stringify(again.identity) !== JSON.stringify(identity) ||
          (await capture(again.args, limit)).sha256 !== record.sha256
        )
          throw Error('Guest work changed during backup');
        atomic(manifestPath, JSON.stringify(record));
        return { saved: true, ...result };
      } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        throw e;
      }
    });
  const record = await verify(dir, c, id);
  if (mode === 'work-verify') return { verified: true, bytes: record.bytes, sha256: record.sha256 };
  if (mode !== 'work-restore' || !restore) throw Error('Missing restoration destination');
  if (restore.startsWith(resolve(dir) + '/')) throw Error('Restore outside the backup directory');
  destination(root, c, restore);
  try {
    await inspect(dir, record, restore);
    return { restored: true, bytes: record.bytes, sha256: record.sha256 };
  } catch (e) {
    rmSync(restore, { recursive: true, force: true });
    throw e;
  }
}
async function verify(dir: string, c: Configuration, id: string) {
  requireDirectory(dir, 0o077);
  const record = manifest.parse(
    JSON.parse(readRegular(join(dir, 'manifest.json'), true).toString()),
  );
  if (record.id !== id || record.instance !== c.instance || record.provider !== c.provider)
    throw Error('Wrong guest or manager account');
  await inspect(dir, record);
  return record;
}

// Caller holds the manager lock across comparison and any follow-up action.
export async function compareWork(root: string, c: Configuration, id: string, dir: string) {
  const { identity, args } = guest(root, c, id);

  const record = await verify(dir, c, id);
  if (
    Object.entries(identity).some(([k, v]) => record[k as keyof Manifest] !== v) ||
    (await capture(args, limit)).sha256 !== record.sha256
  )
    throw Error('Guest work changed. Preserve a new copy');
  return { verified: true, bytes: record.bytes, sha256: record.sha256 };
}
