import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
import { permissionSettings, permissionMode } from '../src/lib/permissions.js';
test('new threads default to workspace access; changes reach the daemon and fresh-thread cache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-permissions-')),
    store = new Store(dir),
    app = Fastify();
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const request = vi
    .spyOn(CodexConnection.prototype, 'request')
    .mockImplementation(async (method) =>
      method === 'thread/start'
        ? {
            thread: { id: 'fresh', turns: [] },
            approvalPolicy: 'never',
            sandbox: { type: 'dangerFullAccess' },
          }
        : {},
    );
  try {
    await app.register(websocket);
    const host = {
      id: 'host',
      name: 'Host',
      target: 'test',
      codex: '/codex',
      socket: '/socket',
      roots: ['/project'],
    };
    await workspaceRoutes(
      app,
      {
        plugins: [],
        origin: 'http://localhost',
        port: 4319,
        bind: '127.0.0.1',
        dataDir: dir,
        catalogueFile: join(dir, 'missing'),
        hosts: [host],
        projects: [
          { id: 'project', host: host.id, name: 'Project', path: '/project', previews: [] },
        ],
      },
      store,
      () => true,
    );
    const post = (path: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/sessions/' + path, payload });
    await post('new', { project: 'project' });
    expect(request).toHaveBeenLastCalledWith('thread/start', {
      cwd: '/project',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      model: undefined,
    });
    expect((await app.inject('/api/state')).json()).toMatchObject({
      defaultPermission: 'workspace',
      plugins: [],
    });
    const target = { host: 'host', threadId: 'fresh' };
    for (const mode of ['workspace', 'read-only', 'full'] as const) {
      expect((await post('permissions', { ...target, permissionMode: mode })).statusCode).toBe(200);
      expect(request).toHaveBeenLastCalledWith('thread/settings/update', {
        threadId: 'fresh',
        ...permissionSettings(mode),
      });
      expect(permissionMode((await post('open', target)).json())).toBe(mode);
    }
    request.mockRejectedValueOnce(new Error('Connection lost; outcome unknown'));
    expect((await post('permissions', { ...target, permissionMode: 'read-only' })).statusCode).toBe(
      500,
    );
    expect(permissionMode((await post('open', target)).json())).toBe('full');
    expect(request.mock.calls.filter((c) => c[0] === 'thread/settings/update')).toHaveLength(4);
    const count = request.mock.calls.length;
    expect(
      (await post('permissions', { ...target, permissionMode: 'invalid' })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(request.mock.calls).toHaveLength(count);
    (connect.mock.contexts[0] as unknown as CodexConnection).emit('event', {
      method: 'thread/settings/updated',
      params: { threadId: 'fresh', threadSettings: permissionSettings('workspace') },
    });
    expect(permissionMode((await post('open', target)).json())).toBe('workspace');
    await app.inject({
      method: 'POST',
      url: '/api/preferences/model',
      payload: { model: 'gpt-6.2-sol' },
    });
    await post('new', { project: 'project', permissionMode: 'read-only' });
    expect(request).toHaveBeenLastCalledWith('thread/start', {
      cwd: '/project',
      approvalPolicy: 'never',
      sandbox: 'read-only',
      model: 'gpt-6.2-sol',
    });
  } finally {
    await app.close();
    store.close();
    connect.mockRestore();
    request.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('custom policies are not misrepresented as standard permission modes', () => {
  expect(
    permissionMode({ sandbox: { type: 'dangerFullAccess' }, approvalPolicy: 'on-request' }),
  ).toBe('custom');
  expect(
    permissionMode({ sandbox: { type: 'readOnly', networkAccess: true }, approvalPolicy: 'never' }),
  ).toBe('custom');
  expect(permissionMode({})).toBe('custom');
});
test('managed hosts never inherit full access and only opted-in guests may request it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'raw-policy-')),
    store = new Store(dir),
    app = Fastify();
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const request = vi
    .spyOn(CodexConnection.prototype, 'request')
    .mockResolvedValue({ thread: { id: 'demo', turns: [] } });
  try {
    await app.register(websocket);
    const hosts = (['workspace', 'allow-full', undefined] as const).map((agentAccess, i) => ({
      id: 'host' + i,
      name: 'Example',
      target: 'test',
      codex: '/codex',
      socket: '/socket',
      roots: ['/project'],
      agentAccess,
    }));
    await workspaceRoutes(
      app,
      {
        plugins: [],
        origin: 'http://localhost',
        port: 4319,
        bind: '127.0.0.1',
        dataDir: dir,
        catalogueFile: join(dir, 'missing'),
        hosts,
        defaultPermission: 'full',
        projects: hosts.map((h) => ({
          id: h.id,
          host: h.id,
          name: h.name,
          path: '/project',
          previews: [],
        })),
      },
      store,
      () => true,
    );
    const post = (path: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/sessions/' + path, payload });
    for (const h of hosts) {
      expect((await post('new', { project: h.id })).statusCode).toBe(200);
      expect(request).toHaveBeenLastCalledWith(
        'thread/start',
        expect.objectContaining({
          sandbox: h.agentAccess ? 'workspace-write' : 'danger-full-access',
        }),
      );
      const count = request.mock.calls.length;
      const responses = [
        await post('new', { project: h.id, permissionMode: 'full' }),
        await post('permissions', { host: h.id, threadId: 'demo', permissionMode: 'full' }),
      ];
      if (h.agentAccess === 'workspace') {
        expect(request.mock.calls).toHaveLength(count);
        for (const r of responses) expect(r.body).toContain('operator opt-in');
      } else for (const r of responses) expect(r.statusCode).toBe(200);
    }
  } finally {
    await app.close();
    store.close();
    request.mockRestore();
    connect.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
