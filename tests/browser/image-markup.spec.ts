import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
for (const width of [1280, 390])
  test(`mark up uploaded and pasted images (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const thread = {
      id: 'markup',
      name: 'Markup test',
      cwd: '/project',
      preview: '',
      createdAt: 1,
      updatedAt: 1,
      status: { type: 'idle' },
    };
    let sent: any;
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
      if (path === '/api/sessions/read' || path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      if (path === '/api/sessions/action') sent = r.request().postDataJSON();
      await r.fulfill({ json: result });
    });
    await page.goto('/hosts/h/sessions/markup');
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 800;
      c.height = 600;
      const x = c.getContext('2d')!;
      x.fillStyle = '#fff';
      x.fillRect(0, 0, 800, 600);
      return c.toDataURL();
    });
    if (width === 1280)
      await page.getByLabel('Choose images or video').setInputFiles({
        name: 'test.png',
        mimeType: 'image/png',
        buffer: Buffer.from(png.split(',')[1], 'base64'),
      });
    else
      await page.getByRole('textbox', { name: 'Message Codex' }).evaluate((el, url) => {
        const dt = new DataTransfer();
        dt.items.add(
          new File([Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0))], 'test.png', {
            type: 'image/png',
          }),
        );
        const e = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(e, 'clipboardData', { value: dt });
        el.dispatchEvent(e);
      }, png);
    const thumbnail = page.locator('.attachmentPreview img');
    await expect(thumbnail).toHaveAttribute('src', png);
    await page.getByRole('button', { name: 'Mark up test.png' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mark up image' }),
      canvas = dialog.locator('canvas');
    await expect(dialog.getByRole('button', { name: 'Use image' })).toBeEnabled();
    const original = await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
    async function draw() {
      const b = (await canvas.boundingBox())!;
      await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * 0.7, b.y + b.height * 0.7, { steps: 10 });
      await page.mouse.up();
    }
    for (const tool of ['Draw', 'Arrow', 'Box']) {
      await dialog.getByRole('button', { name: tool, exact: true }).click();
      await draw();
      expect(await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL())).not.toBe(original);
      await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
      expect(await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL())).toBe(original);
    }
    await draw();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(thumbnail).toHaveAttribute('src', png);
    await page.getByRole('button', { name: 'Mark up test.png' }).click();
    await expect(dialog.getByRole('button', { name: 'Use image' })).toBeEnabled();
    await draw();
    const edited = await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('test-marked.png');
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: async () => {
            throw Error('Clipboard denied');
          },
        },
      }),
    );
    await dialog.getByRole('button', { name: 'Copy image' }).click();
    await expect(dialog.getByRole('status')).toContainText(/denied|unavailable/i);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.getByRole('button', { name: 'Use image' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(thumbnail).toHaveAttribute('src', edited);
    await page.getByRole('button', { name: 'Send ↗', exact: true }).click();
    await expect(thumbnail).toHaveCount(0);
    expect(sent.images).toEqual([{ url: edited }]);
  });
