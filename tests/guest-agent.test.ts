import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { harnesses } from '../server/adapters/index.js';

// Optional end-to-end local protocol check. Only SSH transport is substituted.
// Never load an operator login, send a turn, or use the running workspace daemon.
test.runIf(process.env.RAW_TEST_CODEX === '1')(
  'fresh Codex socket, session creation and reconnect',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'raw-agent-'));
    const home = join(dir, '.codex'),
      project = join(dir, 'Repos', 'sample');
    mkdirSync(project, { recursive: true });
    mkdirSync(home);
    const socket = join(home, 'app-server-control', 'app-server-control.sock');
    const path = dir + ':' + process.env.PATH;
    writeFileSync(
      join(dir, 'ssh'),
      '#!/bin/sh\nexec codex app-server proxy --sock "$CODEX_HOME/app-server-control/app-server-control.sock"\n',
      { mode: 0o700 },
    );
    const env = { HOME: dir, PATH: path, CODEX_HOME: home };
    const daemon = spawn('codex', ['app-server', '--listen', 'unix://'], {
      cwd: dir,
      env,
      stdio: 'ignore',
    });
    const exit = once(daemon, 'exit');
    try {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      await vi.waitFor(
        () => expect(statSync(socket, { throwIfNoEntry: false })?.isSocket()).toBe(true),
        { timeout: 6000 },
      );
      const host = {
        id: 'example',
        name: 'Example',
        target: 'dev@example.invalid',
        roots: [project],
        codex: 'codex',
        socket,
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        const client = harnesses.get('codex').create(host);
        try {
          await client.connect();
          expect(client.state).toBe('online');
          if (!attempt) {
            const result = await client.request('createSession', {
              cwd: project,
              permissionMode: 'workspace',
              ephemeral: true,
            });
            expect(result.thread.id).toBeTruthy();
            expect(result.thread.cwd).toBe(project);
          } else
            expect((await client.request('listSessions', { limit: 1 })).data).toBeInstanceOf(Array);
        } finally {
          client.close();
        }
      }
    } finally {
      vi.unstubAllEnvs();
      daemon.kill();
      const kill = setTimeout(() => daemon.kill('SIGKILL'), 2000);
      await exit.finally(() => clearTimeout(kill));
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);
