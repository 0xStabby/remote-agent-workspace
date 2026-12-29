import { z } from 'zod';
import type { CloudCatalog } from '../src/lib/machines.js';

const id = z.string().regex(/^[a-z0-9-]+$/);
const cost = z.object({ monthly_cost: z.number().positive() });
const regions = z.object({
  regions: z.array(z.object({ id, city: z.string(), country: z.string() })),
});
const plans = z.object({ plans: z.array(z.unknown()) });
const compute = cost.extend({
  id: id.regex(/^vc2-\d+c-\d+gb$/),
  vcpu_count: z.number().int().positive(),
  ram: z.number().min(2048),
  disk: z.number().positive(),
  locations: z.array(id),
  deploy_ondemand: z.literal(true),
  location_cost: z.record(z.string(), cost).optional(),
});
export function catalogue(rawRegions: unknown, rawPlans: unknown): CloudCatalog {
  const all = plans.parse(rawPlans).plans.flatMap((item) => {
    const value = compute.safeParse(item);
    return value.success ? [value.data] : [];
  });
  const available = regions
    .parse(rawRegions)
    .regions.map(({ id, city, country }) => ({
      id,
      city,
      country,
      plans: all
        .filter((p) => p.locations.includes(id))
        .map((p) => ({
          id: p.id,
          cores: p.vcpu_count,
          memory: p.ram / 1024,
          disk: p.disk,
          monthly: p.location_cost?.[id]?.monthly_cost ?? p.monthly_cost,
        }))
        .sort((a, b) => a.monthly - b.monthly),
    }))
    .filter((r) => r.plans.length)
    .sort((a, b) => a.city.localeCompare(b.city));
  if (!available.length) throw new Error('No plans');
  return { checked: new Date().toISOString(), regions: available };
}
let cached: Promise<CloudCatalog> | undefined,
  expires = 0;
export function vultrCatalog() {
  if (!cached || Date.now() >= expires) {
    expires = Date.now() + 300000;
    cached = Promise.all(
      ['regions', 'plans'].map(async (path) => {
        const response = await fetch('https://api.vultr.com/v2/' + path + '?per_page=500', {
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error('Catalogue unavailable');
        return response.json();
      }),
    )
      .then(([r, p]) => catalogue(r, p))
      .catch((e) => {
        cached = undefined;
        throw e;
      });
  }
  return cached;
}
