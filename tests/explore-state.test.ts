import { test, expect } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import {
  readExplore,
  applyExplore,
  recordExploreActivity,
  exploreStateRoutes,
  removeExplorePin,
} from '../server/explore-state';
import { sessionPreview } from '../server/session-preview';
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'cw-explore-')),
    store = new Store(dir);
  return {
    store,
    dir,
    close: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test('migrates legacy reading once, merges independent device updates, and survives reopening', () => {
  const s = setup();
  try {
    s.store.set('preferences', { seen: { 'h:a': 10 }, pins: ['h:a'] });
    const initial = readExplore(s.store);
    expect(initial.threads['h:a'].pinned).toBe(true);
    applyExplore(s.store, { kind: 'view', key: 'h:a', through: 20, baseRevision: 0 });
    applyExplore(s.store, { kind: 'view', key: 'h:b', through: 30, baseRevision: 0 });
    applyExplore(s.store, { kind: 'settings', patch: { host: 'h' } });
    applyExplore(s.store, { kind: 'settings', patch: { scope: 'unread' } });
    applyExplore(s.store, { kind: 'wall', key: 'h:a', value: true });
    applyExplore(s.store, { kind: 'wall', key: 'h:b', value: true });
    const state = readExplore(s.store);
    expect(state.threads['h:a'].seenThrough).toBe(20);
    expect(state.threads['h:b'].seenThrough).toBe(30);
    expect(state.settings).toMatchObject({ host: 'h', scope: 'unread', wallKeys: ['h:a', 'h:b'] });
    s.store.set('preferences', { seen: {}, pins: [] });
    expect(readExplore(s.store)).toEqual(state);
    const reopened = new Store(s.dir);
    try {
      expect(readExplore(reopened)).toEqual(state);
    } finally {
      reopened.close();
    }
  } finally {
    s.close();
  }
});
test('a delayed read cannot undo a newer unread intent, while a fresh read can', () => {
  const s = setup();
  try {
    applyExplore(s.store, { kind: 'view', key: 'h:a', through: 100, baseRevision: 0 });
    const unread = applyExplore(s.store, { kind: 'unread', key: 'h:a' });
    applyExplore(s.store, { kind: 'view', key: 'h:a', through: 200, baseRevision: 0 });
    expect(readExplore(s.store).threads['h:a'].seenThrough).toBe(0);
    applyExplore(s.store, {
      kind: 'read-many',
      entries: [
        { key: 'h:a', through: 300 },
        { key: 'h:b', through: 50 },
      ],
      baseRevision: 0,
    });
    expect(readExplore(s.store).threads['h:a'].seenThrough).toBe(0);
    expect(readExplore(s.store).threads['h:b'].seenThrough).toBe(50);
    applyExplore(s.store, {
      kind: 'view',
      key: 'h:a',
      through: 200,
      baseRevision: unread.revision,
    });
    expect(readExplore(s.store).threads['h:a'].seenThrough).toBe(200);
  } finally {
    s.close();
  }
});
test('events contain metadata only, deduplicate turns and cap retained history', () => {
  const s = setup();
  try {
    const m = {
      method: 'turn/completed',
      params: {
        threadId: 'a',
        turn: { id: 't', status: 'completed', items: [{ text: 'private transcript' }] },
      },
    };
    recordExploreActivity(s.store, 'h', m);
    expect(recordExploreActivity(s.store, 'h', m)).toBeNull();
    expect(JSON.stringify(readExplore(s.store))).not.toContain('private transcript');
    for (let i = 0; i < 510; i++)
      recordExploreActivity(s.store, 'h', {
        method: 'turn/started',
        params: { threadId: 'a', turn: { id: String(i) } },
      });
    expect(readExplore(s.store).activity).toHaveLength(500);
    applyExplore(s.store, { kind: 'pin', key: 'h:a', value: true });
    applyExplore(s.store, { kind: 'wall', key: 'h:a', value: true });
    expect(removeExplorePin(s.store, 'h:a')?.threads['h:a'].pinned).toBe(false);
    expect(readExplore(s.store).settings.wallKeys).toEqual([]);
    expect(readExplore(s.store).threads['h:a'].archived).toBe(true);
    removeExplorePin(s.store, 'h:a', false);
    expect(readExplore(s.store).threads['h:a'].archived).toBe(false);
  } finally {
    s.close();
  }
});
test('API validates operations and publishes committed revisions', async () => {
  const s = setup(),
    app = Fastify(),
    published: any[] = [];
  exploreStateRoutes(app, s.store, (state) => published.push(state));
  app.setErrorHandler((_e, _r, reply) => reply.code(400).send({ error: 'Invalid input' }));
  try {
    const post = (body: any) =>
      app.inject({ method: 'POST', url: '/api/explore-state', payload: body });
    expect(
      (await post({ kind: 'pin', key: 'h:a', value: true, transcript: 'secret' })).statusCode,
    ).toBe(400);
    expect(
      (await post({ kind: 'view', key: 'h:a', through: -1, baseRevision: 0 })).statusCode,
    ).toBe(400);
    expect(published).toHaveLength(0);
    const good = await post({ kind: 'pin', key: 'h:a', value: true });
    expect(good.statusCode).toBe(200);
    expect(published[0]).toEqual(good.json());
    expect((await app.inject('/api/explore-state')).json()).toEqual(good.json());
  } finally {
    await app.close();
    s.close();
  }
});
test('latest-turn preview trims content and excludes binary/tool payloads', () => {
  const preview = sessionPreview({
    data: [
      {
        id: 't',
        status: 'completed',
        items: [
          {
            type: 'userMessage',
            content: [
              { type: 'text', text: 'hello' },
              { type: 'image', data: 'secret-binary' },
            ],
          },
          { type: 'commandExecution', output: 'private tool output' },
          { type: 'agentMessage', text: 'x'.repeat(5000) },
        ],
      },
    ],
  });
  expect(preview.messages[1].text).toHaveLength(2500);
  expect(preview.operation).toBe('command Execution');
  expect(JSON.stringify(preview)).not.toMatch(/secret-binary|private tool output/);
});

test('notification history persists metadata, retains read entries, and protects newer unread intent', () => {
  const s = setup();
  try {
    const complete = (id: string) =>
      recordExploreActivity(s.store, 'h', {
        method: 'turn/completed',
        params: {
          threadId: 'a',
          turn: { id, status: 'completed', items: [{ text: 'secret reply' }] },
        },
      });
    complete('one');
    const initial = readExplore(s.store),
      id = initial.notifications![0].id;
    expect(initial.notifications).toHaveLength(1);
    expect(initial.notifications![0].read).toBe(false);
    applyExplore(s.store, {
      kind: 'notification-read',
      ids: [id],
      read: true,
      baseRevision: initial.revision,
    });
    const unread = applyExplore(s.store, {
      kind: 'notification-read',
      ids: [id],
      read: false,
      baseRevision: initial.revision,
    });
    applyExplore(s.store, {
      kind: 'notification-read',
      ids: [id],
      read: true,
      baseRevision: initial.revision,
    });
    expect(readExplore(s.store).notifications![0].read).toBe(false);
    applyExplore(s.store, {
      kind: 'notification-read',
      ids: [id],
      read: true,
      baseRevision: unread.revision,
    });
    complete('one');
    complete('two');
    const state = readExplore(s.store);
    expect(state.notifications).toHaveLength(2);
    expect(state.notifications![1].read).toBe(true);
    expect(state.notifications![0].read).toBe(false);
    expect(JSON.stringify(state.notifications)).not.toContain('secret reply');
    const reopened = new Store(s.dir);
    try {
      expect(readExplore(reopened).notifications).toEqual(state.notifications);
    } finally {
      reopened.close();
    }
    for (let i = 0; i < 205; i++) complete('cap' + i);
    expect(readExplore(s.store).notifications).toHaveLength(200);
  } finally {
    s.close();
  }
});
test('existing activity migrates as read history without an unread flood', () => {
  const s = setup();
  try {
    s.store.set('explore-state-v1', {
      revision: 2,
      threads: {},
      settings: {},
      activity: [{ id: 'old', key: 'h:a', kind: 'completed', at: 1 }],
    });
    expect(readExplore(s.store).notifications).toEqual([
      { id: 'old', key: 'h:a', at: 1, read: true, unreadRevision: 0 },
    ]);
  } finally {
    s.close();
  }
});

test('recovered completions are retained once and preserve existing read status', () => {
  const s = setup();
  try {
    const op = { kind: 'notification-record', key: 'h:a', turnId: 'recovered' };
    const state = applyExplore(s.store, op);
    applyExplore(s.store, {
      kind: 'notification-read',
      ids: [state.notifications![0].id],
      read: true,
      baseRevision: state.revision,
    });
    applyExplore(s.store, op);
    expect(readExplore(s.store).notifications).toHaveLength(1);
    expect(readExplore(s.store).notifications![0].read).toBe(true);
  } finally {
    s.close();
  }
});
