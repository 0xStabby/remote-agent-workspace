import { queues } from './providers.js';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { harnesses } from './adapters/index.js';
import { permissionModes } from '../src/lib/permissions.js';

const absolute = z.string().startsWith('/');
export const hostSchema = z
  .object({
    guestProfile: z.enum(['personal', 'dedicated']).optional(),
    agentAccess: z.enum(['workspace', 'allow-full']).optional(),
    harness: z.string().refine(harnesses.has, 'Unknown harness adapter').optional(),
    id: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    target: z.string().regex(/^[a-z_][a-z0-9_-]*@[a-zA-Z0-9.-]+$/),
    vmid: z.number().int().positive().optional(),
    codex: absolute.optional(),
    socket: absolute.optional(),
    acp: absolute.optional(),
    proxySudo: z.boolean().optional(),
    identity: absolute.optional(),
    knownHosts: absolute.optional(),
    pinOnly: z.literal(true).optional(),
    roots: z.array(absolute).min(1),
  })
  .refine(
    (h) =>
      !h.harness || h.harness === 'codex'
        ? !!h.codex && !!h.socket && !h.acp
        : !!h.acp && !!h.knownHosts && !h.codex && !h.socket && !h.proxySudo && !h.agentAccess,
    'Check harness transport, SSH pin and permissions',
  );

const origin = z
  .string()
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      return false;
    return (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    );
  }, 'Use an HTTPS origin or loopback HTTP');

export const configSchema = z
  .object({
    origin,
    access: z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('serve') }),
        z.object({ type: z.literal('caddy'), address: z.ipv4() }),
      ])
      .optional(),
    port: z.number().int().min(1).max(65535).default(4310),
    bind: z.literal('127.0.0.1').default('127.0.0.1'),
    dataDir: z.string().min(1),
    catalogueFile: z.string().optional(),
    defaultPermission: z.enum(permissionModes).optional(),
    capacityRecovery: z.boolean().optional(),
    plugins: z.array(z.string()).optional(),
    hosts: z
      .array(hostSchema)
      .refine(
        (hosts) => new Set(hosts.map((h) => h.id)).size === hosts.length,
        'Duplicate host ID',
      ),
    hostsFile: absolute.optional(),
    cloneHosts: z
      .array(
        z
          .string()
          .max(253)
          .regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/),
      )
      .max(100)
      .optional(),
    machineQueue: absolute.optional(),
    machineProviders: queues.optional(),
    sshCandidates: z
      .array(hostSchema.safeExtend({ knownHosts: absolute }).strict())
      .max(100)
      .optional(),
    projects: z
      .array(
        z.object({
          id: z.string(),
          host: z.string(),
          name: z.string(),
          path: absolute,
          previews: z.array(z.string().url()).default([]),
        }),
      )
      .default([]),
  })
  .refine(
    (c) => !(c.machineQueue && c.machineProviders?.length),
    'Choose machineQueue or machineProviders',
  )
  .refine((c) => {
    const hosts = [...c.hosts, ...(c.sshCandidates ?? [])];
    return new Set(hosts.map((h) => h.id)).size === hosts.length;
  }, 'Duplicate SSH candidate ID');

export type Config = z.infer<typeof configSchema>;
export function loadConfig() {
  const file = process.env.WORKSPACE_CONFIG || 'config.local.json';
  const config = configSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  config.origin = new URL(config.origin).origin;
  config.dataDir = resolve(config.dataDir);
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  return config;
}
