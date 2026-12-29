import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { powerPath } from '../../server/power.js';
import { providerDriver, type Configuration } from '../providers/index.js';
import { powerTarget } from '../providers/power.js';
import { resizePlan } from '../terraform/removal.js';
import { approvalDigest, removalInventory } from '../terraform/review.js';
import type { Entry } from './operations.js';
import type { Prompt } from './power.js';
import { effective, resources } from './resources.js';
import { atomic, locked, readRegular } from './storage.js';
import { managedGuest } from './work.js';

const max = 64 * 1024 ** 2;
const vars = 'terraform.tfvars.json';
export function resize(
  root: string,
  c: Configuration,
  key: string,
  command: string,
  args: string[],
  confirm: Prompt,
  unchanged: () => boolean,
) {
  const id = z.uuid().parse(key);
  const mode = z.enum(['resize', 'resize-resolve', 'resize-failed']).parse(command);
  if (c.provider !== 'proxmox') throw Error('Only standalone Proxmox guests support resizing');
  return locked(root, async () => {
    const dir = join(root, id);
    const { entry, identity, host } = managedGuest(root, c, id, 'resize-check');
    const pending = entry.resize;
    if (
      !entry.review ||
      entry.removal ||
      entry.checkpoint ||
      !host.disconnected ||
      entry.phase !== (pending ? 'resize-check' : 'disconnected') ||
      !!pending !== (mode !== 'resize')
    )
      throw Error('Check guest disconnection and pending resize');
    const requestFile = join(c.queue, 'requests', id + '.json');
    const request = readRegular(requestFile, false, 4096);
    if (!isDeepStrictEqual(JSON.parse(request.toString()), entry.request))
      throw Error('Creation request changed');
    const driver = providerDriver(c);
    const initial = await driver.define(entry.request, 'recover');
    const current = await driver.define(effective(entry.request, entry.resources), 'recover');
    const spec = JSON.parse(current.files[vars]).guest;
    const from = resources.parse({ cores: spec.cores, memory: spec.memory });
    const to = pending?.to ?? resources.parse({ cores: Number(args[0]), memory: Number(args[1]) });
    if (isDeepStrictEqual(from, to) || (pending && !isDeepStrictEqual(from, pending.from)))
      throw Error('Unexpected resize request');
    const next = await driver.define(effective(entry.request, to), 'recover');
    const binding = createHash('sha256')
      .update(JSON.stringify([identity, host, entry.review, c, from, to]))
      .digest('hex');
    const bytes = readRegular(join(dir, 'terraform.tfstate'), true, max);
    const raw = JSON.parse(bytes.toString());
    const { lineage, serial } = z
      .object({ lineage: z.guid(), serial: z.number().int().positive() })
      .parse(raw);
    const success = mode === 'resize-resolve';
    if (
      pending &&
      (binding !== pending.binding ||
        lineage !== pending.lineage ||
        serial < pending.serial ||
        (success && serial === pending.serial))
    )
      throw Error('Inspect authoritative state before resolving');
    const expected = success ? next : current;
    removalInventory(raw, expected.expected);
    function check() {
      const now = managedGuest(root, c, id, 'resize-check');
      if (
        !unchanged() ||
        !isDeepStrictEqual(now.entry, entry) ||
        !isDeepStrictEqual(now.identity, identity) ||
        !isDeepStrictEqual(now.host, host) ||
        existsSync(join(dir, 'power.json')) ||
        existsSync(powerPath(c.queue, id)) ||
        !bytes.equals(readRegular(join(dir, 'terraform.tfstate'), true, max)) ||
        !request.equals(readRegular(requestFile, false, 4096))
      )
        throw Error('Guest records changed during resize');
      const digest = approvalDigest({
        instance: c.provider + '/' + c.instance,
        request,
        state: null,
        plan: readRegular(join(dir, 'review.tfplan'), true, max),
        expires: entry.review!.expires,
        configuration: Buffer.from(
          JSON.stringify([c, initial.files, initial.credentials, initial.allocations]),
        ),
      });
      if (digest !== entry.review!.digest) throw Error('Original approval changed');
      for (const [name, contents] of Object.entries(current.files)) {
        const data = readRegular(join(dir, name), true, max).toString();
        if (data !== contents && !(success && name === vars && data === next.files[vars]))
          throw Error('Terraform inputs changed');
      }
    }
    function save(value: Entry) {
      atomic(join(dir, 'journal.json'), JSON.stringify(value));
      atomic(
        join(c.queue, 'status', id + '.json'),
        JSON.stringify({
          phase: value.phase,
          resources: value.resources,
          vmid: entry.inventory?.vmid,
        }),
        0o640,
      );
    }
    async function inspect() {
      check();
      const target = await powerTarget(c, entry, raw, 'resize');
      if (!target.resize) throw Error('Resize unsupported');
      await target.resize(success ? to : from, to, !pending);
      check();
      return { target: target.target, identity: target.identity };
    }
    const observed = await inspect();
    const plan = pending ? undefined : resizePlan(dir, current, next);
    try {
      const expires = Date.now() + 15 * 60000;
      const digest = createHash('sha256')
        .update(JSON.stringify([mode, binding, observed, plan?.digest ?? pending?.review, expires]))
        .digest('hex');
      await confirm(
        [
          pending
            ? 'Verify task outcome, guest health and actual allocation in Proxmox. No provider changes will be submitted.'
            : 'The VM may restart. Verify recovery copies, stop writers and review the capacity change. Only CPU cores and dedicated RAM can change.',
          c.instance,
          observed.target,
          entry.request.name,
          id,
          from.cores +
            ' cores, ' +
            from.memory +
            ' GiB to ' +
            to.cores +
            ' cores, ' +
            to.memory +
            ' GiB',
          ...(plan?.addresses ?? []),
        ].join('\n'),
        [mode, c.instance, entry.request.name, digest].join(' '),
      );
      if (!isDeepStrictEqual(observed, await inspect()) || Date.now() >= expires)
        throw Error('Resize expired or guest changed');
      if (pending) {
        if (success) atomic(join(dir, vars), next.files[vars]);
        save({
          ...entry,
          resize: undefined,
          resources: success ? to : entry.resources,
          phase: 'disconnected',
          recoveryPoint: undefined,
        });
        return { phase: 'disconnected', resources: success ? to : from };
      }
      if (!plan) throw Error('Missing resize plan');
      plan.check();
      check();
      if (Date.now() >= expires) throw Error('Resize approval expired');
      save({
        ...entry,
        phase: 'resize-check',
        resize: { binding, from, to, review: digest, lineage, serial },
      });
      try {
        plan.apply();
      } catch {
        throw Error(
          'Uncertain resize. Inspect the provider and state before resolving. Do not retry',
        );
      }
      return { phase: 'resize-check', from, to };
    } finally {
      plan?.cleanup();
    }
  });
}
