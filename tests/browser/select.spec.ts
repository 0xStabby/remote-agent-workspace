import { test, expect, type Page } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
import { selectOption } from './select';
async function fixture(page: Page) {
  const sends: any[] = [],
    thread = {
      id: 'one',
      name: 'Dropdown check',
      cwd: '/project',
      preview: '',
      createdAt: 1,
      updatedAt: 1,
      status: { type: 'idle' },
      turns: [],
    };
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname,
      b = route.request().postDataJSON();
    let r: any = { ok: true };
    if (path === '/api/auth/status') r = { authenticated: true };
    if (path === '/api/state')
      r = {
        hosts: [{ id: 'h', name: 'Manager', state: 'online', roots: ['/'] }],
        projects: [
          {
            id: 'p',
            host: 'h',
            name: 'Project with a long descriptive name',
            path: '/project',
            previews: [],
          },
        ],
        requests: [],
        preferences: {},
      };
    if (path === '/api/sessions/list') r = { data: [thread], nextCursor: null };
    if (path === '/api/sessions/read' || path === '/api/sessions/open')
      r = {
        thread,
        initialTurnsPage: { data: [], nextCursor: null },
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' },
        model: 'model-0',
      };
    if (path === '/api/models')
      r = {
        data: Array.from({ length: 30 }, (_, i) => ({
          id: 'model-' + i,
          model: 'model-' + i,
          displayName: 'Model ' + String(i).padStart(2, '0') + ' · Extended model description',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
        })),
      };
    if (path === '/api/sessions/action') sends.push(b);
    await route.fulfill({ json: r });
  });
  return sends;
}
test('custom selects support keyboard selection, cancellation, typeahead and form validation', async ({
  page,
}) => {
  const sends = await fixture(page);
  await page.goto('/hosts/h/sessions/one');
  await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
  const model = page.getByRole('combobox', { name: 'Model', exact: true });
  await expect(model).toHaveAttribute('data-value', 'model-0');
  await model.focus();
  await model.press('ArrowDown');
  await expect(page.getByRole('listbox')).toBeVisible();
  await model.press('End');
  await expect(page.getByRole('option', { name: /Model 29/ })).toHaveAttribute(
    'data-highlighted',
    'true',
  );
  await model.press('Escape');
  await expect(model).toBeFocused();
  await expect(model).toHaveAttribute('data-value', 'model-0');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await model.press('ArrowDown');
  await model.press('End');
  await model.press('Enter');
  await expect(model).toHaveAttribute('data-value', 'model-29');
  expect(sends).toHaveLength(0);
  const effort = page.getByRole('combobox', { name: 'Reasoning effort' });
  await effort.press('h');
  await expect(page.getByRole('option', { name: 'high', exact: true })).toHaveAttribute(
    'data-highlighted',
    'true',
  );
  await effort.press('Enter');
  await expect(effort).toHaveAttribute('data-value', 'high');
  await model.click();
  await page.getByLabel('Message Codex').click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  const project = page.getByRole('combobox', { name: 'Project', exact: true });
  await project.click();
  await project.press('Escape');
  await expect(page.getByRole('heading', { name: 'New Codex session' })).toBeVisible();
  await expect(project).toBeFocused();
  await selectOption(project, '');
  await expect(page.getByRole('button', { name: 'Start session', exact: true })).toBeDisabled();
  await project.evaluate((el) => el.closest('form')!.requestSubmit());
  await expect(project).toBeFocused();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.getByRole('option', { name: /Project with a long descriptive name/ }).click();
  await expect(project).toHaveAttribute('data-value', 'p');
});
for (const mobile of [false, true])
  test(
    'dropdown fits viewport and long option lists ' + (mobile ? 'mobile' : 'desktop'),
    async ({ page }) => {
      if (mobile) await page.setViewportSize({ width: 390, height: 650 });
      await fixture(page);
      await page.goto('/hosts/h/sessions/one');
      await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
      const model = page.getByRole('combobox', { name: 'Model', exact: true });
      await expect(model).toHaveAttribute('data-value', 'model-0');
      await model.click();
      const list = page.getByRole('listbox');
      await expect(list).toBeVisible();
      const menu = await list.boundingBox(),
        button = await model.boundingBox(),
        size = page.viewportSize()!;
      expect(menu!.x).toBeGreaterThanOrEqual(0);
      expect(menu!.y).toBeGreaterThanOrEqual(0);
      expect(menu!.x + menu!.width).toBeLessThanOrEqual(size.width);
      expect(menu!.y + menu!.height).toBeLessThanOrEqual(size.height);
      expect(menu!.y).toBeLessThan(button!.y);
      await model.press('End');
      await expect(page.getByRole('option', { name: /Model 29/ })).toBeInViewport();
      await page.screenshot({
        path: 'test-results/select-' + (mobile ? 'mobile' : 'desktop') + '.png',
      });
      await model.press('Tab');
      await expect(list).toHaveCount(0);
      await expect(model).not.toBeFocused();
    },
  );
test('dropdowns render and select in a detached conversation window', async ({ page }) => {
  await fixture(page);
  await page.goto('/hosts/h/sessions/one');
  await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveAttribute(
    'data-value',
    'model-0',
  );
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Pop out tab', exact: true }).click(),
  ]);
  await popup.setViewportSize({ width: 1200, height: 800 });
  const model = popup.getByRole('combobox', { name: 'Model', exact: true });
  await expect(model).toBeVisible();
  await selectOption(model, 'model-4');
  await expect(model).toHaveAttribute('data-value', 'model-4');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await popup.close();
});

test('Codex prompts require confirmation, snooze releases and try discovered models locally', async ({
  page,
}) => {
  await fixture(page);
  let added = false,
    defaults = 0;
  const actions: string[] = [];
  await page.route('**/api/preferences/model', (route) => {
    defaults++;
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/agent/update', (route) => {
    const action = route.request().postDataJSON().action;
    actions.push(action);
    return route.fulfill({
      json: {
        latest: '2.0.0',
        installed: '1.0.0',
        running: '1.0.0',
        standalone: true,
        available: true,
      },
    });
  });
  await page.route('**/api/models', (route) =>
    route.fulfill({
      json: {
        data: [
          { id: '0', model: 'model-0' },
          ...(added
            ? [
                {
                  id: '1',
                  model: 'model-1',
                  displayName: 'New model',
                  defaultReasoningEffort: 'low',
                },
              ]
            : []),
        ],
      },
    }),
  );
  await page.goto('/hosts/h/sessions/one');
  const update = page.getByRole('button', { name: 'Update Codex' });
  await expect(update).toBeVisible();
  page.once('dialog', (d) => d.dismiss());
  await update.click();
  expect(actions).toEqual(['check']);
  await page.getByRole('button', { name: 'Later', exact: true }).click();
  await expect(update).toHaveCount(0);
  added = true;
  await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh models' }).click();
  await page.getByRole('button', { name: 'Try model' }).click();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveAttribute(
    'data-value',
    'model-1',
  );
  expect(defaults).toBe(0);
  await page.reload();
  await page.getByRole('button', { name: 'Conversation controls', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh models' })).toBeVisible();
  await expect(page.locator('.agentNotice')).toHaveCount(0);
});
