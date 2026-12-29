import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { atomic, readRegular, requireDirectory } from '../manager/storage.js';
import { terraformExecutor, type Definition } from './runner.js';
import { inspectRemovalPlan, inspectResizePlan, removalInventory } from './review.js';

const stateLimit = 64 * 1024 ** 2;
export function removalPlan(dir: string, definition: Definition) {
  return reviewedPlan(dir, definition, undefined);
}
export function resizePlan(dir: string, current: Definition, next: Definition) {
  if (
    !next ||
    current.files['main.tf'] !== next.files['main.tf'] ||
    current.files['.terraform.lock.hcl'] !== next.files['.terraform.lock.hcl']
  )
    throw Error('Unexpected provider changes');
  return reviewedPlan(dir, current, next);
}
function reviewedPlan(dir: string, definition: Definition, next: Definition | undefined) {
  const filename = next ? 'resize.tfplan' : 'remove.tfplan';
  requireDirectory(dir, 0o077);
  const path = join(dir, 'terraform.tfstate');
  const bytes = readRegular(path, true, stateLimit);
  const state = JSON.parse(bytes.toString());
  removalInventory(state, definition.expected);
  const scratch = mkdtempSync(join(dir, next ? '.resize-' : '.removal-'));
  const run = terraformExecutor(scratch, definition);
  let uncertain = false;
  const cleanup = () => {
    if (!uncertain) rmSync(scratch, { recursive: true, force: true });
  };
  try {
    const guard = 'lifecycle { prevent_destroy = true }';
    const main = definition.files['main.tf'];
    if (main.split(guard).length !== definition.expected.length + 1)
      throw Error('Unrecognized resource protection');
    const trusted = {
      ...(next ?? definition).files,
      'main.tf':
        (next ? main : main.replaceAll(guard, '')) + '\nterraform {\n  backend "local" {}\n}\n',
    };
    for (const [name, data] of Object.entries(trusted)) {
      if (!['main.tf', 'terraform.tfvars.json', '.terraform.lock.hcl'].includes(name))
        throw Error('Unexpected module file');
      atomic(join(scratch, name), data);
    }
    // Reference the one authoritative state directly. Never copy it to the review directory.
    run(['init', '-input=false', '-lockfile=readonly', '-backend-config=path=' + path]);
    run([
      'plan',
      ...(next ? [] : ['-destroy']),
      '-input=false',
      '-lock-timeout=0s',
      '-out=' + filename,
    ]);
    const plan = join(scratch, filename);
    const original = readRegular(plan, true, stateLimit);
    function check() {
      if (
        !readRegular(path, true, stateLimit).equals(bytes) ||
        !readRegular(plan, true, stateLimit).equals(original)
      )
        throw Error('Reviewed inputs changed');
      for (const [name, data] of Object.entries(trusted))
        if (readRegular(join(scratch, name), true, stateLimit).toString() !== data)
          throw Error('Review directory changed');
      if (
        readdirSync(scratch).some(
          (name) =>
            !Object.hasOwn(trusted, name) &&
            !['.terraform', filename, '.terraform.lock.hcl'].includes(name),
        )
      )
        throw Error('Unexpected review file');
      const shown = JSON.parse(run(['show', '-json', filename]));
      return next
        ? inspectResizePlan(shown, state, definition.expected, next.expected)
        : inspectRemovalPlan(shown, state, definition.expected);
    }
    const addresses = check();
    return {
      addresses,
      digest: createHash('sha256').update(bytes).update(original).digest('hex'),
      cleanup,
      check,
      apply() {
        check();
        uncertain = true;
        run(['apply', '-input=false', '-lock-timeout=0s', filename]);
        uncertain = false;
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
