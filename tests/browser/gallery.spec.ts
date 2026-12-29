import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
import { readFileSync } from 'node:fs';
const png = readFileSync(new URL('../../public/app-icon-512.png', import.meta.url));
for (const mobile of [false, true])
  test(`picture gallery scans all pages, sorts by turn time and opens conversations (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const session = (id: string) => ({
      id,
      name: 'Conversation ' + id,
      preview: '',
      cwd: '/project',
      status: { type: 'idle' },
      updatedAt: 50,
      createdAt: 1,
    });
    const calls: string[] = [];
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname,
        b = route.request().postDataJSON();
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [
            { id: 'h', name: 'Host', state: 'online', roots: ['/project'] },
            { id: 'offline', name: 'Offline host', state: 'offline', roots: [] },
          ],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/sessions/list')
        result = b?.archived
          ? { data: [], nextCursor: null }
          : { data: [session(b?.cursor ? 'b' : 'a')], nextCursor: b?.cursor ? null : 'page2' };
      if (path === '/api/sessions/read') result = { thread: session(b.threadId) };
      if (path === '/api/sessions/open')
        result = { thread: session(b.threadId), initialTurnsPage: { data: [], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      if (path === '/api/gallery') {
        calls.push(b.threadId + ':' + (b.cursor || ''));
        result = {
          images: [
            {
              id: b.cursor ? 'old' : b.threadId,
              turnId: 'turn',
              order: 0,
              time: b.cursor ? 10 : b.threadId === 'a' ? 30 : 20,
              label: b.cursor ? 'Old image' : b.threadId === 'a' ? 'Newest image' : 'Middle image',
              url: '/api/images?host=h&path=/tmp/a.png',
            },
          ],
          nextCursor: b.threadId === 'a' && !b.cursor ? 'older' : null,
        };
      }
      if (path === '/api/images') {
        await route.fulfill({ contentType: 'image/png', body: png });
        return;
      }
      await route.fulfill({ json: result });
    });
    await page.goto('/');
    if (mobile) await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('button', { name: 'Pictures', exact: true }).click();
    const gallery = page.getByRole('dialog');
    await expect(gallery.getByRole('status')).toContainText('3 pictures · Scan complete');
    await expect(gallery.getByText('Results are incomplete', { exact: false })).toBeVisible();
    expect(calls).toEqual(['a:', 'a:older', 'b:']);
    await expect(gallery.locator('.galleryCaption strong')).toHaveText([
      'Newest image',
      'Middle image',
      'Old image',
    ]);
    await gallery.getByLabel('Picture order').selectOption('oldest');
    await expect(gallery.locator('.galleryCaption strong')).toHaveText([
      'Old image',
      'Middle image',
      'Newest image',
    ]);
    await gallery.getByLabel('Tile size').selectOption('small');
    await gallery.getByRole('button', { name: 'View Old image', exact: true }).click();
    await expect(gallery.getByRole('region', { name: 'Full-size picture' })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(gallery.locator('.galleryViewer header')).toContainText('Middle image');
    await expect
      .poll(() =>
        gallery.locator('.galleryViewer img').evaluate((el: HTMLImageElement) => el.naturalWidth),
      )
      .toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(gallery.locator('.galleryViewer')).toHaveCount(0);
    await page.screenshot({ path: `test-results/gallery-${mobile ? 'mobile' : 'desktop'}.png` });
    expect(await gallery.evaluate((el) => el.scrollWidth <= innerWidth)).toBe(true);
    await gallery.getByRole('button', { name: 'Conversation a', exact: true }).first().click();
    await expect(gallery).toHaveCount(0);
    await expect(page).toHaveURL(/\/hosts\/h\/sessions\/a$/);
    const composer = page.getByRole('textbox', { name: 'Message Codex', exact: true });
    await composer.fill('Keep this draft');
    await page.locator('.chatPictures').click();
    await expect(page.getByRole('dialog').getByRole('status')).toContainText(
      '2 pictures · Scan complete',
    );
    await page.getByRole('button', { name: 'Close pictures', exact: true }).click();
    await expect(composer).toHaveValue('Keep this draft');
  });
