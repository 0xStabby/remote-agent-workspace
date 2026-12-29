import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
test('forking an edited message uses the exclusive turn boundary, defers goals, and never retries a failed mutation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-fork-')),
    store = new Store(dir),
    app = Fastify();
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const source = {
    cwd: '/alpha',
    model: 'test-model',
    modelProvider: 'openai',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    reasoningEffort: 'high',
    sandbox: { type: 'readOnly', networkAccess: false },
  };
  const request = vi
    .spyOn(CodexConnection.prototype, 'request')
    .mockImplementation(async (method) =>
      method === 'thread/resume'
        ? source
        : { thread: { id: 'fork', forkedFromId: 'original', turns: [] } },
    );
  try {
    await app.register(websocket);
    await workspaceRoutes(
      app,
      {
        origin: 'http://localhost',
        port: 4319,
        bind: '127.0.0.1',
        dataDir: dir,
        catalogueFile: join(dir, 'missing'),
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
        projects: [],
      },
      store,
      () => true,
    );
    const post = (extra: object = {}) =>
      app.inject({
        method: 'POST',
        url: '/api/sessions/action',
        payload: { host: 'h', threadId: 'original', action: 'fork', ...extra },
      });
    expect((await post({ beforeTurnId: 'first' })).json().thread.forkedFromId).toBe('original');
    expect(request.mock.calls.map((c) => c[0])).toEqual([
      'thread/resume',
      'thread/fork',
      'thread/settings/update',
    ]);
    expect(request.mock.calls[1][1]).toMatchObject({
      threadId: 'original',
      beforeTurnId: 'first',
      deferGoalContinuation: true,
      sandbox: 'read-only',
    });
    expect(request.mock.calls[2][1]).toMatchObject({
      threadId: 'fork',
      sandboxPolicy: source.sandbox,
      approvalPolicy: 'never',
      effort: 'high',
    });
    await post();
    expect(request.mock.calls[4][1]).not.toHaveProperty('beforeTurnId');
    request
      .mockResolvedValueOnce(source)
      .mockRejectedValueOnce(new Error('Connection lost; result unknown'));
    expect((await post({ beforeTurnId: 'second' })).statusCode).toBeGreaterThanOrEqual(400);
    expect(request).toHaveBeenCalledTimes(8);
    expect((await post({ beforeTurnId: '' })).statusCode).toBeGreaterThanOrEqual(400);
    expect(request).toHaveBeenCalledTimes(8);
    const custom = {
      ...source,
      sandbox: {
        type: 'workspaceWrite',
        writableRoots: ['/extra'],
        networkAccess: true,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    };
    request
      .mockResolvedValueOnce(custom)
      .mockResolvedValueOnce({ thread: { id: 'custom-fork' } })
      .mockResolvedValueOnce({});
    await post({ beforeTurnId: 'second' });
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
      threadId: 'custom-fork',
      sandboxPolicy: custom.sandbox,
    });
    request
      .mockResolvedValueOnce(source)
      .mockResolvedValueOnce({ thread: { id: 'orphan' } })
      .mockRejectedValueOnce(new Error('Disconnected'));
    const failed = await post({ beforeTurnId: 'second' });
    expect(failed.statusCode).toBeGreaterThanOrEqual(400);
    expect(failed.json().message).toContain('Fork orphan was created');
    expect(request).toHaveBeenCalledTimes(14);
    for (const beforeTurnId of [undefined, 'interrupted']) {
      const full = { ...source, sandbox: { type: 'dangerFullAccess' } };
      request
        .mockResolvedValueOnce(full)
        .mockResolvedValueOnce({ thread: { id: 'full-fork' } })
        .mockResolvedValueOnce({});
      expect((await post({ beforeTurnId })).statusCode).toBe(200);
      expect(request.mock.calls.at(-2)?.[1]).toMatchObject({
        sandbox: 'danger-full-access',
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
      });
    }
    const named = {
      ...custom,
      activePermissionProfile: { id: 'project-limited' },
      runtimeWorkspaceRoots: ['/alpha', '/extra'],
    };
    request
      .mockResolvedValueOnce(named)
      .mockResolvedValueOnce({ thread: { id: 'named-fork' } })
      .mockResolvedValueOnce({});
    expect((await post()).statusCode).toBe(200);
    expect(request.mock.calls.at(-2)?.[1]).toMatchObject({
      permissions: 'project-limited',
      runtimeWorkspaceRoots: named.runtimeWorkspaceRoots,
    });
    expect(request.mock.calls.at(-2)?.[1]).not.toHaveProperty('sandbox');
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ permissions: 'project-limited' });
    expect(request.mock.calls.at(-1)?.[1]).not.toHaveProperty('sandboxPolicy');
    expect(
      request.mock.calls.every(
        ([method]) => !['turn/start', 'thread/rollback', 'thread/revert'].includes(method),
      ),
    ).toBe(true);
  } finally {
    await app.close();
    store.close();
    connect.mockRestore();
    request.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
