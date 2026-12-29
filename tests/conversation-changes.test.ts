import { test, expect } from 'vitest';
import { conversationChanges } from '../src/lib/conversation-changes';
test('counts completed edits, unique paths, and excludes failed or pending patches', () => {
  const change = {
    path: 'a.ts',
    kind: { type: 'update', move_path: null },
    diff: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n',
  };
  const turn: any = {
    items: [
      { type: 'fileChange', status: 'completed', changes: [change] },
      { type: 'fileChange', status: 'completed', changes: [change] },
      { type: 'fileChange', status: 'failed', changes: [{ ...change, path: 'failed' }] },
      { type: 'fileChange', status: 'inProgress', changes: [{ ...change, path: 'pending' }] },
    ],
  };
  expect(conversationChanges(turn)).toMatchObject({ files: 1, added: 2, removed: 2 });
  expect(conversationChanges()).toMatchObject({ files: 0, added: 0, removed: 0 });
});
