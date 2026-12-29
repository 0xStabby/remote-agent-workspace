import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
for (const width of [390, 1280])
  test(`turn work collapses independently of final replies (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let ws: any;
    const thread = {
      id: 'collapse',
      name: 'Collapsible conversation',
      cwd: '/project',
      updatedAt: 1,
      createdAt: 1,
      status: { type: 'active' },
    };
    const items: any[] = [
      { id: 'user', type: 'userMessage', content: [{ type: 'text', text: 'Build the feature.' }] },
      {
        id: 'progress',
        type: 'agentMessage',
        phase: 'commentary',
        text: 'I will inspect the implementation.',
      },
      {
        id: 'read',
        type: 'commandExecution',
        status: 'completed',
        command: 'cat src/app.ts',
        commandActions: [{ type: 'read', name: 'app.ts', path: 'src/app.ts' }],
        aggregatedOutput: 'source code',
      },
      {
        id: 'command',
        type: 'commandExecution',
        status: 'completed',
        command: 'pnpm test',
        commandActions: [],
        aggregatedOutput: 'tests pass',
      },
      { id: 'progress2', type: 'agentMessage', phase: 'commentary', text: 'The checks passed.' },
      { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'The feature is ready.' },
    ];
    let turn: any = {
      id: 'turn',
      status: 'completed',
      startedAt: 1,
      completedAt: 160,
      durationMs: 159000,
      items,
    };
    await page.routeWebSocket('**/api/events', (socket) => (ws = socket));
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'host', state: 'online' }],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [turn], nextCursor: null } };
      if (path === '/api/sessions/history') result = { data: [turn], nextCursor: null };
      if (path === '/api/models') result = { data: [] };
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/host/sessions/collapse');
    const work = page.locator('.turnWork');
    await expect(work).toHaveCount(1);
    await expect(work.locator(':scope > summary')).toHaveText('Worked for 2m 39s');
    await expect(work).not.toHaveAttribute('open', '');
    await expect(page.getByText('Build the feature.', { exact: true })).toBeVisible();
    await expect(page.getByText('The feature is ready.', { exact: true })).toBeVisible();
    await expect(
      page.getByText('I will inspect the implementation.', { exact: true }),
    ).not.toBeVisible();
    await work.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByText('I will inspect the implementation.', { exact: true }),
    ).toBeVisible();
    const tools = page.locator('.transcriptActivity');
    await expect(tools.locator(':scope > summary')).toHaveText('Read 1 file · Ran 1 command');
    await tools.locator(':scope > summary').click();
    await tools.getByText('Read app.ts', { exact: true }).click();
    await expect(page.getByText('source code', { exact: true })).toBeVisible();
    await page.screenshot({ path: `test-results/turn-expanded-${width}.png` });
    await work.locator(':scope > summary').click();
    await expect(page.getByText('The feature is ready.', { exact: true })).toBeVisible();
    await page.screenshot({ path: `test-results/turn-collapsed-${width}.png` });
    await page.reload();
    await expect(work).not.toHaveAttribute('open', '');
    // A new running turn starts expanded; finishing it folds its work automatically.
    turn = {
      id: 'next',
      status: 'inProgress',
      startedAt: Math.floor(Date.now() / 1000) - 20,
      items: [
        {
          id: 'next-progress',
          type: 'agentMessage',
          phase: 'commentary',
          text: 'Working on the next step.',
        },
      ],
    };
    const emit = (method: string, params: any) =>
      ws.send(
        JSON.stringify({
          type: 'event',
          host: 'host',
          message: { method, params: { threadId: 'collapse', ...params } },
        }),
      );
    emit('turn/started', { turn });
    const next = page.locator('.turnWork').last();
    await expect(next).toHaveAttribute('open', '');
    turn = {
      ...turn,
      status: 'completed',
      durationMs: 22000,
      items: [
        ...turn.items,
        {
          id: 'next-final',
          type: 'agentMessage',
          phase: 'final_answer',
          text: 'Next step complete.',
        },
      ],
    };
    emit('turn/completed', { turn });
    await expect(next).not.toHaveAttribute('open', '');
    await expect(page.getByText('Next step complete.', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
