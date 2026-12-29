import { test, expect } from 'vitest';
import { Actions, DockLocation } from 'flexlayout-react';
import { createNestedModel, saveNestedModel, syncNestedModel } from '../src/lib/nested-layout';
import { tabsets, tabs, focusConversation } from '../src/lib/conversation-layout';
test('workspace and layout container models restore splits and order without sharing focus or mobile maximization', () => {
  const items = [
    { id: 'personal', name: 'Personal' },
    { id: 'trading', name: 'Trading' },
  ];
  const model = createNestedModel(null, items);
  model.doAction(
    Actions.moveNode('trading', model.getFirstTabSet().getId(), DockLocation.RIGHT, -1, true),
  );
  model.doAction(Actions.adjustWeights(model.getRoot().getId(), [35, 65]));
  const saved = saveNestedModel(model);
  focusConversation(model, 'personal', true);
  expect(saveNestedModel(model)).toBe(saved);
  const restored = createNestedModel(saved, items);
  expect(tabsets(restored)).toHaveLength(2);
  expect(restored.toJson().layout.children.map((n: any) => n.weight)).toEqual([35, 65]);
  syncNestedModel(restored, [...items, { id: 'third', name: 'Third' }]);
  expect(tabs(restored)).toHaveLength(3);
  const trimmed = createNestedModel(saveNestedModel(restored), items.slice(1));
  expect(tabs(trimmed).map((t) => t.getId())).toEqual(['trading']);
  expect(saved).not.toMatch(/Personal|Trading|maximized|selected|active/);
});
