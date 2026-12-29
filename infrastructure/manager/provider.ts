// Trusted manager only. Browser and workspace code must never load provider runtimes.
import type { Compute, MachineRequest, MachineSpec, Resources } from '../../src/lib/machines.js';

export type ManagedMachine = {
  id: string;
  instance: string;
  provider: Compute;
  resourceId: string;
  region?: string;
  os: string;
  resources: Resources;
  harness: string;
  ownership: 'managed';
};
export type Lifecycle =
  'start' | 'stop' | 'restart' | 'resize' | 'snapshot' | 'restore' | 'destroy';
export type Change =
  | { action: 'create'; request: MachineRequest }
  | { action: Lifecycle; machine: ManagedMachine; options: unknown };
export type ReviewedPlan = {
  id: string;
  instance: string;
  digest: string;
  change: Change;
  summary: string[];
};
export interface ManagerProvider {
  readonly instance: string;
  readonly provider: Compute;
  readonly lifecycle: readonly Lifecycle[];
  list(): Promise<ManagedMachine[]>;
  options(): Promise<unknown>;
  validate(spec: MachineSpec): Promise<void>;
  plan(change: Change): Promise<ReviewedPlan>;
  provision(plan: ReviewedPlan, approvedDigest: string): Promise<ManagedMachine>;
  status(requestId: string): Promise<MachineRequest['phase']>;
  operate?(plan: ReviewedPlan, approvedDigest: string): Promise<void>;
}
