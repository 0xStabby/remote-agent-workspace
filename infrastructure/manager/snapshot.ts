import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { atomic, locked, privateDirectory, readRegular, requireDirectory } from './storage.js';
import type { Account } from './operations.js';

const tracked = [
  'journal.json',
  'power.json',
  'known_hosts',
  'main.tf',
  'terraform.tfvars.json',
  '.terraform.lock.hcl',
  'review.tfplan',
  'terraform.tfstate',
  'terraform.tfstate.backup',
] as const;
const manifest = z.object({
  provider: z.string(),
  instance: z.string(),
  records: z.record(
    z.string().uuid(),
    z.partialRecord(z.enum(tracked), z.string().regex(/^[a-f0-9]{64}$/)),
  ),
});
function hash(data: Buffer) {
  return createHash('sha256').update(data).digest('hex');
}
const max = 256 * 1024 * 1024;
// Offline copies live outside the manager tree. Never execute Terraform in them.
export async function backup(root: string, account: Account, destination: string) {
  const target = resolve(destination);
  requireDirectory(resolve(target, '..'), 0o077);
  if (target.startsWith(root + '/')) throw new Error('Choose a separate backup directory');
  return locked(root, async () => {
    const tmp = target + '.' + randomUUID();
    mkdirSync(tmp, { mode: 0o700 });
    if (existsSync(target)) throw new Error('Backup already exists');
    const records: z.infer<typeof manifest>['records'] = {};
    for (const id of readdirSync(root).filter((id) => z.string().uuid().safeParse(id).success)) {
      const dir = privateDirectory(join(tmp, id));
      const record = (records[id] = {} as (typeof records)[string]);
      for (const name of tracked) {
        const file = join(root, id, name);
        if (!existsSync(file)) continue;
        const data = readRegular(file, false, max);
        record[name] = hash(data);
        atomic(join(dir, name), data);
      }
      if (!record['journal.json']) throw new Error('Missing operation journal');
    }
    atomic(
      join(tmp, 'manifest.json'),
      JSON.stringify({ provider: account.provider, instance: account.instance, records }),
    );
    renameSync(tmp, target);
    return { saved: Object.keys(records).length };
  });
}
export async function restore(root: string, account: Account, source: string) {
  requireDirectory(source, 0o077);
  const data = manifest.parse(
    JSON.parse(readRegular(join(source, 'manifest.json'), true, 8 * 1024 * 1024).toString()),
  );
  if (data.instance !== account.instance || data.provider !== account.provider)
    throw new Error('Wrong backup account');
  return locked(root, async () => {
    if (readdirSync(root).some((f) => f !== 'manager.lock'))
      throw new Error('Restore requires an empty instance');
    for (const file of readdirSync(join(account.queue, 'status'))) {
      if (
        file.endsWith('.json') &&
        z.string().uuid().safeParse(file.slice(0, -5)).success &&
        !data.records[file.slice(0, -5)]
      )
        throw new Error('Backup predates queued operations');
    }
    const tmp = privateDirectory(join(root, '.restore-' + randomUUID()));
    for (const [id, files] of Object.entries(data.records)) {
      if (!files['journal.json']) throw new Error('Missing journal');
      const dir = privateDirectory(join(tmp, id));
      for (const [name, digest] of Object.entries(files)) {
        const bytes = readRegular(join(source, id, name), true, max);
        if (hash(bytes) !== digest) throw new Error('Damaged snapshot');
        atomic(join(dir, name), bytes);
      }
      if (files['power.json']) {
        const control = join(dir, 'power.json');
        const info = JSON.parse(readRegular(control, true).toString());
        if (info.view.phase !== 'check') {
          if (info.view.phase === 'scheduled') {
            info.view.phase = 'cancelled';
            delete info.view.stopAt;
            delete info.approval;
          }
          info.view.revision = randomUUID();
          info.view.actions = [];
          atomic(control, JSON.stringify(info));
        }
      }
      const path = join(dir, 'journal.json');
      const entry = JSON.parse(readRegular(path, true).toString());
      if (entry.request?.id !== id) throw new Error('Mismatched journal');
      // A stale review must never authorize another create after restoring.
      if (['queued', 'review', 'provisioning'].includes(entry.phase)) entry.phase = 'check';
      atomic(path, JSON.stringify(entry));
    }
    for (const id of Object.keys(data.records)) renameSync(join(tmp, id), join(root, id));
    rmdirSync(tmp);
    return { restored: Object.keys(data.records).length };
  });
}
