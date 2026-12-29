import { workspaceMock } from './workspace-mock';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
const threads = ['one', 'two', 'three'].map((id) => ({
  id,
  name: 'Conversation ' + id,
  preview: '',
  cwd: '/project',
  createdAt: 1,
  updatedAt: 1,
  status: { type: 'idle' },
  turns: [],
}));
async function mock(page: Page) {
  const opens: string[] = [];
  let events: any;
  let connections = 0;
  await page.routeWebSocket('**/api/events', (ws) => {
    connections++;
    events = ws;
  });
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      body = route.request().postDataJSON();
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [{ id: 'host', name: 'Host', state: 'online', roots: ['/project'] }],
        projects: [],
        preferences: {},
        requests: [],
      };
    if (path === '/api/sessions/list') result = { data: threads, nextCursor: null };
    if (path === '/api/sessions/read' || path === '/api/sessions/open') {
      if (path.endsWith('/open')) opens.push(body.threadId);
      result = {
        thread: threads.find((t) => t.id === body.threadId),
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' },
        initialTurnsPage: { data: [], nextCursor: null },
      };
    }
    if (path === '/api/models') result = { data: [] };
    await route.fulfill({ json: result });
  });
  return {
    opens,
    connections: () => connections,
    event: (message: any) => events.send(JSON.stringify({ type: 'event', host: 'host', message })),
  };
}
const pane = (page: Page, id: string) => page.locator(`[data-conversation="host:${id}"]`);
async function open(page: Page, id: string) {
  await page.getByRole('button', { name: /Overview/ }).click();
  await page
    .locator('.cardBody')
    .filter({ hasText: 'Conversation ' + id })
    .click();
  await expect(pane(page, id)).toBeVisible();
}
const saved = (page: Page) =>
  page.evaluate(() => JSON.parse(sessionStorage.getItem('workspace-layout-v1')!).model.layout);
function groups(node: any): any[] {
  return node.type === 'tabset' ? [node] : (node.children || []).flatMap(groups);
}
async function dockRight(page: Page, name: string) {
  const area = page.locator('.conversationLayout'),
    box = await area.boundingBox();
  await page
    .locator('.flexlayout__tab_button:visible')
    .filter({ hasText: name })
    .dragTo(area, { targetPosition: { x: box!.width - 30, y: box!.height / 2 } });
}
test('docking, resizing, reload, close and links preserve conversation identity', async ({
  page,
}) => {
  const state = await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await expect(pane(page, 'one')).toBeVisible();
  await pane(page, 'one')
    .getByRole('textbox', { name: 'Message Codex' })
    .fill('Unsent first draft');
  await pane(page, 'one')
    .getByLabel('Choose images or video')
    .setInputFiles({
      name: 'draft.png',
      mimeType: 'image/png',
      buffer: readFileSync('public/app-icon-512.png'),
    });
  await expect(page.getByText('Connected to workspace', { exact: true })).toBeVisible();
  await expect(pane(page, 'one').getByLabel('Conversation permissions')).toHaveAttribute(
    'data-value',
    'full',
  );
  const initialConnections = state.connections();
  const firstOpens = state.opens.filter((id) => id === 'one').length;
  await open(page, 'two');
  await open(page, 'three');
  await page
    .locator('.conversationTabLink:visible')
    .filter({ hasText: 'Conversation one' })
    .click();
  await expect(pane(page, 'one').getByRole('textbox', { name: 'Message Codex' })).toHaveValue(
    'Unsent first draft',
  );
  await expect(pane(page, 'one').locator('.attachmentPreview')).toHaveCount(1);
  expect(state.connections()).toBe(initialConnections);
  expect(state.opens.filter((id) => id === 'one')).toHaveLength(firstOpens);
  await expect(
    page.locator('.conversationTabLink:visible').filter({ hasText: 'Conversation one' }),
  ).toHaveAttribute('href', '/hosts/host/sessions/one');
  const [newTab] = await Promise.all([
    page.waitForEvent('popup'),
    page
      .locator('.conversationTabLink:visible')
      .filter({ hasText: 'Conversation one' })
      .click({ button: 'middle' }),
  ]);
  await expect(newTab).toHaveURL(/sessions\/one$/);
  await newTab.close();
  await dockRight(page, 'Conversation one');
  await expect.poll(async () => groups(await saved(page)).length).toBe(2);
  await expect(pane(page, 'one')).toBeVisible();
  const tab = page
    .locator('.flexlayout__tab_button:visible')
    .filter({ hasText: 'Conversation two' });
  const destination = page
    .locator('.flexlayout__tab_button:visible')
    .filter({ hasText: 'Conversation one' });
  await tab.dragTo(destination);
  await expect
    .poll(async () =>
      groups(await saved(page)).some(
        (g) =>
          g.children.some((t: any) => t.id === 'host:two') &&
          g.children.some((t: any) => t.id === 'host:one'),
      ),
    )
    .toBe(true);
  await page
    .locator('.conversationTabLink:visible')
    .filter({ hasText: 'Conversation one' })
    .click();
  await expect(pane(page, 'one').locator('.attachmentPreview')).toHaveCount(1);
  await page
    .locator('.conversationTabLink:visible')
    .filter({ hasText: 'Conversation two' })
    .click();
  const splitter = page.locator('.flexlayout__splitter').first(),
    bounds = await splitter.boundingBox();
  expect(bounds).not.toBeNull();
  const before = groups(await saved(page)).map((g) => g.weight);
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds!.x + 100, bounds!.y + bounds!.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => JSON.stringify(groups(await saved(page)).map((g) => g.weight)))
    .not.toBe(JSON.stringify(before));
  const layout = groups(await saved(page)).map((g) => ({
    weight: g.weight,
    ids: g.children.map((t: any) => t.id),
  }));
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  await page.reload();
  await expect(pane(page, 'two')).toBeVisible();
  await expect
    .poll(async () =>
      groups(await saved(page)).map((g) => ({
        weight: g.weight,
        ids: g.children.map((t: any) => t.id),
      })),
    )
    .toEqual(layout);
  await page
    .locator('.conversationTabLink:visible')
    .filter({ hasText: 'Conversation one' })
    .click();
  await expect(pane(page, 'one').getByRole('textbox', { name: 'Message Codex' })).toHaveValue(
    'Unsent first draft',
  );
  await page.goBack();
  await expect(page).toHaveURL(/sessions\/two$/);
  await expect(pane(page, 'two')).toBeVisible();
  await page
    .locator('.flexlayout__tab_button:visible')
    .filter({ hasText: 'Conversation two' })
    .getByRole('button', { name: 'Close workspace' })
    .click();
  await expect(page).not.toHaveURL(/sessions\/two$/);
  await expect
    .poll(async () => groups(await saved(page)).flatMap((g) => g.children).length)
    .toBe(2);
  await page.screenshot({ path: 'test-results/flexlayout-desktop.png' });
});
test('mobile can reach all groups without discarding desktop arrangement or streamed state', async ({
  page,
}) => {
  const state = await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await expect(pane(page, 'one')).toBeVisible();
  await open(page, 'two');
  await dockRight(page, 'Conversation two');
  await expect.poll(async () => groups(await saved(page)).length).toBe(2);
  const arrangement = groups(await saved(page)).map((g) => g.children.map((t: any) => t.id));
  await page.setViewportSize({ width: 390, height: 844 });
  const picker = page.getByLabel('Choose conversation');
  await expect(picker).toHaveCount(0);
  await page
    .locator('.mobileConversationTabs')
    .getByRole('link')
    .filter({ hasText: 'Conversation one' })
    .click();
  await expect(pane(page, 'one')).toBeVisible();
  await expect(pane(page, 'two')).not.toBeVisible();
  state.event({
    method: 'turn/started',
    params: { threadId: 'two', turn: { id: 'turn', status: 'inProgress', items: [] } },
  });
  state.event({
    method: 'item/started',
    params: {
      threadId: 'two',
      turnId: 'turn',
      item: { id: 'reply', type: 'agentMessage', text: '' },
    },
  });
  state.event({
    method: 'item/agentMessage/delta',
    params: {
      threadId: 'two',
      turnId: 'turn',
      itemId: 'reply',
      delta: 'Streaming in a background tab',
    },
  });
  await page
    .locator('.mobileConversationTabs')
    .getByRole('link')
    .filter({ hasText: 'Conversation two' })
    .click();
  await expect(pane(page, 'two')).toContainText('Streaming in a background tab');
  await expect(pane(page, 'two').getByLabel('Conversation permissions')).toBeDisabled();
  expect(state.opens.filter((id) => id === 'two')).toHaveLength(1);
  await page.screenshot({ path: 'test-results/flexlayout-mobile.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(picker).not.toBeVisible();
  await expect(pane(page, 'one')).toBeVisible();
  await expect(pane(page, 'two')).toBeVisible();
  expect(groups(await saved(page)).map((g) => g.children.map((t: any) => t.id))).toEqual(
    arrangement,
  );
  await page
    .locator('.flexlayout__tab_button:visible')
    .filter({ hasText: 'Conversation two' })
    .dragTo(
      page.locator('.flexlayout__tab_button:visible').filter({ hasText: 'Conversation one' }),
    );
  await expect.poll(async () => groups(await saved(page)).length).toBe(1);
});

test('remote archive removes a tab and closing the final tab leaves an empty workspace', async ({
  page,
}) => {
  const state = await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await expect(pane(page, 'one')).toBeVisible();
  await open(page, 'two');
  state.event({ method: 'thread/archived', params: { threadId: 'two' } });
  await expect(page).toHaveURL(/sessions\/one$/);
  await expect(pane(page, 'one')).toBeVisible();
  await expect(pane(page, 'two')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close workspace' }).click();
  await expect(page).toHaveURL(/workspaces$/);
  await expect(
    page.getByRole('heading', { name: 'Choose a session to get started.' }),
  ).toBeVisible();
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Choose a session to get started.' }),
  ).toBeVisible();
});
test('popout retains drafts, attachments and live replies; return, window close and reload recover tabs', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const state = await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await expect(pane(page, 'one')).toBeVisible();
  await pane(page, 'one').getByLabel('Message Codex').fill('Draft across windows');
  await pane(page, 'one')
    .getByLabel('Choose images or video')
    .setInputFiles({
      name: 'draft.png',
      mimeType: 'image/png',
      buffer: readFileSync('public/app-icon-512.png'),
    });
  const opens = state.opens.length;
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page
      .locator('.flexlayout__tab_button:visible')
      .getByRole('button', { name: 'Pop out tab', exact: true })
      .first()
      .click(),
  ]);
  popup.on('pageerror', (e) => errors.push(e.message));
  await expect(pane(popup, 'one')).toBeVisible();
  await expect(pane(popup, 'one').getByLabel('Message Codex')).toHaveValue('Draft across windows');
  await expect(popup.locator('.attachmentPreview')).toHaveCount(1);
  expect(state.opens).toHaveLength(opens);
  await expect(popup.getByLabel('Working directory', { exact: true })).toHaveText('/project');
  state.event({
    method: 'item/completed',
    params: {
      threadId: 'one',
      turnId: 'turn',
      item: { id: 'reply', type: 'agentMessage', text: 'Live reply in the separate window' },
    },
  });
  await expect(popup.locator('.message.agent')).toContainText('Live reply in the separate window');
  await popup.bringToFront();
  await popup.locator('.message.agent').evaluate((el) => {
    el.style.minHeight = '2400px';
  });
  await expect
    .poll(() =>
      popup
        .locator('.transcript')
        .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    )
    .toBeLessThan(5);
  await popup
    .getByRole('button', { name: 'Return to workspace', exact: true })
    .click({ noWaitAfter: true })
    .catch((error) => {
      if (!popup.isClosed()) throw error;
    });
  await expect(pane(page, 'one')).toBeVisible();
  await expect(pane(page, 'one').getByLabel('Message Codex')).toHaveValue('Draft across windows');
  await expect(pane(page, 'one').locator('.attachmentPreview')).toHaveCount(1);
  const [again] = await Promise.all([
    page.waitForEvent('popup'),
    page
      .locator('.flexlayout__tab_button:visible')
      .getByRole('button', { name: 'Pop out tab', exact: true })
      .first()
      .click(),
  ]);
  await expect(pane(again, 'one')).toBeVisible();
  // The portal moves again without a new message or React update.
  await again.locator('.message.agent').evaluate((el) => {
    el.style.minHeight = '3600px';
  });
  await expect
    .poll(() =>
      again
        .locator('.transcript')
        .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    )
    .toBeLessThan(5);
  await again.close({ runBeforeUnload: true });
  await expect(pane(page, 'one')).toBeVisible();
  const [last] = await Promise.all([
    page.waitForEvent('popup'),
    page
      .locator('.flexlayout__tab_button:visible')
      .getByRole('button', { name: 'Pop out tab', exact: true })
      .first()
      .click(),
  ]);
  await expect(pane(last, 'one')).toBeVisible();
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  await page.reload();
  await expect(pane(page, 'one')).toBeVisible();
  await expect(pane(page, 'one').getByLabel('Message Codex')).toHaveValue('Draft across windows');
  expect(errors).toEqual([]);
});
test('whole tab group pops out together and blocked popups keep conversations accessible', async ({
  page,
}) => {
  await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await open(page, 'two');
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Pop out tab group', exact: true }).click(),
  ]);
  await expect(popup.locator('.conversationTabLink:visible')).toHaveCount(2);
  await popup
    .locator('.conversationTabLink:visible')
    .filter({ hasText: 'Conversation one' })
    .click();
  await expect(pane(popup, 'one')).toBeVisible();
  await page.getByRole('button', { name: 'Return all to workspace' }).click();
  await expect(page.locator('.conversationTabLink:visible')).toHaveCount(2);
  const [mobileReturn] = await Promise.all([
    page.waitForEvent('popup'),
    page
      .locator('.flexlayout__tab_button:visible')
      .getByRole('button', { name: 'Pop out tab', exact: true })
      .first()
      .click(),
  ]);
  await expect(mobileReturn.getByLabel('Message Codex')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('Message Codex').filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Return all to workspace' })).toHaveCount(0);
  await expect.poll(() => mobileReturn.isClosed()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => {
    window.open = () => null;
  });
  await page
    .locator('.flexlayout__tab_button:visible')
    .getByRole('button', { name: 'Pop out tab', exact: true })
    .first()
    .click();
  await expect(page.locator('.conversationTabLink:visible')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Return all to workspace' })).toHaveCount(0);
});

test('close pane confirms once and preserves the other split across reload', async ({ page }) => {
  await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await expect(pane(page, 'one')).toBeVisible();
  await open(page, 'two');
  await open(page, 'three');
  await dockRight(page, 'Conversation three');
  const close = page.getByRole('button', { name: 'Close pane and all 2 tabs' });
  page.once('dialog', (dialog) => dialog.dismiss());
  await close.click();
  await expect(close).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await close.click();
  await expect
    .poll(async () => groups(await saved(page)).flatMap((g) => g.children.map((t: any) => t.id)))
    .toEqual(['host:three']);
  await expect(page).toHaveURL(/sessions\/three$/);
  await expect(page.getByText('Saved across devices', { exact: true })).toBeVisible();
  await page.reload();
  await expect(pane(page, 'three')).toBeVisible();
  await expect(page.locator('[data-root-conversation]:visible')).toHaveCount(1);
});

test('mobile can clear the last pane and reopen a chat', async ({ page }) => {
  await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await expect(pane(page, 'one')).toBeVisible();
  await open(page, 'two');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.mobileConversationTabs')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Close pane and all 2 tabs' }).click();
  await expect(page.getByText('Choose a session to get started.')).toBeVisible();
  await page.getByRole('button', { name: 'Browse sessions' }).click();
  await page.locator('.cardBody').filter({ hasText: 'Conversation one' }).click();
  await expect(pane(page, 'one')).toBeVisible();
});

test('narrow desktop splits leave room to read and expose details and controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1120, height: 820 });
  await mock(page);
  await page.goto('/hosts/host/sessions/one');
  await expect(pane(page, 'one')).toBeVisible();
  await open(page, 'two');
  await dockRight(page, 'Conversation two');
  const chat = pane(page, 'one').locator('.chat');
  await expect(chat).toBeVisible();
  const title = chat.locator('.chatHeader h2');
  await title.evaluate((el) => {
    el.textContent = 'Long conversation title '.repeat(10);
  });
  expect((await chat.locator('.chatHeader').boundingBox())!.height).toBeLessThan(50);
  expect((await chat.locator('.composer').boundingBox())!.height).toBeLessThan(90);
  expect((await chat.locator('.transcript').boundingBox())!.height).toBeGreaterThan(
    (await chat.boundingBox())!.height * 0.7,
  );
  const details = chat.getByRole('button', { name: 'Conversation details' });
  await details.click();
  await expect(chat.getByLabel('Working directory', { exact: true })).toBeVisible();
  await details.click();
  await chat.getByRole('button', { name: 'Conversation controls', exact: true }).click();
  await expect(chat.getByLabel('Conversation permissions')).toBeVisible();
  const input = chat.getByLabel('Message Codex');
  await input.fill('Draft');
  await expect(chat.getByLabel('Conversation permissions')).not.toBeVisible();
  expect((await input.boundingBox())!.height).toBeGreaterThan(40);
});
