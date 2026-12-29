import { selectOption } from './select';
import { test, expect, type Page } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
async function fixture(page: Page, extra = false) {
  let socket: any,
    updatedOne = 2,
    waiting: Promise<void> | undefined,
    release: (() => void) | undefined;
  let preferences: any = {},
    archived = false,
    name = 'First task';
  const searches: any[] = [],
    actions: any[] = [];
  const projects = [
    { id: 'alpha', host: 'h', name: 'Alpha', path: '/alpha', previews: [] },
    { id: 'beta', host: 'h', name: 'Beta', path: '/beta', previews: [] },
  ];
  const chat = (id: string) => ({
    id,
    name:
      id === 'one'
        ? name
        : id === 'old'
          ? 'Older match'
          : id === 'three'
            ? 'Old pinned task'
            : 'Second task',
    cwd: id === 'two' ? '/beta' : '/alpha',
    preview: '',
    createdAt: 1,
    updatedAt: id === 'two' ? 3 : id === 'three' ? 1 : updatedOne,
    canAcceptDirectInput: true,
    status: { type: 'idle' },
    turns: [],
  });
  await page.routeWebSocket('**/api/events', (ws) => {
    socket = ws;
  });
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      b = route.request().postDataJSON();
    let r: any = { ok: true };
    if (path === '/api/auth/status') r = { authenticated: true };
    if (path === '/api/state')
      r = {
        hosts: [{ id: 'h', name: 'Manager', state: 'online', roots: ['/'], target: 'test' }],
        projects,
        requests: [],
        preferences,
      };
    if (path === '/api/preferences') preferences = b;
    if (path === '/api/sessions/list' || path === '/api/sessions/search') {
      await waiting;
      searches.push(b);
      r = {
        data: b.archived
          ? archived
            ? [chat('one')]
            : []
          : b.search === 'older'
            ? [chat('old')]
            : [...(!archived ? [chat('one')] : []), chat('two'), ...(extra ? [chat('three')] : [])],
        nextCursor: null,
      };
    }
    if (path === '/api/projects/sessions')
      r = {
        data:
          b.project === 'alpha'
            ? [...(!archived ? [chat('one')] : []), ...(extra ? [chat('three')] : [])]
            : [chat('two')],
        nextCursor: null,
      };
    if (path === '/api/sessions/read' || path === '/api/sessions/open')
      r = { thread: chat(b.threadId), initialTurnsPage: { data: [], nextCursor: null } };
    if (path === '/api/sessions/action') {
      actions.push(b);
      if (b.action === 'archive') archived = true;
      if (b.action === 'unarchive') archived = false;
      if (b.action === 'rename') name = b.text;
      r = { thread: chat(b.threadId) };
    }
    if (path === '/api/models') r = { data: [] };
    await route.fulfill({ json: r });
  });
  return {
    pause: () => {
      waiting = new Promise<void>((r) => (release = r));
    },
    resume: () => {
      waiting = undefined;
      release?.();
    },
    update: (time: number) => {
      updatedOne = time;
    },
    start: () => {
      updatedOne = 12;
      socket.send(
        JSON.stringify({
          type: 'event',
          host: 'h',
          message: {
            method: 'turn/started',
            params: { threadId: 'one', turn: { id: 't', status: 'inProgress', items: [] } },
          },
        }),
      );
    },
    preferences: () => preferences,
    searches,
    actions,
    reply: () => {
      updatedOne = 10;
      socket.send(
        JSON.stringify({
          type: 'event',
          host: 'h',
          message: {
            method: 'turn/completed',
            params: { threadId: 'one', turn: { id: 't', status: 'completed', items: [] } },
          },
        }),
      );
    },
    attention: () =>
      socket.send(
        JSON.stringify({
          type: 'requests',
          requests: [{ id: 'approval', host: 'h', params: { threadId: 'two' } }],
        }),
      ),
  };
}
test('project pins, hidden projects and expanded conversations persist; chats open in workspaces', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Project actions for Beta', exact: true }).click();
  await page.getByRole('button', { name: 'Pin project', exact: true }).click();
  await expect(page.locator('.projectLink').first()).toContainText('Beta');
  await page.getByRole('button', { name: 'Expand Beta', exact: true }).click();
  await page
    .locator('.projectRecent')
    .getByRole('link', { name: 'Second task', exact: true })
    .click();
  await expect(page).toHaveURL(/sessions\/two$/);
  await expect(page.getByLabel('Message Codex')).toBeVisible();
  await page
    .getByRole('button', { name: 'Conversation actions for Second task', exact: true })
    .click();
  await page.getByRole('button', { name: 'Pin conversation', exact: true }).click();
  await expect(page.locator('.pinnedChats')).toContainText('Second task');
  await expect.poll(() => state.preferences().navigation?.pinnedProjects).toEqual(['beta']);
  await expect
    .poll(async () =>
      page.evaluate(async () =>
        Object.entries((await (await fetch('/api/explore-state')).json()).threads)
          .filter(([, v]: any) => v.pinned)
          .map(([k]) => k),
      ),
    )
    .toEqual(['h:two']);
  await page.reload();
  await expect(page.locator('.pinnedChats')).toContainText('Second task');
  await expect(page.getByRole('button', { name: 'Collapse Beta', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Project actions for Alpha', exact: true }).click();
  await page.getByRole('button', { name: 'Remove from sidebar', exact: true }).click();
  await expect(page.locator('.projectLink')).toHaveCount(1);
  await page.getByText('Hidden projects', { exact: true }).click();
  await page.getByRole('button', { name: 'Restore Alpha', exact: true }).click();
  await expect(page.locator('.projectLink')).toHaveCount(2);
  await selectOption(page.getByLabel('Conversation view'), 'chronological');
  await expect(page.locator('.projectNavItem')).toHaveCount(0);
  await selectOption(page.getByLabel('Conversation view'), 'attention');
  await expect(page.getByText('Nothing needs attention.')).toBeVisible();
  await page
    .locator('.pinnedChats')
    .getByRole('button', { name: 'Conversation actions for Second task', exact: true })
    .click();
  await page.getByRole('button', { name: 'Mark unread', exact: true }).click();
  await expect(page.locator('.pinnedChats .chatState.unread')).toHaveCount(1);
  await page.keyboard.press('Shift+Escape');
  await expect(page.locator('.pinnedChats .chatState.unread')).toHaveCount(0);
  await page.keyboard.press('Control+b');
  await expect(page.locator('#workspace-navigation')).not.toBeVisible();
  await page.keyboard.press('Control+b');
  await expect(page.locator('#workspace-navigation')).toBeVisible();
  await selectOption(page.getByLabel('Conversation view'), 'projects');
  await page.screenshot({ path: 'test-results/navigation-desktop.png' });
});
test('search reaches older chats; rename, archive, restore and reopen work on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: /Search conversations/ }).click();
  const search = page.getByRole('dialog', { name: 'Search conversations', exact: true });
  await search.getByLabel('Search all conversations').fill('older');
  await expect(search.getByRole('link', { name: 'Older match', exact: true })).toBeVisible();
  expect(state.searches.some((s) => s.search === 'older')).toBe(true);
  await search.getByRole('link', { name: 'Older match', exact: true }).click();
  await expect(page).toHaveURL(/sessions\/old$/);
  if (await page.getByRole('button', { name: 'Expand navigation', exact: true }).isVisible())
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: 'Expand Alpha', exact: true }).click();
  await page
    .getByRole('button', { name: 'Conversation actions for First task', exact: true })
    .click();
  await page.getByRole('button', { name: 'Rename conversation', exact: true }).click();
  await page.getByLabel('Conversation name').fill('Renamed task');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(
    page.locator('.projectRecent').getByRole('link', { name: 'Renamed task', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Conversation actions for Renamed task', exact: true })
    .click();
  await page.getByRole('button', { name: 'Archive conversation', exact: true }).click();
  await expect(
    page.locator('.projectRecent').getByRole('link', { name: 'Renamed task', exact: true }),
  ).toHaveCount(0);
  if (await page.getByRole('button', { name: 'Expand navigation', exact: true }).isVisible())
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: /Search conversations/ }).click();
  await selectOption(search.getByLabel('Conversation search scope'), 'archived');
  await expect(search.getByText('Renamed task', { exact: true })).toBeVisible();
  await search.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(search.getByText('Renamed task', { exact: true })).toHaveCount(0);
  await selectOption(search.getByLabel('Conversation search scope'), 'active');
  await search.getByRole('link', { name: 'Renamed task', exact: true }).click();
  await expect(page).toHaveURL(/sessions\/one$/);
  await expect(
    page.locator('[data-conversation="h:one"]').getByLabel('Message Codex'),
  ).toBeVisible();
  expect(state.actions.map((a) => a.action)).toEqual(['rename', 'archive', 'unarchive']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (await page.getByRole('button', { name: 'Expand navigation', exact: true }).isVisible())
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.screenshot({ path: 'test-results/navigation-mobile.png' });
});

test('projects follow latest conversations, show unread and attention, and retain alphabetical choice', async ({
  page,
}) => {
  const state = await fixture(page, true);
  await page.goto('/');
  const projects = page.locator('.projectNavItem');
  await expect(projects).toHaveCount(2);
  await expect(projects.first()).toHaveAttribute('data-project', 'beta');
  await page.getByRole('button', { name: 'Expand Alpha', exact: true }).click();
  const alpha = page.locator('[data-project="alpha"]');
  await expect(alpha.locator('.projectRecent .conversationNavRow>a')).toHaveText([
    'First task',
    'Old pinned task',
  ]);
  await alpha
    .getByRole('button', { name: 'Conversation actions for Old pinned task', exact: true })
    .click();
  await page.getByRole('button', { name: 'Pin conversation', exact: true }).click();
  await expect(alpha.locator('.projectRecent .conversationNavRow>a')).toHaveText([
    'First task',
    'Old pinned task',
  ]);
  state.reply();
  await expect(projects.first()).toHaveAttribute('data-project', 'alpha');
  await expect(alpha.locator('.projectActivity')).toContainText('2 unread');
  state.attention();
  await expect(page.locator('[data-project="beta"] .projectActivity')).toContainText(
    '1 needs attention',
  );
  await selectOption(page.getByLabel('Conversation view'), 'projects-attention');
  await expect(projects.first()).toHaveAttribute('data-project', 'beta');
  await selectOption(page.getByLabel('Conversation view'), 'projects-alpha');
  await expect(projects.first()).toHaveAttribute('data-project', 'alpha');
  await expect.poll(() => state.preferences().navigation?.order).toBe('projects-alpha');
  await page.reload();
  await expect(page.getByLabel('Conversation view')).toHaveAttribute(
    'data-value',
    'projects-alpha',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await selectOption(page.getByLabel('Conversation view'), 'projects');
  await expect(projects.first()).toHaveAttribute('data-project', 'alpha');
  await page.screenshot({ path: 'test-results/project-activity-mobile.png' });
});

test('cached project activity survives slow reloads and refreshes on events and foregrounding', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto('/');
  const projects = page.locator('.projectNavItem');
  await expect(projects.first()).toHaveAttribute('data-project', 'beta');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('workspace-project-activity-v1')))
    .toContain('latest');
  state.pause();
  await page.reload();
  await expect(projects).toHaveCount(2);
  await expect(projects.first()).toHaveAttribute('data-project', 'beta');
  await expect(projects.first().locator('.projectActivity')).toContainText('1 unread');
  state.resume();
  await expect.poll(() => state.searches.length).toBeGreaterThan(1);
  state.start();
  await expect(projects.first()).toHaveAttribute('data-project', 'alpha');
  state.update(1);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(projects.first()).toHaveAttribute('data-project', 'beta');
  state.reply();
  await expect(projects.first()).toHaveAttribute('data-project', 'alpha');
  state.attention();
  await expect(page.locator('[data-project="beta"] .projectActivity')).toContainText(
    '1 needs attention',
  );
});

test('chat IDs copy from conversation and navigation menus, including clipboard failure', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if ((window as any).denyCopy) throw Error('Denied');
          (window as any).copiedId = text;
        },
      },
      configurable: true,
    });
  });
  await page.goto('/hosts/h/sessions/one');
  const chat = page.locator('.chat').first();
  await chat.getByLabel('Session actions', { exact: true }).click();
  await chat.getByRole('button', { name: 'Copy chat ID', exact: true }).click();
  await expect(chat.getByRole('status')).toHaveText('Chat ID copied.');
  expect(await page.evaluate(() => (window as any).copiedId)).toBe('one');
  await page.getByRole('button', { name: 'Expand Beta', exact: true }).click();
  await page
    .getByRole('button', { name: 'Conversation actions for Second task', exact: true })
    .click();
  const menu = page.getByRole('dialog', { name: 'Conversation actions', exact: true });
  await menu.getByRole('button', { name: 'Copy chat ID', exact: true }).click();
  await expect(menu.getByRole('status')).toHaveText('Chat ID copied.');
  expect(await page.evaluate(() => (window as any).copiedId)).toBe('two');
  await menu.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page
    .getByRole('button', { name: 'Conversation actions for Second task', exact: true })
    .click();
  await page.evaluate(() => {
    (window as any).denyCopy = true;
  });
  await menu.getByRole('button', { name: 'Copy chat ID', exact: true }).click();
  await expect(menu.getByRole('alert')).toContainText('Could not copy. Chat ID: two');
  expect(state.actions).toEqual([]);
});

for (const width of [1440, 390])
  test(`global search includes archived history, IDs, pagination and stale-response protection at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    let release: (() => void) | undefined;
    const slow = new Promise<void>((r) => (release = r)),
      calls: any[] = [];
    await page.route('**/api/sessions/search', async (route) => {
      const b = route.request().postDataJSON();
      calls.push(b);
      if (b.search === 'slow') await slow;
      const row = (id: string, name: string) => ({
        id,
        name,
        cwd: '/old-project',
        updatedAt: 1,
        createdAt: 1,
        status: { type: 'idle' },
        preview: '',
      });
      const data =
        b.search === 'slow'
          ? [row('stale', 'Stale result')]
          : b.search === 'chat-id'
            ? b.archived
              ? []
              : [row('chat-id', 'Found by ID')]
            : b.archived
              ? [row('archived', 'Archived history')]
              : b.cursor
                ? [row('second-page', 'Older body match')]
                : [row('first-page', 'Body match')];
      await route.fulfill({
        json: { data, nextCursor: !b.archived && !b.cursor && !b.search ? 'next' : null },
      });
    });
    await page.goto('/');
    if (width < 500)
      await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('button', { name: /Search conversations/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Search conversations', exact: true }),
      input = dialog.getByLabel('Search all conversations');
    await expect(dialog.getByRole('link', { name: 'Body match', exact: true })).toBeVisible();
    await expect(dialog.getByText('Archived history', { exact: true })).toBeVisible();
    await dialog
      .getByRole('button', { name: 'More results · Manager · Active', exact: true })
      .click();
    await expect(dialog.getByRole('link', { name: 'Older body match', exact: true })).toBeVisible();
    await input.fill('slow');
    await expect.poll(() => calls.filter((b) => b.search === 'slow').length).toBe(2);
    await input.fill('chat-id');
    await expect(dialog.getByRole('link', { name: 'Found by ID', exact: true })).toBeVisible();
    release?.();
    await expect(dialog.getByText('Stale result', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
