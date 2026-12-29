import { test, expect, vi } from 'vitest';
import { galleryImages, galleryReader, galleryBytes } from '../server/gallery.js';
const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const turn = (id: string, items: any[], time: number | null = 20) =>
  ({ id, items, startedAt: time, completedAt: null }) as any;
test('collects explicit image sources, deduplicates a turn and rejects external and active content', () => {
  const images = galleryImages([
    turn('t', [
      { type: 'imageView', path: '/tmp/a.png' },
      {
        type: 'agentMessage',
        text: '![a](/tmp/a.png) [b](</tmp/with space.jpg>) ![remote](https://example.com/x.png) [secret](/etc/passwd)',
      },
      {
        type: 'userMessage',
        content: [
          { type: 'image', url: 'data:image/png;base64,' + data },
          { type: 'localImage', path: '/tmp/c.gif' },
        ],
      },
      { type: 'imageGeneration', result: data, savedPath: '/tmp/generated.png' },
      {
        type: 'mcpToolCall',
        result: {
          content: [
            { type: 'image', data: 'R0lGODlhAAAA' },
            { type: 'text', text: 'secret' },
          ],
        },
      },
      { type: 'imageGeneration', result: '', savedPath: '/tmp/fallback.png' },
    ]),
  ]);
  expect(images.map((i) => i.path || i.label)).toEqual([
    '/tmp/a.png',
    '/tmp/with space.jpg',
    'Attached image',
    '/tmp/c.gif',
    'Tool image',
    '/tmp/fallback.png',
  ]);
  expect(images.every((i) => i.time === 20)).toBe(true);
  expect(galleryBytes(images[2].data!).type).toBe('image/png');
  expect(() => galleryBytes('data:image/png;base64,PHN2Zz4=')).toThrow();
  expect(
    galleryImages([turn('undated', [{ type: 'imageView', path: '/a.png' }], null)])[0].time,
  ).toBe(null);
});
test('coalesces concurrent image reads, preserves page cursors and retries failed reads', async () => {
  const read = vi.fn().mockResolvedValue({
      data: [turn('t', [{ type: 'imageGeneration', result: data }])],
      nextCursor: 'older',
    }),
    reader = galleryReader(read);
  const [a, b] = await Promise.all([reader('h', 't'), reader('h', 't')]);
  expect(a).toBe(b);
  expect(a.nextCursor).toBe('older');
  expect(read).toHaveBeenCalledTimes(1);
  await reader('h', 't');
  expect(read).toHaveBeenCalledTimes(1);
  await reader('h', 't', 'older');
  expect(read).toHaveBeenLastCalledWith('h', 't', 'older', 'desc');
  read.mockRejectedValueOnce(new Error('offline'));
  await expect(reader('other', 't')).rejects.toThrow('offline');
  await reader('other', 't');
  expect(read).toHaveBeenCalledTimes(4);
});

test('reads Responses and dynamic tool images and treats JPEG base64 as data', () => {
  const pictures = galleryImages([
    turn('t', [
      {
        type: 'functionCallOutput',
        output: [{ type: 'input_image', image_url: 'data:image/png;base64,' + data }],
      },
      {
        type: 'dynamicToolCall',
        contentItems: [{ type: 'inputImage', imageUrl: 'data:image/gif;base64,R0lGODlhAAAA' }],
      },
      { type: 'imageGeneration', result: '/9j/AAAA' },
    ]),
  ]);
  expect(pictures).toHaveLength(3);
  expect(pictures[2].path).toBeUndefined();
  expect(galleryBytes(pictures[2].data!).type).toBe('image/jpeg');
});

test('image reads anchor to a turn using the reverse cursor even when newer turns arrive', async () => {
  const read = vi.fn().mockResolvedValue({
      data: [turn('stable', [{ type: 'imageGeneration', result: data }])],
      nextCursor: 'older',
      backwardsCursor: 'anchor',
    }),
    reader = galleryReader(read);
  const page = await reader('h', 'thread');
  expect(page.backwardsCursor).toBe('anchor');
  await reader('h', 'thread', page.backwardsCursor!, 'asc');
  expect(read).toHaveBeenLastCalledWith('h', 'thread', 'anchor', 'asc');
  await reader('h', 'thread', undefined, 'desc', true);
  expect(read).toHaveBeenCalledTimes(3);
});
