import { Actions, DockLocation, Model, TabNode, TabSetNode } from 'flexlayout-react';
import { keyOf } from './api';
import type { Session, ToolWidget } from './types';

export const LAYOUT_KEY = 'workspace-layout-v1';
const globals = {
  tabEnableRename: false,
  tabEnablePopout: true,
  tabEnablePopoutIcon: false,
  tabEnableClose: false,
  tabSetEnableClose: false,
  tabSetEnableMaximize: true,
  tabSetMinWidth: 260,
  tabSetMinHeight: 220,
  splitterSize: 6,
};
export const tabTitle = (s: Session) => s.name || s.preview?.slice(0, 40) || 'Conversation';
export function tabs(model: Model) {
  const result: TabNode[] = [];
  model.visitNodes((n) => {
    if (n instanceof TabNode) result.push(n);
  });
  return result;
}
export function tabsets(model: Model) {
  const result: TabSetNode[] = [];
  model.visitNodes((n) => {
    if (n instanceof TabSetNode) result.push(n);
  });
  return result;
}
export function createConversationModel(
  saved: string | null,
  sessions: Session[],
  widgets: ToolWidget[] = [],
): Model {
  let model: Model;
  try {
    const value = JSON.parse(saved || 'null');
    if (value?.version !== 1 || value.model?.layout?.type !== 'row')
      throw new Error('Invalid layout');
    const known = new Map(sessions.map((s) => [keyOf(s), s])),
      ids = new Set<string>();
    let count = 0;
    // Restore only layout geometry and known conversation IDs, never arbitrary components/config.
    const restore = (n: any): any => {
      if (++count > 500 || !n || !['row', 'tabset', 'tab'].includes(n.type))
        throw new Error('Invalid layout');
      if (n.type === 'tab') {
        const session = known.get(n.id),
          widget = widgets.find((w) => w.id === n.id);
        if (!session && !widget) return null;
        if (ids.has(n.id)) throw new Error('Duplicate conversation');
        ids.add(n.id);
        return {
          type: 'tab',
          id: n.id,
          name: session ? tabTitle(session) : widget!.kind,
          component: session ? 'conversation' : 'tool',
          ...(!session ? { enablePopout: false } : {}),
        };
      }
      if (
        !Array.isArray(n.children) ||
        n.children.some((c: any) =>
          n.type === 'tabset' ? c?.type !== 'tab' : !['row', 'tabset'].includes(c?.type),
        )
      )
        throw new Error('Invalid children');
      return {
        type: n.type,
        ...(typeof n.id === 'string' ? { id: n.id } : {}),
        weight: Number.isFinite(n.weight) && n.weight > 0 ? n.weight : 100,
        selected: Number.isInteger(n.selected) ? n.selected : 0,
        active: n.active === true,
        children: n.children
          .map(restore)
          .filter((c: any) => c && (c.type === 'tab' || c.children.length)),
      };
    };
    model = Model.fromJson({ global: globals, layout: restore(value.model.layout) });
  } catch {
    model = Model.fromJson({
      global: globals,
      layout: { type: 'row', children: [{ type: 'tabset', children: [] }] },
    });
  }
  syncConversations(model, sessions, widgets);
  for (const group of tabsets(model))
    if (!group.getSelectedNode() && group.getChildren()[0])
      model.doAction(Actions.selectTab(group.getChildren()[0].getId()));
  return model;
}
export function syncConversations(model: Model, sessions: Session[], widgets: ToolWidget[] = []) {
  const known = new Map(sessions.map((s) => [keyOf(s), s]));
  for (const node of tabs(model))
    if (!known.has(node.getId()) && !widgets.some((w) => w.id === node.getId()))
      model.doAction(Actions.deleteTab(node.getId()));
  for (const widget of widgets)
    if (!model.getNodeById(widget.id))
      model.doAction(
        Actions.addNode(
          { type: 'tab', id: widget.id, name: widget.kind, component: 'tool', enablePopout: false },
          (model.getActiveTabset() || model.getFirstTabSet()).getId(),
          DockLocation.CENTER,
          -1,
          true,
        ),
      );
  for (const session of sessions) {
    const id = keyOf(session),
      node = model.getNodeById(id);
    if (!node)
      model.doAction(
        Actions.addNode(
          { type: 'tab', id, name: tabTitle(session), component: 'conversation' },
          (model.getActiveTabset() || model.getFirstTabSet()).getId(),
          DockLocation.CENTER,
          -1,
          false,
        ),
      );
    else if (node instanceof TabNode && node.getName() !== tabTitle(session))
      model.doAction(Actions.renameTab(id, tabTitle(session)));
  }
}
export function saveConversationModel(model: Model): string {
  // Restore popped-out conversations into the main layout on reload. Browsers
  // require a fresh user gesture for new windows; do not reopen them automatically.
  const snapshot = Model.fromJson(model.toJson());
  for (const id of [...snapshot.getwindowsMap().keys()])
    if (id !== Model.MAIN_WINDOW_ID) snapshot.doAction(Actions.closeWindow(id));
  const json = snapshot.toJson();
  // Mobile uses maximization as a viewport mode, not a saved desktop arrangement.
  const clean = (node: any) => {
    delete node.maximized;
    for (const child of node.children || []) clean(child);
  };
  clean(json.layout);
  const shape = (n: any): any =>
    n.type === 'tab'
      ? { type: 'tab', id: n.id, component: n.component === 'tool' ? 'tool' : 'conversation' }
      : {
          type: n.type,
          ...(n.id ? { id: n.id } : {}),
          ...(n.weight !== undefined ? { weight: n.weight } : {}),
          ...(n.selected !== undefined ? { selected: n.selected } : {}),
          ...(n.active !== undefined ? { active: n.active } : {}),
          children: n.children.map(shape),
        };
  return JSON.stringify({ version: 1, model: { layout: shape(json.layout) } });
}
export function selectConversationTab(model: Model, id: string) {
  const node = model.getNodeById(id);
  if (!(node instanceof TabNode)) return;
  const action = Actions.selectTab(id);
  action.data.windowId = node.getWindowId();
  model.doAction(action);
}
export function focusConversation(model: Model, id: string, narrow: boolean) {
  const node = model.getNodeById(id);
  if (!(node instanceof TabNode)) return;
  const parent = node.getParent() as TabSetNode,
    windowId = node.getWindowId();
  if (parent.getSelectedNode() !== node || model.getActiveTabset(windowId) !== parent)
    selectConversationTab(model, id);
  const maximized = model.getMaximizedTabset(windowId);
  if (narrow || maximized) {
    if (maximized !== parent) {
      if (maximized) model.doAction(Actions.maximizeToggle(maximized.getId(), windowId));
      model.doAction(Actions.maximizeToggle(parent.getId(), windowId));
    }
  }
}
// Retain only conversation metadata in browser storage, not daemon transcripts.
export function storedSessions(sessions: Session[]) {
  return sessions.map(
    ({ id, host, name, cwd, createdAt, updatedAt, forkedFromId, canAcceptDirectInput }) => ({
      id,
      host,
      name,
      cwd,
      createdAt,
      updatedAt,
      forkedFromId,
      canAcceptDirectInput,
      preview: '',
      turns: [],
      status: { type: 'idle' as const },
    }),
  );
}
export function readStoredSessions(): Session[] {
  try {
    const data = JSON.parse(sessionStorage.getItem('workspace-tabs') || '[]');
    if (!Array.isArray(data)) return [];
    return storedSessions(
      data.filter(
        (s) =>
          s && typeof s.id === 'string' && typeof s.host === 'string' && typeof s.cwd === 'string',
      ),
    );
  } catch {
    return [];
  }
}
