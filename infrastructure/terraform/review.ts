import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const resource = z.object({
  address: z.string(),
  mode: z.string(),
  type: z.string(),
  provider_name: z.string(),
  previous_address: z.never().optional(),
  deposed: z.never().optional(),
  change: z.object({
    actions: z.array(z.string()).length(1),
    before: z.unknown(),
    after_unknown: z.unknown().optional(),
    after: z.unknown(),
    importing: z.never().optional(),
    generated_config: z.never().optional(),
  }),
});
const none = z.array(z.unknown()).max(0).optional();
const planSchema = z.object({
  format_version: z.literal('1.2'),
  terraform_version: z.literal('1.15.6'),
  applyable: z.literal(true),
  complete: z.literal(true),
  errored: z.literal(false),
  deferred_changes: none,
  resource_drift: none,
  action_invocations: none,
  resource_changes: z.array(resource),
});
export type ExpectedCreate = {
  address: string;
  type: string;
  provider: string;
  matches: (values: Record<string, unknown>) => boolean;
};

// Expectations come from the trusted provider, never from the plan or web client.
export function inspectCreatePlan(raw: unknown, expected: readonly ExpectedCreate[]) {
  const result = planSchema.safeParse(raw);
  if (!result.success) throw new Error('Unsupported, incomplete or unsafe Terraform plan');
  const remaining = new Map(expected.map((e) => [e.address, e]));
  if (!remaining.size || remaining.size !== expected.length)
    throw new Error('Invalid create expectations');
  const seen = new Set<string>();
  for (const item of result.data.resource_changes) {
    if (seen.has(item.address)) throw new Error('Duplicate resource address');
    seen.add(item.address);
    if (item.change.actions[0] === 'no-op') continue;
    const entry = remaining.get(item.address);
    const after = item.change.after;
    if (
      !entry ||
      item.change.actions[0] !== 'create' ||
      item.change.before !== null ||
      item.mode !== 'managed' ||
      item.type !== entry.type ||
      item.provider_name !== entry.provider ||
      !after ||
      typeof after !== 'object' ||
      Array.isArray(after) ||
      !entry.matches(after as Record<string, unknown>)
    )
      throw new Error('Unexpected Terraform change');
    remaining.delete(item.address);
  }
  if (remaining.size) throw new Error('Missing expected resources');
  return expected.map((e) => e.address);
}

export type ReviewInputs = {
  instance: string;
  request: Buffer;
  configuration: Buffer;
  state: Buffer | null;
  plan: Buffer;
  expires: number;
};
export function approvalDigest(input: ReviewInputs) {
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  return hash(
    Buffer.from(
      JSON.stringify([
        'raw-create-v1',
        input.instance,
        hash(input.request),
        hash(input.configuration),
        input.state === null ? null : hash(input.state),
        hash(input.plan),
        input.expires,
      ]),
    ),
  );
}
export function verifyApproval(inputs: ReviewInputs, approval: string, now = Date.now()) {
  if (
    !Number.isSafeInteger(inputs.expires) ||
    inputs.expires <= now ||
    approvalDigest(inputs) !== approval
  )
    throw new Error('Review expired or changed. Generate a fresh plan.');
}

const destroyState = z.object({
  version: z.literal(4),
  serial: z.number().int().positive(),
  lineage: z.guid(),
  resources: z.array(
    z.object({
      mode: z.literal('managed'),
      module: z.never().optional(),
      name: z.string(),
      type: z.string(),
      provider: z.string(),
      instances: z
        .array(
          z.object({
            index_key: z.never().optional(),
            deposed: z.never().optional(),
            status: z.never().optional(),
            attributes: z.record(z.string(), z.unknown()),
          }),
        )
        .length(1),
    }),
  ),
});
export function removalInventory(raw: unknown, expected: readonly ExpectedCreate[]) {
  const state = destroyState.parse(raw);
  const remaining = new Map(expected.map((e) => [e.address, e]));
  if (!expected.length || remaining.size !== expected.length)
    throw Error('Invalid removal expectations');
  const items = new Map<string, Record<string, unknown>>();
  for (const resource of state.resources) {
    const address = resource.type + '.' + resource.name;
    const entry = remaining.get(address),
      attrs = resource.instances[0].attributes;
    if (
      !entry ||
      entry.type !== resource.type ||
      resource.provider !== 'provider["' + entry.provider + '"]' ||
      typeof attrs.id !== 'string' ||
      !attrs.id ||
      !entry.matches(attrs)
    )
      throw Error('Unexpected resource in manager state');
    remaining.delete(address);
    items.set(address, attrs);
  }
  if (remaining.size) throw Error('Missing managed resource');
  return items;
}
export function inspectRemovalPlan(
  raw: unknown,
  state: unknown,
  expected: readonly ExpectedCreate[],
) {
  const plan = planSchema.parse(raw);
  const items = removalInventory(state, expected);
  for (const change of plan.resource_changes) {
    const entry = expected.find((e) => e.address === change.address);
    const original = items.get(change.address);
    const before = z.record(z.string(), z.unknown()).parse(change.change.before);
    if (
      !entry ||
      !original ||
      change.mode !== 'managed' ||
      entry.provider !== change.provider_name ||
      entry.type !== change.type ||
      change.change.actions[0] !== 'delete' ||
      change.change.after !== null ||
      before.id !== original.id ||
      ['firewall_group_id', 'initialization', 'network_device'].some(
        (key) => !isDeepStrictEqual(before[key], original[key]),
      ) ||
      !entry.matches(before)
    )
      throw Error('Unsafe removal plan');
    items.delete(change.address);
  }
  if (items.size) throw Error('Incomplete removal plan');
  return expected.map((e) => e.address);
}

function unknownValue(value: unknown): boolean {
  return (
    value === true ||
    (!!value && typeof value === 'object' && Object.values(value).some(unknownValue))
  );
}
// A resize must preserve every field except CPU cores and dedicated memory.
export function inspectResizePlan(
  raw: unknown,
  state: unknown,
  expected: readonly ExpectedCreate[],
  next: readonly ExpectedCreate[],
) {
  const plan = planSchema.parse(raw);
  const items = removalInventory(state, expected);
  const address = 'proxmox_virtual_environment_vm.guest';
  let updated = false;
  for (const item of plan.resource_changes) {
    if (unknownValue(item.change.after_unknown)) throw Error('Unknown values in resize plan');
    const original = items.get(item.address);
    const entry = expected.find((e) => e.address === item.address);
    const afterEntry = next.find((e) => e.address === item.address);
    if (
      !entry ||
      !afterEntry ||
      !original ||
      item.mode !== 'managed' ||
      item.provider_name !== entry.provider ||
      item.type !== entry.type ||
      afterEntry.provider !== entry.provider ||
      afterEntry.type !== item.type
    )
      throw Error('Unexpected resize resource');
    const before = z.record(z.string(), z.unknown()).parse(item.change.before);
    const after = z.record(z.string(), z.unknown()).parse(item.change.after);
    if (
      before.id !== original.id ||
      after.id !== original.id ||
      !entry.matches(before) ||
      !afterEntry.matches(after)
    )
      throw Error('Resize identity changed');
    if (item.address === address) {
      if (item.change.actions[0] !== 'update' || updated)
        throw Error('Expected exactly one in-place resize');
      const blocks = z.object({
        cpu: z.array(z.object({ cores: z.number().int() })).length(1),
        memory: z.array(z.object({ dedicated: z.number().int() })).length(1),
      });
      const change = blocks.parse(after);
      const wanted = structuredClone(before);
      blocks.parse(before);
      (wanted.cpu as { cores: number }[])[0].cores = change.cpu[0].cores;
      (wanted.memory as { dedicated: number }[])[0].dedicated = change.memory[0].dedicated;
      if (
        isDeepStrictEqual(wanted, before) ||
        !isDeepStrictEqual(wanted, after) ||
        !isDeepStrictEqual(original.network_device, before.network_device) ||
        !isDeepStrictEqual(original.disk, before.disk) ||
        !isDeepStrictEqual(original.initialization, before.initialization)
      )
        throw Error('Unrelated resize changes');
      updated = true;
    } else if (item.change.actions[0] !== 'no-op' || !isDeepStrictEqual(before, after))
      throw Error('Unexpected change during resize');
    items.delete(item.address);
  }
  if (items.size || !updated) throw Error('Missing resize resources');
  return [address];
}
