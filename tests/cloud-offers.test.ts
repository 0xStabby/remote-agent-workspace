import { manager } from '../infrastructure/manager/operations.js';
import { test, expect, vi, afterEach } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineRoutes } from '../server/machines.js';
import { accountSchema, providerDriver } from '../infrastructure/providers/index.js';
import { publishOffers, endpoints } from '../infrastructure/providers/offers.js';
import { inspectCreatePlan } from '../infrastructure/terraform/review.js';
import { powerTarget } from '../infrastructure/providers/power.js';

afterEach(() => vi.unstubAllGlobals());
for (const provider of ['hcloud', 'digitalocean'] as const) {
  const h = provider === 'hcloud';
  const region = h ? 'fsn1' : 'nyc3',
    plan = h ? 'cx23' : 's-1vcpu-2gb';
  function setup() {
    const c = accountSchema.parse({
      instance: 'lab',
      queue: '/srv/raw',
      token: 'private-example',
      user: 'dev',
      publicKey: 'ssh-ed25519 AAAA',
      source: '192.0.2.1',
      keyId: 12345,
      provider,
      options: [{ region, plan }],
    });
    if (c.provider !== provider) throw Error();
    const key = { id: 12345, public_key: c.publicKey + ' lab' };
    const fixture = { changed: false, available: true };
    const get = vi.fn(async (url: string, opts: RequestInit) => {
      expect(opts.redirect).toBe('error');
      expect(opts.headers).toEqual({ Authorization: 'Bearer ' + c.token });
      const rates = (net: string) => [
        { location: region, price_hourly: { net: '0.001' }, price_monthly: { net } },
      ];
      const routes: Record<string, unknown> = {
        [h ? 'ssh_keys/12345' : 'account/keys/12345']: { ssh_key: key },
        'server_types?per_page=50': {
          server_types: [
            {
              name: plan,
              architecture: 'x86',
              locations: [{ name: region, available: fixture.available }],
              cores: 2,
              memory: 4,
              disk: 40,
              prices: rates('5'),
            },
          ],
        },
        pricing: {
          pricing: {
            currency: 'EUR',
            primary_ips: [{ type: 'ipv4', prices: rates(fixture.changed ? '2' : '1') }],
          },
        },
        'images?type=system&name=ubuntu-24.04': {
          images: [{ id: 42, name: 'ubuntu-24.04', status: 'available', architecture: 'x86' }],
        },
        'sizes?per_page=200': {
          sizes: [
            {
              slug: plan,
              available: fixture.available,
              regions: [region],
              memory: 2048,
              vcpus: 1,
              disk: 40,
              price_monthly: fixture.changed ? 7 : 6,
              price_hourly: 0.01,
            },
          ],
        },
        'images/ubuntu-24-04-x64': {
          image: {
            id: 42,
            slug: 'ubuntu-24-04-x64',
            status: 'available',
            regions: [region],
            min_disk_size: 20,
          },
        },
      };
      expect(url.startsWith(endpoints[provider])).toBe(true);
      return Response.json(routes[url.slice(endpoints[provider].length)]);
    });
    vi.stubGlobal('fetch', get);
    return { c, get, key, fixture };
  }
  const meta = { id: '11111111-1111-4111-8111-111111111111', created: 100, name: 'example' };
  test(
    provider +
      ' rechecks offers and key, keeps recovery offline and refuses unrelated lifecycle calls',
    async () => {
      const { c, get, key, fixture } = setup();
      const published = await publishOffers(c);
      expect(JSON.stringify(published)).not.toContain(c.token);
      const job = { ...meta, ...published.offers[0] };
      expect(job.monthly).toBe(6);
      const d = providerDriver(c);
      const first = await d.define(job, 'plan');
      expect((await d.define(job, 'approve')).quote).toBe(first.quote);
      expect(
        d.verifyOutput(job, { resource_id: { value: 123 }, addresses: { value: [['192.0.2.3']] } }),
      ).toMatchObject({ resourceId: '123', address: '192.0.2.3' });
      fixture.changed = true;
      await expect(d.define(job, 'approve')).rejects.toThrow(/changed/);
      fixture.available = false;
      await expect(d.define(job, 'plan')).rejects.toThrow(/Unavailable/);
      key.public_key = 'ssh-ed25519 different';
      await expect(d.define(job, 'approve')).rejects.toThrow(/key mismatch/);
      get.mockClear();
      expect((await d.define(job, 'recover')).files).toEqual(first.files);
      await expect(
        powerTarget(c, { request: job, phase: 'ready', allocations: [] }, {}),
      ).rejects.toThrow(/unavailable/);
      expect(get).not.toHaveBeenCalled();
    },
  );
  test(
    provider + ' rejects stale or edited offers at submission and preserves the original status',
    async () => {
      const { c } = setup(),
        data = await publishOffers(c);
      const queue = mkdtempSync(join(tmpdir(), 'offers-')),
        app = Fastify();
      try {
        for (const dir of ['requests', 'status']) mkdirSync(join(queue, dir));
        const save = () =>
          writeFileSync(join(queue, 'status', 'offers.json'), JSON.stringify(data));
        save();
        machineRoutes(app, undefined, () => [], [{ queue, id: 'lab', provider, label: 'Test' }]);
        const post = (updates: object) =>
          app.inject({
            method: 'POST',
            url: '/api/machines',
            payload: { ...data.offers[0], instance: 'lab', name: 'example', ...updates },
          });
        expect((await app.inject('/api/machines')).json().providers[0].catalogue).toEqual(data);
        expect((await post({ monthly: 1 })).statusCode).toBe(409);
        expect((await post({ token: 'x' })).statusCode).toBe(400);
        expect((await post({})).statusCode).toBeLessThan(300);
        data.checked -= 900001;
        save();
        expect((await post({ name: 'another' })).statusCode).toBe(409);
        const listed = (await app.inject('/api/machines')).json();
        expect(listed.providers[0].catalogue).toBeUndefined();
        expect(listed.requests[0]).toMatchObject({ ...data.offers[0], phase: 'queued' });
        const { id } = listed.requests[0];
        const service = manager(join(queue, 'data'), { ...c, queue }, providerDriver(c), () => ({
          prepare: () => [provider],
          inputs: () => ({ plan: Buffer.from('plan'), state: null }),
          inspect: () => [],
          apply: vi.fn(),
          reconcile: vi.fn(),
          output: () => ({ resource_id: { value: 123 }, addresses: { value: [['192.0.2.20']] } }),
        }));
        const review = await service.execute('plan', id);
        if (!('digest' in review)) throw Error();
        await service.execute('approve', id, review.digest);
        await service.register(
          id,
          async (_dir, guest, progress) => {
            expect(guest.inventory).toEqual({ resourceId: '123', address: '192.0.2.20' });
            progress('registered');
            return 'ready';
          },
          true,
        );
        const ready = (await app.inject('/api/machines')).json().requests[0];
        expect(ready).toMatchObject({ provider, phase: 'ready', mobile: 'pending' });
        expect(ready.power).toBeUndefined();
      } finally {
        await app.close();
        rmSync(queue, { recursive: true, force: true });
      }
    },
  );
  test.runIf(process.env.RAW_PROVIDER_FIXTURES)(
    provider + ' validates Terraform mock changes and rejects firewall widening',
    async () => {
      const { c } = setup(),
        job = { ...meta, ...(await publishOffers(c)).offers[0] };
      const d = await providerDriver(c).define(job, 'plan');
      const events = readFileSync(
        join(process.env.RAW_PROVIDER_FIXTURES!, provider + '-test'),
        'utf8',
      )
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const changes = events.find((e) => e.test_plan).test_plan.resource_changes;
      const plan = {
        resource_changes: changes,
        applyable: true,
        complete: true,
        errored: false,
        format_version: '1.2',
        terraform_version: '1.15.6',
      };
      const host = changes.find((x: { type: string }) => /server|droplet/.test(x.type));
      host.change.after.user_data = JSON.parse(d.files['terraform.tfvars.json']).guest.cloud_init;
      expect(inspectCreatePlan(plan, d.expected)).toHaveLength(h ? 2 : 3);
      expect(() =>
        inspectCreatePlan(
          JSON.parse(JSON.stringify(plan).replace('192.0.2.1/32', '0.0.0.0/0')),
          d.expected,
        ),
      ).toThrow();
    },
  );
}
