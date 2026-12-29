import type { SavedLayout } from '../hooks/useWorkspaces';
import { keyOf } from './api';
import { detachConversation, groupMembers, groupOwner, workspaceTabs } from './conversation-groups';
import { createConversationModel, saveConversationModel } from './conversation-layout';

// Move a top-level tab together with its grouped chats and tools in one catalogue edit.
export function moveConversation(source: SavedLayout, target: SavedLayout, key: string) {
  if (source.id === target.id || !source.sessions.some((s) => keyOf(s) === key)) return [];
  const owner = groupOwner(source, key),
    keys = groupMembers(source, key),
    moving = source.sessions.filter((s) => keys.includes(keyOf(s)));
  const selected = keys.includes(source.active) ? source.active : key;
  const tools = source.conversationTools?.[owner];
  const widgets = [...(tools?.widgets || [])];
  for (const id of keys) {
    detachConversation(target, id);
    widgets.push(...(target.conversationTools?.[id]?.widgets || []));
    if (target.conversationTools) delete target.conversationTools[id];
  }
  target.sessions = [...target.sessions.filter((s) => !keys.includes(keyOf(s))), ...moving];
  target.conversationTools = {
    ...target.conversationTools,
    [owner]: {
      ...tools,
      widgets: [...new Map(widgets.map((w) => [w.id, w])).values()],
      geometry: tools?.geometry || null,
      members: keys.filter((k) => k !== owner),
    },
  };
  source.sessions = source.sessions.filter((s) => !keys.includes(keyOf(s)));
  source.conversationTools = { ...source.conversationTools };
  delete source.conversationTools[owner];
  if (keys.includes(source.active))
    source.active = source.sessions[0] ? keyOf(source.sessions[0]) : '';
  target.active = selected;
  for (const layout of [source, target])
    layout.geometry = saveConversationModel(
      createConversationModel(layout.geometry, workspaceTabs(layout), layout.widgets),
    );
  return keys;
}
