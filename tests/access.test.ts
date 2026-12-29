import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { caddyfile, hostname, privateIPv4 } from '../server/access.js';
import example from '../ops/config.example.json';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'workspace-access-'));
  dirs.push(cwd);
  mkdirSync(join(cwd, 'ops'));
  const file = join(cwd, 'config.local.json');
  writeFileSync(join(cwd, 'ops/config.example.json'), JSON.stringify(example));
  writeFileSync(
    join(cwd, 'tailscale'),
    `#!/bin/sh
case "$1 $2" in
 'status --json') echo "$TEST_NODE";;
 'serve status') echo "$TEST_SERVE";;
 *) exit 1;;
esac\n`,
    { mode: 0o700 },
  );
  writeFileSync(join(cwd, 'caddy'), '#!/bin/sh\ntest "$1" = version\n', { mode: 0o700 });
  const run = (args: string[], host = 'desk.example.ts.net.', serve = {}) => {
    const env = {
      ...process.env,
      WORKSPACE_CONFIG: '',
      PATH: cwd + ':' + process.env.PATH,
      TEST_NODE: JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: host, TailscaleIPs: ['100.80.1.4'] },
      }),
      TEST_SERVE: JSON.stringify(serve),
    };
    return spawnSync(
      process.execPath,
      [resolve('node_modules/tsx/dist/cli.mjs'), resolve('scripts/configure.ts'), ...args],
      { cwd, env, encoding: 'utf8', timeout: 8000 },
    );
  };
  return { file, run, read: () => JSON.parse(readFileSync(file, 'utf8')) };
}

test('unattended setup stays local and reconfiguration preserves unrelated fields', () => {
  const { file, run, read } = fixture();
  expect(run([]).status).toBe(0);
  expect(read()).toEqual(example);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const customized = { ...example, port: 4567, custom: 'preserve', defaultPermission: 'read-only' };
  writeFileSync(file, JSON.stringify(customized));
  expect(run(['--private']).status).toBe(1);
  expect(read()).toEqual(customized);
  expect(run(['--configure', '--domain', 'Desk.Example.org']).status).toBe(0);
  expect(read()).toEqual({ ...customized, origin: 'https://desk.example.org' });
  expect(run(['--configure', '--local']).status).toBe(0);
  expect(read().origin).toBe('http://127.0.0.1:4567');
});
test('Tailscale uses foreground Serve and refuses a conflicting route', () => {
  const { run, read } = fixture();
  expect(run(['--private']).status).toBe(0);
  expect(read()).toMatchObject({
    origin: 'https://desk.example.ts.net',
    access: { type: 'serve' },
  });
  const before = read();
  expect(
    run(['--configure', '--private'], 'other.example.ts.net', { Web: { existing: true } }).status,
  ).toBe(1);
  expect(read()).toEqual(before);
});
test('Headscale selects a private Caddy listener and can return to local mode', () => {
  const { run, read } = fixture();
  expect(run(['--private'], 'desk.mesh.example.').status).toBe(0);
  expect(read()).toMatchObject({
    origin: 'https://desk.mesh.example:8443',
    access: { type: 'caddy', address: '100.80.1.4' },
  });
  expect(run(['--configure', '--local']).status).toBe(0);
  expect(read()).toEqual(example);
});
test('managed proxy cannot bind a wildcard or public address or inject directives', () => {
  for (const ip of ['0.0.0.0', '127.0.0.1', '::', '8.8.8.8', '100.128.0.1', '10.1.1.1\nbind'])
    expect(privateIPv4(ip)).toBe(false);
  for (const name of [
    '*.example.org',
    'host',
    'bad name.org',
    'bad.example\n{',
    'user@site.example',
    'site.example/',
    'site.example:443',
  ])
    expect(() => hostname(name)).toThrow();
  expect(() => caddyfile('https://desk.example:8443', '0.0.0.0', 4310)).toThrow();
  const text = caddyfile('https://desk.example:8443', '192.168.1.4', 4567);
  for (const directive of [
    'bind 192.168.1.4',
    'tls internal',
    'admin off',
    'skip_install_trust',
    'auto_https disable_redirects',
    'reverse_proxy 127.0.0.1:4567',
  ])
    expect(text).toContain(directive);
});
