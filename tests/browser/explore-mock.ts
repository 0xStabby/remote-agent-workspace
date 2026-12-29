import type { Route, Page } from '@playwright/test';
import { emptyExplore, type ExploreState } from '../../src/lib/explore-state';
const states = new WeakMap<object, ExploreState>();
export function seedReadThreads(page: Page, entries: Record<string, number>) {
  const state = states.get(page.context()) || emptyExplore();
  for (const [key, through] of Object.entries(entries))
    state.threads[key] = { seenThrough: through, unreadRevision: 0, lastVisited: 0, pinned: false };
  states.set(page.context(), state);
}
export async function exploreMock(route: Route) {
  if (new URL(route.request().url()).pathname !== '/api/explore-state') return false;
  const context = route.request().frame().page().context(),
    state = states.get(context) || emptyExplore(),
    op = route.request().postDataJSON();
  if (op) {
    state.revision++;
    if (op.kind === 'notification-read') {
      for (const n of state.notifications || [])
        if (op.ids.includes(n.id)) {
          n.read = op.read;
        }
    } else if (op.kind === 'settings') Object.assign(state.settings, op.patch);
    else {
      const r = state.threads[op.key] || {
        seenThrough: 0,
        unreadRevision: 0,
        lastVisited: 0,
        pinned: false,
      };
      if (op.kind === 'pin') r.pinned = op.value;
      if (op.kind === 'view') {
        r.seenThrough = Math.max(r.seenThrough, op.through);
        r.lastVisited = Date.now();
      }
      if (op.kind === 'unread') r.seenThrough = 0;
      if (op.key) state.threads[op.key] = r;
      if (op.kind === 'read-many')
        for (const e of op.entries)
          state.threads[e.key] = { ...(state.threads[e.key] || r), seenThrough: e.through };
    }
  }
  states.set(context, state);
  await route.fulfill({ json: state });
  return true;
}

export function completeNotification(page: Page, turnId: string) {
  const state = states.get(page.context()) || emptyExplore();
  const id = 'host:reply:' + turnId + ':completed';
  if (!state.notifications?.some((n) => n.id === id)) {
    state.notifications = [
      { id, key: 'host:reply', at: Date.now(), read: false, unreadRevision: 0 },
      ...(state.notifications || []),
    ];
    state.revision++;
  }
  states.set(page.context(), state);
  return state;
}
