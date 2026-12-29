import { z } from 'zod';
import type { Request } from '../../manager/operations.js';
import { catalogue } from '../../../server/vultr-catalogue.js';
import { verifyFees } from './quote.js';

const base = 'https://api.vultr.com/v2/';
const amount = z.number().finite();
const invoice = z.object({
  id: z.number().int().positive(),
  date: z.iso.datetime({ offset: true }),
  amount,
});
const account = z.object({ account: z.object({ pending_charges: amount }) });
const invoices = z.object({
  billing_invoices: z.array(invoice),
  meta: z.object({ total: z.number().int().nonnegative() }),
});
const resource = z.object({
  instance: z.object({ id: z.uuid(), plan: z.string(), region: z.string(), label: z.string() }),
});
const original = z.object({
  backup: amount.nonnegative(),
  protection: amount.nonnegative(),
  total: amount.positive(),
});
type Managed = {
  request: Request;
  inventory?: { resourceId: string };
  review?: { quote?: string };
};
async function get(path: string, token?: string) {
  const response = await fetch(base + path, {
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  });
  if (!response.ok) throw Error('Provider report unavailable');
  return response.json();
}
async function publicRates() {
  const [regions, plans] = await Promise.all([
    get('regions?per_page=500'),
    get('plans?per_page=500'),
  ]);
  return catalogue(regions, plans);
}
const rounded = (n: number) => Math.round(n * 100) / 100;
// Invoice records cover the entire provider account. Never attribute them by label or description.
export async function costs(token: string, jobs: Managed[]) {
  if (!token) throw Error('Missing account token');
  const machines = jobs.filter(
    (j) => j.inventory && 'provider' in j.request && j.request.provider === 'vultr',
  );
  const [pending, billed, rates] = await Promise.all([
    get('account', token)
      .then((raw) => account.parse(raw).account.pending_charges)
      .catch(() => null),
    get('billing/invoices?per_page=100', token)
      .then((raw) => invoices.parse(raw))
      .catch(() => null),
    machines.length ? publicRates().catch(() => null) : null,
  ]);
  const sources = new Set<string>([base + 'account', base + 'billing/invoices']);
  const estimates = [];
  const seen = new Set<string>();
  const fees = new Map<string, ReturnType<typeof verifyFees>>();
  for (const { request, inventory, review } of machines) {
    const name = request.name;
    try {
      const id = z.uuid().parse(inventory!.resourceId);
      if (seen.has(id)) throw Error('Duplicate resource');
      seen.add(id);
      if (!rates || !('provider' in request) || request.provider !== 'vultr')
        throw Error('No rates');
      const { instance } = resource.parse(await get('instances/' + id, token));
      if (
        instance.id !== id ||
        instance.label !== name ||
        instance.region !== request.region ||
        instance.plan !== request.plan
      )
        throw Error('Resource changed');
      const plan = rates.regions
        .find((r) => r.id === instance.region)
        ?.plans.find((p) => p.id === instance.plan);
      if (!plan) throw Error('No current plan');
      const approved = original.parse(JSON.parse(review?.quote ?? 'null'));
      const options = { backups: approved.backup > 0, ddosProtection: approved.protection > 0 };
      const key = JSON.stringify(options);
      if (!fees.has(key)) fees.set(key, verifyFees(options));
      const schedule = await fees.get(key)!;
      schedule.sources.forEach((url) => sources.add(url));
      const backup = rounded(plan.monthly * schedule.backupFraction);
      estimates.push({
        name,
        region: instance.region,
        plan: instance.plan,
        approvedMonthly: approved.total,
        baseMonthly: plan.monthly,
        backupMonthly: backup,
        protectionMonthly: schedule.protection,
        estimatedMonthly: rounded(plan.monthly + backup + schedule.protection),
      });
    } catch {
      estimates.push({
        name,
        estimatedMonthly: null,
        reason: 'Check resource identity, approved quote and current rates',
      });
    }
  }
  if (rates) sources.add(base + 'plans');
  const complete = estimates.every((e) => e.estimatedMonthly !== null);
  return {
    currency: 'USD',
    checked: new Date().toISOString(),
    sources: [...sources],
    account: {
      scope: 'Entire Vultr account, including unrelated services',
      pendingCharges: pending,
      issuedInvoices:
        billed?.billing_invoices.map(({ id, date, amount }) => ({ id, date, amount })) ?? null,
      invoiceCount: billed?.meta.total ?? null,
      moreInvoices: billed ? billed.meta.total > billed.billing_invoices.length : null,
    },
    managed: {
      scope:
        'Current regional list prices with originally approved add-ons. Excludes tax, usage, discounts and later add-on changes.',
      ratesChecked: rates?.checked ?? null,
      estimates,
      estimatedMonthly:
        complete && estimates.length
          ? rounded(estimates.reduce((sum, e) => sum + (e.estimatedMonthly ?? 0), 0))
          : null,
    },
  };
}
