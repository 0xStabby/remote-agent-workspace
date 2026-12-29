import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../server/store';
import { readExplore, applyExplore, recordExploreActivity } from '../../server/explore-state';
const thread = (id: string, name: string, cwd = '/alpha', host = 'h') => ({
  id,
  name,
  cwd,
  host,
  preview: 'Opening request for ' + name,
  createdAt: 1,
  updatedAt: 100,
  canAcceptDirectInput: true,
  status: { type: 'idle' },
  turns: [],
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'explore-browser-')),
    store = new Store(dir),
    sockets: any[] = [],
    actions: any[] = [],
    mutations: any[] = [];
  const chats: any[] = [
    thread('one', 'Build the inn'),
    thread('two', 'Trading signals', '/beta'),
    thread('three', 'Offline experiment', '/offline', 'off'),
    { ...thread('child', 'Roof geometry'), parentThreadId: 'one', canAcceptDirectInput: false },
  ];
  const older = thread('old', 'Forgotten building plan');
  let writes = 0,
    failNext = false;
  let snapshot: any = {
    revision: 1,
    catalog: {
      structureVersion: 2,
      selectedWorkspace: 'w1',
      selectedLayout: 'l1',
      workspaces: [
        {
          id: 'w1',
          name: 'Personal',
          layouts: [{ id: 'l1', name: 'Conversations', sessions: [], active: '', geometry: null }],
        },
        {
          id: 'w2',
          name: 'Art studio',
          layouts: [
            {
              id: 'l2',
              name: 'Buildings',
              sessions: [chats[0], chats[2]],
              active: 'h:one',
              geometry: null,
            },
          ],
        },
      ],
    },
  };
  const publish = (state: any) =>
    sockets.forEach((ws) => {
      try {
        ws.send(JSON.stringify({ type: 'explore-state', state }));
      } catch {}
    });
  async function attach(context: BrowserContext) {
    await context.routeWebSocket('**/api/events', (ws) => {
      sockets.push(ws);
    });
    await context.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname,
        b = route.request().postDataJSON();
      let r: any = { ok: true };
      if (path === '/api/explore-state') {
        if (b) {
          mutations.push(b);
          r = applyExplore(store, b);
          publish(r);
          if (failNext && b.kind === 'pin') {
            failNext = false;
            await route.abort();
            return;
          }
        } else r = readExplore(store);
      }
      if (path === '/api/auth/status') r = { authenticated: true };
      if (path === '/api/state')
        r = {
          hosts: [
            { id: 'h', name: 'Manager', state: 'online', roots: ['/'] },
            { id: 'off', name: 'Offline VM', state: 'offline', roots: ['/'] },
          ],
          projects: [
            { id: 'alpha', host: 'h', name: 'Architecture', path: '/alpha', previews: [] },
            { id: 'beta', host: 'h', name: 'Trading', path: '/beta', previews: [] },
          ],
          requests: [],
          preferences: {},
        };
      if (path === '/api/workspaces') {
        if (b) {
          writes++;
          snapshot = { revision: snapshot.revision + 1, catalog: b.catalog };
        }
        r = snapshot;
      }
      if (path === '/api/sessions/list')
        r = {
          data: b.cursor ? [older] : chats.filter((s) => s.host === 'h'),
          nextCursor: b.cursor ? null : 'older',
        };
      if (path === '/api/sessions/read' || path === '/api/sessions/open')
        r = {
          thread: [...chats, older].find((s) => s.id === b.threadId),
          initialTurnsPage: { data: [], nextCursor: null },
        };
      if (path === '/api/sessions/preview')
        r = {
          messages: [{ role: 'assistant', text: 'Latest reply for ' + b.threadId }],
          turnId: 't',
          turnStatus: 'completed',
          operation: null,
        };
      if (path === '/api/sessions/history') r = { data: [], nextCursor: null };
      if (path === '/api/sessions/action') {
        actions.push(b);
        r = { turn: { id: 'new', status: 'inProgress', items: [] } };
      }
      if (path === '/api/models') r = { data: [] };
      if (path === '/api/projects/sessions') r = { data: [], nextCursor: null };
      await route.fulfill({ json: r });
    });
  }
  return {
    attach,
    chats,
    actions,
    mutations,
    snapshot: () => snapshot,
    writes: () => writes,
    fail: () => {
      failNext = true;
    },
    state: () => readExplore(store),
    event: (method: string) => {
      const message = {
        method,
        params: {
          threadId: 'two',
          turn: {
            id: 't',
            status: method === 'turn/started' ? 'inProgress' : 'completed',
            items: [],
          },
        },
      };
      const state = recordExploreActivity(store, 'h', message);
      if (state) publish(state);
      for (const ws of sockets) ws.send(JSON.stringify({ type: 'event', host: 'h', message }));
    },
    close: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
const explore = (page: Page) => page.getByRole('region', { name: 'Experimental views' });
test('four concepts navigate real conversations, keep drafts and layouts, load older history', async ({
  page,
  context,
}) => {
  const f = fixture();
  try {
    await f.attach(context);
    await page.goto('/?explore=map');
    const e = explore(page);
    await expect(e.getByRole('heading', { name: 'Project map', exact: true })).toBeVisible();
    await expect(e.locator('.mapChildren')).toContainText('Roof geometry');
    await e.getByRole('button', { name: 'Inspect Build the inn', exact: true }).click();
    await expect(e.locator('.exploreInspector')).toContainText('Latest reply for one');
    await e
      .locator('.exploreInspector')
      .getByRole('link', { name: 'Build the inn', exact: true })
      .click();
    await expect(page).toHaveURL(/sessions\/one$/);
    await page.getByLabel('Message Codex').fill('Keep this draft');
    await page.getByRole('button', { name: /Explore LAB/ }).click();
    await e.getByRole('button', { name: 'Workspace atlas', exact: true }).click();
    await e.getByRole('button', { name: /Build the inn Idle h/ }).click();
    await expect(page.getByLabel('Message Codex')).toHaveValue('Keep this draft');
    expect(
      f
        .snapshot()
        .catalog.workspaces.flatMap((w: any) => w.layouts)
        .flatMap((l: any) => l.sessions)
        .filter((s: any) => s.id === 'one'),
    ).toHaveLength(1);
    await page.getByRole('button', { name: /Explore LAB/ }).click();
    await e.getByRole('button', { name: 'Project map', exact: true }).click();
    await e.getByRole('button', { name: 'Load older · Manager', exact: true }).click();
    await expect(
      e.getByRole('link', { name: 'Forgotten building plan', exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: 'test-results/explore-map.png' });
    const before = f.writes();
    for (const mode of ['Project map', 'Agent wall', 'Workspace atlas', 'Activity timeline']) {
      await e.getByRole('button', { name: mode, exact: true }).click();
      await expect(e.getByRole('heading', { name: mode, exact: true })).toBeVisible();
      await page.screenshot({
        path: 'test-results/explore-' + mode.toLowerCase().replaceAll(' ', '-') + '.png',
      });
    }
    expect(f.writes()).toBe(before);
    await page.reload();
    await expect(e.getByRole('heading', { name: 'Activity timeline', exact: true })).toBeVisible();
  } finally {
    f.close();
  }
});
test('two devices synchronize pins, read state, filters and visits without switching each other’s view', async ({
  browser,
}) => {
  const f = fixture(),
    a = await browser.newContext(),
    b = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await f.attach(a);
    await f.attach(b);
    const p = await a.newPage(),
      q = await b.newPage();
    await p.goto('http://127.0.0.1:4319/?explore=wall');
    await q.goto('http://127.0.0.1:4319/?explore=timeline');
    const ea = explore(p),
      eb = explore(q);
    const inn = ea.locator('.exploreConversation').filter({ hasText: 'Build the inn' });
    await expect(inn).toContainText('Latest reply for one');
    await inn.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect.poll(() => f.state().threads['h:one']?.pinned).toBe(true);
    await eb.getByLabel('Explore scope').selectOption('pinned');
    await expect(ea.getByLabel('Explore scope')).toHaveValue('pinned');
    await expect(ea.locator('.exploreConversation')).toHaveCount(1);
    await inn.getByRole('button', { name: 'Mark read', exact: true }).click();
    await expect(
      eb.getByRole('button', { name: /Build the inn Viewed on a device/ }),
    ).toBeVisible();
    await expect(eb.getByRole('heading', { name: 'Activity timeline', exact: true })).toBeVisible();
    await eb.getByLabel('Explore scope').selectOption('unread');
    await expect(
      ea.locator('.exploreConversation').filter({ hasText: 'Build the inn' }),
    ).toHaveCount(0);
    await eb.getByLabel('Explore scope').selectOption('all');
    f.fail();
    await inn.getByRole('button', { name: 'Pinned', exact: true }).click();
    await expect(p.getByRole('alert').filter({ hasText: 'not retried' })).toBeVisible();
    await expect(inn.getByRole('button', { name: 'Pin', exact: true })).toBeVisible();
    expect(f.mutations.filter((m) => m.kind === 'pin' && !m.value)).toHaveLength(1);
    f.event('turn/started');
    await expect(
      eb.getByRole('button', { name: /Trading signals Agent started work/ }),
    ).toBeVisible();
    await expect(
      ea
        .locator('.exploreConversation')
        .filter({ hasText: 'Trading signals' })
        .locator('.exploreStatus'),
    ).toHaveText('Running');
    await q.reload();
    await expect(
      eb.getByRole('button', { name: /Trading signals Agent started work/ }),
    ).toBeVisible();
  } finally {
    await a.close();
    await b.close();
    f.close();
  }
});
test('wall replies are explicit, child agents cannot send, and mobile views do not overflow', async ({
  page,
  context,
}) => {
  const f = fixture();
  try {
    await f.attach(context);
    await page.goto('/?explore=wall');
    const e = explore(page);
    await e.getByLabel('Reply to Build the inn').fill('Try a lower roof');
    await e.getByRole('button', { name: 'Send to Build the inn', exact: true }).click();
    await expect.poll(() => f.actions.length).toBe(1);
    expect(f.actions[0]).toMatchObject({
      action: 'send',
      text: 'Try a lower roof',
      threadId: 'one',
    });
    await expect(e.getByLabel('Reply to Build the inn')).toHaveValue('');
    await expect(e.getByLabel('Reply to Roof geometry')).toBeDisabled();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const mode of ['Project map', 'Agent wall', 'Workspace atlas', 'Activity timeline']) {
        await e.getByRole('button', { name: mode, exact: true }).click();
        await expect(e.getByRole('heading', { name: mode, exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        for (const control of [e.getByLabel('Explore host'), e.getByLabel('Explore scope')]) {
          const box = await control.boundingBox();
          expect(box!.width).toBeGreaterThan(80);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        }
      }
    }
    await page.screenshot({ path: 'test-results/explore-mobile.png' });
  } finally {
    f.close();
  }
});
