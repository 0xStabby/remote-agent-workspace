import { test, expect, vi } from 'vitest';
import { imageType, readImage } from '../server/images.js';
import { remote } from '../server/remote.js';
vi.mock('../server/remote.js', () => ({ remote: vi.fn() }));
const host = {
  id: 'example-dev',
  name: 'Dev host',
  target: 'root@test',
  codex: '/root/codex',
  socket: '/root/socket',
  roots: ['/root'],
};
test('detects raster images by content and rejects active or non-image content', () => {
  expect(imageType(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe('image/png');
  expect(imageType(Buffer.from([255, 216, 255]))).toBe('image/jpeg');
  expect(imageType(Buffer.from('GIF89a'))).toBe('image/gif');
  expect(imageType(Buffer.from('RIFFxxxxWEBP'))).toBe('image/webp');
  expect(imageType(Buffer.from([0, 0, 1, 0]))).toBe('image/x-icon');
  for (const value of [
    '<svg onload="alert(1)"></svg>',
    '<html>image.png</html>',
    'private text',
    '',
  ])
    expect(() => imageType(Buffer.from(value))).toThrow('Preview supports');
});
test('previews images anywhere on the selected host without changing file-tool roots', async () => {
  vi.mocked(remote).mockReset();
  vi.mocked(remote).mockResolvedValue({
    data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
  });
  for (const path of [
    '/root/project/image.png',
    '/home/dev/Documents/Codex/front.png',
    '/tmp/screenshot.png',
    '/opt/art/image.png',
  ]) {
    await expect(readImage(host, path)).resolves.toMatchObject({ type: 'image/png' });
    expect(remote).toHaveBeenLastCalledWith({ ...host, roots: ['/'] }, '/', {
      op: 'imageRead',
      path,
    });
  }
  expect(host.roots).toEqual(['/root']);
});
test('unrestricted previews still reject non-images and propagate read failures', async () => {
  vi.mocked(remote).mockReset();
  vi.mocked(remote).mockResolvedValue({ data: Buffer.from('private text').toString('base64') });
  await expect(readImage(host, '/etc/passwd')).rejects.toThrow('Preview supports');
  for (const error of [
    'Permission denied',
    'File exceeds 4 MB limit',
    'No such file or directory',
  ]) {
    vi.mocked(remote).mockRejectedValue(new Error(error));
    await expect(readImage(host, '/elsewhere/image.png')).rejects.toThrow(error);
  }
});
