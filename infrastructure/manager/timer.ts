import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export type Timer = {
  revision?: string;
  arm: (id: string, revision: string, stopAt: number) => void;
  cancel: (revision: string) => void;
};
const unit = (revision: string) => 'raw-shutdown-' + z.uuid().parse(revision);
export function shutdownTimer(
  file: string,
  revision?: string,
  invoke = (command: string, args: string[]) =>
    spawnSync(command, args, { timeout: 15000, stdio: 'ignore' }).status,
): Timer {
  return {
    revision,
    arm(id, key, stopAt) {
      const source = import.meta.url.endsWith('.ts');
      const cli = fileURLToPath(new URL(source ? './cli.ts' : './cli.js', import.meta.url));
      const args = [
        process.execPath,
        ...(source ? ['--import', createRequire(import.meta.url).resolve('tsx')] : []),
        cli,
        resolve(file),
        'power-run',
        z.uuid().parse(id),
        z.uuid().parse(key),
      ];
      if (args.some((arg) => /[%$\r\n]/.test(arg))) throw Error('Unsupported timer path');
      const calendar = new Date(stopAt).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
      if (
        invoke('/usr/bin/systemd-run', [
          '--user',
          '--quiet',
          '--collect',
          '--unit=' + unit(key),
          '--on-calendar=' + calendar,
          '--timer-property=AccuracySec=1s',
          '--',
          ...args,
        ]) !== 0
      )
        throw Error('Could not create user timer. Check systemd and review again');
    },
    cancel(key) {
      invoke('/usr/bin/systemctl', ['--user', 'stop', unit(key) + '.timer']);
    },
  };
}
