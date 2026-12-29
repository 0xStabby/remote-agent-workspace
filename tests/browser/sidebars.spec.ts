import { selectOption } from './select';
import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
for (const mobile of [false, true])
  test(`navigation and docked tools preserve state (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    let preferences: any = {};
    const thread = {
      id: 'test',
      name: 'Sidebar test',
      preview: '',
      cwd: '/root/project',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'example-dev', name: 'Dev host', state: 'online', roots: ['/root'] }],
          projects: [
            { id: 'project', host: 'example-dev', name: 'Project', path: thread.cwd, previews: [] },
          ],
          preferences,
          requests: [],
        };
      if (path === '/api/preferences') preferences = route.request().postDataJSON();
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      if (path === '/api/catalogue') result = { entries: [] };
      if (path === '/api/files') result = { entries: [] };
      if (path === '/api/git') result = { code: 0, output: 'Clean' };
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/example-dev/sessions/test');
    await page.getByRole('heading', { name: 'Sidebar test', exact: true }).waitFor();
    await expect(page.getByRole('button', { name: 'Split chats', exact: true })).toHaveCount(0);
    if (mobile) await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page
      .getByRole('button', { name: mobile ? 'Close sidebar' : 'Collapse navigation', exact: true })
      .click();
    await expect(page.locator('#workspace-navigation')).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Expand navigation' })).toBeVisible();
    if (!mobile) await expect.poll(() => preferences.navigationCollapsed).toBe(true);
    await page.reload();
    await expect(page.locator('#workspace-navigation')).not.toBeVisible();
    await page.getByRole('button', { name: 'Expand navigation' }).click();
    await expect(page.locator('#workspace-navigation')).toBeVisible();
    if (mobile)
      await page
        .getByRole('button', {
          name: mobile ? 'Close sidebar' : 'Collapse navigation',
          exact: true,
        })
        .click();
    await page.getByRole('button', { name: 'Add widget' }).click();
    await page.getByRole('button', { name: 'Git Repository operations', exact: true }).click();
    await page.getByLabel('Git argument').fill('Unsent commit message');
    if (mobile) {
      await selectOption(
        page.getByLabel('Conversation panel', { exact: true }),
        'example-dev:test',
      );
      await expect(page.getByLabel('Message Codex')).toBeVisible();
      await selectOption(page.getByLabel('Conversation panel', { exact: true }), { label: 'Git' });
    } else {
      await page.getByRole('button', { name: /Overview/ }).click();
      await page.getByRole('button', { name: /^Workspaces/ }).click();
    }
    await expect(page.getByLabel('Git argument')).toHaveValue('Unsent commit message');
    await page.screenshot({ path: `test-results/sidebars-${mobile ? 'mobile' : 'desktop'}.png` });
  });
