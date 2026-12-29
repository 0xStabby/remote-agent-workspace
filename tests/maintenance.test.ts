import { test, expect } from 'vitest';
import {
  mkdtempSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  readlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { maintenance } from '../infrastructure/bootstrap/maintenance.js';

test('guest maintenance stages exact releases, preserves credentials and rolls back only while inactive', () => {
  const home = mkdtempSync(join(tmpdir(), 'guest-cli-'));
  try {
    const root = join(home, '.codex/packages/standalone'),
      old = join(root, 'releases/original'),
      bin = join(home, '.local/bin');
    for (const path of [bin, join(old, 'bin')]) mkdirSync(path, { recursive: true });
    const script = (path: string, body: string) =>
      writeFileSync(path, '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o700 });
    script(join(old, 'bin/codex'), 'echo codex-cli 1.0.0');
    symlinkSync(old, join(root, 'current'));
    symlinkSync(join(root, 'current/bin/codex'), join(bin, 'codex'));
    const auth = join(home, '.codex/auth.json');
    writeFileSync(auth, 'unchanged');
    script(join(bin, 'hostname'), 'echo demo');
    script(join(bin, 'systemctl'), 'cat "$HOME/status"');
    script(
      join(bin, 'curl'),
      `while [ "$1" != "-o" ]; do shift; done
cat > "$2" <<'INSTALL'
set -eu
test "$CODEX_NON_INTERACTIVE" = 1
root="$HOME/.codex/packages/standalone"
mkdir -p "$root/releases/pkg/bin"
ln -s "$root/releases/pkg" "$root/current"
echo '#!/bin/sh' > "$root/releases/pkg/bin/codex"
echo "echo codex-cli $CODEX_RELEASE" >> "$root/releases/pkg/bin/codex"
chmod 700 "$root/releases/pkg/bin/codex"
INSTALL`,
    );
    const marker = join(home, 'id');
    writeFileSync(marker, 'fixture');
    const run = (...args: string[]) =>
      spawnSync('/bin/sh', ['-s', '--', 'fixture', 'demo', ...args], {
        env: { HOME: home, PATH: bin + ':/usr/bin:/bin' },
        input: maintenance
          .replace('/etc/raw-request', marker)
          .replace('/etc/raw-bootstrap-complete', marker),
        encoding: 'utf8',
      });
    const current = () => readlinkSync(join(root, 'current'));
    const inspect = () => run('inspect').stdout.trim();
    writeFileSync(join(home, 'status'), 'active');
    expect(run('inspect').status).not.toBe(0);
    writeFileSync(join(home, 'status'), 'inactive');
    const initial = inspect();
    expect(initial).toMatch(/^[a-f0-9]{64}$/);
    expect(run('agent-install', '2.0.0', 'stale').status).not.toBe(0);
    expect(run('agent-install', '2.0.0', initial).stdout).toBe('verified\n');
    const updated = current();
    expect(updated).not.toBe(old);
    expect(run('agent-rollback', '9.0.0', inspect()).status).not.toBe(0);
    expect(current()).toBe(updated);
    expect(run('agent-rollback', '1.0.0', inspect()).status).toBe(0);
    expect(current()).toBe(old);
    expect(run('agent-install', '1.0.0', inspect()).status).toBe(0);
    const repaired = current();
    expect(repaired).not.toBe(old);
    script(join(bin, 'curl'), 'exit 2');
    expect(run('agent-install', '2.0.0', inspect()).status).not.toBe(0);
    expect(current()).toBe(repaired);
    expect(readFileSync(auth, 'utf8')).toBe('unchanged');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
