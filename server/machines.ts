import { powerRoutes, powerView } from './power.js';
import { readOffers } from './offers.js';
import { accepts, readOptions } from './proxmox-options.js';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  openSync,
  linkSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { enrollmentSteps, mobileChecks, phases, type MachineRequest } from '../src/lib/machines.js';
import { providerBindings, record, registry, instanceId, type Queues } from './providers.js';

const state = z.object({
  phase: z.enum(phases),
  resources: z
    .object({ cores: z.number().int().positive(), memory: z.number().int().positive() })
    .optional(),
  expiresAt: z.number().int().positive().optional(),
  step: z.enum(enrollmentSteps).optional().catch(undefined),
  mobile: z.enum(mobileChecks).optional().catch(undefined),
  vmid: z.number().int().positive().optional(),
});
function status(
  root: string,
  job: z.infer<typeof record>,
): Pick<MachineRequest, 'phase' | 'resources' | 'expiresAt' | 'vmid' | 'step' | 'mobile'> {
  try {
    const value = JSON.parse(readFileSync(join(root, 'status', job.id + '.json'), 'utf8'));
    if (value.request !== undefined && !isDeepStrictEqual(value.request, job))
      return { phase: 'check' };
    return state.parse(value);
  } catch (e) {
    return { phase: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'queued' : 'check' };
  }
}
function list(root: string): MachineRequest[] {
  const dir = join(root, 'requests');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => {
      const job = record.parse(JSON.parse(readFileSync(join(dir, file), 'utf8')));
      if (file !== job.id + '.json') throw new Error('Invalid machine request');
      const info = status(root, job);
      return {
        ...job,
        ...info,
        expired: info.expiresAt ? info.expiresAt <= Date.now() : undefined,
      };
    })
    .sort((a, b) => b.created - a.created);
}

// Only the manager can publish status. No SSH, provider credentials or shell commands here.
export function machineRoutes(
  app: FastifyInstance,
  root: string | undefined,
  hosts: () => string[],
  instances: Queues = [],
  candidates?: () => import('../src/lib/machines.js').SshChoice[],
  cloneHosts?: string[],
) {
  const { routes, sources, select } = providerBindings(root, instances);
  const enabled = routes.length > 0;
  powerRoutes(app, instances);
  function requests(): MachineRequest[] {
    return sources
      .flatMap(({ queue, instance }) =>
        list(queue).map((job) => {
          const binding = select(instance, job.provider ?? 'proxmox');
          if (!binding) throw new Error('Unexpected provider');
          return {
            ...job,
            instance: binding.id,
            power:
              instance && job.phase === 'ready' ? powerView(binding, job.id, job.name) : undefined,
          };
        }),
      )
      .sort((a, b) => b.created - a.created);
  }
  app.get('/api/machines/vultr', async (_req, reply) => {
    if (!routes.some((i) => i.provider === 'vultr'))
      return reply.code(403).send({ error: 'Provisioning is disabled' });
    try {
      return await registry.vultr.options();
    } catch {
      return reply.code(503).send({ error: 'Vultr catalogue unavailable. Try again shortly.' });
    }
  });
  app.get('/api/machines', async (_req, reply) => {
    try {
      return {
        enabled,
        requests: requests(),
        providers: routes.length
          ? routes.map(({ id, label, provider, queue }) => ({
              id,
              label,
              provider,
              catalogue:
                !root &&
                (provider === 'hcloud' || provider === 'digitalocean' || provider === 'aws')
                  ? readOffers(queue, id, provider)
                  : undefined,
              proxmox: !root && provider === 'proxmox' ? readOptions(queue, id) : undefined,
            }))
          : undefined,
        ssh: candidates?.(),
        cloneHosts,
      };
    } catch {
      return reply.code(503).send({ error: 'Machine queue unavailable' });
    }
  });
  app.post('/api/machines', async (req, reply) => {
    if (!enabled) return reply.code(403).send({ error: 'Provisioning is disabled' });
    const envelope = z
      .object({ instance: instanceId.optional() })
      .passthrough()
      .safeParse(req.body);
    if (!envelope.success) return reply.code(400).send({ error: 'Invalid request' });
    const { instance, ...body } = envelope.data;
    const provider = body.provider ?? 'proxmox';
    if (
      provider !== 'proxmox' &&
      provider !== 'vultr' &&
      provider !== 'hcloud' &&
      provider !== 'digitalocean' &&
      provider !== 'aws'
    )
      return reply.code(400).send({ error: 'Unsupported provider' });
    const selected = select(instance, provider);
    if (!selected) return reply.code(403).send({ error: 'Provider unavailable' });
    const { queue } = selected;
    const adapter = registry[provider];
    const parsed = adapter.schema.safeParse(body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid machine request' });
    try {
      if (
        provider === 'proxmox' &&
        !accepts(root ? undefined : readOptions(queue, selected.id), parsed.data)
      )
        return reply.code(409).send({
          error:
            'Check the approved Proxmox configuration, name and memory. Reopen Machines to refresh.',
        });
      if (
        ((provider === 'hcloud' || provider === 'digitalocean' || provider === 'aws') &&
          !readOffers(queue, selected.id, provider)?.offers.some((item) =>
            isDeepStrictEqual({ ...item, name: parsed.data.name }, parsed.data),
          )) ||
        !(await adapter.available(parsed.data))
      )
        return reply
          .code(409)
          .send({ error: 'Plan or price changed. Reopen Machines to refresh.' });
    } catch {
      return reply.code(503).send({ error: 'Cannot confirm provider availability' });
    }
    const job = { ...parsed.data, id: randomUUID(), created: Date.now() };
    const tmp = join(queue, 'requests', job.id + '.tmp');
    try {
      const jobs = requests().filter((j) => j.phase !== 'declined');
      if (hosts().includes(job.name) || jobs.some((j) => j.name === job.name))
        return reply.code(409).send({ error: 'Machine name already in use' });
      if (jobs.filter((j) => !['ready', 'disconnected', 'removed'].includes(j.phase)).length >= 8)
        return reply.code(409).send({ error: 'Review pending VM requests first' });
      const fd = openSync(tmp, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify(job));
        // The queue uses an inherited review group even under service UMask=0077.
        fchmodSync(fd, 0o640);
      } finally {
        closeSync(fd);
      }
      linkSync(tmp, join(queue, 'requests', job.id + '.json'));
      return reply.code(201).send({ ...job, instance: selected.id, phase: 'queued' });
    } catch {
      return reply.code(503).send({ error: 'Check machine requests before submitting again' });
    } finally {
      try {
        unlinkSync(tmp);
      } catch {}
    }
  });
}
