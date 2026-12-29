import { z } from 'zod';
import type { Configuration } from '../index.js';

type Account = Extract<Configuration, { provider: 'proxmox' }>;
const gib = 1024 ** 3;
const count = z.number().int().nonnegative();
const flag = z
  .union([z.literal(1), z.literal(true), z.literal(0), z.literal(false)])
  .transform(Boolean);
const node = z.object({
  node: z.string(),
  status: z.string(),
  maxcpu: count.optional(),
  maxmem: count.optional(),
  mem: count.optional(),
});
const store = z.object({
  storage: z.string(),
  active: flag.optional(),
  enabled: flag.optional(),
  content: z.string(),
  avail: count.optional(),
  total: count.optional(),
});
const network = z.object({
  address: z.string().optional(),
  cidr: z.string().optional(),
  iface: z.string(),
  active: flag.optional(),
  type: z.string(),
});
const file = z.object({ volid: z.string() });
const vm = z.object({
  vmid: count,
  name: z.string().optional(),
  type: z.enum(['qemu', 'lxc']),
  node: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/),
});

export async function discover(account: Account) {
  async function get<T>(path: string, schema: z.ZodType<T>) {
    const response = await fetch(new URL('/api2/json/' + path, account.endpoint).href, {
      headers: { Authorization: 'PVEAPIToken=' + account.token },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error('Proxmox discovery failed for ' + path);
    return z.object({ data: schema }).parse(await response.json()).data;
  }
  function list<T>(path: string, schema: z.ZodType<T>) {
    return get(path, z.array(schema));
  }
  const nodes = await list('nodes', node);
  const selected = nodes.find((n) => n.node === account.node && n.status === 'online');
  if (!selected) throw new Error('Configured Proxmox node unavailable');
  const root = 'nodes/' + account.node + '/';
  const [stores, interfaces, guests] = await Promise.all([
    list(root + 'storage', store),
    list(root + 'network', network),
    list('cluster/resources?type=vm', vm),
  ]);
  const storage = stores.filter((s) => s.active && s.enabled);
  const imageStore = account.image.split(':')[0];
  if (!storage.some((s) => s.storage === imageStore))
    throw new Error('Image datastore unavailable');
  const images = (await list(root + 'storage/' + imageStore + '/content', file))
    .map((x) => x.volid)
    .filter((id) => id.startsWith(imageStore + ':iso/') || id.startsWith(imageStore + ':import/'));
  const bridges = interfaces
    .filter((i) => i.active && ['bridge', 'OVSBridge'].includes(i.type))
    .map((i) => i.iface);
  // Check both live and pending declarations, including stopped guests on other nodes.
  // Only the used addresses leave this loop. Never print or persist guest configurations.
  const used = new Set<string>();
  for (const i of interfaces) {
    for (const ip of [i.address, i.cidr]) if (ip) used.add(ip.split('/')[0]);
  }
  if (Object.values(account.slots).some((s) => s.address !== 'dhcp')) {
    const pending = guests.flatMap((g) => [0, 1].map((current) => ({ g, current })));
    async function check() {
      for (let task = pending.pop(); task; task = pending.pop()) {
        const { g, current } = task;
        const path = 'nodes/' + g.node + '/' + g.type + '/' + g.vmid + '/config?current=' + current;
        const config = await get(path, z.record(z.string(), z.unknown()));
        for (const [key, value] of Object.entries(config)) {
          if (!/^(ipconfig|net)\d+$/.test(key) || typeof value !== 'string') continue;
          for (const part of value.split(',')) {
            const [field, ip] = part.trim().split('=');
            if (field === 'ip' && ip) used.add(ip.split('/')[0]);
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, check));
  }
  const slots = Object.entries(account.slots).map(([name, s]) => ({
    name,
    vmid: s.vmid,
    available:
      !used.has(s.address.split('/')[0]) &&
      !guests.some((g) => g.vmid === s.vmid || g.name?.toLowerCase() === name.toLowerCase()),
  }));
  return { nodes, selected, storage, bridges, images, slots };
}

export async function checkAllocation(
  account: Account,
  name: string,
  spec: { disk: number; memory: number; cores: number },
) {
  const { selected, storage, bridges, images, slots } = await discover(account);
  if (!slots.find((s) => s.name === name)?.available) throw new Error('VM slot occupied');
  if (!bridges.includes(account.bridge)) throw new Error('Bridge unavailable');
  if (!images.includes(account.image)) throw new Error('Cloud image unavailable');
  const snippets = storage.find(
    (s) => s.storage === account.snippets && s.content.split(',').includes('snippets'),
  );
  if (!snippets?.avail || snippets.avail < 1024 * 1024)
    throw new Error('Snippet storage unavailable');
  const target = storage.find(
    (s) => s.storage === account.storage && s.content.split(',').includes('images'),
  );
  const disks = account.extraDisks.reduce((sum, d) => sum + d, spec.disk);
  if (
    !target?.avail ||
    !target.total ||
    target.avail > target.total ||
    target.avail - (disks + 1) * gib < (target.total * account.reservePercent) / 100
  )
    throw new Error('Insufficient storage for all disks, overhead and reserve');
  if (!selected.maxcpu || spec.cores > selected.maxcpu) throw new Error('CPU capacity exceeded');
  if (
    !selected.maxmem ||
    selected.mem === undefined ||
    selected.maxmem - selected.mem < (spec.memory + account.reserveMemory) * gib
  )
    throw new Error('Insufficient node memory including reserve');
  return [
    disks + ' GiB total disks plus 1 GiB overhead',
    account.reservePercent + '% storage and ' + account.reserveMemory + ' GiB RAM reserved',
  ];
}
