import { workspaceMock } from './workspace-mock';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const png = readFileSync(new URL('../../public/app-icon-512.png', import.meta.url));
for (const mobile of [false, true])
  test(`imageView renders inline, streams new images and handles unavailable files (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const imagePath = '/root/sample app/verification/home #1.png';
    const item = { type: 'imageView', id: 'image', path: imagePath };
    const turn = { id: 'turn', status: 'completed', items: [item] };
    const thread = {
      id: 'images',
      name: 'Image preview test',
      preview: '',
      cwd: '/root/sample-app',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    let emit: (m: any) => void = () => {};
    await page.routeWebSocket('**/api/events', (ws) => {
      emit = (message) => ws.send(JSON.stringify({ type: 'event', host: 'example-dev', message }));
    });
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const url = new URL(route.request().url()),
        path = url.pathname;
      let result: any = { ok: true };
      if (path === '/api/images') {
        expect(url.searchParams.get('host')).toBe('example-dev');
        if (url.searchParams.get('path') !== imagePath && !url.searchParams.has('attempt')) {
          await route.fulfill({ status: 404, json: { error: 'Unavailable' } });
          return;
        }
        await route.fulfill({ contentType: 'image/png', body: png });
        return;
      }
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'example-dev', name: 'Dev host', state: 'online', roots: ['/root'] }],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [turn], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/example-dev/sessions/images');
    const image = page.getByRole('img', { name: 'home #1.png', exact: true });
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByRole('link', { name: 'Open full size ↗' })).toHaveAttribute(
      'href',
      '/api/images?' + new URLSearchParams({ host: 'example-dev', path: imagePath }),
    );
    emit({
      method: 'item/completed',
      params: {
        threadId: 'images',
        turnId: 'turn',
        item: { type: 'imageView', id: 'missing', path: '/root/missing.png' },
      },
    });
    await expect(page.getByText('Image preview unavailable.', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Retry image' }).click();
    await expect(page.getByRole('img', { name: 'missing.png', exact: true })).toBeVisible();
    await page.screenshot({
      path: `test-results/image-preview-${mobile ? 'mobile' : 'desktop'}.png`,
    });
  });

for (const mobile of [false, true])
  test(`generated images render from history and completed events (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const generated = {
      type: 'imageGeneration',
      id: 'generated',
      status: 'completed',
      result: png.toString('base64'),
      savedPath: '/home/dev/.codex/generated_images/test/image.png',
      failure: null,
    };
    const turn = { id: 'turn', status: 'inProgress', items: [generated] };
    const thread = {
      id: 'generated-images',
      name: 'Generated image test',
      preview: '',
      cwd: '/project',
      status: { type: 'idle' },
      updatedAt: 1,
      createdAt: 1,
      turns: [],
    };
    let emit: (m: any) => void = () => {};
    await page.routeWebSocket('**/api/events', (ws) => {
      emit = (message) => ws.send(JSON.stringify({ type: 'event', host: 'h', message }));
    });
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const path = new URL(route.request().url()).pathname;
      let result: any = { ok: true };
      if (path === '/api/auth/status') result = { authenticated: true };
      if (path === '/api/state')
        result = {
          hosts: [{ id: 'h', name: 'Host', state: 'online', roots: ['/project'] }],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/sessions/list') result = { data: [thread], nextCursor: null };
      if (path === '/api/sessions/read') result = { thread };
      if (path === '/api/sessions/open')
        result = { thread, initialTurnsPage: { data: [turn], nextCursor: null } };
      if (path === '/api/models') result = { data: [] };
      await route.fulfill({ json: result });
    });
    await page.goto('/hosts/h/sessions/generated-images');
    const images = page.getByRole('img', { name: 'Generated image', exact: true });
    await expect(images).toHaveCount(1);
    await expect
      .poll(() => images.first().evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByRole('link', { name: 'Download image' })).toHaveAttribute(
      'download',
      'generated-image.png',
    );
    emit({
      method: 'item/started',
      params: {
        threadId: thread.id,
        turnId: 'turn',
        item: { type: 'imageGeneration', id: 'next', status: 'in_progress', result: '' },
      },
    });
    await expect(page.getByRole('status').filter({ hasText: 'Generating image' })).toBeVisible();
    emit({
      method: 'item/completed',
      params: { threadId: thread.id, turnId: 'turn', item: { ...generated, id: 'next' } },
    });
    await expect(images).toHaveCount(2);
    await images.last().scrollIntoViewIfNeeded();
    await expect
      .poll(() => images.last().evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.locator('.transcript pre')).toHaveCount(0);
  });

test('sandbox links and Markdown images resolve on the conversation host', async ({ page }) => {
  const thread = {
    id: 'sandbox-images',
    name: 'Image links',
    cwd: '/project',
    preview: '',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
  };
  const text =
    '[First](sandbox:/mnt/data/first%20image.png)\n\n![Second](sandbox:/mnt/data/second.png)\n\n[Bundle](sandbox:/mnt/data/all.zip)\n\n[Unsupported](unknown:foo)\n\n[Watch](sandbox:/mnt/data/test%20clip.MP4) [Again](/mnt/data/test%20clip.MP4)';
  const turn = {
    id: 't',
    status: 'completed',
    items: [{ id: 'reply', type: 'agentMessage', text }],
  };
  await page.setViewportSize({ width: 390, height: 844 });
  let updateReply = () => {};
  await page.routeWebSocket('**/api/events', (ws) => {
    updateReply = () =>
      ws.send(
        JSON.stringify({
          type: 'event',
          host: 'h',
          message: {
            method: 'item/completed',
            params: {
              threadId: thread.id,
              turnId: turn.id,
              item: { ...turn.items[0], text: text + '\n\nUpdated reply' },
            },
          },
        }),
      );
  });
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/artifacts/content')
      return route.fulfill({ contentType: 'image/png', body: png });
    const fixtures: Record<string, unknown> = {
      '/api/auth/status': { authenticated: true },
      '/api/state': {
        hosts: [{ id: 'h', name: 'Host', state: 'online', roots: ['/'] }],
        projects: [],
        requests: [],
        preferences: {},
      },
      '/api/sessions/list': { data: [thread], nextCursor: null },
      '/api/sessions/read': { thread },
      '/api/sessions/open': { thread, initialTurnsPage: { data: [turn], nextCursor: null } },
      '/api/models': { data: [] },
    };
    await route.fulfill({ json: fixtures[path] || { ok: true } });
  });
  await page.goto('/hosts/h/sessions/sandbox-images');
  const first = page.getByRole('link', { name: 'First', exact: true });
  const source = (path: string) =>
    '/api/artifacts/content?' + new URLSearchParams({ host: 'h', path });
  await expect(first).toHaveAttribute('href', source('/mnt/data/first image.png'));
  await expect(first.locator('img')).toHaveAttribute('src', source('/mnt/data/first image.png'));
  await expect(page.getByRole('img', { name: 'Second' })).toHaveAttribute(
    'src',
    source('/mnt/data/second.png'),
  );
  await expect(page.getByRole('link', { name: 'Bundle' })).toHaveAttribute(
    'href',
    '/hosts/h/files?path=%2Fmnt%2Fdata%2Fall.zip',
  );
  await expect(page.getByText('Unsupported', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Unsupported' })).toHaveCount(0);
  const video = page.locator('.videoPreview video');
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute('src', source('/mnt/data/test clip.MP4'));
  await expect(video).toHaveAttribute('preload', 'none');
  await expect(video).toHaveAttribute('playsinline', '');
  await expect(video).toHaveJSProperty('controls', true);
  await expect(page.getByRole('link', { name: 'Watch' })).toHaveAttribute(
    'href',
    '/hosts/h/files?path=%2Fmnt%2Fdata%2Ftest%20clip.MP4',
  );
  const player = await video.elementHandle();
  // Both kinds of preview must stay mounted when the transcript updates.
  const previews = page.locator('.replyImage');
  await expect(previews).toHaveCount(2);
  const images = await previews.elementHandles();
  for (const image of images) await image.evaluate((el) => (el as HTMLImageElement).decode());
  updateReply();
  await expect(page.getByText('Updated reply', { exact: true })).toBeVisible();
  expect(await player!.evaluate((el) => el.isConnected)).toBe(true);
  for (const image of images) expect(await image.evaluate((el) => el.isConnected)).toBe(true);
});
