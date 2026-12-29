import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
test('project conversations use the saved host and directory, with pagination and recency sorting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-projects-')),
    store = new Store(dir),
    app = Fastify();
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const request = vi
    .spyOn(CodexConnection.prototype, 'request')
    .mockResolvedValue({ data: [], nextCursor: null });
  try {
    await app.register(websocket);
    const host = {
      id: 'example-dev',
      name: 'Dev host',
      target: 'root@test',
      codex: '/root/codex',
      socket: '/root/socket',
      roots: ['/root'],
    };
    await workspaceRoutes(
      app,
      {
        origin: 'http://localhost',
        port: 4319,
        bind: '127.0.0.1',
        dataDir: dir,
        catalogueFile: join(dir, 'missing'),
        hosts: [host],
        projects: [
          {
            id: 'sample',
            host: 'example-dev',
            name: 'Sample',
            path: '/root/sample-clone',
            previews: [],
          },
        ],
      },
      store,
      () => true,
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects/sessions',
      payload: { project: 'sample', limit: 5, cursor: 'older' },
    });
    expect(response.statusCode).toBe(200);
    expect(request).toHaveBeenCalledWith('thread/list', {
      cwd: '/root/sample-clone',
      limit: 5,
      cursor: 'older',
      archived: false,
      sourceKinds: [],
      modelProviders: [],
      sortKey: 'updated_at',
    });
    expect((request.mock.contexts[0] as unknown as CodexConnection).host.id).toBe('example-dev');
    const repository = { commonDir: '/root/sample-clone/.git', root: '/root/sample-clone' };
    store.set('projects', [
      {
        id: 'sample',
        host: 'example-dev',
        name: 'Sample',
        path: '/root/sample-clone',
        previews: [],
        repository,
      },
      {
        id: 'branch',
        host: 'example-dev',
        name: 'sample-clone',
        path: '/root/.codex/worktrees/a/sample-clone',
        previews: [],
        repository,
      },
    ]);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/projects/sessions',
          payload: { project: 'branch', limit: 5, cursor: 'older' },
        })
      ).statusCode,
    ).toBe(200);
    expect(request).toHaveBeenLastCalledWith('thread/list', {
      cwd: ['/root/sample-clone', '/root/.codex/worktrees/a/sample-clone'],
      limit: 5,
      cursor: 'older',
      archived: false,
      sourceKinds: [],
      modelProviders: [],
      sortKey: 'updated_at',
    });
    expect((await app.inject('/api/state')).json().projects).toHaveLength(1);
    request.mockClear();
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/sessions/action',
          payload: { host: 'example-dev', threadId: 'archived-chat', action: 'unarchive' },
        })
      ).statusCode,
    ).toBe(200);
    expect(request).toHaveBeenLastCalledWith('thread/unarchive', { threadId: 'archived-chat' });
    request.mockClear();
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/projects/sessions',
          payload: { project: 'missing' },
        })
      ).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(request).not.toHaveBeenCalled();
  } finally {
    await app.close();
    store.close();
    connect.mockRestore();
    request.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
