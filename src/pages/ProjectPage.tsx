import { RepositoryDialog } from '../components/Repository';
import { ForkIcon } from '../components/ForkIcon';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { projectPaths } from '../lib/projects';
import { api, keyOf } from '../lib/api';
import type { Project, Session, HostView } from '../lib/types';
import { ordinaryClick, sessionPath } from '../hooks/useRoute';
export function ProjectPage({
  project,
  host,
  creating,
  onCreate,
  onSelect,
  seen,
  status,
  liveSessions,
  navigation,
}: {
  navigation?: React.ReactNode;
  project: Project;
  host?: HostView;
  creating: boolean;
  onCreate: (p: Project) => void;
  onSelect: (s: Session) => void;
  seen: Record<string, number>;
  status: (s: Session) => string;
  liveSessions: Session[];
}) {
  const [repo, setRepo] = useState(false);
  const pathsKey = projectPaths(project).join('\0');
  const [sessions, setSessions] = useState<Session[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const busy = useRef(false),
    alive = useRef(true);
  const load = useCallback(
    async (cursor?: string) => {
      if (busy.current) return;
      busy.current = true;
      setLoading(true);
      setError('');
      try {
        const r = await api('projects/sessions', { project: project.id, cursor });
        if (!alive.current) return;
        const incoming = r.data.map((s: Session) => ({ ...s, host: project.host }));
        setSessions((old) =>
          cursor
            ? [...old, ...incoming.filter((s: Session) => !old.some((v) => v.id === s.id))]
            : incoming,
        );
        setCursor(r.nextCursor);
      } catch (e) {
        if (alive.current) setError(String(e));
      } finally {
        busy.current = false;
        if (alive.current) setLoading(false);
      }
    },
    [project.id, project.host],
  );
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load, host?.state, pathsKey]);
  const live = new Map(liveSessions.map((s) => [keyOf(s), s]));
  const rows = sessions.map((s) => {
    const fresh = live.get(keyOf(s));
    return fresh && fresh.updatedAt >= s.updatedAt ? fresh : s;
  });
  return (
    <div className="board projectBoard">
      <div className="boardTitle">
        {navigation}
        <div>
          <p className="eyebrow">{host?.name || project.host} · PROJECT</p>
          <h1>{project.name}</h1>
          <p className="muted projectBoardPath">{project.path}</p>
        </div>
        <div className="projectPageActions">
          <button onClick={() => setRepo(true)}>Repository</button>
          {repo && <RepositoryDialog project={project} close={() => setRepo(false)} />}
          <button
            className="primary"
            disabled={creating || host?.state !== 'online'}
            onClick={() => onCreate(project)}
          >
            <Plus size={16} />
            {creating ? 'Starting…' : 'New session'}
          </button>
          <button disabled={loading} onClick={() => void load()}>
            Refresh
          </button>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {host?.state !== 'online' && (
        <p className="muted">
          This host is offline. New sessions will be available when it reconnects.
        </p>
      )}
      {project.locations && project.locations.length > 1 && (
        <p className="muted">
          Conversations from {project.locations.length} working directories in this repository.
        </p>
      )}
      <h2>Conversations</h2>
      <div className="projectSessionList">
        {rows.map((s) => {
          const state = status(s),
            unread = s.updatedAt > (seen[keyOf(s)] || 0),
            attention = state === 'Needs attention';
          return (
            <a
              className={
                'projectSessionRow' +
                (unread ? ' isUnread' : '') +
                (attention ? ' needsAttention' : '')
              }
              key={s.id}
              href={sessionPath(s)}
              onClick={(e) => {
                if (ordinaryClick(e)) {
                  e.preventDefault();
                  onSelect(s);
                }
              }}
            >
              <div className="projectSessionHeading">
                <h2>
                  <ForkIcon session={s} />
                  {s.name || s.preview?.slice(0, 75) || 'Untitled session'}
                </h2>
                <div className="projectSessionBadges">
                  {unread && <span className="projectSessionBadge unreadBadge">Unread</span>}
                  <span
                    className={
                      'projectSessionBadge ' +
                      (attention
                        ? 'attentionBadge'
                        : state === 'Running'
                          ? 'runningBadge'
                          : 'muted')
                    }
                  >
                    {state}
                  </span>
                </div>
              </div>
              <p>{s.preview || 'Open this conversation to continue.'}</p>
              <code className="projectConversationPath">{s.cwd}</code>
              <small>
                <time dateTime={new Date(s.updatedAt * 1000).toISOString()}>
                  {new Date(s.updatedAt * 1000).toLocaleString()}
                </time>
              </small>
            </a>
          );
        })}
      </div>
      {loading && (
        <p className="muted" role="status">
          Loading conversations…
        </p>
      )}
      {!loading && !error && !sessions.length && (
        <div className="empty">
          <h2>No conversations yet.</h2>
          <p>Start a new session to begin working in {project.name}.</p>
        </div>
      )}
      {cursor && (
        <div className="toolbar">
          <button disabled={loading} onClick={() => void load(cursor)}>
            Older conversations
          </button>
        </div>
      )}
    </div>
  );
}
