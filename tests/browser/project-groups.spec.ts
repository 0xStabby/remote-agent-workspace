import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
test('one repository lists worktree conversations, preserves old bookmarks and opens file tools in the actual directory', async ({
  page,
}) => {
  const main = '/root/notebook',
    branch = '/root/.codex/worktrees/a/notebook';
  const project = {
    id: 'main',
    host: 'tax',
    name: 'notebook',
    path: main,
    previews: [],
    locations: [
      { id: 'main', name: 'notebook', path: main, previews: [] },
      { id: 'branch', name: 'notebook', path: branch, previews: [] },
    ],
  };
  const thread = {
    id: 'conversation',
    name: 'Worktree conversation',
    cwd: branch,
    preview: '',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
  };
  const files: any[] = [];
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      body = route.request().postDataJSON();
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [{ id: 'tax', name: 'Tax', state: 'online', roots: ['/root'] }],
        projects: [project],
        preferences: {},
        requests: [],
      };
    if (path === '/api/projects/sessions' || path === '/api/sessions/list')
      result = { data: [thread], nextCursor: null };
    if (path === '/api/sessions/read' || path === '/api/sessions/open')
      result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
    if (path === '/api/models') result = { data: [] };
    if (path === '/api/catalogue') result = { entries: [] };
    if (path === '/api/files') {
      files.push(body);
      result = { entries: [] };
    }
    await route.fulfill({ json: result });
  });
  await page.goto('/projects/branch');
  await expect(page.locator('.projectNavItem')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'notebook', exact: true })).toBeVisible();
  await expect(
    page.getByText('Conversations from 2 working directories in this repository.'),
  ).toBeVisible();
  await expect(page.locator('.projectConversationPath')).toHaveText(branch);
  await page.locator('.projectSessionRow').click();
  await expect(page.getByLabel('Working directory', { exact: true })).toHaveText(branch);
  await expect(page.locator('.projectNavRow.chosen')).toContainText('notebook');
  await page.getByRole('button', { name: 'Add widget' }).click();
  await page.getByRole('button', { name: 'Files Browse and edit files', exact: true }).click();
  await expect.poll(() => files.length).toBeGreaterThan(0);
  expect(files.at(-1).project).toBe('branch');
  await expect(page.locator('.projectCaption code')).toHaveText(branch);
});
