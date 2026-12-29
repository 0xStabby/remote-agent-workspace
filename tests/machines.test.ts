import { test, expect } from 'vitest';
import Fastify from 'fastify';
import { readFileSync, statSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineRoutes } from '../server/machines.js';

test('existing installations only list hosts', async () => {
  const app = Fastify();
  machineRoutes(app, undefined, () => []);
  expect((await app.inject('/api/machines')).json()).toEqual({ enabled: false, requests: [] });
  expect((await app.inject({ method: 'POST', url: '/api/machines', payload: {} })).statusCode).toBe(
    403,
  );
  await app.close();
});
test('requests are constrained, persistent, and separate from operator status', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machines-'));
  const app = Fastify();
  machineRoutes(app, root, () => ['manager']);
  try {
    for (const dir of ['requests', 'status']) mkdirSync(join(root, dir));
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/machines', payload });
    const spec = { name: 'demo-dev', size: 'small' };
    for (const bad of [
      { name: '../bad' },
      { name: 'a-' },
      { size: 'huge' },
      { vmid: 123 },
      { command: 'x' },
    ])
      expect((await post({ ...spec, ...bad })).statusCode).toBe(400);
    expect((await post({ ...spec, name: 'manager' })).statusCode).toBe(409);
    const response = await post(spec);
    expect(response.statusCode).toBe(201);
    const job = response.json();
    expect(job.phase).toBe('queued');
    expect(JSON.parse(readFileSync(join(root, 'requests', job.id + '.json'), 'utf8'))).toEqual({
      ...spec,
      id: job.id,
      created: job.created,
    });
    expect(statSync(join(root, 'requests', job.id + '.json')).mode & 0o777).toBe(0o640);
    expect((await post(spec)).statusCode).toBe(409);
    writeFileSync(
      join(root, 'status', job.id + '.json'),
      JSON.stringify({ vmid: 220, phase: 'review', internal: 'hidden' }),
    );
    expect((await app.inject('/api/machines')).json().requests).toEqual([
      { ...job, vmid: 220, phase: 'review' },
    ]);
    writeFileSync(
      join(root, 'status', job.id + '.json'),
      JSON.stringify({ phase: 'enroll', step: 'connection', mobile: 'pending', key: 'secret' }),
    );
    expect((await app.inject('/api/machines')).json().requests).toEqual([
      { ...job, phase: 'enroll', step: 'connection', mobile: 'pending' },
    ]);
  } finally {
    await app.close();
    rmSync(root, { recursive: true });
  }
});

import { vi } from 'vitest';
test('custom Proxmox options and quoted regional Vultr prices are validated', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machines-'));
  const app = Fastify();
  machineRoutes(app, root, () => []);
  try {
    for (const dir of ['requests', 'status']) mkdirSync(join(root, dir));
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/machines', payload });
    const custom = {
      provider: 'proxmox',
      name: 'custom-dev',
      cores: 6,
      memory: 12,
      disk: 70,
      onBoot: false,
    };
    for (const bad of [
      { cores: 0 },
      { memory: 257 },
      { disk: 10 },
      { cores: 3.5 },
      { onBoot: 1 },
      { provider: 'other' },
      { vmid: 223 },
    ])
      expect((await post({ ...custom, ...bad })).statusCode).toBe(400);
    expect((await post(custom)).statusCode).toBe(201);
    const plan = {
      id: 'vc2-2c-4gb',
      vcpu_count: 2,
      ram: 4096,
      disk: 80,
      monthly_cost: 20,
      deploy_ondemand: true,
      locations: ['sao'],
      location_cost: { sao: { monthly_cost: 30 } },
    };
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(
        url.includes('/regions')
          ? { regions: [{ id: 'sao', country: 'BR', city: 'São Paulo' }] }
          : { plans: [plan] },
      ),
    );
    const cloud = {
      provider: 'vultr',
      region: 'sao',
      name: 'cloud-dev',
      plan: plan.id,
      monthly: 30,
    };
    const info = (await app.inject('/api/machines/vultr')).json();
    expect(info.regions[0].plans[0].monthly).toBe(30);
    expect((await post({ ...cloud, monthly: 20 })).statusCode).toBe(409);
    expect((await post({ ...cloud, region: 'sea' })).statusCode).toBe(409);
    expect((await post(cloud)).statusCode).toBe(201);
    const jobs = (await app.inject('/api/machines')).json().requests;
    expect(jobs).toHaveLength(2);
    for (const payload of [custom, cloud]) {
      const { id, created } = jobs.find((j: { name: string }) => j.name === payload.name);
      expect(JSON.parse(readFileSync(join(root, 'requests', id + '.json'), 'utf8'))).toEqual({
        ...payload,
        id,
        created,
      });
      writeFileSync(join(root, 'status', id + '.json'), '{');
    }
    expect(
      (await app.inject('/api/machines')).json().requests.map((j: { phase: string }) => j.phase),
    ).toEqual(['check', 'check']);
  } finally {
    vi.unstubAllGlobals();
    await app.close();
    rmSync(root, { recursive: true });
  }
});
