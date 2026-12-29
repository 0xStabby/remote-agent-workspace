import type { Turn } from './types';
import { parseFileDiff } from './file-diff';
export function conversationChanges(turn?: Turn) {
  const edits =
    turn?.items.filter((i) => i.type === 'fileChange' && i.status === 'completed') || [];
  const changes = edits.flatMap((i) => (i.type === 'fileChange' ? i.changes : []));
  let added = 0,
    removed = 0;
  for (const change of changes)
    for (const line of parseFileDiff(change.diff, change.kind.type)) {
      if (line.kind === 'added') added++;
      if (line.kind === 'removed') removed++;
    }
  return {
    changes,
    files: new Set(changes.map((c) => (c.kind.type === 'update' && c.kind.move_path) || c.path))
      .size,
    added,
    removed,
  };
}
