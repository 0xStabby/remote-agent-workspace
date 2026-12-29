import Fastify from 'fastify';
import { test, expect, vi } from 'vitest';
import { resourceRoutes } from '../server/resources.js';
import { spawnSync } from 'node:child_process';
const host = {
  id: 'demo',
  name: 'Demo',
  target: 'demo.invalid',
  roots: ['/tmp'],
  socket: '/example',
  codex: 'codex',
};
const request = {
  method: 'POST' as const,
  url: '/api/machines/resources',
  payload: { host: 'demo' },
};
test.runIf(process.platform === 'linux')(
  'host sampling uses the configured root, shares overlapping work and hides paths',
  async () => {
    const sample = vi.fn(async () => {
      const run = spawnSync('python3', ['server/remote.py'], {
        input: JSON.stringify({ op: 'resources', root: '/tmp', allowedRoots: ['/tmp'] }),
        encoding: 'utf8',
      });
      expect(run.status).toBe(0);
      return JSON.parse(run.stdout);
    });
    const app = Fastify();
    try {
      resourceRoutes(app, (id) => (id === host.id ? host : undefined), sample);
      expect(
        (await app.inject({ ...request, payload: { host: 'demo', root: '/' } })).statusCode,
      ).toBe(400);
      expect((await app.inject({ ...request, payload: { host: 'unknown' } })).statusCode).toBe(404);
      const [a, b] = await Promise.all([app.inject(request), app.inject(request)]);
      expect(a.statusCode).toBe(200);
      expect(a.body).toBe(b.body);
      expect(a.headers['cache-control']).toBe('no-store');
      expect(a.body).not.toContain('/tmp');
      expect(a.json().disk.total).toBeGreaterThan(0);
      expect(a.json().memory.available).toBeGreaterThan(0);
      expect(sample).toHaveBeenCalledExactlyOnceWith(host, '/tmp', { op: 'resources' });
    } finally {
      await app.close();
    }
  },
);
test('host replacement invalidates cached data and failed samples never leak diagnostics', async () => {
  const app = Fastify();
  try {
    let current = host;
    const capacity = { total: 1, available: 1 };
    const value = {
      os: 'Linux',
      uptime: 1,
      cpus: 2,
      cpu: 32,
      memory: capacity,
      swap: capacity,
      disk: capacity,
    };
    const run = vi
      .fn()
      .mockResolvedValueOnce(value)
      .mockResolvedValueOnce({ ...value, cpu: 101 })
      .mockRejectedValueOnce(new Error('private SSH error'));
    resourceRoutes(app, () => current, run);
    expect((await app.inject(request)).statusCode).toBe(200);
    for (let i = 0; i < 2; i++) {
      current = { ...host };
      const r = await app.inject(request);
      expect(r.statusCode).toBe(503);
      expect(r.body).not.toContain('private');
    }
  } finally {
    await app.close();
  }
});
