import type { AgentUpdate } from './adapters/types.js';
import { z } from 'zod';
import type { HarnessConnection } from './adapters/types.js';
import { remote } from './remote.js';

const version = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/);
export function newer(candidate: string, current: string) {
  const a = version.parse(candidate).split('.').map(Number),
    b = version.parse(current).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
let release: Promise<string> | undefined,
  expires = 0;
function stable() {
  if (!release || Date.now() >= expires) {
    expires = Date.now() + 6 * 3600000;
    release = (async () => {
      const r = await fetch('https://releases.openai.com/codex/channels/latest', {
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      if (!r.ok) throw Error();
      const tag = z
        .object({ tag_name: z.string().regex(/^rust-v\d+\.\d+\.\d+$/) })
        .parse(await r.json());
      return version.parse(tag.tag_name.slice(6));
    })().catch(() => {
      expires = Date.now() + 60000;
      throw Error('Could not check the Codex stable channel.');
    });
  }
  return release;
}

export async function assertIdle(c: HarnessConnection) {
  const epoch = c.epoch;
  const { data, nextCursor } = await c.request('loadedSessions', {});
  if (!Array.isArray(data) || nextCursor) throw Error('Could not verify all loaded conversations.');
  for (let i = 0; i < data.length; i += 8) {
    await Promise.all(
      data.slice(i, i + 8).map(async (threadId: string) => {
        const { thread } = await c.request('readSession', { threadId, includeTurns: false });
        if (!['idle', 'notLoaded'].includes(thread?.status?.type))
          throw Error('Wait for all conversations on this machine to finish before restarting.');
      }),
    );
  }
  if (c.requests.size || c.epoch !== epoch || c.state !== 'online')
    throw Error('Resolve pending requests and reconnect before restarting.');
}
export const codexUpdate: AgentUpdate = async (c, { action, target, current }) => {
  const h = c.host;
  if ((h.harness && h.harness !== 'codex') || !h.codex || !h.roots.length || h.proxySudo)
    throw Error('Not a standalone Codex connection.');
  const run = (step: string) =>
    remote(h, h.roots[0], {
      op: 'codexUpdate',
      binary: h.codex,
      socket: h.socket,
      step,
      target,
      current,
    });
  const latest = await stable();
  if (action === 'check') {
    const info = await run('check');
    return { ...info, latest, available: newer(latest, info.installed) };
  }
  if (!current || target !== latest) throw Error('Release changed. Check for updates again.');
  if (action === 'install' && !newer(latest, current))
    throw Error('Only newer stable releases can be installed.');
  if (action === 'restart') await assertIdle(c);
  return run(action);
};
