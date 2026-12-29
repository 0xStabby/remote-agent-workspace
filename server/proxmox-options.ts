import { z } from 'zod';
import { machineName } from '../src/lib/machines.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const label = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/);
export const layoutId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
export const placement = z
  .object({
    node: label,
    storage: label,
    snippets: label,
    image: z
      .string()
      .max(240)
      .regex(/^[\w.-]+:(iso|import)\/[\w.-]+$/),
    bridge: label,
    vlan: z.number().int().min(1).max(4094).optional(),
    dns: z.array(z.ipv4()).min(1).max(3),
    cpu: label.default('host'),
    minimum: z.number().int().min(0).max(256).default(0),
    extraDisks: z.array(z.number().int().min(1).max(2048)).max(8).default([]),
    tags: z.array(label).max(16).default(['raw']),
  })
  .strict();
export const layout = placement
  .extend({
    id: layoutId,
    label: z.string().trim().min(1).max(60),
    template: z.enum(['minimal', 'general', 'web', 'rust', 'game']),
  })
  .strict();
const catalogue = z
  .object({
    instance: layoutId,
    layouts: z.array(layout).min(1).max(32),
    slots: z
      .array(
        z
          .object({
            name: z.string().regex(new RegExp(machineName)),
            vmid: z.number().int().positive(),
            address: z.union([z.literal('dhcp'), z.cidrv4()]),
            gateway: z.ipv4().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
    harness: z.enum(['codex', 'claude', 'hermes']).optional(),
    profile: z.enum(['personal', 'dedicated']),
    allowFullAccess: z.boolean(),
    network: z.enum(['ssh', 'tailscale', 'headscale']),
    customSetup: z.boolean(),
    remoteControl: z.boolean(),
  })
  .strict();
export function normalizeOptions(input: unknown) {
  const data = catalogue.parse(input);
  if (
    new Set(data.layouts.map((l) => l.id)).size !== data.layouts.length ||
    new Set(data.slots.map((s) => s.name)).size !== data.slots.length
  )
    throw Error('Duplicate Proxmox choice');
  return { ...data, revision: createHash('sha256').update(JSON.stringify(data)).digest('hex') };
}
export function readOptions(queue: string, instance: string) {
  let contents;
  try {
    contents = readFileSync(join(queue, 'status', 'proxmox-options.json'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  const options = normalizeOptions(JSON.parse(contents));
  if (options.instance !== instance) throw Error('Wrong Proxmox account');
  return options;
}
export function accepts(
  options: ReturnType<typeof readOptions>,
  request: { name: string; layout?: string; revision?: string; memory?: number },
) {
  if (!options) return request.layout === undefined && request.revision === undefined;
  const selected = options.layouts.find((l) => l.id === request.layout);
  return (
    !!selected &&
    request.revision === options.revision &&
    options.slots.some((s) => s.name === request.name) &&
    (request.memory ?? 0) >= selected.minimum
  );
}
