import { describe, it, expect, vi } from 'vitest';
import { CapacityRecovery, type RecoveryState, recoveryFile } from '../server/capacity-recovery.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
function fixture() {
  let now = 100000;
  const state: RecoveryState = { enabledAt: now, retries: {} };
  const turn: any = {
    id: 'failure1',
    status: 'failed',
    error: { message: 'Selected model is at capacity. Please try a different model.' },
    completedAt: 100,
  };
  const thread: any = {
    id: 't',
    updatedAt: 100,
    status: { type: 'idle' },
    canAcceptDirectInput: true,
  };
  const calls: { method: string; params: any }[] = [];
  const source = {
    host: { id: 'a' },
    state: 'online',
    request: vi.fn(async (method: string, params: any): Promise<any> => {
      calls.push({ method, params });
      if (method === 'listSessions') return { data: [thread], nextCursor: null };
      if (method === 'listTurns') return { data: [{ ...turn }] };
      if (method === 'resumeSession') return { thread };
      return { turn: { id: 'new' } };
    }),
  };
  const save = vi.fn(),
    report = vi.fn();
  const make = () => new CapacityRecovery(state, save, report, () => now);
  const recovery = make();
  return {
    state,
    turn,
    thread,
    source,
    calls,
    save,
    report,
    recovery,
    make,
    advance: (ms: number) => (now += ms),
    sends: () => calls.filter((c) => c.method === 'send'),
  };
}
describe('server-side capacity recovery', () => {
  it('sends exactly continue once, after 30 seconds, without any settings overrides', async () => {
    const f = fixture();
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(0);
    f.advance(29999);
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(0);
    f.advance(1);
    await Promise.all([f.recovery.scan(f.source), f.recovery.scan(f.source)]);
    expect(f.sends()).toEqual([
      {
        method: 'send',
        params: { threadId: 't', input: [{ type: 'text', text: 'continue', text_elements: [] }] },
      },
    ]);
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(1);
  });
  it('continues a confirmed capacity failure when the daemon remains in systemError', async () => {
    const f = fixture();
    f.thread.status.type = 'systemError';
    f.turn.error.codexErrorInfo = 'serverOverloaded';
    await f.recovery.scan(f.source);
    f.advance(30000);
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(1);
    expect(f.sends()[0].params.input[0].text).toBe('continue');
  });
  it('does not send if resume reports active or notLoaded despite failed history', async () => {
    for (const status of ['active', 'notLoaded']) {
      const f = fixture();
      await f.recovery.scan(f.source);
      f.advance(30000);
      const original = f.source.request.getMockImplementation()!;
      f.source.request.mockImplementation(async (m, p) =>
        m === 'resumeSession'
          ? { thread: { ...f.thread, status: { type: status } } }
          : original(m, p),
      );
      await f.recovery.scan(f.source);
      expect(f.sends()).toHaveLength(0);
    }
  });
  it('backs off repeated confirmed capacity failures', async () => {
    const f = fixture();
    await f.recovery.scan(f.source);
    f.advance(30000);
    await f.recovery.scan(f.source);
    f.turn.id = 'failure2';
    f.turn.completedAt = 130;
    await f.recovery.scan(f.source);
    f.advance(59000);
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(1);
    f.advance(1000);
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(2);
  });
  for (const status of ['completed', 'interrupted', 'inProgress'])
    it(`never continues a ${status} turn`, async () => {
      const f = fixture();
      f.turn.status = status;
      await f.recovery.scan(f.source);
      f.advance(60000);
      await f.recovery.scan(f.source);
      expect(f.sends()).toHaveLength(0);
    });
  it('ignores unrelated errors and historical failures', async () => {
    const f = fixture();
    f.turn.error.message = 'Permission denied';
    await f.recovery.scan(f.source);
    f.turn.error.message = 'Selected model is at capacity.';
    f.turn.completedAt = 99;
    await f.recovery.scan(f.source);
    f.advance(60000);
    await f.recovery.scan(f.source);
    expect(f.state.retries).toEqual({});
  });
  it('does not interfere with a resumed or manually cancelled conversation', async () => {
    const f = fixture();
    await f.recovery.scan(f.source);
    f.advance(30000);
    f.recovery.cancel('a', 't');
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(0);
  });
  it('rechecks latest history after resume, including work started by another client', async () => {
    const f = fixture();
    await f.recovery.scan(f.source);
    f.advance(30000);
    const original = f.source.request.getMockImplementation()!;
    f.source.request.mockImplementation(async (m, p) => {
      const result = await original(m, p);
      if (m === 'resumeSession') f.turn.id = 'different';
      return result;
    });
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(0);
  });
  it('never replays an uncertain send, including after restart', async () => {
    const f = fixture();
    await f.recovery.scan(f.source);
    f.advance(30000);
    const original = f.source.request.getMockImplementation()!;
    f.source.request.mockImplementation(async (m, p) => {
      const result = await original(m, p);
      if (m === 'send') throw Error('Disconnected');
      return result;
    });
    await f.recovery.scan(f.source);
    await f.make().scan(f.source);
    expect(f.sends()).toHaveLength(1);
    expect(f.report).toHaveBeenLastCalledWith('a', 't', 'send-outcome-unknown');
  });
  it('preserves pending delays across restart and waits through offline periods', async () => {
    const f = fixture();
    await f.recovery.scan(f.source);
    f.advance(30000);
    f.source.state = 'offline';
    await f.make().scan(f.source);
    expect(f.sends()).toHaveLength(0);
    f.source.state = 'online';
    await f.make().scan(f.source);
    expect(f.sends()).toHaveLength(1);
  });
  it('covers all hosts and all pages without a browser or subscriptions', async () => {
    const f = fixture(),
      original = f.source.request.getMockImplementation()!;
    f.source.request.mockImplementation(async (m, p) =>
      m === 'listSessions' && !p.cursor ? { data: [], nextCursor: 'page2' } : original(m, p),
    );
    await f.recovery.scan(f.source);
    const other = { ...f.source, host: { id: 'b' } };
    await f.recovery.scan(other);
    f.advance(30000);
    await f.recovery.scan(f.source);
    await f.recovery.scan(other);
    expect(f.sends()).toHaveLength(2);
    expect(f.calls.some((c) => c.method === 'listSessions' && c.params.cursor === 'page2')).toBe(
      true,
    );
  });
  it('skips archived, active and child sessions and stops cleanly', async () => {
    const f = fixture();
    f.thread.parentThreadId = 'parent';
    await f.recovery.scan(f.source);
    delete f.thread.parentThreadId;
    f.thread.status.type = 'active';
    await f.recovery.scan(f.source);
    f.thread.status.type = 'idle';
    f.recovery.close();
    await f.recovery.scan(f.source);
    expect(f.sends()).toHaveLength(0);
  });
  it('persists only recovery bookkeeping', () => {
    const dir = mkdtempSync(join(tmpdir(), 'capacity-recovery-'));
    try {
      const file = join(dir, 'retry.json'),
        a = recoveryFile(file);
      a.state.retries['host:thread'] = { turnId: 't', attempt: 1, due: 123, sent: true };
      a.save();
      expect(recoveryFile(file).state).toEqual(a.state);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
