import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
test('operator setup creates separated directories and rejects unattended approval and account changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'raw-cli-'));
  try {
    const queue = join(dir, 'queue'),
      file = join(dir, 'account.json');
    mkdirSync(queue);
    chmodSync(queue, 0o2750);
    const config = {
      queue,
      instance: 'lab',
      provider: 'vultr',
      token: 'secret-test-token',
      publicKey: 'ssh-ed25519 AAAA',
      user: 'dev',
      source: '192.0.2.10',
      os: 2284,
      regions: ['yto'],
      plans: ['vc2-2c-4gb'],
    };
    writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
    function run(...args: string[]) {
      const res = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'infrastructure/manager/cli.ts', file, ...args],
        { env: { ...process.env, HOME: dir }, encoding: 'utf8' },
      );
      expect(res.stdout + res.stderr).not.toContain(config.token);
      return res;
    }
    expect(run('setup').status).toBe(0);
    expect(run('setup').status).not.toBe(0);
    expect(statSync(join(queue, 'status')).mode & 0o7777).toBe(0o2750);
    expect(statSync(join(queue, 'requests')).mode & 0o7777).toBe(0o2770);
    const id = randomUUID();
    writeFileSync(
      join(queue, 'requests', id + '.json'),
      JSON.stringify({
        id,
        created: 1,
        name: 'demo',
        provider: 'vultr',
        region: 'yto',
        plan: 'vc2-2c-4gb',
        monthly: 20,
      }),
    );
    expect(JSON.parse(run('list').stdout).pending).toEqual([id]);
    expect(run('approve', id).stderr).toContain('Interactive manager approval required');
    expect(run('decline', id).status).toBe(0);
    expect(JSON.parse(readFileSync(join(queue, 'status', id + '.json'), 'utf8'))).toEqual({
      phase: 'declined',
    });
    writeFileSync(file, JSON.stringify({ ...config, instance: 'other' }));
    expect(run('list').status).not.toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('standalone Proxmox operator publishes a bounded catalogue and rejects stale requests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'raw-options-'));
  const { default: Fastify } = await import('fastify');
  const { machineRoutes } = await import('../server/machines.js');
  const app = Fastify();
  try {
    const queue = join(dir, 'queue'),
      file = join(dir, 'account.json');
    mkdirSync(queue);
    chmodSync(queue, 0o2750);
    const placement = {
      node: 'lab',
      storage: 'pool',
      snippets: 'local',
      image: 'local:iso/linux.img',
      bridge: 'vmbr1',
      dns: ['192.0.2.1'],
    };
    const config = {
      ...placement,
      queue,
      provider: 'proxmox',
      instance: 'lab',
      endpoint: 'https://lab.example.org',
      token: 'private-example',
      user: 'dev',
      publicKey: 'ssh-ed25519 AAAA',
      slots: { example: { vmid: 123, address: 'dhcp' } },
      layouts: [{ ...placement, id: 'web', label: 'Web', template: 'web', minimum: 4 }],
    };
    const run = (command: string) => {
      writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'infrastructure/manager/cli.ts', file, command],
        { env: { ...process.env, HOME: dir }, encoding: 'utf8' },
      );
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    run('setup');
    const { revision } = run('publish-options');
    const path = join(queue, 'status', 'proxmox-options.json');
    expect(statSync(path).mode & 0o777).toBe(0o640);
    machineRoutes(app, undefined, () => [], [
      { provider: 'proxmox', queue, id: 'lab', label: 'Lab' },
    ]);
    const listing = await app.inject('/api/machines');
    expect(listing.json().providers[0].proxmox.revision).toBe(revision);
    for (const hidden of [config.token, config.publicKey, config.endpoint, dir])
      expect(listing.body).not.toContain(hidden);
    const post = (patch: object) =>
      app.inject({
        method: 'POST',
        url: '/api/machines',
        payload: {
          name: 'example',
          instance: 'lab',
          provider: 'proxmox',
          memory: 8,
          cores: 2,
          disk: 40,
          onBoot: true,
          layout: 'web',
          revision,
          ...patch,
        },
      });
    for (const patch of [
      { layout: 'other' },
      { name: 'unreserved' },
      { revision: '0'.repeat(64) },
      { memory: 2 },
    ])
      expect((await post(patch)).statusCode).toBe(409);
    expect((await post({ setup: 'untrusted' })).statusCode).toBe(400);
    config.layouts[0].bridge = 'vmbr3';
    const second = run('publish-options');
    expect((await post({})).statusCode).toBe(409);
    expect((await post({ revision: second.revision })).statusCode).toBe(201);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
