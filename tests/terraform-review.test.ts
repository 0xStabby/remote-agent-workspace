import { test, expect } from 'vitest';
import {
  inspectCreatePlan,
  approvalDigest,
  verifyApproval,
} from '../infrastructure/terraform/review.js';

const item = {
  address: 'terraform_data.example',
  type: 'terraform_data',
  provider_name: 'terraform.io/builtin/terraform',
  mode: 'managed',
  change: { actions: ['create'], before: null, after: { input: 'fixture' } },
};
const plan = {
  format_version: '1.2',
  terraform_version: '1.15.6',
  applyable: true,
  complete: true,
  errored: false,
  resource_changes: [item],
};
const expected = [
  {
    address: item.address,
    type: item.type,
    provider: item.provider_name,
    matches: (v: Record<string, unknown>) => v.input === 'fixture',
  },
];
test('a create plan must exactly match the approved addresses, actions and provider values', () => {
  expect(inspectCreatePlan(plan, expected)).toEqual([item.address]);
  for (const extra of [
    { complete: false },
    { errored: true },
    { resource_drift: [{}] },
    { deferred_changes: [{}] },
    { action_invocations: [{}] },
    { resource_changes: [] },
    { resource_changes: [item, item] },
    { resource_changes: [item, { ...item, address: 'unexpected' }] },
  ]) {
    expect(() => inspectCreatePlan({ ...plan, ...extra }, expected)).toThrow();
  }
  for (const extra of [
    { type: 'other' },
    { provider_name: 'other' },
    { previous_address: 'old' },
    { mode: 'data' },
    ...[
      { actions: ['delete', 'create'] },
      { actions: ['delete'] },
      { actions: ['update'] },
      { actions: ['no-op'] },
      { after: { input: 'other' } },
      { importing: { id: 'old' } },
      { before: {} },
    ].map((e) => ({ change: { ...item.change, ...e } })),
  ]) {
    expect(() =>
      inspectCreatePlan({ ...plan, resource_changes: [{ ...item, ...extra }] }, expected),
    ).toThrow();
  }
});
test('the exact saved plan, request, account, configuration and state bind a time-limited approval', () => {
  const inputs = {
    request: Buffer.from('request'),
    instance: 'east',
    configuration: Buffer.from('config'),
    plan: Buffer.from('plan'),
    state: null,
    expires: 5000,
  };
  const digest = approvalDigest(inputs);
  verifyApproval(inputs, digest, 4999);
  expect(() => verifyApproval(inputs, digest, 5000)).toThrow();
  for (const extra of [
    { instance: 'west' },
    { expires: 6000 },
    ...['request', 'state', 'configuration', 'plan'].map((k) => ({ [k]: Buffer.from('changed') })),
  ])
    expect(() => verifyApproval({ ...inputs, ...extra }, digest, 4999)).toThrow();
});
