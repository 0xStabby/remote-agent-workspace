import { TechSupport as DefaultTechSupport } from './components/TechSupport';
import { Machines } from './components/Machines';
import { DirectoryPicker } from './components/DirectoryPicker';
import { SidebarUsage } from './components/SidebarUsage';
import { useExploreState } from './hooks/useExploreState';
import { Explore } from './components/Explore';
import { coreWidgets } from './lib/types';
import { installed, site } from '../plugins/client';
import { ArtifactViewer } from './components/ArtifactViewer';
import { TabActivityProvider } from './components/TabActivity';
import { StablePanels } from './components/StablePanels';
import { PictureGallery } from './components/PictureGallery';
import { ForkIcon } from './components/ForkIcon';
import { Select } from './components/Select';
import React, { useMemo, useEffectEvent, useEffect, useRef, useState } from 'react';
import { projectForDirectory, projectHasId, projectHasPath } from './lib/projects';
import { WorkspaceEvents } from './lib/workspace-events';
import {
  Images,
  LayoutGrid,
  MessageSquare,
  Plus,
  Search,
  Server,
  Settings,
  Pin,
  Bell,
  LogOut,
  PanelLeft,
  X,
} from 'lucide-react';
import { api, keyOf } from './lib/api';
import type { HostView, Session, Project, Pending, ToolWidget } from './lib/types';
import { Login } from './components/Login';
import { Chat } from './components/Chat';
import { DesktopNotifications } from './components/DesktopNotifications';
import { GroupedConversations } from './components/GroupedConversations';
import { groupOwner } from './lib/conversation-groups';
import { storedSessions } from './lib/conversation-layout';
import { useWorkspaces } from './hooks/useWorkspaces';
import { NestedWorkspaces } from './components/NestedWorkspaces';
import { Approval } from './components/Approvals';
import { ProjectTools } from './components/ProjectTools';
import { Security } from './components/Security';
import './styles.css';
import { ProjectNavigation, type NavigationPreferences } from './components/ProjectNavigation';
import { ConversationSearch } from './components/ConversationNavigation';
import { WidgetPicker } from './components/WidgetPicker';
import { ProjectPage } from './pages/ProjectPage';
import { useRoute, sessionPath, ordinaryClick } from './hooks/useRoute';
const TechSupport = site.Support ?? DefaultTechSupport;
export default function App() {
  const [defaultPermission, setDefaultPermission] = useState<'workspace' | 'read-only' | 'full'>(
    'workspace',
  );
  const [pluginIds, setPluginIds] = useState<string[] | null>(null);
  const enabled = installed.filter((plugin) => pluginIds?.includes(plugin.id));
  const [machines, setMachines] = useState(false);
  const [gallery, setGallery] = useState<Session | null | undefined>(undefined);
  const [auth, setAuth] = useState<any>(null),
    [hosts, setHosts] = useState<HostView[]>([]),
    [projects, setProjects] = useState<Project[]>([]),
    [sessions, setSessions] = useState<Session[]>([]),
    [requests, setRequests] = useState<Pending[]>([]),
    [events] = useState(() => new WorkspaceEvents()),
    [error, setError] = useState('');
  const sessionsByKey = useMemo(() => new Map(sessions.map((s) => [keyOf(s), s])), [sessions]);
  const reading = useExploreState(!!auth?.authenticated, events);
  const { pins, seen } = reading;
  const shared = useWorkspaces(!!auth?.authenticated);
  const { open, active, setOpen, setActive } = shared;
  const { route, path, navigate } = useRoute();
  const view =
    route.kind === 'explore'
      ? 'explore'
      : route.kind === 'board'
        ? 'board'
        : route.kind === 'project'
          ? 'project'
          : 'chat';
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width:700px)').matches),
    [mobileNavigation, setMobileNavigation] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width:700px)'),
      viewport = window.visualViewport;
    const update = () => {
      setMobile(media.matches);
      if (!viewport || viewport.scale === 1) {
        const height = viewport?.height || window.innerHeight;
        document.documentElement.style.setProperty('--mobile-height', height + 'px'); // Safari can report a transient offset during rubber-band scrolling.
        const top = Math.max(
          0,
          Math.min(
            viewport?.offsetTop || 0,
            Math.max(0, document.documentElement.clientHeight - height),
          ),
        );
        document.documentElement.style.setProperty('--mobile-top', top + 'px');
        document.documentElement.toggleAttribute(
          'data-short-viewport',
          media.matches && height <= 450,
        );
      }
    };
    update();
    media.addEventListener('change', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      media.removeEventListener('change', update);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  useEffect(() => setMobileNavigation(false), [path]);
  useEffect(() => {
    if (mobile && mobileNavigation)
      document.querySelector<HTMLButtonElement>('.mobileNavigationClose')?.focus();
  }, [mobile, mobileNavigation]);
  const [wideLayout, setWideLayout] = useState(
    () => window.matchMedia('(min-width: 1101px)').matches,
  );
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1101px)');
    const changed = () => setWideLayout(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  const [navigationCollapsed, setNavigationCollapsed] = useState(false),
    [navigation, setNavigation] = useState<NavigationPreferences>({});
  const otherPreferences = useRef<Record<string, unknown>>({});
  const navigationHidden = mobile ? !mobileNavigation : navigationCollapsed;
  const [routeError, setRouteError] = useState(''),
    [routeLoading, setRouteLoading] = useState(false);
  const [hostFilter, setHostFilter] = useState(''),
    [projectFilter, setProjectFilter] = useState(''),
    [query, setQuery] = useState(''),
    [widgetTarget, setWidgetTarget] = useState<{ layout: string; conversation?: string } | null>(
      null,
    ),
    [settings, setSettings] = useState(false),
    [notifications, setNotifications] = useState(false),
    [notificationHistory, setNotificationHistory] = useState(false),
    [security, setSecurity] = useState(false),
    [command, setCommand] = useState(false),
    [newProject, setNewProject] = useState(false),
    [newSession, setNewSession] = useState(false),
    [codes, setCodes] = useState<string[]>([]),
    [connected, setConnected] = useState(false),
    [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [projectDraft, setProjectDraft] = useState({ host: '', name: '', path: '' }),
    [selectedProject, setSelectedProject] = useState('');
  const ready = useRef(false),
    archivedKeys = useRef(new Set<string>()),
    hostRef = useRef<HostView[]>([]),
    refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    for (const [key, r] of Object.entries(reading.state.threads)) {
      if (r.archived) archivedKeys.current.add(key);
      else if (r.archived === false) archivedKeys.current.delete(key);
    }
    setSessions((list) =>
      list.some((s) => archivedKeys.current.has(keyOf(s)))
        ? list.filter((s) => !archivedKeys.current.has(keyOf(s)))
        : list,
    );
  }, [reading.state.threads]);
  async function refresh() {
    try {
      const state = await api('state');
      setDefaultPermission(state.defaultPermission ?? 'workspace');
      setPluginIds(state.plugins ?? []);
      setHosts(state.hosts);
      hostRef.current = state.hosts;
      setProjects(state.projects);
      setRequests(state.requests);
      if (!ready.current) {
        const p = state.preferences;
        otherPreferences.current = p;
        setNavigation(p.navigation || {});
        setNavigationCollapsed(p.navigationCollapsed || false);
        ready.current = true;
      }
      await loadSessions(state.hosts);
    } catch (e) {
      setError(String(e));
    }
  }
  async function loadSessions(list = hostRef.current) {
    // Publish each machine independently. A slow host must not hold back other tabs.
    await Promise.all(
      list
        .filter((h) => h.state === 'online')
        .map(async ({ id: host }) => {
          const generation = (sessionLoads.current[host] || 0) + 1;
          sessionLoads.current[host] = generation;
          const result = await api('sessions/list', { host }).catch(() => null);
          if (!result || generation !== sessionLoads.current[host]) return;
          const incoming = new Map<string, Session>();
          for (const row of result.data) {
            const session = { ...row, host };
            if (!archivedKeys.current.has(keyOf(session))) incoming.set(keyOf(session), session);
          }
          setLoadedSessionHosts((old) => (old.includes(host) ? old : [...old, host]));
          setSessions((old) => {
            const remaining = new Map(incoming);
            const next = old.map((s) => {
              const key = keyOf(s);
              const updated = remaining.get(key);
              remaining.delete(key);
              return updated || s;
            });
            return [...next, ...remaining.values()];
          });
          setOpen((old) =>
            old.map((s) => {
              const updated = incoming.get(keyOf(s));
              return updated ? { ...updated, name: updated.name || s.name } : s;
            }),
          );
          setCursors((old) => (host in old ? old : { ...old, [host]: result.nextCursor }));
        }),
    );
  }
  useEffect(() => {
    if (!auth?.authenticated || !pins.length) return;
    let cancelled = false;
    void Promise.all(
      pins.map(async (key) => {
        const split = key.indexOf(':');
        if (split < 1) return null;
        try {
          const host = key.slice(0, split),
            r = await api('sessions/read', { host, threadId: key.slice(split + 1) });
          return { ...r.thread, host } as Session;
        } catch {
          return null;
        }
      }),
    ).then((rows) => {
      if (!cancelled)
        setSessions((list) => {
          const known = new Set(list.map(keyOf));
          return [...list, ...rows.filter((s): s is Session => !!s && !known.has(keyOf(s)))];
        });
    });
    return () => {
      cancelled = true;
    };
  }, [auth?.authenticated, pins]);
  const [loadedSessionHosts, setLoadedSessionHosts] = useState<string[]>([]);
  const sessionLoads = useRef<Record<string, number>>({});
  const openRef = useRef(open);
  openRef.current = open;

  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  async function startProjectSession(p: Project, layoutId?: string) {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setError('');
    try {
      const r = await api('sessions/new', { project: p.id });
      if (layoutId) shared.choose(layoutId);
      select({ ...r.thread, host: r.host });
      void refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }
  async function saveProjectAndStart(existing?: Project) {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setError('');
    let saved: Project | undefined;
    try {
      saved =
        existing ??
        (await api('projects', { ...projectDraft, id: crypto.randomUUID(), previews: [] }));
      setNewProject(false);
      setNewSession(false);
      const state = await api('state');
      setProjects(state.projects);
      const grouped: Project =
        state.projects.find((p: Project) => projectHasId(p, saved!.id)) || saved!;
      setSelectedProject(grouped.id);
      setHostFilter('');
      setProjectFilter('');
      setNavigationCollapsed(false);
      setNavigation((n) => ({
        ...n,
        order: n.order?.startsWith('projects') ? n.order : 'projects',
        hiddenProjects: (n.hiddenProjects || []).filter((id) => !projectHasId(grouped, id)),
        expandedProjects: [...new Set([...(n.expandedProjects || []), grouped.id])],
      }));
      const r = await api('sessions/new', { project: saved!.id });
      select({ ...r.thread, host: r.host });
      void refresh();
    } catch (e) {
      setError(
        saved
          ? 'Project saved, but the chat could not be opened: ' +
              String(e) +
              '. Use New session to continue.'
          : String(e),
      );
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }
  function scheduleRefresh() {
    if (refreshTimer.current) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = undefined;
      void loadSessions();
    }, 800);
  }
  useEffect(() => {
    if (!shared.loaded) return;
    sessionStorage.setItem('workspace-tabs', JSON.stringify(storedSessions(open)));
    sessionStorage.setItem('workspace-active', active);
  }, [open, active, shared.loaded]);
  useEffect(() => {
    void api('auth/status')
      .then(setAuth)
      .catch((e) => setError(String(e)));
  }, []);
  // Host events use the current layout without reconnecting the transport on each edit.
  const onWorkspaceMessage = useEffectEvent((e: MessageEvent) => {
    const m = JSON.parse(e.data);
    if (m.type === 'hosts') {
      setHosts(m.hosts);
      hostRef.current = m.hosts;
      scheduleRefresh();
    }
    if (m.type === 'projects') setProjects(m.projects);
    if (m.type === 'requests') {
      setRequests(m.requests);
      scheduleRefresh();
    }
    if (m.type === 'event') {
      if (m.message.method === 'thread/unarchived') {
        archivedKeys.current.delete(m.host + ':' + m.message.params.threadId);
        shared.unarchive(m.host + ':' + m.message.params.threadId);
        scheduleRefresh();
      }
      if (m.message.method === 'thread/archived') {
        const key = m.host + ':' + m.message.params.threadId;
        archivedKeys.current.add(key);
        setSessions((ss) => ss.filter((s) => keyOf(s) !== key));
        shared.archive(key, m.workspaces);
        if (location.pathname === sessionPath({ host: m.host, id: m.message.params.threadId })) {
          const next = openRef.current.find((s) => keyOf(s) !== key);
          setActive(next ? keyOf(next) : '');
          navigate(next ? sessionPath(next) : '/workspaces');
        }
      }
      if (m.message.method === 'serverRequest/resolved')
        setRequests((rs) =>
          rs.filter(
            (r) => !(r.host === m.host && String(r.id) === String(m.message.params.requestId)),
          ),
        );
      if (
        [
          'turn/started',
          'turn/completed',
          'thread/started',
          'thread/name/updated',
          'thread/status/changed',
          'thread/archived',
        ].includes(m.message.method)
      )
        scheduleRefresh();
    }
    events.emit(m);
  });
  const refreshWorkspace = useEffectEvent(refresh);
  const queueSessionRefresh = useEffectEvent(scheduleRefresh);
  const refreshSessions = useEffectEvent(() => loadSessions());
  useEffect(() => {
    if (!auth?.authenticated) return;
    void refreshWorkspace();
    let ws: WebSocket,
      retry: ReturnType<typeof setTimeout>,
      closed = false;
    function connect() {
      ws = new WebSocket(
        `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/events`,
      );
      ws.onopen = () => {
        if (closed) return;
        setConnected(true);
        events.emit({ type: 'resync' });
        void refreshWorkspace();
      };
      ws.onmessage = (event) => {
        if (!closed) onWorkspaceMessage(event);
      };
      ws.onclose = () => {
        if (closed) return;
        setConnected(false);
        retry = setTimeout(connect, 3000);
      };
    }
    connect();
    const foreground = () => {
      if (document.visibilityState === 'visible') queueSessionRefresh();
    };
    window.addEventListener('focus', foreground);
    document.addEventListener('visibilitychange', foreground);
    const timer = setInterval(() => void refreshSessions(), 30000);
    return () => {
      window.removeEventListener('focus', foreground);
      document.removeEventListener('visibilitychange', foreground);
      cleanup();
    };
    function cleanup() {
      closed = true;
      clearInterval(timer);
      clearTimeout(retry);
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      ws?.close();
    }
  }, [auth?.authenticated, events]);
  useEffect(() => {
    if (!ready.current) return;
    const t = setTimeout(
      () =>
        void api('preferences', {
          ...otherPreferences.current,
          navigationCollapsed,
          navigation,
        }).catch(() => {}),
      500,
    );
    return () => clearTimeout(t);
  }, [navigationCollapsed, navigation]);
  const onShortcut = useEffectEvent((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      e.preventDefault();
      setCommand((c) => !c);
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
      e.preventDefault();
      if (mobile) setMobileNavigation((v) => !v);
      else setNavigationCollapsed((v) => !v);
    }
    if (e.shiftKey && e.key === 'Escape') {
      reading.markAll(sessions);
    }
    if ((e.metaKey || e.ctrlKey) && e.altKey && e.key === 'a') {
      e.preventDefault();
      const waiting = sessions.filter((s) => status(s) === 'Needs attention');
      const next = waiting[(waiting.findIndex((s) => keyOf(s) === active) + 1) % waiting.length];
      if (next) select(next);
    }
    if (e.key === 'Escape') {
      setCommand(false);
      setMobileNavigation(false);
    }
  });
  useEffect(() => {
    const f = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, []);
  function select(s: Session) {
    setMobileNavigation(false);
    const key = keyOf(s);
    const layouts = shared.catalog?.workspaces.flatMap((w) => w.layouts) || [],
      current = layouts.find((l) => l.id === shared.currentLayoutId());
    const existing = [current, ...layouts].find((l) => l?.sessions.some((x) => keyOf(x) === key));
    if (existing) shared.choose(existing.id);
    const layout = shared.currentLayoutId();
    requestAnimationFrame(() =>
      window.dispatchEvent(
        new CustomEvent('workspace-focus-conversation', {
          detail: { key, layout, tab: existing ? groupOwner(existing, key) : key },
        }),
      ),
    );
    setSessions((list) => (list.some((x) => keyOf(x) === key) ? list : [...list, s]));
    setOpen((list) => (list.some((x) => keyOf(x) === key) ? list : [...list, s]));
    setActive(key);
    navigate(sessionPath(s));
    setCommand(false);
  }

  async function conversationAction(
    s: Session,
    action: 'rename' | 'archive' | 'unarchive',
    text?: string,
  ) {
    const key = keyOf(s);
    const result = await api('sessions/action', {
      host: s.host,
      threadId: s.id,
      action,
      ...(text === undefined ? {} : { text }),
    });
    if (action === 'rename') {
      setSessions((list) => list.map((x) => (keyOf(x) === key ? { ...x, name: text! } : x)));
      setOpen((list) => list.map((x) => (keyOf(x) === key ? { ...x, name: text! } : x)));
    }
    if (action === 'archive') {
      archivedKeys.current.add(key);
      setSessions((list) => list.filter((x) => keyOf(x) !== key));
      shared.archive(key, result.workspaces);
      if (location.pathname === sessionPath(s)) {
        const next = openRef.current.find((x) => keyOf(x) !== key);
        navigate(next ? sessionPath(next) : '/workspaces');
      }
    }
    if (action === 'unarchive') {
      archivedKeys.current.delete(key);
      shared.unarchive(key);
      setSessions((list) => [
        ...list.filter((x) => keyOf(x) !== key),
        { ...s, ...result.thread, host: s.host },
      ]);
    }
  }
  const chatNavigation = {
    pins,
    seen,
    activeKey: active,
    status,
    onPin: reading.pin,
    onUnread: reading.unread,
    onAction: conversationAction,
    onSelect: select,
  };
  function setView(next: string) {
    setMobileNavigation(false);
    navigate(
      next === 'board'
        ? '/'
        : open.find((s) => keyOf(s) === active)
          ? sessionPath(open.find((s) => keyOf(s) === active)!)
          : '/workspaces',
    );
  }
  const routeHost = route.kind === 'session' ? route.host : '';
  const routeThread = route.kind === 'session' ? route.threadId : '';
  const routeHostState = hosts.find((h) => h.id === routeHost)?.state;
  const currentLayoutId = useEffectEvent(() => shared.currentLayoutId());
  const onSessionRead = useEffectEvent((s: Session) => {
    setOpen((list) =>
      list.some((x) => keyOf(x) === keyOf(s))
        ? list.map((x) => (keyOf(x) === keyOf(s) ? s : x))
        : [...list, s],
    );
    setActive(keyOf(s));
  });
  useEffect(() => {
    setRouteError('');
    if (!auth?.authenticated || !shared.loaded || route.kind !== 'session') return;
    let cancelled = false;
    const layoutId = currentLayoutId();
    setRouteLoading(true);
    // Read by ID rather than relying on the paginated overview or another tab's storage.
    api('sessions/read', { host: routeHost, threadId: routeThread })
      .then((r) => {
        if (cancelled || layoutId !== currentLayoutId()) return;
        onSessionRead({ ...r.thread, host: routeHost });
      })
      .catch((e) => {
        if (
          !cancelled &&
          !openRef.current.some((s) => s.host === routeHost && s.id === routeThread)
        )
          setRouteError(String(e));
      })
      .finally(() => {
        if (!cancelled) setRouteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    path,
    route.kind,
    routeHost,
    routeThread,
    auth?.authenticated,
    routeHostState,
    shared.loaded,
  ]);
  const restored = useRef(false);
  // Only a remote selection change should drive navigation, never an ordinary route edit.
  const restoreRemoteSelection = useEffectEvent(() => {
    if (!shared.loaded || !shared.layout || route.kind === 'file') return;
    const first = !restored.current;
    restored.current = true;
    if (first && route.kind !== 'board' && route.kind !== 'workspaces') return;
    if (!first && (route.kind === 'project' || route.kind === 'explore')) return;
    const target = open.find((s) => keyOf(s) === active);
    if (
      first &&
      !target &&
      !shared.layout.widgets?.length &&
      shared.catalog?.workspaces.length === 1 &&
      shared.workspace?.layouts.length === 1 &&
      !shared.catalog.geometry &&
      !shared.workspace.geometry
    )
      return;
    navigate(target ? sessionPath(target) : '/workspaces');
  });
  useEffect(() => {
    if (shared.loaded) restoreRemoteSelection();
  }, [shared.loaded, shared.remoteVersion]);
  function status(s: Session) {
    if (hosts.find((h) => h.id === s.host)?.state !== 'online') return 'Offline';
    if (
      requests.some((r) => r.host === s.host && r.params.threadId === s.id) ||
      (s.status?.type === 'active' &&
        s.status.activeFlags?.some((f) => String(f).includes('waiting')))
    )
      return 'Needs attention';
    return s.status?.type === 'active' ? 'Running' : 'Idle';
  }
  const filtered = sessions
    .filter(
      (s) =>
        (!hostFilter || s.host === hostFilter) &&
        (!projectFilter ||
          projects.some(
            (p) => projectHasId(p, projectFilter) && projectHasPath(p, s.host, s.cwd),
          )) &&
        `${s.name || ''} ${s.preview} ${s.cwd}`.toLowerCase().includes(query.toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(pins.includes(keyOf(b))) - Number(pins.includes(keyOf(a))) ||
        b.updatedAt - a.updatedAt,
    );
  const pageProject =
    route.kind === 'project' ? projects.find((p) => projectHasId(p, route.projectId)) : undefined;
  const current =
      route.kind === 'session'
        ? open.find((s) => s.host === route.host && s.id === route.threadId)
        : undefined,
    project = current
      ? projects.find((p) => projectHasPath(p, current.host, current.cwd))
      : undefined;
  function renderTool(widget: ToolWidget) {
    const plugin = installed.find((p) => p.widget?.kind === widget.kind);
    if (plugin?.widget) {
      if (!enabled.includes(plugin))
        return <div className="empty">{widget.kind} is unavailable. This tab is saved.</div>;
      const Widget = plugin.widget.component;
      return <Widget projects={projects} projectId={widget.projectId} />;
    }
    if (!coreWidgets.some((kind) => kind === widget.kind))
      return <div className="empty">This widget requires an uninstalled plugin.</div>;
    const p = projects.find((p) => projectHasId(p, widget.projectId));
    const location = p?.locations?.find((loc) => loc.id === widget.projectId);
    return p ? (
      <ProjectTools
        project={location ? projectForDirectory(p, location.path) : p}
        tool={widget.kind}
        onSaved={() => void refresh()}
      />
    ) : (
      <div className="empty">
        This project is unavailable. Close this widget and add one for an existing project.
      </div>
    );
  }
  function openWidget(kind: ToolWidget['kind']) {
    const l = shared.layout;
    if (!l) return;
    const existing = l.widgets?.find((w) => w.kind === kind);
    if (!existing)
      shared.widgets(l.id, [
        ...(l.widgets || []),
        {
          id: 'widget:' + crypto.randomUUID(),
          kind,
          projectId: pageProject?.id || project?.id || projects[0]?.id || 'plugin',
        },
      ]);
    navigate('/workspaces');
    setView('chat');
    if (existing)
      requestAnimationFrame(() =>
        window.dispatchEvent(
          new CustomEvent('workspace-focus-conversation', {
            detail: { key: existing.id, layout: l.id },
          }),
        ),
      );
  }
  const launchQuery = useRef(new URLSearchParams(location.search));
  const launchWidgets = useEffectEvent(() => {
    for (const { widget } of enabled)
      if (widget && launchQuery.current.has(widget.query)) {
        launchQuery.current.delete(widget.query);
        openWidget(widget.kind);
      }
  });
  useEffect(() => {
    if (shared.loaded && shared.layout?.id && pluginIds) launchWidgets();
  }, [shared.loaded, shared.layout?.id, pluginIds]);
  function widgetProjectId(target: { layout: string; conversation?: string }) {
    const l = shared.catalog?.workspaces
        .flatMap((w) => w.layouts)
        .find((l) => l.id === target.layout),
      s = l?.sessions.find((s) => keyOf(s) === target.conversation),
      p = s && projects.find((p) => projectHasPath(p, s.host, s.cwd));
    return p && s ? projectForDirectory(p, s.cwd).id : undefined;
  }
  if (!auth) return <div className="empty">{error || 'Opening your workspace…'}</div>;
  if (!auth.authenticated)
    return (
      <Login
        setup={auth.setupRequired}
        onLogin={(c) => {
          setAuth({ authenticated: true });
          if (c) setCodes(c);
        }}
      />
    );
  if (route.kind === 'file')
    return (
      <ArtifactViewer key={route.host + route.filePath} host={route.host} path={route.filePath} />
    );
  const selectedHost = hosts.find(
    (h) => h.id === projects.find((p) => p.id === selectedProject)?.host,
  );
  const initialPermission =
    selectedHost?.agentAccess && defaultPermission === 'full' ? 'workspace' : defaultPermission;
  const panels = new Map<string, (owner: Window) => React.ReactNode>();
  for (const l of shared.catalog?.workspaces.flatMap((w) => w.layouts) || []) {
    for (const s of l.sessions)
      panels.set(shared.panelKey(l.id, 'chat:' + keyOf(s)), (ownerWindow) => (
        <Chat
          currentChat={l.id === shared.layout?.id && keyOf(s) === active}
          harness={hosts.find((h) => h.id === s.host)?.harness}
          allowFullAccess={hosts.find((h) => h.id === s.host)?.agentAccess !== 'workspace'}
          readingReady={reading.loaded}
          ownerWindow={ownerWindow}
          key={keyOf(s)}
          session={s}
          onPictures={() => setGallery(s)}
          requests={requests}
          events={events}
          connected={connected && hosts.some((h) => h.id === s.host && h.state === 'online')}
          onRefresh={() => void refresh()}
          onFork={(s) => {
            shared.choose(l.id);
            select(s);
          }}
        />
      ));
    for (const w of [
      ...(l.widgets || []),
      ...Object.values(l.conversationTools || {}).flatMap((t) => t.widgets),
    ])
      panels.set(shared.panelKey(l.id, 'tool:' + w.id), () => renderTool(w));
  }
  const navigationButton = (
    <button
      className="navigationToggle"
      aria-label={navigationHidden ? 'Expand navigation' : 'Collapse navigation'}
      title={navigationHidden ? 'Expand navigation' : 'Collapse navigation'}
      aria-expanded={!navigationHidden}
      aria-controls="workspace-navigation"
      onClick={() => (mobile ? setMobileNavigation((v) => !v) : setNavigationCollapsed((v) => !v))}
    >
      <PanelLeft size={18} />
    </button>
  );
  return (
    <TabActivityProvider
      events={events}
      status={(s) => (connected ? status(sessionsByKey.get(keyOf(s)) || s) : 'Reconnecting')}
    >
      <div className="app">
        <aside
          id="workspace-navigation"
          aria-label="Navigation"
          className="sidebar"
          hidden={navigationHidden}
        >
          {mobile && (
            <button
              className="mobileNavigationClose"
              aria-label="Close sidebar"
              onClick={() => {
                setMobileNavigation(false);
                requestAnimationFrame(() =>
                  Array.from(document.querySelectorAll<HTMLButtonElement>('.navigationToggle'))
                    .find((el) => el.getClientRects().length)
                    ?.focus(),
                );
              }}
            >
              <X size={19} />
            </button>
          )}
          <div className="sidebarScroll">
            <div className="logo">
              <img className="brandMark small" src="/logo.svg" alt="RAW" width="36" height="36" />
              <div>
                Remote Agent
                <br />
                Workspace<small>SELF-HOSTED</small>
              </div>
              <button
                className="notificationBell"
                aria-label={
                  'Notification history, ' +
                  (reading.state.notifications || []).filter((n) => !n.read).length +
                  ' unread'
                }
                aria-haspopup="dialog"
                aria-expanded={notificationHistory}
                onClick={() => setNotificationHistory(true)}
              >
                <Bell size={18} />
                {(reading.state.notifications || []).some((n) => !n.read) && (
                  <span className="notificationBadge">
                    {(reading.state.notifications || []).filter((n) => !n.read).length}
                  </span>
                )}
              </button>
            </div>
            <SidebarUsage hosts={hosts} events={events} />
            <button className="searchTrigger" onClick={() => setCommand(true)}>
              <Search size={15} /> Search conversations <kbd>⌘ K</kbd>
            </button>
            {view !== 'project' && (
              <button
                className="primary sidebarNewSession"
                onClick={() => {
                  setSelectedProject(
                    project?.id ||
                      projectFilter ||
                      projects.find((p) => !hostFilter || p.host === hostFilter)?.id ||
                      '',
                  );
                  setMobileNavigation(false);
                  setNewSession(true);
                }}
              >
                <Plus size={16} />
                New session
              </button>
            )}
            <nav>
              <button
                onClick={() => {
                  setMobileNavigation(false);
                  setMachines(true);
                }}
              >
                <Server size={17} />
                Machines<span>{hosts.length}</span>
              </button>
              {enabled.flatMap((plugin) =>
                plugin.actions.map(({ label, icon: Icon, title, run }) => (
                  <button
                    key={plugin.id + ':' + label}
                    title={title}
                    onClick={() => {
                      setMobileNavigation(false);
                      run(openWidget);
                    }}
                  >
                    <Icon size={17} />
                    {label}
                  </button>
                )),
              )}
              <button
                className={view === 'board' ? 'selected' : ''}
                onClick={() => setView('board')}
              >
                <LayoutGrid size={17} />
                Overview<span>{sessions.length}</span>
              </button>
              <button
                className={view === 'explore' ? 'selected' : ''}
                onClick={() => {
                  setMobileNavigation(false);
                  navigate('/?explore=' + reading.state.settings.defaultView);
                }}
              >
                <LayoutGrid size={17} />
                Explore <small>LAB</small>
              </button>
              <button className={view === 'chat' ? 'selected' : ''} onClick={() => setView('chat')}>
                <MessageSquare size={17} />
                Workspaces<span>{open.length}</span>
              </button>
              <button
                onClick={() => {
                  setMobileNavigation(false);
                  setGallery(null);
                }}
              >
                <Images size={17} />
                Pictures
              </button>
            </nav>
            <ProjectNavigation
              {...chatNavigation}
              loadedHosts={loadedSessionHosts}
              preferences={navigation}
              onPreferences={setNavigation}
              sessions={sessions}
              hostFilter={hostFilter}
              onHostFilter={setHostFilter}
              onSearch={() => setCommand(true)}
              projects={projects}
              hosts={hosts}
              activeId={pageProject?.id || project?.id}
              creating={creating}
              onCreate={(p) => void startProjectSession(p)}
              onNavigate={navigate}
              onSelect={select}
              onAdd={() => {
                setProjectDraft({
                  host: hosts[0]?.id || '',
                  name: '',
                  path: hosts[0]?.roots[0] || '',
                });
                setNewProject(true);
              }}
            />
          </div>
          <div className="sidebarBottom">
            <button
              onClick={() => {
                setMobileNavigation(false);
                setSettings(true);
              }}
            >
              <Settings size={16} />
              Settings
            </button>
            <small>
              <span className={'dot ' + (connected ? 'online' : 'offline')} />
              {connected ? 'Connected to workspace' : 'Reconnecting…'}
            </small>
          </div>
        </aside>
        {mobile && mobileNavigation && (
          <button
            className="navigationScrim"
            aria-label="Close navigation"
            onClick={() => {
              setMobileNavigation(false);
              requestAnimationFrame(() =>
                Array.from(document.querySelectorAll<HTMLButtonElement>('.navigationToggle'))
                  .find((el) => el.getClientRects().length)
                  ?.focus(),
              );
            }}
          />
        )}
        <main className="main" inert={mobile && mobileNavigation}>
          {enabled.map(({ id, Overlay }) =>
            Overlay ? (
              <Overlay
                key={id}
                projects={projects}
                current={current}
                projectId={pageProject?.id || project?.id}
              />
            ) : null,
          )}
          {reading.error && (
            <div className="error dismiss" role="alert">
              {reading.error}
              <button
                onClick={() => {
                  reading.clearError();
                  void reading.refresh();
                }}
              >
                Refresh shared state
              </button>
            </div>
          )}
          {error && (
            <div className="error dismiss" role="alert">
              {error}
              <button onClick={() => setError('')}>Dismiss</button>
            </div>
          )}
          {route.kind === 'explore' && (
            <Explore
              reading={reading}
              events={events}
              view={route.view}
              onView={(v) => {
                navigate('/?explore=' + v);
                void reading.mutate({ kind: 'settings', patch: { defaultView: v } });
              }}
              sessions={sessions}
              projects={projects}
              hosts={hosts}
              workspaces={shared.catalog?.workspaces || []}
              pins={pins}
              seen={seen}
              onSelect={select}
              onPin={chatNavigation.onPin}
              onNavigate={navigate}
              onSearch={() => setCommand(true)}
              onMore={async (host) => {
                const r = await api('sessions/list', { host, cursor: cursors[host] });
                setSessions((ss) => {
                  const known = new Set(ss.map(keyOf));
                  return [
                    ...ss,
                    ...r.data
                      .map((s: Session) => ({ ...s, host }))
                      .filter(
                        (s: Session) => !known.has(keyOf(s)) && !archivedKeys.current.has(keyOf(s)),
                      ),
                  ];
                });
                setCursors((c) => ({ ...c, [host]: r.nextCursor }));
              }}
              cursors={cursors}
              navigation={navigationButton}
              loadedHosts={loadedSessionHosts}
            />
          )}
          {view === 'project' ? (
            pageProject ? (
              <ProjectPage
                navigation={navigationButton}
                seen={seen}
                status={status}
                liveSessions={sessions}
                key={pageProject.id}
                project={pageProject}
                host={hosts.find((h) => h.id === pageProject.host)}
                creating={creating}
                onCreate={(p) => void startProjectSession(p)}
                onSelect={select}
              />
            ) : (
              <div className="empty">
                {navigationButton}
                <h2>{ready.current ? 'Project unavailable' : 'Loading project…'}</h2>
                <button onClick={() => setView('board')}>Browse sessions</button>
              </div>
            )
          ) : view === 'board' ? (
            <div className="board">
              <div className="boardTitle">
                {navigationButton}
                <div>
                  <p className="eyebrow">YOUR WORK, ACROSS EVERY MACHINE</p>
                  <h1>
                    Mission control<span>.</span>
                  </h1>
                  <p className="muted">Keep the important things moving.</p>
                </div>
                <button onClick={() => void refresh()}>Refresh</button>
              </div>
              <div className="stats">
                {['Needs attention', 'Running', 'Idle', 'Offline'].map((st) => (
                  <div key={st}>
                    <span className={'statDot ' + st.replace(' ', '').toLowerCase()} />
                    <strong>{sessions.filter((s) => status(s) === st).length}</strong>
                    <span>{st}</span>
                  </div>
                ))}
              </div>
              <div className="toolbar filterbar">
                <Search size={16} />
                <input
                  aria-label="Filter sessions"
                  placeholder="Search sessions, projects, or paths…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {projectFilter && (
                  <button onClick={() => setProjectFilter('')}>Clear project ×</button>
                )}
                {hostFilter && <button onClick={() => setHostFilter('')}>Clear host ×</button>}
              </div>
              {requests
                .filter(
                  (r) => !sessions.some((s) => s.id === r.params.threadId && s.host === r.host),
                )
                .map((r) => (
                  <Approval
                    key={r.host + String(r.id)}
                    request={r}
                    onChange={() => void refresh()}
                  />
                ))}
              {['Needs attention', 'Running', 'Idle', 'Offline'].map((st) => {
                const rows = filtered.filter((s) => status(s) === st);
                if (!rows.length) return null;
                return (
                  <section className="sessionGroup" key={st}>
                    <h2>
                      <span className={'statDot ' + st.replace(' ', '').toLowerCase()} />
                      {st}
                      <span>{rows.length}</span>
                    </h2>
                    <div className="sessionGrid">
                      {rows.map((s) => (
                        <article
                          key={keyOf(s)}
                          className={
                            'sessionCard ' + (st === 'Needs attention' ? 'attentionCard' : '')
                          }
                        >
                          <div className="cardMeta">
                            <span>{hosts.find((h) => h.id === s.host)?.name || s.host}</span>
                            <button
                              title="Pin session"
                              className={pins.includes(keyOf(s)) ? 'pinned' : ''}
                              onClick={() => reading.pin(s)}
                            >
                              <Pin size={14} />
                            </button>
                          </div>
                          <a
                            className="cardBody"
                            href={sessionPath(s)}
                            onClick={(e) => {
                              if (ordinaryClick(e)) {
                                e.preventDefault();
                                select(s);
                              }
                            }}
                          >
                            <h3>
                              {s.updatedAt > (seen[keyOf(s)] || 0) && <span className="unread" />}
                              <ForkIcon session={s} />
                              {s.name || s.preview?.slice(0, 75) || 'Untitled session'}
                            </h3>
                            <p>{s.preview?.slice(0, 140) || 'Open this session to continue.'}</p>
                            <footer>
                              <code>{s.cwd.split('/').filter(Boolean).slice(-2).join('/')}</code>
                              <span>
                                {new Date(s.updatedAt * 1000).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                            </footer>
                          </a>
                        </article>
                      ))}
                    </div>
                  </section>
                );
              })}
              {!filtered.length && (
                <div className="empty">
                  <h2>
                    {hosts.some((h) => h.state === 'online')
                      ? 'No sessions here yet.'
                      : 'Waiting for your hosts.'}
                  </h2>
                  <p>
                    {hosts.some((h) => h.state === 'online')
                      ? 'Save a project and start a session, or change the filters.'
                      : 'Offline hosts stay listed. Existing Codex work continues independently.'}
                  </p>
                </div>
              )}
              <div className="toolbar wrap">
                {hosts
                  .filter((h) => cursors[h.id])
                  .map((h) => (
                    <button
                      key={h.id}
                      onClick={() =>
                        void api('sessions/list', { host: h.id, cursor: cursors[h.id] }).then(
                          (r) => {
                            setSessions((ss) => {
                              const known = new Set(ss.map(keyOf));
                              return [
                                ...ss,
                                ...r.data
                                  .map((s: any) => ({ ...s, host: h.id }))
                                  .filter((s: Session) => !known.has(keyOf(s))),
                              ];
                            });
                            setCursors((c) => ({ ...c, [h.id]: r.nextCursor }));
                          },
                        )
                      }
                    >
                      Older sessions · {h.name}
                    </button>
                  ))}
              </div>
            </div>
          ) : null}
          <div className="workspaces" hidden={view !== 'chat'}>
            {routeError && !current ? (
              <div className="empty" role="alert">
                {navigationButton}
                <h2>Conversation unavailable</h2>
                <p>{routeError}</p>
                <button onClick={() => location.reload()}>Retry</button>
                <button onClick={() => setView('board')}>Browse sessions</button>
              </div>
            ) : null}
            <div className="conversationSurface" hidden={!!routeError && !current}>
              <StablePanels panels={panels}>
                <NestedWorkspaces
                  support={
                    <TechSupport
                      projects={projects}
                      hosts={hosts}
                      state={shared}
                      creating={creating}
                      onStart={startProjectSession}
                    />
                  }
                  navigation={navigationButton}
                  state={shared}
                  narrow={!wideLayout}
                  renderLayout={(l, visible) => (
                    <>
                      <GroupedConversations
                        sessionsByKey={sessionsByKey}
                        layout={l}
                        state={shared}
                        visible={visible}
                        narrow={!wideLayout}
                        onSelect={(s) => {
                          if (l.id !== shared.layout?.id) shared.choose(l.id);
                          select(s);
                        }}
                        onClose={(ids, next) => {
                          if (l.id !== shared.layout?.id) shared.choose(l.id);
                          setOpen((list) => list.filter((s) => !ids.includes(keyOf(s))));
                          const target = l.sessions.find((s) => keyOf(s) === next);
                          setActive(target ? keyOf(target) : '');
                          navigate(target ? sessionPath(target) : '/workspaces');
                        }}
                        onAddTool={(key) => setWidgetTarget({ layout: l.id, conversation: key })}
                      />
                      {!l.sessions.length && !l.widgets?.length && (
                        <div className="empty nestedEmpty">
                          <MessageSquare size={26} />
                          <h2>
                            {routeLoading
                              ? 'Opening conversation…'
                              : route.kind === 'missing'
                                ? 'Page not found'
                                : 'Choose a session to get started.'}
                          </h2>
                          <button
                            onClick={() => {
                              shared.choose(l.id);
                              setView('board');
                            }}
                          >
                            Browse sessions
                          </button>
                        </div>
                      )}
                    </>
                  )}
                />
              </StablePanels>
            </div>
          </div>
        </main>
        <DesktopNotifications
          reading={reading}
          historyOpen={notificationHistory}
          closeHistory={() => setNotificationHistory(false)}
          open={notifications}
          onClose={() => setNotifications(false)}
          events={events}
          sessions={sessions}
          navigate={(path) => {
            setMobileNavigation(false);
            const layouts = shared.catalog?.workspaces.flatMap((w) => w.layouts) || [];
            const layout = [shared.layout, ...layouts].find((l) =>
              l?.sessions.some((s) => sessionPath(s) === path),
            );
            const target = layout?.sessions.find((s) => sessionPath(s) === path);
            if (layout && target) {
              shared.choose(layout.id);
              select(target);
            } else navigate(path);
          }}
        />
        {machines && (
          <Machines
            hosts={hosts}
            projects={projects}
            close={() => setMachines(false)}
            start={(project) => {
              setMachines(false);
              void saveProjectAndStart(project);
            }}
            addProject={(host) => {
              setMachines(false);
              setProjectDraft({ host: host.id, name: '', path: host.roots[0] || '' });
              setNewProject(true);
            }}
          />
        )}
        {settings && (
          <div className="modalBackdrop" onClick={() => setSettings(false)}>
            <section
              className="modal settingsMenu"
              role="dialog"
              aria-label="Settings"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setSettings(false);
              }}
            >
              <header>
                <h2>Settings</h2>
                <button autoFocus onClick={() => setSettings(false)}>
                  Close
                </button>
              </header>
              <button
                aria-label="Notifications"
                onClick={() => {
                  setSettings(false);
                  setNotifications(true);
                }}
              >
                <Bell size={18} />
                <span>
                  Notifications<small>Desktop alerts and reply sounds</small>
                </span>
              </button>
              <button
                aria-label="Security"
                onClick={() => {
                  setSettings(false);
                  setSecurity(true);
                }}
              >
                <Settings size={18} />
                <span>
                  Security<small>Passkeys and signed-in devices</small>
                </span>
              </button>
              <button
                onClick={() =>
                  void api('auth/logout', {})
                    .then(() => location.reload())
                    .catch((e) => setError(String(e)))
                }
              >
                <LogOut size={18} />
                <span>Sign out</span>
              </button>
            </section>
          </div>
        )}
        {gallery !== undefined && (
          <PictureGallery
            hosts={hosts}
            scope={gallery}
            onClose={() => setGallery(undefined)}
            onSelect={select}
          />
        )}
        {widgetTarget && (
          <WidgetPicker
            projects={projects}
            initial={widgetProjectId(widgetTarget)}
            onClose={() => setWidgetTarget(null)}
            onAdd={(widget) => {
              const l = shared.catalog?.workspaces
                .flatMap((w) => w.layouts)
                .find((l) => l.id === widgetTarget.layout);
              if (l) {
                if (widgetTarget.conversation)
                  shared.conversationTools(l.id, widgetTarget.conversation, {
                    widgets: [
                      ...(l.conversationTools?.[widgetTarget.conversation]?.widgets || []),
                      widget,
                    ],
                  });
                else shared.widgets(l.id, [...(l.widgets || []), widget]);
              }
              setWidgetTarget(null);
            }}
          />
        )}
        {security && <Security onClose={() => setSecurity(false)} />}
        {codes.length > 0 && (
          <div className="modalBackdrop">
            <section className="modal">
              <h2>Save your recovery codes</h2>
              <p>
                Each code works once. Store these somewhere private; they will not be shown again.
              </p>
              <pre>{codes.join('\n')}</pre>
              <button className="primary" onClick={() => setCodes([])}>
                I saved them
              </button>
            </section>
          </div>
        )}
        {command && (
          <ConversationSearch {...chatNavigation} hosts={hosts} onClose={() => setCommand(false)} />
        )}
        {newProject && (
          <div className="modalBackdrop">
            <form
              className="modal"
              onSubmit={(e) => {
                e.preventDefault();
                void saveProjectAndStart();
              }}
            >
              <header>
                <h2>Save a project</h2>
                <button
                  type="button"
                  onClick={() => {
                    setNewProject(false);
                  }}
                >
                  Close
                </button>
              </header>
              <label>
                Host
                <Select
                  aria-label="Host"
                  value={projectDraft.host}
                  onChange={(e) =>
                    setProjectDraft({
                      ...projectDraft,
                      host: e.target.value,
                      path: hosts.find((h) => h.id === e.target.value)?.roots[0] || '',
                    })
                  }
                >
                  {hosts.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                Name
                <input
                  required
                  value={projectDraft.name}
                  onChange={(e) => setProjectDraft({ ...projectDraft, name: e.target.value })}
                />
              </label>
              <DirectoryPicker
                host={projectDraft.host}
                roots={hosts.find((h) => h.id === projectDraft.host)?.roots || []}
                value={projectDraft.path}
                onChange={(path) => setProjectDraft((d) => ({ ...d, path }))}
              />
              <p className="muted">
                The directory must already exist under a configured project root.
              </p>
              <p className="muted">Saving opens a new chat in this project.</p>
              <button className="primary" disabled={creating}>
                {creating ? 'Saving and opening…' : 'Save project'}
              </button>
            </form>
          </div>
        )}
        {newSession && (
          <div className="modalBackdrop">
            <form
              className="modal"
              onSubmit={(e) => {
                e.preventDefault();
                void api('sessions/new', { project: selectedProject })
                  .then((r) => {
                    select({ ...r.thread, host: r.host });
                    setNewSession(false);
                    void refresh();
                  })
                  .catch((e) => setError(String(e)));
              }}
            >
              <header>
                <h2>New Codex session</h2>
                <button type="button" onClick={() => setNewSession(false)}>
                  Close
                </button>
              </header>
              <label>
                Project
                <Select
                  aria-label="Project"
                  required
                  value={selectedProject}
                  onChange={(e) => setSelectedProject(e.target.value)}
                >
                  <option value="">Choose a project</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.host}
                    </option>
                  ))}
                </Select>
              </label>
              <button
                type="button"
                onClick={() => {
                  setNewSession(false);
                  setProjectDraft({
                    host: hosts[0]?.id || '',
                    name: '',
                    path: hosts[0]?.roots[0] || '',
                  });
                  setNewProject(true);
                }}
              >
                Browse folders to save a project
              </button>
              <p className="muted">
                Starts with{' '}
                {
                  {
                    workspace: 'workspace access',
                    'read-only': 'read-only access',
                    full: 'full permissions',
                  }[initialPermission]
                }
                . You can change access in the conversation.
              </p>
              <button className="primary" disabled={!selectedProject}>
                Start session
              </button>
            </form>
          </div>
        )}
      </div>
    </TabActivityProvider>
  );
}
