import { afterEach, expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { costs } from '../infrastructure/providers/vultr/costs.js';
const id = randomUUID();
const request = {
  provider: 'vultr' as const,
  name: 'demo',
  id: randomUUID(),
  plan: 'vc2-2c-4gb',
  region: 'yto',
  monthly: 10,
  created: 1,
};
const machine = {
  request,
  inventory: { resourceId: id },
  review: { quote: JSON.stringify({ backup: 2, protection: 0, total: 12 }) },
};
afterEach(() => vi.unstubAllGlobals());
test('account billing stays separate from managed list rates, and credentials never follow public lookups', async () => {
  const guest = {
    id,
    region: 'yto',
    plan: request.plan,
    label: 'demo',
    default_password: 'private',
  };
  const mock = vi.fn(async (url: string, _init: RequestInit) => {
    const path = new URL(url).pathname.slice(4);
    let data;
    if (path === 'account') data = { account: { pending_charges: 37, email: 'private' } };
    else if (path === 'billing/invoices')
      data = {
        billing_invoices: [
          { id: 1, date: '2026-06-01T00:00:00Z', amount: 46, description: 'private' },
        ],
        meta: { total: 103 },
      };
    else if (path === 'instances/' + id) data = { instance: guest };
    else if (path === 'regions')
      data = { regions: [{ id: 'yto', city: 'Toronto', country: 'CA' }] };
    else if (path === 'plans')
      data = {
        plans: [
          {
            id: request.plan,
            vcpu_count: 2,
            disk: 80,
            ram: 4096,
            locations: ['yto'],
            monthly_cost: 11,
            location_cost: { yto: { monthly_cost: 15 } },
            deploy_ondemand: true,
          },
        ],
      };
    else if (url.includes('automatic-backups'))
      return new Response(
        '<meta name="description" content="Enabling Automatic Backups adds 20% to a Vultr instance&#x27;s base hourly or monthly price, prorated by uptime.">',
      );
    else throw Error('Unexpected provider endpoint');
    return Response.json(data);
  });
  vi.stubGlobal('fetch', mock);
  const report = await costs('private', [machine]);
  expect(report.account).toMatchObject({
    pendingCharges: 37,
    issuedInvoices: [{ amount: 46 }],
    moreInvoices: true,
  });
  expect(report.managed).toMatchObject({
    estimatedMonthly: 18,
    estimates: [{ approvedMonthly: 12, baseMonthly: 15, backupMonthly: 3 }],
  });
  expect(JSON.stringify(report)).not.toContain('private');
  for (const [url, init] of mock.mock.calls) {
    const privateApi = /^https:\/\/api.vultr.com\/v2\/(account|billing|instances)/.test(url);
    expect(new Headers(init.headers).get('Authorization')).toBe(
      privateApi ? 'Bearer private' : null,
    );
    expect(init.redirect).toBe('error');
  }
  guest.label = 'reassigned';
  expect((await costs('private', [machine])).managed.estimatedMonthly).toBeNull();
});
test('unavailable billing, missing rates and uncertain machine records are never counted as zero', async () => {
  vi.stubGlobal('fetch', async () => new Response('denied', { status: 403 }));
  const report = await costs('test', [machine]);
  expect(report.account.issuedInvoices).toBeNull();
  expect(report.account.pendingCharges).toBeNull();
  expect(report.managed.estimatedMonthly).toBeNull();
  expect(report.managed.estimates[0].estimatedMonthly).toBeNull();
});
