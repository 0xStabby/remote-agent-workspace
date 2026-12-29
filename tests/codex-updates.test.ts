import { expect, test, vi } from 'vitest';
import { assertIdle, newer } from '../server/codex-updates';
import type { HarnessConnection } from '../server/adapters/types';
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  rmSync,
  readlinkSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

test('stable versions compare numerically and reject malformed targets', () => {
  expect(newer('0.180.0', '0.99.9')).toBe(true);
  expect(newer('0.180.0', '0.180.0')).toBe(false);
  expect(newer('0.180.0', '1.0.0')).toBe(false);
  expect(() => newer('0.180.0-beta', '0.171.0')).toThrow();
});
test('restart fails closed on active work, partial loaded lists and approvals', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ data: ['a'] })
    .mockResolvedValueOnce({ thread: { status: { type: 'active' } } })
    .mockResolvedValueOnce({ data: [], nextCursor: 'more' })
    .mockResolvedValue({ data: [] });
  const requests = new Map();
  const c = { state: 'online', epoch: 1, requests, request } as unknown as HarnessConnection;
  await expect(assertIdle(c)).rejects.toThrow(/finish/);
  await expect(assertIdle(c)).rejects.toThrow(/verify/);
  requests.set('approval', {});
  await expect(assertIdle(c)).rejects.toThrow(/pending/);
  requests.clear();
  await assertIdle(c);
});
test('standalone updates stage the exact version and preserve the previous release without restarting', () => {
  const home = mkdtempSync(join(tmpdir(), 'raw-cli-test-'));
  try {
    const root = home + '/.codex/packages/standalone',
      binary = home + '/.local/bin/codex';
    const script = (path: string, text: string) =>
      writeFileSync(path, '#!/bin/sh\nset -eu\n' + text, { mode: 0o755 });
    mkdirSync(root + '/releases/old/bin', { recursive: true });
    mkdirSync(home + '/.local/bin', { recursive: true });
    script(root + '/releases/old/bin/codex', 'echo codex-cli 1.0.0');
    symlinkSync(root + '/releases/old', root + '/current');
    symlinkSync(root + '/current/bin/codex', binary);
    script(home + '/systemctl', 'echo 0');
    script(
      home + '/curl',
      `for x do dest=$x; done
cat > "$dest" <<'END'
set -eu
base="$HOME/.codex/packages/standalone"
mkdir -p "$base/releases/new/bin"
ln -s "$base/releases/new" "$base/current"
printf '#!/bin/sh\\necho codex-cli %s\\n' "$CODEX_RELEASE" > "$base/releases/new/bin/codex"
chmod +x "$base/releases/new/bin/codex"
END`,
    );
    const run = (step: string) =>
      JSON.parse(
        execFileSync('python3', ['server/remote.py'], {
          encoding: 'utf8',
          env: { HOME: home, PATH: home + ':/usr/bin:/bin' },
          input: JSON.stringify({
            op: 'codexUpdate',
            step,
            root: home,
            allowedRoots: [home],
            binary,
            current: '1.0.0',
            target: '2.0.0',
          }),
        }),
      );
    expect(run('check').installed).toBe('1.0.0');
    expect(run('install').installed).toBe('2.0.0');
    expect(run('check').installed).toBe('2.0.0');
    expect(readlinkSync(root + '/raw-previous')).toBe(root + '/releases/old');
    expect(existsSync(root + '/releases/old/bin/codex')).toBe(true);
    expect(() => run('restart')).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
