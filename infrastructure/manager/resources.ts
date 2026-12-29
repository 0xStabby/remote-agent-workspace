import { z } from 'zod';
import { limits, sizes } from '../../src/lib/machines.js';
import { record } from '../../server/providers.js';
import type { Request } from './operations.js';

export const resources = z
  .object({
    cores: z.number().int().min(limits.cores[0]).max(limits.cores[1]),
    memory: z.number().int().min(limits.memory[0]).max(limits.memory[1]),
  })
  .strict();
export type Allocation = z.infer<typeof resources>;
export function effective(job: Request, current?: Allocation): Request {
  if (!current) return job;
  if ('size' in job) {
    const { size, ...rest } = job;
    return record.parse({ ...rest, provider: 'proxmox', ...sizes[size], onBoot: true, ...current });
  }
  if (job.provider !== 'proxmox') throw Error('Unexpected resource override');
  return record.parse({ ...job, ...current });
}
