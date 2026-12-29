import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { quote, sshArgs } from '../../server/rpc.js';
import { powerPath } from '../../server/power.js';
import type { Configuration } from '../providers/index.js';
import { locked } from './storage.js';
import { managedGuest } from './work.js';
import type { Prompt } from './power.js';
import { maintenance } from '../bootstrap/maintenance.js';

export async function maintain(
  root: string,
  c: Configuration,
  key: string,
  mode: 'agent-install' | 'agent-rollback',
  release: string,
  confirm: Prompt,
  unchanged: () => boolean,
) {
  const id = z.uuid().parse(key);
  const version = z
    .string()
    .regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/)
    .parse(release);
  return locked(root, async () => {
    function target() {
      const { identity, entry, host, manager } = managedGuest(root, c, id);
      if (
        !unchanged() ||
        entry.phase !== 'disconnected' ||
        !host.disconnected ||
        host.harness !== 'codex' ||
        existsSync(join(root, id, 'power.json')) ||
        existsSync(powerPath(c.queue, id))
      )
        throw Error('Disconnect the managed Codex guest first');
      return { name: entry.request.name, resource: identity.resource, pin: identity.pin, manager };
    }
    const current = target();
    function run(args: string[]) {
      const command = ['sh', '-s', '--', id, current.name, ...args].map(quote).join(' ');
      const result = spawnSync('ssh', [...sshArgs(current.manager), command], {
        input: maintenance,
        encoding: 'utf8',
        timeout: 600000,
        maxBuffer: 1024 * 1024,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      if (result.status !== 0 || result.error)
        throw Error('Check guest service and installed release before taking further action');
      return result.stdout.trim();
    }
    const selected = z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(run(['inspect']));
    const expires = Date.now() + 900000;
    await confirm(
      [
        'Change the Codex release on this disconnected guest. Confirm all agent work is stopped and recovery copies are available. Verify login and re-enroll afterwards.',
        current.manager.target,
        current.resource,
        id,
        selected,
      ].join('\n'),
      [mode, c.instance, current.name, version, id].join(' '),
    );
    if (Date.now() >= expires || JSON.stringify(target()) !== JSON.stringify(current))
      throw Error('Guest or approval changed');
    if (run([mode, version, selected]) !== 'verified')
      throw Error('Inspect the guest release before retrying');
    return {
      id,
      version,
      phase: 'disconnected',
      verification: 'Re-enroll and check remote access',
    };
  });
}
