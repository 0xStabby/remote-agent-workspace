import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
test('account resets forward one idempotent attempt and never retry unknown outcomes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-usage-')),
    store = new Store(dir),
    app = Fastify();
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const request = vi
    .spyOn(CodexConnection.prototype, 'request')
    .mockResolvedValue({ outcome: 'reset' });
  try {
    await app.register(websocket);
    const host = {
      id: 'host',
      name: 'Host',
      target: 'test',
      codex: '/codex',
      socket: '/socket',
      roots: [],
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
        projects: [],
      },
      store,
      () => true,
    );
    const payload = { host: 'host', idempotencyKey: 'd58c5f34-d1fa-4b28-86d3-a00f903b463c' };
    const post = (body: object) =>
      app.inject({ method: 'POST', url: '/api/account/usage/reset', payload: body });
    expect((await post(payload)).json()).toEqual({ outcome: 'reset' });
    expect(request).toHaveBeenLastCalledWith('account/rateLimitResetCredit/consume', {
      idempotencyKey: payload.idempotencyKey,
    });
    expect((await post({ ...payload, creditId: 'chosen-reset' })).statusCode).toBe(200);
    expect(request).toHaveBeenLastCalledWith('account/rateLimitResetCredit/consume', {
      idempotencyKey: payload.idempotencyKey,
      creditId: 'chosen-reset',
    });
    request.mockClear();
    expect((await post({ ...payload, idempotencyKey: 'bad' })).statusCode).toBeGreaterThanOrEqual(
      400,
    );
    expect(request).not.toHaveBeenCalled();
    request.mockRejectedValueOnce(new Error('Outcome unknown'));
    expect((await post(payload)).statusCode).toBe(500);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
    store.close();
    connect.mockRestore();
    request.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
