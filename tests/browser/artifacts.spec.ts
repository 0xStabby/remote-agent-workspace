import { test, expect } from '@playwright/test';
import { workspaceMock } from './workspace-mock';
test('legacy report links resolve to their host and relative reports open in the viewer', async ({
  page,
}) => {
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const u = new URL(route.request().url());
    let r: any = {};
    if (u.pathname === '/api/auth/status') r = { authenticated: true };
    if (u.pathname === '/api/state') r = { hosts: [], projects: [], requests: [], preferences: {} };
    if (u.pathname === '/api/artifacts/resolve')
      r = { hosts: [{ id: 'app-dev', project: 'Game' }] };
    if (u.pathname === '/api/artifacts/read')
      r = {
        path: u.searchParams.get('path'),
        type: 'text/markdown',
        data: Buffer.from(
          u.searchParams.get('path')?.endsWith('MORNING_REVIEW.md')
            ? '# Morning review\n' +
                'Review details.\n\n'.repeat(60) +
                '[Building plan](docs/buildings.md)'
            : '# Building plan\nSix proposals.',
        ).toString('base64'),
      };
    await route.fulfill({ json: r });
  });
  await page.goto('/home/dev/Game/MORNING_REVIEW.md');
  await expect(page.getByRole('heading', { name: 'Morning review' })).toBeVisible();
  const buildingPlan = page.getByRole('link', { name: 'Building plan' });
  await buildingPlan.click();
  await expect(page.getByRole('heading', { name: 'Building plan' })).toBeVisible();
  await expect(page).toHaveURL(/path=%2Fhome%2Fdev%2FGame%2Fdocs%2Fbuildings.md/);
  await page.getByRole('button', { name: 'Back to previous report' }).click();
  await expect(page.getByRole('heading', { name: 'Morning review' })).toBeAttached();
  await expect(page).toHaveURL(/path=%2Fhome%2Fdev%2FGame%2FMORNING_REVIEW.md/);
  await expect(buildingPlan).toBeInViewport({ ratio: 1 });
  expect(await page.locator('.artifactViewer').evaluate((el) => el.scrollTop)).toBeGreaterThan(500);
  await buildingPlan.click();
  await expect(page.getByRole('heading', { name: 'Building plan' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Morning review' })).toBeAttached();
  await expect(page).toHaveURL(/path=%2Fhome%2Fdev%2FGame%2FMORNING_REVIEW.md/);
  await expect(buildingPlan).toBeInViewport({ ratio: 1 });
  expect(await page.locator('.artifactViewer').evaluate((el) => el.scrollTop)).toBeGreaterThan(500);
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Building plan' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('mobile MP4 viewer offers inline controls and a download fallback', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/artifacts/content') return route.fulfill({ status: 404 });
    await route.fulfill({
      json:
        path === '/api/auth/status'
          ? { authenticated: true }
          : path === '/api/artifacts/read'
            ? { path: '/clip.mp4', type: 'video/mp4', data: '' }
            : { hosts: [], projects: [], requests: [], preferences: {} },
    });
  });
  await page.goto('/hosts/app-dev/files?path=%2Fclip.mp4');
  const video = page.locator('video');
  await expect(video).toBeInViewport({ ratio: 1 });
  await expect(video).toHaveJSProperty('controls', true);
  await expect(video).toHaveAttribute('playsinline', '');
  await expect(page.getByRole('alert')).toContainText('could not be played');
  await expect(page.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /download=1$/);
});

test('shared Markdown shows linked HTML and Markdown images from the file host', async ({
  page,
}) => {
  const markdown = [
    '<p align="center"><a href="https://example.com/project"><img src="assets/card one.png?v=2" width="404" alt="Project card" onload="document.title=123"></a></p>',
    '![Banner](./assets/banner.png)',
    '<script>document.title=123</script><iframe src="about:blank"></iframe>',
  ].join('\n\n');
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const url = new URL(route.request().url());
    if (url.pathname === '/api/artifacts/content') {
      expect(url.searchParams.get('host')).toBe('dev');
      expect(['/project/assets/card one.png', '/project/assets/banner.png']).toContain(
        url.searchParams.get('path'),
      );
      return route.fulfill({ path: 'public/apple-touch-icon.png', contentType: 'image/png' });
    }
    const json =
      url.pathname === '/api/auth/status'
        ? { authenticated: true }
        : url.pathname === '/api/state'
          ? { hosts: [], projects: [], requests: [], preferences: {} }
          : url.pathname === '/api/artifacts/read'
            ? {
                path: '/project/README.md',
                type: 'text/markdown',
                data: Buffer.from(markdown).toString('base64'),
              }
            : {};
    await route.fulfill({ json });
  });
  await page.goto('/hosts/dev/files?path=%2Fproject%2FREADME.md');
  const article = page.locator('.artifactMarkdown');
  const card = article.getByAltText('Project card');
  await expect(card).toHaveJSProperty('complete', true);
  await expect(card).toHaveCSS('width', '404px');
  await expect(article.locator('p[align=center] a')).toHaveAttribute(
    'href',
    'https://example.com/project',
  );
  await expect(article.locator('script, iframe, [onload]')).toHaveCount(0);
  await expect
    .poll(() =>
      article
        .locator('img')
        .evaluateAll(
          (images) => images.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length,
        ),
    )
    .toBe(2);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await article.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
