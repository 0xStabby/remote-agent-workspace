import { effective } from './resources.js';
import { createHash } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { inventoryHost } from '../../server/host-discovery.js';
import { powerPath } from '../../server/power.js';
import { providerDriver, type Configuration } from '../providers/index.js';
import { powerTarget } from '../providers/power.js';
import { approvalDigest, removalInventory } from '../terraform/review.js';
import { removalPlan } from '../terraform/removal.js';
import { journal, type Entry } from './operations.js';
import type { Prompt } from './power.js';
import { atomic, locked, readRegular, requireDirectory } from './storage.js';
import { compareWork } from './work.js';

const stamp = z.object({
  lineage: z.guid(),
  serial: z.number().int().positive(),
  version: z.literal(4),
  resources: z.array(z.unknown()),
});
const max = 64 * 1024 ** 2;
export function removeGuest(
  root: string,
  c: Configuration,
  key: string,
  command: 'destroy' | 'destroy-confirm',
  archive: string | undefined,
  confirm: Prompt,
  unchanged: () => boolean,
) {
  if (c.provider !== 'vultr' && c.provider !== 'proxmox')
    throw Error('Destruction unavailable for this provider');
  const id = z.uuid().parse(key);
  return locked(root, async () => {
    const dir = join(root, id),
      status = join(c.queue, 'status'),
      pin = join(status, id + '.known_hosts');
    requireDirectory(dir, 0o077);
    const journalFile = join(dir, 'journal.json'),
      inventoryFile = join(status, 'cloud-hosts.json');
    const original = readRegular(journalFile, true);
    const entry = journal.parse(JSON.parse(original.toString()));
    if (entry.request.id !== id || !entry.inventory || !entry.review || !unchanged())
      throw Error('Missing managed guest identity');
    const name = entry.request.name,
      resourceId = entry.inventory.resourceId;
    if (existsSync(join(dir, 'power.json')) || existsSync(powerPath(c.queue, id)))
      throw Error('Disconnect power controls first');
    const inventory = (retry = false) => {
      const rows = z
        .array(inventoryHost.strict())
        .max(500)
        .parse(JSON.parse(readRegular(inventoryFile, false, 1024 * 1024).toString()));
      const matching = rows.filter((h) => h.id === name || h.knownHosts === pin);
      if (retry && !matching.length) return rows;
      if (
        matching.length !== 1 ||
        matching[0].id !== name ||
        matching[0].knownHosts !== pin ||
        !matching[0].disconnected ||
        !matching[0].pinOnly
      )
        throw Error('Disconnected inventory record required');
      return rows;
    };
    function save(value: Entry) {
      atomic(journalFile, JSON.stringify(value));
      atomic(
        join(status, id + '.json'),
        JSON.stringify({
          phase: value.phase,
          resources: value.phase === 'removed' ? undefined : value.resources,
          vmid: value.inventory?.vmid,
        }),
        0o640,
      );
    }
    function unchangedFiles() {
      if (!unchanged() || !readRegular(journalFile, true).equals(original))
        throw Error('Manager records changed');
    }
    const stateBytes = () => readRegular(join(dir, 'terraform.tfstate'), true, max);
    if (command === 'destroy-confirm') {
      const receipt = entry.removal;
      const retry = entry.phase === 'removed';
      if ((!retry && entry.phase !== 'removal-check') || !receipt)
        throw Error('No pending removal');
      const check = () => {
        unchangedFiles();
        const state = stamp.parse(JSON.parse(stateBytes().toString()));
        if (
          state.lineage !== receipt.lineage ||
          state.serial <= receipt.serial ||
          state.resources.length
        )
          throw Error('Inspect incomplete removal and original state');
      };
      check();
      const rows = inventory(retry);
      await confirm(
        [
          'Check the provider console and task log for deletion of every listed resource and its disks. Check billing, network enrollment, workspace disconnection and the independent recovery copy.',
          c.instance,
          name,
          resourceId,
          ...receipt.addresses,
        ].join('\n'),
        ['REMOVED', c.instance, name, receipt.digest].join(' '),
      );
      check();
      if (!isDeepStrictEqual(rows, inventory(retry))) throw Error('Inventory changed');
      if (existsSync(pin) && !readRegular(pin).equals(readRegular(join(dir, 'known_hosts'), true)))
        throw Error('Pin changed');
      save({ ...entry, phase: 'removed', allocations: [] });
      atomic(inventoryFile, JSON.stringify(rows.filter((h) => h.id !== name)), 0o640);
      if (existsSync(pin)) unlinkSync(pin);
      return { phase: 'removed', id };
    }
    if (entry.phase !== 'disconnected' || entry.removal || !archive)
      throw Error('Preserve work and disconnect the guest before removal');
    const rows = inventory();
    const job = entry.request;
    const requestFile = join(c.queue, 'requests', id + '.json');
    const request = readRegular(requestFile, false, 4096);
    if (!isDeepStrictEqual(JSON.parse(request.toString()), job))
      throw Error('Creation request changed');
    const originalDefinition = await providerDriver(c).define(job, 'recover');
    const definition = entry.resources
      ? await providerDriver(c).define(effective(job, entry.resources), 'recover')
      : originalDefinition;
    const quote = entry.review.quote;
    const creation = () => {
      unchangedFiles();
      if (
        !isDeepStrictEqual(rows, inventory()) ||
        !readRegular(requestFile, false, 4096).equals(request)
      )
        throw Error('Guest inventory or request changed');
      for (const [name, contents] of Object.entries(definition.files))
        if (readRegular(join(dir, name), true, max).toString() !== contents)
          throw Error('Original Terraform inputs changed');
      const digest = approvalDigest({
        instance: c.provider + '/' + c.instance,
        request,
        state: null,
        plan: readRegular(join(dir, 'review.tfplan'), true, max),
        expires: entry.review!.expires,
        configuration: Buffer.from(
          JSON.stringify([
            c,
            originalDefinition.files,
            definition.credentials,
            definition.allocations,
            ...(quote ? [quote] : []),
          ]),
        ),
      });
      if (digest !== entry.review!.digest) throw Error('Original creation approval does not match');
    };
    creation();
    const bytes = stateBytes();
    const raw = JSON.parse(bytes.toString());
    const state = stamp.parse(raw);
    const items = removalInventory(raw, definition.expected);
    if (c.provider === 'vultr') {
      const group = items.get('vultr_firewall_group.guest')?.id;
      if (
        !group ||
        items.get('vultr_firewall_rule.ssh')?.firewall_group_id !== group ||
        items.get('vultr_instance.guest')?.firewall_group_id !== group
      )
        throw Error('Cloud firewall ownership mismatch');
    } else {
      const snippet = items.get('proxmox_virtual_environment_file.init')?.id;
      const init = items.get('proxmox_virtual_environment_vm.guest')?.initialization;
      if (
        typeof snippet !== 'string' ||
        !snippet.endsWith('/raw-' + name + '-' + entry.inventory.vmid + '.yaml') ||
        !Array.isArray(init) ||
        init[0]?.user_data_file_id !== snippet
      )
        throw Error('Guest initialization ownership mismatch');
    }
    const live = async () => {
      const target = await powerTarget(c, entry, raw, 'removal');
      if (target.state !== 'running' || !stateBytes().equals(bytes))
        throw Error('Guest must be running for final work verification');
      return { target: target.target, identity: target.identity };
    };
    const observed = await live();
    const work = await compareWork(root, c, id, archive);
    const plan = removalPlan(dir, definition);
    try {
      const expires = Date.now() + 15 * 60000;
      const digest = createHash('sha256')
        .update(
          JSON.stringify([
            'raw-destroy-v1',
            entry.review.digest,
            observed,
            plan.digest,
            work.sha256,
            expires,
          ]),
        )
        .digest('hex');
      await confirm(
        [
          'PERMANENT DELETION including guest disks and unsaved work.',
          c.provider,
          c.instance,
          name,
          id,
          observed.target,
          ...plan.addresses,
          'Project archive SHA-256 ' + work.sha256,
          'Confirm that writers are stopped, restore was rehearsed, external data and disks are backed up, and no shared resources depend on these objects. Check the provider console for snapshots, volumes and other users.',
        ].join('\n'),
        ['DESTROY', c.instance, name, digest].join(' '),
      );
      if (Date.now() >= expires) throw Error('Removal approval expired');
      const latest = await compareWork(root, c, id, archive);
      if (latest.sha256 !== work.sha256 || !isDeepStrictEqual(observed, await live()))
        throw Error('Guest changed during review');
      creation();
      plan.check();
      if (Date.now() >= expires) throw Error('Removal approval expired');
      save({
        ...entry,
        phase: 'removal-check',
        removal: {
          digest,
          work: work.sha256,
          lineage: state.lineage,
          serial: state.serial,
          started: Date.now(),
          addresses: plan.addresses,
        },
      });
      try {
        plan.apply();
      } catch {
        throw Error('Uncertain removal. Inspect provider and manager state. Do not retry');
      }
      return { phase: 'removal-check', id, addresses: plan.addresses };
    } finally {
      plan.cleanup();
    }
  });
}
