import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Store } from './store.js';
import {
  emptyExplore,
  type ExploreState,
  type Reading,
  type ActivityEntry,
} from '../src/lib/explore-state.js';
const key = z
  .string()
  .min(3)
  .max(500)
  .regex(/^[^:]+:.+$/)
  .refine((s) => !['__proto__', 'constructor', 'prototype'].includes(s));
const through = z.number().finite().nonnegative();
const entry = z.object({ key, through }).strict();
const operation = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('notification-record'), key, turnId: z.string().min(1).max(500) })
    .strict(),
  z
    .object({
      kind: z.literal('notification-read'),
      ids: z.array(z.string().min(1).max(1500)).max(200),
      read: z.boolean(),
      baseRevision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({ kind: z.literal('view'), key, through, baseRevision: z.number().int().nonnegative() })
    .strict(),
  z
    .object({
      kind: z.literal('read-many'),
      entries: z.array(entry).max(10000),
      baseRevision: z.number().int().nonnegative(),
    })
    .strict(),
  z.object({ kind: z.literal('unread'), key }).strict(),
  z.object({ kind: z.literal('pin'), key, value: z.boolean() }).strict(),
  z.object({ kind: z.literal('wall'), key, value: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal('settings'),
      patch: z
        .object({
          host: z.string().max(200).optional(),
          scope: z
            .enum([
              'all',
              'pinned',
              'open',
              'unread',
              'Running',
              'Needs attention',
              'Idle',
              'Offline',
              'Reconnecting',
            ])
            .optional(),
          wallKeys: z.array(key).max(12).optional(),
          defaultView: z.enum(['map', 'wall', 'atlas', 'timeline']).optional(),
        })
        .strict(),
    })
    .strict(),
]);
const freshReading = (): Reading => ({
  seenThrough: 0,
  unreadRevision: 0,
  lastVisited: 0,
  pinned: false,
});
export function readExplore(store: Store): ExploreState {
  const saved = store.get<ExploreState>('explore-state-v1');
  if (saved) {
    if (!saved.notifications) {
      saved.notifications = saved.activity
        .filter((e) => e.kind === 'completed')
        .slice(0, 200)
        .map((e) => ({ id: e.id, key: e.key, at: e.at, read: true, unreadRevision: 0 }));
      store.set('explore-state-v1', saved);
    }
    return saved;
  }
  const state = emptyExplore(),
    legacy = store.get<any>('preferences') || {};
  for (const [id, value] of Object.entries(legacy.seen || {}))
    if (
      key.safeParse(id).success &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0
    )
      state.threads[id] = { ...freshReading(), seenThrough: value };
  for (const id of legacy.pins || [])
    if (key.safeParse(id).success)
      state.threads[id] = { ...(state.threads[id] || freshReading()), pinned: true };
  store.set('explore-state-v1', state);
  return state;
}
export function legacyReading(state: ExploreState) {
  return {
    seen: Object.fromEntries(Object.entries(state.threads).map(([k, v]) => [k, v.seenThrough])),
    pins: Object.keys(state.threads).filter((k) => state.threads[k].pinned),
  };
}
export function applyExplore(store: Store, input: unknown): ExploreState {
  const op = operation.parse(input),
    state = readExplore(store),
    now = Date.now();
  state.revision++;
  const get = (id: string) => state.threads[id] || (state.threads[id] = freshReading());
  const seen = (id: string, time: number, base: number) => {
    const r = get(id);
    if (base >= r.unreadRevision)
      r.seenThrough = Math.max(r.seenThrough, Math.min(time, now / 1000));
  };
  if (op.kind === 'notification-record') {
    const id = op.key + ':' + op.turnId + ':completed';
    if (!state.notifications?.some((n) => n.id === id))
      state.notifications = [
        { id, key: op.key, at: now, read: false, unreadRevision: 0 },
        ...(state.notifications || []),
      ].slice(0, 200);
  } else if (op.kind === 'notification-read') {
    for (const n of state.notifications || [])
      if (op.ids.includes(n.id) && (!op.read || op.baseRevision >= n.unreadRevision)) {
        n.read = op.read;
        if (!op.read) n.unreadRevision = state.revision;
      }
  } else if (op.kind === 'view') {
    seen(op.key, op.through, op.baseRevision);
    const r = get(op.key);
    if (now - r.lastVisited > 5000)
      state.activity.unshift({ id: randomUUID(), key: op.key, at: now, kind: 'visited' });
    r.lastVisited = now;
  } else if (op.kind === 'read-many')
    for (const e of op.entries) seen(e.key, e.through, op.baseRevision);
  else if (op.kind === 'unread') {
    const r = get(op.key);
    r.seenThrough = 0;
    r.unreadRevision = state.revision;
  } else if (op.kind === 'pin') get(op.key).pinned = op.value;
  else if (op.kind === 'wall') {
    state.settings.wallKeys = state.settings.wallKeys.filter((k) => k !== op.key);
    if (op.value) state.settings.wallKeys = [...state.settings.wallKeys, op.key].slice(-12);
  } else if (op.kind === 'settings') Object.assign(state.settings, op.patch);
  state.activity = state.activity.slice(0, 500);
  store.set('explore-state-v1', state);
  return state;
}
// Only event metadata is retained. Messages and other transcript content stay in Codex.
export function recordExploreActivity(
  store: Store,
  host: string,
  message: any,
): ExploreState | null {
  const p = message.params,
    id = p?.threadId;
  if (typeof id !== 'string' || !key.safeParse(host + ':' + id).success) return null;
  let kind: ActivityEntry['kind'] | undefined;
  if (message.method === 'turn/started') kind = 'started';
  if (message.method === 'turn/completed')
    kind =
      p.turn?.status === 'failed'
        ? 'failed'
        : p.turn?.status === 'interrupted'
          ? 'stopped'
          : 'completed';
  if (
    message.method === 'thread/status/changed' &&
    p.status?.activeFlags?.some((f: string) => f.includes('waiting'))
  )
    kind = 'waiting';
  if (!kind) return null;
  const state = readExplore(store),
    eventId = kind === 'waiting' ? null : `${host}:${id}:${p.turn?.id}:${kind}`;
  if (eventId && state.activity.some((e) => e.id === eventId)) return null;
  if (
    kind === 'waiting' &&
    state.activity.some(
      (e) => e.key === host + ':' + id && e.kind === kind && Date.now() - e.at < 5000,
    )
  )
    return null;
  if (
    kind === 'completed' &&
    p.turn?.status === 'completed' &&
    typeof p.turn.id === 'string' &&
    !state.notifications?.some((n) => n.id === eventId)
  )
    state.notifications = [
      { id: eventId!, key: host + ':' + id, at: Date.now(), read: false, unreadRevision: 0 },
      ...(state.notifications || []),
    ].slice(0, 200);
  state.activity.unshift({
    id: eventId || randomUUID(),
    key: host + ':' + id,
    at: Date.now(),
    kind,
  });
  state.activity = state.activity.slice(0, 500);
  state.revision++;
  store.set('explore-state-v1', state);
  return state;
}
export function removeExplorePin(store: Store, id: string, archived = true) {
  const state = readExplore(store);
  if (!state.threads[id]) state.threads[id] = freshReading();
  const r = state.threads[id];
  if (
    r.archived === archived &&
    (!archived || (!r.pinned && !state.settings.wallKeys.includes(id)))
  )
    return null;
  r.archived = archived;
  if (archived) {
    r.pinned = false;
    state.settings.wallKeys = state.settings.wallKeys.filter((k) => k !== id);
  }
  state.revision++;
  store.set('explore-state-v1', state);
  return state;
}
export function exploreStateRoutes(
  app: FastifyInstance,
  store: Store,
  publish: (state: ExploreState) => void,
) {
  app.get('/api/explore-state', async (_r, reply) =>
    reply.header('Cache-Control', 'no-store').send(readExplore(store)),
  );
  app.post('/api/explore-state', { bodyLimit: 1024 * 1024 }, async (r) => {
    const state = applyExplore(store, r.body);
    publish(state);
    return state;
  });
}
