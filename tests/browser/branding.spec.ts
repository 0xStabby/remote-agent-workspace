import { test, expect } from '@playwright/test';
test('RAW branding on phones and desktops', async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    await expect(page).toHaveTitle('RAW — Remote Agent Workspace');
    await expect(page.locator('.loginCard .brandMark')).toHaveText('RAW');
    await expect(page.locator('.loginCard .eyebrow')).toHaveText('REMOTE AGENT WORKSPACE');
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
      'content',
      'RAW — Remote Agent Workspace',
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const manifest = await page.evaluate(() =>
      fetch('/manifest.webmanifest').then((r) => r.json()),
    );
    expect(manifest.short_name).toBe('RAW');
    expect(manifest.theme_color).toBe('#08191c');
    await expect(page.locator('.loginCard .brandMark img')).toHaveJSProperty('naturalWidth', 100);
    const sizes = await page.evaluate(async () => {
      const assets = ['link[rel="apple-touch-icon"]', 'meta[property="og:image"]'];
      return Promise.all(
        assets.map(async (selector) => {
          const node = document.querySelector(selector)!;
          const image = new Image();
          const src = node.getAttribute('href') || node.getAttribute('content')!;
          // Use the local fixture even when the deployment sets an absolute share URL.
          const url = new URL(src, location.href);
          image.src = url.pathname + url.search;
          await image.decode();
          return [image.naturalWidth, image.naturalHeight];
        }),
      );
    });
    expect(sizes).toEqual([
      [180, 180],
      [1200, 630],
    ]);
  }
});
