import { posix } from 'node:path';
import type { Host } from './rpc.js';
import { readPreview } from './preview-queue.js';
export function imageType(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  if (bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))) return 'image/x-icon';
  throw new Error('Preview supports PNG, JPEG, GIF, WebP and ICO images');
}
export async function readImage(host: Host, path: string) {
  // Preview any image readable by this host's SSH account, without expanding
  // the configured roots used by file editing, search, or Git operations.
  const result = await readPreview(host, posix.resolve(path), 'imageRead');
  const bytes = Buffer.from(result.data, 'base64');
  return { bytes, type: imageType(bytes) };
}
