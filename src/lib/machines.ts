export const sizes = {
  small: { cores: 2, memory: 4, disk: 32 },
  medium: { cores: 4, memory: 8, disk: 64 },
  large: { cores: 8, memory: 16, disk: 100 },
} as const;
export type Size = keyof typeof sizes;
export const machineName = '^[a-z][a-z0-9-]{1,29}[a-z0-9]$';
export const phases = [
  'queued',
  'review',
  'provisioning',
  'enroll',
  'sign-in',
  'ready',
  'disconnected',
  'resize-check',
  'snapshot-check',
  'removal-check',
  'removed',
  'declined',
  'check',
] as const;
export const enrollmentSteps = [
  'identity',
  'network',
  'bootstrap',
  'login',
  'socket',
  'connection',
  'registered',
] as const;
export const mobileChecks = ['pending', 'confirmed'] as const;
export const limits = { cores: [1, 64], memory: [1, 256], disk: [16, 2048] } as const;
export type Resources = { cores: number; memory: number; disk: number };
export type MachineSpec =
  | import('../../server/offers.js').Offer
  | { size: Size; provider?: undefined }
  | ({ provider: 'proxmox'; onBoot: boolean; layout?: string; revision?: string } & Resources)
  | { provider: 'vultr'; region: string; plan: string; monthly: number };
export type MachineRequest = MachineSpec & {
  instance?: string;
  id: string;
  name: string;
  created: number;
  phase: (typeof phases)[number];
  power?: import('../../server/power').PowerState & { queued: boolean };
  step?: (typeof enrollmentSteps)[number];
  resources?: Pick<Resources, 'cores' | 'memory'>;
  expired?: boolean;
  expiresAt?: number;
  mobile?: (typeof mobileChecks)[number];
  vmid?: number;
};
export type MachineList = {
  cloneHosts?: string[];
  providers?: Instance[];
  ssh?: SshChoice[];
  enabled: boolean;
  requests: MachineRequest[];
};
export type CloudPlan = Resources & { id: string; monthly: number };
export type CloudCatalog = {
  checked: string;
  regions: { id: string; city: string; country: string; plans: CloudPlan[] }[];
};
export function resources(s: Resources) {
  return s.cores + ' cores · ' + s.memory + ' GB RAM · ' + s.disk + ' GB disk';
}
export function description(s: MachineSpec) {
  if (s.provider === 'vultr')
    return 'Vultr · ' + s.region + ' · ' + s.plan + ' · US$' + s.monthly + '/mo';
  if (s.provider === 'proxmox')
    return 'Proxmox · ' + resources(s) + (s.onBoot ? ' · Start on boot' : ' · Manual restart');
  if (s.provider)
    return (
      providers[s.provider].label +
      ' · ' +
      s.region +
      ' · ' +
      s.plan +
      ' · ' +
      s.image +
      ' · ' +
      resources(s) +
      ' · ' +
      s.currency +
      ' ' +
      s.monthly +
      '/mo · ' +
      s.hourly +
      '/hour'
    );
  return 'Proxmox · ' + s.size;
}

export const providers = {
  aws: {
    label: 'AWS EC2',
    action: 'create',
    form: 'offers',
    setup: 'Publish approved EC2 options from the manager.',
  },
  hcloud: {
    label: 'Hetzner Cloud',
    action: 'create',
    form: 'offers',
    setup: 'Publish approved Hetzner Cloud options from the manager.',
  },
  digitalocean: {
    label: 'DigitalOcean',
    action: 'create',
    form: 'offers',
    setup: 'Publish approved DigitalOcean options from the manager.',
  },
  ssh: {
    label: 'Existing SSH',
    action: 'connect',
    form: 'host',
    setup: 'Add a trusted host to sshCandidates with its verified known_hosts file.',
  },
  proxmox: {
    label: 'Proxmox',
    action: 'create',
    form: 'resources',
    setup: 'Configure a Proxmox manager queue in machineProviders.',
  },
  vultr: {
    label: 'Vultr',
    action: 'create',
    form: 'catalogue',
    setup: 'Configure a Vultr manager queue in machineProviders.',
  },
} as const;
export type Compute = Exclude<keyof typeof providers, 'ssh'>;
export type Instance = {
  id: string;
  label: string;
  provider: Compute;
  catalogue?: ReturnType<typeof import('../../server/offers.js').readOffers>;
  proxmox?: ReturnType<typeof import('../../server/proxmox-options.js').normalizeOptions>;
};
export const defaults: Instance[] = (['proxmox', 'vultr'] as const).map((provider) => ({
  provider,
  id: provider,
  label: providers[provider].label,
}));
export const resourceFields = [
  { key: 'cores', label: 'CPU cores' },
  { key: 'memory', label: 'RAM (GB)' },
  { key: 'disk', label: 'Disk (GB)' },
] as const;
export type SshChoice = { id: string; name: string; roots: string[]; harness: string };
