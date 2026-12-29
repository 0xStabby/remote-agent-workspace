import { workspaceMock } from './workspace-mock';
import { test, expect, type Page } from '@playwright/test';
const session = (id: string, name: string) => ({
  id,
  name,
  preview: 'Conversation preview',
  cwd: '/home/dev/Repos/demo',
  status: { type: 'idle' },
  updatedAt: 1,
  createdAt: 1,
  turns: [],
  canAcceptDirectInput: true,
});
const first = session('first', 'First conversation'),
  older = session('older', 'Older conversation');
async function mock(page: Page, authenticated = true) {
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated, setupRequired: false };
    if (path === '/api/auth/login') {
      authenticated = true;
      result = { ok: true };
    }
    if (path === '/api/state')
      result = {
        hosts: [
          {
            id: 'test',
            name: 'Test host',
            target: 'ubuntu@test',
            state: 'online',
            epoch: 1,
            roots: ['/home/dev/Repos'],
          },
        ],
        projects: [],
        requests: [],
        preferences: {},
      };
    if (path === '/api/sessions/list') result = { data: [first], nextCursor: null };
    if (path === '/api/sessions/read' || path === '/api/sessions/open') {
      if (body.threadId === 'missing') {
        await route.fulfill({ status: 404, json: { error: 'Conversation not found' } });
        return;
      }
      result = {
        thread: body.threadId === 'older' ? older : first,
        initialTurnsPage: { data: [], nextCursor: null },
      };
    }
    if (path === '/api/models') result = { data: [] };
    await route.fulfill({ json: result });
  });
}
test('conversation links support reload, fresh tabs and browser history', async ({
  page,
  context,
}) => {
  await mock(page);
  await page.goto('/');
  const link = page.locator('.board').getByRole('link', { name: /First conversation/ });
  await expect(link).toHaveAttribute('href', '/hosts/test/sessions/first');
  await link.click();
  await expect(page).toHaveURL(/\/hosts\/test\/sessions\/first$/);
  await expect(page.getByRole('heading', { name: 'First conversation' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'First conversation' })).toBeVisible();
  await page.getByRole('button', { name: /Overview/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'First conversation' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Mission control.' })).toBeVisible();
  const tab = await context.newPage();
  await mock(tab);
  await tab.goto('/hosts/test/sessions/older');
  await expect(tab.getByRole('heading', { name: 'Older conversation' })).toBeVisible();
  await tab.getByRole('button', { name: 'Close workspace' }).click();
  await expect(tab).toHaveURL(/\/workspaces$/);
});
test('login keeps a deep link and unavailable conversations show an error', async ({ page }) => {
  await mock(page, false);
  await page.goto('/hosts/test/sessions/older');
  await page.getByLabel('Password', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/hosts\/test\/sessions\/older$/);
  await expect(page.getByRole('heading', { name: 'Older conversation' })).toBeVisible();
  await page.goto('/hosts/test/sessions/missing');
  await expect(page.getByRole('heading', { name: 'Conversation unavailable' })).toBeVisible();
  await expect(page.getByText('Conversation not found', { exact: false })).toBeVisible();
});
test('server only falls back to HTML for page routes', async ({ request }) => {
  expect((await request.get('/hosts/test/sessions/older')).headers()['content-type']).toContain(
    'text/html',
  );
  expect((await request.get('/workspaces')).status()).toBe(200);
  expect((await request.get('/projects/sample')).headers()['content-type']).toContain('text/html');
  const api = await request.get('/api/not-a-route');
  expect(api.headers()['content-type']).toContain('application/json');
  const asset = await request.get('/assets/missing.js');
  expect(asset.status()).toBe(404);
  expect(asset.headers()['content-type']).not.toContain('text/html');
});
test('a host disconnect keeps the open workspace and draft visible', async ({ page }) => {
  let socket: any,
    offline = false;
  await page.routeWebSocket('**/api/events', (ws) => {
    socket = ws;
  });
  await mock(page);
  await page.route('**/api/sessions/read', async (route) => {
    if (offline) await route.fulfill({ status: 400, json: { error: 'Host offline' } });
    else await route.fulfill({ json: { thread: first } });
  });
  await page.goto('/hosts/test/sessions/first');
  await expect(page.getByRole('heading', { name: 'First conversation' })).toBeVisible();
  await page.getByLabel('Message Codex').fill('Keep this draft');
  offline = true;
  socket.send(
    JSON.stringify({
      type: 'hosts',
      hosts: [{ id: 'test', name: 'Test host', state: 'offline', roots: ['/home/dev/Repos'] }],
    }),
  );
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'First conversation' })).toBeVisible();
  await expect(page.getByLabel('Message Codex')).toHaveValue('Keep this draft');
  await expect(page.getByRole('heading', { name: 'Conversation unavailable' })).toHaveCount(0);
  offline = false;
  socket.send(
    JSON.stringify({
      type: 'hosts',
      hosts: [{ id: 'test', name: 'Test host', state: 'online', roots: ['/home/dev/Repos'] }],
    }),
  );
  await expect(page.getByLabel('Message Codex')).toHaveValue('Keep this draft');
});
