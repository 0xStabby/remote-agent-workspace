import { acp } from './acp.js';
import { codex } from './codex.js';
import type { HarnessAdapter } from './types.js';

// Only trusted, bundled implementations can be selected by host inventories.
export function registry(adapters: readonly HarnessAdapter[]) {
  const installed = new Map<string, HarnessAdapter>();
  for (const adapter of adapters) {
    if (installed.has(adapter.id)) throw new Error('Duplicate harness adapter: ' + adapter.id);
    installed.set(adapter.id, adapter);
  }
  return {
    has: (id: string) => installed.has(id),
    get(id = 'codex') {
      const adapter = installed.get(id);
      if (!adapter) throw new Error('Unknown harness adapter: ' + id);
      return adapter;
    },
  };
}
export const harnesses = registry([codex, acp('claude'), acp('hermes')]);
