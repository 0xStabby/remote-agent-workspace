import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { queues } from '../server/providers.js';
import { machineRoutes } from '../server/machines.js';
import { sshRegistration } from '../server/ssh-registration.js';
import { configSchema } from '../server/config.js';
import type { Host } from '../server/rpc.js';
import { Store } from '../server/store.js';

test('two clusters keep request data separate and enforce instance boundaries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'queues-'));
  const app = Fastify();
  try {
    const instances = queues.parse(
      ['east', 'west'].map((id) => ({ id, label: id, provider: 'proxmox', queue: join(dir, id) })),
    );
    for (const i of instances)
      for (const sub of ['requests', 'status']) mkdirSync(join(i.queue, sub), { recursive: true });
    expect(
      queues.safeParse([
        ...instances,
        { ...instances[0], id: 'third', queue: instances[0].queue + '/.' },
      ]).success,
    ).toBe(false);
    machineRoutes(app, undefined, () => [], instances);
    const post = (extra: object) =>
      app.inject({
        method: 'POST',
        url: '/api/machines',
        payload: { name: 'demo', size: 'small', ...extra },
      });
    for (const invalid of [{}, { instance: 'missing' }, { instance: 'west', provider: 'vultr' }])
      expect((await post(invalid)).statusCode).toBe(403);
    expect((await app.inject('/api/machines/vultr')).statusCode).toBe(403);
    const res = await post({ instance: 'west' });
    expect(res.statusCode).toBe(201);
    expect(
      JSON.parse(readFileSync(join(dir, 'west', 'requests', res.json().id + '.json'), 'utf8')),
    ).not.toHaveProperty('instance');
    expect((await post({ instance: 'east' })).statusCode).toBe(409);
    const list = await app.inject('/api/machines');
    expect(list.body).not.toContain(dir);
    expect(list.json().requests[0].instance).toBe('west');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true });
  }
});

test('SSH only connects approved roots and agents after verification and restores them from config', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'registration-'));
  const store = new Store(dir);
  const app = Fastify(),
    restarted = Fastify();
  const h = {
    id: 'demo',
    name: 'Example',
    target: 'dev@example.org',
    identity: '/private/key',
    knownHosts: '/private/pins',
    codex: '/bin/codex',
    socket: '/run/agent',
    roots: ['/src', '/work'],
  };
  const config = { origin: 'http://localhost', dataDir: dir, hosts: [], sshCandidates: [h] };
  expect(configSchema.safeParse(config).success).toBe(true);
  expect(
    configSchema.safeParse({ ...config, sshCandidates: [{ ...h, knownHosts: undefined }] }).success,
  ).toBe(false);
  const hosts: Host[] = [];
  const probe = vi.fn(async () => {}).mockRejectedValueOnce(new Error('internal diagnostic'));
  try {
    const choices = sshRegistration(
      app,
      [h],
      store,
      () => hosts,
      (x) => hosts.push(x),
      probe,
    );
    machineRoutes(app, undefined, () => [], [], choices);
    const list = await app.inject('/api/machines');
    expect(list.body).not.toContain('/private');
    expect(list.json().enabled).toBe(false);
    const post = (extra: object) =>
      app.inject({
        method: 'POST',
        url: '/api/machines/ssh',
        payload: { id: 'demo', harness: 'codex', root: '/work', ...extra },
      });
    for (const bad of [
      { root: '/' },
      { target: 'dev@other' },
      { id: 'other' },
      { harness: 'unknown' },
    ])
      expect((await post(bad)).statusCode).toBeGreaterThanOrEqual(400);
    expect(probe).not.toHaveBeenCalled();
    expect((await post({})).statusCode).toBe(503);
    expect(hosts).toHaveLength(0);
    expect((await post({})).statusCode).toBe(201);
    expect(hosts).toEqual([{ ...h, roots: ['/work'] }]);
    expect(choices()).toEqual([]);
    expect((await post({})).statusCode).toBe(403);
    const restored: Host[] = [];
    sshRegistration(
      restarted,
      [h],
      store,
      () => restored,
      (x) => restored.push(x),
      probe,
    );
    expect(restored).toEqual(hosts);
  } finally {
    await app.close();
    await restarted.close();
    store.db.close();
    rmSync(dir, { recursive: true });
  }
});

test('external manager advertises both instances without changing its queue or pin namespace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'external-'));
  const app = Fastify();
  try {
    for (const d of ['status', 'requests']) mkdirSync(join(root, d));
    machineRoutes(app, root, () => []);
    const { providerBindings } = await import('../server/providers.js');
    expect(providerBindings(root).sources).toEqual([{ queue: root, instance: undefined }]);
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/machines', payload });
    const old = await post({ name: 'old-guest', size: 'small' });
    expect(old.statusCode).toBe(201);
    for (const instance of ['vultr', 'invalid'])
      expect((await post({ instance, name: 'wrong', size: 'small' })).statusCode).toBe(403);
    const result = await post({
      instance: 'proxmox',
      provider: 'proxmox',
      name: 'custom',
      cores: 2,
      memory: 4,
      disk: 40,
      onBoot: false,
    });
    expect(result.statusCode).toBe(201);
    const list = await app.inject('/api/machines');
    expect(list.body).not.toContain(root);
    expect(list.json().providers.map((p: { id: string }) => p.id)).toEqual(['proxmox', 'vultr']);
    expect(list.json().requests).toHaveLength(2);
    for (const job of list.json().requests) {
      expect(job.instance).toBe('proxmox');
      expect(
        JSON.parse(readFileSync(join(root, 'requests', job.id + '.json'), 'utf8')),
      ).not.toHaveProperty('instance');
    }
    const item = list.json().requests[0];
    writeFileSync(
      join(root, 'status', item.id + '.json'),
      JSON.stringify({ phase: 'ready', request: { id: item.id, name: 'different' } }),
    );
    expect((await app.inject('/api/machines')).json().requests[0].phase).toBe('check');
  } finally {
    await app.close();
    rmSync(root, { recursive: true });
  }
});
