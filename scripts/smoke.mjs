// Exercise the compiled server against disposable storage, never the user's config.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

process.env.WORKSPACE_NO_START = '1';
const { buildApp } = await import('../dist/server/main.js');
const { configSchema } = await import('../dist/server/config.js');
const dataDir = mkdtempSync(join(tmpdir(), 'workspace-smoke-'));
let app;
try {
  const example = JSON.parse(readFileSync('ops/config.example.json', 'utf8'));
  const config = configSchema.parse({ ...example, dataDir });
  assert.deepEqual(config.hosts, []);
  assert.deepEqual(config.plugins, []);
  assert.equal(config.machineQueue, undefined);
  assert.equal(config.hostsFile, undefined);
  assert.equal(config.catalogueFile, undefined);
  app = await buildApp(config);
  const tokenPath = join(dataDir, 'setup-token');
  assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
  assert.equal((await app.inject('/api/state')).statusCode, 401);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: { origin: config.origin },
    payload: {
      token: readFileSync(tokenPath, 'utf8').trim(),
      password: randomBytes(24).toString('hex'),
    },
  });
  assert.equal(setup.statusCode, 200);
  assert.equal(existsSync(tokenPath), false);
  const cookie = setup.cookies[0];
  assert.ok(cookie.httpOnly);
  const result = await app.inject({ url: '/api/state', cookies: { [cookie.name]: cookie.value } });
  assert.equal(result.statusCode, 200);
  const state = result.json();
  assert.deepEqual(state.hosts, []);
  assert.deepEqual(state.plugins, []);
  assert.equal(state.defaultPermission, 'workspace');
  for (const file of readdirSync('dist/public/assets').filter((f) => f.endsWith('.js'))) {
    const source = readFileSync(join('dist/public/assets', file), 'utf8');
    assert.ok(!source.includes('file://' + process.cwd() + '/'), 'Build path leaked in ' + file);
  }
  const page = await app.inject('/');
  assert.equal(page.statusCode, 200);
  const bundles = page.body.match(/assets\/[\w.-]+\.(?:js|css)\b/g) ?? [];
  assert.ok(bundles.some((x) => x.endsWith('.js')) && bundles.some((x) => x.endsWith('.css')));
  for (const path of bundles) {
    const asset = await app.inject('/' + path);
    assert.equal(asset.statusCode, 200);
    assert.match(asset.headers['content-type'], path.endsWith('.js') ? /javascript/ : /text\/css/);
  }
  console.log('Compiled first run, setup, session, permissions and assets passed.');
} finally {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
}
