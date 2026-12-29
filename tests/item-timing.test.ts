import { test, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { timingProbe } from '../server/item-timing';
import { mergeTurn, turnEvent } from '../src/lib/turns';
test('reads only matching saved lifecycle metadata without returning transcript bodies', () => {
  const home = mkdtempSync(join(tmpdir(), 'timing-'));
  try {
    mkdirSync(join(home, 'sessions'));
    const path = join(home, 'sessions', 'test.jsonl');
    writeFileSync(
      path,
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't',
          item: { id: 'a', text: 'PRIVATE BODY' },
          started_at_ms: 1000,
          completed_at_ms: 1250,
        },
      }) +
        '\n' +
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            turn_id: 'other',
            item: { id: 'a' },
            started_at_ms: 9999,
          },
        }) +
        '\n{incomplete',
    );
    execFileSync('python3', [
      '-c',
      "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('create table threads(id text, rollout_path text)'); c.execute('insert into threads values(?,?)',('thread',sys.argv[2])); c.commit()",
      join(home, 'state_5.sqlite'),
      path,
    ]);
    const out = execFileSync('python3', ['-c', timingProbe], {
      input: JSON.stringify({ home, threadId: 'thread', turns: [{ id: 't', items: ['a'] }] }),
      encoding: 'utf8',
    });
    expect(JSON.parse(out)).toEqual({ t: { a: { startedAtMs: 1000, completedAtMs: 1250 } } });
    expect(out).not.toContain('PRIVATE');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test('live item times survive completion and history reconciliation', () => {
  const initial: any = { id: 't', status: 'inProgress', items: [], itemsView: 'full' };
  let turns = turnEvent([initial], {
    method: 'item/started',
    params: { turnId: 't', item: { id: 'a', type: 'agentMessage', text: '' }, startedAtMs: 1000 },
  });
  turns = turnEvent(turns, {
    method: 'item/completed',
    params: {
      turnId: 't',
      item: { id: 'a', type: 'agentMessage', text: 'Done' },
      completedAtMs: 1250,
    },
  });
  const merged = mergeTurn(turns[0], { ...initial, status: 'completed', items: turns[0].items });
  expect(merged.itemTimings?.a).toEqual({ startedAtMs: 1000, completedAtMs: 1250 });
});
