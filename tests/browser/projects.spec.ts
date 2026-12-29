import { workspaceMock } from './workspace-mock';
import { seedReadThreads } from './explore-mock';
import { test, expect, type Page } from '@playwright/test';
const project = {
  id: 'sample',
  host: 'example-dev',
  name: 'sample-clone',
  path: '/root/sample-clone',
  previews: [],
};
const session = (id: string) => ({
  id,
  name: id,
  preview: 'Existing conversation',
  cwd: project.path,
  status: { type: 'idle' },
  updatedAt: 1,
  createdAt: 1,
  turns: [],
});
async function mock(page: Page, { fail = false, offline = false } = {}) {
  let creates = 0;
  const requests: any[] = [];
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      body = route.request().postDataJSON();
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [
          {
            id: 'example-dev',
            name: 'Dev host',
            target: 'root@example-dev',
            state: offline ? 'offline' : 'online',
            epoch: 1,
            roots: ['/root'],
          },
        ],
        projects: [project],
        requests: [],
        preferences: {},
      };
    if (path === '/api/sessions/list') result = { data: [session('overview')], nextCursor: null };
    if (path === '/api/projects/sessions') {
      requests.push(body);
      result = {
        data: [session(body.cursor ? 'older conversation' : 'recent conversation')],
        nextCursor: body.cursor ? null : 'older',
      };
    }
    if (path === '/api/sessions/new') {
      creates++;
      if (fail) {
        await route.fulfill({
          status: 400,
          json: { error: 'Connection lost; operation outcome unknown. Refresh before retrying.' },
        });
        return;
      }
      await new Promise((r) => setTimeout(r, 150));
      result = { host: 'example-dev', thread: session('new conversation') };
    }
    if (path === '/api/sessions/read' || path === '/api/sessions/open')
      result = { thread: session(body.threadId), initialTurnsPage: { data: [], nextCursor: null } };
    if (path === '/api/models') result = { data: [] };
    await route.fulfill({ json: result });
  });
  return { creates: () => creates, requests };
}
test('project expand, deep links, older conversations and direct creation', async ({
  page,
  context,
}) => {
  const mockState = await mock(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand sample-clone', exact: true }).click();
  await expect(
    page.locator('.projectRecent').getByRole('link', { name: 'recent conversation', exact: true }),
  ).toHaveAttribute('href', '/hosts/example-dev/sessions/recent%20conversation');
  expect(mockState.requests[0]).toEqual({ project: 'sample', limit: 5 });
  await page.locator('.projectLink').click();
  await expect(page).toHaveURL(/\/projects\/sample$/);
  await expect(page.getByRole('heading', { name: 'sample-clone', exact: true })).toBeVisible();
  await expect(page.locator('.projectSessionRow')).toHaveCount(1);
  await page.getByRole('button', { name: 'Older conversations' }).click();
  await expect(page.locator('.projectSessionRow')).toHaveCount(2);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'sample-clone', exact: true })).toBeVisible();
  const tab = await context.newPage();
  await mock(tab);
  await tab.goto('/projects/sample');
  await expect(tab.getByRole('heading', { name: 'sample-clone', exact: true })).toBeVisible();
  await tab.close();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page).toHaveURL(/\/hosts\/example-dev\/sessions\/new%20conversation$/);
  expect(mockState.creates()).toBe(1);
  await page.goBack();
  await expect(page).toHaveURL(/\/projects\/sample$/);
  await page.screenshot({ path: 'test-results/project-page-desktop.png' });
});
test('sidebar plus creates immediately, and an uncertain failure is not retried', async ({
  page,
}) => {
  const state = await mock(page, { fail: true });
  await page.goto('/');
  await page
    .getByRole('button', { name: 'New session in sample-clone on Dev host', exact: true })
    .click();
  await expect(page.getByRole('alert')).toContainText('operation outcome unknown');
  expect(state.creates()).toBe(1);
  await expect(page.getByRole('heading', { name: 'New Codex session' })).toHaveCount(0);
});
test('mobile project menu supports expansion and project navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: 'Expand sample-clone', exact: true }).click();
  await expect(
    page.locator('.projectRecent').getByRole('link', { name: 'recent conversation', exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/project-menu-mobile.png' });
  await page.locator('.projectLink').click();
  await expect(page.getByRole('heading', { name: 'sample-clone', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New session', exact: true })).toBeVisible();
  await expect(page.locator('.projectNavPanel')).not.toBeVisible();
  await page.screenshot({ path: 'test-results/project-page-mobile.png' });
});
test('offline project disables new sessions and unknown project links are recoverable', async ({
  page,
}) => {
  await mock(page, { offline: true });
  await page.goto('/projects/sample');
  await expect(page.getByRole('button', { name: 'New session', exact: true })).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'New session in sample-clone on Dev host' }),
  ).toBeDisabled();
  await page.goto('/projects/missing');
  await expect(page.getByRole('heading', { name: 'Project unavailable' })).toBeVisible();
});
test('project cards distinguish unread, attention, running and read conversations and follow live updates', async ({
  page,
}) => {
  await mock(page);
  seedReadThreads(page, { 'example-dev:already read': 1, 'example-dev:running task': 1 });
  let socket: any,
    completed = false;
  await page.routeWebSocket('**/api/events', (ws) => {
    socket = ws;
  });
  const rows = () => [
    { ...session('unread reply'), updatedAt: 2 },
    session('already read'),
    {
      ...session('waiting approval'),
      status: { type: 'active', activeFlags: ['waitingOnApproval'] },
    },
    {
      ...session('running task'),
      updatedAt: completed ? 3 : 1,
      status: { type: completed ? 'idle' : 'active', activeFlags: [] },
    },
    session('pending request'),
  ];
  await page.route('**/api/state', (route) =>
    route.fulfill({
      json: {
        hosts: [{ id: 'example-dev', name: 'Dev host', state: 'online', roots: ['/root'] }],
        projects: [project],
        requests: [
          { id: 'approval', host: 'example-dev', params: { threadId: 'pending request' } },
        ],
        preferences: { seen: { 'example-dev:already read': 1, 'example-dev:running task': 1 } },
      },
    }),
  );
  await page.route('**/api/projects/sessions', (route) =>
    route.fulfill({ json: { data: rows(), nextCursor: null } }),
  );
  await page.route('**/api/sessions/list', (route) =>
    route.fulfill({ json: { data: rows(), nextCursor: null } }),
  );
  await page.goto('/projects/sample');
  const card = (name: string) =>
    page
      .locator('.projectSessionRow')
      .filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(card('unread reply').getByText('Unread', { exact: true })).toBeVisible();
  await expect(card('already read').getByText('Unread', { exact: true })).toHaveCount(0);
  await expect(card('already read').getByText('Idle', { exact: true })).toBeVisible();
  for (const name of ['waiting approval', 'pending request'])
    await expect(card(name).getByText('Needs attention', { exact: true })).toBeVisible();
  await expect(card('running task').getByText('Running', { exact: true })).toBeVisible();
  completed = true;
  socket.send(
    JSON.stringify({
      type: 'event',
      host: 'example-dev',
      message: {
        method: 'turn/completed',
        params: { threadId: 'running task', turn: { id: 't', status: 'completed', items: [] } },
      },
    }),
  );
  await expect(card('running task').getByText('Unread', { exact: true })).toBeVisible();
  await expect(card('running task').getByText('Idle', { exact: true })).toBeVisible();
  await card('unread reply').click();
  await page.goBack();
  await expect(card('unread reply').getByText('Unread', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/project-status-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    card('waiting approval').getByText('Needs attention', { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/project-status-mobile.png' });
});

for (const entry of ['sidebar', 'new-session', 'failed-chat'] as const)
  test(`saving a project from ${entry} reveals its group and opens one chat`, async ({ page }) => {
    let saved: any,
      saveCount = 0,
      createCount = 0;
    const main = {
      id: 'main',
      host: 'game',
      name: 'Old-Game',
      path: '/repos/Old-Game',
      previews: [],
    };
    const thread = {
      id: 'fresh',
      name: null,
      preview: '',
      cwd: '/repos/Game-Alias',
      status: { type: 'idle' },
      updatedAt: 99,
      createdAt: 99,
      turns: [],
    };
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname,
        body = route.request().postDataJSON();
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'game', name: 'Game VM', state: 'online', roots: ['/repos'] }],
          projects: [saved ? { ...main, name: saved.name, locations: [main, saved] } : main],
          requests: [],
          preferences: { navigation: { hiddenProjects: ['main'], order: 'attention' } },
        };
      if (path === '/api/projects/directories') result = { entries: [] };
      if (path === '/api/projects') {
        saveCount++;
        saved = body;
        await new Promise((r) => setTimeout(r, 100));
        result = saved;
      }
      if (path === '/api/sessions/new') {
        createCount++;
        expect(body.project).toBe(saved.id);
        if (entry === 'failed-chat') {
          await route.fulfill({
            status: 400,
            json: { error: 'Connection lost; operation outcome unknown' },
          });
          return;
        }
        result = { host: 'game', thread };
      }
      if (path === '/api/sessions/list' || path === '/api/projects/sessions')
        result = { data: [], nextCursor: null };
      if (path === '/api/sessions/read' || path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      await route.fulfill({ json: result });
    });
    await page.goto('/');
    if (entry === 'new-session') {
      await page.getByRole('button', { name: 'New session', exact: true }).click();
      await page.getByRole('button', { name: 'Browse folders to save a project' }).click();
    } else await page.getByRole('button', { name: 'Add project', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('My Game');
    await page.getByLabel('Directory on the VM').fill('/repos/Game-Alias');
    await page.getByRole('button', { name: 'Save project', exact: true }).click();
    await expect(page.locator('.projectLink').filter({ hasText: 'My Game' })).toBeVisible();
    if (entry === 'failed-chat') {
      await expect(page.getByRole('alert')).toContainText(
        'Project saved, but the chat could not be opened',
      );
      await page.waitForTimeout(500);
      expect(createCount).toBe(1);
    } else {
      await expect(page).toHaveURL(/\/hosts\/game\/sessions\/fresh$/);
      await expect(page.getByRole('textbox', { name: 'Message Codex' })).toBeVisible();
      await expect(
        page.locator('.projectRecent a[href="/hosts/game/sessions/fresh"]'),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'New Codex session', exact: true }),
      ).toHaveCount(0);
    }
    expect(saveCount).toBe(1);
    expect(createCount).toBe(1);
  });
