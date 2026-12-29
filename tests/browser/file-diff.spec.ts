import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
for (const mobile of [false, true])
  test(`file diff viewer (${mobile ? 'mobile' : 'desktop'})`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const item = {
      type: 'fileChange',
      id: 'patch',
      status: 'completed',
      changes: [
        {
          path: 'src/deeply/nested/example.ts',
          kind: { type: 'update', move_path: null },
          diff: '@@ -10,2 +10,2 @@\n unchanged\n-old value\n+new value ' + 'x'.repeat(220) + '\n',
        },
      ],
    };
    const turn = { id: 'turn', status: 'completed', items: [item] };
    const thread = {
      id: 'images',
      name: 'Diff viewer test',
      preview: '',
      cwd: '/root/sample-app',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    let emit: (m: any) => void = () => {};
    await page.routeWebSocket('**/api/events', (ws) => {
      emit = (message) => ws.send(JSON.stringify({ type: 'event', host: 'example-dev', message }));
    });
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const url = new URL(route.request().url()),
        path = url.pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'example-dev', name: 'Dev host', state: 'online', roots: ['/root'] }],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [turn], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/example-dev/sessions/images');
    await page.locator('.turnWork > summary').click();
    await page.locator('.transcriptActivity > summary').click();
    await page.getByText('Changed 1 file · completed', { exact: true }).click();
    await expect(page.getByText('1 file changed', { exact: true })).toBeVisible();
    const diff = page.getByRole('region', { name: 'Diff for src/deeply/nested/example.ts' });
    await expect(diff).toBeVisible();
    await expect(diff.locator('.added')).toContainText('new value');
    await expect(diff.locator('.removed')).toContainText('old value');
    await expect(diff.locator('.added .diffNumber').last()).toHaveText('11');
    expect(await diff.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    await page.getByRole('button', { name: 'Wrap lines' }).click();
    expect(await diff.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
    await page.getByRole('button', { name: 'Wrap lines' }).click();
    const header = page.getByRole('button', { name: /src\/deeply/ });
    await header.click();
    await expect(diff).toHaveCount(0);
    await header.click();
    emit({
      method: 'item/completed',
      params: {
        threadId: 'images',
        turnId: 'turn',
        item: {
          ...item,
          id: 'multi',
          status: 'failed',
          changes: [
            {
              path: 'new.txt',
              kind: { type: 'add' },
              diff: Array.from({ length: 650 }, (_, i) => 'line ' + i).join('\n'),
            },
            { path: 'gone.txt', kind: { type: 'delete' }, diff: 'removed\n' },
            { path: 'old.ts', kind: { type: 'update', move_path: 'renamed.ts' }, diff: '' },
          ],
        },
      },
    });
    await page.getByText('Changed 3 files · failed', { exact: true }).click();
    await expect(page.getByText('3 files changed', { exact: true })).toBeVisible();
    const add = page.getByRole('button', { name: /new.txt/ });
    await expect(add).toHaveAttribute('aria-expanded', 'false');
    await add.click();
    const large = page.getByRole('region', { name: 'Diff for new.txt', exact: true });
    await expect(large.locator('.diffLine')).toHaveCount(300);
    await page.getByRole('button', { name: 'Show next 300 lines (350 remaining)' }).click();
    await expect(large.locator('.diffLine')).toHaveCount(600);
    await page.getByRole('button', { name: 'Show next 50 lines (50 remaining)' }).click();
    await expect(large.locator('.diffLine')).toHaveCount(650);
    await page.getByRole('button', { name: /old.ts/ }).click();
    await expect(page.getByText('No text diff provided.')).toBeVisible();
    await header.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/diff-${mobile ? 'mobile' : 'desktop'}.png` });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
