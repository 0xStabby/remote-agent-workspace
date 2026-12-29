import type { Operation } from './adapters/types.js';
import { z } from 'zod';
import type { Thread } from './protocol-0.154/v2/Thread.js';
import type { ThreadSourceKind } from './protocol-0.154/v2/ThreadSourceKind.js';
type Source = { request(method: Operation, params: unknown): Promise<any> };
const sources: ThreadSourceKind[] = [
  'cli',
  'vscode',
  'exec',
  'appServer',
  'subAgent',
  'subAgentReview',
  'subAgentCompact',
  'subAgentThreadSpawn',
  'subAgentOther',
  'unknown',
];
const cursorSchema = z.object({
  query: z.string(),
  archived: z.boolean(),
  offset: z.number().int().nonnegative(),
  text: z.string().nullable(),
  textDone: z.boolean(),
});
async function metadata(source: Source, archived: boolean) {
  const threads: Thread[] = [],
    seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await source.request('listSessions', {
      limit: 100,
      cursor,
      archived,
      sourceKinds: sources,
      modelProviders: [],
      sortKey: 'updated_at',
      useStateDbOnly: true,
    });
    threads.push(...page.data);
    cursor = page.nextCursor || undefined;
    if (cursor && seen.has(cursor)) throw Error('Conversation listing repeated a cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return threads;
}
// Search Codex-owned history, plus metadata fields that its full-text index omits.
// Metadata comes from the daemon on each search; no transcript index is stored here.
export async function searchConversations(
  source: Source,
  input: { search: string; archived?: boolean; cursor?: string | null },
) {
  const query = input.search.trim(),
    archived = !!input.archived;
  const cursor = input.cursor
    ? cursorSchema.parse(JSON.parse(Buffer.from(input.cursor, 'base64url').toString()))
    : { query, archived, offset: 0, text: null, textDone: false };
  if (cursor.query !== query || cursor.archived !== archived)
    throw Error('Search cursor belongs to a different query');
  const exactId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query);
  const [threads, text] = await Promise.all([
    metadata(source, archived),
    query && !exactId && !cursor.textDone
      ? source.request('searchSessions', {
          searchTerm: query,
          archived,
          sourceKinds: sources,
          limit: 60,
          sortKey: 'updated_at',
          cursor: cursor.text,
        })
      : Promise.resolve({ data: [], nextCursor: null }),
  ]);
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = threads.filter((t) => {
    const fields = [t.id, t.name, t.preview, t.cwd, t.agentNickname]
      .filter(Boolean)
      .join('\n')
      .toLocaleLowerCase();
    return words.every((word) => fields.includes(word));
  });
  const page = matches.slice(cursor.offset, cursor.offset + 60),
    offset = cursor.offset + page.length;
  const data = new Map<string, Thread & { archived: boolean }>();
  for (const t of [...page, ...text.data.map((r: { thread: Thread }) => r.thread)])
    data.set(t.id, { ...t, archived });
  const next = {
    query,
    archived,
    offset,
    text: text.nextCursor || null,
    textDone: !text.nextCursor,
  };
  return {
    data: [...data.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
    nextCursor:
      offset < matches.length || !next.textDone
        ? Buffer.from(JSON.stringify(next)).toString('base64url')
        : null,
  };
}
