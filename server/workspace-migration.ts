// Flatten the former named-layout layer without removing any conversation or tool.
// Pure transformation so migration can be verified before touching saved settings.
export function consolidateWorkspaces<
  T extends { structureVersion?: number; selectedLayout: string; workspaces: any[] },
>(catalog: T): T {
  if (catalog.structureVersion === 2) return catalog;
  const next = structuredClone(catalog);
  for (const workspace of next.workspaces) {
    const selected = workspace.layouts.find((l: any) => l.id === next.selectedLayout);
    const target = selected || workspace.layouts[0];
    const sessions = new Map(),
      widgets = new Map(),
      conversationTools: Record<string, any> = {};
    for (const layout of workspace.layouts) {
      Object.assign(conversationTools, layout.conversationTools || {});
      for (const session of layout.sessions) sessions.set(session.host + ':' + session.id, session);
      for (const widget of layout.widgets || []) widgets.set(widget.id, widget);
    }
    const merged = {
      ...target,
      name: 'Conversations',
      sessions: [...sessions.values()],
      widgets: [...widgets.values()],
      conversationTools,
    };
    if (workspace.layouts.length > 1) merged.geometry = null;
    if (!sessions.has(merged.active)) merged.active = sessions.keys().next().value || '';
    if (selected) next.selectedLayout = merged.id;
    workspace.layouts = [merged];
    delete workspace.geometry;
  }
  next.structureVersion = 2;
  return next;
}
