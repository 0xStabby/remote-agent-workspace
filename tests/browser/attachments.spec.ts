import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const png = Buffer.concat([
  readFileSync(new URL('../../public/app-icon-512.png', import.meta.url)),
  Buffer.alloc(6 * 1024 * 1024),
]);
for (const mobile of [false, true])
  test(`paste, remove, upload, failed send and image-only steer (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const thread = {
      id: 'attachments',
      name: 'Attachment test',
      preview: '',
      cwd: '/root/project',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    const sends: any[] = [];
    let fail = true;
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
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
        result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      if (path === '/api/sessions/action') {
        const body = route.request().postDataJSON();
        sends.push(body);
        if (fail) {
          await route.fulfill({ status: 400, json: { error: 'Test send failure' } });
          return;
        }
        result = {
          turn: {
            id: 'active',
            status: 'inProgress',
            items: [
              {
                id: 'user',
                type: 'userMessage',
                content: body.images.map((i: any) => ({ type: 'image', url: i.url })),
              },
            ],
          },
        };
      }
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/example-dev/sessions/attachments');
    const textbox = page.getByRole('textbox', { name: 'Message Codex' });
    await expect(textbox).toBeVisible();
    const picker = page.getByLabel('Choose images or video');
    await expect(picker).toHaveAttribute('accept', /application\/pdf/);
    await picker.setInputFiles({
      name: 'bad.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('invalid'),
    });
    await expect(page.getByRole('alert')).toContainText('Invalid or incomplete PDF');
    await textbox.evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(['%PDF-1.4\n%%EOF'], 'resume.pdf'));
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      el.dispatchEvent(event);
    });
    await expect(page.getByRole('button', { name: 'Send ↗' })).toBeEnabled();
    await page.getByRole('button', { name: 'Remove resume.pdf' }).click();
    await textbox.evaluate((el) => {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [],
          items: [{ kind: 'file', getAsFile: () => new File(['%PDF-1.4\n%%EOF'], 'unnamed') }],
        },
      });
      el.dispatchEvent(event);
    });
    await page.getByRole('button', { name: 'Remove unnamed' }).click();
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toHaveCount(0);
    await textbox.evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(['%PDF-1.4\n%%EOF'], 'keyboard.pdf', { type: 'application/pdf' }));
      const event = new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertFromPaste',
        dataTransfer: data,
      });
      el.dispatchEvent(event);
    });
    await page.getByRole('button', { name: 'Remove keyboard.pdf' }).click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /Attach images or video/ }).click(),
    ]);
    await chooser.setFiles({
      name: 'picked.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%%EOF'),
    });
    await page.getByRole('button', { name: 'Remove picked.pdf' }).click();
    await textbox.fill('Screenshot');
    await textbox.evaluate((el, base64) => {
      const data = new DataTransfer();
      data.items.add(
        new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'clipboard.png', {
          type: 'image/png',
        }),
      );
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      el.dispatchEvent(event);
    }, png.toString('base64'));
    await expect(page.locator('.attachmentPreview img')).toHaveCount(1);
    await expect(textbox).toHaveValue('Screenshot');
    await page.getByRole('button', { name: 'Remove clipboard.png' }).click();
    await expect(page.locator('.attachmentPreview')).toHaveCount(0);
    await page
      .getByLabel('Choose images or video')
      .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
    await textbox.fill('');
    await page.getByRole('button', { name: 'Send ↗' }).click();
    await expect(page.getByRole('alert')).toContainText('Test send failure');
    await expect(page.locator('.attachmentPreview')).toHaveCount(1);
    fail = false;
    await page.getByRole('button', { name: 'Send ↗' }).click();
    await expect(page.locator('.attachmentPreview')).toHaveCount(0);
    await expect(page.getByRole('img', { name: 'Attached image', exact: true })).toBeVisible();
    expect(sends[1]).toMatchObject({
      action: 'send',
      text: '',
      images: [{ url: 'data:image/png;base64,' + png.toString('base64') }],
    });
    await page
      .getByLabel('Choose images or video')
      .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
    await page.getByRole('button', { name: 'Steer ↗' }).click();
    await expect.poll(() => sends.length).toBe(3);
    expect(sends[2]).toMatchObject({ action: 'steer', turnId: 'active' });
    await expect(page.locator('.attachmentPreview')).toHaveCount(0);
    await expect(page.getByLabel('Choose images or video')).toBeEnabled();
    await page
      .getByLabel('Choose images or video')
      .setInputFiles({ name: 'bad.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
    await expect(page.getByRole('alert')).toContainText('Choose PNG');
    await expect(page.locator('.attachmentPreview')).toHaveCount(0);
    await page.getByLabel('Choose images or video').setInputFiles({
      name: 'big.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
    });
    await expect(page.getByRole('alert')).toContainText('total 20 MB');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
