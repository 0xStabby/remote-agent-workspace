import React, { useContext, useState } from 'react';
import {
  Network,
  PanelsTopLeft,
  LayoutGrid,
  History,
  Search,
  ArrowUpRight,
  Minus,
  Plus,
} from 'lucide-react';
import { api, keyOf } from '../lib/api';
import { projectHasPath } from '../lib/projects';
import { ordinaryClick, sessionPath } from '../hooks/useRoute';
import type { SavedWorkspace } from '../hooks/useWorkspaces';
import type { useExploreState } from '../hooks/useExploreState';
import type { HostView, Project, Session } from '../lib/types';
import type { WorkspaceEvents } from '../lib/workspace-events';
import type { ExploreView } from '../lib/explore-state';
import { TabActivityContext } from './TabActivity';
import { ExploreConversation } from './ExploreConversation';
import './explore.css';
export type { ExploreView };
type Props = {
  view: ExploreView;
  onView: (view: ExploreView) => void;
  sessions: Session[];
  projects: Project[];
  hosts: HostView[];
  workspaces: SavedWorkspace[];
  pins: string[];
  seen: Record<string, number>;
  onSelect: (s: Session) => void;
  onPin: (s: Session) => void;
  onNavigate: (path: string) => void;
  onSearch: () => void;
  onMore: (host: string) => Promise<void>;
  cursors: Record<string, string | null>;
  navigation: React.ReactNode;
  loadedHosts: string[];
  events: WorkspaceEvents;
  reading: ReturnType<typeof useExploreState>;
};
const modes = [
  { id: 'map', label: 'Project map', icon: Network },
  { id: 'wall', label: 'Agent wall', icon: LayoutGrid },
  { id: 'atlas', label: 'Workspace atlas', icon: PanelsTopLeft },
  { id: 'timeline', label: 'Activity timeline', icon: History },
] as const;
const states = ['Needs attention', 'Running', 'Idle', 'Offline', 'Reconnecting'];
const when = (time: number) =>
  new Date(time).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
export function Explore(p: Props) {
  const status = useContext(TabActivityContext),
    [query, setQuery] = useState(''),
    [selected, setSelected] = useState(''),
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [zoom, setZoom] = useState(1),
    [timelineMode, setTimelineMode] = useState('all'),
    [wallPage, setWallPage] = useState(0);
  const { host, scope, wallKeys } = p.reading.state.settings;
  const setting = (patch: Parameters<typeof p.reading.mutate>[0] & { kind: 'settings' }) =>
    void p.reading.mutate(patch);
  const locations = new Map<string, string[]>(),
    all = new Map<string, Session>();
  for (const w of p.workspaces)
    for (const l of w.layouts)
      for (const s of l.sessions) {
        all.set(keyOf(s), s);
        const names = locations.get(keyOf(s)) || [];
        names.push(w.layouts.length === 1 ? w.name : `${w.name} / ${l.name}`);
        locations.set(keyOf(s), names);
      }
  for (const s of p.sessions) all.set(keyOf(s), s);
  for (const [key, r] of Object.entries(p.reading.state.threads)) if (r.archived) all.delete(key);
  const project = (s: Session) => p.projects.find((pr) => projectHasPath(pr, s.host, s.cwd));
  const title = (s: Session) =>
    s.name || s.agentNickname || s.preview?.slice(0, 90) || 'Untitled conversation';
  const hostName = (s: Session) => p.hosts.find((h) => h.id === s.host)?.name || s.host;
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = (s: Session) =>
    !p.reading.state.threads[keyOf(s)]?.archived &&
    (!host || s.host === host) &&
    (scope === 'all' ||
      (scope === 'pinned' && p.pins.includes(keyOf(s))) ||
      (scope === 'open' && locations.has(keyOf(s))) ||
      (scope === 'unread' && s.updatedAt > (p.seen[keyOf(s)] || 0)) ||
      scope === status(s)) &&
    words.every((word) =>
      `${title(s)} ${s.preview} ${s.cwd} ${project(s)?.name || ''} ${hostName(s)} ${(locations.get(keyOf(s)) || []).join(' ')}`
        .toLocaleLowerCase()
        .includes(word),
    );
  const rows = [...all.values()]
    .filter(matches)
    .sort(
      (a, b) =>
        Number(p.pins.includes(keyOf(b))) - Number(p.pins.includes(keyOf(a))) ||
        b.updatedAt - a.updatedAt ||
        keyOf(a).localeCompare(keyOf(b)),
    );
  const unread = (s: Session) => s.updatedAt > (p.seen[keyOf(s)] || 0);
  const link = (s: Session) => (
    <a
      href={sessionPath(s)}
      onClick={(e) => {
        if (ordinaryClick(e)) {
          e.preventDefault();
          p.onSelect(s);
        }
      }}
    >
      {title(s)}
      <ArrowUpRight size={13} />
    </a>
  );
  const badge = (s: Session) => (
    <span className={'exploreStatus state-' + status(s).toLowerCase().replaceAll(' ', '-')}>
      {status(s)}
    </span>
  );
  const detail = all.get(selected);
  const conversation = (s: Session, wall = false) => (
    <ExploreConversation
      harness={p.hosts.find((host) => host.id === s.host)?.harness}
      key={keyOf(s)}
      session={s}
      title={title(s)}
      status={status(s)}
      location={locations.get(keyOf(s))?.join(' · ') || project(s)?.name || 'Not in a workspace'}
      unread={unread(s)}
      pinned={p.pins.includes(keyOf(s))}
      onPin={p.onPin}
      onOpen={p.onSelect}
      onRead={(s) => p.reading.view(s, true)}
      events={p.events}
      wall={wall}
    />
  );
  async function locate(key: string) {
    const s = all.get(key);
    if (s) {
      setSelected(key);
      return;
    }
    setBusy(key);
    setError('');
    try {
      const i = key.indexOf(':'),
        host = key.slice(0, i),
        r = await api('sessions/read', { host, threadId: key.slice(i + 1) });
      p.onSelect({ ...r.thread, host });
    } catch {
      setError(
        'This conversation is unavailable on its host. Try again when the host is connected.',
      );
    } finally {
      setBusy('');
    }
  }
  const groups = p.projects
    .map((pr) => ({ id: pr.id, name: pr.name, rows: rows.filter((s) => project(s)?.id === pr.id) }))
    .concat([
      { id: 'unassigned', name: 'Other conversations', rows: rows.filter((s) => !project(s)) },
    ])
    .filter((g) => g.rows.length);
  const wallRows = wallKeys.length ? rows.filter((s) => wallKeys.includes(keyOf(s))) : rows;
  const wallStart = Math.min(wallPage, Math.max(0, Math.ceil(wallRows.length / 6) - 1)) * 6;
  const activity = p.reading.state.activity
    .filter((e) => timelineMode !== 'visits' || e.kind === 'visited')
    .filter((e) => {
      const s = all.get(e.key);
      return s ? matches(s) : !query && scope === 'all' && (!host || e.key.startsWith(host + ':'));
    });
  const recorded = new Set(
    p.reading.state.activity.filter((e) => e.kind !== 'visited').map((e) => e.key),
  );
  const timeline = [
    ...activity,
    ...(timelineMode === 'visits'
      ? []
      : rows
          .filter((s) => !recorded.has(keyOf(s)))
          .map((s) => ({
            id: 'known:' + keyOf(s),
            key: keyOf(s),
            at: s.updatedAt * 1000,
            kind: 'updated' as const,
          }))),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 200);
  const labels = {
    visited: 'Viewed on a device',
    started: 'Agent started work',
    completed: 'Agent finished a turn',
    failed: 'Turn failed',
    stopped: 'Turn stopped',
    waiting: 'Waiting for input',
    updated: 'Last known conversation update',
  };
  function node(s: Session) {
    const parent = s.parentThreadId ? all.get(s.host + ':' + s.parentThreadId) : null;
    return (
      <div className={'mapNode ' + (selected === keyOf(s) ? 'selectedNode' : '')} key={keyOf(s)}>
        <button
          className="mapNodeSelect"
          aria-label={'Inspect ' + title(s)}
          onClick={() => setSelected(keyOf(s))}
        >
          <strong>{title(s)}</strong>
          <small>
            {hostName(s)}
            {s.agentRole ? ' · ' + s.agentRole : ''}
          </small>
          <span>
            {badge(s)}
            {unread(s) && <span className="exploreUnread">Unread</span>}
          </span>
        </button>
        {parent && <small className="mapParent">↳ Agent of {title(parent)}</small>}
        {link(s)}
      </div>
    );
  }
  function miniTree(saved: string | null, layoutSessions: Session[]) {
    let root: any;
    try {
      root = JSON.parse(saved || 'null')?.model?.layout;
    } catch {}
    const rendered = new Set<string>();
    const draw = (n: any, depth = 0): React.ReactNode => {
      if (!n || depth > 12) return null;
      if (n.type === 'tab') {
        const s = layoutSessions.find((s) => keyOf(s) === n.id);
        if (!s) return null;
        rendered.add(n.id);
        return (
          <button
            key={n.id}
            className={'atlasPane ' + (unread(s) ? 'atlasUnread' : '')}
            onClick={() => p.onSelect(all.get(keyOf(s)) || s)}
          >
            <strong>{title(s)}</strong>
            {badge(all.get(keyOf(s)) || s)}
            <small>{s.host}</small>
            <p>{all.get(keyOf(s))?.preview?.slice(0, 130) || 'Open conversation'}</p>
          </button>
        );
      }
      const children = (n.children || []).map((c: any) => draw(c, depth + 1)).filter(Boolean);
      return children.length ? (
        <div
          key={n.id || depth}
          className={'atlasSplit ' + (depth % 2 ? 'vertical' : '')}
          style={{ flexGrow: n.weight || 1 }}
        >
          {children}
        </div>
      ) : null;
    };
    const tree = draw(root);
    return (
      <>
        {tree}
        <div className="atlasExtra">
          {layoutSessions
            .filter((s) => !rendered.has(keyOf(s)))
            .map((s) => (
              <button
                key={keyOf(s)}
                className="atlasPane"
                onClick={() => p.onSelect(all.get(keyOf(s)) || s)}
              >
                <strong>{title(s)}</strong>
                {badge(all.get(keyOf(s)) || s)}
                <small>{s.host}</small>
              </button>
            ))}
        </div>
      </>
    );
  }
  return (
    <section className="explore" aria-label="Experimental views">
      <header className="exploreHeader">
        {p.navigation}
        <div>
          <p className="eyebrow">EXPLORE YOUR WORK</p>
          <h1>{modes.find((m) => m.id === p.view)?.label}</h1>
          <p className="muted">Your conversations, across projects and devices.</p>
        </div>
        <span className="exploreSync" role="status">
          {p.reading.error
            ? 'Sync needs attention'
            : !p.reading.loaded
              ? 'Loading shared state…'
              : p.reading.saving
                ? 'Saving…'
                : 'Shared across devices'}
        </span>
      </header>
      <div className="exploreModes" aria-label="Choose visualization">
        {modes.map((v) => (
          <button key={v.id} aria-pressed={p.view === v.id} onClick={() => p.onView(v.id)}>
            <v.icon size={17} />
            {v.label}
          </button>
        ))}
      </div>
      <div className="exploreFilters">
        <label className="exploreSearch">
          <Search size={16} />
          <input
            aria-label="Find in experimental views"
            placeholder="Find by title, project, path or workspace…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setWallPage(0);
            }}
          />
        </label>
        <label>
          Host
          <select
            aria-label="Explore host"
            value={host}
            disabled={!p.reading.loaded}
            onChange={(e) => setting({ kind: 'settings', patch: { host: e.target.value } })}
          >
            <option value="">All hosts</option>
            {p.hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Show
          <select
            aria-label="Explore scope"
            value={scope}
            disabled={!p.reading.loaded}
            onChange={(e) => setting({ kind: 'settings', patch: { scope: e.target.value } })}
          >
            <option value="all">All conversations</option>
            <option value="pinned">Pinned</option>
            <option value="open">In a workspace</option>
            <option value="unread">Unread</option>
            {states.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="exploreCoverage">
        <span>
          {rows.length} of {all.size} loaded conversations · {p.loadedHosts.length}/{p.hosts.length}{' '}
          hosts loaded
        </span>
        <button onClick={p.onSearch}>Search older & archived chats</button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {p.view === 'map' && (
        <>
          <div className="mapToolbar">
            <span>Project groups · Lines show parent → delegated agent</span>
            <button aria-label="Zoom out" onClick={() => setZoom((v) => Math.max(0.6, v - 0.1))}>
              <Minus size={14} />
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button aria-label="Zoom in" onClick={() => setZoom((v) => Math.min(1.5, v + 0.1))}>
              <Plus size={14} />
            </button>
            <button onClick={() => setZoom(1)}>Reset zoom</button>
          </div>
          <div className="exploreWithInspector">
            <div className="mapViewport">
              <div className="projectMap" style={{ zoom }}>
                {groups.map((g, i) => {
                  const childKeys = new Set(
                    g.rows
                      .filter(
                        (s) =>
                          s.parentThreadId &&
                          g.rows.some(
                            (parent) => parent.id === s.parentThreadId && parent.host === s.host,
                          ),
                      )
                      .map(keyOf),
                  );
                  const roots = g.rows.filter((s) => !childKeys.has(keyOf(s)));
                  const branch = (s: Session, ancestors: Set<string>): React.ReactNode => {
                    if (ancestors.has(keyOf(s))) return null;
                    const next = new Set([...ancestors, keyOf(s)]),
                      children = g.rows.filter(
                        (c) =>
                          c.parentThreadId === s.id && c.host === s.host && !next.has(keyOf(c)),
                      );
                    return (
                      <div className="mapBranch" key={keyOf(s)}>
                        {node(s)}
                        {!!children.length && (
                          <div className="mapChildren">{children.map((c) => branch(c, next))}</div>
                        )}
                      </div>
                    );
                  };
                  return (
                    <section className={'projectIsland island-' + (i % 4)} key={g.id}>
                      <h2>
                        {g.name}
                        <span>{g.rows.length}</span>
                      </h2>
                      <div className="mapRoots">
                        {(roots.length ? roots : g.rows).map((s) => branch(s, new Set()))}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
            <aside className="exploreInspector">
              {detail ? (
                <>
                  {conversation(detail)}
                  <div className="inspectorMeta">
                    <code>{detail.cwd}</code>
                    {detail.parentThreadId && (
                      <button
                        onClick={() => void locate(detail.host + ':' + detail.parentThreadId)}
                      >
                        Open parent agent
                      </button>
                    )}
                    <button
                      disabled={!p.reading.loaded}
                      onClick={() =>
                        void p.reading.mutate({
                          kind: 'wall',
                          key: selected,
                          value: !wallKeys.includes(selected),
                        })
                      }
                    >
                      {wallKeys.includes(selected)
                        ? 'Remove from wall selection'
                        : 'Add to wall selection'}
                    </button>
                  </div>
                </>
              ) : (
                <div className="empty">
                  <Network size={28} />
                  <h2>Choose a conversation</h2>
                  <p>Inspect its latest turn and locate it in your workspace.</p>
                </div>
              )}
            </aside>
          </div>
        </>
      )}
      {p.view === 'wall' && (
        <>
          <div className="mapToolbar">
            <span>
              {wallKeys.length
                ? 'Showing your shared wall selection'
                : 'Showing matching conversations'}{' '}
              · {wallRows.length} conversations
            </span>
            {wallKeys.length > 0 && (
              <button onClick={() => setting({ kind: 'settings', patch: { wallKeys: [] } })}>
                Show all conversations
              </button>
            )}
            <button
              disabled={wallStart === 0}
              onClick={() => setWallPage(Math.max(0, wallStart / 6 - 1))}
            >
              Previous
            </button>
            <button
              disabled={wallStart + 6 >= wallRows.length}
              onClick={() => setWallPage(wallStart / 6 + 1)}
            >
              Next six
            </button>
          </div>
          <p className="exploreHint">
            Latest turn previews refresh while visible. Use Mark read when reviewed; drafts stay on
            this device.
          </p>
          <div className="agentWall">
            {wallRows.slice(wallStart, wallStart + 6).map((s) => conversation(s, true))}
          </div>
          {!wallRows.length && (
            <p className="empty">No conversations match your wall selection and filters.</p>
          )}
        </>
      )}
      {p.view === 'atlas' && (
        <>
          <p className="exploreHint">
            Your saved workspace arrangements. Click any pane to return to its conversation.
          </p>
          <div className="workspaceAtlas">
            {p.workspaces.map((w) => {
              const entries = w.layouts
                .flatMap((l) => l.sessions)
                .map((s) => all.get(keyOf(s)) || s)
                .filter(matches);
              if (!entries.length && (query || scope !== 'all' || host)) return null;
              return (
                <section className="atlasWorkspace" key={w.id}>
                  <header>
                    <h2>{w.name}</h2>
                    <small>
                      {entries.length} conversations ·{' '}
                      {entries.filter((s) => status(s) === 'Running').length} running
                    </small>
                  </header>
                  {w.layouts.map((l) => {
                    const sessions = l.sessions.map((s) => all.get(keyOf(s)) || s).filter(matches);
                    return (
                      <div className="atlasLayout" key={l.id}>
                        {w.layouts.length > 1 && <h3>{l.name}</h3>}
                        {miniTree(l.geometry, sessions)}
                        {!sessions.length && (
                          <p className="muted">No matching conversations in this workspace.</p>
                        )}
                        {!!l.widgets?.length && (
                          <small className="muted">
                            {l.widgets.map((w) => w.kind).join(' · ')}
                          </small>
                        )}
                      </div>
                    );
                  })}
                </section>
              );
            })}
          </div>
        </>
      )}
      {p.view === 'timeline' && (
        <>
          <div className="mapToolbar">
            <button aria-pressed={timelineMode === 'all'} onClick={() => setTimelineMode('all')}>
              All activity
            </button>
            <button
              aria-pressed={timelineMode === 'visits'}
              onClick={() => setTimelineMode('visits')}
            >
              My visits
            </button>
            <span>Recent 500 recorded events · Showing up to 200 matches</span>
          </div>
          <div className="exploreWithInspector">
            <div className="activityTimeline">
              {timeline.map((e) => {
                const s = all.get(e.key);
                return (
                  <button
                    className={'timelineEvent ' + (selected === e.key ? 'selectedNode' : '')}
                    key={e.id}
                    onClick={() => void locate(e.key)}
                    disabled={busy === e.key}
                  >
                    <span className={'timelineDot event-' + e.kind} />
                    <time>{when(e.at)}</time>
                    <div>
                      <small>{s ? project(s)?.name || s.host : e.key.split(':')[0]}</small>
                      <strong>{s ? title(s) : 'Conversation outside loaded history'}</strong>
                      <p>{labels[e.kind]}</p>
                    </div>
                    {s && badge(s)}
                  </button>
                );
              })}
              {!timeline.length && (
                <p className="empty">
                  No matching activity yet. Visits and agent events will appear here across your
                  devices.
                </p>
              )}
            </div>
            <aside className="exploreInspector">
              {detail ? (
                conversation(detail)
              ) : (
                <div className="empty">
                  <History size={28} />
                  <h2>Pick up where you left off</h2>
                  <p>Select an event to preview the conversation.</p>
                </div>
              )}
            </aside>
          </div>
          <p className="exploreHint">
            Events are recorded from this release onward. Older entries show only the last known
            update, not a reconstructed history.
          </p>
        </>
      )}
      {!rows.length && p.view === 'map' && (
        <div className="empty">
          <h2>No matching conversations</h2>
          <p>Change filters, load older conversations, or search history.</p>
        </div>
      )}
      <footer className="exploreMore">
        {p.hosts
          .filter((h) => p.cursors[h.id] && (!host || host === h.id))
          .map((h) => (
            <button
              key={h.id}
              disabled={!!busy || h.state !== 'online'}
              onClick={async () => {
                setBusy(h.id);
                setError('');
                try {
                  await p.onMore(h.id);
                } catch (e) {
                  setError(String(e));
                } finally {
                  setBusy('');
                }
              }}
            >
              {busy === h.id ? 'Loading…' : `Load older · ${h.name}`}
            </button>
          ))}
        <p className="muted">
          Includes loaded history and saved workspace tabs. Offline hosts may have incomplete
          history. Idle means the agent is not running, not that the task is finished.
        </p>
      </footer>
    </section>
  );
}
