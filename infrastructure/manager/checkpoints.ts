import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { powerPath } from '../../server/power.js';
import { powerTarget } from '../providers/power.js';
import { snapshotName } from '../providers/proxmox/checkpoints.js';
import type { Configuration } from '../providers/index.js';
import { managedGuest } from './work.js';
import type { Entry } from './operations.js';
import type { Prompt } from './power.js';
import { locked, atomic, readRegular } from './storage.js';

const modes = z.enum([
  'snapshot-list',
  'snapshot-create',
  'snapshot-restore',
  'snapshot-resolve',
  'snapshot-failed',
]);
const windowMs = 15 * 60000;

export function checkpoint(
  root: string,
  config: Configuration,
  key: string,
  command: string,
  requested: string | undefined,
  confirm: Prompt,
  unchanged: () => boolean,
) {
  const id = z.uuid().parse(key),
    mode = modes.parse(command);
  if (config.provider !== 'proxmox') throw Error('Snapshots require standalone Proxmox');
  const dir = join(root, id),
    file = join(dir, 'journal.json'),
    status = join(config.queue, 'status', id + '.json');
  const endpoint = config.endpoint;
  return locked(root, async () => {
    function local() {
      const { entry, identity, host } = managedGuest(root, config, id, 'snapshot-check');
      if (
        !unchanged() ||
        !host.disconnected ||
        entry.phase !== (entry.checkpoint ? 'snapshot-check' : 'disconnected') ||
        entry.removal ||
        existsSync(join(dir, 'power.json')) ||
        existsSync(powerPath(config.queue, id))
      )
        throw Error('Disconnect the guest and resolve power controls first');
      const request = JSON.parse(
        readRegular(join(config.queue, 'requests', id + '.json'), false, 4096).toString(),
      );
      const vars = readRegular(join(dir, 'terraform.tfvars.json'), true, 1024 ** 2);
      const guest = JSON.parse(vars.toString()).guest;
      if (
        !isDeepStrictEqual(entry.request, request) ||
        guest.name !== identity.name ||
        guest.vmid !== entry.inventory?.vmid ||
        guest.endpoint !== endpoint
      )
        throw Error('Check original guest request and endpoint');
      const bytes = readRegular(join(dir, 'terraform.tfstate'), true, 64 * 1024 ** 2);
      const binding = createHash('sha256')
        .update(bytes)
        .update(vars)
        .update(JSON.stringify([identity, entry.review, host]))
        .digest('hex');
      if (entry.checkpoint && entry.checkpoint.binding !== binding)
        throw Error('Pending snapshot identity changed');
      return { entry, binding, raw: JSON.parse(bytes.toString()) };
    }
    const { entry, binding, raw } = local();
    const pending = entry.checkpoint;
    const checking = mode === 'snapshot-resolve' || mode === 'snapshot-failed';
    if (mode !== 'snapshot-list' && checking !== !!pending)
      throw Error('Check pending snapshot operation first');
    const saved = entry.checkpoints ?? [];
    const restoring = mode === 'snapshot-restore';
    const name =
      pending?.name ??
      (restoring ? snapshotName.parse(requested) : 'raw' + randomBytes(10).toString('hex'));
    const expires = Date.now() + windowMs;
    function save(value: Entry) {
      atomic(file, JSON.stringify(value));
      atomic(
        status,
        JSON.stringify({
          phase: value.phase,
          resources: value.resources,
          vmid: entry.inventory?.vmid,
        }),
        0o640,
      );
    }
    async function inspect() {
      const target = await powerTarget(config, entry, raw, 'snapshot');
      const index = target.snapshots;
      if (!index) throw Error('Snapshot operations unavailable');
      const { parent, saved: rows, available } = index;
      const review = { target: target.target, revision: target.identity, parent, rows, available };
      if (mode !== 'snapshot-list') {
        if (pending) {
          const success = mode === 'snapshot-resolve';
          if (pending.receipt && (await index.task(pending.receipt)) !== success)
            throw Error('Provider task outcome mismatch');
          const created = success && pending.action === 'create';
          if (
            parent !== (success ? name : pending.parent) ||
            !isDeepStrictEqual(created ? rows.filter((r) => r.name !== name) : rows, saved)
          )
            throw Error('Snapshot outcome not verified');
          if (success) {
            if (created && rows.find((r) => r.name === name)?.parent !== pending.parent)
              throw Error('Snapshot ancestry changed');
            await index.validate(name);
          }
        } else {
          if (!available || !isDeepStrictEqual(saved, rows))
            throw Error('Check snapshot support, capacity and inventory');
          if (restoring) {
            const safety = rows.find((r) => r.name === parent);
            const age = Date.now() - (safety?.time ?? 0) * 1000;
            if (
              !safety ||
              entry.recoveryPoint !== parent ||
              name === parent ||
              age < 0 ||
              age > windowMs ||
              rows.some((r) => r.time > safety.time)
            )
              throw Error('Create a fresh recovery snapshot before rollback');
            await index.validate(name);
            await index.validate(safety.name);
          } else if (rows.length >= 100) throw Error('Snapshot limit reached');
        }
      }
      const current = local();
      if (current.binding !== binding || !isDeepStrictEqual(current.entry, entry))
        throw Error('Guest records changed during review');
      return { review, index };
    }
    const { review } = await inspect();
    if (mode === 'snapshot-list') return { ...review, pending };
    const warning = pending
      ? 'Inspect the provider task history and guest disks. Confirm the reported outcome independently. This records the result without submitting another task.'
      : restoring
        ? 'PERMANENTLY REPLACE GUEST DISK CONTENTS. Check the independent backup, current recovery snapshot and credentials that may be restored. Confirm no intervening starts or writes.'
        : 'Create an offline disk snapshot. Verify free storage and independent backups. Do not start this guest until the task is resolved.';
    const digest = createHash('sha256')
      .update(JSON.stringify([mode, binding, review, name, pending, expires]))
      .digest('hex');
    await confirm(
      [
        warning,
        config.instance,
        entry.request.name,
        id,
        review.target,
        'Snapshot ' + name,
        'Current parent ' + (review.parent ?? 'none'),
        pending?.receipt ?? (pending ? 'No task receipt. Verify the outcome manually.' : ''),
      ].join('\n'),
      [mode, entry.request.name, name, digest].join(' '),
    );
    const fresh = await inspect();
    if (!isDeepStrictEqual(review, fresh.review) || Date.now() >= expires)
      throw Error('Snapshot review changed or expired');
    if (pending) {
      save({
        ...entry,
        phase: 'disconnected',
        checkpoint: undefined,
        recoveryPoint:
          mode === 'snapshot-resolve' && pending.action === 'create' ? name : undefined,
        checkpoints: review.rows,
      });
      return { phase: 'disconnected', name, outcome: mode };
    }
    const record: NonNullable<Entry['checkpoint']> = {
      action: restoring ? 'restore' : 'create',
      started: Date.now(),
      name,
      binding,
      parent: review.parent,
    };
    const next: Entry = { ...entry, phase: 'snapshot-check', checkpoint: record };
    save(next);
    try {
      record.receipt = await fresh.index.submit(name, restoring);
      save(next);
      return { phase: next.phase, name, receipt: record.receipt };
    } catch {
      throw Error('Uncertain snapshot result. Inspect the provider before resolving. Do not retry');
    }
  });
}
