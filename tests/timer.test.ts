import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { shutdownTimer } from '../infrastructure/manager/timer.js';

test('one-shot timer uses an absolute UTC calendar and binds only the selected manager revision', () => {
  const key = randomUUID(),
    id = randomUUID();
  const invoke = vi.fn((_cmd: string, _args: string[]) => 0);
  const timer = shutdownTimer('/config/example.json', undefined, invoke);
  timer.arm(id, key, Date.UTC(2030, 11, 31, 23, 59));
  const [cmd, args] = invoke.mock.calls[0];
  expect(cmd).toBe('/usr/bin/systemd-run');
  expect(args.slice(0, 7)).toEqual([
    '--user',
    '--quiet',
    '--collect',
    '--unit=raw-shutdown-' + key,
    '--on-calendar=2030-12-31 23:59:00 UTC',
    '--timer-property=AccuracySec=1s',
    '--',
  ]);
  expect(args.slice(-4)).toEqual(['/config/example.json', 'power-run', id, key]);
  expect(args.at(-5)).toMatch(/\/manager\/cli\.(ts|js)$/);
  timer.cancel(key);
  expect(invoke).toHaveBeenLastCalledWith('/usr/bin/systemctl', [
    '--user',
    'stop',
    'raw-shutdown-' + key + '.timer',
  ]);
  invoke.mockReturnValueOnce(1);
  expect(() => timer.arm(id, key, Date.now())).toThrow(/user timer/);
  expect(() => shutdownTimer('/tmp/$variable', undefined, invoke).arm(id, key, Date.now())).toThrow(
    /path/,
  );
  expect(invoke).toHaveBeenCalledTimes(3);
});
