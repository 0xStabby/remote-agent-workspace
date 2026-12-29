import { expect, test, vi } from 'vitest';
import { acpRelease } from '../server/adapters/acp-updates';
import { acpModels } from '../server/adapters/acp-models';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

test('ACP limits model selection to the advertised model field and supports older lists', () => {
  const configOptions = [
    { id: 'mode', category: 'mode', type: 'select', options: [] },
    {
      id: 'picker',
      category: 'model',
      type: 'select',
      currentValue: 'a',
      options: [{ options: [{ value: 'a', name: 'A' }] }],
    },
  ];
  expect(acpModels({ configOptions })?.list.map((m) => m.id)).toEqual(['a']);
  expect(
    acpModels({ models: { currentModelId: 'a', availableModels: [{ modelId: 'a', name: 'A' }] } })
      ?.current,
  ).toBe('a');
  expect(acpModels({ configOptions: configOptions.slice(0, 1) })).toBeUndefined();
});
test('ACP release checks compare semantic versions and Hermes ancestry', async () => {
  const mock = vi.fn(async (url: string) =>
    Response.json(
      url.includes('npmjs')
        ? { version: '1.9.0' }
        : url.endsWith('releases/latest')
          ? { tag_name: 'v1.1.0' }
          : url.includes('/commits/')
            ? { sha: 'a'.repeat(40) }
            : { status: url.includes('b'.repeat(40)) ? 'behind' : 'ahead' },
    ),
  );
  vi.stubGlobal('fetch', mock);
  try {
    expect((await acpRelease('claude', '1.10.0')).available).toBe(false);
    expect((await acpRelease('hermes', 'b'.repeat(40))).available).toBe(false);
    expect((await acpRelease('hermes', 'c'.repeat(40))).available).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
for (const kind of ['claude', 'hermes'])
  test(kind + ' stages a managed launcher, rejects stale installs and keeps rollback copy', () => {
    const home = mkdtempSync(join(tmpdir(), 'raw-acp-'));
    try {
      const base = home + '/.local/share/raw/' + kind;
      const binary = base + (kind === 'claude' ? '/launch' : '/source/.venv/bin/hermes');
      const current = kind === 'claude' ? '1.0.0' : 'a'.repeat(40),
        target = kind === 'claude' ? '2.0.0' : 'b'.repeat(40);
      function write(file: string, text: string) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text, { mode: 0o700 });
      }
      write(binary, 'original');
      write(base + '/.ready', '');
      write(base + '/.raw-commit', current);
      write(
        base + '/node_modules/@agentclientprotocol/claude-agent-acp/package.json',
        JSON.stringify({ version: current }),
      );
      write(
        home + '/npm',
        `#!/bin/sh
set -eu
mkdir -p node_modules/node-linux-x64/bin node_modules/@agentclientprotocol/claude-agent-acp node_modules/@anthropic-ai/claude-agent-sdk-linux-x64
echo '{"version":"2.0.0"}' >node_modules/@agentclientprotocol/claude-agent-acp/package.json
ln -s /bin/true node_modules/node-linux-x64/bin/node
ln -s /bin/true node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude`,
      );
      write(home + '/curl', '#!/bin/sh\nexit 0');
      write(home + '/tar', '#!/bin/sh\nexit 0');
      write(base + '/uv', '#!/bin/sh\nmkdir -p .venv/bin\nln -s /bin/true .venv/bin/hermes');
      const run = (step: string) =>
        JSON.parse(
          execFileSync('python3', ['server/remote.py'], {
            encoding: 'utf8',
            env: { HOME: home, PATH: home + ':/bin:/usr/bin' },
            input: JSON.stringify({
              op: 'acpUpdate',
              root: home,
              allowedRoots: [home],
              kind,
              binary,
              step,
              current,
              target,
            }),
          }),
        );
      expect(run('check').installed).toBe(current);
      expect(run('install').installed).toBe(target);
      expect(run('check').installed).toBe(target);
      expect(readFileSync(dirname(realpathSync(binary)) + '/previous', 'utf8')).toBe('original');
      expect(() => run('install')).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
