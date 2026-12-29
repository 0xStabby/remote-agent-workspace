import type { FastifyInstance } from 'fastify';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, rm, readdir, stat, open, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import { z } from 'zod';
import { quote, sshArgs, type Host } from './rpc.js';
import type { UserInput } from './protocol-0.154/v2/UserInput.js';
const exec = promisify(execFile);
export const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const idSchema = z.string().uuid();
type Video = {
  id: string;
  host: string;
  threadId: string;
  name: string;
  duration: number;
  hasAudio: boolean;
  path: string;
  size: number;
  times: number[];
};
const run = (tool: string, args: string[]) =>
  exec(tool, args, { timeout: 45000, maxBuffer: 1024 * 1024 });
export async function prepareVideo(file: string, dir: string) {
  const handle = await open(file, 'r');
  const header = Buffer.alloc(12);
  try {
    await handle.read(header, 0, 12, 0);
  } finally {
    await handle.close();
  }
  const format = ['ftyp', 'moov', 'mdat', 'wide'].includes(header.toString('ascii', 4, 8))
    ? 'mov'
    : header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      ? 'matroska'
      : null;
  if (!format) throw Error('Unsupported video container. Use MOV, MP4 or WebM.');
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    format,
    '-show_format',
    '-show_streams',
    '-of',
    'json',
    file,
  ]);
  const probe = JSON.parse(stdout),
    stream = probe.streams?.find(
      (s: any) => s.codec_type === 'video' && !s.disposition?.attached_pic,
    );
  const duration = Number(probe.format?.duration || stream?.duration);
  if (!stream || !Number.isFinite(duration) || duration <= 0 || duration > 600)
    throw Error('Choose a playable video up to 10 minutes long.');
  if (Number(stream.width) * Number(stream.height) > 4096 * 4096)
    throw Error('Video resolution exceeds the supported 4K limit.');
  const times = Array.from({ length: 12 }, (_, i) => (i * duration) / 12);
  for (const [i, time] of times.entries()) {
    await run('ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-threads',
      '1',
      '-protocol_whitelist',
      'file,pipe',
      '-ss',
      String(time),
      '-f',
      format,
      '-i',
      file,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      "scale=640:360:force_original_aspect_ratio=decrease,pad=640:390:(ow-iw)/2:0,setsar=1,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='" +
        time.toFixed(1) +
        " seconds':x=12:y=365:fontsize=18:fontcolor=white",
      '-threads',
      '1',
      '-y',
      join(dir, `frame-${String(i).padStart(2, '0')}.jpg`),
    ]);
  }
  await run('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-threads',
    '1',
    '-i',
    join(dir, 'frame-%02d.jpg'),
    '-vf',
    'tile=3x2',
    '-frames:v',
    '2',
    '-threads',
    '1',
    '-y',
    join(dir, 'sheet-%d.jpg'),
  ]);
  await Promise.all(times.map((_, i) => rm(join(dir, `frame-${String(i).padStart(2, '0')}.jpg`))));
  return { duration, hasAudio: probe.streams.some((s: any) => s.codec_type === 'audio'), times };
}
async function copyOriginal(host: Host, file: string, id: string) {
  // Unique private upload directory; never overwrite a project file or follow a user-supplied path.
  const root = host.roots[0],
    path = join(root, '.codex-workspace-videos', id, 'original');
  const script =
    "import os,sys\nbase=os.path.realpath(sys.argv[1])\nparent=os.path.join(base,'.codex-workspace-videos')\nif os.path.islink(parent): raise Exception('Invalid upload directory')\nos.makedirs(parent,mode=0o700,exist_ok=True)\nd=os.path.join(parent,sys.argv[2]);os.mkdir(d,0o700)\nwith open(os.path.join(d,'original'),'xb') as f:\n while True:\n  b=sys.stdin.buffer.read(1048576)\n  if not b: break\n  f.write(b)\n";
  const child = spawn('ssh', [
    ...sshArgs(host),
    `python3 -c ${quote(script)} ${quote(root)} ${quote(id)}`,
  ]);
  child.stdout.resume();
  child.stderr.resume();
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(Error('Video transfer unavailable')));
    child.once('close', (code) =>
      code === 0
        ? resolve()
        : reject(Error('Video transfer failed; original remains on the workspace server.')),
    );
  });
  const timer = setTimeout(() => child.kill(), 180000);
  try {
    await Promise.all([pipeline(createReadStream(file), child.stdin), done]);
    return path;
  } finally {
    clearTimeout(timer);
  }
}
export function videoRoutes(
  app: FastifyInstance,
  dataDir: string,
  host: (id: string) => Host,
  transfer = copyOriginal,
) {
  const base = join(dataDir, 'videos');
  let active = 0;
  const metadata = async (id: string): Promise<Video> =>
    JSON.parse(await readFile(join(base, idSchema.parse(id), 'metadata.json'), 'utf8'));
  app.addContentTypeParser('application/octet-stream', (r, payload, done) => done(null, payload));
  app.post('/api/videos', async (r, reply) => {
    const q = z
      .object({
        host: z.string(),
        threadId: z.string().min(1).max(200),
        name: z.string().min(1).max(200),
      })
      .parse(r.query);
    const target = host(q.host);
    if (active >= 2)
      return reply
        .code(429)
        .send({ error: 'Two videos are already processing. Try again when they finish.' });
    if (r.headers['content-type'] !== 'application/octet-stream') throw Error('Send a video file.');
    if (Number(r.headers['content-length']) > MAX_VIDEO_BYTES)
      throw Error('Videos must be 512 MB or less.');
    active++;
    const id = randomUUID(),
      dir = join(base, id);
    let complete = false;
    try {
      await mkdir(base, { recursive: true, mode: 0o700 });
      const space = await statfs(base);
      if (space.bavail * space.bsize < MAX_VIDEO_BYTES * (2 * active + 1))
        throw Error(
          'Not enough free video storage. Free some space on the workspace server before uploading.',
        );
      let used = 0;
      for (const entry of await readdir(base)) {
        try {
          used += (await stat(join(base, entry, 'original'))).size;
        } catch {}
      }
      if (used > 10 * 1024 ** 3 - MAX_VIDEO_BYTES)
        throw Error(
          'Video storage is full. Remove old uploads on the workspace server before adding more.',
        );
      await mkdir(dir, { mode: 0o700 });
      let size = 0;
      const limit = new Transform({
        transform(chunk, _encoding, callback) {
          size += chunk.length;
          callback(size > MAX_VIDEO_BYTES ? Error('Videos must be 512 MB or less.') : null, chunk);
        },
      });
      const abort = new AbortController(),
        timer = setTimeout(() => abort.abort(), 10 * 60 * 1000);
      try {
        await pipeline(
          r.body as Readable,
          limit,
          createWriteStream(join(dir, 'original'), { flags: 'wx', mode: 0o600 }),
          { signal: abort.signal },
        );
      } finally {
        clearTimeout(timer);
      }
      if (!size) throw Error('The video is empty.');
      let prepared;
      try {
        prepared = await prepareVideo(join(dir, 'original'), dir);
      } catch {
        throw Error(
          'Could not decode this video. Use MOV, MP4 or WebM, up to 10 minutes and 4K resolution.',
        );
      }
      const path = await transfer(target, join(dir, 'original'), id);
      const video: Video = { ...q, id, size, path, ...prepared };
      await writeFile(join(dir, 'metadata.json'), JSON.stringify(video), { mode: 0o600 });
      complete = true;
      return { id, name: q.name, duration: video.duration, hasAudio: video.hasAudio };
    } finally {
      active--;
      if (!complete) await rm(dir, { recursive: true, force: true });
    }
  });
  app.get('/api/videos/:id/:asset', async (r, reply) => {
    const { id, asset } = z
      .object({ id: idSchema, asset: z.enum(['original', 'preview']) })
      .parse(r.params);
    const video = await metadata(id);
    reply.header('Cache-Control', 'private, no-store');
    if (asset === 'original')
      reply.header(
        'Content-Disposition',
        "attachment; filename*=UTF-8''" + encodeURIComponent(video.name).replaceAll("'", '%27'),
      );
    return reply
      .type(asset === 'preview' ? 'image/jpeg' : 'application/octet-stream')
      .send(createReadStream(join(base, id, asset === 'preview' ? 'sheet-1.jpg' : 'original')));
  });
  return async (
    ids: string[] | undefined,
    hostId: string,
    threadId: string,
  ): Promise<UserInput[]> => {
    const result: UserInput[] = [];
    for (const id of z
      .array(idSchema)
      .max(1)
      .parse(ids || [])) {
      const v = await metadata(id);
      if (v.host !== hostId || v.threadId !== threadId)
        throw Error('This video belongs to another conversation.');
      result.push({
        type: 'text',
        text: `Attached video: ${JSON.stringify(v.name)} (${v.duration.toFixed(1)} seconds). [Download original video](/api/videos/${id}/original). Original file on this conversation's VM: ${v.path}\nThe next two images are contact sheets with 12 sampled frames in chronological order, left to right, top to bottom, labeled in seconds. These are sparse visual samples, not the full motion. Inspect the original with tools when more detail is needed. ${v.hasAudio ? 'The original contains audio, which has NOT been transcribed or listened to. Do not infer speech or sounds from the frames.' : 'No audio stream was detected.'}`,
        text_elements: [],
      });
      for (const n of [1, 2])
        result.push({
          type: 'image',
          url:
            'data:image/jpeg;base64,' +
            (await readFile(join(base, id, `sheet-${n}.jpg`))).toString('base64'),
        });
    }
    return result;
  };
}
