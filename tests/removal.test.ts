import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectRemovalPlan, removalInventory } from '../infrastructure/terraform/review.js';
import { terraform } from '../infrastructure/terraform/runner.js';
import { removalPlan } from '../infrastructure/terraform/removal.js';
const provider = 'terraform.io/builtin/terraform',
  type = 'terraform_data',
  address = type + '.guest';
const expected = [
  {
    address,
    provider,
    type,
    matches: (r: Record<string, unknown>) =>
      r.input === 'fixture' || (r.input as { value?: string })?.value === 'fixture',
  },
];
const before = { input: 'fixture', id: randomUUID() };
const resource = {
  name: 'guest',
  type,
  provider: 'provider["' + provider + '"]',
  mode: 'managed',
  instances: [{ attributes: before }],
};
const state = { version: 4, serial: 1, lineage: randomUUID(), resources: [resource] };
const item = {
  address,
  type,
  provider_name: provider,
  mode: 'managed',
  change: { before, after: null, actions: ['delete'] },
};
const plan = {
  format_version: '1.2',
  terraform_version: '1.15.6',
  complete: true,
  applyable: true,
  errored: false,
  resource_changes: [item],
};
test('only exact reviewed deletions are allowed', () => {
  expect(inspectRemovalPlan(plan, state, expected)).toEqual([address]);
  for (const resource_changes of [
    [],
    [item, item],
    [{ ...item, address: 'other' }],
    [{ ...item, previous_address: 'other' }],
    [{ ...item, change: { ...item.change, actions: ['delete', 'create'] } }],
    [{ ...item, change: { ...item.change, before: { ...before, id: 'other' } } }],
  ]) {
    expect(() => inspectRemovalPlan({ ...plan, resource_changes }, state, expected)).toThrow();
  }
  expect(() => inspectRemovalPlan({ ...plan, resource_drift: [item] }, state, expected)).toThrow();
  for (const resources of [
    [],
    [resource, resource],
    [{ ...resource, module: 'other' }],
    [{ ...resource, instances: [{ attributes: before, deposed: 'old' }] }],
  ]) {
    expect(() => removalInventory({ ...state, resources }, expected)).toThrow();
  }
});
test.runIf(process.env.RAW_TEST_TERRAFORM === '1')(
  'local terraform_data deletes only the reviewed fixture with the original state and protected source',
  () => {
    const old = process.umask(0o077);
    const dir = mkdtempSync(join(tmpdir(), 'raw-removal-'));
    const main =
      'resource "terraform_data" "guest" {\n input = "fixture"\n lifecycle { prevent_destroy = true }\n}\n';
    const definition = {
      files: { 'main.tf': main },
      credentials: {},
      expected,
      allocations: [],
      summary: [],
    };
    const tf = terraform(dir, definition);
    try {
      tf.prepare();
      tf.apply();
      const path = join(dir, 'terraform.tfstate');
      const original = readFileSync(path);
      const first = removalPlan(dir, definition);
      expect(first.addresses).toEqual([address]);
      expect(readFileSync(path)).toEqual(original);
      const scratch = join(
        dir,
        readdirSync(dir).find((n) => n.startsWith('.removal-'))!,
      );
      expect(existsSync(join(scratch, 'terraform.tfstate'))).toBe(false);
      writeFileSync(join(scratch, 'remove.tfplan'), 'tampered');
      expect(() => first.apply()).toThrow(/inputs changed/);
      first.cleanup();
      const final = removalPlan(dir, definition);
      final.apply();
      final.cleanup();
      const now = JSON.parse(readFileSync(path, 'utf8'));
      expect(now.lineage).toBe(JSON.parse(original.toString()).lineage);
      expect(now.resources).toEqual([]);
      expect(readFileSync(join(dir, 'main.tf'), 'utf8')).toBe(main);
      expect(readdirSync(dir).some((n) => n.startsWith('.removal-'))).toBe(false);
    } finally {
      process.umask(old);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
