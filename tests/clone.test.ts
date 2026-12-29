import { afterEach, expect, test, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { cloneRoutes } from '../server/clone.js';
import type { Project } from '../src/lib/types.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const url = 'git@git.example.org:group/sub/demo.git';
test('real Git checkout over simulated SSH, including competing destinations and transport failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clone-'));
  dirs.push(dir);
  const repo = join(dir, 'source'),
    root = join(dir, 'root with spaces');
  mkdirSync(root);
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  git('init', '-q');
  writeFileSync(join(repo, 'README.md'), 'hello');
  git('add', 'README.md');
  git('-c', 'user.name=Test', '-c', 'user.email=example@example.org', 'commit', '-qm', 'initial');
  const ssh = join(dir, 'ssh');
  const stub = (body: string) => writeFileSync(ssh, '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
  stub('exec git-upload-pack "$HOME/source"');
  const call = (folder: string, patch: object = {}) => {
    const r = spawnSync('python3', ['server/remote.py'], {
      env: { PATH: dir + ':' + process.env.PATH, HOME: dir },
      input: JSON.stringify({
        op: 'clone',
        url,
        allowed: ['git.example.org'],
        folder,
        root,
        allowedRoots: [root],
        ...patch,
      }),
      encoding: 'utf8',
    });
    return JSON.parse(r.stdout);
  };
  expect(call('demo')).toEqual({ cloned: true });
  expect(readFileSync(join(root, 'demo', 'README.md'), 'utf8')).toBe('hello');
  expect(
    execFileSync('git', ['-C', join(root, 'demo'), 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
    }).trim(),
  ).toBe(url);
  writeFileSync(join(root, 'demo', 'README.md'), 'keep');
  expect(call('demo')).toEqual({ exists: true });
  expect(readFileSync(join(root, 'demo', 'README.md'), 'utf8')).toBe('keep');
  symlinkSync(repo, join(root, 'link'));
  expect(call('link')).toEqual({ exists: true });
  expect(call('../escape').error).toBeTruthy();
  expect(call('bad', { url: 'file:///tmp/repo' }).error).toBeTruthy();
  expect(call('bad', { root: join(root, 'demo') }).error).toBeTruthy();
  stub('mkdir "$HOME/root with spaces/race"; exec git-upload-pack "$HOME/source"');
  expect(call('race')).toEqual({ exists: true });
  expect(readdirSync(join(root, 'race'))).toEqual([]);
  stub('echo "private information" >&2;exit 1');
  expect(call('failure')).toEqual({ error: 'Git clone failed' });
  expect(existsSync(join(root, 'failure'))).toBe(false);
  expect(readdirSync(root).filter((p) => p.startsWith('.raw-clone'))).toEqual([]);
});
test('clone route restricts sources, host and root, preserves projects and never replays a submission', async () => {
  const app = Fastify();
  const host = {
    id: 'demo',
    target: 'dev@test',
    name: 'Demo',
    roots: ['/repos'],
    codex: '/codex',
    socket: '/socket',
  };
  let projects: Project[] = [];
  const run = vi.fn(async () => ({ cloned: true }));
  cloneRoutes(
    app,
    ['git.example.org'],
    (id) => (id === host.id ? host : undefined),
    () => projects,
    (list) => {
      projects = list;
    },
    run,
  );
  const submit = (patch: object = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/projects/clone',
      payload: { host: 'demo', root: '/repos', url, folder: 'demo', ...patch },
    });
  try {
    for (const bad of [
      'https://token@git.example.org/o/p',
      'https://git.example.org/o/p?secret',
      'git@other.example.org:o/p',
      'file:///repos/o/p',
      'ext::shell',
      'https://git.example.org/../p',
      url + '\n',
      url + ';cmd',
    ])
      expect((await submit({ url: bad })).statusCode).toBe(400);
    for (const folder of ['.git', '..', 'a/b', '-o', 'a\n'])
      expect((await submit({ folder })).statusCode).toBe(400);
    expect((await submit({ root: '/repos/child' })).statusCode).toBe(403);
    expect((await submit({ host: 'other' })).statusCode).toBe(403);
    expect((await submit({ allowed: ['other'] })).statusCode).toBe(400);
    expect(run).not.toHaveBeenCalled();
    const saved = await submit();
    expect(saved.json()).toMatchObject({
      host: 'demo',
      path: '/repos/demo',
      repository: { commonDir: '/repos/demo/.git' },
    });
    expect((await submit()).statusCode).toBe(409);
    expect(run).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(projects)).not.toContain(url);
    run.mockRejectedValueOnce(Error('private'));
    const failure = await submit({ folder: 'two', url: 'https://git.example.org/owner/two.git' });
    expect(failure.statusCode).toBe(502);
    expect(failure.body).not.toContain('private');
    expect(projects).toHaveLength(1);
  } finally {
    await app.close();
  }
});
