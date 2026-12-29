import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import {
  fetchPreview,
  linkPreviewRoutes,
  parsePreview,
  previewUrl,
  publicAddress,
} from '../server/link-previews';
describe('social previews', () => {
  it('prefers social metadata, decodes entities and resolves relative images', () => {
    expect(
      parsePreview(
        '<title>Fallback</title><meta content="A &amp; B" property="og:title"><meta name="twitter:description" content="Description"><meta property="og:image" content="/cover.jpg"><meta property="og:site_name" content="Example">',
        'https://example.com/post',
      ),
    ).toEqual({
      title: 'A & B',
      description: 'Description',
      siteName: 'Example',
      image: 'https://example.com/cover.jpg',
    });
    expect(
      parsePreview(
        '<title>Fallback &lt;title&gt;</title><meta name="description" content="Basic"><meta property="og:image" content="javascript:alert(1)">',
        'https://example.com',
      ).image,
    ).toBeUndefined();
    expect(parsePreview('<title>Fallback &lt;title&gt;</title>', 'https://example.com').title).toBe(
      'Fallback <title>',
    );
  });
  it('rejects private, loopback, link-local, mapped and reserved destinations', async () => {
    for (const ip of [
      '127.0.0.1',
      '10.10.0.1',
      '100.64.9.2',
      '169.254.169.254',
      '192.168.1.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '2001:db8::1',
    ])
      expect(publicAddress(ip), ip).toBe(false);
    expect(publicAddress('8.8.8.8')).toBe(true);
    expect(publicAddress('2606:4700:4700::1111')).toBe(true);
    for (const url of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::ffff:127.0.0.1]/'])
      await expect(fetchPreview(url)).rejects.toThrow('Non-public');
    for (const url of [
      'file:///etc/passwd',
      'https://user:pass@example.com',
      'http://example.com:8080',
    ])
      expect(() => previewUrl(url)).toThrow();
  });
  it('returns a quiet fallback and requires metadata before proxying an image', async () => {
    const app = Fastify();
    linkPreviewRoutes(app);
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/link-preview',
        payload: { url: 'http://127.0.0.1' },
      });
      expect(response.json()).toEqual({ preview: null });
      expect((await app.inject('/api/link-preview/image?url=https://example.com')).statusCode).toBe(
        404,
      );
    } finally {
      await app.close();
    }
  });
});

it('refetches changed metadata and images without caching failures or image responses', async () => {
  let html = '<title>Before</title>',
    reads = 0,
    imageReads = 0;
  const fetcher: typeof fetchPreview = async (url, image) => {
    if (image) {
      imageReads++;
      return { bytes: Buffer.from('image'), type: 'image/png', url };
    }
    reads++;
    return { bytes: Buffer.from(html), type: 'text/html', url };
  };
  const app = Fastify();
  linkPreviewRoutes(app, fetcher);
  try {
    const request = () =>
      app.inject({
        method: 'POST',
        url: '/api/link-preview',
        payload: { url: 'https://example.com/' },
      });
    expect((await request()).json().preview.image).toBeUndefined();
    html = '<title>After</title><meta property="og:image" content="/new.png">';
    const response = await request(),
      preview = response.json().preview;
    expect(preview.icon).toMatch(/^\/api\/link-preview\/image\?id=/);
    expect(preview.icon).not.toBe(preview.image);
    expect(preview.title).toBe('After');
    expect(reads).toBe(2);
    expect(response.headers['cache-control']).toBe('no-store');
    for (let i = 0; i < 2; i++) {
      const image = await app.inject(preview.image);
      expect(image.statusCode).toBe(200);
      expect(image.headers['cache-control']).toBe('no-store');
    }
    expect(imageReads).toBe(2);
    expect((await request()).json().preview.image).not.toBe(preview.image);
  } finally {
    await app.close();
  }
});
it('shares only in-flight reads and retries failures on the next request', async () => {
  let reads = 0,
    release: () => void = () => {};
  const fetcher: typeof fetchPreview = async () => {
    reads++;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    throw Error('unavailable');
  };
  const app = Fastify();
  linkPreviewRoutes(app, fetcher);
  try {
    await app.ready();
    const request = () =>
      app.inject({
        method: 'POST',
        url: '/api/link-preview',
        payload: { url: 'https://example.com/' },
      });
    const a = request(),
      b = request();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).toBe(1);
    release();
    expect((await a).json().preview).toBeNull();
    await b;
    const c = request();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).toBe(2);
    release();
    await c;
  } finally {
    await app.close();
  }
});

it('prefers touch icons and skips unsupported or unsafe links', () => {
  const base = 'https://example.com/a/post';
  const html =
    '<link rel="shortcut icon" href="icon.png"><link rel="apple-touch-icon" href="javascript:bad"><link rel="apple-touch-icon" href="/icon.svg">';
  expect(parsePreview(html, base).icon).toBe('https://example.com/a/icon.png');
  expect(parsePreview(html + '<link rel="apple-touch-icon" href="/app.png?v=2">', base).icon).toBe(
    'https://example.com/app.png?v=2',
  );
});
