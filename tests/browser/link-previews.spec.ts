import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
for (const width of [1280, 390])
  test(`social previews in both message directions (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const thread = {
      id: 'copy',
      name: 'Code copy',
      cwd: '/project',
      preview: '',
      createdAt: 1,
      updatedAt: 1,
      status: { type: 'idle' },
    };
    const items = [
      {
        id: 'u',
        type: 'userMessage',
        content: [{ type: 'text', text: 'https://example.com/post https://example.com/post' }],
      },
      {
        id: 'a',
        type: 'agentMessage',
        text: '[An article](https://example.com/post)\n\nhttps://blocked.example/page\n\n```\nhttps://code.example/\n```',
      },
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
      if (path === '/api/link-preview')
        result = {
          preview: r.request().postDataJSON().url.includes('blocked')
            ? null
            : {
                title: 'Example article',
                description: 'An interesting description',
                siteName: 'Example',
                image: '/broken-preview.jpg',
                icon: '/apple-touch-icon.png',
              },
        };
      if (path === '/api/models') result = { data: [] };
      await r.fulfill({ json: result });
    });
    await page.goto('/hosts/h/sessions/copy');
    await expect(page.locator('.message.user .linkPreview')).toHaveCount(1);
    await expect(page.locator('.message.agent .linkPreview')).toHaveCount(1);
    await expect(page.locator('.linkPreview').first()).toContainText('Example article');
    await expect(page.locator('.linkPreview').first()).toHaveAttribute(
      'href',
      'https://example.com/post',
    );
    await expect(page.locator('.linkPreview > img')).toHaveCount(0);
    await expect(page.locator('.linkPreviewIcon')).toHaveCount(2);
    await expect(page.locator('.linkPreviewIcon').first()).toHaveCSS('width', '32px');
    await page.locator('.linkPreviewIcon').first().dispatchEvent('error');
    await expect(page.locator('.linkPreviewIcon')).toHaveCount(1);
    await expect(
      page.getByRole('link', { name: 'https://blocked.example/page', exact: true }),
    ).toBeVisible();
    expect(
      await page.locator('.transcript').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({ path: `test-results/link-previews-${width}.png` });
  });
