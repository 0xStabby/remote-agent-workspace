import type { Turn } from './types';
const finished = (turn: Turn) => turn.status !== 'inProgress';
export function mergeTurn(current: Turn | undefined, incoming: Turn): Turn {
  if (!current) return incoming;
  if (finished(current) && !finished(incoming)) return current;
  // Running history can lag behind the stream even when no event arrived
  // during the request. Only terminal full snapshots may remove live items.
  const running = !finished(incoming);
  const items =
    incoming.itemsView === 'full' && !running ? [...incoming.items] : [...current.items];
  if (incoming.itemsView !== 'full' || running)
    for (const item of incoming.items || []) {
      const i = items.findIndex((v) => v.id === item.id);
      if (i < 0) items.push(item);
      else {
        const old = items[i];
        // A running snapshot may extend text, but must never rewind or replace it.
        items[i] =
          running && old.type === 'agentMessage' && item.type === 'agentMessage'
            ? { ...item, text: item.text.startsWith(old.text) ? item.text : old.text }
            : item;
      }
    }
  const itemTimings = { ...current.itemTimings };
  for (const [id, timing] of Object.entries(incoming.itemTimings || {}))
    itemTimings[id] = { ...itemTimings[id], ...timing };
  return {
    ...current,
    ...incoming,
    items,
    ...(Object.keys(itemTimings).length ? { itemTimings } : {}),
  };
}
export function mergeTurns(current: Turn[], incoming: Turn[]) {
  const next = [...current];
  for (const turn of incoming) {
    const i = next.findIndex((t) => t.id === turn.id);
    if (i < 0) next.push(turn);
    else next[i] = mergeTurn(next[i], turn);
  }
  return next;
}
export function turnEvent(turns: Turn[], m: any): Turn[] {
  const p = m.params || {};
  if (m.method === 'turn/started' || m.method === 'turn/completed')
    return mergeTurns(turns, [p.turn]);
  // Metadata notifications can refer to unloaded turns. They must not create
  // a phantom running turn after the actual reply has finished.
  if (
    !p.turnId ||
    ![
      'item/started',
      'item/completed',
      'item/reasoning/summaryTextDelta',
      'item/reasoning/summaryPartAdded',
      'item/agentMessage/delta',
      'item/commandExecution/outputDelta',
    ].includes(m.method)
  )
    return turns;
  const next = [...turns];
  let index = next.findIndex((t) => t.id === p.turnId);
  if (index < 0) {
    index = next.length;
    next.push({
      id: p.turnId,
      status: 'inProgress',
      items: [],
      itemsView: 'full',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
    });
  }
  const turn = next[index];
  if (m.method === 'item/started' || m.method === 'item/completed') {
    const items = [...turn.items],
      i = items.findIndex((v) => v.id === p.item.id);
    if (i < 0) items.push(p.item);
    else if (m.method === 'item/completed') items[i] = p.item;
    const timing = { ...turn.itemTimings?.[p.item.id] };
    if (Number.isFinite(p.startedAtMs)) timing.startedAtMs = p.startedAtMs;
    if (Number.isFinite(p.completedAtMs)) timing.completedAtMs = p.completedAtMs;
    next[index] = {
      ...turn,
      items,
      ...(Object.keys(timing).length
        ? { itemTimings: { ...turn.itemTimings, [p.item.id]: timing } }
        : {}),
    };
    return next;
  }
  if (finished(turn)) return turns; // Never append late deltas to authoritative completed text.
  if (
    m.method === 'item/reasoning/summaryTextDelta' ||
    m.method === 'item/reasoning/summaryPartAdded'
  ) {
    const items = [...turn.items],
      i = items.findIndex((item) => item.id === p.itemId);
    const item =
      i >= 0 ? items[i] : { type: 'reasoning' as const, id: p.itemId, summary: [], content: [] };
    if (
      item.type !== 'reasoning' ||
      !Number.isInteger(p.summaryIndex) ||
      p.summaryIndex < 0 ||
      p.summaryIndex > 1000
    )
      return turns;
    const summary = [...item.summary];
    summary[p.summaryIndex] =
      (summary[p.summaryIndex] || '') + (m.method.endsWith('summaryTextDelta') ? p.delta : '');
    const updated = { ...item, summary };
    if (i >= 0) items[i] = updated;
    else items.push(updated);
    next[index] = { ...turn, items };
    return next;
  }
  if (m.method === 'item/agentMessage/delta' || m.method === 'item/commandExecution/outputDelta') {
    const items = [...turn.items],
      i = items.findIndex((v) => v.id === p.itemId);
    if (i >= 0) {
      const item = items[i];
      if (item.type === 'agentMessage') items[i] = { ...item, text: item.text + p.delta };
      else if (item.type === 'commandExecution')
        items[i] = { ...item, aggregatedOutput: (item.aggregatedOutput || '') + p.delta };
    } else if (m.method === 'item/agentMessage/delta')
      items.push({
        id: p.itemId,
        type: 'agentMessage',
        text: p.delta,
        phase: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      });
    next[index] = { ...turn, items };
    return next;
  }
  return turns;
}

// Older pages can continue the same turn. Prepend unseen items while preserving
// newer streamed content, completion state and permanent item identities.
export function prependHistory(current: Turn[], older: Turn[]) {
  const next = [...current];
  const missing: Turn[] = [];
  for (const turn of older) {
    const index = next.findIndex((t) => t.id === turn.id);
    if (index < 0) {
      missing.push(turn);
      continue;
    }
    const live = next[index],
      seen = new Set(live.items.map((i) => i.id));
    next[index] = {
      ...live,
      items: [...turn.items.filter((i) => !seen.has(i.id)), ...live.items],
      itemTimings: { ...turn.itemTimings, ...live.itemTimings },
    };
  }
  return [...missing, ...next];
}
