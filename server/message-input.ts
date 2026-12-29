import { z } from 'zod';
import { MAX_IMAGE_BYTES } from '../src/lib/attachments.js';
import { imageType } from './images.js';
import type { UserInput } from './protocol-0.154/v2/UserInput.js';
export const attachmentsSchema = z
  .array(z.object({ url: z.string().max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) }))
  .optional();
export function messageInput(
  text: string | undefined,
  images: { url: string }[] = [],
): UserInput[] {
  const input: UserInput[] = text?.trim() ? [{ type: 'text', text, text_elements: [] }] : [];
  let total = 0;
  for (const { url } of images) {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
    if (!match) throw new Error('Attach PNG, JPEG, WebP or GIF images.');
    const bytes = Buffer.from(match[2], 'base64');
    total += bytes.length;
    if (!bytes.length || total > MAX_IMAGE_BYTES)
      throw new Error('Images must total 20 MB or less.');
    if (bytes.toString('base64') !== match[2] || imageType(bytes) !== match[1])
      throw new Error('Invalid image attachment.');
    input.push({ type: 'image', url });
  }
  if (!input.length) throw new Error('Message or image required');
  return input;
}
