import { useEffectEvent, useEffect, useRef, useState, type SetStateAction } from 'react';
import {
  combineConversations,
  detachConversation,
  pruneGroups,
  groupOwner,
  type GroupDrop,
} from '../lib/conversation-groups';
import { moveConversation } from '../lib/move-conversation';
import { api, keyOf } from '../lib/api';
import {
  LAYOUT_KEY,
  readStoredSessions,
  storedSessions,
  createConversationModel,
  saveConversationModel,
} from '../lib/conversation-layout';
import type { Session, ToolWidget } from '../lib/types';
export type ConversationToolsState = {
  widgets: ToolWidget[];
  geometry: string | null;
  members?: string[];
  name?: string;
};
export type SavedLayout = {
  id: string;
  name: string;
  sessions: Session[];
  widgets?: ToolWidget[];
  conversationTools?: Record<string, ConversationToolsState>;
  active: string;
  geometry: string | null;
};
export type SavedWorkspace = {
  id: string;
  name: string;
  geometry?: string | null;
  layouts: SavedLayout[];
};
type Catalog = {
  structureVersion?: 2;
  geometry?: string | null;
  selectedWorkspace: string;
  selectedLayout: string;
  workspaces: SavedWorkspace[];
};
type Snapshot = { revision: number; catalog: Catalog | null };
const freshLayout = (name = 'Default'): SavedLayout => ({
  id: crypto.randomUUID(),
  name,
  sessions: [],
  active: '',
  geometry: null,
});
const clean = (c: Catalog): Catalog => ({
  ...c,
  workspaces: c.workspaces.map((w) => ({
    ...w,
    layouts: w.layouts.map((l) => ({ ...l, sessions: storedSessions(l.sessions) })),
  })),
});
const hydrate = (c: Catalog): Catalog => clean(c);
export function useWorkspaces(authenticated: boolean) {
  const [, render] = useState(0),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false),
    [remoteVersion, setRemoteVersion] = useState(0);
  const panelIds = useRef(new Map<string, string>());
  function panelKey(layout: string, key: string) {
    const address = layout + ':' + key;
    let id = panelIds.current.get(address);
    if (!id) {
      id = crypto.randomUUID();
      panelIds.current.set(address, id);
    }
    return id;
  }
  const archived = useRef(new Set<string>());
  const state = useRef<Snapshot>({ revision: 0, catalog: null }),
    selection = useRef(''),
    dirty = useRef(false),
    busy = useRef(false),
    blocked = useRef(false),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    mounted = useRef(true);
  function current() {
    return state.current.catalog?.workspaces
      .flatMap((w) => w.layouts)
      .find((l) => l.id === selection.current);
  }
  function redraw() {
    if (mounted.current) render((v) => v + 1);
  }
  async function save() {
    if (busy.current || blocked.current || !dirty.current || !state.current.catalog) return;
    busy.current = true;
    dirty.current = false;
    setSaving(true);
    const submitted = clean(state.current.catalog);
    try {
      const result = await api<Snapshot>('workspaces', {
        revision: state.current.revision,
        catalog: submitted,
      });
      state.current.revision = result.revision;
      sessionStorage.setItem('shared-workspaces-migrated', '1');
    } catch (e) {
      blocked.current = true;
      dirty.current = true;
      setError(String(e) + ' Your local arrangement is kept here. Saving is paused.');
    } finally {
      busy.current = false;
      if (mounted.current) setSaving(false);
      if (dirty.current && !blocked.current) timer.current = setTimeout(() => void save(), 300);
    }
  }
  function changed() {
    dirty.current = true;
    redraw();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 300);
  }
  function install(result: Snapshot, initial = false) {
    if (!result.catalog) return;
    const previousSelection = selection.current,
      previousActive = current()?.active;
    // Preserve local panel instances when another device moves a tab.
    const addresses = (c: Catalog | null) =>
      c?.workspaces.flatMap((w) =>
        w.layouts.flatMap((l) => [
          ...l.sessions.map((s) => ({ layout: l.id, key: 'chat:' + keyOf(s) })),
          ...[
            ...(l.widgets || []),
            ...Object.values(l.conversationTools || {}).flatMap((t) => t.widgets),
          ].map((w) => ({ layout: l.id, key: 'tool:' + w.id })),
        ]),
      ) || [];
    const previous = addresses(state.current.catalog),
      next = addresses(result.catalog);
    const removed = previous.filter(
      (p) => !next.some((n) => n.layout === p.layout && n.key === p.key),
    );
    for (const n of next.filter(
      (n) => !previous.some((p) => p.layout === n.layout && p.key === n.key),
    )) {
      const candidates = removed.filter((p) => p.key === n.key);
      if (candidates.length !== 1 || next.filter((p) => p.key === n.key).length !== 1) continue;
      const p = candidates[0],
        identity = panelIds.current.get(p.layout + ':' + p.key);
      if (identity) {
        panelIds.current.delete(p.layout + ':' + p.key);
        panelIds.current.set(n.layout + ':' + n.key, identity);
      }
    }
    state.current = { ...result, catalog: hydrate(result.catalog) };
    if (initial || !current()) selection.current = result.catalog.selectedLayout;
    redraw();
    if (initial || previousSelection !== selection.current || previousActive !== current()?.active)
      setRemoteVersion((v) => v + 1);
  }
  async function loadSaved() {
    if (busy.current) return;
    try {
      const result = await api<Snapshot>('workspaces');
      if (result.catalog) {
        dirty.current = false;
        blocked.current = false;
        setError('');
        install(result);
        setLoaded(true);
      } else throw Error('No saved workspace yet. Reload this page to import your existing tabs.');
    } catch (e) {
      setError(String(e));
    }
  }
  const installSnapshot = useEffectEvent(install);
  const saveMigration = useEffectEvent(changed);
  useEffect(() => {
    if (!authenticated) return;
    let stopped = false;
    mounted.current = true;
    async function poll() {
      if (busy.current || dirty.current || blocked.current) return;
      try {
        const result = await api<Snapshot>('workspaces');
        if (!Number.isInteger(result.revision)) throw Error('Invalid saved workspace response');
        if (stopped || busy.current || dirty.current || blocked.current) return;
        setError('');
        if (!state.current.catalog) {
          if (result.catalog) {
            installSnapshot(result, true);
            const legacy = readStoredSessions(),
              known = new Set(
                result.catalog.workspaces.flatMap((w) =>
                  w.layouts.flatMap((l) => l.sessions.map(keyOf)),
                ),
              );
            if (
              !sessionStorage.getItem('shared-workspaces-migrated') &&
              legacy.some((s) => !known.has(keyOf(s)))
            ) {
              const l = state.current.catalog!.workspaces[0].layouts[0];
              const existing = new Set(l.sessions.map(keyOf));
              l.sessions.push(...legacy.filter((s) => !existing.has(keyOf(s))));
              if (!l.active) l.active = keyOf(l.sessions[0]);
              sessionStorage.setItem('shared-workspaces-migrated', '1');
              saveMigration();
            } else sessionStorage.setItem('shared-workspaces-migrated', '1');
          } else {
            const l = freshLayout();
            l.sessions = readStoredSessions();
            const active = sessionStorage.getItem('workspace-active') || '';
            l.active = l.sessions.some((s) => keyOf(s) === active)
              ? active
              : keyOf(l.sessions[0] || { host: '', id: '' });
            if (!l.sessions.length) l.active = '';
            l.geometry = saveConversationModel(
              createConversationModel(sessionStorage.getItem(LAYOUT_KEY), l.sessions),
            );
            const w = { id: crypto.randomUUID(), name: 'Personal', layouts: [l] };
            state.current = {
              revision: 0,
              catalog: {
                structureVersion: 2,
                selectedWorkspace: w.id,
                selectedLayout: l.id,
                workspaces: [w],
              },
            };
            selection.current = l.id;
            saveMigration();
          }
          setLoaded(true);
        } else if (result.revision > state.current.revision) installSnapshot(result);
      } catch (e) {
        if (!stopped) setError('Could not load shared workspaces. ' + String(e));
      }
    }
    void poll();
    const interval = setInterval(() => void poll(), 2000);
    const focus = () => void poll();
    window.addEventListener('focus', focus);
    return () => {
      stopped = true;
      mounted.current = false;
      clearInterval(interval);
      clearTimeout(timer.current);
      window.removeEventListener('focus', focus);
    };
  }, [authenticated]);
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => {
      if (dirty.current || busy.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', leave);
    return () => window.removeEventListener('beforeunload', leave);
  }, []);
  const catalog = state.current.catalog,
    layout = current(),
    workspace = catalog?.workspaces.find((w) => w.layouts.some((l) => l.id === layout?.id));
  function setOpen(action: SetStateAction<Session[]>) {
    const l = current();
    if (!l) return;
    const next = (typeof action === 'function' ? action(l.sessions) : action).filter(
      (s) => !archived.current.has(keyOf(s)),
    );
    if (JSON.stringify(storedSessions(next)) === JSON.stringify(storedSessions(l.sessions))) return;
    const membershipChanged =
      JSON.stringify(next.map(keyOf)) !== JSON.stringify(l.sessions.map(keyOf));
    l.sessions = next;
    pruneGroups(l);
    if (l.active && !next.some((s) => keyOf(s) === l.active))
      l.active = next[0] ? keyOf(next[0]) : '';
    if (membershipChanged) changed();
    else redraw();
  }
  function archive(key: string, snapshot?: Snapshot) {
    archived.current.add(key);
    if (
      snapshot?.catalog &&
      snapshot.revision >= state.current.revision &&
      !dirty.current &&
      !busy.current &&
      !blocked.current
    ) {
      install(snapshot);
      return;
    }
    let touched = false;
    for (const w of state.current.catalog?.workspaces || [])
      for (const l of w.layouts) {
        if (!l.sessions.some((s) => keyOf(s) === key)) continue;
        l.sessions = l.sessions.filter((s) => keyOf(s) !== key);
        pruneGroups(l);
        if (l.active === key) l.active = l.sessions[0] ? keyOf(l.sessions[0]) : '';
        touched = true;
      }
    if (touched) changed();
  }
  function setActive(action: SetStateAction<string>) {
    const l = current();
    if (!l) return;
    const next = typeof action === 'function' ? action(l.active) : action;
    if (l.active === next || (next && !l.sessions.some((s) => keyOf(s) === next))) return;
    l.active = next;
    changed();
  }
  function geometry(id: string, value: string) {
    const l = state.current.catalog?.workspaces.flatMap((w) => w.layouts).find((l) => l.id === id);
    if (!l || l.geometry === value) return;
    l.geometry = value;
    changed();
  }
  function widgets(id: string, value: ToolWidget[]) {
    const l = state.current.catalog?.workspaces.flatMap((w) => w.layouts).find((l) => l.id === id);
    if (!l) return;
    l.widgets = value;
    changed();
  }
  function conversationTools(id: string, key: string, update: Partial<ConversationToolsState>) {
    const l = state.current.catalog?.workspaces.flatMap((w) => w.layouts).find((l) => l.id === id);
    if (!l || !l.sessions.some((s) => keyOf(s) === key)) return;
    const previous = l.conversationTools?.[key] || { widgets: [], geometry: null };
    const next = { ...previous, ...update };
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    l.conversationTools = { ...l.conversationTools, [key]: next };
    changed();
  }
  function group(layoutId: string, source: string, target: string, whole = true, drop?: GroupDrop) {
    const l = state.current.catalog?.workspaces
      .flatMap((w) => w.layouts)
      .find((l) => l.id === layoutId);
    if (l && combineConversations(l, source, target, whole, drop)) {
      choose(l.id);
      changed();
      setRemoteVersion((v) => v + 1);
    }
  }
  function detach(layoutId: string, key: string) {
    const l = state.current.catalog?.workspaces
      .flatMap((w) => w.layouts)
      .find((l) => l.id === layoutId);
    if (l && detachConversation(l, key)) {
      choose(l.id);
      changed();
      setRemoteVersion((v) => v + 1);
    }
  }
  function move(sourceId: string, key: string, workspaceId: string) {
    const c = state.current.catalog,
      source = c?.workspaces.flatMap((w) => w.layouts).find((l) => l.id === sourceId),
      target = c?.workspaces.find((w) => w.id === workspaceId)?.layouts[0];
    if (!source || !target) return;
    const widgets = source.conversationTools?.[groupOwner(source, key)]?.widgets || [];
    const keys = moveConversation(source, target, key);
    if (!keys.length) return;
    for (const id of [...keys.map((k) => 'chat:' + k), ...widgets.map((w) => 'tool:' + w.id)]) {
      const identity = panelKey(source.id, id);
      panelIds.current.delete(source.id + ':' + id);
      panelIds.current.set(target.id + ':' + id, identity);
    }
    choose(target.id);
    changed();
    setRemoteVersion((v) => v + 1);
  }
  function renameGroup(layoutId: string, key: string, name: string) {
    const l = state.current.catalog?.workspaces
      .flatMap((w) => w.layouts)
      .find((l) => l.id === layoutId);
    if (!l) return;
    conversationTools(layoutId, groupOwner(l, key), { name });
  }
  function containerGeometry(workspaceId: string | null, value: string) {
    const target = workspaceId
      ? state.current.catalog?.workspaces.find((w) => w.id === workspaceId)
      : state.current.catalog;
    if (!target || target.geometry === value) return;
    target.geometry = value;
    changed();
  }
  function choose(id: string) {
    const c = state.current.catalog,
      w = c?.workspaces.find((w) => w.layouts.some((l) => l.id === id));
    if (!c || !w || selection.current === id) return;
    selection.current = id;
    c.selectedWorkspace = w.id;
    c.selectedLayout = id;
    changed();
    setRemoteVersion((v) => v + 1);
  }
  function finishDelete(fallback: string) {
    const c = state.current.catalog!;
    if (!current()) {
      choose(fallback);
      return;
    }
    const w = c.workspaces.find((w) => w.layouts.some((l) => l.id === selection.current))!;
    c.selectedWorkspace = w.id;
    c.selectedLayout = selection.current;
    changed();
  }
  function manage(
    kind: 'workspace' | 'layout',
    action: 'add' | 'rename' | 'delete' | 'duplicate',
    name: string,
    targetId = selection.current,
  ) {
    const c = state.current.catalog,
      w = c?.workspaces.find((w) => w.id === targetId || w.layouts.some((l) => l.id === targetId)),
      l =
        w?.layouts.find((l) => l.id === targetId) ||
        w?.layouts.find((l) => l.id === selection.current) ||
        w?.layouts[0];
    if (!c || !w || !l) return;
    if (action === 'add' || action === 'duplicate') {
      const next =
        action === 'duplicate'
          ? { ...structuredClone(l), id: crypto.randomUUID(), name }
          : freshLayout(name);
      if (kind === 'workspace') {
        const nextWorkspace = { id: crypto.randomUUID(), name, layouts: [freshLayout()] };
        c.workspaces.push(nextWorkspace);
        choose(nextWorkspace.layouts[0].id);
      } else {
        w.layouts.push(next);
        choose(next.id);
      }
    } else if (action === 'rename') {
      (kind === 'workspace' ? w : l).name = name;
      changed();
    } else if (kind === 'workspace' && c.workspaces.length > 1) {
      c.workspaces = c.workspaces.filter((x) => x.id !== w.id);
      finishDelete(c.workspaces[0].layouts[0].id);
    } else if (kind === 'layout' && w.layouts.length > 1) {
      w.layouts = w.layouts.filter((x) => x.id !== l.id);
      finishDelete(w.layouts[0].id);
    }
  }
  return {
    panelKey,
    move,
    loaded,
    error,
    saving: saving || dirty.current,
    remoteVersion,
    catalog,
    workspace,
    layout,
    open: layout?.sessions || [],
    active: layout?.active || '',
    setOpen,
    setActive,
    geometry,
    widgets,
    conversationTools,
    group,
    detach,
    renameGroup,
    containerGeometry,
    choose,
    manage,
    loadSaved,
    archive,
    unarchive: (key: string) => archived.current.delete(key),
    currentLayoutId: () => selection.current,
  };
}
