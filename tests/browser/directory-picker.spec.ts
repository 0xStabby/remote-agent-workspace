import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
import { selectOption } from './select';
test('browse folders when starting a chat, switch hosts, handle errors, and save the selected path on mobile', async ({
  page,
}) => {
  const projects: any[] = [];
  let saved: any;
  let createdThread: unknown;
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      b = route.request().postDataJSON();
    let r: any = { ok: true };
    if (path === '/api/auth/status') r = { authenticated: true };
    if (path === '/api/state')
      r = {
        hosts: [
          { id: 'a', name: 'First VM', state: 'online', roots: ['/home/dev'] },
          { id: 'b', name: 'Second VM', state: 'online', roots: ['/srv', '/opt'] },
        ],
        projects,
        requests: [],
        preferences: {},
      };
    if (path === '/api/sessions/list' || path === '/api/models') r = { data: [], nextCursor: null };
    if (path === '/api/projects/directories') {
      if (b.path === '/missing')
        return route.fulfill({ status: 400, json: { error: 'Project directory unavailable' } });
      r = {
        entries:
          b.path === '/home/dev'
            ? [{ name: 'Repos' }, { name: 'Folder with spaces' }]
            : b.path === '/srv'
              ? [{ name: 'Game' }]
              : [],
      };
    }
    if (path === '/api/sessions/new') {
      expect(b.project).toBe(saved.id);
      r = {
        host: saved.host,
        thread: {
          id: 'new',
          name: 'New project chat',
          cwd: saved.path,
          createdAt: 1,
          updatedAt: 1,
          status: { type: 'idle' },
          turns: [],
        },
      };
      createdThread = r.thread;
    }
    if (path === '/api/sessions/read' || path === '/api/sessions/open') {
      expect(b.threadId).toBe('new');
      r = { thread: createdThread, initialTurnsPage: { data: [], nextCursor: null } };
    }
    if (path === '/api/projects') {
      saved = b;
      projects.push(b);
      r = b;
    }
    await route.fulfill({ json: r });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await page.getByRole('button', { name: 'Browse folders to save a project' }).click();
  await expect(page.getByRole('button', { name: 'Up', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Folder with spaces', exact: true }).click();
  await expect(page.getByLabel('Directory on the VM')).toHaveValue('/home/dev/Folder with spaces');
  await expect(page.getByText('No subfolders. You can select this directory.')).toBeVisible();
  await page.getByRole('button', { name: 'Up', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Repos', exact: true })).toBeVisible();
  await selectOption(page.getByLabel('Host', { exact: true }), 'b');
  await expect(page.getByRole('button', { name: 'Game', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Repos', exact: true })).toHaveCount(0);
  await page.getByLabel('Directory on the VM').fill('/missing');
  await expect(page.getByText('Project directory unavailable')).toBeVisible();
  await selectOption(page.getByLabel('Project root'), '/srv');
  await page.getByRole('button', { name: 'Game', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Name', { exact: true }).fill('Game');
  await expect(page.getByRole('button', { name: 'Save project', exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  await expect(page).toHaveURL(/\/hosts\/b\/sessions\/new$/);
  await expect(page.getByRole('heading', { name: 'New project chat' })).toBeVisible();
  expect(saved).toMatchObject({ host: 'b', name: 'Game', path: '/srv/Game' });
});
