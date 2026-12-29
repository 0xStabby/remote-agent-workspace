import { expect, test } from '@playwright/test';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workspaceMock } from './workspace-mock';
for (const width of [390, 1280])
  test('repository navigation, review and local changes at ' + width, async ({ page }) => {
    const root = mkdtempSync(join(tmpdir(), 'raw-browser-repo-'));
    try {
      const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args]);
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Sample');
      git('config', 'user.email', 'test@example.org');
      const write = (name: string, data: string | Buffer) => writeFileSync(join(root, name), data);
      mkdirSync(join(root, 'docs'));
      write(
        'README.md',
        '<p align="center"><img src="logo.png" alt="Sample logo" width="80"></p>\n\n# Example repo\n\n[Guide](docs/guide.md)',
      );
      write('logo.png', readFileSync('public/app-icon-192.png'));
      write('docs/guide.md', '# Setup guide');
      write('demo.ts', 'const previous = 1;\n');
      git('add', '.');
      git('commit', '-qm', 'Initial version');
      git('branch', 'archive');
      write('demo.ts', 'const current = 2;\n');
      git('commit', '-qam', 'Amend sample');
      write('demo.ts', 'const staged = 3;\n');
      git('add', 'demo.ts');
      write('demo.ts', 'const local = 4;\n');
      write('other.txt', 'additional');
      await page.setViewportSize({ width, height: 850 });
      const project = { id: 'demo', host: 'sample', path: root, previews: [], name: 'Demo' };
      let logoRequests = 0;
      await page.routeWebSocket('**/api/events', () => {});
      await page.route('**/api/**', async (route) => {
        if (await workspaceMock(route)) return;
        const path = new URL(route.request().url()).pathname;
        let json: unknown = { data: [], nextCursor: null };
        if (path === '/api/auth/status') json = { authenticated: true };
        if (path === '/api/state')
          json = {
            hosts: [{ id: 'sample', name: 'Sample', state: 'online', roots: [root] }],
            projects: [project],
            requests: [],
            preferences: {},
          };
        if (path === '/api/repository' && route.request().postDataJSON().path === 'logo.png')
          logoRequests++;
        if (path === '/api/repository')
          json = JSON.parse(
            execFileSync('python3', ['server/repository.py'], {
              input: JSON.stringify({
                ...route.request().postDataJSON(),
                root,
                allowedRoots: [root],
              }),
              encoding: 'utf8',
            }),
          );
        await route.fulfill({ json });
      });
      await page.goto('/projects/demo');
      await page.getByRole('button', { name: 'Repository', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Repository' });
      await expect(dialog.getByRole('heading', { name: 'Example repo' })).toBeVisible();
      await expect
        .poll(() =>
          dialog.getByAltText('Sample logo').evaluate((e: HTMLImageElement) => e.naturalWidth),
        )
        .toBe(192);
      const logo = await dialog.getByAltText('Sample logo').elementHandle();
      const filter = dialog.getByLabel('Filter this directory');
      await filter.fill('demo');
      await expect(dialog.getByTitle('README.md', { exact: true })).toHaveCount(0);
      await filter.clear();
      await expect(dialog.getByTitle('README.md', { exact: true })).toBeVisible();
      expect(await logo!.evaluate((img) => img.isConnected)).toBe(true);
      expect(logoRequests).toBe(1);
      await dialog.getByText('Guide', { exact: true }).click();
      await expect(dialog.getByRole('heading', { name: 'Setup guide' })).toBeVisible();
      await dialog.getByLabel('Repository back').click();
      const open = async (expected: string) => {
        await dialog.getByTitle('demo.ts', { exact: true }).click();
        await expect(dialog.locator('.repoSource')).toContainText(expected);
      };
      await open('current');
      await dialog.getByText('Blame', { exact: true }).click();
      await expect(dialog.locator('.repoSource')).toContainText('Sample');
      await dialog.getByLabel('Branch or revision').selectOption('archive');
      await open('previous');
      for (const [mode, value] of [
        ['staged', 'staged'],
        ['working', 'local'],
      ]) {
        await dialog.getByLabel('Repository snapshot').selectOption(mode);
        await open(value);
      }
      await dialog.getByText('Changes', { exact: true }).click();
      await dialog.getByText('Side by side', { exact: true }).click();
      await dialog.locator('.repoRow').filter({ hasText: 'demo.ts' }).first().click();
      await expect(dialog.locator('.repoDiff.split .plus').last()).toContainText('staged');
      await dialog.getByText('Commits', { exact: true }).click();
      await dialog.getByText('Amend sample', { exact: true }).click();
      await expect(dialog.getByText('Browse files')).toBeVisible();
      await dialog.getByText('Review', { exact: true }).click();
      await expect(dialog.getByText('Missing root license')).toBeVisible();
      expect(await dialog.locator('.repo').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
        true,
      );
      await dialog.getByLabel('Close repository').click();
      expect(git('branch', '--show-current').toString().trim()).toBe('main');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
