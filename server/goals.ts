import type { Operation } from './adapters/types.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
export function goalRoutes(
  app: FastifyInstance,
  connection: (host: string) => { request: (method: Operation, params: any) => Promise<any> },
) {
  const target = z.object({ host: z.string().min(1), threadId: z.string().min(1) });
  app.post('/api/sessions/goal', async (r) => {
    const b = target.parse(r.body);
    return connection(b.host).request('readGoal', { threadId: b.threadId });
  });
  app.post('/api/sessions/goal-action', async (r) => {
    const b = target
      .extend({
        action: z.enum(['edit', 'pause', 'resume', 'clear']),
        objective: z.string().trim().min(1).max(100000).optional(),
      })
      .parse(r.body);
    if (b.action === 'edit' && !b.objective) throw new Error('Enter a goal objective.');
    const c = connection(b.host);
    return b.action === 'clear'
      ? c.request('clearGoal', { threadId: b.threadId })
      : c.request('setGoal', {
          threadId: b.threadId,
          ...(b.action === 'edit'
            ? { objective: b.objective }
            : { status: b.action === 'pause' ? 'paused' : 'active' }),
        });
  });
}
