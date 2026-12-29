import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  closeSync,
  openSync,
  fchmodSync,
  linkSync,
  writeFileSync,
  unlinkSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Queues } from './providers.js';
import { machineName } from '../src/lib/machines.js';

export const action = z.enum(['start', 'stop', 'restart']);
export function validShutdown(at: number, now = Date.now()) {
  return (
    Number.isSafeInteger(at) && at % 1000 === 0 && at >= now + 60000 && at <= now + 30 * 86400000
  );
}
export const powerState = z
  .object({
    id: z.uuid(),
    name: z.string().regex(new RegExp(machineName)),
    instance: z.string(),
    provider: z.enum(['proxmox', 'vultr']),
    revision: z.uuid(),
    checked: z.number().int().positive(),
    state: z.enum(['running', 'stopped']),
    actions: z.array(action).max(3),
    phase: z.enum([
      'available',
      'check',
      'declined',
      'confirmed',
      'scheduled',
      'missed',
      'cancelled',
    ]),
    last: action.optional(),
    scheduling: z.literal(true).optional(),
    stopAt: z.number().int().positive().optional(),
  })
  .strict();
export type PowerState = z.infer<typeof powerState>;
export const powerRequest = powerState
  .pick({ id: true, instance: true, revision: true })
  .extend({ action, stopAt: z.number().int().positive().optional() })
  .strict()
  .refine((r) => r.stopAt === undefined || r.action === 'stop');
export const intentPath = (queue: string, state: PowerState) =>
  join(queue, 'requests', state.id + '.' + state.revision + '.power');
export const powerPath = (queue: string, id: string) => join(queue, 'status', id + '.power');
export function powerView(binding: Queues[number], id: string, name: string) {
  const file = powerPath(binding.queue, id);
  if (!existsSync(file)) return;
  const info = powerState.parse(JSON.parse(readFileSync(file, 'utf8')));
  if (
    info.id !== id ||
    info.instance !== binding.id ||
    info.name !== name ||
    info.provider !== binding.provider
  )
    throw Error('Invalid power status');
  return { ...info, queued: existsSync(intentPath(binding.queue, info)) };
}
export function powerRoutes(app: FastifyInstance, instances: Queues) {
  app.post('/api/machines/power', async (req, reply) => {
    const parsed = powerRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid machine action' });
    const request = parsed.data;
    const binding = instances.find((i) => i.id === request.instance);
    if (!binding) return reply.code(403).send({ error: 'Managed machine required' });
    const tmp = join(binding.queue, 'requests', randomUUID() + '.tmp');
    try {
      const info = powerState.parse(
        JSON.parse(readFileSync(powerPath(binding.queue, request.id), 'utf8')),
      );
      if (
        info.instance !== binding.id ||
        info.provider !== binding.provider ||
        info.id !== request.id ||
        info.revision !== request.revision ||
        info.phase === 'check' ||
        info.phase === 'scheduled' ||
        (request.stopAt !== undefined && (!info.scheduling || !validShutdown(request.stopAt))) ||
        !info.actions.includes(request.action)
      )
        return reply
          .code(409)
          .send({ error: 'Refresh machine status before requesting an action' });
      const fd = openSync(tmp, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify(request));
        fchmodSync(fd, 0o640);
      } finally {
        closeSync(fd);
      }
      linkSync(tmp, intentPath(binding.queue, info));
      return reply.code(202).send({ queued: true });
    } catch {
      return reply
        .code(409)
        .send({ error: 'Check manager status before submitting another request' });
    } finally {
      try {
        unlinkSync(tmp);
      } catch {}
    }
  });
}
