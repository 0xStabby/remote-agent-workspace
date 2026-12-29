import { test, expect } from 'vitest';
import {
  combineConversations,
  detachConversation,
  groupOwner,
  workspaceTabs,
  pruneGroups,
} from '../src/lib/conversation-groups';
import type { SavedLayout } from '../src/hooks/useWorkspaces';
const fixture = (): SavedLayout => ({
  id: 'l',
  name: 'Conversations',
  active: 'h:a',
  geometry: null,
  sessions: ['a', 'b', 'c'].map((id) => ({
    id,
    host: 'h',
    name: id,
    cwd: '/p',
    canAcceptDirectInput: true,
    createdAt: 1,
    updatedAt: 1,
    preview: '',
    status: { type: 'idle' },
  })),
  conversationTools: {
    'h:a': { widgets: [{ id: 'preview', kind: 'Preview', projectId: 'p' }], geometry: null },
    'h:b': { widgets: [{ id: 'files', kind: 'Files', projectId: 'p' }], geometry: null },
  },
});
test('joining tabs shares tools and splitting a member out retains shared tools in the group', () => {
  const l = fixture();
  expect(combineConversations(l, 'h:b', 'h:a')).toBe(true);
  expect(workspaceTabs(l).map((s) => s.id)).toEqual(['a', 'c']);
  expect(groupOwner(l, 'h:b')).toBe('h:a');
  expect(l.conversationTools!['h:a'].widgets.map((w) => w.id)).toEqual(['preview', 'files']);
  expect(l.active).toBe('h:b');
  expect(l.conversationTools!['h:b']).toBeUndefined();
  expect(detachConversation(l, 'h:a')).toBe(true);
  expect(workspaceTabs(l).map((s) => s.id)).toEqual(['a', 'b', 'c']);
  expect(l.conversationTools!['h:b'].widgets).toHaveLength(2);
  expect(l.conversationTools!['h:a']).toBeUndefined();
  expect(l.sessions).toHaveLength(3);
});
test('moving one nested chat between groups promotes the remaining anchor and preserves tools', () => {
  const l = fixture();
  combineConversations(l, 'h:b', 'h:a');
  combineConversations(l, 'h:a', 'h:c', false, { node: 'h:c', location: 'bottom' });
  expect(groupOwner(l, 'h:a')).toBe('h:c');
  expect(groupOwner(l, 'h:b')).toBe('h:b');
  expect(l.conversationTools!['h:b'].widgets).toHaveLength(2);
  expect(l.conversationTools!['h:c'].widgets).toHaveLength(0);
  expect(combineConversations(l, 'h:a', 'h:c')).toBe(false);
});
test('archiving an anchor preserves remaining members and their shared tools', () => {
  const l = fixture();
  combineConversations(l, 'h:b', 'h:a');
  l.sessions = l.sessions.filter((s) => s.id !== 'a');
  pruneGroups(l);
  expect(groupOwner(l, 'h:b')).toBe('h:b');
  expect(l.conversationTools!['h:b'].widgets).toHaveLength(2);
  expect(workspaceTabs(l).map((s) => s.id)).toEqual(['b', 'c']);
});

test('moving a group transfers tools and members and preserves unrelated tabs', async () => {
  const { moveConversation } = await import('../src/lib/move-conversation');
  const source = fixture(),
    target: SavedLayout = {
      ...fixture(),
      id: 'target',
      sessions: [],
      conversationTools: {},
      active: '',
    };
  combineConversations(source, 'h:b', 'h:a');
  source.conversationTools!['h:a'].name = 'Group';
  expect(moveConversation(source, target, 'h:a')).toEqual(['h:a', 'h:b']);
  expect(source.sessions.map((s) => s.id)).toEqual(['c']);
  expect(source.active).toBe('h:c');
  expect(workspaceTabs(target).map((s) => s.name)).toEqual(['Group']);
  expect(target.conversationTools!['h:a'].widgets).toHaveLength(2);
  expect(source.conversationTools!['h:a']).toBeUndefined();
  expect(moveConversation(target, target, 'h:a')).toEqual([]);
  expect(moveConversation(source, target, 'missing')).toEqual([]);
});
test('moving into an existing copy avoids duplicate chats and retains destination tools', async () => {
  const { moveConversation } = await import('../src/lib/move-conversation');
  const source = fixture(),
    target = fixture();
  target.id = 'target';
  target.conversationTools!['h:a'].widgets = [{ id: 'terminal', kind: 'Terminal', projectId: 'p' }];
  moveConversation(source, target, 'h:a');
  expect(target.sessions.filter((s) => s.id === 'a')).toHaveLength(1);
  expect(target.conversationTools!['h:a'].widgets.map((w) => w.id)).toEqual([
    'preview',
    'terminal',
  ]);
  expect(source.sessions.map((s) => s.id)).toEqual(['b', 'c']);
});
