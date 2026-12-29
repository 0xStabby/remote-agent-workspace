import { test, expect, type Page } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
async function fixture(page: Page, fail = false) {
  const actions: any[] = [];
  let forked = false;
  const thread = (id: string) => ({
    id,
    host: 'h',
    name: id === 'original' ? 'Original task' : 'Edited task',
    forkedFromId: id === 'fork' ? 'original' : null,
    cwd: '/alpha',
    preview: '',
    createdAt: 1,
    updatedAt: 2,
    canAcceptDirectInput: true,
    status: { type: 'idle' },
    turns: [],
  });
  const turns = [
    {
      id: 'first',
      status: 'completed',
      items: [
        {
          id: 'user',
          type: 'userMessage',
          content: [
            { type: 'text', text: 'Original message' },
            { type: 'image', url: png },
          ],
        },
        { id: 'reply', type: 'agentMessage', text: 'Original reply' },
      ],
    },
    {
      id: 'second',
      status: 'completed',
      items: [
        { id: 'user2', type: 'userMessage', content: [{ type: 'text', text: 'Later message' }] },
      ],
    },
  ];
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      b = route.request().postDataJSON();
    let r: any = { ok: true };
    if (path === '/api/auth/status') r = { authenticated: true };
    if (path === '/api/state')
      r = {
        hosts: [{ id: 'h', name: 'Manager', state: 'online', roots: ['/'], target: 'test' }],
        projects: [{ id: 'alpha', host: 'h', name: 'Alpha', path: '/alpha', previews: [] }],
        requests: [],
        preferences: {},
      };
    if (path === '/api/sessions/list' || path === '/api/projects/sessions')
      r = { data: [thread('original'), ...(forked ? [thread('fork')] : [])], nextCursor: null };
    if (path === '/api/sessions/read' || path === '/api/sessions/open')
      r = {
        thread: thread(b.threadId),
        initialTurnsPage: {
          data: b.threadId === 'original' ? [...turns].reverse() : [],
          nextCursor: null,
        },
      };
    if (path === '/api/sessions/history')
      r = { data: b.threadId === 'original' ? [...turns].reverse() : [], nextCursor: null };
    if (path === '/api/models') r = { data: [] };
    if (path === '/api/sessions/action') {
      actions.push(b);
      if (b.action === 'fork') {
        if (fail) {
          await route.abort();
          return;
        }
        forked = true;
        r = { thread: thread('fork') };
      }
    }
    await route.fulfill({ json: r });
  });
  await page.goto('/hosts/h/sessions/original');
  await expect(page.getByLabel('Message Codex')).toBeVisible();
  await page.getByLabel('Conversation messages').hover();
  await page.mouse.wheel(0, -2000);
  return actions;
}
for (const mobile of [false, true])
  test(`edit creates a fork draft, preserves original and images (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    );
    const actions = await fixture(page);
    const original = page.locator('[data-conversation="h:original"] .chat');
    await original.getByLabel('Message Codex').fill('Unsent original draft');
    await original.getByRole('button', { name: 'Edit message', exact: true }).first().click();
    await original
      .getByRole('textbox', { name: 'Edit message', exact: true })
      .fill('Changed message');
    await original.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(actions).toHaveLength(0);
    await original.getByRole('button', { name: 'Edit message', exact: true }).first().click();
    await original
      .getByRole('textbox', { name: 'Edit message', exact: true })
      .fill('Changed message');
    await original.getByRole('button', { name: 'Continue in fork' }).click();
    await expect(page).toHaveURL(/sessions\/fork$/);
    const fork = page.locator('[data-conversation="h:fork"] .chat');
    await expect(fork.getByLabel('Message Codex')).toHaveValue('Changed message');
    await expect(fork.getByRole('img', { name: 'Attached image', exact: true })).toBeVisible();
    await expect(fork.locator('.message')).toHaveCount(0);
    expect(actions).toEqual([
      { host: 'h', threadId: 'original', action: 'fork', beforeTurnId: 'first' },
    ]);
    await expect(original.getByLabel('Message Codex')).toHaveValue('Unsent original draft');
    await expect(original.locator('.message.user').first()).toContainText('Original message');
    await expect(fork.locator('.chatHeader .forkIcon')).toBeVisible();
    await expect(page.locator('.conversationTabLink:visible .forkIcon').first()).toBeVisible();
    const sent = page.waitForResponse('**/api/sessions/action');
    await fork.getByRole('button', { name: 'Send ↗', exact: true }).click();
    await sent;
    expect(actions).toHaveLength(2);
    expect(actions.at(-1)).toMatchObject({
      threadId: 'fork',
      action: 'send',
      text: 'Changed message',
      images: [{ url: png }],
    });
    await page.reload();
    await expect(page.locator('[data-conversation="h:fork"] .chatHeader .forkIcon')).toBeVisible();
    if (mobile) await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('button', { name: 'Expand Alpha', exact: true }).click();
    await expect(page.locator('.conversationNavRow .forkIcon')).toHaveCount(1);
  });
test('uncertain fork failure retains edited text and does not replay mutation', async ({
  page,
}) => {
  const actions = await fixture(page, true);
  await page.getByRole('button', { name: 'Edit message', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Edit message', exact: true }).fill('Keep this edit');
  await page.getByRole('button', { name: 'Continue in fork' }).click();
  await expect(page.locator('.messageEditor [role="alert"]')).toContainText(
    'a fork may already have been created',
  );
  await expect(page.getByRole('textbox', { name: 'Edit message', exact: true })).toHaveValue(
    'Keep this edit',
  );
  await expect(page.getByRole('button', { name: 'Continue in fork' })).toBeDisabled();
  expect(actions).toHaveLength(1);
});
