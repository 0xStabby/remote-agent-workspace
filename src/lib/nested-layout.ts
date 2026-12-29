import { Actions, DockLocation, Model, TabNode } from 'flexlayout-react';
import { tabs } from './conversation-layout';
export type DockItem = { id: string; name: string };
const global = {
  tabEnableRename: false,
  tabEnableClose: false,
  tabEnablePopout: false,
  tabSetEnableClose: false,
  tabSetMinWidth: 280,
  tabSetMinHeight: 180,
  splitterSize: 6,
};
export function createNestedModel(saved: string | null | undefined, items: DockItem[]) {
  const known = new Map(items.map((i) => [i.id, i])),
    seen = new Set<string>();
  let count = 0;
  const restore = (n: any): any => {
    if (++count > 500 || !n || !['row', 'tabset', 'tab'].includes(n.type))
      throw Error('Invalid arrangement');
    if (n.type === 'tab') {
      const item = known.get(n.id);
      if (!item || seen.has(item.id)) return null;
      seen.add(item.id);
      return { type: 'tab', id: item.id, name: item.name, component: 'container' };
    }
    if (
      !Array.isArray(n.children) ||
      n.children.some((c: any) =>
        n.type === 'tabset' ? c?.type !== 'tab' : !['row', 'tabset'].includes(c?.type),
      )
    )
      throw Error('Invalid arrangement');
    const children = n.children.map(restore).filter(Boolean);
    return {
      type: n.type,
      ...(typeof n.id === 'string' ? { id: n.id } : {}),
      ...(Number.isFinite(n.weight) && n.weight > 0 ? { weight: n.weight } : {}),
      children,
    };
  };
  let model: Model;
  try {
    const json = JSON.parse(saved || 'null');
    if (json?.version !== 1 || json.model?.layout?.type !== 'row') throw Error();
    model = Model.fromJson({ global, layout: restore(json.model.layout) });
  } catch {
    model = Model.fromJson({
      global,
      layout: { type: 'row', children: [{ type: 'tabset', children: [] }] },
    });
  }
  syncNestedModel(model, items);
  return model;
}
export function syncNestedModel(model: Model, items: DockItem[]) {
  const known = new Set(items.map((i) => i.id));
  for (const tab of tabs(model))
    if (!known.has(tab.getId())) model.doAction(Actions.deleteTab(tab.getId()));
  for (const item of items) {
    const tab = model.getNodeById(item.id);
    if (!tab)
      model.doAction(
        Actions.addNode(
          { type: 'tab', id: item.id, name: item.name, component: 'container' },
          (model.getActiveTabset() || model.getFirstTabSet()).getId(),
          DockLocation.CENTER,
          -1,
          false,
        ),
      );
    else if (tab instanceof TabNode && tab.getName() !== item.name)
      model.doAction(Actions.renameTab(item.id, item.name));
  }
}
export function saveNestedModel(model: Model) {
  // Selection and mobile maximization are local viewing state. Persist geometry
  // and order only, so two windows can focus different workspaces without a loop.
  const shape = (n: any): any =>
    n.type === 'tab'
      ? { type: 'tab', id: n.id, component: 'container' }
      : {
          type: n.type,
          ...(n.id ? { id: n.id } : {}),
          ...(n.weight !== undefined ? { weight: n.weight } : {}),
          children: n.children.map(shape),
        };
  return JSON.stringify({ version: 1, model: { layout: shape(model.toJson().layout) } });
}
