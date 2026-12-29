import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
test('fresh threads use the existing attachment until their first turn, recover loaded drafts after reconnect and surface resume failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-fresh-')),
    store = new Store(dir),
    app = Fastify();
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const response = {
    thread: { id: 'fresh', turns: [] },
    model: 'current-model',
    reasoningEffort: 'high',
  };
  const request = vi
    .spyOn(CodexConnection.prototype, 'request')
    .mockImplementation(async (method) => {
      if (method === 'thread/start') return response;
      throw new Error('no rollout found for thread id fresh');
    });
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
          { id: 'sample', host: host.id, name: 'Sample', path: '/root/sample-clone', previews: [] },
        ],
      },
      store,
      () => true,
    );
    const post = (path: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/sessions/' + path, payload });
    expect((await post('new', { project: 'sample' })).statusCode).toBe(200);
    const open = await post('open', { host: host.id, threadId: 'fresh' });
    expect(open.statusCode).toBe(200);
    expect(open.json()).toMatchObject({
      ...response,
      initialTurnsPage: { data: [], nextCursor: null },
    });
    expect(request.mock.calls.map((c) => c[0])).toEqual(['thread/start']);
    (connect.mock.contexts[0] as unknown as CodexConnection).emit('event', {
      method: 'turn/started',
      params: { threadId: 'fresh', turn: { id: 'turn' } },
    });
    const turn = {
      id: 'turn',
      items: [],
      itemsView: 'notLoaded',
      status: 'completed',
      error: null,
      startedAt: 1,
      completedAt: 2,
      durationMs: 1000,
    };
    request
      .mockResolvedValueOnce({
        thread: { id: 'fresh' },
        initialTurnsPage: { data: [turn], nextCursor: null },
      })
      .mockResolvedValueOnce({ data: [turn], nextCursor: null })
      .mockResolvedValueOnce({ data: [], nextCursor: null, backwardsCursor: null });
    expect(
      (await post('open', { host: host.id, threadId: 'fresh' })).json().initialTurnsPage.data[0],
    ).toMatchObject({ id: 'turn', items: [] });
    expect(request.mock.calls.find((c) => c[0] === 'thread/resume')).toEqual([
      'thread/resume',
      {
        threadId: 'fresh',
        excludeTurns: true,
        initialTurnsPage: { limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' },
      },
    ]);
    // Legacy turn cursors still work; payload hydration uses bounded item pages.
    request
      .mockResolvedValueOnce({ data: [{ ...turn, id: 'older' }], nextCursor: 'next-page' })
      .mockResolvedValueOnce({ data: [], nextCursor: null, backwardsCursor: null });
    const history = await post('history', {
      host: host.id,
      threadId: 'fresh',
      cursor: 'older-page',
    });
    expect(history.json()).toMatchObject({
      data: [{ id: 'older', activity: null, items: [] }],
      nextCursor: 'next-page',
    });
    expect(request.mock.calls.at(-2)).toEqual([
      'thread/turns/list',
      {
        threadId: 'fresh',
        cursor: 'older-page',
        limit: 1,
        sortDirection: 'desc',
        itemsView: 'notLoaded',
      },
    ]);
    expect(
      (await post('open', { host: host.id, threadId: 'unknown' })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    // The current daemon must confirm that the draft still exists after reconnect.
    await post('new', { project: 'sample' });
    (connect.mock.contexts[0] as unknown as CodexConnection).epoch++;
    expect(
      (await post('open', { host: host.id, threadId: 'fresh' })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    const reconnectedThread = { id: 'fresh', status: { type: 'idle' }, turns: [] };
    request
      .mockRejectedValueOnce(new Error('no rollout found for thread id fresh'))
      .mockResolvedValueOnce({ thread: reconnectedThread });
    expect((await post('open', { host: host.id, threadId: 'fresh' })).json()).toMatchObject({
      thread: reconnectedThread,
      model: 'current-model',
      initialTurnsPage: { data: [], nextCursor: null },
    });
    expect(request).toHaveBeenLastCalledWith('thread/read', {
      threadId: 'fresh',
      includeTurns: false,
    });
    request
      .mockRejectedValueOnce(new Error('no rollout found for thread id fresh'))
      .mockResolvedValueOnce({ thread: reconnectedThread });
    expect((await post('open', { host: host.id, threadId: 'fresh' })).statusCode).toBe(200);
  } finally {
    await app.close();
    store.close();
    connect.mockRestore();
    request.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
