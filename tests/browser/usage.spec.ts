import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
test('sidebar usage sits above search, updates live and fits mobile', async ({ page }) => {
  let socket: any,
    failed = false,
    resetCalls = 0,
    resets = 2,
    resetFailure = false;
  let details = [
    { id: 'later', title: 'Later reset', expiresAt: 2000000000 },
    { id: 'soon', title: 'Soonest reset', expiresAt: 1900000000 },
    { id: 'forever', title: 'Permanent reset', expiresAt: null },
  ].map((c) => ({
    ...c,
    status: 'available',
    resetType: 'codexRateLimits',
    grantedAt: 1800000000,
    description: null,
  }));
  resets = 3;
  const quota = {
    limitId: 'codex',
    primary: { usedPercent: 24, windowDurationMins: 300, resetsAt: 1900000000 },
    credits: { hasCredits: true, unlimited: false, balance: '123.45' },
    secondary: { usedPercent: 91, windowDurationMins: 10080, resetsAt: 1900500000 },
  };
  await page.routeWebSocket('**/api/events', (ws) => {
    socket = ws;
  });
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    let result: any = { ok: true };
    if (path === '/api/auth/status') result = { authenticated: true };
    if (path === '/api/state')
      result = {
        hosts: [{ id: 'h', name: 'Manager', state: 'online', roots: [] }],
        projects: [],
        requests: [],
        preferences: {},
      };
    if (path === '/api/sessions/list') result = { data: [], nextCursor: null };
    if (path === '/api/account/usage') {
      if (failed) {
        await route.fulfill({ status: 503, json: { error: 'Offline' } });
        return;
      }
      result = {
        rateLimits: quota,
        rateLimitResetCredits: { availableCount: resets, credits: details },
      };
    }
    if (path === '/api/account/usage/reset') {
      resetCalls++;
      if (resetFailure) {
        await route.abort();
        return;
      }
      expect(route.request().postDataJSON().idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);
      expect(route.request().postDataJSON().creditId).toBe('later');
      details = details.filter((c) => c.id !== 'later');
      resets--;
      result = { outcome: 'reset' };
    }
    await route.fulfill({ json: result });
  });
  await page.goto('/');
  const usage = page.getByRole('region', { name: 'Account usage' });
  await expect(usage.getByRole('progressbar', { name: '5 hours usage remaining' })).toHaveAttribute(
    'aria-valuenow',
    '76',
  );
  await expect(usage.getByRole('progressbar', { name: 'Weekly usage remaining' })).toHaveAttribute(
    'aria-valuenow',
    '9',
  );
  await expect(usage).toContainText('76% left');
  await expect(usage).not.toContainText('Manager');
  await expect(usage).toContainText('123.45');
  await expect(usage).toContainText('Resets available3');
  await expect(
    usage.getByRole('progressbar', { name: '5 hours usage remaining' }).locator('span'),
  ).toHaveAttribute('style', 'width: 76%;');
  const logo = await page.locator('.logo').boundingBox(),
    bar = await usage.boundingBox(),
    search = await page.locator('.searchTrigger').boundingBox();
  expect(bar!.y).toBeGreaterThanOrEqual(logo!.y + logo!.height);
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(search!.y);
  socket.send(
    JSON.stringify({
      type: 'event',
      host: 'h',
      message: {
        method: 'account/rateLimits/updated',
        params: { rateLimits: { ...quota, primary: { ...quota.primary, usedPercent: 35 } } },
      },
    }),
  );
  await expect(usage.getByRole('progressbar', { name: '5 hours usage remaining' })).toHaveAttribute(
    'aria-valuenow',
    '65',
  );
  await expect(usage).toContainText('123.45');
  await expect(usage).toContainText('Resets available3');
  await expect(usage.getByRole('radio').first()).toBeChecked();
  await expect(usage.getByRole('radio').first()).toHaveValue('soon');
  await expect(usage).toContainText('No expiration');
  await usage.getByRole('radio', { name: /Later reset/ }).check();
  page.once('dialog', (dialog) => dialog.dismiss());
  await usage.getByRole('button', { name: 'Use reset', exact: true }).click();
  expect(resetCalls).toBe(0);
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('Later reset');
    return dialog.accept();
  });
  await usage.getByRole('button', { name: 'Use reset', exact: true }).click();
  await expect(usage).toContainText('Usage reset applied.');
  await expect(usage).toContainText('Resets available2');
  expect(resetCalls).toBe(1);
  await expect(usage.getByRole('radio').first()).toHaveValue('soon');
  await expect(usage.getByRole('radio').first()).toBeChecked();
  await page.screenshot({ path: 'test-results/usage-desktop.png' });
  await page.setViewportSize({ width: 320, height: 650 });
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await expect(usage).toBeVisible();
  expect(await usage.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/usage-mobile.png' });
  resetFailure = true;
  page.once('dialog', (dialog) => dialog.accept());
  await usage.getByRole('button', { name: 'Use reset', exact: true }).click();
  await expect(usage).toContainText('Reset result could not be confirmed');
  await expect(usage.getByRole('button', { name: 'Use reset', exact: true })).toBeDisabled();
  expect(resetCalls).toBe(2);
  details = [];
  await page.reload();
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await expect(usage).toContainText('Reset details unavailable');
  await expect(usage.getByRole('button', { name: 'Use reset', exact: true })).toBeDisabled();
  failed = true;
  await page.reload();
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await expect(usage).toContainText('Usage unavailable');
  await expect(usage.getByRole('progressbar')).toHaveCount(0);
});
