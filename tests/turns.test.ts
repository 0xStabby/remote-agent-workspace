import { expect, test } from 'vitest';
import { mergeTurns, turnEvent } from '../src/lib/turns';
import { WorkspaceEvents } from '../src/lib/workspace-events';
import type { Turn } from '../src/lib/types';
const turn = (status: Turn['status'], text: string): Turn => ({
  id: 'turn',
  status,
  itemsView: 'full',
  error: null,
  startedAt: 1,
  completedAt: null,
  durationMs: null,
  items: [
    {
      type: 'agentMessage',
      id: 'reply',
      text,
      phase: null,
      memoryCitation: null,
      delivery: null,
      questions: null,
    },
  ],
});
test('completed history recovers missing text and a late send response cannot reopen a finished turn', () => {
  let turns = [turn('inProgress', 'Part')];
  turns = turnEvent(turns, {
    method: 'turn/completed',
    params: { turn: turn('completed', 'Partial stream, complete answer') },
  });
  expect(turns[0]).toEqual(turn('completed', 'Partial stream, complete answer'));
  turns = mergeTurns(turns, [turn('inProgress', '')]);
  expect(turns[0].status).toBe('completed');
  expect(turns[0].items[0]).toHaveProperty('text', 'Partial stream, complete answer');
  turns = turnEvent(turns, {
    method: 'item/agentMessage/delta',
    params: { turnId: 'turn', itemId: 'reply', delta: 'duplicate' },
  });
  expect(turns[0].items[0]).toHaveProperty('text', 'Partial stream, complete answer');
  expect(
    turnEvent([], {
      method: 'turn/completed',
      params: { turn: turn('completed', 'Finished before HTTP response') },
    })[0].status,
  ).toBe('completed');
});
test('synchronous transport delivery retains every delta and terminal event in a burst', () => {
  const events = new WorkspaceEvents();
  let turns: Turn[] = [];
  const unsubscribe = events.subscribe((m) => {
    turns = turnEvent(turns, m);
  });
  events.emit({
    method: 'item/agentMessage/delta',
    params: { turnId: 'turn', itemId: 'reply', delta: 'A' },
  });
  events.emit({
    method: 'item/started',
    params: { turnId: 'turn', item: { ...turn('inProgress', '').items[0] } },
  });
  events.emit({
    method: 'item/agentMessage/delta',
    params: { turnId: 'turn', itemId: 'reply', delta: 'B' },
  });
  expect(turns[0].items[0]).toHaveProperty('text', 'AB');
  events.emit({ method: 'turn/completed', params: { turn: turn('completed', 'ABC') } });
  expect(turns[0]).toEqual(turn('completed', 'ABC'));
  unsubscribe();
});
test('reasoning summaries stream by index, survive start races and ignore late deltas', () => {
  let turns: Turn[] = [];
  const delta = (index: number, text: string) => ({
    method: 'item/reasoning/summaryTextDelta',
    params: { turnId: 'turn', itemId: 'reason', summaryIndex: index, delta: text },
  });
  turns = turnEvent(turns, delta(0, 'Checking '));
  turns = turnEvent(turns, {
    method: 'item/started',
    params: { turnId: 'turn', item: { type: 'reasoning', id: 'reason', summary: [], content: [] } },
  });
  turns = turnEvent(turns, delta(0, 'the layout'));
  turns = turnEvent(turns, delta(1, 'Reviewing tests'));
  expect(turns[0].items[0]).toHaveProperty('summary', ['Checking the layout', 'Reviewing tests']);
  turns = [{ ...turns[0], status: 'completed' }];
  expect(turnEvent(turns, delta(0, ' late'))).toBe(turns);
});

test('running snapshots cannot rewind text or remove live items; completion remains authoritative', () => {
  let turns = [turn('inProgress', 'First sentence. Second sentence.')];
  for (const text of ['', 'First sentence.', 'Different stale text']) {
    turns = mergeTurns(turns, [turn('inProgress', text)]);
    expect(turns[0].items[0]).toHaveProperty('text', 'First sentence. Second sentence.');
  }
  turns = mergeTurns(turns, [{ ...turn('inProgress', ''), items: [] }]);
  expect(turns[0].items).toHaveLength(1);
  turns = turnEvent(turns, {
    method: 'item/agentMessage/delta',
    params: { turnId: 'turn', itemId: 'reply', delta: ' Third.' },
  });
  expect(turns[0].items[0]).toHaveProperty('text', 'First sentence. Second sentence. Third.');
  turns = mergeTurns(turns, [
    turn('inProgress', 'First sentence. Second sentence. Third. Fourth.'),
  ]);
  expect(turns[0].items[0]).toHaveProperty(
    'text',
    'First sentence. Second sentence. Third. Fourth.',
  );
  expect(
    mergeTurns(turns, [turn('completed', 'Final corrected reply')])[0].items[0],
  ).toHaveProperty('text', 'Final corrected reply');
});
