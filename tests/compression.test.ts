import { test, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compressionHistory, compressionProbe } from '../server/compression';
import { replyActivity } from '../src/lib/reply-activity';

test('probe confirms only recent matching pre-turn compaction without returning diagnostics', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-compaction-')),
    database = join(dir, 'logs.sqlite');
  try {
    const setup = spawnSync('python3', [
      '-c',
      `import sqlite3,sys,time
c=sqlite3.connect(sys.argv[1]);c.execute('CREATE TABLE logs(id INTEGER PRIMARY KEY,ts INTEGER,ts_nanos INTEGER,thread_id TEXT,feedback_log_body TEXT)')
rows=[('active',0,'turn.id=t:run_turn:run_auto_compact{reason=ContextLimit phase=PreTurn}: PRIVATE'),('stale',100,'turn.id=t:run_turn:run_auto_compact{phase=PreTurn}'),('other',0,'turn.id=other:run_turn:run_auto_compact{phase=PreTurn}'),('finished',2,'turn.id=t:run_turn:run_auto_compact{phase=PreTurn}'),('finished',0,'turn.id=t:run_turn:model_client.stream: PRIVATE'),('mid',0,'turn.id=t:run_turn:run_auto_compact{phase=MidTurn}')]
for thread,age,body in rows:c.execute('INSERT INTO logs(ts,ts_nanos,thread_id,feedback_log_body) VALUES(?,?,?,?)',(int(time.time())-age,0,thread,body))
c.commit()`,
      database,
    ]);
    expect(setup.status).toBe(0);
    const call = (threadId: string, path = database) => {
      const r = spawnSync('python3', ['-c', compressionProbe], {
        input: JSON.stringify({ database: path, threadId, turnId: 't' }),
        encoding: 'utf8',
      });
      expect(r.status).toBe(0);
      expect(r.stdout).not.toContain('PRIVATE');
      return JSON.parse(r.stdout);
    };
    expect(call('active')).toEqual({ compacting: true });
    for (const thread of ['stale', 'other', 'finished', 'mid', 'absent'])
      expect(call(thread)).toEqual({ compacting: false });
    expect(call('active', join(dir, 'missing'))).toEqual({ compacting: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('history probes only empty active turns and expires the UI indication', async () => {
  const turn: any = { id: 't', status: 'inProgress', items: [] };
  let calls = 0;
  const probe = async () => {
    calls++;
    return true;
  };
  const page = await compressionHistory({} as any, 'thread', { data: [turn] }, probe);
  expect(replyActivity(page.data[0], []).title).toBe('Compressing conversation history');
  expect(
    replyActivity(
      { ...page.data[0], activity: { kind: 'compacting', checkedAt: Date.now() - 16000 } },
      [],
    ).title,
  ).toBe('Preparing reply');
  expect(
    replyActivity({ ...page.data[0], items: [{ type: 'agentMessage', text: 'Hello' }] }, []).title,
  ).toBe('Writing reply');
  for (const changed of [
    { ...turn, status: 'interrupted' },
    { ...turn, items: [{ type: 'userMessage' }] },
  ])
    expect(
      (await compressionHistory({} as any, 'thread', { data: [changed] }, probe)).data[0].activity,
    ).toBeNull();
  expect(calls).toBe(1);
});
