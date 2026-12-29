import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
test('first message streams without reload and waits for initial attachment', async ({ page }) => {
  const thread = {
    id: 'fresh',
    name: 'Fresh conversation',
    preview: '',
    cwd: '/root/sample-clone',
    status: { type: 'idle' },
    updatedAt: 1,
    createdAt: 1,
    turns: [],
  };
  let emit: (m: any) => void = () => {},
    opens = 0,
    sends = 0,
    release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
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
        hosts: [
          {
            id: 'example-dev',
            name: 'Dev host',
            target: 'root@example-dev',
            state: 'online',
            roots: ['/root'],
          },
        ],
        projects: [
          { id: 'sample', host: 'example-dev', name: 'Sample', path: thread.cwd, previews: [] },
        ],
        preferences: {},
        requests: [],
      };
    if (path === '/api/sessions/list') result = { data: [], nextCursor: null };
    if (path === '/api/sessions/new') result = { host: 'example-dev', thread };
    if (path === '/api/sessions/read') result = { thread };
    if (path === '/api/models') result = { data: [] };
    if (path === '/api/sessions/open') {
      opens++;
      await gate;
      result = { thread, initialTurnsPage: { data: [], nextCursor: null } };
    }
    if (path === '/api/sessions/action') {
      sends++;
      const turn = { id: 'turn-1', items: [], status: 'inProgress' };
      emit({ method: 'turn/started', params: { threadId: 'fresh', turn } });
      emit({
        method: 'item/started',
        params: {
          threadId: 'fresh',
          turnId: turn.id,
          item: { id: 'answer', type: 'agentMessage', text: '' },
        },
      });
      emit({
        method: 'item/agentMessage/delta',
        params: { threadId: 'fresh', turnId: turn.id, itemId: 'answer', delta: 'LIVE_FIRST_REPLY' },
      });
      // Events arrive before the send response, as they can with a fast daemon.
      result = { turn };
    }
    await route.fulfill({ json: result });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New session in Sample on Dev host' }).click();
  await page.getByRole('textbox', { name: 'Message Codex' }).fill('Test first message');
  await expect(page.getByRole('button', { name: 'Connecting…' })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Message Codex' }).press('Control+Enter');
  expect(sends).toBe(0);
  release();
  await expect(page.getByRole('button', { name: 'Send ↗' })).toBeEnabled();
  await page.getByRole('button', { name: 'Send ↗' }).click();
  await expect(page.locator('.transcript')).toContainText('LIVE_FIRST_REPLY');
  expect(sends).toBe(1);
  expect(opens).toBeGreaterThan(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
