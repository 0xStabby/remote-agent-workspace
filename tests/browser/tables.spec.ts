import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
test('wide reply tables keep readable columns and scroll within the message', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 650 });
  const thread = {
    id: 'phone',
    name: 'Mobile reading',
    cwd: '/project/long/working/directory',
    preview: '',
    createdAt: 1,
    updatedAt: 1,
    status: { type: 'idle' },
  };
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    let r: any = { ok: true };
    if (path === '/api/auth/status') r = { authenticated: true };
    if (path === '/api/state')
      r = {
        hosts: [{ id: 'h', name: 'Manager', state: 'online', roots: ['/'] }],
        projects: [],
        requests: [],
        preferences: { navigationCollapsed: false },
      };
    if (path === '/api/sessions/read') r = { thread };
    if (path === '/api/sessions/list') r = { data: [thread], nextCursor: null };
    if (path === '/api/sessions/open')
      r = {
        thread,
        initialTurnsPage: {
          data: [
            {
              id: 't',
              status: 'completed',
              items: [
                {
                  id: 'u',
                  type: 'userMessage',
                  content: [{ type: 'text', text: 'Make more room to read on mobile.' }],
                },
                {
                  id: 'a',
                  type: 'agentMessage',
                  text: '| Capability | Our Launch Desk today | Proxima |\n| --- | --- | --- |\n| Pump.fun launch | No Pump.fun adapter found. Dashboard execution is built around StonkFun; Pons has a separate, limited integration. | Pump.fun launch configuration and execution. |\n| Live token monitoring | Position values, simulated exit estimates and refreshed quotes. | Integrated chart, trades, holder concentration and wallet markers. |',
                },
              ],
            },
          ],
          nextCursor: null,
        },
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' },
      };
    if (path === '/api/models') r = { data: [] };
    await route.fulfill({ json: r });
  });
  await page.goto('/hosts/h/sessions/phone');
  const table = page.locator('.message table');
  await expect(table).toBeVisible();
  for (const width of [390, 320, 1280]) {
    await page.setViewportSize({ width, height: 750 });
    const sizes = await table.evaluate((el) => ({
      viewport: el.clientWidth,
      content: el.scrollWidth,
      cells: Array.from(el.querySelectorAll('th,td'), (cell) => cell.getBoundingClientRect().width),
    }));
    expect(sizes.cells.every((width) => width >= 168)).toBe(true);
    if (width < 500) {
      expect(sizes.content).toBeGreaterThan(sizes.viewport);
      await table.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
      });
      expect(await table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      await table.evaluate((el) => {
        el.scrollLeft = 0;
      });
    }
    expect(
      await page.locator('.transcript').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `test-results/tables-${width}.png` });
  }
});
