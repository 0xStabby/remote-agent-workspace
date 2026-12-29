import { test, expect, vi } from 'vitest';
import { historyPage } from '../server/history-pages.js';
import { prependHistory } from '../src/lib/turns.js';
const turn: any = {
  id: 'turn',
  items: [],
  itemsView: 'notLoaded',
  status: 'inProgress',
  error: null,
  startedAt: 1,
  completedAt: null,
  durationMs: null,
};
function fixture(total: number, imageBytes = 0) {
  const request = vi.fn(async (method: string, p: any) => {
    if (method === 'listTurns') {
      expect(p.itemsView).toBe('notLoaded');
      return { data: [turn], nextCursor: 'older-turn' };
    }
    expect(method).toBe('listItems');
    expect(p.limit).toBe(1);
    const asc = p.sortDirection === 'asc',
      i = p.cursor ? Number(p.cursor) : total - 1;
    const item = imageBytes
      ? { id: String(i), type: 'imageGeneration', result: 'A'.repeat(imageBytes) }
      : { id: String(i), type: 'agentMessage', text: String(i) };
    return {
      data: [{ turnId: 'turn', item }],
      nextCursor: asc ? (i < total - 1 ? String(i + 1) : null) : i > 0 ? String(i - 1) : null,
      backwardsCursor: String(i),
    };
  });
  return { request };
}
test('pages inside a turn and prepends older items without dropping live updates or duplicating IDs', async () => {
  const reader = fixture(85),
    first = await historyPage(reader, 'thread');
  expect(first.data[0].items).toHaveLength(40);
  expect(first.data[0].itemsView).toBe('summary');
  const second = await historyPage(reader, 'thread', first.nextCursor);
  const third = await historyPage(reader, 'thread', second.nextCursor);
  const merged = prependHistory(prependHistory(first.data, second.data), third.data);
  expect(merged[0].items.map((i) => i.id)).toEqual(Array.from({ length: 85 }, (_, i) => String(i)));
  expect(third.nextCursor).toBe('older-turn');
  const live: any = {
    ...merged[0],
    status: 'completed',
    items: [...merged[0].items, { id: 'live', type: 'agentMessage', text: 'finished' }],
  };
  expect(prependHistory([live], second.data)[0]).toEqual({ ...live, itemTimings: {} });
});
test('an image-heavy turn never travels as one message, and anchored gallery pages survive newer items', async () => {
  const reader = fixture(100, 3 * 1024 * 1024),
    first = await historyPage(reader, 'thread');
  expect(first.data[0].items).toHaveLength(2);
  expect(reader.request).toHaveBeenCalledTimes(3);
  const replay = await historyPage(fixture(110, 3 * 1024 * 1024), 'thread', first.pageCursor);
  expect(replay.data[0].items.map((i) => i.id)).toEqual(first.data[0].items.map((i) => i.id));
  await expect(historyPage(reader, 'wrong-thread', first.nextCursor)).rejects.toThrow(
    'another conversation',
  );
});
test('a small completed turn remains a complete snapshot', async () => {
  const reader = fixture(3);
  const page = await historyPage(reader, 'thread');
  expect(page.data[0].itemsView).toBe('full');
  expect(page.nextCursor).toBe('older-turn');
});
