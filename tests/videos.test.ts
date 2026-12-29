import { test, expect } from 'vitest';
import Fastify from 'fastify';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { videoRoutes, MAX_VIDEO_BYTES } from '../server/videos';
const host = {
  id: 'manager',
  name: 'Manager',
  target: 'ubuntu@localhost',
  codex: '/codex',
  socket: '/socket',
  roots: ['/home/dev'],
};
test('video upload decodes a minute-long MOV, persists samples, binds the input and rejects invalid files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'video-test-'));
  const app = Fastify();
  let transfers = 0;
  const input = videoRoutes(
    app,
    dir,
    (id) => {
      if (id !== 'manager') throw Error('Unknown host');
      return host;
    },
    async () => {
      transfers++;
      return '/home/dev/upload/original';
    },
  );
  try {
    const file = join(dir, 'test.mov');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440',
      '-t',
      '60',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-c:a',
      'aac',
      file,
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/api/videos?host=manager&threadId=test&name=clip.mov',
      headers: { 'content-type': 'application/octet-stream' },
      payload: await readFile(file),
    });
    expect(response.statusCode, response.body).toBe(200);
    const video = response.json();
    expect(video.duration).toBeCloseTo(60, 0);
    expect(video.hasAudio).toBe(true);
    expect(transfers).toBe(1);
    const items = await input([video.id], 'manager', 'test');
    expect(items.filter((i) => i.type === 'image')).toHaveLength(2);
    expect(items[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('NOT been transcribed'),
    });
    await expect(input([video.id], 'other', 'test')).rejects.toThrow('another conversation');
    await expect(input([video.id], 'manager', 'other')).rejects.toThrow('another conversation');
    const reload = videoRoutes(Fastify(), dir, () => host);
    expect(await reload([video.id], 'manager', 'test')).toEqual(items);
    const preview = await app.inject('/api/videos/' + video.id + '/preview');
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['content-type']).toBe('image/jpeg');
    const original = await app.inject('/api/videos/' + video.id + '/original');
    expect(original.rawPayload).toEqual(await readFile(file));
    const bad = await app.inject({
      method: 'POST',
      url: '/api/videos?host=manager&threadId=test&name=bad.mov',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('not a video'),
    });
    expect(bad.statusCode).toBeGreaterThanOrEqual(400);
    expect(transfers).toBe(1);
    const large = await app.inject({
      method: 'POST',
      url: '/api/videos?host=manager&threadId=test&name=big.mov',
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(MAX_VIDEO_BYTES + 1),
      },
      payload: 'x',
    });
    expect(large.statusCode).toBeGreaterThanOrEqual(400);
    expect((await app.inject('/api/videos/not-a-uuid/original')).statusCode).toBeGreaterThanOrEqual(
      400,
    );
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
