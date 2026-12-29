import { exploreMock } from './explore-mock';
import { selectOption } from './select';
import { workspaceCatalog, archiveWorkspaceConversation } from '../../server/workspaces';
import { readFileSync } from 'node:fs';
import {
  test,
  expect,
  type BrowserContext,
  type Page,
  type WebSocketRoute,
} from '@playwright/test';
const dockTabs = (page: Page, kind: string) =>
  page.locator(`.nestedTabName[data-kind="${kind}"]:visible`);
const activeTab = (page: Page, kind: string) =>
  page.locator(`.nestedTabName[data-kind="${kind}"][data-active="true"]:visible`);
const threads = ['one', 'two'].map((id) => ({
  id,
  name: 'Conversation ' + id,
  preview: '',
  cwd: '/project',
  createdAt: 1,
  updatedAt: 1,
  status: { type: 'idle' },
  turns: [],
}));
async function fixture(
  context: BrowserContext,
  state: { revision: number; catalog: any },
  control = { fail: false },
  onSocket?: (socket: WebSocketRoute) => void,
) {
  await context.routeWebSocket('**/api/events', (socket) => onSocket?.(socket));
  await context.route('**/api/**', async (route) => {
    if (await exploreMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      body = route.request().postDataJSON();
    let result: any = { ok: true };
    if (path === '/api/workspaces') {
      if (body) {
        if (control.fail) return route.abort();
        if (body.revision !== state.revision)
          return route.fulfill({
            status: 409,
            json: { error: 'Workspaces changed in another window.' },
          });
        state.revision++;
        state.catalog = workspaceCatalog.parse(body.catalog);
      }
      result = state;
    }
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [{ id: 'host', name: 'Host', state: 'online', roots: ['/project'] }],
        projects: [
          { id: 'project', host: 'host', name: 'Project', path: '/project', previews: [] },
        ],
        preferences: {},
        requests: [],
      };
    if (path === '/api/sessions/list') result = { data: threads, nextCursor: null };
    if (path === '/api/sessions/read' || path === '/api/sessions/open')
      result = {
        thread: threads.find((t) => t.id === body.threadId),
        initialTurnsPage: { data: [], nextCursor: null },
      };
    if (path === '/api/catalogue') result = { entries: [] };
    if (path === '/api/files') result = { entries: [] };
    if (path === '/api/git') result = { output: 'Clean', code: 0 };
    if (path === '/api/models') result = { data: [] };
    await route.fulfill({ json: result });
  });
}
async function addWorkspace(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add workspace', exact: true }).first().click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
}
test('workspaces directly contain conversation tabs and independent devices restore splits and drafts', async ({
  browser,
}) => {
  const state = { revision: 0, catalog: null as any },
    a = await browser.newContext({
      baseURL: 'http://127.0.0.1:4319',
      viewport: { width: 1600, height: 1000 },
    }),
    b = await browser.newContext({
      baseURL: 'http://127.0.0.1:4319',
      viewport: { width: 1600, height: 1000 },
    });
  try {
    await fixture(a, state);
    await fixture(b, state);
    const page = await a.newPage();
    await page.goto('/hosts/host/sessions/one');
    await page.getByLabel('Message Codex').fill('Retained draft');
    await page.getByLabel('Choose images or video').setInputFiles({
      name: 'draft.png',
      mimeType: 'image/png',
      buffer: readFileSync('public/app-icon-512.png'),
    });
    await expect(page.locator('.layoutDock')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add layout', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: /Overview/ }).click();
    await page.locator('.cardBody').filter({ hasText: 'Conversation two' }).click();
    const area = page.locator('.conversationLayout'),
      box = await area.boundingBox();
    await page
      .locator('.conversationTabLink:visible')
      .filter({ hasText: 'Conversation two' })
      .dragTo(area, { targetPosition: { x: box!.width - 30, y: box!.height / 2 } });
    await expect(page.locator('.conversationPane:visible')).toHaveCount(2);
    await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
    const second = await b.newPage();
    await second.goto('/');
    await expect(second.locator('.conversationPane:visible')).toHaveCount(2);
    const personal = state.catalog.selectedWorkspace;
    await addWorkspace(page, 'Trading');
    await expect(dockTabs(second, 'workspace')).toHaveCount(2);
    await expect(activeTab(second, 'workspace')).toHaveAttribute('data-id', personal);
    await page.locator(`.nestedTabName[data-id="${personal}"]:visible`).click();
    await expect(
      page.locator('[data-conversation="host:one"]').getByLabel('Message Codex'),
    ).toHaveValue('Retained draft');
    await expect(page.locator('[data-conversation="host:one"] .attachmentPreview')).toHaveCount(1);
    const outer = page.locator('.workspaceDock > .nestedDockSurface'),
      outerBox = await outer.boundingBox();
    await dockTabs(page, 'workspace')
      .filter({ hasText: 'Trading' })
      .dragTo(outer, { targetPosition: { x: outerBox!.width - 20, y: outerBox!.height / 2 } });
    await expect(second.locator('.nestedConversation:visible')).toHaveCount(2);
    await second.setViewportSize({ width: 390, height: 650 });
    await dockTabs(second, 'workspace').filter({ hasText: 'Personal' }).click();
    await second
      .locator('.mobileConversationTabs [data-root-conversation="host:two"]:visible')
      .click();
    await expect(second.locator('[data-conversation="host:two"]')).toBeVisible();
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await a.close();
    await b.close();
  }
});
test('failed saves pause without retries and recover the saved workspace', async ({
  context,
  page,
}) => {
  const state = { revision: 0, catalog: null as any },
    control = { fail: false };
  await fixture(context, state, control);
  await page.goto('/hosts/host/sessions/one');
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  control.fail = true;
  await addWorkspace(page, 'Offline workspace');
  await expect(page.getByRole('alert')).toContainText('Saving is paused');
  const revision = state.revision;
  control.fail = false;
  await page.waitForTimeout(2500);
  expect(state.revision).toBe(revision);
  await expect(activeTab(page, 'workspace')).toHaveText('Offline workspace');
  await page.getByRole('button', { name: 'Load saved workspaces' }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Personal');
});
test('simultaneous stale edits cannot overwrite another device and reads do not trigger save loops', async ({
  context,
  page,
}) => {
  const state = { revision: 0, catalog: null as any };
  await fixture(context, state);
  await page.goto('/hosts/host/sessions/one');
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByLabel('Message Codex')).toBeVisible();
  await expect(second.getByText('Saved across devices', { exact: true })).toBeVisible();
  const stable = state.revision;
  await page.waitForTimeout(4500);
  expect(state.revision).toBe(stable);
  // Background daemon metadata is a read, not an edit to the shared arrangement.
  const oldName = threads[0].name;
  threads[0].name = 'Updated daemon title';
  try {
    await page.getByRole('button', { name: /Overview/ }).click();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.locator('.conversationTabLink').first()).toHaveText('Updated daemon title');
    await page.waitForTimeout(600);
    expect(state.revision).toBe(stable);
  } finally {
    threads[0].name = oldName;
  }

  await page.getByRole('button', { name: /^Workspaces/ }).click();
  state.revision++;
  state.catalog.workspaces[0].name = 'Other device';
  await page.getByRole('button', { name: 'Manage workspace Personal', exact: true }).click();
  await page.getByRole('button', { name: 'Rename workspace', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Local edit');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Saving is paused');
  expect(state.catalog.workspaces[0].name).toBe('Other device');
  await page.getByRole('button', { name: 'Load saved workspaces' }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Other device');
});

test('legacy browser tabs join the existing conversation set without another imported layout', async ({
  context,
  page,
}) => {
  const state = {
    revision: 1,
    catalog: {
      structureVersion: 2,
      selectedWorkspace: 'w',
      selectedLayout: 'l',
      workspaces: [
        {
          id: 'w',
          name: 'Personal',
          layouts: [
            {
              id: 'l',
              name: 'Conversations',
              geometry: null,
              sessions: [{ ...threads[0], host: 'host' }],
              active: 'host:one',
            },
          ],
        },
      ],
    },
  };
  await fixture(context, state);
  await page.addInitScript(
    (thread) =>
      sessionStorage.setItem('workspace-tabs', JSON.stringify([{ ...thread, host: 'host' }])),
    threads[1],
  );
  await page.goto('/workspaces');
  await expect(page.locator('.conversationTabLink:visible')).toHaveCount(2);
  await expect.poll(() => state.catalog.workspaces[0].layouts[0].sessions.length).toBe(2);
  expect(state.catalog.workspaces[0].layouts).toHaveLength(1);
  await expect(page.locator('.layoutDock')).toHaveCount(0);
});
test('conversation tools open beside their chat, follow its tab, retain input, and sync to mobile', async ({
  browser,
}) => {
  const state = { revision: 0, catalog: null as any },
    a = await browser.newContext({
      baseURL: 'http://127.0.0.1:4319',
      viewport: { width: 1600, height: 1000 },
    }),
    b = await browser.newContext({
      baseURL: 'http://127.0.0.1:4319',
      viewport: { width: 1600, height: 1000 },
    });
  try {
    await fixture(a, state);
    await fixture(b, state);
    const page = await a.newPage();
    await page.goto('/hosts/host/sessions/one');
    await page
      .locator('[data-conversation="host:one"]')
      .getByLabel('Message Codex')
      .fill('Keep this chat draft');
    await page.getByRole('button', { name: /Overview/ }).click();
    await page.locator('.cardBody').filter({ hasText: 'Conversation two' }).click();
    await page.getByRole('button', { name: 'Add tools to Conversation one', exact: true }).click();
    await page.getByRole('button', { name: 'Git Repository operations', exact: true }).click();
    await page.getByLabel('Git argument').fill('Keep this tool input');
    await expect(
      page.locator('[data-conversation="host:one"]').getByLabel('Message Codex'),
    ).toBeVisible();
    await expect(page.getByLabel('Git argument')).toBeVisible();
    await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Overview/ }).click();
    await page.locator('.cardBody').filter({ hasText: 'Conversation two' }).click();
    await expect(page.getByLabel('Git argument')).not.toBeVisible();
    await page
      .locator('.conversationTabLink:visible')
      .filter({ hasText: 'Conversation one' })
      .click();
    await expect(page.getByLabel('Git argument')).toHaveValue('Keep this tool input');
    await expect(
      page.locator('[data-conversation="host:one"]').getByLabel('Message Codex'),
    ).toHaveValue('Keep this chat draft');
    await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
    const second = await b.newPage();
    await second.goto('/');
    await expect(second.getByLabel('Git argument')).toBeVisible();
    await expect(
      second.locator('[data-conversation="host:one"]').getByLabel('Message Codex'),
    ).toBeVisible();
    const stable = state.revision;
    await page.waitForTimeout(4500);
    expect(state.revision).toBe(stable);
    await second.setViewportSize({ width: 390, height: 650 });
    await selectOption(second.getByLabel('Conversation panel', { exact: true }), 'host:one');
    await expect(
      second.locator('[data-conversation="host:one"]').getByLabel('Message Codex'),
    ).toBeVisible();
    await selectOption(
      second.getByLabel('Conversation panel', { exact: true }),
      state.catalog.workspaces[0].layouts[0].conversationTools['host:one'].widgets[0].id,
    );
    await expect(second.getByLabel('Git argument')).toBeVisible();
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: 'test-results/conversation-tools-desktop.png' });
    await second.screenshot({ path: 'test-results/conversation-tools-mobile.png' });
    await expect(second.getByText('Saved across devices', { exact: true })).toBeVisible();
    await page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/workspaces' && r.request().method() === 'GET',
    );
    await page.getByRole('button', { name: 'Close Git widget', exact: true }).click();
    await expect(
      page.locator('[data-conversation="host:one"]').getByLabel('Message Codex'),
    ).toBeVisible();
    await expect(
      page.locator('.conversationTools .flexlayout__tabset_tabbar_outer:visible'),
    ).toHaveCount(0);
  } finally {
    await a.close();
    await b.close();
  }
});
test('empty workspaces can still contain standalone combined tools', async ({ context, page }) => {
  const state = { revision: 0, catalog: null as any };
  await fixture(context, state);
  await page.goto('/workspaces');
  await page.getByRole('button', { name: 'Add widget', exact: true }).click();
  await page
    .getByRole('button', { name: 'Project Tools All four tools together', exact: true })
    .click();
  await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toBeVisible();
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close Project Tools widget', exact: true }).click();
  await expect(page.getByText('Choose a session to get started.', { exact: true })).toBeVisible();
});

test('explicit grouping keeps live panels and shared tools; rename, restore and detach work', async ({
  browser,
}) => {
  const state = { revision: 0, catalog: null as any },
    a = await browser.newContext({
      baseURL: 'http://127.0.0.1:4319',
      viewport: { width: 1600, height: 1000 },
    }),
    b = await browser.newContext({
      baseURL: 'http://127.0.0.1:4319',
      viewport: { width: 1600, height: 1000 },
    });
  try {
    await fixture(a, state);
    await fixture(b, state);
    const page = await a.newPage();
    let opens = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/sessions/open') opens++;
    });
    await page.goto('/hosts/host/sessions/one');
    await page.getByLabel('Message Codex').fill('First draft');
    await page.getByRole('button', { name: 'Add tools to Conversation one', exact: true }).click();
    await page.getByRole('button', { name: 'Git Repository operations', exact: true }).click();
    await page.getByLabel('Git argument').fill('Shared tool draft');
    await page.getByRole('button', { name: /Overview/ }).click();
    await page.locator('.cardBody').filter({ hasText: 'Conversation two' }).click();
    await page
      .locator('[data-conversation="host:two"]')
      .getByLabel('Message Codex')
      .fill('Second draft');
    await page
      .locator('[data-conversation="host:two"]')
      .getByLabel('Choose images or video')
      .setInputFiles({
        name: 'draft.png',
        mimeType: 'image/png',
        buffer: readFileSync('public/app-icon-512.png'),
      });
    const opened = opens;
    await page
      .getByRole('button', { name: 'Manage conversation tab Conversation one', exact: true })
      .click();
    await page.getByRole('button', { name: 'Add conversation to this tab…', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Conversation group' })
      .getByRole('button', { name: 'Conversation two', exact: true })
      .click();
    await expect(page.locator('.conversationTabLink:visible')).toHaveCount(1);
    await expect(page.getByLabel('Message Codex').filter({ visible: true })).toHaveCount(2);
    await expect(page.locator('[data-inner-panel="host:two"] .attachmentPreview')).toHaveCount(1);
    await expect(
      page.locator('[data-inner-panel="host:two"]').getByLabel('Message Codex'),
    ).toHaveValue('Second draft');
    await expect(page.getByLabel('Git argument')).toHaveValue('Shared tool draft');
    expect(opens).toBe(opened);
    await page.locator('[data-inner-panel="host:two"]').getByLabel('Message Codex').focus();
    await page.getByRole('button', { name: 'Add widget', exact: true }).click();
    await page.getByRole('button', { name: 'Files Browse and edit files', exact: true }).click();
    await expect
      .poll(
        () =>
          state.catalog?.workspaces[0].layouts[0].conversationTools?.['host:one']?.widgets.length,
      )
      .toBe(2);
    expect(state.catalog.workspaces[0].layouts[0].conversationTools['host:two']).toBeUndefined();
    await page.getByRole('button', { name: 'Close Files widget', exact: true }).click();
    await page
      .getByRole('button', { name: 'Manage conversation tab Conversation one + 1', exact: true })
      .click();
    await page.getByRole('button', { name: 'Rename group', exact: true }).click();
    await page.getByLabel('Group name').fill('Development');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.conversationTabLink:visible')).toHaveText('Development');
    await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
    const second = await b.newPage();
    await second.goto('/');
    await expect(second.locator('.conversationTabLink:visible')).toHaveText('Development');
    await expect(second.getByLabel('Message Codex').filter({ visible: true })).toHaveCount(2);
    await expect(second.getByLabel('Git argument')).toBeVisible();
    const stable = state.revision;
    await page.waitForTimeout(4500);
    expect(state.revision).toBe(stable);
    await second.setViewportSize({ width: 390, height: 650 });
    await selectOption(second.getByLabel('Conversation panel', { exact: true }), 'host:one');
    await expect(
      second.locator('[data-inner-panel="host:one"]').getByLabel('Message Codex'),
    ).toBeVisible();
    await selectOption(second.getByLabel('Conversation panel', { exact: true }), 'host:two');
    await expect(
      second.locator('[data-inner-panel="host:two"]').getByLabel('Message Codex'),
    ).toBeVisible();
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(second.getByText('Saved across devices', { exact: true })).toBeVisible();
    await page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/workspaces' && r.request().method() === 'GET',
    );
    await page
      .getByRole('button', { name: 'Move Conversation two to its own tab', exact: true })
      .click();
    await expect(page.locator('.conversationTabLink:visible')).toHaveCount(2);
    await expect(page.locator('[data-conversation="host:two"] .attachmentPreview')).toHaveCount(1);
    await expect(
      page.locator('[data-conversation="host:two"]').getByLabel('Message Codex'),
    ).toHaveValue('Second draft');
    expect(opens).toBe(opened);
  } finally {
    await a.close();
    await b.close();
  }
});
test('Shift-drag groups a tab; plain drag still splits at the same level', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const state = { revision: 0, catalog: null as any };
  await fixture(context, state);
  await page.goto('/hosts/host/sessions/one');
  await expect(page.getByLabel('Message Codex')).toBeVisible();
  await page.getByRole('button', { name: /Overview/ }).click();
  await page.locator('.cardBody').filter({ hasText: 'Conversation two' }).click();
  const area = page.locator('.conversationLayout'),
    box = await area.boundingBox();
  await page
    .locator('[data-root-conversation="host:two"]:visible')
    .dragTo(area, { targetPosition: { x: box!.width - 30, y: box!.height / 2 } });
  await expect(page.locator('.conversationPane:visible')).toHaveCount(2);
  expect(
    state.catalog?.workspaces[0].layouts[0].conversationTools?.['host:one']?.members,
  ).toBeUndefined();
  await page.keyboard.down('Shift');
  await page
    .locator('[data-root-conversation="host:two"]:visible')
    .dragTo(page.locator('[data-inner-panel="host:one"]').getByLabel('Message Codex'), {
      targetPosition: { x: 10, y: 10 },
    });
  await page.keyboard.up('Shift');
  await expect(page.locator('.conversationTabLink:visible')).toHaveCount(1);
  await expect(page.getByLabel('Message Codex').filter({ visible: true })).toHaveCount(2);
  await expect
    .poll(() => state.catalog?.workspaces[0].layouts[0].conversationTools?.['host:one']?.members)
    .toEqual(['host:two']);
  await page
    .getByRole('button', { name: 'Move Conversation two to its own tab', exact: true })
    .click();
  await expect(page.locator('.conversationTabLink:visible')).toHaveCount(2);
});

test('two browsers apply a server archive revision without competing layout saves', async ({
  browser,
}) => {
  const state = { revision: 0, catalog: null as any },
    a = await browser.newContext({ baseURL: 'http://127.0.0.1:4319' }),
    b = await browser.newContext({ baseURL: 'http://127.0.0.1:4319' }),
    sockets: WebSocketRoute[] = [];
  try {
    await fixture(a, state, { fail: false }, (socket) => sockets.push(socket));
    await fixture(b, state, { fail: false }, (socket) => sockets.push(socket));
    const page = await a.newPage();
    await page.goto('/hosts/host/sessions/one');
    await page.getByLabel('Message Codex').fill('Keep this draft');
    await page.getByRole('button', { name: /Overview/ }).click();
    await page.locator('.cardBody').filter({ hasText: 'Conversation two' }).click();
    await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
    const second = await b.newPage();
    await second.goto('/');
    await expect(second.locator('.conversationTabLink:visible')).toHaveCount(2);
    await expect(second.getByText('Saved across devices', { exact: true })).toBeVisible();
    const snapshot = archiveWorkspaceConversation(
      {
        get: () => structuredClone(state),
        set: (_key: string, value: typeof state) => Object.assign(state, value),
      } as any,
      'host:two',
    );
    const revision = state.revision;
    for (const socket of sockets)
      socket.send(
        JSON.stringify({
          type: 'event',
          host: 'host',
          message: { method: 'thread/archived', params: { threadId: 'two' } },
          workspaces: snapshot,
        }),
      );
    for (const p of [page, second]) {
      await expect(p.locator('.conversationTabLink:visible')).toHaveCount(1);
      await expect(p.getByText('Saved across devices', { exact: true })).toBeVisible();
      await expect(
        p.getByRole('button', { name: 'Load saved workspaces', exact: true }),
      ).toHaveCount(0);
    }
    await expect(page.getByLabel('Message Codex')).toHaveValue('Keep this draft');
    await page.waitForTimeout(4500);
    expect(state.revision).toBe(revision);
  } finally {
    await a.close();
    await b.close();
  }
});

test('compact tab menu moves chats with drafts, attachments and tools; drag moves between workspace tabs and visible panes', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const state = { revision: 0, catalog: null as any };
  await fixture(context, state);
  await page.goto('/hosts/host/sessions/one');
  await page.getByLabel('Message Codex').fill('Move this draft');
  await page.getByLabel('Choose images or video').setInputFiles({
    name: 'draft.png',
    mimeType: 'image/png',
    buffer: readFileSync('public/app-icon-512.png'),
  });
  await page.getByRole('button', { name: 'Add tools to Conversation one', exact: true }).click();
  await page.getByRole('button', { name: 'Git Repository operations', exact: true }).click();
  await page.getByLabel('Git argument').fill('Tool draft');
  await addWorkspace(page, 'Trading');
  await dockTabs(page, 'workspace').filter({ hasText: 'Personal' }).click();
  const manage = page.getByRole('button', {
    name: 'Manage conversation tab Conversation one',
    exact: true,
  });
  await manage.click();
  const menu = page.getByRole('dialog', { name: 'Conversation group' });
  expect((await menu.boundingBox())!.width).toBeLessThan(320);
  await page.screenshot({ path: 'test-results/conversation-menu-desktop.png' });
  await page.keyboard.press('Escape');
  await expect(menu).not.toBeVisible();
  await expect(manage).toBeFocused();
  await manage.click();
  await menu.getByRole('button', { name: 'Move to workspace…', exact: true }).click();
  await menu.getByRole('button', { name: 'Trading', exact: true }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Trading');
  await expect(page.getByLabel('Message Codex')).toHaveValue('Move this draft');
  await expect(page.locator('.attachmentPreview')).toHaveCount(1);
  await expect(page.getByLabel('Git argument')).toHaveValue('Tool draft');
  await expect.poll(() => state.catalog?.workspaces[0].layouts[0].sessions.length).toBe(0);
  await page
    .locator('[data-root-conversation="host:one"]:visible')
    .dragTo(dockTabs(page, 'workspace').filter({ hasText: 'Personal' }));
  await expect(activeTab(page, 'workspace')).toHaveText('Personal');
  await expect(page.getByLabel('Message Codex')).toHaveValue('Move this draft');
  await expect(page.getByLabel('Git argument')).toHaveValue('Tool draft');
  const outer = page.locator('.workspaceDock > .nestedDockSurface'),
    box = await outer.boundingBox();
  await dockTabs(page, 'workspace')
    .filter({ hasText: 'Trading' })
    .dragTo(outer, { targetPosition: { x: box!.width - 20, y: box!.height / 2 } });
  await expect(page.locator('.nestedConversation:visible')).toHaveCount(2);
  const target = page
    .locator('.nestedConversation:visible')
    .filter({ has: page.getByText('Choose a session to get started.', { exact: true }) });
  await page.locator('[data-root-conversation="host:one"]:visible').dragTo(target);
  await expect(activeTab(page, 'workspace')).toHaveText('Trading');
  await expect(page.getByLabel('Message Codex')).toHaveValue('Move this draft');
  await expect(page.locator('.attachmentPreview')).toHaveCount(1);
  await expect(page.getByLabel('Git argument')).toHaveValue('Tool draft');
  await page.setViewportSize({ width: 390, height: 750 });
  await page
    .getByRole('button', { name: 'Manage conversation tab Conversation one', exact: true })
    .filter({ visible: true })
    .click();
  await menu.getByRole('button', { name: 'Move to workspace…' }).click();
  expect(await menu.evaluate((el) => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/conversation-menu-mobile.png' });
  await menu.getByRole('button', { name: 'Personal', exact: true }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Personal');
  await expect(
    page.getByText('Saved across devices', { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await page.reload();
  await expect(activeTab(page, 'workspace')).toHaveText('Personal');
  await expect(page.locator('[data-root-conversation="host:one"]:visible')).toHaveCount(1);
});

test('moving a grouped tab syncs to another browser without discarding its local draft or attachments', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const state = { revision: 0, catalog: null as any };
  await fixture(context, state);
  await page.goto('/hosts/host/sessions/one');
  await addWorkspace(page, 'Destination');
  await dockTabs(page, 'workspace').filter({ hasText: 'Personal' }).click();
  await page.getByRole('button', { name: /Overview/ }).click();
  await page.locator('.cardBody').filter({ hasText: 'Conversation two' }).click();
  await page
    .getByRole('button', { name: 'Manage conversation tab Conversation one', exact: true })
    .click();
  const menu = page.getByRole('dialog', { name: 'Conversation group' });
  await menu.getByRole('button', { name: 'Add conversation to this tab…' }).click();
  await menu.getByRole('button', { name: 'Conversation two', exact: true }).click();
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  const second = await context.newPage();
  await second.goto('/workspaces');
  await second
    .locator('[data-inner-panel="host:one"]')
    .getByLabel('Message Codex')
    .fill('Other browser draft');
  await second
    .locator('[data-inner-panel="host:one"]')
    .getByLabel('Choose images or video')
    .setInputFiles({
      name: 'draft.png',
      mimeType: 'image/png',
      buffer: readFileSync('public/app-icon-512.png'),
    });
  await expect(second.getByText('Saved across devices', { exact: true })).toBeVisible();
  await page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/workspaces' && r.request().method() === 'GET',
  );
  await page
    .getByRole('button', { name: 'Manage conversation tab Conversation one + 1', exact: true })
    .click();
  await menu.getByRole('button', { name: 'Move to workspace…' }).click();
  await menu.getByRole('button', { name: 'Destination', exact: true }).click();
  await expect.poll(() => state.catalog.workspaces[0].layouts[0].sessions.length).toBe(0);
  await expect(second.locator('.conversationTabLink:visible')).toHaveCount(0);
  await dockTabs(second, 'workspace').filter({ hasText: 'Destination' }).click();
  await expect(
    second.locator('[data-inner-panel="host:one"]').getByLabel('Message Codex'),
  ).toHaveValue('Other browser draft');
  await expect(second.locator('.attachmentPreview')).toHaveCount(1);
  await expect(second.locator('.conversationTabLink:visible')).toHaveCount(1);
  await expect(second.getByLabel('Message Codex').filter({ visible: true })).toHaveCount(2);
  await second.close();
});

test('sidebar reuses an open conversation in another workspace, including grouped chats, and opens new chats locally', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const state = { revision: 0, catalog: null as any };
  await fixture(context, state);
  await page.goto('/hosts/host/sessions/one');
  await page.getByLabel('Message Codex').fill('Keep existing draft');
  await addWorkspace(page, 'Trading');
  const sidebar = page.locator('#workspace-navigation');
  // Chronological navigation exposes both conversations without a collapsed project.
  await selectOption(page.getByLabel('Conversation view', { exact: true }), 'chronological');
  await sidebar.getByRole('link', { name: 'Conversation one', exact: true }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Personal');
  await expect(page.getByLabel('Message Codex')).toHaveValue('Keep existing draft');
  await dockTabs(page, 'workspace').filter({ hasText: 'Trading' }).click();
  await sidebar.getByRole('link', { name: 'Conversation two', exact: true }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Trading');
  await expect(page.locator('[data-root-conversation="host:two"]:visible')).toHaveCount(1);
  await expect
    .poll(() => state.catalog?.workspaces[1]?.layouts[0].sessions.map((s: any) => s.id))
    .toEqual(['two']);
  await dockTabs(page, 'workspace').filter({ hasText: 'Personal' }).click();
  await sidebar.getByRole('link', { name: 'Conversation two', exact: true }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Trading');
  // Move the second chat into Personal, group it, then open its member through the sidebar.
  await page
    .getByRole('button', { name: 'Manage conversation tab Conversation two', exact: true })
    .click();
  await page.getByRole('button', { name: 'Move to workspace…' }).click();
  await page
    .getByRole('dialog', { name: 'Conversation group' })
    .getByRole('button', { name: 'Personal', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Manage conversation tab Conversation one', exact: true })
    .click();
  await page.getByRole('button', { name: 'Add conversation to this tab…' }).click();
  await page
    .getByRole('dialog', { name: 'Conversation group' })
    .getByRole('button', { name: 'Conversation two', exact: true })
    .click();
  await dockTabs(page, 'workspace').filter({ hasText: 'Trading' }).click();
  await sidebar.getByRole('link', { name: 'Conversation two', exact: true }).click();
  await expect(activeTab(page, 'workspace')).toHaveText('Personal');
  await expect(page.locator('.conversationTabLink:visible')).toHaveCount(1);
  await expect(
    page.locator('[data-inner-panel="host:two"]').getByLabel('Message Codex'),
  ).toBeVisible();
  await expect.poll(() => state.catalog.workspaces[1].layouts[0].sessions.length).toBe(0);
});

test('sidebar prefers the current workspace when older duplicate tabs already exist', async ({
  context,
  page,
}) => {
  const state = {
    revision: 1,
    catalog: {
      structureVersion: 2,
      selectedWorkspace: 'w1',
      selectedLayout: 'l1',
      workspaces: [1, 2].map((n) => ({
        id: 'w' + n,
        name: 'Workspace ' + n,
        layouts: [
          {
            id: 'l' + n,
            name: 'Conversations',
            geometry: null,
            sessions: threads.map((t) => ({ ...t, host: 'host' })),
            active: 'host:two',
          },
        ],
      })),
    },
  };
  await fixture(context, state);
  await page.goto('/workspaces');
  await selectOption(page.getByLabel('Conversation view', { exact: true }), 'chronological');
  await page
    .locator('#workspace-navigation')
    .getByRole('link', { name: 'Conversation one', exact: true })
    .click();
  await expect(activeTab(page, 'workspace')).toHaveText('Workspace 1');
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  expect(state.catalog.selectedWorkspace).toBe('w1');
  await page.setViewportSize({ width: 390, height: 750 });
  await dockTabs(page, 'workspace').filter({ hasText: 'Workspace 2' }).click();
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page
    .locator('#workspace-navigation')
    .getByRole('link', { name: 'Conversation one', exact: true })
    .click();
  await expect(activeTab(page, 'workspace')).toHaveText('Workspace 2');
  await expect(
    page.locator('[data-conversation="host:one"]:visible').getByLabel('Message Codex'),
  ).toBeVisible();
  await expect(page.locator('#workspace-navigation')).not.toBeVisible();
});

test('workspace navigation shares the tab row, including mobile splits; settings and new sessions remain reachable', async ({
  context,
  page,
}) => {
  const state = { revision: 0, catalog: null as any };
  await fixture(context, state);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/hosts/host/sessions/one');
  await page.getByLabel('Message Codex').fill('Keep chrome change draft');
  await expect(page.locator('.topbar')).toHaveCount(0);
  const toggle = page.getByRole('button', { name: 'Collapse navigation', exact: true });
  await expect(toggle).toBeVisible();
  expect((await toggle.boundingBox())!.y).toBeLessThan(12);
  await toggle.click();
  await expect(page.locator('#workspace-navigation')).not.toBeVisible();
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New Codex session' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Desktop notifications' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Play a sound when a reply finishes' }).uncheck();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByLabel('Message Codex')).toHaveValue('Keep chrome change draft');
  await addWorkspace(page, 'Trading');
  const outer = page.locator('.workspaceDock > .nestedDockSurface'),
    box = await outer.boundingBox();
  await dockTabs(page, 'workspace')
    .filter({ hasText: 'Trading' })
    .dragTo(outer, { targetPosition: { x: box!.width - 20, y: box!.height / 2 } });
  await expect(page.locator('.nestedConversation:visible')).toHaveCount(2);
  await expect(page.locator('.navigationToggle:visible')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 650 });
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: 'Close sidebar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Expand navigation', exact: true })).toBeFocused();
  await dockTabs(page, 'workspace').filter({ hasText: 'Personal' }).click();
  await expect(page.locator('.navigationToggle:visible')).toHaveCount(1);
  await expect(page.getByLabel('Message Codex')).toHaveValue('Keep chrome change draft');
  await expect(page.locator('.nestedGroupPicker')).toHaveCount(0);
  expect((await page.locator('.navigationToggle:visible').boundingBox())!.y).toBeLessThan(12);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/compact-navigation-mobile.png' });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(page.locator('.nestedConversation:visible')).toHaveCount(2);
  await expect(page.getByLabel('Message Codex')).toHaveValue('Keep chrome change draft');
  await page.setViewportSize({ width: 390, height: 650 });
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: /Overview/ }).click();
  await expect(page.locator('.boardTitle .navigationToggle')).toBeVisible();
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New Codex session' })).toBeVisible();
});

test('restored tabs use sidebar titles and previews while another machine is still loading', async ({
  context,
  page,
}) => {
  const state = {
    revision: 1,
    catalog: {
      structureVersion: 2,
      selectedWorkspace: 'w',
      selectedLayout: 'l',
      workspaces: [
        {
          id: 'w',
          name: 'Personal',
          layouts: [
            {
              id: 'l',
              name: 'Conversations',
              geometry: null,
              sessions: threads.map((t) => ({ ...t, host: 'host', name: null })),
              active: 'host:one',
            },
          ],
        },
      ],
    },
  };
  await fixture(context, state);
  let resume!: () => void, restore!: () => void;
  const slow = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const layout = new Promise<void>((resolve) => {
    restore = resolve;
  });
  await page.route('**/api/workspaces', async (route) => {
    await layout;
    await route.fallback();
  });
  await page.route('**/api/state', (route) =>
    route.fulfill({
      json: {
        hosts: ['host', 'slow'].map((id) => ({
          id,
          name: id,
          state: 'online',
          roots: ['/project'],
        })),
        projects: [],
        requests: [],
        preferences: {},
      },
    }),
  );
  await page.route('**/api/sessions/list', async (route) => {
    if (route.request().postDataJSON().host === 'slow') {
      await slow;
      return route.fulfill({ json: { data: [], nextCursor: null } });
    }
    await route.fulfill({
      json: {
        data: [
          { ...threads[0], name: 'Sidebar title' },
          { ...threads[1], name: null, preview: 'Preview from sidebar' },
        ],
        nextCursor: null,
      },
    });
  });
  try {
    await page.goto('/workspaces');
    await expect(page.getByRole('button', { name: /Overview.*2/ })).toBeVisible();
    restore();
    for (const width of [1520, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator('[data-root-conversation="host:one"]:visible')).toHaveText(
        'Sidebar title',
      );
      await expect(page.locator('[data-root-conversation="host:two"]:visible')).toHaveText(
        'Preview from sidebar',
      );
    }
  } finally {
    restore();
    resume();
  }
});
