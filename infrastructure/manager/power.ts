import { createHash, randomUUID } from 'node:crypto';
import type { Timer } from './timer.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  intentPath,
  powerPath,
  powerRequest,
  powerState,
  validShutdown,
  type PowerState,
} from '../../server/power.js';
import { record } from '../../server/providers.js';
import { powerTarget } from '../providers/power.js';
import type { Configuration } from '../providers/index.js';
import { journal } from './operations.js';
import { atomic, locked, readRegular, requireDirectory } from './storage.js';

export const commands = [
  'power-sync',
  'power-run',
  'power-cancel',
  'power-review',
  'power-decline',
  'power-resolve',
  'power-failed',
] as const;
const operation = z.enum(commands);
const privateStatus = z
  .object({
    view: powerState,
    identity: z.string(),
    receipt: z.string().optional(),
    approval: z.string().optional(),
  })
  .strict();
export type Prompt = (message: string, phrase: string) => Promise<void>;
export function power(
  root: string,
  config: Configuration,
  key: string,
  command: string,
  confirm: Prompt,
  unchanged: () => boolean,
  timer?: Timer,
) {
  if (config.provider !== 'vultr' && config.provider !== 'proxmox')
    throw Error('Power controls unavailable for this provider');
  const id = z.uuid().parse(key),
    mode = operation.parse(command);
  return locked(root, async () => {
    const dir = join(root, id),
      file = join(dir, 'power.json'),
      published = powerPath(config.queue, id);
    requireDirectory(dir, 0o077);
    const previous = existsSync(file)
      ? privateStatus.parse(JSON.parse(readRegular(file, true).toString()))
      : undefined;
    const prior = previous?.view;
    const entry = journal.parse(
      JSON.parse(readRegular(join(dir, 'journal.json'), true).toString()),
    );
    if (entry.request.id !== id || entry.phase !== 'ready' || !entry.inventory)
      throw Error('Guest is not registered');
    const name = entry.request.name;
    if (
      prior &&
      (prior.id !== id ||
        prior.name !== name ||
        prior.instance !== config.instance ||
        prior.provider !== config.provider)
    )
      throw Error('Account binding changed');
    function checkRequest() {
      const request = record.parse(
        JSON.parse(
          readRegular(join(config.queue, 'requests', id + '.json'), false, 4096).toString(),
        ),
      );
      if (!isDeepStrictEqual(request, entry.request)) throw Error('Creation request changed');
    }
    async function inspect() {
      checkRequest();
      const bytes = readRegular(join(dir, 'terraform.tfstate'), true, 64 * 1024 * 1024);
      const original = JSON.parse(
        readRegular(join(dir, 'terraform.tfvars.json'), true, 1024 * 1024).toString(),
      ).guest;
      if (
        original.name !== name ||
        (config.provider === 'proxmox' && original.endpoint !== config.endpoint)
      )
        throw Error('Changed original provider settings');
      if (
        !isDeepStrictEqual(
          entry,
          journal.parse(JSON.parse(readRegular(join(dir, 'journal.json'), true).toString())),
        )
      )
        throw Error('Manager journal changed');
      const target = await powerTarget(config, entry, JSON.parse(bytes.toString()));
      const identity = createHash('sha256')
        .update(bytes)
        .update(
          JSON.stringify([
            target.target,
            target.identity,
            config.provider === 'proxmox' ? config.endpoint : config.instance,
          ]),
        )
        .digest('hex');
      return { target, identity };
    }
    function save(view: PowerState, identity: string, receipt?: string, approval?: string) {
      atomic(file, JSON.stringify({ view, identity, receipt, approval }));
      atomic(published, JSON.stringify(view), 0o640);
      return view;
    }
    const binding = (v: PowerState) =>
      createHash('sha256')
        .update(JSON.stringify([config, entry, powerState.parse(v)]))
        .digest('hex');
    if (prior?.phase === 'scheduled' && previous) {
      const revision = prior.revision;
      function retire(phase: 'cancelled' | 'missed') {
        const retired: PowerState = { ...prior!, phase, actions: [], revision: randomUUID() };
        delete retired.stopAt;
        return save(retired, previous!.identity);
      }
      if (mode === 'power-cancel') {
        const result = retire('cancelled');
        timer?.cancel(revision);
        return result;
      }
      if (mode !== 'power-run' || timer?.revision !== revision)
        throw Error('Cancel the existing schedule first or verify timer revision');
      const at = prior.stopAt;
      if (!at || Date.now() < at) throw Error('Shutdown is not due');
      // Revoke authority before any provider access. A failed check cannot become a late shutdown.
      const authorized =
        config.scheduledShutdown &&
        prior.scheduling &&
        previous.approval === binding(prior) &&
        isDeepStrictEqual(prior, JSON.parse(readRegular(published).toString()));
      retire('missed');
      if (!authorized || Date.now() >= at + 300000)
        throw Error('Shutdown approval expired or changed');
      const fresh = await inspect();
      if (
        !unchanged() ||
        fresh.identity !== previous.identity ||
        fresh.target.state !== 'running' ||
        !fresh.target.actions.includes('stop') ||
        Date.now() < at ||
        Date.now() >= at + 300000
      )
        throw Error('Scheduled guest changed or approval expired');
      checkRequest();
      const check: PowerState = {
        ...prior,
        revision: randomUUID(),
        checked: Date.now(),
        phase: 'check',
        actions: [],
        last: 'stop',
      };
      delete check.stopAt;
      save(check, fresh.identity);
      const receipt = await fresh.target.submit('stop');
      save(check, fresh.identity, receipt);
      return { phase: 'check', receipt, action: 'stop' };
    }
    if (mode === 'power-run' || mode === 'power-cancel') throw Error('No active shutdown schedule');
    const resolving = mode === 'power-resolve' || mode === 'power-failed';
    if (prior?.phase === 'check' && !resolving)
      throw Error('Inspect the provider result and resolve the previous operation first');
    if (resolving && prior?.phase !== 'check') throw Error('No uncertain operation');
    if (!prior && mode !== 'power-sync') throw Error('Sync power controls first');
    const { target, identity } = await inspect();
    const view: PowerState = {
      id,
      instance: config.instance,
      provider: config.provider,
      name,
      state: target.state,
      actions: target.actions,
      checked: Date.now(),
      revision: randomUUID(),
      phase: 'available',
      scheduling: config.scheduledShutdown && target.actions.includes('stop') ? true : undefined,
    };
    const pending = prior && intentPath(config.queue, prior);
    if (mode === 'power-sync') {
      if (pending && existsSync(pending)) throw Error('Review or decline the queued request first');
      return save(view, identity);
    }
    if (!prior) throw Error('Missing operation');
    const identityText = [config.instance, name, target.target].join(' ');
    if (mode === 'power-decline') {
      if (!pending || !existsSync(pending)) throw Error('No request to decline');
      return save({ ...view, phase: 'declined' }, identity);
    }
    if (resolving) {
      if (previous?.identity !== identity)
        throw Error('Guest identity or state changed during operation');
      const expected = prior.last === 'stop' ? 'stopped' : 'running';
      if (mode === 'power-resolve' && target.state !== expected)
        throw Error('Power transition not confirmed');
      const outcome = mode === 'power-resolve' ? 'confirmed' : 'declined';
      await confirm(
        'Inspect the provider task and console. Verify the guest and saved work. For a reboot, confirm a new boot before resolving. If the outcome is uncertain, cancel. ' +
          (previous.receipt ?? 'No receipt') +
          ' · ' +
          identityText +
          ' · observed ' +
          target.state +
          ' · marking ' +
          outcome,
        [
          mode === 'power-resolve' ? 'RESOLVE' : 'FAILED',
          prior.last,
          config.instance,
          name,
          prior.revision,
        ].join(' '),
      );
      const fresh = await inspect();
      if (!unchanged() || fresh.identity !== identity || fresh.target.state !== target.state)
        throw Error('Changed guest. Review again');
      return save({ ...view, last: prior.last, phase: outcome }, identity);
    }
    if (!pending || !existsSync(pending)) throw Error('No queued request');
    const bytes = readRegular(pending, false, 1024);
    const request = powerRequest.parse(JSON.parse(bytes.toString()));
    const action = request.action;
    const at = request.stopAt;
    if (
      at !== undefined &&
      (!prior.scheduling || !config.scheduledShutdown || !timer || !validShutdown(at))
    )
      throw Error('Scheduling disabled or invalid shutdown time');
    const when = at === undefined ? '' : new Date(at).toISOString();
    if (
      previous?.identity !== identity ||
      prior.state !== target.state ||
      request.id !== id ||
      request.instance !== config.instance ||
      request.revision !== prior.revision ||
      !prior.actions.includes(action) ||
      !target.actions.includes(action)
    )
      throw Error('Stale power request. Decline it and sync again');
    const expires = Date.now() + 300000;
    await confirm(
      [
        at === undefined
          ? action.toUpperCase()
          : 'SCHEDULE STOP ' + when + ' with a five minute window. This can interrupt new work.',
        identityText,
        'current state ' + target.state,
        action === 'start'
          ? 'Check available CPU, RAM and storage before starting.'
          : 'Interrupts sessions. Save work, verify backups and confirm console recovery access before proceeding.',
        config.provider === 'vultr'
          ? 'Vultr charges can continue while halted. Halt or reboot can lose unsaved data.'
          : 'Proxmox uses a graceful shutdown for stop. There is no forced fallback.',
      ].join(' · '),
      [
        ...(at === undefined ? [action.toUpperCase()] : ['SCHEDULE', when]),
        config.instance,
        name,
        request.revision,
      ].join(' '),
    );
    const fresh = await inspect();
    if (
      !unchanged() ||
      Date.now() >= expires ||
      fresh.identity !== identity ||
      fresh.target.state !== target.state ||
      !fresh.target.actions.includes(action) ||
      !readRegular(pending, false, 1024).equals(bytes)
    )
      throw Error('Review expired or inputs changed');
    checkRequest();
    if (at !== undefined) {
      if (!timer || !validShutdown(at)) throw Error('Shutdown time no longer valid');
      const scheduled: PowerState = { ...view, actions: [], phase: 'scheduled', stopAt: at };
      // An orphan timer cannot execute without its private, revision-bound approval.
      timer.arm(id, scheduled.revision, at);
      return save(scheduled, identity, undefined, binding(scheduled));
    }
    // Persist uncertainty before sending. A crash or lost response must never replay a POST.
    const check: PowerState = { ...view, actions: [], phase: 'check', last: action };
    save(check, identity);
    const receipt = await fresh.target.submit(action);
    save(check, identity, receipt);
    return { phase: 'check', receipt, action, observedBefore: target.state };
  });
}
