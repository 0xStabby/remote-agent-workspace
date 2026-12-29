import { awsEnv, awsFields } from './aws/catalogue.js';
import { awsReview } from './aws/review.js';
import { cloudFields, publishOffers, endpoints } from './offers.js';
import { isDeepStrictEqual as equal } from 'node:util';
import { offer } from '../../server/offers.js';
import { accepts, placement, layout, normalizeOptions } from '../../server/proxmox-options.js';
import { checkAllocation } from './proxmox/discovery.js';
import { cloudInit, environment, registration, sshKey } from '../bootstrap/guest.js';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { checkCloud } from './vultr/quote.js';
import { sizes, machineName } from '../../src/lib/machines.js';
import { settings, type Driver } from '../manager/operations.js';
import type { ExpectedCreate } from '../terraform/review.js';

const label = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/);
const slot = z
  .object({
    vmid: z.number().int().min(100).max(999999999),
    address: z.union([z.literal('dhcp'), z.cidrv4()]),
    gateway: z.ipv4().optional(),
  })
  .strict()
  .refine(({ address, gateway }) => {
    if (address === 'dhcp') return !gateway;
    const [host, bits] = address.split('/');
    const prefix = Number(bits);
    const asNumber = (ip: string) => ip.split('.').reduce((n, part) => 256 * n + Number(part), 0);
    const block = 2 ** (32 - prefix);
    const subnet = Math.floor(asNumber(host) / block);
    function usable(ip: string) {
      const num = asNumber(ip);
      const offset = num % block;
      return (
        num > 0 &&
        num < 224 * 2 ** 24 &&
        Math.floor(num / block) === subnet &&
        (prefix >= 31 || (offset !== 0 && offset !== block - 1))
      );
    }
    return usable(host) && (!gateway || (gateway !== host && usable(gateway)));
  });
const common = settings.extend({
  scheduledShutdown: z.boolean().optional(),
  token: z.string().min(1),
  user: z
    .string()
    .regex(/^[a-z_][a-z0-9_-]{0,30}$/)
    .refine((s) => !['root', 'daemon', 'nobody', 'bin', 'sys'].includes(s)),
  publicKey: sshKey,
  environment: environment.optional(),
  registration: registration.optional(),
});
export const accountSchema = z.discriminatedUnion('provider', [
  common.omit({ token: true }).extend(awsFields).strict(),
  common
    .extend({
      ...cloudFields,
      scheduledShutdown: z.literal(false).optional(),
      provider: z.literal('hcloud'),
    })
    .strict(),
  common
    .extend({
      ...cloudFields,
      scheduledShutdown: z.literal(false).optional(),
      provider: z.literal('digitalocean'),
    })
    .strict(),
  common
    .extend({
      provider: z.literal('proxmox'),
      endpoint: z.url().refine((s) => {
        const u = new URL(s);
        return (
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          u.pathname === '/' &&
          !u.search &&
          !u.hash
        );
      }),
      ...placement.shape,
      layouts: z
        .array(layout)
        .min(1)
        .max(32)
        .refine((items) => new Set(items.map((i) => i.id)).size === items.length)
        .optional(),
      reservePercent: z.number().int().min(0).max(99).default(5),
      reserveMemory: z.number().int().min(0).max(256).default(2),
      slots: z.record(z.string().regex(new RegExp(machineName)), slot).refine((slots) => {
        const values = Object.values(slots);
        const addresses = values
          .filter((v) => v.address !== 'dhcp')
          .map((v) => v.address.split('/')[0]);
        return (
          new Set(values.map((v) => v.vmid)).size === values.length &&
          new Set(addresses).size === addresses.length &&
          !values.some((v) => v.gateway && addresses.includes(v.gateway))
        );
      }),
    })
    .strict(),
  common
    .extend({
      provider: z.literal('vultr'),
      source: z.ipv4(),
      backups: z.boolean().default(false),
      ddosProtection: z.boolean().default(false),
      os: z.number().int().positive(),
      regions: z.array(label).min(1),
      plans: z.array(label).min(1),
    })
    .strict(),
]);
export type Configuration = z.infer<typeof accountSchema>;
function files(provider: string, guest: object) {
  const read = (file: string) =>
    readFileSync(new URL('./' + provider + '/terraform/' + file, import.meta.url), 'utf8');
  return {
    'main.tf': read('main.tf'),
    '.terraform.lock.hcl': read('.terraform.lock.hcl'),
    'terraform.tfvars.json': JSON.stringify({ guest }),
  };
}
function expected(
  address: string,
  provider: string,
  matches: ExpectedCreate['matches'],
): ExpectedCreate {
  return {
    address,
    type: address.split('.')[0],
    provider: 'registry.terraform.io/' + provider,
    matches,
  };
}
const outputs = z.object({
  resource_id: z.object({
    value: z.union([z.string().min(1), z.number().int().positive()]).transform(String),
  }),
  addresses: z.object({ value: z.array(z.array(z.string())).nullable() }),
});
type ProxmoxAccount = Extract<Configuration, { provider: 'proxmox' }>;
export function publishedOptions(account: ProxmoxAccount) {
  if (!account.layouts) return;
  const setup = environment.parse(account.environment ?? {});
  return normalizeOptions({
    instance: account.instance,
    layouts: account.layouts,
    slots: Object.entries(account.slots).map(([name, slot]) => ({ name, ...slot })),
    ...(setup.harness ? { harness: setup.harness } : {}),
    profile: setup.profile,
    allowFullAccess: setup.allowFullAccess,
    network: setup.network.type,
    customSetup: !!setup.setup,
    remoteControl: setup.remoteControl,
  });
}
export function resolveLayout(account: ProxmoxAccount, id: string) {
  const pick = account.layouts?.find((item) => item.id === id);
  if (!pick) throw Error('Unknown Proxmox configuration');
  const { template } = pick;
  const hardware = placement.strip().parse(pick);
  return {
    ...account,
    ...hardware,
    vlan: hardware.vlan,
    environment: environment.parse({ ...account.environment, template }),
  };
}
export function providerDriver(base: Configuration): Driver {
  const config = base;
  const credentials: Record<string, string> =
    config.provider === 'aws' ? awsEnv(config) : { TF_VAR_token: config.token };
  return {
    async define(job, mode) {
      let config = base;
      if (base.provider === 'proxmox') {
        const options = publishedOptions(base);
        if (!accepts(options, job))
          throw Error('Check approved Proxmox configuration, slot and memory');
        if ('layout' in job && job.layout) config = resolveLayout(base, job.layout);
      }
      const name = job.name,
        cloud_init = cloudInit(config, name, job.id);
      const setup = environment.parse(config.environment ?? {});
      const manual = setup.harness && setup.harness !== 'codex';
      const bootstrap = [
        setup.profile +
          (manual
            ? ' guest, ' + setup.harness + ' with manual approvals'
            : ' guest, workspace access by default'),
        manual
          ? 'No RAW filesystem sandbox'
          : setup.allowFullAccess
            ? 'Full permissions available on explicit selection'
            : 'Full permissions disabled',
        ...(setup.profile === 'dedicated'
          ? [
              'Guest user limited to public IPv4 web access and local DNS. No shared mounts or forwarded credentials.',
            ]
          : []),
        setup.template + ' environment',
        setup.network.type + ' network',
        manual
          ? 'ACP over pinned SSH'
          : setup.remoteControl
            ? 'Remote Control enabled'
            : 'Local agent socket',
        ...(setup.setup ? ['Custom user setup script'] : []),
      ];
      if (config.provider === 'aws') {
        const { guest, expected, quote, summary } = awsReview(
          config,
          job,
          cloud_init,
          mode === 'recover',
        );
        return {
          credentials,
          files: files('aws', guest),
          expected,
          quote,
          allocations: [],
          summary: [...bootstrap, ...summary],
        };
      }
      if (config.provider === 'hcloud' || config.provider === 'digitalocean') {
        const { provider, source, keyId } = config;
        const o = offer.parse(
          Object.fromEntries(
            Object.entries(job).filter(([k]) => !['name', 'id', 'created'].includes(k)),
          ),
        );
        if (
          o.provider !== provider ||
          !config.options.some((v) => v.region === o.region && v.plan === o.plan)
        )
          throw Error('Unapproved cloud option');
        const fresh = mode === 'recover' ? undefined : await publishOffers(config);
        if (fresh && !fresh.offers.some((v) => equal(o, v)))
          throw Error('Cloud offer changed. Refresh options before approval');
        const { region, plan, image } = o;
        const guest = {
          name,
          request: job.id,
          region,
          plan,
          image,
          source,
          cloud_init,
          key_id: keyId,
        };
        const tag = 'raw-' + job.id;
        const host = (v: Record<string, unknown>) =>
          v.name === name &&
          v.image === image &&
          v.user_data === cloud_init &&
          v.backups === false &&
          equal(v.ssh_keys, [String(keyId)]);
        const h = 'hetznercloud/hcloud',
          d = 'digitalocean/digitalocean';
        return {
          credentials,
          files: files(provider, guest),
          allocations: [],
          quote: JSON.stringify(o),
          summary: [
            ...bootstrap,
            name,
            region,
            plan,
            image,
            'SSH from ' + source + '/32',
            o.cores + ' vCPU, ' + o.memory + ' GiB RAM, ' + o.disk + ' GB disk',
            endpoints[provider] +
              (fresh ? ' checked ' + new Date(fresh.checked).toISOString() : ' recovery'),
            o.currency +
              ' ' +
              o.monthly +
              '/month, ' +
              o.hourly +
              '/hour including IPv4 before tax and usage. Billing starts on creation. Manage removal through the provider.',
          ],
          expected:
            provider === 'hcloud'
              ? [
                  expected(
                    'hcloud_firewall.guest',
                    h,
                    (v) =>
                      v.name === tag &&
                      equal(v.apply_to, []) &&
                      equal(v.rule, [
                        {
                          description: null,
                          destination_ips: null,
                          direction: 'in',
                          port: '22',
                          protocol: 'tcp',
                          source_ips: [source + '/32'],
                        },
                      ]),
                  ),
                  expected(
                    'hcloud_server.guest',
                    h,
                    (v) =>
                      host(v) &&
                      v.location === region &&
                      v.server_type === plan &&
                      equal(v.labels, { raw: job.id }) &&
                      equal(v.network, []) &&
                      equal(v.firewall_ids, [null]) &&
                      equal(v.public_net, [{ ipv4_enabled: true, ipv6_enabled: false }]),
                  ),
                ]
              : [
                  expected('digitalocean_tag.guest', d, (v) => v.name === tag),
                  expected(
                    'digitalocean_firewall.guest',
                    d,
                    (v) =>
                      v.name === tag &&
                      equal(v.tags, [tag]) &&
                      v.droplet_ids === null &&
                      equal(v.inbound_rule, [
                        {
                          action: null,
                          port_range: '22',
                          protocol: 'tcp',
                          source_addresses: [source + '/32'],
                          source_droplet_ids: null,
                          source_kubernetes_ids: null,
                          source_load_balancer_uids: null,
                          source_tags: null,
                        },
                      ]),
                  ),
                  expected(
                    'digitalocean_droplet.guest',
                    d,
                    (v) =>
                      host(v) &&
                      v.size === plan &&
                      v.region === region &&
                      v.ipv6 === false &&
                      equal(v.tags, [tag]),
                  ),
                ],
        };
      }
      if (config.provider === 'vultr') {
        if (
          !('provider' in job) ||
          job.provider !== 'vultr' ||
          !config.regions.includes(job.region) ||
          !config.plans.includes(job.plan) ||
          config.source === '0.0.0.0'
        )
          throw new Error('Unapproved cloud selection');
        const checked = mode === 'recover' ? undefined : await checkCloud(job, config);
        const guest = {
          name,
          cloud_init,
          source: config.source,
          prefix: 32,
          backups: config.backups,
          ddos_protection: config.ddosProtection,
          os: config.os,
          plan: job.plan,
          region: job.region,
        };
        const vultr = 'vultr/vultr';
        return {
          credentials,
          files: files('vultr', guest),
          allocations: [],
          quote: checked?.quote,
          summary: [
            ...bootstrap,
            name,
            job.region,
            job.plan,
            'OS ' + config.os,
            'SSH from ' + config.source + '/32',
            ...(checked?.summary ?? []),
          ],
          expected: [
            expected(
              'vultr_firewall_group.guest',
              vultr,
              (v) => v.description === 'RAW SSH - ' + name,
            ),
            expected(
              'vultr_firewall_rule.ssh',
              vultr,
              (v) =>
                v.subnet === config.source &&
                v.subnet_size === 32 &&
                v.port === '22' &&
                v.protocol === 'tcp' &&
                v.ip_type === 'v4',
            ),
            expected(
              'vultr_instance.guest',
              vultr,
              (v) =>
                v.region === job.region &&
                v.plan === job.plan &&
                v.os_id === config.os &&
                v.label === name &&
                v.hostname === name &&
                v.backups === (config.backups ? 'enabled' : 'disabled') &&
                v.ddos_protection === config.ddosProtection &&
                v.enable_ipv6 === false,
            ),
          ],
        };
      }
      if ('provider' in job && job.provider !== 'proxmox') throw new Error('Unexpected provider');
      const spec = 'size' in job ? { ...sizes[job.size], onBoot: true } : job;
      const assigned = config.slots[name];
      if (!Object.hasOwn(config.slots, name) || !assigned || config.minimum > spec.memory)
        throw new Error('Check approved VM slot and memory');
      const { vmid, address } = assigned;
      const capacity = mode === 'recover' ? [] : await checkAllocation(config, name, spec);
      const { node, storage, snippets, image, bridge, dns, tags, cpu, minimum, endpoint } = config;
      const guest = {
        name,
        vmid,
        address,
        gateway: assigned.gateway ?? null,
        cloud_init,
        node,
        storage,
        snippets,
        image,
        bridge,
        dns,
        tags,
        cpu,
        minimum,
        endpoint,
        vlan: config.vlan ?? null,
        extra_disks: config.extraDisks,
        cores: spec.cores,
        memory: spec.memory,
        disk: spec.disk,
        on_boot: spec.onBoot,
      };
      const bpg = 'bpg/proxmox';
      return {
        credentials,
        files: files('proxmox', guest),
        allocations: ['vm:' + vmid, ...(address === 'dhcp' ? [] : ['ip:' + address.split('/')[0]])],
        summary: [
          ...bootstrap,
          name,
          node,
          'VM ' + vmid,
          ...('layout' in job && job.layout ? ['Configuration ' + job.layout] : []),
          'CPU type ' + cpu,
          'Memory minimum ' + minimum + ' GiB',
          'VLAN ' + (config.vlan ?? 'untagged'),
          'Gateway ' + (assigned.gateway ?? 'automatic or none'),
          'DNS ' + dns.join(', '),
          'Tags ' + tags.join(', '),
          bridge,
          address,
          image,
          storage,
          spec.cores + ' cores',
          spec.memory + ' GB RAM',
          spec.disk + ' GB disk',
          'Additional GB ' + config.extraDisks.join(', '),
          'Start on boot ' + spec.onBoot,
          ...capacity,
        ],
        expected: [
          expected(
            'proxmox_virtual_environment_file.init',
            bpg,
            (v) => v.node_name === node && v.datastore_id === snippets && v.overwrite === false,
          ),
          expected('proxmox_virtual_environment_vm.guest', bpg, (v) => {
            const data = z
              .object({
                cpu: z.array(z.object({ cores: z.number(), type: z.string() })),
                memory: z.array(z.object({ dedicated: z.number(), floating: z.number() })),
                disk: z.array(
                  z.object({
                    size: z.number(),
                    interface: z.string(),
                    datastore_id: z.string(),
                    file_id: z.string().nullish(),
                  }),
                ),
                network_device: z.array(
                  z.object({
                    bridge: z.string(),
                    vlan_id: z.number().nullish(),
                    model: z.string(),
                  }),
                ),
                agent: z.array(z.object({ enabled: z.boolean() })),
                tags: z.array(z.string()).nullish(),
                initialization: z.array(
                  z.object({
                    datastore_id: z.string(),
                    dns: z.array(z.object({ servers: z.array(z.string()) })),
                    ip_config: z.array(
                      z.object({
                        ipv4: z.array(
                          z.object({ address: z.string(), gateway: z.string().nullish() }),
                        ),
                      }),
                    ),
                  }),
                ),
              })
              .safeParse(v);
            if (!data.success) return false;
            const x = data.data;
            return (
              v.name === name &&
              v.vm_id === vmid &&
              v.node_name === node &&
              v.on_boot === spec.onBoot &&
              v.started === true &&
              x.agent.length === 1 &&
              x.agent[0].enabled &&
              JSON.stringify([...(x.tags ?? [])].sort()) === JSON.stringify([...tags].sort()) &&
              x.cpu.length === 1 &&
              x.cpu[0].type === cpu &&
              x.cpu[0].cores === spec.cores &&
              x.memory.length === 1 &&
              x.memory[0].floating === minimum * 1024 &&
              x.memory[0]?.dedicated === spec.memory * 1024 &&
              x.disk.length === 1 + config.extraDisks.length &&
              [spec.disk, ...config.extraDisks].every((s, i) =>
                x.disk.some(
                  (d) =>
                    d.interface === 'scsi' + i &&
                    d.size === s &&
                    d.datastore_id === storage &&
                    (d.file_id ?? null) === (i === 0 ? image : null),
                ),
              ) &&
              x.network_device.length === 1 &&
              x.network_device[0]?.bridge === bridge &&
              x.network_device[0].model === 'virtio' &&
              (x.network_device[0].vlan_id ?? null) === (config.vlan ?? null) &&
              x.initialization.length === 1 &&
              x.initialization[0].datastore_id === storage &&
              x.initialization[0].dns.length === 1 &&
              JSON.stringify(x.initialization[0].dns[0].servers) === JSON.stringify(dns) &&
              x.initialization[0].ip_config.length === 1 &&
              x.initialization[0].ip_config[0].ipv4.length === 1 &&
              (x.initialization[0].ip_config[0].ipv4[0].gateway ?? null) ===
                (assigned.gateway ?? null) &&
              x.initialization[0]?.ip_config[0]?.ipv4[0]?.address === address
            );
          }),
        ],
      };
    },
    verifyOutput(job, output) {
      const parsed = outputs.parse(output);
      if (
        config.provider === 'aws' &&
        (!/^i-[0-9a-f]{17}$/.test(parsed.resource_id.value) ||
          !z.tuple([z.tuple([z.ipv4()])]).safeParse(parsed.addresses.value).success)
      )
        throw Error('Unexpected EC2 output');
      const vmid = config.provider === 'proxmox' ? config.slots[job.name].vmid : undefined;
      if (vmid && parsed.resource_id.value !== String(vmid)) throw new Error('Unexpected VM ID');
      const reserved = config.provider === 'proxmox' ? config.slots[job.name].address : undefined;
      if (reserved && reserved !== 'dhcp') {
        const address = reserved.split('/')[0];
        if (!parsed.addresses.value?.flat().includes(address))
          throw Error('Guest does not report the reserved address');
        return { resourceId: parsed.resource_id.value, address, vmid };
      }
      const address = parsed.addresses.value
        ?.flat()
        .find((ip) => z.ipv4().safeParse(ip).success && !ip.startsWith('127.'));
      return { resourceId: parsed.resource_id.value, address, vmid };
    },
  };
}
