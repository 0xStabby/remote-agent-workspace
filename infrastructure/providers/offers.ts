import { awsOffers, type Amazon } from './aws/catalogue.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { offer, placementOption } from '../../server/offers.js';
import type { Configuration } from './index.js';

export const cloudFields = {
  source: z.ipv4().refine((x) => x !== '0.0.0.0'),
  keyId: z.number().int().positive(),
  options: z
    .array(placementOption)
    .min(1)
    .max(32)
    .refine((a) => new Set(a.map((o) => o.region + '/' + o.plan)).size === a.length),
};
type Cloud = Extract<Configuration, { provider: 'hcloud' | 'digitalocean' }>;
export const endpoints = {
  hcloud: 'https://api.hetzner.cloud/v1/',
  digitalocean: 'https://api.digitalocean.com/v2/',
};
const net = z.object({
  net: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .transform(Number),
});
const rates = z.array(z.object({ location: z.string(), price_monthly: net, price_hourly: net }));
const key = z.object({ id: z.number(), public_key: z.string() });
const hcloud = z.object({
  server_types: z.array(
    z.object({
      name: z.string(),
      architecture: z.string(),
      cores: z.number(),
      memory: z.number(),
      disk: z.number(),
      prices: rates,
      locations: z.array(z.object({ name: z.string(), available: z.boolean() })),
    }),
  ),
});
const pricing = z.object({
  pricing: z.object({
    currency: z.string(),
    primary_ips: z.array(z.object({ type: z.string(), prices: rates })),
  }),
});
const ocean = z.object({
  sizes: z.array(
    z.object({
      slug: z.string(),
      available: z.boolean(),
      regions: z.array(z.string()),
      memory: z.number(),
      disk: z.number(),
      vcpus: z.number(),
      price_monthly: z.number(),
      price_hourly: z.number(),
    }),
  ),
});
function single<T>(a: T[], test: (v: T) => boolean) {
  const matches = a.filter(test);
  if (matches.length !== 1) throw Error('Unavailable or ambiguous cloud option');
  return matches[0];
}
const material = (s: string) => s.trim().split(/\s+/).slice(0, 2).join(' ');
export async function publishOffers(c: Cloud | Amazon) {
  if (c.provider === 'aws') {
    const { instance, checked, offers } = awsOffers(c);
    return { instance, checked, offers };
  }
  const token = c.token;
  const { instance, provider } = c;
  const checked = Date.now();
  const h = provider === 'hcloud';
  async function get(path: string) {
    const response = await fetch(endpoints[provider] + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!response.ok) throw Error('Cloud catalogue unavailable');
    return response.json();
  }
  const record = await get((h ? 'ssh_keys/' : 'account/keys/') + c.keyId);
  const registered = key.parse(record.ssh_key);
  if (registered.id !== c.keyId || material(registered.public_key) !== material(c.publicKey))
    throw Error('Cloud SSH key mismatch');
  const image = h ? 'ubuntu-24.04' : 'ubuntu-24-04-x64';
  function build(values: object, detail: object) {
    const fields = { provider, image, ...values };
    const revision = createHash('sha256')
      .update(JSON.stringify({ instance, fields, detail }))
      .digest('hex');
    return offer.parse({ ...fields, revision });
  }
  if (h) {
    const types = hcloud.parse(await get('server_types?per_page=50')).server_types;
    const p = pricing.parse(await get('pricing')).pricing;
    const ips = single(p.primary_ips, (v) => v.type === 'ipv4').prices;
    const images = z
      .object({
        images: z.array(
          z.object({
            id: z.number(),
            name: z.string(),
            status: z.string(),
            architecture: z.string(),
          }),
        ),
      })
      .parse(await get('images?type=system&name=' + image));
    const imageId = single(
      images.images,
      (v) => v.name === image && v.architecture === 'x86' && v.status === 'available',
    ).id;
    const offers = c.options.map(({ region, plan }) => {
      const t = single(
        types,
        (v) =>
          v.name === plan &&
          v.architecture === 'x86' &&
          v.locations.some((l) => l.name === region && l.available),
      );
      const base = single(t.prices, (v) => v.location === region),
        ip = single(ips, (v) => v.location === region);
      const total = (period: 'price_monthly' | 'price_hourly') =>
        Number((base[period].net + ip[period].net).toFixed(10));
      return build(
        {
          region,
          plan,
          cores: t.cores,
          memory: t.memory,
          disk: t.disk,
          currency: p.currency,
          monthly: total('price_monthly'),
          hourly: total('price_hourly'),
        },
        { imageId, base, ip },
      );
    });
    return { instance, checked, offers };
  }
  const sizes = ocean.parse(await get('sizes?per_page=200')).sizes;
  const os = z
    .object({
      image: z.object({
        id: z.number(),
        slug: z.literal(image),
        status: z.literal('available'),
        regions: z.array(z.string()),
        min_disk_size: z.number(),
      }),
    })
    .parse(await get('images/' + image)).image;
  const offers = c.options.map(({ region, plan }) => {
    const t = single(
      sizes,
      (v) =>
        v.slug === plan &&
        v.available &&
        v.regions.includes(region) &&
        os.regions.includes(region) &&
        v.disk >= os.min_disk_size,
    );
    return build(
      {
        region,
        plan,
        cores: t.vcpus,
        memory: t.memory / 1024,
        disk: t.disk,
        currency: 'USD',
        monthly: t.price_monthly,
        hourly: t.price_hourly,
      },
      { imageId: os.id },
    );
  });
  return { instance, checked, offers };
}
