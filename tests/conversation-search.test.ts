import { test, expect, vi } from 'vitest';
import { searchConversations } from '../server/conversation-search';
const thread = (id: string, name: string, cwd = '/project', updatedAt = 1) => ({
  id,
  name,
  cwd,
  updatedAt,
  preview: '',
});
test('search scans all metadata pages and full history, matching IDs and project paths', async () => {
  const target = thread('01a17e04-ea94-72e3-8a6f-539a6dc37dd9', 'Optimization', '/Example-Store');
  const request = vi.fn(async (method: string, p: any): Promise<any> =>
    method === 'searchSessions'
      ? { data: [{ thread: thread('body', 'Unrelated title') }], nextCursor: null }
      : p.cursor
        ? { data: [target], nextCursor: null }
        : { data: [thread('recent', 'Recent')], nextCursor: 'older' },
  );
  const source = { request };
  expect((await searchConversations(source, { search: target.id })).data.map((t) => t.id)).toEqual([
    target.id,
  ]);
  expect(request.mock.calls.some((c) => c[0] === 'searchSessions')).toBe(false);
  const r = await searchConversations(source, { search: 'Example-Store' });
  expect(r.data.map((t) => t.id)).toContain(target.id);
  expect(r.data.map((t) => t.id)).toContain('body');
  expect(request.mock.calls[0][1]).toMatchObject({
    archived: false,
    useStateDbOnly: true,
    modelProviders: [],
  });
  expect(request.mock.calls[0][1].sourceKinds).toContain('subAgentThreadSpawn');
});
test('metadata and full-text pagination retain archived scope and deduplicate overlaps', async () => {
  const threads = Array.from({ length: 63 }, (_, i) => thread('id-' + i, 'match'));
  const request = vi.fn(async (method: string, p: any): Promise<any> =>
    method === 'listSessions'
      ? { data: threads, nextCursor: null }
      : p.cursor
        ? { data: [{ thread: thread('last', 'Body match') }], nextCursor: null }
        : { data: [{ thread: threads[0] }], nextCursor: 'text-next' },
  );
  const source = { request },
    first = await searchConversations(source, { search: 'match', archived: true });
  expect(first.data).toHaveLength(60);
  expect(first.data.every((t) => t.archived)).toBe(true);
  const second = await searchConversations(source, {
    search: 'match',
    archived: true,
    cursor: first.nextCursor,
  });
  expect(second.data).toHaveLength(4);
  expect(second.nextCursor).toBeNull();
  await expect(
    searchConversations(source, { search: 'different', archived: true, cursor: first.nextCursor }),
  ).rejects.toThrow('different query');
  await expect(
    searchConversations(source, { search: 'match', archived: false, cursor: first.nextCursor }),
  ).rejects.toThrow('different query');
});
test('failed searches are surfaced and metadata can retry rather than masquerading as no matches', async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValue({ data: [], nextCursor: null });
  const source = { request };
  await expect(searchConversations(source, { search: '' })).rejects.toThrow('offline');
  expect((await searchConversations(source, { search: '' })).data).toEqual([]);
});
