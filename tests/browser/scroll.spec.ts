import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
for (const mobile of [false, true])
  test(`jump to latest restores following new messages (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const thread = {
      id: 'long',
      name: 'Long conversation',
      preview: '',
      cwd: '/root/project',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    const turn = {
      id: 'turn',
      status: 'inProgress',
      items: Array.from({ length: 30 }, (_, i) => ({
        id: 'message-' + i,
        type: 'agentMessage',
        text: 'Message ' + i + '\n\nMore text in this message.',
      })),
    };
    let emit: (message: any) => void = () => {};
    await page.routeWebSocket('**/api/events', (ws) => {
      emit = (message) => ws.send(JSON.stringify({ type: 'event', host: 'example-dev', message }));
    });
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'example-dev', state: 'online' }],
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
    await page.goto('/hosts/example-dev/sessions/long');
    await expect(page.locator('.message')).toHaveCount(30);
    const transcript = page.locator('.transcript'),
      jump = page.getByRole('button', { name: 'Jump to latest', exact: true });
    const distance = () =>
      transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    await expect.poll(distance).toBeLessThan(5);
    await expect(jump).toHaveCount(0);
    // A queued layout scroll must not cancel an upward gesture before movement.
    await transcript.evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -50 }));
      el.dispatchEvent(new Event('scroll'));
    });
    await expect(jump).toBeVisible();
    await jump.click();
    // Downward wheel input at the bottom does not opt out during later layout shifts.
    await transcript.evaluate((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: 50 })));
    // Background layout and content changes must not change the user's follow intent.
    if (mobile) await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('button', { name: /^Overview/ }).click();
    emit({
      method: 'item/agentMessage/delta',
      params: {
        threadId: 'long',
        turnId: 'turn',
        itemId: 'message-29',
        delta: '\n\n' + 'Background reply. '.repeat(300),
      },
    });
    if (mobile) await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('button', { name: /^Workspaces/ }).click();
    await expect.poll(distance).toBeLessThan(5);
    await expect(jump).toHaveCount(0);
    // A late image/details expansion does not change the transcript viewport size.
    await transcript
      .locator('.message')
      .last()
      .evaluate((el) => {
        el.style.minHeight = '1800px';
      });
    await expect.poll(distance).toBeLessThan(5);
    await page.setViewportSize({ width: mobile ? 390 : 1280, height: mobile ? 600 : 650 });
    await expect.poll(distance).toBeLessThan(5);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(distance).toBeLessThan(5);
    if (mobile) await page.screenshot({ path: 'test-results/activity-compact-mobile.png' });
    await transcript.hover();
    await page.mouse.wheel(0, -900);
    await expect.poll(distance).toBeGreaterThan(100);
    await expect(jump).toBeVisible();
    emit({
      method: 'item/completed',
      params: {
        threadId: 'long',
        turnId: 'turn',
        item: { id: 'extra', type: 'agentMessage', text: 'NEWEST MESSAGE' },
      },
    });
    await expect(page.locator('.message')).toHaveCount(31);
    expect(await distance()).toBeGreaterThan(100);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect(await distance()).toBeGreaterThan(100);
    await expect(jump).toBeVisible();
    await jump.click();
    await expect.poll(distance).toBeLessThan(5);
    await expect(jump).toHaveCount(0);
    emit({
      method: 'item/completed',
      params: {
        threadId: 'long',
        turnId: 'turn',
        item: { id: 'extra2', type: 'agentMessage', text: 'FOLLOWING AGAIN' },
      },
    });
    await expect(page.locator('.message')).toHaveCount(32);
    await expect.poll(distance).toBeLessThan(5);
    await transcript.hover();
    await page.mouse.wheel(0, -900);
    await expect(jump).toBeVisible();
    await page.getByLabel('Message Codex').fill('Continue please');
    await page.getByRole('button', { name: 'Steer ↗', exact: true }).click();
    await expect.poll(distance).toBeLessThan(5);
    await expect(jump).toHaveCount(0);
  });
