import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
test('phone keeps reading space, reveals controls, and fits a keyboard-sized viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 650 });
  const thread = {
    id: 'phone',
    name: 'Mobile reading',
    cwd: '/project/long/working/directory',
    preview: '',
    createdAt: 1,
    updatedAt: 1,
    status: { type: 'idle' },
  };
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    let r: any = { ok: true };
    if (path === '/api/auth/status') r = { authenticated: true };
    if (path === '/api/state')
      r = {
        hosts: [{ id: 'h', name: 'Manager', state: 'online', roots: ['/'] }],
        projects: [],
        requests: [],
        preferences: { navigationCollapsed: false },
      };
    if (path === '/api/sessions/read') r = { thread };
    if (path === '/api/sessions/list') r = { data: [thread], nextCursor: null };
    if (path === '/api/sessions/open')
      r = {
        thread,
        initialTurnsPage: {
          data: [
            {
              id: 't',
              status: 'completed',
              items: [
                {
                  id: 'u',
                  type: 'userMessage',
                  content: [{ type: 'text', text: 'Make more room to read on mobile.' }],
                },
                {
                  id: 'a',
                  type: 'agentMessage',
                  text:
                    'Navigation and conversation settings are available when you need them. The conversation has more room to breathe.\n\n' +
                    'Here is some additional conversation content to read.\n\n'.repeat(12),
                },
              ],
            },
          ],
          nextCursor: null,
        },
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' },
      };
    if (path === '/api/models') r = { data: [] };
    await route.fulfill({ json: r });
  });
  await page.goto('/hosts/h/sessions/phone');
  const input = page.getByLabel('Message Codex');
  await expect(input).toBeEnabled();
  await expect(page.locator('#workspace-navigation')).not.toBeVisible();
  await expect(page.getByLabel('Working directory', { exact: true })).not.toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveCount(0);
  const transcript = page.getByLabel('Conversation messages');
  expect((await transcript.boundingBox())!.height).toBeGreaterThan(330);
  await input.fill('Keep this draft');
  await expect(input).toHaveCSS('font-size', '16px');
  await page.screenshot({ path: 'test-results/mobile-reading.png' });
  await page.getByRole('button', { name: 'Conversation details', exact: true }).click();
  await expect(page.getByLabel('Working directory', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Conversation details', exact: true }).click();
  await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close conversation controls', exact: true }).click();
  await expect(input).toHaveValue('Keep this draft');
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await expect(page.locator('#workspace-navigation')).toBeVisible();
  const drawer = await page.locator('#workspace-navigation').boundingBox();
  expect(drawer!.x).toBe(0);
  expect(drawer!.y).toBe(0);
  expect(drawer!.height).toBe(650);
  expect(drawer!.width).toBeLessThan(350);
  await expect(page.locator('.main')).toHaveAttribute('inert', '');
  await expect(page.getByRole('button', { name: 'Close sidebar', exact: true })).toBeFocused();
  await page.screenshot({ path: 'test-results/mobile-sidebar.png' });
  await page.getByRole('button', { name: 'Close navigation', exact: true }).click();
  await expect(page.locator('#workspace-navigation')).not.toBeVisible();
  await input.focus();
  await page.setViewportSize({ width: 390, height: 350 });
  await expect
    .poll(async () => Math.round((await page.locator('.app').boundingBox())!.height))
    .toBe(350);
  expect((await transcript.boundingBox())!.height).toBeGreaterThan(100);
  await expect(input).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Send ↗' })).toBeInViewport();
  await expect(input).toHaveValue('Keep this draft');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/mobile-keyboard-space.png' });
  await page.setViewportSize({ width: 390, height: 650 });
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 350 });
    window.visualViewport?.dispatchEvent(new Event('resize'));
  });
  await expect(page.locator('.app')).toHaveCSS('height', '350px');
  await expect(page.locator('.chatHeader')).not.toBeVisible();
  const composer = await page.locator('.composer').boundingBox();
  expect(composer!.y + composer!.height).toBeLessThanOrEqual(350);
  await expect(input).toHaveValue('Keep this draft');
  // iOS can pan the visual viewport without resizing the layout viewport.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, value: 180 });
    window.visualViewport?.dispatchEvent(new Event('scroll'));
  });
  await expect(page.locator('.app')).toHaveCSS('top', '180px');
  const shifted = await page.locator('.composer').boundingBox();
  expect(shifted!.y).toBeGreaterThanOrEqual(180);
  expect(shifted!.y + shifted!.height).toBeLessThanOrEqual(530);
  expect(shifted!.y + shifted!.height).toBeGreaterThan(510);
  // Pinch zoom must not resize/reposition the app underneath the user's gesture.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'scale', { configurable: true, value: 2 });
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 175 });
    Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, value: 240 });
    window.visualViewport?.dispatchEvent(new Event('resize'));
    window.visualViewport?.dispatchEvent(new Event('scroll'));
  });
  await expect(page.locator('.app')).toHaveCSS('height', '350px');
  await expect(page.locator('.app')).toHaveCSS('top', '180px');
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'scale', { configurable: true, value: 1 });
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 650 });
    Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, value: 0 });
    window.visualViewport?.dispatchEvent(new Event('resize'));
  });
  await expect(page.locator('.app')).toHaveCSS('height', '650px');
  await expect(page.locator('.app')).toHaveCSS('top', '0px');
  await expect(input).toHaveValue('Keep this draft');
});
