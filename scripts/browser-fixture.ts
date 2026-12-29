import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.WORKSPACE_NO_START = '1';
const { buildApp } = await import('../server/main.js');
const dataDir = mkdtempSync(join(tmpdir(), 'cw-browser-'));
writeFileSync(join(dataDir, 'setup-token'), 'browser-test-token-only', { mode: 0o600 });
const app = await buildApp({
  origin: 'http://127.0.0.1:4319',
  port: 4319,
  bind: '127.0.0.1',
  dataDir,
  catalogueFile: process.env.WORKSPACE_TEST_CATALOGUE || join(dataDir, 'missing.json'),
  hosts: [],
  projects: [],
});
await app.listen({ host: '127.0.0.1', port: 4319 });
