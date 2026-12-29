import { workspaceMock } from './workspace-mock';
import { test, expect, type Page } from '@playwright/test';
const cwd = '/root/.codex/worktrees/worktree-id/notebook';
const thread = {
  id: 'reconcile',
  name: 'Reconcile test',
  preview: '',
  cwd,
  status: { type: 'active' },
  turns: [],
  updatedAt: 1,
  createdAt: 1,
};
const turn = (status: string, text: string) => ({
  id: 'turn',
  status,
  itemsView: 'full',
  items: [{ id: 'reply', type: 'agentMessage', text }],
});
async function fixture(page: Page) {
  let socket: any,
    finished = false,
    failSteer = false,
    history = 0;
  const mutations: any[] = [];
  await page.routeWebSocket('**/api/events', (ws) => {
    socket = ws;
  });
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      body = route.request().postDataJSON();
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
    if (path === '/api/sessions/read') result = { thread };
    if (path === '/api/sessions/open')
      result = {
        thread,
        cwd,
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' },
        initialTurnsPage: { data: [turn('inProgress', 'Partial answer')], nextCursor: null },
      };
    if (path === '/api/models') result = { data: [] };
    if (path === '/api/sessions/history') {
      history++;
      result = {
        data: [
          turn(
            finished ? 'completed' : 'inProgress',
            finished ? 'Complete answer recovered from history' : 'Partial answer',
          ),
        ],
        nextCursor: null,
      };
    }
    if (path === '/api/sessions/action') {
      mutations.push(body);
      if (failSteer) {
        finished = true;
        await route.fulfill({ status: 400, json: { error: 'no active turn to steer' } });
        return;
      }
      // Completion may arrive before the HTTP turn/start response.
      socket.send(
        JSON.stringify({
          type: 'event',
          host: 'host',
          message: {
            method: 'turn/completed',
            params: {
              threadId: thread.id,
              turn: { ...turn('completed', 'Immediate complete reply'), id: 'next' },
            },
          },
        }),
      );
      result = { turn: { ...turn('inProgress', ''), id: 'next' } };
    }
    await route.fulfill({ json: result });
  });
  return {
    finish: () => {
      finished = true;
    },
    failSteer: () => {
      failSteer = true;
    },
    mutations,
    history: () => history,
    event: (method: string, params: any) =>
      socket.send(
        JSON.stringify({
          type: 'event',
          host: 'host',
          message: { method, params: { threadId: thread.id, ...params } },
        }),
      ),
  };
}
for (const mobile of [false, true])
  test(`recovers a missed completion and keeps the actual working directory visible (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const state = await fixture(page);
    await page.goto('/hosts/host/sessions/reconcile');
    await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
    await expect(page.getByLabel('Working directory', { exact: true })).toHaveText(cwd);
    state.finish();
    await expect(page.locator('.message.agent')).toContainText(
      'Complete answer recovered from history',
      { timeout: 12000 },
    );
    await expect(page.getByRole('button', { name: 'Send ↗' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Conversation permissions')).toBeEnabled();
    expect(state.mutations).toHaveLength(0);
    // Visible replies suppress completion popups; dismiss only if one was shown.
    const notice = page.getByRole('button', { name: /Dismiss notification/ });
    if (await notice.isVisible()) await notice.click();
    await page.getByLabel('Message Codex').fill('Next task');
    await page.getByRole('button', { name: 'Send ↗', exact: true }).click();
    await expect(page.locator('.message.agent').last()).toContainText('Immediate complete reply');
    await expect(page.getByRole('button', { name: 'Send ↗' })).toBeVisible();
    expect(state.mutations).toHaveLength(1);
    expect(state.mutations[0].action).toBe('send');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
test('a stale steer failure refreshes history and preserves the draft without replaying it', async ({
  page,
}) => {
  const state = await fixture(page);
  state.failSteer();
  await page.goto('/hosts/host/sessions/reconcile');
  await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
  await page.getByLabel('Message Codex').fill('Did you finish?');
  await page.getByLabel('Message Codex').press('Enter');
  await expect(page.getByRole('alert')).toContainText('no active turn to steer');
  await expect(page.getByRole('button', { name: 'Send ↗' })).toBeVisible();
  await expect(page.getByLabel('Message Codex')).toHaveValue('Did you finish?');
  await expect(page.locator('.message.agent')).toContainText(
    'Complete answer recovered from history',
  );
  expect(state.mutations).toHaveLength(1);
});
test('burst events and final authoritative content update the entire response', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto('/hosts/host/sessions/reconcile');
  await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
  for (const delta of [' one', ' two', ' three'])
    state.event('item/agentMessage/delta', { turnId: 'turn', itemId: 'reply', delta });
  state.event('turn/completed', { turn: turn('completed', 'Full terminal reply') });
  await expect(page.locator('.message.agent')).toContainText('Full terminal reply');
  await expect(page.getByRole('button', { name: 'Send ↗' })).toBeVisible();
  state.event('thread/settings/updated', {
    threadSettings: {
      cwd: '/root/notebook',
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
    },
  });
  await expect(page.getByLabel('Working directory', { exact: true })).toHaveText('/root/notebook');
});

for (const mobile of [false, true])
  test(`streamed text survives repeated stale history and refresh (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const state = await fixture(page);
    await page.goto('/hosts/host/sessions/reconcile');
    const reply = page.locator('.message.agent');
    await expect(reply).toContainText('Partial answer');
    let expected = 'Partial answer';
    for (const delta of [
      '. First sentence stays.',
      ' Second sentence stays.',
      ' Third sentence stays.',
    ]) {
      state.event('item/agentMessage/delta', { turnId: 'turn', itemId: 'reply', delta });
      expected += delta;
      await expect(reply).toContainText(expected);
      const before = state.history();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect.poll(() => state.history()).toBeGreaterThan(before);
      await page.waitForTimeout(100);
      await expect(reply).toContainText(expected);
    }
    await page.getByLabel('Session actions').click();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
    await expect(reply).toContainText(expected);
    state.finish();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(reply).toContainText('Complete answer recovered from history');
  });

for (const mobile of [false, true])
  test(`resume temporary IDs never duplicate messages or progress (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const state = await fixture(page);
    const items = [
      {
        id: 'user-real',
        type: 'userMessage',
        content: [{ type: 'text', text: 'Check the project', text_elements: [] }],
      },
      ...['First progress report', 'Second progress report', 'Third progress report'].map(
        (text, i) => ({ id: `message-${i}`, type: 'agentMessage', text, phase: 'commentary' }),
      ),
    ];
    const snapshot = { ...turn('inProgress', ''), items };
    let polls = 0,
      fail = false;
    await page.route('**/api/sessions/open', (r) =>
      r.fulfill({
        json: {
          thread,
          cwd,
          initialTurnsPage: {
            data: [
              { ...snapshot, items: items.map((item, i) => ({ ...item, id: `item-${i + 1}` })) },
            ],
            nextCursor: 'temporary-cursor',
          },
        },
      }),
    );
    await page.route('**/api/sessions/history', (r) => {
      polls++;
      return fail
        ? r.fulfill({ status: 503, json: { error: 'History unavailable' } })
        : r.fulfill({ json: { data: [snapshot], nextCursor: null } });
    });
    await page.goto('/hosts/host/sessions/reconcile');
    await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
    const messages = page.locator('.transcript .message');
    await expect(messages).toHaveCount(4);
    await expect(page.getByRole('button', { name: 'Load older turns' })).toHaveCount(0);
    expect(polls).toBeGreaterThan(0);
    state.event('item/agentMessage/delta', {
      turnId: 'turn',
      itemId: 'message-2',
      delta: '. More detail stays visible.',
    });
    await expect(messages.last()).toContainText('More detail stays visible.');
    for (let i = 0; i < 2; i++) {
      const before = polls;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect.poll(() => polls).toBeGreaterThan(before);
      await expect(messages).toHaveCount(4);
      await expect(messages.last()).toContainText('More detail stays visible.');
    }
    await page.getByLabel('Session actions').click();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
    await expect(messages).toHaveCount(4);
    await expect(messages.last()).toContainText('More detail stays visible.');
    // A failed identity-resolution read must not fall back to temporary IDs.
    fail = true;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Retry connection' })).toBeVisible();
    await expect(messages).toHaveCount(4);
    fail = false;
    await page.getByRole('button', { name: 'Retry connection' }).click();
    await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
    await expect(messages).toHaveCount(4);
    expect(state.mutations).toHaveLength(0);
  });

test('older item pages prepend within a turn and preserve newer streamed text', async ({
  page,
}) => {
  const state = await fixture(page);
  const partial = { ...turn('inProgress', 'Latest reply'), itemsView: 'summary' };
  await page.route('**/api/sessions/open', (r) =>
    r.fulfill({
      json: { thread, cwd, initialTurnsPage: { data: [partial], nextCursor: 'item-page' } },
    }),
  );
  await page.route('**/api/sessions/history', (r) => {
    const b = r.request().postDataJSON();
    return r.fulfill({
      json: b.cursor
        ? {
            data: [
              {
                ...partial,
                items: [
                  { id: 'older', type: 'agentMessage', text: 'Earlier work' },
                  { id: 'reply', type: 'agentMessage', text: 'Stale reply' },
                ],
              },
            ],
            nextCursor: 'turn-page',
          }
        : { data: [partial], nextCursor: 'item-page' },
    });
  });
  await page.goto('/hosts/host/sessions/reconcile');
  await expect(page.locator('.message.agent')).toContainText('Latest reply');
  state.event('item/agentMessage/delta', {
    turnId: 'turn',
    itemId: 'reply',
    delta: ' still streaming',
  });
  await page.getByRole('button', { name: 'Load older messages' }).click();
  await expect(page.locator('.message.agent')).toContainText([
    'Earlier work',
    'Latest reply still streaming',
  ]);
  await page.getByRole('button', { name: 'Load older messages' }).click();
  await expect(page.locator('.message.agent')).toHaveCount(2);
});
test('a later completion and late metadata leave mobile ready to send the existing draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await page.goto('/hosts/host/sessions/reconcile');
  await expect(page.getByRole('button', { name: 'Steer ↗' })).toBeVisible();
  const box = page.getByLabel('Message Codex');
  await box.fill('Follow up');
  state.event('turn/completed', { turn: { ...turn('completed', 'Latest reply'), id: 'newer' } });
  state.event('thread/tokenUsage/updated', { turnId: 'unloaded' });
  await page.getByRole('button', { name: 'Send ↗' }).click();
  await expect.poll(() => state.mutations.length).toBe(1);
  expect(state.mutations[0]).toMatchObject({ action: 'send', text: 'Follow up' });
});
