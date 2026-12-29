import { workspaceMock } from './workspace-mock';
import { expect, test, type Page } from '@playwright/test';
const threads: any[] = ['one', 'two', 'three'].map((id) => ({
  id,
  name: 'Conversation ' + id,
  preview: '',
  cwd: '/project',
  createdAt: 1,
  updatedAt: 1,
  status: { type: 'idle' },
  turns: [],
}));
async function mock(page: Page) {
  const opens: string[] = [];
  let events: any;
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
  });
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      body = route.request().postDataJSON();
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [{ id: 'host', name: 'Host', state: 'online', roots: ['/project'] }],
        projects: [],
        preferences: {},
        requests: [],
      };
    if (path === '/api/sessions/list') result = { data: threads, nextCursor: null };
    if (path === '/api/sessions/read' || path === '/api/sessions/open') {
      if (path.endsWith('/open')) opens.push(body.threadId);
      result = {
        thread: threads.find((t) => t.id === body.threadId),
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' },
        initialTurnsPage: { data: [], nextCursor: null },
      };
    }
    if (path === '/api/models') result = { data: [] };
    await route.fulfill({ json: result });
  });
  return {
    opens,
    event: (message: any) => events.send(JSON.stringify({ type: 'event', host: 'host', message })),
  };
}
const pane = (page: Page, id: string) => page.locator(`[data-conversation="host:${id}"]`);
async function open(page: Page, id: string) {
  await page.getByRole('button', { name: /Overview/ }).click();
  await page
    .locator('.cardBody')
    .filter({ hasText: 'Conversation ' + id })
    .click();
  await expect(pane(page, id)).toBeVisible();
}
test('conversation tabs reflect background activity, grouped members and mobile status', async ({
  page,
}) => {
  const state = await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await open(page, 'two');
  const tab = (id: string) => page.locator(`[data-root-conversation="host:${id}"]:visible`);
  await expect(tab('one').getByRole('img', { name: 'Idle', exact: true })).toBeVisible();
  // Leave list metadata idle to exercise live turn activity independently.
  state.event({
    method: 'turn/started',
    params: { threadId: 'one', turn: { id: 'turn', status: 'inProgress', items: [] } },
  });
  await expect(tab('one').getByRole('img', { name: 'Running', exact: true })).toBeVisible();
  await expect(
    page.locator('.nestedTabName[data-kind=workspace]:visible .tabActivity'),
  ).toHaveAttribute('aria-label', 'Running · 1 running, 0 need attention');
  await expect(tab('two')).toHaveAttribute('aria-current', 'page');
  await page
    .getByRole('button', { name: 'Manage conversation tab Conversation two', exact: true })
    .click();
  await page.getByRole('button', { name: 'Add conversation to this tab…', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Conversation group' })
    .getByRole('button', { name: 'Conversation one', exact: true })
    .click();
  await expect(
    tab('two').getByRole('img', { name: 'Running · 1 running, 0 need attention', exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('[data-inner-conversation="host:one"]:visible .tabActivity'),
  ).toHaveAttribute('aria-label', 'Running');
  threads[0].status = { type: 'active', activeFlags: ['waitingOnUserInput'] };
  state.event({
    method: 'thread/status/changed',
    params: { threadId: 'one', status: threads[0].status },
  });
  await expect(
    tab('two').getByRole('img', {
      name: 'Needs attention · 0 running, 1 need attention',
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add workspace', exact: true }).first().click();
  await page.getByLabel('Name', { exact: true }).fill('Other');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const personal = page
    .locator('.nestedTabName[data-kind=workspace]:visible')
    .filter({ hasText: 'Personal' });
  await expect(personal).toHaveAttribute('data-active', 'false');
  await expect(personal.locator('.tabActivity')).toHaveAttribute(
    'aria-label',
    'Needs attention · 0 running, 1 need attention',
  );
  await personal.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(personal.locator('.tabActivity')).toHaveAttribute(
    'aria-label',
    'Needs attention · 0 running, 1 need attention',
  );
  await expect(
    tab('two').getByRole('img', {
      name: 'Needs attention · 0 running, 1 need attention',
      exact: true,
    }),
  ).toBeVisible();
  threads[0].status = { type: 'idle' };
  state.event({
    method: 'turn/completed',
    params: { threadId: 'one', turn: { id: 'turn', status: 'completed', items: [] } },
  });
  await expect(
    tab('two').getByRole('img', { name: 'Idle · 0 running, 0 need attention', exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});
test('an unopened workspace reflects incoming turn activity', async ({ page }) => {
  const state = await mock(page);
  let snapshot: any = {
    revision: 1,
    catalog: {
      structureVersion: 2,
      selectedWorkspace: 'w1',
      selectedLayout: 'l1',
      workspaces: [1, 2].map((n) => ({
        id: 'w' + n,
        name: 'Workspace ' + n,
        layouts: [
          {
            id: 'l' + n,
            name: 'Conversations',
            geometry: null,
            sessions: [{ ...threads[n === 1 ? 0 : 2], host: 'host' }],
            active: 'host:' + (n === 1 ? 'one' : 'three'),
          },
        ],
      })),
    },
  };
  await page.route('**/api/workspaces', (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON();
      snapshot = { revision: body.revision + 1, catalog: body.catalog };
    }
    return r.fulfill({ json: snapshot });
  });
  await page.goto('/workspaces');
  const other = page.locator('.nestedTabName[data-id=w2]:visible');
  await expect(other).toHaveAttribute('data-active', 'false');
  state.event({
    method: 'turn/started',
    params: { threadId: 'three', turn: { id: 'unseen', status: 'inProgress', items: [] } },
  });
  await expect(other.locator('.tabActivity')).toHaveAttribute('aria-label', 'Running');
  state.event({
    method: 'turn/completed',
    params: { threadId: 'three', turn: { id: 'unseen', status: 'completed', items: [] } },
  });
  await expect(other.locator('.tabActivity')).toHaveAttribute('aria-label', 'Idle');
});
