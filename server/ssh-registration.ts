import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { harnesses } from './adapters/index.js';
import type { Host } from './rpc.js';
import type { Store } from './store.js';
import type { SshChoice } from '../src/lib/machines.js';

async function verify(host: Host) {
  const probe = harnesses.get(host.harness).create(host);
  try {
    await probe.connect();
  } finally {
    probe.close();
  }
}

const selection = z.object({ id: z.string(), root: z.string(), harness: z.string() }).strict();
export function sshRegistration(
  app: FastifyInstance,
  candidates: Host[],
  store: Pick<Store, 'get' | 'set'>,
  hosts: () => Host[],
  register: (h: Host) => void,
  probe = verify,
) {
  const pending = new Set<string>();
  const key = 'sshRegistrations';
  const saved = () => store.get<z.infer<typeof selection>[]>(key) ?? [];
  const available = (h: Host) =>
    !hosts().some(
      (x) => x.id === h.id || x.target === h.target || (h.vmid !== undefined && x.vmid === h.vmid),
    );
  function resolve(s: z.infer<typeof selection>) {
    const h = candidates.find(
      (h) => h.id === s.id && (h.harness ?? 'codex') === s.harness && h.roots.includes(s.root),
    );
    if (h && h.knownHosts && available(h)) return { ...h, roots: [s.root] };
  }
  for (const s of saved()) {
    const host = resolve(s);
    if (host) register(host);
  }
  app.post('/api/machines/ssh', async (req, reply) => {
    const parsed = selection.safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'Select a configured host, agent and root' });
    const host = resolve(parsed.data);
    if (!host) return reply.code(403).send({ error: 'Host unavailable or already registered' });
    if (pending.has(host.id)) return reply.code(409).send({ error: 'Verification in progress' });
    pending.add(host.id);
    try {
      await probe(host);
      if (!available(host)) return reply.code(409).send({ error: 'Already registered' });
      store.set(key, [...saved().filter((s) => s.id !== host.id), parsed.data]);
      register(host);
      return reply.code(201).send({ id: host.id });
    } catch {
      return reply.code(503).send({
        error: 'Connection failed. Check SSH access, the verified host key and agent socket.',
      });
    } finally {
      pending.delete(host.id);
    }
  });
  return (): SshChoice[] =>
    candidates
      .filter(available)
      .map(({ id, name, roots, harness }) => ({ id, name, roots, harness: harness ?? 'codex' }));
}
