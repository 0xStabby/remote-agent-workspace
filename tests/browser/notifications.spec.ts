import { completeNotification } from './explore-mock';
import { workspaceMock } from './workspace-mock';
import { test, expect, type Page } from '@playwright/test';
async function openNotificationSettings(page: Page) {
  const settings = page.getByRole('button', { name: 'Settings', exact: true }),
    expand = page.getByRole('button', { name: 'Expand navigation', exact: true });
  await expect(settings.or(expand).filter({ visible: true }).first()).toBeVisible();
  if (!(await settings.isVisible())) await expand.click();
  await settings.click();
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
}
async function setup(page: Page, permission = 'default', name = 'Notification conversation') {
  await page.addInitScript(
    ({ permission }) => {
      (window as any).notices = [];
      (window as any).permissionRequests = 0;
      class FakeNotification {
        static permission = permission;
        static async requestPermission() {
          (window as any).permissionRequests++;
          return (this.permission = permission === 'denied' ? 'denied' : 'granted');
        }
        onclick: any;
        onerror: any;
        constructor(
          public title: string,
          public options: any,
        ) {
          (window as any).notices.push(this);
        }
        close() {}
      }
      Object.defineProperty(window, 'Notification', {
        value: FakeNotification,
        configurable: true,
      });
    },
    { permission },
  );
  let socket: any;
  await page.routeWebSocket('**/api/events', (ws) => {
    socket = ws;
  });
  const thread = {
    id: 'reply',
    name,
    cwd: '/root/project',
    preview: 'Improve workspace notifications',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
  };
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [{ id: 'host', name: 'Host', state: 'online', roots: ['/root'] }],
        projects: [],
        preferences: {},
        requests: [],
      };
    if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
    if (path === '/api/sessions/open' || path === '/api/sessions/read')
      result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
    if (path === '/api/sessions/history')
      result = {
        data: [
          {
            id: 'summary',
            items: [
              {
                type: 'agentMessage',
                text:
                  '**Recovered** reply with [details](https://example.com). ' +
                  'Long answer. '.repeat(80),
              },
            ],
          },
        ],
      };
    if (path === '/api/models') result = { data: [] };
    await route.fulfill({ json: result });
  });
  await page.goto('/');
  await expect.poll(() => !!socket).toBe(true);
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  return (id: string, status = 'completed') => {
    if (status === 'completed')
      socket.send(JSON.stringify({ type: 'explore-state', state: completeNotification(page, id) }));
    socket.send(
      JSON.stringify({
        type: 'event',
        host: 'host',
        message: {
          method: 'turn/completed',
          params: {
            threadId: 'reply',
            turn: {
              id,
              status,
              items:
                id === 'summary' ? [] : [{ type: 'agentMessage', text: 'Private reply contents' }],
            },
          },
        },
      }),
    );
  };
}
test('permission is explicit; replies notify once, open conversation, and can be disabled', async ({
  page,
}) => {
  const complete = await setup(page);
  expect(await page.evaluate(() => (window as any).permissionRequests)).toBe(0);
  await openNotificationSettings(page);
  await page.getByRole('button', { name: 'Enable notifications', exact: true }).click();
  await expect(page.getByText('Desktop notifications are on.')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  complete('one');
  complete('one');
  complete('failed', 'failed');
  await expect.poll(() => page.evaluate(() => (window as any).notices.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).notices[0].title)).toBe(
    'RAW · Notification conversation',
  );
  expect(await page.evaluate(() => (window as any).notices[0].options.body)).toBe(
    'Private reply contents',
  );
  await page.evaluate(() => (window as any).notices[0].onclick());
  await expect(page).toHaveURL(/\/hosts\/host\/sessions\/reply$/);
  await openNotificationSettings(page);
  await page.getByRole('button', { name: 'Turn off notifications' }).click();
  complete('two');
  await expect(
    page.getByRole('button', { name: 'Enable notifications', exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as any).notices.length)).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('workspace-desktop-notifications'))).toBe(
    'false',
  );
});
test('blocked permission explains how to enable without repeated prompts', async ({ page }) => {
  await setup(page, 'denied');
  await openNotificationSettings(page);
  await expect(page.getByText(/Notifications are blocked/)).toBeVisible();
  expect(await page.evaluate(() => (window as any).permissionRequests)).toBe(0);
});

test('summary completion recovers a readable bounded preview', async ({ page }) => {
  const complete = await setup(page);
  await openNotificationSettings(page);
  await page.getByRole('button', { name: 'Enable notifications', exact: true }).click();
  await expect(page.getByText('Desktop notifications are on.')).toBeVisible();
  complete('summary');
  complete('summary');
  await expect.poll(() => page.evaluate(() => (window as any).notices.length)).toBe(1);
  const body = await page.evaluate(() => (window as any).notices[0].options.body);
  expect(body).toMatch(/^Recovered reply with details\./);
  expect(body.length).toBeLessThanOrEqual(240);
  expect(body).toMatch(/…$/);
});

test('unnamed conversations use their opening message as the notification title', async ({
  page,
}) => {
  const complete = await setup(page, 'default', '');
  await openNotificationSettings(page);
  await page.getByRole('button', { name: 'Enable notifications', exact: true }).click();
  await expect(page.getByText('Desktop notifications are on.')).toBeVisible();
  complete('unnamed');
  await expect
    .poll(() => page.evaluate(() => (window as any).notices[0]?.title))
    .toBe('RAW · Improve workspace notifications');
});

test('in-app completion opens its conversation without desktop permission and dismisses duplicates', async ({
  page,
}) => {
  const complete = await setup(page, 'denied');
  await expect(page.locator('.sessionCard')).toContainText('Notification conversation');
  complete('in-app');
  complete('in-app');
  complete('failed', 'failed');
  const notices = page.getByRole('region', { name: 'Finished conversations' });
  await expect(notices.getByText('Reply finished', { exact: true })).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).notices.length)).toBe(0);
  await notices.getByRole('button', { name: /Reply finished.*Notification conversation/ }).click();
  await expect(page).toHaveURL(/\/hosts\/host\/sessions\/reply$/);
  await expect(notices.getByText('Reply finished', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Overview/ }).click();
  complete('next');
  await notices
    .getByRole('button', { name: 'Dismiss notification for Notification conversation' })
    .click();
  await expect(notices.getByText('Reply finished', { exact: true })).toHaveCount(0);
});

test('completion chime plays once per completed turn and respects persisted mute', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).tones = 0;
    class FakeAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      async resume() {}
      createOscillator() {
        return {
          type: '',
          frequency: { value: 0 },
          connect() {},
          disconnect() {},
          start() {
            (window as any).tones++;
          },
          stop() {},
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime() {},
            linearRampToValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
          connect() {},
          disconnect() {},
        };
      }
    }
    Object.defineProperty(window, 'AudioContext', { value: FakeAudioContext });
  });
  const complete = await setup(page);
  await openNotificationSettings(page);
  await page.getByRole('button', { name: 'Test sound', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).tones)).toBe(2);
  complete('sound');
  complete('sound');
  complete('failure', 'failed');
  await expect.poll(() => page.evaluate(() => (window as any).tones)).toBe(4);
  await page.getByRole('checkbox', { name: 'Play a sound when a reply finishes' }).uncheck();
  complete('muted');
  await expect(
    page
      .getByRole('region', { name: 'Finished conversations' })
      .getByText('Reply finished', { exact: true }),
  ).toHaveCount(2);
  expect(await page.evaluate(() => (window as any).tones)).toBe(4);
  await page.reload();
  await openNotificationSettings(page);
  await expect(
    page.getByRole('checkbox', { name: 'Play a sound when a reply finishes' }),
  ).not.toBeChecked();
});

test('bell history retains read updates, filters unread, and survives reload', async ({ page }) => {
  const complete = await setup(page, 'denied');
  complete('history');
  const bell = () => page.getByRole('button', { name: /Notification history, / });
  await expect(bell()).toHaveAccessibleName('Notification history, 1 unread');
  await page
    .getByRole('button', { name: 'Dismiss notification for Notification conversation' })
    .click();
  await bell().click();
  const panel = page.getByRole('dialog', { name: 'Notifications', exact: true });
  await expect(panel.locator('.notificationHistoryRow')).toHaveCount(1);
  await expect(bell()).toHaveAccessibleName('Notification history, 1 unread');
  await panel.getByRole('button', { name: 'Mark all read', exact: true }).click();
  await expect(bell()).toHaveAccessibleName('Notification history, 0 unread');
  await panel.getByRole('button', { name: 'Unread', exact: true }).click();
  await expect(panel.getByText('No unread notifications.')).toBeVisible();
  await panel.getByRole('button', { name: 'All', exact: true }).click();
  await panel.getByRole('button', { name: 'Mark unread: Notification conversation' }).click();
  await expect(bell()).toHaveAccessibleName('Notification history, 1 unread');
  await page.keyboard.press('Escape');
  await expect(panel).not.toBeVisible();
  await expect(bell()).toBeFocused();
  await page.reload();
  await bell().click();
  await expect(panel.locator('.notificationHistoryRow')).toHaveCount(1);
  await panel.locator('.notificationHistoryOpen').click();
  await expect(page).toHaveURL(/sessions\/reply$/);
  await expect(bell()).toHaveAccessibleName('Notification history, 0 unread');
  await expect(panel).not.toBeVisible();
  await bell().click();
  await expect(panel.locator('.notificationHistoryRow')).toHaveCount(1);
  await page.screenshot({ path: '/tmp/cw-notification-history-desktop.png' });
});
test('viewing a conversation suppresses alerts and marks new replies read', async ({ page }) => {
  const complete = await setup(page, 'denied');
  await page.locator('.sessionCard a').click();
  await expect(page.locator('.composer')).toBeVisible();
  complete('active');
  await expect(page.getByRole('button', { name: 'Notification history, 0 unread' })).toBeVisible();
  await expect(page.locator('.completionNotice')).toHaveCount(0);
  await page.getByRole('button', { name: /^Overview/ }).click();
  complete('away');
  await expect(page.locator('.completionNotice')).toHaveCount(1);
  await page.locator('.sessionCard a').click();
  await expect(page.locator('.completionNotice')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Notification history, 0 unread' })).toBeVisible();
});
test('mobile bell opens a full screen history and restores focus', async ({ page }) => {
  await setup(page, 'denied');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  const bell = page.getByRole('button', { name: /Notification history, / });
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Notifications', exact: true });
  await expect(panel).toBeVisible();
  expect((await panel.boundingBox())?.width).toBe(390);
  await page.screenshot({ path: '/tmp/cw-notification-history-mobile.png' });
  await page.keyboard.press('Escape');
  await expect(bell).toBeFocused();
});

test('expired popups stay unread and a background window does not mark replies read', async ({
  page,
}) => {
  const complete = await setup(page, 'denied');
  await page.locator('.sessionCard a').click();
  await expect(page.locator('.composer')).toBeVisible();
  await page.evaluate(() =>
    Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true }),
  );
  complete('background');
  await expect(page.getByRole('button', { name: 'Notification history, 1 unread' })).toBeVisible();
  await expect(page.locator('.completionNotice')).toHaveCount(1);
  await expect(page.locator('.completionNotice')).toHaveCount(0, { timeout: 10000 });
  await expect(page.getByRole('button', { name: 'Notification history, 1 unread' })).toBeVisible();
  await page.evaluate(() => {
    delete (document as any).hasFocus;
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.getByRole('button', { name: 'Notification history, 0 unread' })).toBeVisible();
});

test('an intermediate goal turn stays quiet and the completing turn alerts', async ({ page }) => {
  const complete = await setup(page, 'denied');
  let status = 'active',
    reads = 0;
  await page.route('**/api/sessions/goal', async (route) => {
    reads++;
    await route.fulfill({ json: { goal: { status } } });
  });
  complete('intermediate');
  await expect.poll(() => reads).toBe(1);
  status = 'complete';
  complete('last');
  await expect(page.locator('.completionNotice')).toHaveCount(1);
  await expect.poll(() => reads).toBe(2);
  await page
    .getByRole('button', { name: 'Dismiss notification for Notification conversation' })
    .click();
  await expect(page.locator('.completionNotice')).toHaveCount(0);
});
