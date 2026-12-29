import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
for (const mobile of [false, true])
  test(`native goal controls and external updates (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const thread = {
      id: 'goal-test',
      name: 'Goal test',
      cwd: '/project',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    let turn = {
      id: 'first',
      status: 'inProgress',
      items: [
        { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'First turn result' },
      ],
      itemsView: 'full',
    };
    let goal: any = {
      threadId: thread.id,
      objective: 'Build the documented features and verify the result.',
      status: 'active',
      tokensUsed: 1234,
      tokenBudget: null,
      timeUsedSeconds: 39,
      createdAt: 1,
      updatedAt: 1,
    };
    let events: any;
    const actions: any[] = [];
    await page.routeWebSocket('**/api/events', (ws) => (events = ws));
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'host', name: 'Host', state: 'online', roots: ['/project'] }],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read' || path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [turn], nextCursor: null } };
      if (path === '/api/sessions/history') result = { data: [turn], nextCursor: null };
      if (path === '/api/models') result = { data: [] };
      if (path === '/api/sessions/goal') result = { goal };
      if (path === '/api/sessions/goal-action') {
        const b = route.request().postDataJSON();
        actions.push(b);
        if (b.action === 'clear') goal = null;
        else if (b.action === 'edit') goal = { ...goal, objective: b.objective };
        else goal = { ...goal, status: b.action === 'pause' ? 'paused' : 'active' };
        result = { goal };
      }
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/host/sessions/' + thread.id);
    await page.getByRole('button', { name: 'Pursuing goal 39s' }).click();
    await expect(page.getByRole('region', { name: 'Conversation goal' })).toContainText(
      '1,234 tokens used',
    );
    turn = { ...turn, status: 'completed' };
    events.send(
      JSON.stringify({
        type: 'event',
        host: 'host',
        message: { method: 'turn/completed', params: { threadId: thread.id, turn } },
      }),
    );
    await expect(page.getByText('Codex · Turn reply', { exact: true })).toBeVisible();
    await expect(page.locator('.turnOutcome.completed')).toContainText(
      'Codex is still pursuing the goal.',
    );
    await expect(page.locator('.tabActivity.running').first()).toBeVisible();
    // The next turn exists only in daemon history. Recover it without reloading.
    turn = { ...turn, id: 'second', status: 'inProgress', items: [] };
    await expect(page.getByTestId('reply-activity')).toBeVisible({ timeout: 12000 });
    turn = {
      ...turn,
      status: 'interrupted',
      items: [{ id: 'note', type: 'agentMessage', phase: 'commentary', text: 'Checking progress' }],
    };
    events.send(
      JSON.stringify({
        type: 'event',
        host: 'host',
        message: { method: 'turn/completed', params: { threadId: thread.id, turn } },
      }),
    );
    await expect(page.locator('.turnOutcome.interrupted')).toHaveText(
      /Turn interrupted.*still pursuing the goal/,
    );
    turn = { ...turn, id: 'third', status: 'inProgress', items: [] };
    events.send(
      JSON.stringify({
        type: 'event',
        host: 'host',
        message: { method: 'turn/started', params: { threadId: thread.id, turn } },
      }),
    );
    await expect(page.getByTestId('reply-activity').getByRole('status')).toHaveText('Thinking');
    await expect(page.locator('.turnOutcome.completed strong')).toHaveText('Turn finished');
    await expect(page.locator('.turnOutcome.interrupted strong')).toHaveText('Turn interrupted');
    await expect(page.locator('.turnWork summary').filter({ hasText: 'Work stopped' })).toHaveCount(
      0,
    );
    await expect(page.getByText('Codex · Turn reply', { exact: true })).toBeVisible();
    await page.getByLabel('Pause goal', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Goal paused 39s' })).toBeVisible();
    await page.getByLabel('Edit goal', { exact: true }).click();
    await page.getByLabel('Goal objective', { exact: true }).fill('Revised objective');
    await page.getByRole('button', { name: 'Save goal' }).click();
    await expect(page.getByText('Revised objective', { exact: true })).toBeVisible();
    await page.getByLabel('Resume goal', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pursuing goal 39s' })).toBeVisible();
    goal = { ...goal, status: 'complete', timeUsedSeconds: 65 };
    events.send(
      JSON.stringify({
        type: 'event',
        host: 'host',
        message: { method: 'thread/goal/updated', params: { threadId: thread.id, goal } },
      }),
    );
    await expect(page.getByRole('button', { name: 'Goal complete 1m 5s' })).toBeVisible();
    await expect(page.getByLabel('Resume goal', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `test-results/goal-${mobile ? 'mobile' : 'desktop'}.png` });
    page.once('dialog', (d) => d.accept());
    await page.getByLabel('Clear goal', { exact: true }).click();
    await expect(page.locator('.goalPill')).toHaveCount(0);
    expect(actions.map((a) => a.action)).toEqual(['pause', 'edit', 'resume', 'clear']);
  });
