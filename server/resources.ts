import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { remote } from './remote.js';
import type { Host } from './rpc.js';

const count = z.number().int().nonnegative();
const capacity = z
  .object({ total: count, available: count })
  .strict()
  .refine((x) => x.available <= x.total);
export const reading = z
  .object({
    os: z.string().max(100),
    uptime: count,
    cpus: z.number().int().positive(),
    cpu: z.number().min(0).max(100).nullable(),
    memory: capacity,
    disk: capacity,
    swap: capacity,
  })
  .strict()
  .refine((x) => x.disk.total > 0 && x.memory.total > 0);

export function resourceRoutes(
  app: FastifyInstance,
  lookup: (id: string) => Host | undefined,
  run = remote,
) {
  const samples = new WeakMap<Host, { until: number; pending: Promise<unknown> }>();
  let active = 0;
  app.post('/api/machines/resources', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const input = z
      .object({ host: z.string().min(1) })
      .strict()
      .safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: 'Select a registered host' });
    const host = lookup(input.data.host);
    if (!host?.roots[0]) return reply.code(404).send({ error: 'Unknown host' });
    let entry = samples.get(host);
    if (!entry || entry.until <= Date.now()) {
      if (active >= 4) return reply.code(429).send({ error: 'Too many simultaneous samples' });
      active++;
      const pending = Promise.resolve()
        .then(() => run(host, host.roots[0], { op: 'resources' }))
        .then((value) => ({ ...reading.parse(value), at: Date.now() }))
        .finally(() => {
          active--;
          if (entry) entry.until = Date.now() + 5000;
        });
      entry = { until: Infinity, pending };
      samples.set(host, entry);
    }
    try {
      return await entry.pending;
    } catch {
      return reply.code(503).send({ error: 'Resource sample unavailable' });
    }
  });
}
