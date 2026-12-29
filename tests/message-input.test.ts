import { test, expect, vi } from 'vitest';
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { attachmentsSchema, messageInput } from '../server/message-input.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
import { Store } from '../server/store.js';
const url =
  'data:image/png;base64,' +
  readFileSync(new URL('../public/app-icon-512.png', import.meta.url)).toString('base64');
test('validates image content, total size; accepts images without text', () => {
  expect(messageInput('', [{ url }])).toEqual([{ type: 'image', url }]);
  expect(messageInput('hello', [{ url }])).toEqual([
    { type: 'text', text: 'hello', text_elements: [] },
    { type: 'image', url },
  ]);
  for (const bad of [
    'https://example.com/image.png',
    'data:image/svg+xml;base64,PHN2Zz4=',
    url.replace('image/png', 'image/jpeg'),
    'data:image/png;base64,dGV4dA==',
  ])
    expect(() => messageInput('', [{ url: bad }])).toThrow();
  expect(() => messageInput('')).toThrow('Message or image required');
  expect(messageInput('', attachmentsSchema.parse(Array(6).fill({ url })))).toHaveLength(6);
  const large =
    'data:image/png;base64,' +
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(11 * 1024 * 1024),
    ]).toString('base64');
  expect(messageInput('', [{ url: large }])).toEqual([{ type: 'image', url: large }]);
  expect(() => messageInput('', [{ url: large }, { url: large }])).toThrow('total 20 MB');
});
test('send and steer forward image inputs to the selected daemon without changing permissions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-attachments-')),
    store = new Store(dir),
    app = Fastify({ bodyLimit: 7 * 1024 * 1024 });
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const request = vi.spyOn(CodexConnection.prototype, 'request').mockResolvedValue({});
  try {
    await app.register(websocket);
    const host = {
      id: 'manager',
      name: 'Manager',
      target: 'test',
      codex: '/codex',
      socket: '/socket',
      roots: ['/home'],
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
    const url =
      'data:image/png;base64,' +
      Buffer.concat([
        readFileSync(new URL('../public/app-icon-512.png', import.meta.url)),
        Buffer.alloc(6 * 1024 * 1024),
      ]).toString('base64');
    for (const action of ['send', 'steer']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/sessions/action',
        payload: {
          host: 'manager',
          threadId: 'thread',
          action,
          turnId: 'active',
          images: [{ url }],
        },
      });
      expect(response.statusCode).toBe(200);
      expect(request).toHaveBeenLastCalledWith(action === 'send' ? 'turn/start' : 'turn/steer', {
        threadId: 'thread',
        input: [{ type: 'image', url }],
        ...(action === 'steer' ? { expectedTurnId: 'active' } : {}),
      });
    }
    const payload = {
      host: 'manager',
      threadId: 'thread',
      action: 'steer',
      turnId: 'done',
      text: 'follow up',
      images: [{ url }],
      model: 'test',
      effort: 'high',
    };
    request
      .mockClear()
      .mockRejectedValueOnce(new Error('no active turn to steer'))
      .mockResolvedValueOnce({ turn: { id: 'next' } });
    const sent = await app.inject({ method: 'POST', url: '/api/sessions/action', payload });
    expect(sent.json()).toEqual({ turn: { id: 'next' } });
    const input = messageInput(payload.text, payload.images);
    expect(request.mock.calls).toEqual([
      ['turn/steer', { threadId: 'thread', expectedTurnId: 'done', input }],
      ['turn/start', { threadId: 'thread', input, model: 'test', effort: 'high' }],
    ]);
    for (const reason of [
      'Connection lost; operation outcome unknown.',
      'Daemon timeout',
      'active turn mismatch',
    ]) {
      request.mockClear().mockRejectedValueOnce(new Error(reason));
      const failed = await app.inject({ method: 'POST', url: '/api/sessions/action', payload });
      expect(failed.statusCode).toBeGreaterThanOrEqual(400);
      expect(request).toHaveBeenCalledTimes(1);
    }
    const videoId = 'da8bcbca-7341-47e3-b8b0-14b92409309c',
      videoDir = join(dir, 'videos', videoId);
    mkdirSync(videoDir, { recursive: true });
    writeFileSync(
      join(videoDir, 'metadata.json'),
      JSON.stringify({
        id: videoId,
        host: 'manager',
        threadId: 'thread',
        name: 'test.mov',
        duration: 60,
        hasAudio: true,
        path: '/home/upload/original',
      }),
    );
    for (const n of [1, 2])
      writeFileSync(join(videoDir, `sheet-${n}.jpg`), Buffer.from('test sheet'));
    for (const action of ['send', 'steer']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/sessions/action',
        payload: {
          host: 'manager',
          threadId: 'thread',
          action,
          turnId: 'active',
          videos: [videoId],
        },
      });
      expect(response.statusCode).toBe(200);
      expect(request).toHaveBeenLastCalledWith(action === 'send' ? 'turn/start' : 'turn/steer', {
        threadId: 'thread',
        input: [
          {
            type: 'text',
            text: expect.stringContaining('NOT been transcribed'),
            text_elements: [],
          },
          ...Array.from({ length: 2 }, () => ({
            type: 'image',
            url: expect.stringContaining('data:image/jpeg;base64,'),
          })),
        ],
        ...(action === 'steer' ? { expectedTurnId: 'active' } : {}),
      });
    }
    request.mockClear();
    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/sessions/action',
      payload: { host: 'manager', threadId: 'another', action: 'send', videos: [videoId] },
    });
    expect(mismatch.statusCode).toBeGreaterThanOrEqual(400);
    expect(request).not.toHaveBeenCalled();
    request.mockClear();
    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions/action',
      payload: {
        host: 'manager',
        threadId: 'thread',
        action: 'send',
        images: [{ url: 'https://example.com/image.png' }],
      },
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(request).not.toHaveBeenCalled();
  } finally {
    await app.close();
    store.close();
    connect.mockRestore();
    request.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
