import { publishOffers } from '../providers/offers.js';
import { resize } from './resize.js';
import { checkpoint } from './checkpoints.js';
import { maintain } from './maintenance.js';
import { removeGuest } from './remove.js';
import { work } from './work.js';
import { shutdownTimer } from './timer.js';
import { powerView } from '../../server/power.js';
import { power, commands } from './power.js';
import { costs } from '../providers/vultr/costs.js';
import { discover } from '../providers/proxmox/discovery.js';
import { enroll } from './enrollment.js';
import { backup, restore } from './snapshot.js';
import { createInterface } from 'node:readline/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readdirSync, chmodSync, mkdirSync, statSync } from 'node:fs';
import { z } from 'zod';
import {
  accountSchema,
  providerDriver,
  publishedOptions,
  resolveLayout,
} from '../providers/index.js';
import { atomic, readRegular, requireDirectory } from './storage.js';
import { manager } from './operations.js';

const usage =
  'pnpm manager CONFIG setup | publish-options | discover [LAYOUT] | resize UUID CORES RAM_GIB | resize-resolve UUID | resize-failed UUID | snapshot-list UUID | snapshot-create UUID | snapshot-restore UUID NAME | snapshot-resolve UUID | snapshot-failed UUID | agent-install UUID VERSION | agent-rollback UUID VERSION | lease UUID MINUTES | disconnect UUID | power-cancel UUID | power-run UUID REVISION | power-sync UUID | power-review UUID | power-decline UUID | power-resolve UUID | power-failed UUID | costs | list | status UUID | plan UUID | approve UUID | decline UUID | recover UUID | enroll UUID PROOF | confirm-mobile UUID | destroy UUID DIR | destroy-confirm UUID | work-save UUID DIR | work-check UUID DIR | work-verify UUID DIR | work-restore UUID DIR NEW_DIR | backup DIR | restore DIR';
async function main() {
  process.umask(0o077);
  const [file, command, id, ...extra] = process.argv.slice(2);
  if (
    !file ||
    !command ||
    (command === 'resize'
      ? extra.length !== 2 || extra.some((a) => !/^\d{1,3}$/.test(a))
      : command === 'work-restore'
        ? extra.length !== 2 || extra.some((p) => !p.startsWith('/'))
        : ['agent-install', 'agent-rollback', 'snapshot-restore'].includes(command)
          ? extra.length !== 1
          : command === 'lease'
            ? extra.length !== 1 || !/^\d{1,5}$/.test(extra[0])
            : command === 'power-run'
              ? extra.length !== 1 || !z.uuid().safeParse(extra[0]).success
              : ['enroll', 'destroy', 'work-save', 'work-check', 'work-verify'].includes(command)
                ? extra.length !== 1 || !extra[0].startsWith('/')
                : extra.length > 0) ||
    (['setup', 'publish-options', 'costs', 'list'].includes(command)
      ? !!id
      : ['backup', 'restore'].includes(command)
        ? !id?.startsWith('/')
        : command === 'discover'
          ? false
          : !z.string().uuid().safeParse(id).success)
  )
    throw new Error(usage);
  const initial = readRegular(file, true);
  const config = accountSchema.parse(JSON.parse(initial.toString()));
  if (command === 'discover') {
    if (config.provider !== 'proxmox') throw new Error('Select a Proxmox account');
    return discover(id ? resolveLayout(config, id) : config);
  }
  const base = join(homedir(), '.local', 'share', 'raw', 'infrastructure');
  if (command === 'work-restore' || command === 'work-verify')
    return work(
      join(base, config.provider, config.instance),
      config,
      id,
      command,
      extra[0],
      extra[1],
    );
  const marker = join(config.queue, 'status', '.manager.json');
  const binding = JSON.stringify({
    provider: config.provider,
    instance: config.instance,
    queue: config.queue,
  });
  if (command === 'setup') {
    // Administrators create a dedicated, setgid review group directory first.
    requireDirectory(config.queue, 0o027);
    if ((statSync(config.queue).mode & 0o2070) !== 0o2050 || readdirSync(config.queue).length)
      throw new Error('Expected an empty setgid queue with mode 2750');
    for (const [sub, mode] of [
      ['status', 0o2750],
      ['requests', 0o2770],
    ] as const) {
      const path = join(config.queue, sub);
      mkdirSync(path, { mode: 0o700 });
      chmodSync(path, mode);
      if ((statSync(path).mode & 0o2777) !== mode)
        throw new Error('Check review group permissions');
    }
    atomic(marker, binding);
    return { instance: config.instance, provider: config.provider };
  }
  if (readRegular(marker, true).toString() !== binding)
    throw new Error('Manager queue binding mismatch');
  if (command === 'publish-options') {
    requireDirectory(config.queue, 0o022);
    requireDirectory(join(config.queue, 'status'), 0o022);
    if (
      config.provider === 'digitalocean' ||
      config.provider === 'hcloud' ||
      config.provider === 'aws'
    ) {
      const data = await publishOffers(config);
      atomic(join(config.queue, 'status', 'offers.json'), JSON.stringify(data), 0o640);
      return data;
    }
    if (config.provider !== 'proxmox') throw Error('Select a Proxmox account');
    const options = publishedOptions(config);
    if (!options) throw Error('Configure approved layouts first');
    const { revision, ...data } = options;
    atomic(join(config.queue, 'status', 'proxmox-options.json'), JSON.stringify(data), 0o640);
    return {
      instance: config.instance,
      revision,
      layouts: data.layouts.length,
      slots: data.slots.length,
    };
  }
  const service = manager(base, config, providerDriver(config));
  if (command === 'work-save' || command === 'work-check')
    return work(service.root, config, id, command, extra[0]);
  const confirm = async (message: string, phrase: string) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw Error('Interactive manager approval required');
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if ((await terminal.question(message + '\nType ' + phrase + ' to confirm\n> ')) !== phrase)
        throw Error('Confirmation cancelled');
    } finally {
      terminal.close();
    }
  };
  if (['resize', 'resize-resolve', 'resize-failed'].includes(command)) {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw Error('Interactive manager approval required');
    return resize(service.root, config, id, command, extra, confirm, () =>
      readRegular(file, true).equals(initial),
    );
  }
  if (command.startsWith('snapshot-')) {
    if (command !== 'snapshot-list' && (!process.stdin.isTTY || !process.stdout.isTTY))
      throw Error('Interactive manager approval required');
    return checkpoint(service.root, config, id, command, extra[0], confirm, () =>
      readRegular(file, true).equals(initial),
    );
  }
  if (command === 'destroy' || command === 'destroy-confirm') {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw Error('Interactive manager approval required');
    return removeGuest(service.root, config, id, command, extra[0], confirm, () =>
      readRegular(file, true).equals(initial),
    );
  }
  if (command === 'agent-install' || command === 'agent-rollback') {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw Error('Interactive manager approval required');
    return maintain(service.root, config, id, command, extra[0], confirm, () =>
      readRegular(file, true).equals(initial),
    );
  }
  if (command === 'lease') return service.lease(id, Number(extra[0]), confirm);
  if (command === 'disconnect') return service.disconnect(id, confirm);
  if (commands.some((c) => c === command)) {
    return power(
      service.root,
      config,
      id,
      command,
      confirm,
      () => readRegular(file, true).equals(initial),
      shutdownTimer(file, extra[0]),
    );
  }
  if (command === 'costs') {
    if (config.provider !== 'vultr') throw Error('Billing reports require a Vultr account');
    return costs(
      config.token,
      (await service.list()).filter((e) => e.phase !== 'removed'),
    );
  }
  if (command === 'confirm-mobile') {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw new Error('Interactive mobile verification required');
    const current = await service.execute('status', id);
    if (!('mobile' in current) || current.mobile !== 'pending' || current.phase !== 'ready')
      throw new Error('No pending mobile verification');
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (
        (await terminal.question(
          'After opening a conversation on this host from your phone, type its name (' +
            current.request.name +
            ') to confirm: ',
        )) !== current.request.name
      )
        throw new Error('Confirmation cancelled');
    } finally {
      terminal.close();
    }
    return service.confirmedMobile(id);
  }
  if (command === 'enroll')
    return service.register(
      id,
      (dir, guest, progress) => enroll(config, dir, guest, extra[0], progress),
      config.environment?.remoteControl,
    );
  if (command === 'backup') return backup(service.root, config, id);
  if (command === 'restore') return restore(service.root, config, id);
  if (command === 'list') {
    const jobs = await service.list();
    const pending = readdirSync(join(config.queue, 'requests'))
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -5))
      .filter(
        (key) =>
          z.string().uuid().safeParse(key).success && !jobs.some((j) => j.request.id === key),
      );
    const binding = {
      id: config.instance,
      label: config.instance,
      provider: config.provider,
      queue: config.queue,
    };
    const powerRequests = jobs
      .filter((j) => j.phase === 'ready')
      .map((j) => powerView(binding, j.request.id, j.request.name))
      .filter(
        (v) =>
          v?.queued || v?.phase === 'check' || v?.phase === 'scheduled' || v?.phase === 'missed',
      );
    return { pending, jobs, powerRequests };
  }
  if (command === 'approve') {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw new Error('Interactive manager approval required');
    const reviewed = await service.execute('status', id);
    if (!('review' in reviewed) || reviewed.phase !== 'review' || !reviewed.review)
      throw new Error('Review required');
    const { digest, expires, summary } = reviewed.review;
    const action = config.provider !== 'proxmox' ? 'BILL' : 'CREATE';
    const phrase = [action, config.instance, reviewed.request.name, digest].join(' ');
    console.log(
      JSON.stringify(
        {
          instance: config.instance,
          request: reviewed.request,
          summary,
          expires: new Date(expires),
        },
        null,
        2,
      ),
    );
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (
        (await terminal.question('Approve only this plan by entering ' + phrase + '\n> ')) !==
        phrase
      )
        throw new Error('Approval cancelled');
    } finally {
      terminal.close();
    }
    if (!readRegular(file, true).equals(initial)) throw new Error('Changed manager settings');
    return service.execute(command, id, digest);
  }
  if (command === 'status' || command === 'plan' || command === 'decline' || command === 'recover')
    return service.execute(command, id);
  throw new Error(usage);
}
try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  // Never echo configuration values, Terraform diagnostics or provider responses.
  const message = error instanceof Error ? error.message : '';
  console.error(
    message === usage ||
      (/^(?:Terraform [a-z]+ failed|[A-Za-z ,.-]{3,120})$/.test(message) &&
        !(error instanceof z.ZodError) &&
        !(error instanceof SyntaxError) &&
        !(error instanceof TypeError))
      ? message
      : 'Manager refused the operation. Check the configuration, permissions, request and local status.',
  );
  process.exitCode = 1;
}
