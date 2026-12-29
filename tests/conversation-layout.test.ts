import { expect, test } from 'vitest';
import { Actions, DockLocation } from 'flexlayout-react';
import {
  createConversationModel,
  focusConversation,
  saveConversationModel,
  storedSessions,
  syncConversations,
  tabs,
  tabsets,
} from '../src/lib/conversation-layout';
import type { Session } from '../src/lib/types';
const sessions = ['one', 'two', 'three'].map((id) => ({
  id,
  host: 'host',
  name: id,
  cwd: '/project',
  createdAt: 1,
  updatedAt: 1,
  canAcceptDirectInput: true,
  preview: 'private preview',
  status: { type: 'idle' },
})) as Session[];
test('restores groups, order and pane sizes; sync does not duplicate or rearrange conversations', () => {
  const model = createConversationModel(null, sessions);
  focusConversation(model, 'host:two', false);
  model.doAction(
    Actions.moveNode(
      'host:two',
      model.getNodeById('host:two')!.getParent()!.getId(),
      DockLocation.RIGHT,
      -1,
      true,
    ),
  );
  expect(tabsets(model)).toHaveLength(2);
  const [, second] = tabsets(model);
  model.doAction(Actions.moveNode('host:three', second.getId(), DockLocation.CENTER, 0, false));
  model.doAction(Actions.adjustWeights(model.getRoot().getId(), [35, 65]));
  const saved = saveConversationModel(model),
    restored = createConversationModel(saved, sessions);
  expect(tabsets(restored).map((t) => t.getChildren().map((c) => c.getId()))).toEqual([
    ['host:one'],
    ['host:three', 'host:two'],
  ]);
  expect(restored.toJson().layout.children.map((c: any) => c.weight)).toEqual([35, 65]);
  syncConversations(
    restored,
    [...sessions].reverse().map((s) => ({ ...s, name: s.name + ' updated' })),
  );
  expect(tabs(restored).map((t) => t.getId())).toEqual(['host:one', 'host:three', 'host:two']);
  expect(restored.getNodeById('host:two')?.getType()).toBe('tab');
  expect(saved).not.toContain('private preview');
  expect(saved).not.toContain('turns');
});
test('mobile focus preserves groups and returning to one group keeps all tabs', () => {
  const model = createConversationModel(null, sessions);
  model.doAction(
    Actions.moveNode(
      'host:two',
      model.getNodeById('host:two')!.getParent()!.getId(),
      DockLocation.RIGHT,
      -1,
      true,
    ),
  );
  focusConversation(model, 'host:one', true);
  expect(model.getMaximizedTabset()?.getSelectedNode()?.getId()).toBe('host:one');
  focusConversation(model, 'host:two', true);
  expect(model.getMaximizedTabset()?.getSelectedNode()?.getId()).toBe('host:two');
  const restored = createConversationModel(saveConversationModel(model), sessions);
  expect(restored.getMaximizedTabset()).toBeUndefined();
  expect(tabsets(restored)).toHaveLength(2);
  const target = restored.getNodeById('host:two')!.getParent()!;
  for (const tab of tabs(restored))
    if (tab.getParent() !== target)
      restored.doAction(
        Actions.moveNode(tab.getId(), target.getId(), DockLocation.CENTER, -1, false),
      );
  expect(tabsets(restored)).toHaveLength(1);
  expect(tabs(restored)).toHaveLength(3);
  syncConversations(restored, []);
  expect(tabs(restored)).toHaveLength(0);
  syncConversations(restored, sessions.slice(0, 1));
  expect(tabs(restored)).toHaveLength(1);
});
test('corrupt and unsupported layouts recover; stored metadata excludes transcript contents', () => {
  for (const saved of [
    '{',
    'null',
    JSON.stringify({
      version: 1,
      model: {
        layout: { type: 'row', children: [{ type: 'tab', id: 'unknown', component: 'unknown' }] },
      },
    }),
  ])
    expect(tabs(createConversationModel(saved, sessions))).toHaveLength(3);
  expect(
    JSON.stringify(
      storedSessions(sessions.map((s) => ({ ...s, turns: [{ secret: 'transcript' }] }))),
    ),
  ).not.toMatch(/private preview|secret|transcript/);
});
test('popout snapshots restore all conversations in the main window without spawning windows', () => {
  const model = createConversationModel(null, sessions);
  model.doAction(Actions.popoutTab('host:two'));
  const popped = model.getNodeById('host:two') as import('flexlayout-react').TabNode;
  expect(popped.isPoppedOut()).toBe(true);
  focusConversation(model, 'host:two', false);
  expect(model.getActiveTabset(popped.getWindowId())?.getSelectedNode()?.getId()).toBe('host:two');
  const restored = createConversationModel(saveConversationModel(model), sessions);
  expect(restored.getwindowsMap().size).toBe(1);
  expect(
    tabs(restored)
      .map((t) => t.getId())
      .sort(),
  ).toEqual(sessions.map((s) => 'host:' + s.id).sort());
  expect(popped.isPoppedOut()).toBe(true); // Serializing never moves the live pane.
});

test('project widgets retain their splits and selected tab when restored with conversations', () => {
  const widgets = [{ id: 'widget:git', kind: 'Git' as const, projectId: 'worktree' }];
  const model = createConversationModel(null, sessions, widgets);
  model.doAction(
    Actions.moveNode(
      'widget:git',
      model.getNodeById('host:one')!.getParent()!.getId(),
      DockLocation.RIGHT,
      -1,
      true,
    ),
  );
  const saved = saveConversationModel(model),
    restored = createConversationModel(saved, sessions, widgets);
  expect(tabsets(restored)).toHaveLength(2);
  expect(restored.getActiveTabset()?.getSelectedNode()?.getId()).toBe('widget:git');
  expect(saved).toContain('"component":"tool"');
  syncConversations(restored, [], widgets);
  expect(tabs(restored).map((t) => t.getId())).toEqual(['widget:git']);
  syncConversations(restored, [], []);
  expect(tabs(restored)).toHaveLength(0);
});
