import type { Host } from './rpc.js';
import { remote } from './remote.js';
const pools = new Map<string, { active: number; waiting: (() => void)[] }>();
const pending = new Map<string, Promise<any>>();
export function withPreviewSlot<T>(host: string, read: () => Promise<T>): Promise<T> {
  const pool = pools.get(host) ?? { active: 0, waiting: [] };
  pools.set(host, pool);
  return new Promise((resolve, reject) => {
    const start = () => {
      pool.active++;
      void Promise.resolve()
        .then(read)
        .then(resolve, reject)
        .finally(() => {
          pool.active--;
          const next = pool.waiting.shift();
          if (next) next();
          else if (!pool.active) pools.delete(host);
        });
    };
    if (pool.active < 4) start();
    else pool.waiting.push(start);
  });
}
export async function retryPreviewRead<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (
        attempt >= 2 ||
        !(error instanceof Error) ||
        error.message !== 'Remote operation unavailable'
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}
export function readPreview(
  host: Host,
  path: string,
  op: 'read' | 'artifactRead' | 'artifactPage' | 'artifactInfo' | 'imageRead',
  page?: number,
  pageText?: boolean,
) {
  const key = JSON.stringify([host.id, host.target, op, path, page, pageText]);
  const existing = pending.get(key);
  if (existing) return existing;
  // Bound read-only SSH starts and share simultaneous reads of the same image.
  // Mutation operations keep their existing execution and reconciliation rules.
  const result = withPreviewSlot(host.target, () =>
    retryPreviewRead(() =>
      remote(
        { ...host, roots: ['/'] },
        '/',
        page === undefined ? { op, path } : { op, path, page, pageText },
      ),
    ),
  );
  pending.set(key, result);
  void result.then(
    () => pending.delete(key),
    () => pending.delete(key),
  );
  return result;
}
