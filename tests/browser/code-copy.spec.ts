import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
for (const width of [1280, 390])
  test(`copy code preserves exact text and handles clipboard failure (${width})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.addInitScript(() => {
      (window as any).copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if ((window as any).denyCopy) throw Error('Denied');
            (window as any).copied.push(text);
          },
        },
      });
    });
    const thread = {
      id: 'copy',
      name: 'Code copy',
      cwd: '/project',
      preview: '',
      createdAt: 1,
      updatedAt: 1,
      status: { type: 'idle' },
    };
    const code = 'printf "%s\\n" "$HOME"\n  echo "<hello> & goodbye"\n';
    const items = [
      {
        id: 'a',
        type: 'agentMessage',
        text: 'Inline `echo inline`\n\n```sh\n' + code + '```\n\n```\nsecond block\n```',
      },
      { id: 'p', type: 'plan', text: '```sh\npnpm test\n```' },
    ];
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (r) => {
      if (await workspaceMock(r)) return;
      const path = new URL(r.request().url()).pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'h', name: 'Host', state: 'online', roots: ['/'] }],
          projects: [],
          requests: [],
          preferences: {},
        };
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = {
          thread,
          initialTurnsPage: { data: [{ id: 't', status: 'completed', items }], nextCursor: null },
        };
      if (path === '/api/models') result = { data: [] };
      await r.fulfill({ json: result });
    });
    await page.goto('/hosts/h/sessions/copy');
    await page.locator('.turnWork > summary').click();
    const buttons = page.getByRole('button', { name: 'Copy code', exact: true });
    await expect(buttons).toHaveCount(3);
    await buttons.nth(0).click();
    await expect(page.locator('.codeBlock').first().getByRole('status')).toHaveText('Copied!');
    await buttons.nth(1).focus();
    await page.keyboard.press('Enter');
    await buttons.nth(2).click();
    expect(await page.evaluate(() => (window as any).copied)).toEqual([
      code,
      'second block\n',
      'pnpm test\n',
    ]);
    await page.evaluate(() => ((window as any).denyCopy = true));
    await buttons.nth(0).click();
    await expect(page.locator('.codeBlock').first().getByRole('status')).toContainText(
      'Could not copy',
    );
    await expect(page.locator('.codeBlock pre').first()).toHaveText(code);
    expect(
      await page.locator('.transcript').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  });
