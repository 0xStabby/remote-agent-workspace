import { test, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import { zipSync, strToU8 } from 'fflate';
import { workspaceMock } from './workspace-mock';
const pdf = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj\n4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n5 0 obj<</Length 50>>stream\nBT /F1 18 Tf 20 200 Td (Planning review) Tj ET\nendstream\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF',
);
for (const mobile of [false, true])
  test(`document previews ${mobile ? 'mobile' : 'desktop'}: PDF, workbook, CSV, ZIP and directory`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Parts').addRows([
      ['Part', 'Cost'],
      ['GPU', 4200],
    ]);
    book.addWorksheet('Summary').addRows([['Total'], [4200]]);
    const xlsx = Buffer.from(await book.xlsx.writeBuffer());
    const csv = Buffer.from('Part,Cost\n"GPU, large",4200');
    const zip = Buffer.from(
      zipSync({
        'parts.csv': csv,
        'layout.pdf': pdf,
        'budget.xlsx': xlsx,
        'notes.txt': strToU8('Planning notes'),
      }),
    );
    const files: Record<string, { data: string; type: string; entries?: any[] }> = {
      '/layout.pdf': { data: pdf.toString('base64'), type: 'application/pdf' },
      '/budget.xlsx': {
        data: xlsx.toString('base64'),
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
      '/parts.csv': { data: csv.toString('base64'), type: 'text/csv' },
      '/pack.zip': { data: zip.toString('base64'), type: 'application/zip' },
      '/folder': {
        data: '',
        type: 'application/x-directory',
        entries: [{ name: 'parts.csv', directory: false }],
      },
      '/folder/parts.csv': { data: csv.toString('base64'), type: 'text/csv' },
    };
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const u = new URL(route.request().url());
      let r: any = {};
      if (u.pathname === '/api/auth/status') r = { authenticated: true };
      if (u.pathname === '/api/state')
        r = { hosts: [], projects: [], requests: [], preferences: {} };
      if (u.pathname === '/api/artifacts/read') {
        const path = u.searchParams.get('path')!;
        r = { path, ...files[path] };
      }
      await route.fulfill({ json: r });
    });
    const open = (path: string) =>
      page.goto('/hosts/manager/files?path=' + encodeURIComponent(path));
    await open('/layout.pdf');
    await expect(page.locator('canvas[data-rendered=true]')).toHaveCount(1, { timeout: 30000 });
    await page.getByText('Page text', { exact: true }).click();
    await expect(page.getByText('Planning review', { exact: true })).toBeVisible();
    await open('/budget.xlsx');
    await expect(page.getByRole('cell', { name: 'GPU', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await expect(page.getByRole('columnheader', { name: 'Total', exact: true })).toBeVisible();
    await open('/parts.csv');
    await expect(page.getByRole('cell', { name: 'GPU, large', exact: true })).toBeVisible();
    await open('/pack.zip');
    await page.getByRole('button', { name: 'parts.csv', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'GPU, large', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to archive' }).click();
    await page.getByRole('button', { name: 'layout.pdf', exact: true }).click();
    await expect(page.locator('canvas[data-rendered=true]')).toHaveCount(1, { timeout: 30000 });
    await open('/folder');
    await page.getByRole('link', { name: 'parts.csv', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'GPU, large', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to previous report' }).click();
    await expect(page.getByRole('heading', { name: 'Folder contents' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
  });

for (const mobile of [true, false])
  test('archive Markdown reader ' + (mobile ? 'mobile' : 'desktop'), async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const zip = zipSync({
      'docs/a.md': strToU8(
        '# Guide\n\n![Icon](../assets/pic%201.png)\n\n' +
          'Text\n\n'.repeat(50) +
          '## Install\n\n[Home](../README.md)\n\n' +
          'More\n\n'.repeat(30),
      ),
      'README.md': strToU8(
        '<h1>Start</h1>\n<img src="assets/pic 1.png" onerror="alert(1)" alt="Intro">\n\n[Guide](docs/a.md#install)\n\n![Outside](../../outside.png)\n\n![Tracker](https://invalid.example/track.png)\n\n<script>alert(1)</script>',
      ),
      'assets/pic 1.png': png,
    });
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
      const json =
        path === '/api/auth/status'
          ? { authenticated: true }
          : path === '/api/artifacts/read'
            ? {
                path: '/docs.zip',
                type: 'application/zip',
                data: Buffer.from(zip).toString('base64'),
              }
            : { hosts: [], projects: [], requests: [], preferences: {} };
      await route.fulfill({ json });
    });
    await page.goto('/hosts/manager/files?path=/docs.zip');
    const reader = page.locator('.archivePage');
    await expect(reader.getByRole('heading', { name: 'Start' })).toBeVisible();
    await expect(reader.locator('img')).toHaveCount(1);
    await expect(reader.locator('img')).toHaveJSProperty('naturalWidth', 1);
    await expect(reader.locator('script,[onerror]')).toHaveCount(0);
    await reader.getByRole('link', { name: 'Guide' }).click();
    await expect(reader.getByAltText('Icon')).toHaveJSProperty('naturalWidth', 1);
    await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(200);
    await page.keyboard.press('ArrowLeft');
    await expect(reader.getByText('Start')).toBeVisible();
    await page.getByRole('button', { name: 'Next document' }).click();
    await expect(reader.getByText('Install')).toBeVisible();
    if (mobile) await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.getByRole('button', { name: 'README.md' }).click();
    await expect(reader.getByText('Start')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
