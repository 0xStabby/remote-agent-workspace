import { workspaceMock } from './workspace-mock';
import { expect, test } from '@playwright/test';

test('support creates fresh chats in the support workspace and preserves the current draft on mobile', async ({
  page,
}) => {
  const base = {
    name: 'Existing',
    preview: '',
    cwd: '/other',
    createdAt: 1,
    updatedAt: 1,
    status: { type: 'idle' },
    turns: [],
  };
  const threads: any[] = [{ ...base, id: 'one' }],
    created: string[] = [];
  let snapshot: any = {
    revision: 1,
    catalog: {
      structureVersion: 2,
      selectedWorkspace: 'work',
      selectedLayout: 'work-layout',
      workspaces: [
        {
          id: 'work',
          name: 'Work',
          layouts: [
            {
              id: 'work-layout',
              name: 'Default',
              geometry: null,
              sessions: [{ ...threads[0], host: 'host' }],
              active: 'host:one',
            },
          ],
        },
        {
          id: 'support',
          name: 'Support',
          layouts: [
            { id: 'support-layout', name: 'Default', geometry: null, sessions: [], active: '' },
          ],
        },
      ],
    },
  };
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname,
      body = r.request().postDataJSON();
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [{ id: 'host', name: 'Development', state: 'online', roots: ['/'] }],
        projects: ['source', 'other'].map((id) => ({
          id,
          name: id,
          path: '/projects/' + id,
          host: 'host',
          previews: [],
        })),
        preferences: {},
        requests: [],
      };
    if (path === '/api/workspaces') {
      if (body) snapshot = { revision: body.revision + 1, catalog: body.catalog };
      result = snapshot;
    }
    if (path === '/api/sessions/list') result = { data: threads, nextCursor: null };
    if (path === '/api/sessions/new') {
      created.push(body.project);
      const thread = {
        ...base,
        id: 'new' + created.length,
        name: 'Support ' + created.length,
        cwd: '/projects/' + body.project,
      };
      threads.push(thread);
      result = { thread, host: 'host' };
    }
    if (path === '/api/sessions/read' || path === '/api/sessions/open')
      result = {
        thread: threads.find((t) => t.id === body.threadId),
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' },
        initialTurnsPage: { data: [], nextCursor: null },
      };
    if (path === '/api/models') result = { data: [] };
    await r.fulfill({ json: result });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/hosts/host/sessions/one');
  await page.getByLabel('Message Codex').fill('Keep my unsent draft');
  await page.getByRole('button', { name: 'Tech support', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Tech support' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New app changes chat' })).toBeDisabled();
  await page.getByLabel('RAW project').selectOption('source');
  await expect(page.getByLabel('Support workspace')).toHaveValue('support');
  await page.getByRole('button', { name: 'New app changes chat', exact: true }).click();
  await expect(page).toHaveURL(/sessions\/new1$/);
  await expect(page.locator('.nestedTabName[data-id=support]:visible')).toHaveAttribute(
    'data-active',
    'true',
  );
  await expect.poll(() => snapshot.catalog.workspaces[1].layouts[0].sessions.length).toBe(1);
  expect(created).toEqual(['source']);
  await page.locator('.nestedTabName[data-id=work]:visible').click();
  await expect(
    page.locator('[data-conversation="host:one"]').getByLabel('Message Codex'),
  ).toHaveValue('Keep my unsent draft');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Tech support', exact: true }).click();
  await expect(page.getByLabel('RAW project')).toHaveValue('source');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Tech support' })).toHaveCount(0);
});

for (const mode of ['empty', 'offline', 'online', 'ambiguous'] as const) {
  test('App changes project selection with ' + mode + ' projects', async ({ page }) => {
    const paths = mode === 'empty' ? [] : mode === 'ambiguous' ? ['/a', '/b'] : ['/a'];
    const projects = paths.map((root, i) => ({
      id: 'app' + i,
      host: 'dev',
      name: 'App',
      path: root + '/remote-agent-workspace',
      previews: [],
    }));
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/status') return route.fulfill({ json: { authenticated: true } });
      if (path === '/api/state')
        return route.fulfill({
          json: {
            hosts: [
              {
                id: 'dev',
                name: 'Dev',
                state: mode === 'offline' ? 'offline' : 'online',
                roots: ['/'],
              },
            ],
            projects,
            preferences: {},
            requests: [],
          },
        });
      if (await workspaceMock(route)) return;
      return route.fulfill({ json: { data: [], nextCursor: null } });
    });
    await page.goto('/workspaces');
    await page.getByRole('button', { name: 'Tech support', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Tech support' });
    if (mode === 'empty') {
      await expect(dialog).toContainText('Add project');
      await expect(dialog.getByRole('button', { name: 'New app changes chat' })).toHaveCount(0);
      return;
    }
    await expect(dialog.getByLabel('RAW project')).toHaveValue(mode === 'ambiguous' ? '' : 'app0');
    await expect(dialog.getByRole('button', { name: 'New app changes chat' })).toBeEnabled({
      enabled: mode === 'online',
    });
  });
}
