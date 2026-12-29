import { checkpoints } from './proxmox/checkpoints.js';
import { z } from 'zod';
import type { Configuration } from './index.js';
import { resolveLayout } from './index.js';
import type { Entry } from '../manager/operations.js';
import type { PowerState } from '../../server/power.js';

type Action = PowerState['actions'][number];
const attribute = z.record(z.string(), z.unknown());
const state = z.object({
  version: z.literal(4),
  lineage: z.guid(),
  serial: z.number().int().positive(),
  resources: z.array(
    z.object({
      mode: z.string(),
      module: z.string().optional(),
      type: z.string(),
      name: z.string(),
      provider: z.string(),
      instances: z.array(
        z.object({
          attributes: attribute,
          status: z.string().optional(),
          deposed: z.string().optional(),
        }),
      ),
    }),
  ),
});
function identity(raw: unknown, config: Configuration) {
  const type = config.provider === 'proxmox' ? 'proxmox_virtual_environment_vm' : 'vultr_instance';
  const source = config.provider === 'proxmox' ? 'bpg/proxmox' : 'vultr/vultr';
  const matches = state.parse(raw).resources.filter((r) => r.mode === 'managed' && r.type === type);
  const r = matches[0];
  if (
    matches.length !== 1 ||
    r.module ||
    r.name !== 'guest' ||
    r.provider !== 'provider["registry.terraform.io/' + source + '"]' ||
    r.instances.length !== 1 ||
    r.instances[0].status ||
    r.instances[0].deposed
  )
    throw Error('Ambiguous Terraform ownership');
  return r.instances[0].attributes;
}
export async function powerTarget(
  config: Configuration,
  entry: Entry,
  raw: unknown,
  purpose: 'power' | 'removal' | 'snapshot' | 'resize' = 'power',
) {
  if (config.provider !== 'proxmox' && config.provider !== 'vultr')
    throw Error('Provider lifecycle controls unavailable');
  const job = entry.request;
  const provider = 'provider' in job ? job.provider : 'proxmox';
  if (
    provider !== config.provider ||
    !(purpose === 'power'
      ? entry.phase === 'ready'
      : entry.phase === 'disconnected' ||
        (purpose === 'snapshot' && entry.phase === 'snapshot-check') ||
        (purpose === 'resize' && entry.phase === 'resize-check')) ||
    !entry.inventory ||
    !entry.review
  )
    throw Error('Registered managed guest required');
  const resource = identity(raw, config);
  const id = entry.inventory.resourceId;
  if (String(resource.id) !== id) throw Error('Terraform identity mismatch');
  const { token } = config;
  const prox = config.provider === 'proxmox';
  const base = prox ? new URL('/api2/json/', config.endpoint).href : 'https://api.vultr.com/v2/';
  async function call(path: string, method: 'POST' | 'GET' = 'GET', params?: URLSearchParams) {
    const result = await fetch(base + path, {
      method,
      body: params,
      headers: { Authorization: (prox ? 'PVEAPIToken=' : 'Bearer ') + token },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      cache: 'no-store',
    });
    if (!result.ok) throw Error('Provider request failed');
    if (method === 'POST' && !prox) return;
    const body = await result.json();
    return prox ? body.data : path.startsWith('firewalls/') ? body.firewall_group : body.instance;
  }
  if (config.provider === 'proxmox') {
    const account = 'layout' in job && job.layout ? resolveLayout(config, job.layout) : config;
    const slot = account.slots[job.name];
    if (
      !slot ||
      id !== String(slot.vmid) ||
      entry.inventory.vmid !== slot.vmid ||
      resource.vm_id !== slot.vmid ||
      resource.name !== job.name ||
      resource.node_name !== account.node
    )
      throw Error('VM ownership mismatch');
    const path = 'nodes/' + account.node + '/qemu/' + slot.vmid + '/';
    const [current, live, changes] = await Promise.all([
      call(path + 'status/current'),
      call(path + 'config?current=1'),
      call(path + 'pending'),
    ]);
    const status = z
      .object({ vmid: z.number(), name: z.string(), status: z.enum(['running', 'stopped']) })
      .parse(current);
    const guest = z
      .object({
        name: z.string(),
        net0: z.string(),
        digest: z.string().min(1),
        lock: z.never().optional(),
        template: z.literal(0).optional(),
      })
      .parse(live);
    const mac = z
      .array(z.object({ mac_address: z.string().regex(/^([a-f\d]{2}:){5}[a-f\d]{2}$/i) }))
      .length(1)
      .parse(resource.network_device)[0].mac_address;
    if (
      guest.name !== job.name ||
      status.name !== job.name ||
      status.vmid !== slot.vmid ||
      !guest.net0
        .toLowerCase()
        .split(',')
        .includes('virtio=' + mac.toLowerCase())
    )
      throw Error('Guest identity changed');
    if (
      z
        .array(attribute)
        .parse(changes)
        .some((c) => c.pending != null || c.delete)
    )
      throw Error('Review pending guest changes first');
    if (purpose !== 'power') {
      const snapshots =
        purpose === 'snapshot'
          ? []
          : z.array(z.object({ name: z.string() })).parse(await call(path + 'snapshot'));
      const disks = Object.keys(live).filter((k) =>
        /^(?:scsi|sata|virtio|ide|unused|efidisk|tpmstate|hostpci|usb)\d+$/.test(k),
      );
      const allowed = new Set([
        'efidisk0',
        ...Array.from({ length: account.extraDisks.length + 1 }, (_, i) => 'scsi' + i),
      ]);
      if (
        live.protection ||
        live.hookscript ||
        (purpose !== 'snapshot' && snapshots.some((row) => row.name !== 'current')) ||
        disks.some(
          (k) =>
            !allowed.has(k) &&
            !(
              /^ide\d+$/.test(k) &&
              String(live[k]).startsWith(account.storage + ':vm-' + id + '-cloudinit,')
            ),
        ) ||
        [...allowed].some(
          (k) => !String(live[k]).startsWith(account.storage + ':vm-' + id + '-disk-'),
        )
      )
        throw Error('Check guest protection, snapshots and attached devices');
    }
    const actions: Action[] = status.status === 'running' ? ['stop'] : [];
    // A low-capacity node may still need to shut down a guest. Fail closed for starts.
    try {
      const storage = z
        .object({
          active: z.union([z.literal(true), z.literal(1)]),
          avail: z.number().nonnegative(),
          total: z.number().positive(),
        })
        .parse(await call('nodes/' + account.node + '/storage/' + account.storage + '/status'));
      const memory = z
        .object({ memory: z.object({ available: z.number().nonnegative() }) })
        .parse(await call('nodes/' + account.node + '/status')).memory;
      const guestBytes = z.number().positive().parse(current.maxmem);
      if (
        storage.avail >= Math.max(1024 ** 3, (storage.total * account.reservePercent) / 100) &&
        memory.available >=
          account.reserveMemory * 1024 ** 3 + (status.status === 'stopped' ? guestBytes : 0)
      )
        actions.push(status.status === 'running' ? 'restart' : 'start');
    } catch {
      /* Missing capacity information disables start and restart. */
    }

    if (purpose === 'snapshot' && status.status !== 'stopped') throw Error('Stop the guest first');
    return {
      resize:
        purpose === 'resize'
          ? async (
              from: { cores: number; memory: number },
              to: { cores: number; memory: number },
              review: boolean,
            ) => {
              if (
                status.status !== 'running' ||
                Number(live.cores) !== from.cores ||
                Number(live.memory) !== from.memory * 1024 ||
                Number(live.sockets ?? 1) !== 1 ||
                current.maxmem !== from.memory * 1024 ** 3 ||
                current.cpus !== from.cores
              )
                throw Error('Check live CPU and memory configuration');
              if (!review) return;
              const node = z
                .object({
                  cpuinfo: z.object({ cpus: z.number().int().positive() }),
                  memory: z.object({ available: z.number().nonnegative() }),
                })
                .parse(await call('nodes/' + account.node + '/status'));
              if (
                !actions.includes('restart') ||
                to.cores > node.cpuinfo.cpus ||
                node.memory.available <
                  (Math.max(0, to.memory - from.memory) + account.reserveMemory) * 1024 ** 3
              )
                throw Error('Insufficient resize capacity');
            }
          : undefined,
      snapshots:
        purpose === 'snapshot'
          ? await checkpoints(call, account.node, path, job.id, live, actions.includes('start'))
          : undefined,
      state: status.status,
      actions,
      identity: guest.digest,
      target: account.node + '/' + id,
      async submit(action: Action) {
        if (purpose !== 'power' || !actions.includes(action))
          throw Error('Invalid power transition');
        const task = await call(
          path +
            'status/' +
            ({ start: 'start', stop: 'shutdown', restart: 'reboot' } as const)[action],
          'POST',
        );
        return z
          .string()
          .regex(/^UPID:[a-zA-Z0-9@._:!-]+$/)
          .max(512)
          .parse(task);
      },
    };
  }
  if (purpose === 'snapshot' || purpose === 'resize') throw Error('Unsupported provider');
  const uuid = z.uuid().parse(id);
  if (
    !('provider' in job) ||
    job.provider !== 'vultr' ||
    resource.label !== job.name ||
    resource.region !== job.region ||
    resource.plan !== job.plan
  )
    throw Error('Cloud ownership mismatch');
  const path = 'instances/' + uuid;
  const guest = z
    .object({
      id: z.uuid(),
      label: z.string(),
      region: z.string(),
      plan: z.string(),
      firewall_group_id: z.string().optional(),
      tags: z.array(z.string()).optional(),
      power_status: z.enum(['running', 'stopped']),
      status: z.literal('active'),
      server_status: z.literal('ok'),
    })
    .parse(await call(path));
  if (
    guest.id !== id ||
    guest.label !== job.name ||
    guest.region !== job.region ||
    guest.plan !== job.plan
  )
    throw Error('Cloud identity changed');
  if (purpose !== 'power') {
    const group = z.uuid().parse(resource.firewall_group_id);
    const info = await call('firewalls/' + group);
    if (
      info?.id !== group ||
      info.description !== 'RAW SSH - ' + job.name ||
      info.instance_count !== 1 ||
      info.rule_count !== 1 ||
      guest.firewall_group_id !== group ||
      !guest.tags?.includes('raw') ||
      !guest.tags.includes('terraform')
    )
      throw Error('Check cloud ownership and shared firewall usage');
  }
  const actions: Action[] = guest.power_status === 'running' ? ['stop', 'restart'] : ['start'];
  return {
    state: guest.power_status,
    actions,
    identity: JSON.stringify([guest.id, guest.label, guest.region, guest.plan]),
    target: job.region + '/' + id,
    async submit(action: Action) {
      if (purpose !== 'power' || !actions.includes(action)) throw Error('Invalid power transition');
      await call(
        path + '/' + ({ start: 'start', stop: 'halt', restart: 'reboot' } as const)[action],
        'POST',
      );
      return 'accepted';
    },
  };
}
