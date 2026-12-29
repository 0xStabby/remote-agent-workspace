import { test, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs.length = 0;
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'cw-files-'));
  dirs.push(dir);
  const root = join(dir, 'project');
  mkdirSync(root);
  const call = (input: object) => {
    const r = spawnSync('python3', ['server/remote.py'], {
      input: JSON.stringify({ root, allowedRoots: [root], ...input }),
      encoding: 'utf8',
      maxBuffer: 48 * 1024 * 1024,
    });
    return JSON.parse(r.stdout || JSON.stringify({ error: r.stderr }));
  };
  return { dir, root, call };
}
test('rejects traversal and symlink escapes including project roots', () => {
  const { dir, root, call } = fixture();
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'private'), 'secret');
  symlinkSync(outside, join(root, 'escape'));
  expect(call({ op: 'read', path: '../outside/private' }).error).toBeTruthy();
  expect(call({ op: 'read', path: 'escape/private' }).error).toBeTruthy();
  expect(call({ root: join(root, 'escape'), op: 'list' }).error).toContain(
    'outside configured roots',
  );
});
test('preserves externally edited files and prevents upload overwrites', () => {
  const { root, call } = fixture();
  writeFileSync(join(root, 'file'), 'first');
  const initial = call({ op: 'read', path: 'file' });
  writeFileSync(join(root, 'file'), 'external');
  expect(
    call({
      op: 'write',
      path: 'file',
      revision: initial.revision,
      data: Buffer.from('mine').toString('base64'),
    }).error,
  ).toContain('changed externally');
  expect(call({ op: 'write', path: 'file', revision: null, data: '' }).error).toBeTruthy();
  expect(readFileSync(join(root, 'file'), 'utf8')).toBe('external');
  const fresh = call({ op: 'read', path: 'file' });
  expect(
    call({
      op: 'write',
      path: 'file',
      revision: fresh.revision,
      data: Buffer.from('saved').toString('base64'),
    }).revision,
  ).toBeTruthy();
  expect(readFileSync(join(root, 'file'), 'utf8')).toBe('saved');
});
test('identifies a worktree by its common Git directory without crossing allowed roots', () => {
  const { dir, root, call } = fixture();
  const run = (args: string[]) => {
    const r = spawnSync('git', args, { encoding: 'utf8' });
    if (r.status) throw new Error(r.stderr);
  };
  run(['init', root]);
  run([
    '-C',
    root,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'Fixture',
  ]);
  const worktree = join(dir, 'branch');
  run(['-C', root, 'worktree', 'add', '-b', 'branch', worktree]);
  expect(call({ op: 'projectInfo' })).toEqual({
    repository: { commonDir: join(root, '.git'), root },
  });
  expect(call({ root: worktree, allowedRoots: [dir], op: 'projectInfo' })).toEqual({
    repository: { commonDir: join(root, '.git'), root },
  });
  expect(call({ root: worktree, allowedRoots: [worktree], op: 'projectInfo' })).toEqual({});
});
test('artifact reads list folders and read files outside project roots using the host filesystem', () => {
  const { dir, root, call } = fixture();
  writeFileSync(join(dir, 'report.csv'), 'Name,Cost\nGPU,42');
  symlinkSync(join(dir, 'report.csv'), join(root, 'linked.csv'));
  const listing = call({ root: '/', allowedRoots: ['/'], op: 'artifactRead', path: dir });
  expect(listing.entries).toContainEqual({ name: 'project', directory: true });
  expect(listing.entries).toContainEqual({ name: 'report.csv', directory: false });
  expect(
    Buffer.from(
      call({ root: '/', allowedRoots: ['/'], op: 'artifactRead', path: join(root, 'linked.csv') })
        .data,
      'base64',
    ).toString(),
  ).toBe('Name,Cost\nGPU,42');
});
test('large previews pass while editor reads and oversized previews remain bounded', () => {
  const { root, call } = fixture();
  const data = Buffer.alloc(7 * 1024 * 1024, 65);
  writeFileSync(join(root, 'large.png'), data);
  for (const op of ['imageRead', 'artifactRead'])
    expect(Buffer.from(call({ op, path: 'large.png' }).data, 'base64').equals(data)).toBe(true);
  expect(call({ op: 'read', path: 'large.png' }).error).toContain('4 MB limit');
  writeFileSync(join(root, 'oversized.png'), Buffer.alloc(32 * 1024 * 1024 + 1));
  for (const op of ['imageRead', 'artifactRead'])
    expect(call({ op, path: 'oversized.png' }).error).toContain('32 MB limit');
});

test('oversized artifacts page across UTF-8 boundaries and download byte-for-byte', () => {
  const { root, call } = fixture();
  const pageBytes = 256 * 1024;
  const tail = Buffer.from('🌍 end');
  const data = Buffer.concat([Buffer.alloc(129 * pageBytes - 2, 65), tail]);
  writeFileSync(join(root, 'planet.json'), data);
  const page = (page: number) =>
    call({ op: 'artifactPage', path: 'planet.json', page, pageText: true });
  const first = page(128),
    last = page(129);
  expect(first).toMatchObject({ size: data.length, page: 128, hasNext: true });
  expect(Buffer.from(first.data, 'base64').toString('utf8').endsWith('🌍')).toBe(true);
  expect(Buffer.from(last.data, 'base64').toString('utf8')).toBe(' end');
  expect(last.hasNext).toBe(false);
  const download = spawnSync('python3', ['server/remote.py'], {
    input: JSON.stringify({
      op: 'artifactDownload',
      root,
      allowedRoots: [root],
      path: 'planet.json',
    }),
    maxBuffer: 48 * 1024 * 1024,
  });
  expect(download.status).toBe(0);
  expect(Number(download.stdout.subarray(0, 20).toString())).toBe(data.length);
  expect(download.stdout.subarray(60).equals(data)).toBe(true);
});

test('directory picker includes contained directory aliases and rejects escaping or invalid links', () => {
  const { dir, root, call } = fixture();
  mkdirSync(join(root, 'My project'));
  mkdirSync(join(root, '.hidden'));
  writeFileSync(join(root, 'file'), 'text');
  symlinkSync(dir, join(root, 'escape'));
  symlinkSync('My project', join(root, 'Alias'));
  symlinkSync('missing', join(root, 'broken'));
  symlinkSync('loop', join(root, 'loop'));
  symlinkSync('file', join(root, 'file-link'));
  expect(call({ op: 'directories' }).entries).toEqual([
    { name: '.hidden' },
    { name: 'Alias' },
    { name: 'My project' },
  ]);
  expect(call({ op: 'directories', path: 'Alias' }).entries).toEqual([]);
  expect(call({ root: join(root, 'Alias'), op: 'directories' }).entries).toEqual([]);
  expect(call({ root: join(root, 'escape'), op: 'directories' }).error).toContain(
    'outside configured roots',
  );
  expect(call({ root: join(root, 'missing'), op: 'directories' }).error).toContain('unavailable');
});

test('video previews skip file data and stream only the requested bytes', () => {
  const { root, call } = fixture();
  const path = 'clip.mp4';
  writeFileSync(join(root, path), '0123456789');
  expect(call({ op: 'artifactInfo', path })).toEqual({});
  for (const [first, last, start, bytes] of [
    ['0', '1', 0, '01'],
    ['7', '', 7, '789'],
    ['', '4', 6, '6789'],
    ['8', '15', 8, '89'],
    ['10', '', 10, ''],
  ] as const) {
    const result = spawnSync('python3', ['server/remote.py'], {
      input: JSON.stringify({
        op: 'artifactDownload',
        root,
        allowedRoots: [root],
        path,
        range: [first, last],
      }),
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(Number(result.stdout.slice(20, 40))).toBe(start);
    expect(Number(result.stdout.slice(40, 60))).toBe(bytes.length);
    expect(result.stdout.slice(60)).toBe(bytes);
  }
});
