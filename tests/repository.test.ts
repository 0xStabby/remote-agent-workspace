import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect, afterEach } from 'vitest';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'repo-view-'));
  dirs.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const write = (name: string, body: string) => writeFileSync(join(root, name), body);
  const read = (action: string, params: Record<string, unknown> = {}) =>
    JSON.parse(
      execFileSync('python3', ['server/repository.py'], {
        input: JSON.stringify({ action, root, allowedRoots: [root], ...params }),
        encoding: 'utf8',
      }),
    );
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'dev@example.org');
  return { git, write, read, root };
}
test('three snapshots, history, changes, blame and browsing other revisions leave Git untouched', () => {
  const { git, write, read, root } = checkout();
  mkdirSync(join(root, 'docs'));
  write('docs/a b.md', 'v1\n');
  write('README.md', '# Example');
  write('.gitignore', 'private\n');
  git('add', '.');
  git('commit', '-qm', 'First version');
  git('branch', 'old');
  const old = git('rev-parse', 'HEAD');
  write('docs/a b.md', 'v2\n');
  git('commit', '-qam', 'Second version');
  const current = git('rev-parse', 'HEAD');
  write('docs/a b.md', 'staged\n');
  git('add', 'docs/a b.md');
  write('docs/a b.md', 'draft\n');
  write('new.txt', 'untracked');
  write('private', 'private data');
  const before = git('status', '--porcelain');
  expect(read('overview').count).toBe(2);
  expect(read('tree').entries.find((f: any) => f.name === 'docs').subject).toBe('Second version');
  const path = 'docs/a b.md';
  const file = (view: string, rev?: string) =>
    Buffer.from(read('file', { path, view, rev }).data, 'base64').toString();
  expect(file('committed', old)).toBe('v1\n');
  expect(file('committed')).toBe('v2\n');
  expect(file('staged')).toBe('staged\n');
  expect(file('working')).toBe('draft\n');
  expect(read('history', { path }).commits.map((c: any) => c.id)).toEqual([current, old]);
  expect(read('blame', { path }).lines[0]).toMatchObject({
    id: current,
    author: 'Fixture',
    text: 'v2',
  });
  expect(read('commit', { rev: old }).files).toContainEqual({ path, status: 'A' });
  expect(read('changes')).toMatchObject({
    staged: [{ path }],
    unstaged: [{ path }],
    untracked: [{ path: 'new.txt' }],
  });
  for (const [group, line] of [
    ['commit', '+v2'],
    ['staged', '+staged'],
    ['unstaged', '+draft'],
    ['untracked', '+untracked'],
  ]) {
    expect(read('patch', { path: group === 'untracked' ? 'new.txt' : path, group }).diff).toContain(
      line,
    );
  }
  expect(read('file', { path: 'private', view: 'working' }).error).toBeTruthy();
  expect(git('rev-parse', 'HEAD')).toBe(current);
  expect(git('status', '--porcelain')).toBe(before);
});
test('review includes historical text but never returns matched values or follows symlinks', () => {
  const { git, write, read, root } = checkout();
  const sample = 'local-fixture-' + 'x'.repeat(25);
  write('past.txt', 'api_key=' + sample);
  git('add', '.');
  git('commit', '-qm', 'First');
  git('rm', '-q', 'past.txt');
  write('README.md', '![missing](absent.png)\n');
  symlinkSync('/etc/passwd', join(root, 'link'));
  git('add', '.');
  git('commit', '-qm', 'Remove old file');
  const report = read('review');
  expect(report.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'Possible credential', where: 'History' }),
      expect.objectContaining({ kind: 'Missing README target' }),
      expect.objectContaining({ kind: 'Missing root license' }),
    ]),
  );
  expect(JSON.stringify(report)).not.toContain(sample);
  for (const view of ['committed', 'working', 'staged']) {
    expect(Buffer.from(read('file', { path: 'link', view }).data, 'base64').toString()).toBe(
      '/etc/passwd',
    );
    for (const path of ['../secret', '.git/config', '/etc/passwd', 'link/shadow'])
      expect(read('file', { path, view }).error).toBeTruthy();
  }
  expect(read('tree', { rev: '--help' }).error).toBeTruthy();
  expect(read('overview', { allowedRoots: ['/unrelated'] }).error).toBeTruthy();
});
