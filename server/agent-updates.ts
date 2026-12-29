import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { harnesses } from './adapters/index.js';
import type { HarnessConnection } from './adapters/types.js';
const input = z
  .object({
    host: z.string(),
    harness: z.string(),
    action: z.enum(['check', 'install', 'restart']),
    target: z.string().max(64).optional(),
    current: z.string().max(64).optional(),
  })
  .strict();
export function agentUpdates(app: FastifyInstance, connection: (id: string) => HarnessConnection) {
  const locks = new Set<string>();
  const handle = async (body: unknown) => {
    const params = input.parse(body);
    const c = connection(params.host);
    const adapter = harnesses.get(c.host.harness);
    if (adapter.id !== params.harness || !adapter.update)
      throw Error('Agent changed or updates unavailable');
    if (params.action === 'check') return adapter.update(c, params);
    if (!params.target || !params.current || locks.has(params.host))
      throw Error('Check the installed version and wait for pending updates.');
    locks.add(params.host);
    try {
      return await adapter.update(c, params);
    } finally {
      locks.delete(params.host);
    }
  };
  app.post('/api/agent/update', (r) => handle(r.body));
  app.post('/api/codex/update', (r) => handle({ ...(r.body as object), harness: 'codex' }));
}
