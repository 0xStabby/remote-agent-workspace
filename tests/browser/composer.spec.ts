import { selectOption } from './select';
import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
for (const mobile of [false, true])
  test(`keyboard shortcuts and conversation permissions (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const thread = {
      id: 'composer',
      name: 'Composer test',
      preview: '',
      cwd: '/project',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    const sends: any[] = [],
      changes: any[] = [];
    let fail = false;
    let settings: any = { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } };
    let events: any;
    await page.routeWebSocket('**/api/events', (ws) => {
      events = ws;
    });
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
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = { thread, ...settings, initialTurnsPage: { data: [], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      if (path === '/api/sessions/permissions') {
        changes.push(route.request().postDataJSON());
        if (fail) {
          await route.fulfill({ status: 500, json: { error: 'Permission update failed' } });
          return;
        }
        settings = { approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } };
      }
      if (path === '/api/sessions/action') {
        sends.push(route.request().postDataJSON());
        if (fail) {
          await route.fulfill({ status: 500, json: { error: 'Send failed' } });
          return;
        }
      }
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/host/sessions/composer');
    if (mobile)
      await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
    const box = page.getByRole('textbox', { name: 'Message Codex' }),
      permissions = page.getByLabel('Conversation permissions');
    await expect(permissions).toHaveAttribute('data-value', 'full');
    await box.fill('one');
    await box.press('Shift+Enter');
    await box.press('Control+j');
    await box.press('t');
    await expect(box).toHaveValue('one\n\nt');
    expect(sends).toHaveLength(0);
    if (mobile) await page.getByRole('button', { name: 'Send ↗', exact: true }).click();
    else await box.press('Enter');
    await expect.poll(() => sends.length).toBe(1);
    expect(sends[0].text).toBe('one\n\nt');
    await expect(box).toHaveValue('');
    // Ctrl+J replaces the selection and places the caret after the newline.
    await box.fill('abcdef');
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 4));
    await box.press('Control+j');
    await box.press('X');
    await expect(box).toHaveValue('ab\nXef');
    await box.evaluate((el) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(sends).toHaveLength(1);
    fail = true;
    if (mobile) await page.getByRole('button', { name: 'Send ↗', exact: true }).click();
    else await box.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Send failed');
    await expect(box).toHaveValue('ab\nXef');
    await selectOption(permissions, 'workspace');
    await expect(page.getByRole('alert')).toContainText('Permission update failed');
    await expect(permissions).toHaveAttribute('data-value', 'full');
    expect(changes).toHaveLength(1);
    fail = false;
    await page.getByRole('button', { name: 'Retry connection' }).click();
    await expect(permissions).toBeEnabled();
    await selectOption(permissions, 'read-only');
    await expect(permissions).toHaveAttribute('data-value', 'read-only');
    expect(changes[1]).toMatchObject({
      host: 'host',
      threadId: 'composer',
      permissionMode: 'read-only',
    });
    await page.reload();
    if (mobile)
      await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
    await expect(permissions).toHaveAttribute('data-value', 'read-only');
    events.send(
      JSON.stringify({
        type: 'event',
        host: 'host',
        message: {
          method: 'thread/settings/updated',
          params: {
            threadId: 'composer',
            threadSettings: {
              approvalPolicy: 'never',
              sandboxPolicy: { type: 'dangerFullAccess' },
            },
          },
        },
      }),
    );
    await expect(permissions).toHaveAttribute('data-value', 'full');
    events.send(
      JSON.stringify({
        type: 'event',
        host: 'host',
        message: {
          method: 'turn/started',
          params: { threadId: 'composer', turn: { id: 'active', status: 'inProgress', items: [] } },
        },
      }),
    );
    await expect(permissions).toBeDisabled();
    await box.fill('steering');
    if (mobile) await page.getByRole('button', { name: 'Steer ↗', exact: true }).click();
    else await box.press('Enter');
    await expect.poll(() => sends.length).toBe(3);
    expect(sends[2]).toMatchObject({ action: 'steer', turnId: 'active' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
