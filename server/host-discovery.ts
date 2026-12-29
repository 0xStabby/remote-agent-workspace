import { isDeepStrictEqual } from 'node:util';
import { basename, dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { hostSchema } from './config.js';
import type { Host } from './rpc.js';

export function sameHost(h: Host, host: Host) {
  return (
    h.id === host.id ||
    h.target === host.target ||
    (host.vmid !== undefined && h.vmid === host.vmid && h.instance === host.instance)
  );
}

export const inventoryHost = hostSchema.safeExtend({
  disconnected: z.literal(true).optional(),
  expiresAt: z.number().int().positive().optional(),
});
// Only a trusted, local infrastructure inventory may register SSH destinations.
// Missing/partial inventories never remove existing connections or sessions.
export async function discoveredHosts(
  file: string | undefined,
  existing: Host[],
  instance?: string,
  detach?: (host: Host) => void,
): Promise<Host[]> {
  if (!file) return [];
  try {
    const candidates = z
        .array(inventoryHost)
        .max(500)
        .parse(JSON.parse(await readFile(file, 'utf8'))),
      known = [...existing],
      added: Host[] = [];
    for (const { disconnected, expiresAt, ...host } of candidates) {
      const scoped: Host = instance ? { ...host, instance } : host;
      if (disconnected || (expiresAt !== undefined && expiresAt <= Date.now())) {
        // A stale file, a name collision or a different queue cannot detach a live host.
        const id = basename(host.knownHosts ?? '').split('.')[0];
        if (
          instance &&
          host.pinOnly &&
          z.uuid().safeParse(id).success &&
          host.knownHosts === join(dirname(file), id + '.known_hosts') &&
          existing.some((h) => isDeepStrictEqual(h, scoped)) &&
          candidates.filter((h) => sameHost(h, host) || h.knownHosts === host.knownHosts).length ===
            1
        )
          detach?.(scoped);
        continue;
      }
      if (known.some((h) => sameHost(h, scoped))) continue;
      known.push(scoped);
      added.push(scoped);
    }
    return added;
  } catch {
    return [];
  }
}
