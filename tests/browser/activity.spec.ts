import { workspaceMock } from './workspace-mock';
import { test, expect, type Page } from '@playwright/test';
async function fixture(page: Page, initial = true) {
  let socket: any,
    online = true;
  const thread = {
    id: 'activity',
    name: 'Activity test',
    cwd: '/project',
    preview: '',
    createdAt: 1,
    updatedAt: 1,
    status: { type: 'active' },
  };
  let turn: any = {
    id: 'turn',
    status: initial ? 'inProgress' : 'completed',
    startedAt: Math.floor(Date.now() / 1000) - 75,
    itemsView: 'full',
    items: [0, 1, 2].map((i) => ({
      id: 'reason-' + i,
      type: 'reasoning',
      summary: [],
      content: [],
    })),
  };
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => (release = resolve));
  await page.routeWebSocket('**/api/events', (ws) => (socket = ws));
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [
          { id: 'host', name: 'Host', state: online ? 'online' : 'offline', roots: ['/project'] },
        ],
        projects: [],
        preferences: {},
        requests: [],
      };
    if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
    if (path === '/api/sessions/read') result = { thread };
    if (path === '/api/sessions/open')
      result = {
        thread: { ...thread, turns: [turn] },
        initialTurnsPage: { data: [turn], nextCursor: null },
      };
    if (path === '/api/sessions/history') result = { data: [turn], nextCursor: null };
    if (path === '/api/models') result = { data: [] };
    if (path === '/api/sessions/action') {
      await pending;
      turn = {
        ...turn,
        id: 'next',
        status: 'inProgress',
        startedAt: Math.floor(Date.now() / 1000),
        items: [],
      };
      result = { turn };
    }
    await route.fulfill({ json: result });
  });
  await page.goto('/hosts/host/sessions/activity');
  await expect(page.getByLabel('Message Codex')).toBeVisible();
  return {
    release,
    event: (method: string, params: any) =>
      socket.send(
        JSON.stringify({
          type: 'event',
          host: 'host',
          message: { method, params: { threadId: thread.id, ...params } },
        }),
      ),
    finish: () => {
      turn = { ...turn, status: 'completed' };
      socket.send(
        JSON.stringify({
          type: 'event',
          host: 'host',
          message: { method: 'turn/completed', params: { threadId: thread.id, turn } },
        }),
      );
    },
    offline: () => {
      online = false;
      socket.send(
        JSON.stringify({
          type: 'hosts',
          hosts: [{ id: 'host', state: 'offline', roots: ['/project'] }],
        }),
      );
    },
  };
}
for (const mobile of [false, true])
  test(`clear activity replaces empty thinking boxes (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const state = await fixture(page);
    const activity = page.getByTestId('reply-activity');
    await expect(activity.getByRole('status')).toHaveText('Thinking');
    await expect(activity.locator('summary')).toContainText('Thinking');
    await expect(page.locator('.transcriptBody > .inlineActivity')).toBeVisible();
    await expect(activity).not.toHaveAttribute('open', '');
    await activity.locator('summary').click();
    await expect(page.locator('.transcript pre')).toHaveCount(0);
    await expect(activity).toContainText('Codex has not provided a progress summary yet.');
    await expect(activity.getByLabel('Elapsed time')).toContainText('1m');
    await page.clock.install();
    await page.clock.fastForward(4 * 60 * 60 * 1000);
    await expect(activity.getByLabel('Elapsed time')).toHaveText(/^4h 1m \d+s$/);
    await expect(activity.locator('.activityLabel')).toHaveClass(/isLoading/);
    state.event('item/reasoning/summaryTextDelta', {
      turnId: 'turn',
      itemId: 'reason-2',
      summaryIndex: 0,
      delta: 'Checking the scroll behavior',
    });
    await expect(activity).toContainText('Checking the scroll behavior');
    await expect(activity.locator('.inlineActivityDetail')).toHaveText(
      'Checking the scroll behavior',
    );
    await expect(page.getByText('Progress summary', { exact: true })).toHaveCount(0);
    state.event('item/started', {
      turnId: 'turn',
      item: { id: 'cmd', type: 'commandExecution', status: 'inProgress', command: 'pnpm test' },
    });
    await expect(activity.getByRole('status')).toHaveText('Running command');
    await expect(activity).toContainText('pnpm test');
    state.event('thread/status/changed', {
      status: { type: 'active', activeFlags: ['waitingOnApproval'] },
    });
    await expect(activity.getByRole('status')).toHaveText('Waiting for approval');
    await expect(activity.locator('.activityLabel')).not.toHaveClass(/isLoading/);
    state.offline();
    await expect(activity.getByRole('status')).toHaveText('Reconnecting…');
  });
test('sending has immediate feedback; quiet periods show age and completion clears the indicator', async ({
  page,
}) => {
  const state = await fixture(page, false);
  await expect(page.getByTestId('reply-activity')).toHaveCount(0);
  await page.getByLabel('Message Codex').fill('Check progress');
  await page.getByLabel('Message Codex').press('Enter');
  await expect(page.getByTestId('reply-activity').getByRole('status')).toHaveText(
    'Sending message…',
  );
  state.release();
  await expect(page.getByTestId('reply-activity').getByRole('status')).toHaveText('Thinking');
  await page.getByTestId('reply-activity').locator('summary').click();
  await page.clock.install();
  await page.clock.fastForward(35000);
  await expect(page.getByTestId('reply-activity')).toContainText('No new activity for');
  await expect(page.getByTestId('reply-activity')).toContainText('Status checked');
  state.finish();
  await expect(page.getByTestId('reply-activity')).toHaveCount(0);
});
test('progress messages are distinct from final replies and only confirmed completion shows Finished', async ({
  page,
}) => {
  const state = await fixture(page);
  state.event('item/completed', {
    turnId: 'turn',
    item: {
      id: 'update',
      type: 'agentMessage',
      phase: 'commentary',
      text: 'I am checking the files.',
    },
  });
  await expect(page.getByText('Codex · Progress update', { exact: true })).toBeVisible();
  await expect(page.locator('.turnOutcome.completed')).toHaveCount(0);
  state.event('item/started', {
    turnId: 'turn',
    item: { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'The fix is ready.' },
  });
  await expect(page.getByText('Codex · Reply in progress', { exact: true })).toBeVisible();
  await expect(page.locator('.turnOutcome.completed')).toHaveCount(0);
  state.event('turn/completed', {
    turn: {
      id: 'turn',
      status: 'completed',
      itemsView: 'full',
      items: [
        {
          id: 'update',
          type: 'agentMessage',
          phase: 'commentary',
          text: 'I am checking the files.',
        },
        { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'The fix is ready.' },
      ],
    },
  });
  await expect(page.getByText('Codex · Final reply', { exact: true })).toBeVisible();
  await expect(page.locator('.turnOutcome.completed')).toContainText('Finished');
  await expect(page.getByTestId('reply-activity')).toHaveCount(0);
  state.event('turn/completed', { turn: { id: 'failed', status: 'failed', items: [] } });
  await expect(page.locator('.turnOutcome.failed')).toContainText('Failed');
  state.event('turn/completed', { turn: { id: 'stopped', status: 'interrupted', items: [] } });
  await expect(page.locator('.turnOutcome.interrupted')).toContainText('Stopped');
});

test('conversation web links include inline-code URLs without changing code blocks or nesting anchors', async ({
  page,
}) => {
  const state = await fixture(page);
  state.event('item/started', {
    turnId: 'turn',
    item: {
      id: 'links',
      type: 'agentMessage',
      phase: 'commentary',
      text: 'Preview at `https://shop.example.test`. Also https://example.com/plain and [named](https://example.com/named) and [`https://example.com/label`](https://example.com/target).\n\n```sh\ncurl https://example.com/code\n```\n\n`javascript:alert(1)`',
    },
  });
  const transcript = page.locator('.transcript');
  const link = transcript.getByRole('link', { name: 'https://shop.example.test', exact: true });
  await expect(link).toHaveAttribute('href', 'https://shop.example.test');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link.locator('code')).toBeVisible();
  await expect(
    transcript.getByRole('link', { name: 'https://example.com/plain', exact: true }),
  ).toBeVisible();
  await expect(transcript.getByRole('link', { name: 'named', exact: true })).toHaveAttribute(
    'href',
    'https://example.com/named',
  );
  await expect(
    transcript.getByRole('link', { name: 'https://example.com/label', exact: true }),
  ).toHaveAttribute('href', 'https://example.com/target');
  await expect(transcript.locator('a a, pre a, a[href^="javascript:"]')).toHaveCount(0);
  state.event('item/started', {
    turnId: 'turn',
    item: {
      id: 'user-links',
      type: 'userMessage',
      content: [
        {
          type: 'text',
          text: 'Open https://shop.example.test, then https://example.com/path_(one).',
        },
      ],
    },
  });
  await expect(
    transcript
      .locator('.user')
      .getByRole('link', { name: 'https://shop.example.test', exact: true }),
  ).toHaveAttribute('href', 'https://shop.example.test');
  await expect(
    transcript
      .locator('.user')
      .getByRole('link', { name: 'https://example.com/path_(one)', exact: true }),
  ).toHaveAttribute('href', 'https://example.com/path_(one)');
});

for (const width of [390, 1280])
  test(`tool calls collapse while progress updates stay visible (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await fixture(page);
    state.event('item/completed', {
      turnId: 'turn',
      item: {
        id: 'update',
        type: 'agentMessage',
        phase: 'commentary',
        text: 'Checking the project now.',
      },
    });
    state.event('item/started', {
      turnId: 'turn',
      item: { id: 'cmd', type: 'commandExecution', status: 'inProgress', command: 'pnpm test' },
    });
    const group = page.locator('.transcriptActivity').first(),
      summary = group.locator(':scope > summary');
    await expect(
      page.locator('.transcript').getByText('Checking the project now.', { exact: true }),
    ).toBeVisible();
    await expect(summary).toContainText('Ran 1 command');
    await expect(group).not.toHaveAttribute('open', '');
    await expect(group.locator('summary').filter({ hasText: 'pnpm test' })).not.toBeVisible();
    await summary.focus();
    await page.keyboard.press('Enter');
    state.event('item/completed', {
      turnId: 'turn',
      item: {
        id: 'cmd2',
        type: 'commandExecution',
        status: 'completed',
        command: 'git status',
        aggregatedOutput: 'working tree clean',
      },
    });
    await expect(summary).toContainText('Ran 2 commands');
    await expect(group).toHaveAttribute('open', '');
    await group.locator('summary').filter({ hasText: 'git status' }).click();
    await expect(group.getByText('working tree clean', { exact: true })).toBeVisible();
    await summary.click();
    state.event('item/completed', {
      turnId: 'turn',
      item: {
        id: 'update2',
        type: 'agentMessage',
        phase: 'commentary',
        text: 'Checks are complete.',
      },
    });
    state.event('item/completed', {
      turnId: 'turn',
      item: { id: 'cmd3', type: 'mcpToolCall', status: 'completed', server: 'test', tool: 'check' },
    });
    state.event('item/started', {
      turnId: 'turn',
      item: {
        id: 'reply',
        type: 'agentMessage',
        phase: 'final_answer',
        text: 'The result is ready.',
      },
    });
    await expect(
      page.locator('.transcript').getByText('Checks are complete.', { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('.transcript').getByText('The result is ready.', { exact: true }),
    ).toBeVisible();
    await expect(page.locator('.transcriptActivity')).toHaveCount(2);
    await expect(group).not.toHaveAttribute('open', '');
    expect(
      await page.locator('.transcript').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  });

test('recorded turn timestamps and step durations survive refresh on desktop and mobile', async ({
  page,
}) => {
  const state = await fixture(page, false);
  const turn = {
    id: 'timed',
    status: 'completed',
    startedAt: 1793534400,
    completedAt: 1793534465,
    durationMs: 65250,
    itemTimings: {
      cmd: { startedAtMs: 1793534401000, completedAtMs: 1793534402250 },
      progress: { startedAtMs: 1793534403000, completedAtMs: 1793534403500 },
    },
    itemsView: 'full',
    items: [
      {
        id: 'cmd',
        type: 'commandExecution',
        command: 'pwd',
        status: 'completed',
        durationMs: 1250,
        aggregatedOutput: '/project',
      },
      { id: 'progress', type: 'agentMessage', phase: 'commentary', text: 'Checking timing.' },
      { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'Timing complete.' },
    ],
  };
  await page.route('**/api/sessions/history', (r) =>
    r.fulfill({ json: { data: [turn], nextCursor: null } }),
  );
  state.event('turn/completed', { turn });
  await page.locator('.turnWork > summary').filter({ hasText: 'Worked for 1m 5s' }).click();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('time[datetime="2026-11-01T12:00:00.000Z"]')).toContainText(
      'Started',
    );
    await expect(
      page.locator('.message').filter({ hasText: 'Checking timing.' }).locator('time'),
    ).toHaveAttribute('datetime', '2026-11-01T12:00:03.000Z');
    await expect(page.locator('.turnOutcome').filter({ hasText: 'Took 1m 5s' })).toContainText(
      'Ended',
    );
    const group = page.locator('.transcriptActivity');
    if (!(await group.getAttribute('open').then((v) => v !== null)))
      await group.locator(':scope > summary').click();
    await expect(group.locator('.conversationTiming')).toContainText('Took 1.3s');
    await expect(group.locator('time')).toHaveAttribute('datetime', '2026-11-01T12:00:01.000Z');
    expect(
      await page.locator('.transcript').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  await page.route('**/api/sessions/open', (r) =>
    r.fulfill({
      json: {
        thread: { id: 'activity', cwd: '/project', updatedAt: 1793534465, turns: [turn] },
        initialTurnsPage: { data: [turn], nextCursor: null },
      },
    }),
  );
  await page.reload();
  await expect(page.locator('.turnOutcome')).toContainText('Took 1m 5s');
  await page.locator('.turnWork > summary').click();
  await page.locator('.transcriptActivity > summary').click();
  await expect(page.locator('.transcriptActivity .conversationTiming')).toContainText('Took 1.3s');
});

for (const width of [390, 1280])
  test(`inline thinking and file change pill (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await fixture(page);
    const activity = page.getByTestId('reply-activity');
    await expect(activity).toBeVisible();
    await expect(activity.locator('summary')).toContainText('Thinking');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(activity.locator('.activityLabel')).toHaveCSS('animation-name', 'none');
    state.event('item/completed', {
      turnId: 'turn',
      item: {
        id: 'patch',
        type: 'fileChange',
        status: 'completed',
        changes: [
          {
            path: '/project/index.ts',
            kind: { type: 'update', move_path: null },
            diff: '@@ -1 +1,2 @@\n-old\n+new\n+extra\n',
          },
        ],
      },
    });
    const pill = page.getByRole('button', {
      name: 'Review 1 changed file, 2 lines added, 1 lines removed',
    });
    await expect(pill).toBeVisible();
    await pill.click();
    const card = page.getByRole('region', { name: 'Latest turn changes' });
    await expect(card).toBeVisible();
    await expect(card.getByRole('region', { name: 'Diff for /project/index.ts' })).toContainText(
      'extra',
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `test-results/inline-changes-${width}.png` });
    await page.getByRole('button', { name: 'Close changes' }).click();
    await expect(card).toHaveCount(0);
  });

test('a newly observed turn uses browser elapsed time across a wall-clock jump', async ({
  page,
}) => {
  await page.clock.install();
  const state = await fixture(page, false);
  const startedAt = Math.floor(Date.now() / 1000) - 6 * 60 * 60;
  state.event('turn/started', {
    turn: { id: 'clock-skew', status: 'inProgress', startedAt, items: [] },
  });
  const progress = page.getByTestId('reply-activity');
  await expect(progress).toBeVisible();
  await progress.locator('summary').click();
  await expect(progress.getByLabel('Elapsed time')).toHaveText(/^\d{1,2}s$/);
  const work = page.locator('.turnWork > summary').filter({ hasText: /^Working/ });
  await expect(work).toHaveText(/^Working for (0 ms|\d{1,2}s)$/);
  await page.clock.setSystemTime(Date.now() + 6 * 60 * 60 * 1000);
  await page.clock.runFor(3000);
  await expect(progress.getByLabel('Elapsed time')).toHaveText(/^\d{1,2}s$/);
  await expect(work).toHaveText(/^Working for \d{1,2}s$/);
});
