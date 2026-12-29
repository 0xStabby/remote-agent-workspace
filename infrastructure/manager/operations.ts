import { resources } from './resources.js';
import { snapshotName, taskId } from '../providers/proxmox/checkpoints.js';
import { isDeepStrictEqual } from 'node:util';
import { powerState } from '../../server/power.js';
import { reviewAccess } from './disconnect.js';
import type { Enrollment, Report } from './enrollment.js';
import { join } from 'node:path';
import { existsSync, readdirSync, mkdirSync } from 'node:fs';
import { z } from 'zod';
import { record, instanceId } from '../../server/providers.js';
import { phases, enrollmentSteps, mobileChecks } from '../../src/lib/machines.js';
import { approvalDigest, verifyApproval } from '../terraform/review.js';
import { terraform, type Definition } from '../terraform/runner.js';
import {
  atomic,
  locked,
  optional,
  privateDirectory,
  readRegular,
  requireDirectory,
} from './storage.js';

export type Request = z.infer<typeof record>;
export const settings = z.object({
  provider: z.enum(['proxmox', 'vultr', 'hcloud', 'digitalocean', 'aws']),
  instance: instanceId,
  queue: z.string().startsWith('/'),
});
export type Account = z.infer<typeof settings>;
export type Driver = {
  define: (job: Request, mode?: Command) => Promise<Definition>;
  verifyOutput: (
    job: Request,
    output: unknown,
  ) => { resourceId: string; address?: string; vmid?: number };
};
const uuid = z.string().uuid();
export const journal = z.object({
  request: record,
  phase: z.enum(phases),
  expiresAt: z.number().int().positive().optional(),
  step: z.enum(enrollmentSteps).optional(),
  mobile: z.enum(mobileChecks).optional(),
  allocations: z.array(z.string()),
  resources: resources.optional(),
  resize: z
    .object({
      from: resources,
      to: resources,
      review: z.string(),
      lineage: z.guid(),
      serial: z.number().int(),
      binding: z.string(),
    })
    .optional(),
  recoveryPoint: snapshotName.optional(),
  checkpoints: z
    .array(
      z.object({
        name: snapshotName,
        time: z.number().int().positive(),
        parent: snapshotName.optional(),
      }),
    )
    .max(100)
    .optional(),
  checkpoint: z
    .object({
      name: snapshotName,
      action: z.enum(['create', 'restore']),
      started: z.number().int().positive(),
      parent: snapshotName.optional(),
      binding: z.string(),
      receipt: taskId.optional(),
    })
    .optional(),
  removal: z
    .object({
      digest: z.string(),
      work: z.string(),
      lineage: z.guid(),
      serial: z.number().int(),
      started: z.number().int(),
      addresses: z.array(z.string()),
    })
    .optional(),
  review: z
    .object({
      digest: z.string(),
      expires: z.number().int(),
      summary: z.array(z.string()),
      quote: z.string().optional(),
    })
    .optional(),
  inventory: z
    .object({ resourceId: z.string(), address: z.string().optional(), vmid: z.number().optional() })
    .optional(),
});
export type Entry = z.infer<typeof journal>;
export type Command = 'plan' | 'approve' | 'decline' | 'recover' | 'status';
export function manager(base: string, account: Account, driver: Driver, run = terraform) {
  const { provider, instance, queue } = settings.parse(account);
  const root = privateDirectory(
    join(privateDirectory(join(privateDirectory(base), provider)), instance),
  );
  const status = join(queue, 'status'),
    requests = join(queue, 'requests');
  requireDirectory(queue, 0o022);
  requireDirectory(status, 0o022);
  requireDirectory(requests, 0o002);
  const local = (id: string) => join(root, uuid.parse(id));
  function read(id: string) {
    const data = optional(join(local(id), 'journal.json'));
    if (!data) return;
    const entry = journal.parse(JSON.parse(data.toString()));
    if (entry.request.id !== id) throw new Error('Mismatched journal');
    return entry;
  }
  function entries() {
    return readdirSync(root)
      .filter((name) => uuid.safeParse(name).success)
      .map((id) => {
        const entry = read(id);
        if (!entry) throw new Error('Incomplete manager journal');
        return entry;
      });
  }
  function publish(entry: Entry) {
    const phase = entry.phase === 'provisioning' ? 'check' : entry.phase;
    atomic(
      join(status, entry.request.id + '.json'),
      JSON.stringify({
        phase,
        step: entry.step,
        resources: entry.resources,
        expiresAt: entry.expiresAt,
        mobile: entry.mobile,
        vmid: entry.inventory?.vmid,
      }),
      0o640,
    );
  }
  function save(entry: Entry) {
    atomic(join(local(entry.request.id), 'journal.json'), JSON.stringify(entry));
    if (entry.phase === 'provisioning') {
      atomic(
        join(status, entry.request.id + '.json'),
        JSON.stringify({ phase: entry.phase }),
        0o640,
      );
    } else publish(entry);
  }
  function request(id: string) {
    const bytes = readRegular(join(requests, id + '.json'), false, 4096);
    const job = record.parse(JSON.parse(bytes.toString()));
    if (job.id !== id || ('provider' in job ? job.provider : 'proxmox') !== provider)
      throw new Error('Unexpected request');
    return { job, bytes };
  }
  function checkAvailable(job: Request, allocations: string[]) {
    for (const other of entries()) {
      if (other.request.id === job.id || other.phase === 'declined') continue;
      if (
        other.request.name === job.name ||
        (other.phase !== 'removed' && other.allocations.some((a) => allocations.includes(a)))
      )
        throw new Error('Name or allocation already reserved');
    }
  }
  async function register(
    id: string,
    verify: (
      dir: string,
      job: Enrollment,
      progress: (step: Report) => void,
    ) => Promise<'ready' | 'sign-in'>,
    remoteControl = false,
  ) {
    return locked(root, async () => {
      const entry = read(id);
      if (
        !entry?.inventory ||
        !['enroll', 'sign-in', 'ready', 'disconnected'].includes(entry.phase)
      )
        throw new Error('No provisioned guest');
      if (entry.expiresAt) throw Error('Disconnect the leased guest before re-enrollment');
      const powerFile = join(local(id), 'power.json');
      if (
        existsSync(powerFile) &&
        ['scheduled', 'check'].includes(
          powerState.parse(JSON.parse(readRegular(powerFile, true).toString()).view).phase,
        )
      )
        throw Error('Resolve power operations before re-enrollment');
      const guest = { id, name: entry.request.name, inventory: entry.inventory };
      const progress = (step: Report) => {
        entry.recoveryPoint = undefined;
        entry.step = step;
        entry.phase = step === 'login' ? 'sign-in' : 'enroll';
        save(entry);
      };
      const phase = await verify(local(id), guest, progress);
      save({
        ...entry,
        recoveryPoint: undefined,
        phase,
        mobile: remoteControl ? (entry.mobile ?? 'pending') : undefined,
      });
      return { phase, step: entry.step };
    });
  }
  async function confirmedMobile(id: string) {
    return locked(root, async () => {
      const entry = read(id);
      if (!entry?.inventory || entry.phase !== 'ready' || entry.mobile !== 'pending')
        throw new Error('No pending mobile verification');
      save({ ...entry, mobile: 'confirmed' });
      return { mobile: 'confirmed' };
    });
  }
  async function execute(command: Command, id: string, approval?: string) {
    return locked(root, async () => {
      const path = local(id);
      let entry = read(id);
      if (command === 'status') {
        if (!entry) throw new Error('No local record');
        publish(entry);
        return { ...entry, phase: entry.phase === 'provisioning' ? 'check' : entry.phase };
      }
      const { job, bytes } = request(id);
      if (entry && JSON.stringify(entry.request) !== JSON.stringify(job))
        throw new Error('Changed request');
      if (!entry && (existsSync(path) || existsSync(join(status, id + '.json'))))
        throw new Error('Untracked operation, inspect before proceeding');
      if (command === 'recover') {
        if (!entry || !['check', 'provisioning'].includes(entry.phase))
          throw new Error('No interrupted apply');
      } else if (entry && entry.phase !== 'review' && entry.phase !== 'queued')
        throw new Error('Already handled, inspect status');
      if (!entry) {
        if (command !== 'plan' && command !== 'decline') throw new Error('Review required');
        mkdirSync(path, { mode: 0o700 });
        entry = { request: job, phase: 'queued', allocations: [] };
        save(entry);
      }
      if (command === 'decline') {
        save({ ...entry, phase: 'declined', review: undefined });
        return { phase: 'declined' };
      }
      if (command === 'approve' && (!approval || approval !== entry.review?.digest))
        throw new Error('Approval does not match review');
      if (command === 'plan') {
        if (existsSync(join(path, 'terraform.tfstate')))
          throw new Error('Existing state requires inspection');
        entry = { ...entry, phase: 'queued', review: undefined };
        save(entry);
      }
      let definition: Definition;
      try {
        definition = await driver.define(job, command);
        if (command === 'approve' && definition.quote !== entry.review?.quote)
          throw new Error('Provider price or specifications changed. Review again.');
      } catch (error) {
        if (command === 'approve') save({ ...entry, phase: 'queued', review: undefined });
        throw error;
      }
      checkAvailable(job, definition.allocations);
      const tf = run(path, definition);
      const quote = command === 'recover' ? entry.review?.quote : definition.quote;

      const binding = (expires: number) => ({
        instance: provider + '/' + instance,
        request: bytes,
        expires,
        ...tf.inputs(),
        configuration: Buffer.from(
          JSON.stringify([
            account,
            definition.files,
            definition.credentials,
            definition.allocations,
            ...(quote ? [quote] : []),
          ]),
        ),
      });
      if (command === 'plan') {
        const addresses = tf.prepare();
        const expires = Date.now() + 15 * 60 * 1000;
        const digest = approvalDigest(binding(expires));
        const review = { digest, expires, quote, summary: [...definition.summary, ...addresses] };
        save({ request: job, phase: 'review', allocations: definition.allocations, review });
        return review;
      }
      if (command === 'approve') {
        if (!entry.review || !approval) throw new Error('Review required');
        tf.inspect();
        verifyApproval(binding(entry.review.expires), approval);
        if (!request(id).bytes.equals(bytes)) throw new Error('Changed request');
        save({ ...entry, phase: 'provisioning' });
      } else if (command === 'recover') {
        if (!entry.review) throw new Error('Missing original review');
        const original = binding(entry.review.expires);
        // Creation always starts with no state. Recovery checks the original
        // approval but never authorizes another mutation, even after expiry.
        if (approvalDigest({ ...original, state: null }) !== entry.review.digest)
          throw new Error('Changed recovery inputs');
        tf.reconcile();
      } else throw new Error('Unsupported action');
      try {
        if (command === 'approve') tf.apply();
        const inventory = driver.verifyOutput(job, tf.output());
        const complete = { ...entry, inventory, phase: 'enroll' as const };
        save(complete);
        return { phase: complete.phase, resourceId: inventory.resourceId };
      } catch {
        save({ ...entry, phase: 'check' });
        throw new Error('Uncertain result. Inspect provider and state before recovery.');
      }
    });
  }
  return {
    execute,
    register,
    confirmedMobile,
    lease: (
      id: string,
      minutes: number,
      confirm: (message: string, phrase: string) => Promise<void>,
    ) =>
      locked(root, async () => {
        const entry = read(id);
        if (
          !entry?.inventory ||
          !entry.review ||
          entry.phase !== 'ready' ||
          !isDeepStrictEqual(request(id).job, entry.request)
        )
          throw Error('Registered guest required');
        const expiresAt = Date.now() + z.number().int().min(1).max(43200).parse(minutes) * 60000;
        await reviewAccess(account, local(id), entry, confirm, expiresAt);
        save({ ...entry, expiresAt });
        return { id, expiresAt };
      }),
    disconnect: (id: string, confirm: (message: string, phrase: string) => Promise<void>) =>
      locked(root, async () => {
        const entry = read(id);
        if (!entry?.inventory || !['ready', 'disconnected'].includes(entry.phase))
          throw Error('Expected a registered guest');
        await reviewAccess(account, local(id), entry, confirm);
        save({
          ...entry,
          phase: 'disconnected',
          expiresAt: undefined,
          step: undefined,
          mobile: undefined,
        });
        return { phase: 'disconnected', name: entry.request.name, retained: true };
      }),
    root,
    list: () =>
      locked(root, async () =>
        entries().map((e) => ({ ...e, phase: e.phase === 'provisioning' ? 'check' : e.phase })),
      ),
  };
}
