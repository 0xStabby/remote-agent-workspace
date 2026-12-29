import type { Host } from '../rpc.js';
import type { AgentUpdate } from './types.js';
import { remote } from '../remote.js';
import { newer } from '../codex-updates.js';
import { z } from 'zod';
type Kind = 'claude' | 'hermes';
const gh = 'https://api.github.com/repos/NousResearch/hermes-agent/';
const version = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const cache = new Map<string, { expires: number; value: Promise<any> }>();
async function metadata(url: string) {
  const hit = cache.get(url);
  if (hit && Date.now() < hit.expires) return hit.value;
  const value = fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) }).then((r) => {
    if (!r.ok) throw Error('Release service unavailable');
    return r.json();
  });
  cache.set(url, { expires: Date.now() + 6 * 3600000, value });
  try {
    return await value;
  } catch (error) {
    cache.delete(url);
    throw error;
  }
}
export async function acpRelease(kind: Kind, installed: string) {
  if (kind === 'claude') {
    const latest = version.parse(
      (await metadata('https://registry.npmjs.org/@agentclientprotocol%2fclaude-agent-acp/latest'))
        .version,
    );
    return { latest, available: newer(latest, installed) };
  }
  const base = sha.parse(installed);
  const tag = z
    .string()
    .regex(/^v\d+\.\d+\.\d+$/)
    .parse((await metadata(gh + 'releases/latest')).tag_name);
  const latest = sha.parse((await metadata(gh + 'commits/' + tag)).sha);
  const status =
    latest === base
      ? 'identical'
      : (await metadata(gh + 'compare/' + base + '...' + latest + '?per_page=1')).status;
  if (!['ahead', 'identical', 'behind'].includes(status))
    throw Error('Cannot establish a newer Hermes release for this revision.');
  return { latest, available: status === 'ahead', tag };
}
export async function acpUpdate(
  h: Host,
  kind: Kind,
  { action, current, target }: Parameters<AgentUpdate>[1],
) {
  if (!h.acp || !h.roots.length || h.harness !== kind) throw Error('Unknown installation');
  const run = (step: string) =>
    remote(h, h.roots[0], { op: 'acpUpdate', kind, binary: h.acp, step, current, target });
  const { installed } = await run('check');
  if (!installed) throw Error('Externally managed installation. Update on the machine.');
  const release = await acpRelease(kind, installed);
  if (action === 'check') return { ...release, installed, standalone: true };
  if (target !== release.latest) throw Error('Release changed. Check again.');
  if (action === 'restart') {
    if (target !== installed) throw Error('Version changed.');
    return { installed };
  }
  if (current !== installed || !release.available)
    throw Error('Installation changed or no newer version available.');
  return run('install');
}
