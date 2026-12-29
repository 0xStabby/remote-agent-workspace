import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
for (const mobile of [false, true])
  test(`compression status reconciles and clears (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const thread = {
      id: 'compression',
      name: 'Compression check',
      preview: '',
      cwd: '/root/project',
      status: { type: 'active', activeFlags: [] },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    let turn: any = {
      id: 'turn',
      status: 'inProgress',
      items: [],
      itemsView: 'full',
      activity: { kind: 'compacting', checkedAt: Date.now() },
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
        result = {
          thread,
          initialTurnsPage: { data: [{ ...turn, activity: null }], nextCursor: null },
        };
      if (path === '/api/sessions/history') result = { data: [turn], nextCursor: null };
      if (path === '/api/models') result = { data: [] };
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/example-dev/sessions/compression');
    const activity = page.getByTestId('reply-activity');
    await expect(activity).toContainText('Thinking');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(activity).toContainText('Compressing conversation history');
    await expect(activity).toContainText('making room for your next reply');
    await page.reload();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(activity).toContainText('Compressing conversation history', { timeout: 10000 });
    turn = {
      ...turn,
      activity: null,
      items: [{ id: 'reply', type: 'agentMessage', text: 'Hello', phase: null }],
    };
    emit({
      method: 'item/started',
      params: { threadId: thread.id, turnId: 'turn', item: turn.items[0] },
    });
    await expect(activity).toContainText('Writing reply');
    turn = { ...turn, status: 'interrupted' };
    emit({ method: 'turn/completed', params: { threadId: thread.id, turn } });
    await expect(activity).toHaveCount(0);
    await expect(page.locator('.turnOutcome')).toContainText('Stopped');
  });
