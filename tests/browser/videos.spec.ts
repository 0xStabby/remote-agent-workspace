import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
for (const mobile of [false, true])
  test(`video upload, failure, removal and video-only send (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const thread = {
      id: 'video-test',
      name: 'Video test',
      preview: '',
      cwd: '/root/project',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    let failUpload = true,
      failSend = true;
    const sends: any[] = [];
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'manager', name: 'Manager', state: 'online', roots: ['/root'] }],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
      if (path === '/api/sessions/history') result = { data: [], nextCursor: null };
      if (path === '/api/models') result = { data: [] };
      if (path === '/api/videos') {
        expect(route.request().headers()['content-type']).toBe('application/octet-stream');
        if (failUpload)
          return route.fulfill({ status: 400, json: { error: 'Could not decode this video' } });
        result = {
          id: 'da8bcbca-7341-47e3-b8b0-14b92409309c',
          name: 'iphone.mov',
          duration: 60,
          hasAudio: true,
        };
      }
      if (path === '/api/sessions/action') {
        sends.push(route.request().postDataJSON());
        if (failSend) return route.fulfill({ status: 400, json: { error: 'Test send failed' } });
        result = {
          turn: {
            id: 'active',
            status: 'inProgress',
            items: [
              {
                id: 'user',
                type: 'userMessage',
                content: [
                  {
                    type: 'text',
                    text: 'Attached video: "iphone.mov" (60.0 seconds). [Download original video](/api/videos/da8bcbca-7341-47e3-b8b0-14b92409309c/original). Original file on this conversation\'s VM: /home/upload/original\nAudio has NOT been transcribed',
                  },
                ],
              },
            ],
          },
        };
      }
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/manager/sessions/video-test');
    const picker = page.getByLabel('Choose images or video');
    await expect(picker).toHaveAttribute('accept', /video\/\*/);
    const file = {
      name: 'iphone.mov',
      mimeType: 'video/quicktime',
      buffer: Buffer.from('video fixture'),
    };
    await picker.setInputFiles(file);
    await expect(page.getByRole('alert')).toContainText('Could not decode');
    await expect(page.getByRole('button', { name: 'Send ↗' })).toBeDisabled();
    failUpload = false;
    await picker.setInputFiles(file);
    await expect(page.locator('.videoAttachment')).toContainText('not automatically transcribed');
    await page.getByRole('button', { name: 'Remove iphone.mov' }).click();
    await expect(page.locator('.videoAttachment')).toHaveCount(0);
    await picker.setInputFiles(file);
    await expect(page.locator('.videoAttachment')).toBeVisible();
    await picker.setInputFiles(file);
    await expect(page.getByRole('alert')).toContainText('one video');
    await page.getByRole('button', { name: 'Send ↗' }).click();
    await expect(page.getByRole('alert')).toContainText('Test send failed');
    await expect(page.locator('.videoAttachment')).toBeVisible();
    failSend = false;
    await page.getByRole('button', { name: 'Send ↗' }).click();
    await expect(page.locator('.videoAttachment')).toHaveCount(0);
    await expect(
      page.getByRole('link', { name: 'Download original video', exact: true }),
    ).toBeVisible();
    expect(sends[1]).toMatchObject({
      text: '',
      videos: ['da8bcbca-7341-47e3-b8b0-14b92409309c'],
      action: 'send',
    });
    await picker.setInputFiles(file);
    await expect(page.locator('.videoAttachment')).toBeVisible();
    await page.getByRole('button', { name: 'Steer ↗' }).click();
    await expect.poll(() => sends.length).toBe(3);
    expect(sends[2].action).toBe('steer');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
