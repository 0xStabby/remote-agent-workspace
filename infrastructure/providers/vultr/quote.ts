import { z } from 'zod';
import { catalogue } from '../../../server/vultr-catalogue.js';
import type { Request } from '../../manager/operations.js';

const api = 'https://api.vultr.com/v2/';
const backupSource =
  'https://docs.vultr.com/support/platform/billing/how-much-does-it-cost-to-enable-automatic-backups';
const protectionSource =
  'https://docs.vultr.com/support/platform/billing/how-much-does-ddos-protection-cost';
async function read(url: string) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Vultr discovery failed');
  return response;
}
async function json(path: string) {
  return (await read(api + path)).json();
}
// Accept only explicitly reviewed fee schedules. A documentation change needs review.
async function fee(url: string, wording: RegExp) {
  const html = await (await read(url)).text();
  const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1];
  if (!description || !wording.test(description)) throw new Error('Vultr add-on fee needs review');
}
const details = z.object({
  id: z.string(),
  disk_count: z.number().int().positive().optional(),
  disk_type: z.string().optional(),
  bandwidth: z.number().nonnegative().optional(),
  cpu_vendor: z.string().optional(),
  storage_type: z.string().optional(),
  vcpu_type: z.string().optional(),
  invoice_type: z.string().optional(),
  hourly_cost: z.number().positive().optional(),
  location_cost: z
    .record(z.string(), z.object({ hourly_cost: z.number().positive().optional() }))
    .optional(),
});
export async function verifyFees(options: { backups: boolean; ddosProtection: boolean }) {
  await Promise.all([
    options.backups
      ? fee(
          backupSource,
          /^Enabling Automatic Backups adds 20% to a Vultr instance(?:&#x27;|')s base hourly or monthly price, prorated by uptime\.$/,
        )
      : undefined,
    options.ddosProtection
      ? fee(
          protectionSource,
          /^DDoS Protection adds 10 Gbps of mitigation to a Vultr Compute instance for \$10 per month, enabled at deploy or later\.$/,
        )
      : undefined,
  ]);
  return {
    backupFraction: options.backups ? 0.2 : 0,
    protection: options.ddosProtection ? 10 : 0,
    sources: [
      ...(options.backups ? [backupSource] : []),
      ...(options.ddosProtection ? [protectionSource] : []),
    ],
  };
}
export async function checkCloud(
  job: Extract<Request, { provider: 'vultr' }>,
  options: { backups: boolean; ddosProtection: boolean },
) {
  const availability = 'regions/' + job.region + '/availability';
  const [regions, plans, stock, fees] = await Promise.all([
    json('regions?per_page=500'),
    json('plans?per_page=500'),
    json(availability),
    verifyFees(options),
  ]);
  if (
    !z
      .object({ available_plans: z.array(z.string()) })
      .parse(stock)
      .available_plans.includes(job.plan)
  )
    throw new Error('Plan unavailable in selected region');
  const available = catalogue(regions, plans);
  const offer = available.regions
    .find((r) => r.id === job.region)
    ?.plans.find((p) => p.id === job.plan);
  if (!offer || offer.monthly !== job.monthly) throw new Error('Plan or price changed');
  const region = z
    .object({
      regions: z.array(z.object({ id: z.string(), options: z.array(z.string()).optional() })),
    })
    .parse(regions)
    .regions.find((r) => r.id === job.region);
  if (options.ddosProtection && !region?.options?.includes('ddos_protection'))
    throw new Error('DDoS protection unavailable');
  const raw = details.parse(plans.plans.find((p: { id: string }) => p.id === job.plan));
  const { location_cost, hourly_cost, ...spec } = raw;
  const hourly = location_cost?.[job.region]?.hourly_cost ?? hourly_cost;
  const backup = offer.monthly * fees.backupFraction;
  const protection = fees.protection;
  const total = offer.monthly + backup + protection;
  return {
    quote: JSON.stringify({ offer, spec, hourly, backup, protection, total }),
    summary: [
      'Available on demand in ' + job.region + ' at ' + available.checked,
      api + 'plans and ' + api + availability,
      offer.cores + ' vCPU, ' + offer.memory + ' GiB RAM, ' + offer.disk + ' GB disk',
      'Base USD ' + offer.monthly + ' per month' + (hourly ? ' (USD ' + hourly + ' per hour)' : ''),
      ...(options.backups
        ? [
            'Automatic backups USD ' +
              backup.toFixed(2) +
              ' per month (20% of base) ' +
              backupSource,
          ]
        : []),
      ...(options.ddosProtection
        ? ['DDoS protection USD ' + protection + ' per month ' + protectionSource]
        : []),
      'Estimated recurring USD ' +
        total.toFixed(2) +
        ' per month before taxes and usage charges. Billing begins on creation.',
    ],
  };
}
