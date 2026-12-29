import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
vi.mock('../server/remote.js', () => ({ remote: vi.fn(async () => ({ entries: [] })) }));
test('existing previews absent from the catalogue do not block additions; new links still require catalogue approval', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-previews-')),
    store = new Store(dir),
    app = Fastify();
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const catalogueFile = join(dir, 'catalogue.json');
  writeFileSync(
    catalogueFile,
    JSON.stringify([{ name: 'Example Store', status: 'ready', url: 'https://shop.example.test' }]),
  );
  const project = {
    id: 'infra',
    host: 'h',
    name: 'Infrastructure',
    path: '/infra',
    previews: ['https://home.example.test'],
  };
  try {
    await app.register(websocket);
    await workspaceRoutes(
      app,
      {
        origin: 'http://localhost',
        port: 4319,
        bind: '127.0.0.1',
        dataDir: dir,
        catalogueFile,
        hosts: [
          {
            id: 'h',
            name: 'Manager',
            target: 'test',
            codex: '/codex',
            socket: '/socket',
            roots: ['/'],
          },
        ],
        projects: [project],
      },
      store,
      () => true,
    );
    const post = (previews: string[], extra: object = {}) =>
      app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: { ...project, previews, ...extra },
      });
    const added = await post([...project.previews, 'https://shop.example.test']);
    expect(added.statusCode).toBe(200);
    expect(added.json().previews).toEqual([...project.previews, 'https://shop.example.test']);
    expect(
      (await post([...project.previews, 'https://unknown.example.test'])).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await post(project.previews, { path: '/other', id: 'other' })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect((await post(['https://shop.example.test'])).statusCode).toBe(200);
    expect((await post(project.previews)).statusCode).toBeGreaterThanOrEqual(400);
  } finally {
    await app.close();
    store.close();
    connect.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
