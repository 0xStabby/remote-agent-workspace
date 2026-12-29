import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { atomic, optional } from '../manager/storage.js';
import { inspectCreatePlan, type ExpectedCreate } from './review.js';

export type Definition = {
  files: Record<string, string>;
  expected: ExpectedCreate[];
  credentials: Record<string, string>;
  allocations: string[];
  summary: string[];
  quote?: string;
};

export function terraform(directory: string, definition: Definition) {
  const plan = 'review.tfplan';
  const run = terraformExecutor(directory, definition);
  function inspect() {
    return inspectCreatePlan(JSON.parse(run(['show', '-json', plan])), definition.expected);
  }
  return {
    prepare() {
      for (const [name, content] of Object.entries(definition.files)) {
        if (!['main.tf', 'terraform.tfvars.json', '.terraform.lock.hcl'].includes(name))
          throw new Error('Unexpected Terraform input');
        atomic(join(directory, name), content);
      }
      run(['init', '-input=false', '-lockfile=readonly']);
      run(['validate']);
      run(['plan', '-input=false', '-lock-timeout=0s', '-out=' + plan]);
      return inspect();
    },
    inputs() {
      for (const [name, content] of Object.entries(definition.files)) {
        if (readFileSync(join(directory, name), 'utf8') !== content)
          throw new Error('Changed Terraform inputs');
      }
      return {
        state: optional(join(directory, 'terraform.tfstate')),
        plan: readFileSync(join(directory, plan)),
      };
    },
    inspect,
    apply() {
      run(['apply', '-input=false', '-lock-timeout=0s', plan]);
    },
    output(): unknown {
      return JSON.parse(run(['output', '-json']));
    },
    reconcile() {
      run(['init', '-input=false', '-lockfile=readonly']);
      // A normal plan includes refresh. Exit 2 means changes and must stop recovery.
      run(['plan', '-detailed-exitcode', '-input=false', '-lock-timeout=0s']);
    },
  };
}

export function terraformExecutor(directory: string, definition: Definition) {
  return function run(args: string[]) {
    const result = spawnSync('terraform', args, {
      cwd: directory,
      encoding: 'utf8',
      timeout: 1800000,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        HOME: directory,
        PATH: process.env.PATH,
        TF_IN_AUTOMATION: '1',
        TF_INPUT: '0',
        CHECKPOINT_DISABLE: '1',
        ...definition.credentials,
      },
    });
    // Provider diagnostics and plan output can contain secrets.
    if (result.status !== 0 || result.error) throw new Error('Terraform ' + args[0] + ' failed');
    return result.stdout;
  };
}
