import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
vi.mock('../server/remote.js', () => ({
  downloadArtifact: vi.fn(),
  remote: vi.fn(async (_host, root, input) => ({
    data: Buffer.from(
      input.path.endsWith('.png')
        ? 'image'
        : '<img src="pic.png"><a href="../notes.md">Notes</a><script>window.review=true</script>',
    ).toString('base64'),
  })),
}));
import { remote, downloadArtifact } from '../server/remote.js';
import { artifactFile, artifactRoutes } from '../server/artifacts.js';
import { artifactUrl, conversationFileHref, localFileLink } from '../src/lib/artifacts.js';
const host: any = { id: 'app-dev', roots: ['/home/dev'] };
test('file links retain host, resolve relative paths and preserve external/application links', () => {
  expect(conversationFileHref('/home/dev/Report.md:12', 'app-dev')).toBe(
    artifactUrl('app-dev', '/home/dev/Report.md', '#L12'),
  );
  expect(localFileLink('../notes.md#review', '/home/dev/docs')).toEqual({
    path: '/home/dev/notes.md',
    hash: '#review',
  });
  expect(conversationFileHref('docs/a%20b.md', 'app-dev', '/home/dev')).toBe(
    artifactUrl('app-dev', '/home/dev/docs/a b.md'),
  );
  for (const link of ['https://example.org/a', '/hosts/x/sessions/y', '#section'])
    expect(conversationFileHref(link, 'app-dev', '/home/dev')).toBe(link);
});
test('opens files anywhere on the selected host without changing project roots', async () => {
  vi.mocked(remote).mockClear();
  for (const path of [
    '/etc/hostname',
    '/tmp/report.md',
    '/home/dev/Documents/Codex/pack.zip',
    '/home/dev/../../etc/hostname',
  ]) {
    await artifactFile(host, path);
    expect(remote).toHaveBeenLastCalledWith({ ...host, roots: ['/'] }, '/', {
      op: 'artifactRead',
      path: path.includes('../') ? '/etc/hostname' : path,
    });
  }
  expect(host.roots).toEqual(['/home/dev']);
});
test('HTML previews sandbox scripts, embed local images and link back to the host-aware viewer', async () => {
  const app = Fastify();
  artifactRoutes(
    app,
    () => host,
    () => [
      { host: 'app-dev', path: '/home/dev', name: 'Game' } as any,
      { host: 'other', path: '/home', name: 'Broad root' } as any,
    ],
  );
  try {
    const response = await app.inject(
      '/api/artifacts/content?host=app-dev&path=/home/dev/docs/review.html',
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-security-policy']).toContain("connect-src 'none'");
    expect(response.headers['content-security-policy']).not.toContain('allow-same-origin');
    expect(response.body).toContain('data:image/png;base64,');
    expect(response.body).toContain(artifactUrl('app-dev', '/home/dev/notes.md'));
    expect(response.body).toContain('<script>');
    expect(
      (await app.inject('/api/artifacts/resolve?path=/home/dev/report.md')).json().hosts[0].id,
    ).toBe('app-dev');
  } finally {
    await app.close();
  }
});

test('MP4 content supports browser range probes, seeking and separate downloads', async () => {
  const app = Fastify();
  artifactRoutes(
    app,
    () => host,
    () => [],
  );
  const url = '/api/artifacts/content?host=app-dev&path=/clip.MP4';
  const stream = (start: bigint, bytes: string) => ({
    size: 10n,
    start,
    length: BigInt(bytes.length),
    body: (async function* () {
      yield Buffer.from(bytes);
    })(),
  });
  try {
    expect((await app.inject(url.replace('content', 'read'))).json().type).toBe('video/mp4');
    vi.mocked(downloadArtifact).mockResolvedValueOnce(stream(0n, '01'));
    const probe = await app.inject({ url, headers: { range: 'bytes=0-1' } });
    expect(downloadArtifact).toHaveBeenCalledWith(host, '/clip.MP4', expect.any(AbortSignal), [
      '0',
      '1',
    ]);
    expect(probe.statusCode).toBe(206);
    expect(probe.headers).toMatchObject({
      'accept-ranges': 'bytes',
      'content-range': 'bytes 0-1/10',
      'content-length': '2',
      'content-type': 'video/mp4',
    });
    expect(probe.body).toBe('01');
    vi.mocked(downloadArtifact).mockResolvedValueOnce(stream(10n, ''));
    const pastEnd = await app.inject({ url, headers: { range: 'bytes=10-' } });
    expect(pastEnd.statusCode).toBe(416);
    expect(pastEnd.headers['content-range']).toBe('bytes */10');
    vi.mocked(downloadArtifact).mockResolvedValueOnce(stream(0n, '0123456789'));
    const download = await app.inject(url + '&download=1');
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.body).toBe('0123456789');
  } finally {
    await app.close();
  }
});
