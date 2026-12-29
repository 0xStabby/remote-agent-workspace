import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const token = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const placementOption = z.object({ region: token, plan: token }).strict();
const amount = z.number().positive();
export const offer = placementOption.extend({
  provider: z.enum(['hcloud', 'digitalocean', 'aws']),
  plan: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,62}$/),
  image: z.enum(['ubuntu-24.04', 'ubuntu-24-04-x64', 'ubuntu-24.04-amd64']),
  currency: z.string().regex(/^[A-Z]{3}$/),
  cores: amount.int(),
  memory: amount,
  disk: amount,
  monthly: amount,
  hourly: amount,
  revision: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Offer = z.infer<typeof offer>;
const published = z
  .object({
    instance: token,
    checked: z.number().int().positive(),
    offers: z.array(offer).min(1).max(32),
  })
  .strict();
export function readOffers(queue: string, instance: string, provider: string) {
  let contents;
  try {
    contents = readFileSync(join(queue, 'status', 'offers.json'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  const data = published.parse(JSON.parse(contents));
  if (data.instance !== instance || data.offers.some((o) => o.provider !== provider))
    throw Error('Wrong cloud catalogue');
  const age = Date.now() - data.checked;
  if (age >= 0 && age < 15 * 60 * 1000) return data;
}
