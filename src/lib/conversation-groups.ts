import { Actions, DockLocation } from 'flexlayout-react';
import type { SavedLayout, ConversationToolsState } from '../hooks/useWorkspaces';
import { keyOf } from './api';
import { createConversationModel, saveConversationModel } from './conversation-layout';
export type GroupDrop = { node: string; location: 'left' | 'right' | 'top' | 'bottom' | 'center' };
export function groupOwner(l: Pick<SavedLayout, 'conversationTools'>, key: string) {
  return (
    Object.entries(l.conversationTools || {}).find(([, t]) => t.members?.includes(key))?.[0] || key
  );
}
export function groupMembers(l: SavedLayout, key: string) {
  const owner = groupOwner(l, key);
  return [owner, ...(l.conversationTools?.[owner]?.members || [])];
}
export function workspaceTabs(l: Pick<SavedLayout, 'sessions' | 'conversationTools'>) {
  return l.sessions
    .filter((s) => groupOwner(l, keyOf(s)) === keyOf(s))
    .map((s) => {
      const t = l.conversationTools?.[keyOf(s)];
      return t?.members?.length
        ? {
            ...s,
            name:
              t.name ||
              `${s.name || s.preview?.slice(0, 40) || 'Conversations'} + ${t.members.length}`,
          }
        : s;
    });
}
const empty = (): ConversationToolsState => ({ widgets: [], geometry: null });
function geometry(l: SavedLayout) {
  l.geometry = saveConversationModel(
    createConversationModel(l.geometry, workspaceTabs(l), l.widgets),
  );
}
export function pruneGroups(l: SavedLayout) {
  const keys = new Set(l.sessions.map(keyOf)),
    next: Record<string, ConversationToolsState> = {};
  for (const [owner, t] of Object.entries(l.conversationTools || {})) {
    const remaining = [owner, ...(t.members || [])].filter((k) => keys.has(k));
    if (!remaining.length) continue;
    const anchor = remaining[0];
    next[anchor] = { ...t, members: remaining.slice(1) };
  }
  l.conversationTools = next;
}
export function combineConversations(
  l: SavedLayout,
  source: string,
  target: string,
  wholeGroup = true,
  drop?: GroupDrop,
) {
  const sourceOwner = groupOwner(l, source),
    targetOwner = groupOwner(l, target);
  if (
    sourceOwner === targetOwner ||
    !l.sessions.some((s) => keyOf(s) === source) ||
    !l.sessions.some((s) => keyOf(s) === targetOwner)
  )
    return false;
  const all = groupMembers(l, source),
    moving = wholeGroup ? all : [source],
    remaining = all.filter((k) => !moving.includes(k));
  const sourceTools = l.conversationTools?.[sourceOwner] || empty(),
    targetTools = l.conversationTools?.[targetOwner] || empty();
  const members = [...groupMembers(l, targetOwner), ...moving],
    widgets = [...targetTools.widgets, ...(remaining.length ? [] : sourceTools.widgets)];
  const uniqueWidgets = [...new Map(widgets.map((w) => [w.id, w])).values()];
  const sessions = members.map((k) => l.sessions.find((s) => keyOf(s) === k)!);
  const model = createConversationModel(targetTools.geometry, sessions, uniqueWidgets);
  const destination =
    model.getNodeById(drop?.node || targetOwner)?.getParent() ||
    model.getNodeById(targetOwner)?.getParent();
  if (destination)
    for (let i = 0; i < moving.length; i++)
      model.doAction(
        Actions.moveNode(
          moving[i],
          i ? model.getNodeById(moving[0])!.getParent()!.getId() : destination.getId(),
          i ? DockLocation.CENTER : DockLocation.getByName(drop?.location || 'right'),
          -1,
          true,
        ),
      );
  l.conversationTools = { ...l.conversationTools };
  delete l.conversationTools[sourceOwner];
  if (remaining.length)
    l.conversationTools[remaining[0]] = {
      ...sourceTools,
      members: remaining.slice(1),
      geometry: saveConversationModel(
        createConversationModel(
          sourceTools.geometry,
          l.sessions.filter((s) => remaining.includes(keyOf(s))),
          sourceTools.widgets,
        ),
      ),
    };
  l.conversationTools[targetOwner] = {
    ...targetTools,
    members: members.filter((k) => k !== targetOwner),
    widgets: uniqueWidgets,
    geometry: saveConversationModel(model),
  };
  l.active = moving[0];
  geometry(l);
  return true;
}
export function detachConversation(l: SavedLayout, key: string) {
  const owner = groupOwner(l, key),
    members = groupMembers(l, key);
  if (members.length < 2) return false;
  const tools = l.conversationTools![owner],
    remaining = members.filter((k) => k !== key);
  l.conversationTools = { ...l.conversationTools };
  delete l.conversationTools![owner];
  l.conversationTools![remaining[0]] = {
    ...tools,
    members: remaining.slice(1),
    geometry: saveConversationModel(
      createConversationModel(
        tools.geometry,
        l.sessions.filter((s) => remaining.includes(keyOf(s))),
        tools.widgets,
      ),
    ),
  };
  l.active = key;
  geometry(l);
  return true;
}
