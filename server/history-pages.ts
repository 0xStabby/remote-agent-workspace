import type { Operation } from './adapters/types.js';
import { z } from 'zod';
import type { Turn } from './protocol-0.154/v2/Turn.js';
import type { ThreadItemsListResponse } from './protocol-0.154/v2/ThreadItemsListResponse.js';

type Reader = { request(method: Operation, params: unknown): Promise<any> };
const prefix = 'items-v1:';
const cursorSchema = z.object({
  threadId: z.string(),
  turn: z.object({
    id: z.string(),
    status: z.enum(['completed', 'interrupted', 'failed', 'inProgress']),
    error: z.any().nullable(),
    startedAt: z.number().nullable(),
    completedAt: z.number().nullable(),
    durationMs: z.number().nullable(),
  }),
  nextTurnCursor: z.string().nullable(),
  itemCursor: z.string().nullable(),
  direction: z.enum(['asc', 'desc']).optional(),
  maxItems: z.number().int().min(1).max(40).optional(),
});
type Cursor = z.infer<typeof cursorSchema>;
const encode = (cursor: Cursor) =>
  prefix + Buffer.from(JSON.stringify(cursor)).toString('base64url');

// A single turn can contain hundreds of MiB of images. Read one item per daemon
// message, then stop each browser page at 40 items or a soft 4 MiB budget. A single
// image remains intact; never replay a failed operation or raise the transport cap.
export async function historyPage(reader: Reader, threadId: string, cursor?: string | null) {
  let state: Cursor;
  let continuing = false;
  if (cursor?.startsWith(prefix)) {
    if (cursor.length > 16000) throw Error('Invalid history cursor');
    state = cursorSchema.parse(
      JSON.parse(Buffer.from(cursor.slice(prefix.length), 'base64url').toString()),
    );
    if (state.threadId !== threadId) throw Error('History cursor belongs to another conversation');
    continuing = state.itemCursor !== null;
  } else {
    const page = await reader.request('listTurns', {
      threadId,
      cursor: cursor || undefined,
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'notLoaded',
    });
    const turn: Turn | undefined = page.data[0];
    if (!turn) return { data: [], nextCursor: null, pageCursor: null };
    const { items: _, itemsView: __, ...metadata } = turn;
    state = { threadId, turn: metadata, nextTurnCursor: page.nextCursor, itemCursor: null };
  }
  let pageCursor = encode(state);
  const direction = state.direction || 'desc';
  let backwardsCursor: string | null = null;
  const items: Turn['items'] = [];
  let bytes = 0,
    itemCursor = state.itemCursor;
  for (let count = 0; count < (state.maxItems || 40); count++) {
    const page: ThreadItemsListResponse = await reader.request('listItems', {
      threadId,
      turnId: state.turn.id,
      cursor: itemCursor,
      limit: 1,
      sortDirection: direction,
    });
    for (const entry of page.data) {
      if (entry.turnId !== state.turn.id) throw Error('Unexpected history turn');
      items.push(entry.item);
      bytes += Buffer.byteLength(JSON.stringify(entry.item));
    }
    if (page.nextCursor && page.nextCursor === itemCursor) throw Error('Repeated history cursor');
    itemCursor = page.nextCursor;
    backwardsCursor = page.backwardsCursor;
    if (!itemCursor || (!state.maxItems && bytes >= 4 * 1024 * 1024)) break;
  }
  if (direction === 'desc' && items.length && backwardsCursor)
    pageCursor = encode({
      ...state,
      itemCursor: backwardsCursor,
      direction: 'asc',
      maxItems: items.length,
    });
  const turn: Turn = {
    ...state.turn,
    items: direction === 'desc' ? items.reverse() : items,
    itemsView: continuing || itemCursor ? 'summary' : 'full',
  };
  return {
    data: [turn],
    nextCursor: itemCursor ? encode({ ...state, itemCursor }) : state.nextTurnCursor,
    pageCursor,
  };
}
