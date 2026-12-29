import type { Operation } from './adapters/types.js';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RpcMessage } from './rpc.js';

type Source = {
  host: { id: string };
  state: string;
  request(method: Operation, params?: unknown): Promise<any>;
};
type Retry = { turnId: string; attempt: number; due: number; sent: boolean };
export type RecoveryState = { enabledAt: number; retries: Record<string, Retry> };
const capacity = (error: any) =>
  typeof error?.message === 'string' &&
  /\b(?:selected model is at capacity|model (?:is (?:temporarily )?)?(?:at capacity|temporarily overloaded))\b/i.test(
    error.message,
  );

// Only identifiers and retry bookkeeping are stored; Codex owns all history.
export function recoveryFile(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const state: RecoveryState = existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : { enabledAt: Date.now(), retries: {} };
  const save = () => {
    writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600 });
    renameSync(path + '.tmp', path);
  };
  save();
  return { state, save };
}

export class CapacityRecovery {
  private running = new Set<string>();
  private stopped = false;
  private active = new Map<string, Set<string>>();
  private scanned = new Map<string, number>();
  private cancelled = new Set<string>();
  constructor(
    private state: RecoveryState,
    private save: () => void,
    private report: (host: string, threadId: string, status: string) => void = () => {},
    private now = Date.now,
  ) {}
  close() {
    this.stopped = true;
  }
  cancel(host: string, threadId: string) {
    const key = host + ':' + threadId;
    this.cancelled.add(key);
    const retry = this.state.retries[key];
    if (retry && !retry.sent) {
      retry.sent = true;
      this.save();
    }
  }
  event(host: string, m: RpcMessage) {
    const id = m.params?.threadId;
    if (typeof id !== 'string') return;
    if (['thread/archived', 'thread/deleted', 'turn/started'].includes(m.method || ''))
      this.cancel(host, id);
  }
  async scan(source: Source) {
    const host = source.host.id;
    if (this.stopped || source.state !== 'online' || this.running.has(host)) return;
    this.running.add(host);
    const started = this.now(),
      previous = this.active.get(host) || new Set<string>(),
      active = new Set<string>();
    const cutoff = (this.scanned.get(host) || this.state.enabledAt) - 60000;
    try {
      let cursor: string | undefined;
      const cursors = new Set<string>();
      do {
        if (this.stopped || source.state !== 'online') return;
        const page = await source.request('listSessions', {
          limit: 100,
          cursor,
          archived: false,
          sourceKinds: [],
          sortKey: 'updated_at',
          useStateDbOnly: true,
        });
        for (const thread of page.data) {
          if (this.stopped || source.state !== 'online') return;
          if (thread.parentThreadId || thread.canAcceptDirectInput === false) continue;
          if (thread.status?.type === 'active') {
            active.add(thread.id);
            continue;
          }
          const retry = this.state.retries[host + ':' + thread.id];
          if (
            thread.updatedAt * 1000 < cutoff &&
            !previous.has(thread.id) &&
            (!retry || retry.sent)
          )
            continue;
          try {
            await this.inspect(source, thread.id);
          } catch {
            /* Read failure: try again on the next scan. */ active.add(thread.id);
          }
        }
        cursor = page.nextCursor || undefined;
        if (cursor && cursors.has(cursor)) return;
        if (cursor) cursors.add(cursor);
      } while (cursor);
      this.active.set(host, active);
      this.scanned.set(host, started);
    } catch {
      /* Disconnected hosts are checked after reconnect. */
    } finally {
      this.running.delete(host);
    }
  }
  private async latest(source: Source, threadId: string) {
    const page = await source.request('listTurns', {
      threadId,
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'notLoaded',
    });
    return page.data?.[0];
  }
  private async inspect(source: Source, threadId: string) {
    const key = source.host.id + ':' + threadId,
      turn = await this.latest(source, threadId);
    if (this.stopped || !turn) return;
    let retry = this.state.retries[key];
    if (turn.status !== 'failed' || !capacity(turn.error)) {
      if (retry && (turn.status === 'completed' || turn.status === 'interrupted')) {
        delete this.state.retries[key];
        this.save();
      } else if (retry && !retry.sent) {
        retry.sent = true;
        this.save();
      }
      return;
    }
    if (retry?.turnId !== turn.id) {
      // Do not revive historical abandoned failures when first enabling recovery.
      if ((turn.completedAt ?? turn.startedAt ?? 0) * 1000 < this.state.enabledAt) return;
      const attempt = retry ? retry.attempt + 1 : 1;
      retry = {
        turnId: turn.id,
        attempt,
        due: this.now() + Math.min(300000, 30000 * 2 ** Math.min(attempt - 1, 4)),
        sent: false,
      };
      this.state.retries[key] = retry;
      this.cancelled.delete(key);
      this.save();
      this.report(source.host.id, threadId, 'scheduled');
    }
    if (retry.sent || this.now() < retry.due || this.cancelled.has(key)) return;
    // Resume attaches to the existing daemon thread; no settings are overridden.
    const resumed = await source.request('resumeSession', { threadId, excludeTurns: true });
    if (
      this.stopped ||
      this.cancelled.has(key) ||
      !['idle', 'systemError'].includes(resumed.thread?.status?.type) ||
      resumed.thread?.canAcceptDirectInput === false
    )
      return;
    const current = await this.latest(source, threadId);
    if (
      this.stopped ||
      this.cancelled.has(key) ||
      current?.id !== retry.turnId ||
      current.status !== 'failed' ||
      !capacity(current.error)
    )
      return;
    // Commit before sending: a lost response or process restart must never replay
    // a mutation whose outcome is unknown. A new confirmed capacity failure gets
    // its own turn id and can be retried normally.
    retry.sent = true;
    this.save();
    try {
      await source.request('send', {
        threadId,
        input: [{ type: 'text', text: 'continue', text_elements: [] }],
      });
      this.report(source.host.id, threadId, 'continued');
    } catch {
      this.report(source.host.id, threadId, 'send-outcome-unknown');
    }
  }
}
