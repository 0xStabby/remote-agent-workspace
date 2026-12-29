import { offer } from './offers.js';
import { layoutId } from './proxmox-options.js';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  defaults,
  limits,
  machineName,
  type Compute,
  type MachineSpec,
} from '../src/lib/machines.js';
import { vultrCatalog } from './vultr-catalogue.js';

export const instanceId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
export const queues = z
  .array(
    z
      .object({
        id: instanceId,
        label: z.string().trim().min(1).max(60),
        provider: z.enum(['proxmox', 'vultr', 'hcloud', 'digitalocean', 'aws']),
        queue: z
          .string()
          .startsWith('/')
          .transform((p) => resolve(p)),
      })
      .strict(),
  )
  .max(32)
  .refine(
    (rows) =>
      new Set(rows.map((x) => x.id)).size === rows.length &&
      new Set(rows.map((x) => x.queue)).size === rows.length,
    'Use unique instance IDs and queues',
  );
export type Queues = z.infer<typeof queues>;
const name = z.string().regex(new RegExp(machineName));
const bounded = ([min, max]: readonly [number, number]) => z.number().int().min(min).max(max);
const legacy = z.object({ name, size: z.enum(['small', 'medium', 'large']) }).strict();
const local = z
  .object({
    name,
    provider: z.literal('proxmox'),
    cores: bounded(limits.cores),
    memory: bounded(limits.memory),
    disk: bounded(limits.disk),
    onBoot: z.boolean(),
    layout: layoutId.optional(),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
const cloud = z
  .object({
    name,
    provider: z.literal('vultr'),
    region: z.string().regex(/^[a-z]{3}$/),
    plan: z.string().regex(/^vc2-\d+c-\d+gb$/),
    monthly: z.number().positive(),
  })
  .strict();

const priced = offer.extend({ name });
const meta = { id: z.string().uuid(), created: z.number().int().positive() };
export const record = z.union([
  legacy.extend(meta),
  local.extend(meta),
  cloud.extend(meta),
  priced.extend(meta),
]);

function pricedAdapter(provider: 'hcloud' | 'digitalocean' | 'aws') {
  return {
    schema: priced.extend({ provider: z.literal(provider) }),
    available: async (spec: MachineSpec) => spec.provider === provider,
  };
}
export const registry = {
  aws: pricedAdapter('aws'),
  hcloud: pricedAdapter('hcloud'),
  digitalocean: pricedAdapter('digitalocean'),
  proxmox: {
    schema: z.union([legacy, local]),
    available: async (spec: MachineSpec) => !spec.provider || spec.provider === 'proxmox',
  },
  vultr: {
    schema: cloud,
    options: vultrCatalog,
    async available(spec: MachineSpec) {
      if (spec.provider !== 'vultr') return false;
      const region = (await vultrCatalog()).regions.find((r) => r.id === spec.region);
      return !!region?.plans.some((p) => p.id === spec.plan && p.monthly === spec.monthly);
    },
  },
} satisfies Record<
  Compute,
  {
    schema: z.ZodType<MachineSpec>;
    options?: typeof vultrCatalog;
    available: (spec: MachineSpec) => Promise<boolean>;
  }
>;

// A shared external manager owns one inventory and one request directory.
// Provider IDs route browser requests only, never namespace existing SSH hosts.
export function providerBindings(shared: string | undefined, configured: Queues = []) {
  if (shared && configured.length) throw new Error('Ambiguous machine provider configuration');
  const routes = shared ? defaults.map((item) => ({ ...item, queue: shared })) : configured;
  const sources = shared
    ? [{ queue: shared, instance: undefined }]
    : configured.map((i) => ({ queue: i.queue, instance: i.id }));
  function select(instance: string | undefined, provider: string) {
    return routes.find(
      (i) => i.provider === provider && (i.id === instance || (!instance && !!shared)),
    );
  }
  return { routes, sources, select };
}
