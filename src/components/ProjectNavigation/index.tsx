import {
  activityKey,
  readProjectActivity,
  PROJECT_ACTIVITY_CACHE,
  type ProjectActivity,
} from '../../lib/project-activity-cache';
import { Select } from '../Select';
import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, MoreHorizontal, Pin } from 'lucide-react';
import { projectPaths, projectHasPath } from '../../lib/projects';
import { api, keyOf } from '../../lib/api';
import type { Project, Session, HostView } from '../../lib/types';
import { ordinaryClick, projectPath } from '../../hooks/useRoute';
import { ConversationRow, type ChatNavigationProps } from '../ConversationNavigation';
import './style.css';
export type NavigationPreferences = {
  pinnedProjects?: string[];
  hiddenProjects?: string[];
  expandedProjects?: string[];
  order?: 'projects' | 'projects-alpha' | 'projects-attention' | 'chronological' | 'attention';
};
type Props = ChatNavigationProps & {
  loadedHosts?: string[];
  projects: Project[];
  sessions: Session[];
  hosts: HostView[];
  activeId?: string;
  creating: boolean;
  preferences: NavigationPreferences;
  onPreferences: (p: NavigationPreferences) => void;
  onCreate: (p: Project) => void;
  onNavigate: (path: string) => void;
  onAdd: () => void;
  onSearch: () => void;
  hostFilter: string;
  onHostFilter: (host: string) => void;
};
function projectActivity(project: Project, props: Props) {
  const chats = props.sessions.filter((s) => projectHasPath(project, s.host, s.cwd));
  return {
    latest: Math.max(0, ...chats.map((s) => s.updatedAt)),
    attention: chats.filter((s) => props.status(s) === 'Needs attention').length,
    unread: chats.filter((s) => s.updatedAt > (props.seen[keyOf(s)] || 0)).length,
    running: chats.filter((s) => props.status(s) === 'Running').length,
  };
}
function ProjectItem({
  project,
  host,
  activity,
  ...props
}: Props & { project: Project; host?: HostView; activity: ProjectActivity }) {
  const pathsKey = projectPaths(project).join('\0'),
    expanded = props.preferences.expandedProjects?.includes(project.id) || false;
  const [recent, setRecent] = useState<Session[]>([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    api('projects/sessions', { project: project.id, limit: 5 })
      .then((r) => {
        if (!cancelled) setRecent(r.data.map((s: Session) => ({ ...s, host: project.host })));
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, project.id, project.host, host?.state, pathsKey, props.sessions]);
  const chats = [
    ...new Map(
      [...recent, ...props.sessions.filter((s) => projectHasPath(project, s.host, s.cwd))].map(
        (s) => [keyOf(s), s],
      ),
    ).values(),
  ]
    .sort((a, b) => b.updatedAt - a.updatedAt || keyOf(a).localeCompare(keyOf(b)))
    .slice(0, 8);
  const pinned = props.preferences.pinnedProjects || [];
  return (
    <div className="projectNavItem" data-project={project.id}>
      <div className={'projectNavRow ' + (props.activeId === project.id ? 'chosen' : '')}>
        <button
          className="projectExpand"
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${project.name}`}
          aria-expanded={expanded}
          aria-controls={`recent-${project.id}`}
          onClick={() =>
            props.onPreferences({
              ...props.preferences,
              expandedProjects: expanded
                ? (props.preferences.expandedProjects || []).filter((id) => id !== project.id)
                : [...(props.preferences.expandedProjects || []), project.id],
            })
          }
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <a
          className="projectLink"
          href={projectPath(project)}
          title={`${project.name} · ${host?.name || project.host}\n${project.path}`}
          onClick={(e) => {
            if (ordinaryClick(e)) {
              e.preventDefault();
              props.onNavigate(projectPath(project));
            }
          }}
        >
          <span>
            {project.name}
            {pinned.includes(project.id) && <Pin size={10} />}
          </span>
          <small>
            <span className={'dot ' + host?.state} />
            {host?.name || project.host}
          </small>
          <span className="projectActivity">
            {activity.attention > 0 && (
              <span className="attention">{activity.attention} needs attention</span>
            )}
            {activity.unread > 0 && <span className="unreadCount">{activity.unread} unread</span>}
            {activity.running > 0 && <span className="running">{activity.running} running</span>}
          </span>
        </a>
        <button
          className="projectCreate"
          aria-label={`New session in ${project.name} on ${host?.name || project.host}`}
          title="New session"
          disabled={props.creating || host?.state !== 'online'}
          onClick={() => props.onCreate(project)}
        >
          <Plus size={15} />
        </button>
        <button
          className="projectOptions"
          aria-label={'Project actions for ' + project.name}
          onClick={() => setMenu(true)}
        >
          <MoreHorizontal size={14} />
        </button>
      </div>
      {expanded && (
        <div className="projectRecent" id={`recent-${project.id}`}>
          {loading && !chats.length ? (
            <small>Loading conversations…</small>
          ) : error ? (
            <small role="alert">Couldn’t load conversations. Collapse and expand to retry.</small>
          ) : !chats.length ? (
            <small>No conversations yet.</small>
          ) : null}
          {chats.map((s) => (
            <ConversationRow key={keyOf(s)} {...props} session={s} />
          ))}
          <a
            className="allProjectSessions"
            href={projectPath(project)}
            onClick={(e) => {
              if (ordinaryClick(e)) {
                e.preventDefault();
                props.onNavigate(projectPath(project));
              }
            }}
          >
            All conversations →
          </a>
        </div>
      )}
      {menu && (
        <div className="modalBackdrop" onClick={() => setMenu(false)}>
          <section
            className="modal nestedMenu"
            role="dialog"
            aria-label="Project actions"
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <h2>{project.name}</h2>
              <button onClick={() => setMenu(false)}>Close</button>
            </header>
            <button
              onClick={() => {
                props.onPreferences({
                  ...props.preferences,
                  pinnedProjects: pinned.includes(project.id)
                    ? pinned.filter((id) => id !== project.id)
                    : [...pinned, project.id],
                });
                setMenu(false);
              }}
            >
              {pinned.includes(project.id) ? 'Unpin project' : 'Pin project'}
            </button>
            <button
              onClick={() => {
                props.onPreferences({
                  ...props.preferences,
                  hiddenProjects: [...(props.preferences.hiddenProjects || []), project.id],
                });
                setMenu(false);
              }}
            >
              Remove from sidebar
            </button>
            <p className="muted">
              Removing a project here keeps its conversations and files. Restore it from Hidden
              projects.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
export function ProjectNavigation(props: Props) {
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [initialCache] = useState(readProjectActivity);
  const cached = useRef(initialCache);
  const navigate = (path: string) => {
    props.onNavigate(path);
  };
  const select = (s: Session) => {
    props.onSelect(s);
  };
  const projects = props.projects.filter((p) => !props.hostFilter || p.host === props.hostFilter),
    pinned = props.preferences.pinnedProjects || [],
    hidden = props.preferences.hiddenProjects || [];
  const sessions = props.sessions
      .filter((s) => !props.hostFilter || s.host === props.hostFilter)
      .sort((a, b) => b.updatedAt - a.updatedAt),
    order = props.preferences.order || 'projects';
  const getActivity = (p: Project) =>
    props.loadedHosts && !props.loadedHosts.includes(p.host)
      ? cached.current[activityKey(p)] || projectActivity(p, props)
      : projectActivity(p, props);
  const activity = new Map(projects.map((p) => [p.id, getActivity(p)]));
  useEffect(() => {
    if (!props.projects.length) return;
    const next = Object.fromEntries(
      props.projects.slice(0, 500).map((p) => [activityKey(p), getActivity(p)]),
    );
    const before = JSON.stringify(cached.current),
      after = JSON.stringify(next);
    cached.current = next;
    if (before !== after)
      try {
        localStorage.setItem(PROJECT_ACTIVITY_CACHE, after);
      } catch {
        /* A cache miss must never block navigation. */
      }
  });
  const orderedProjects = projects
    .filter((p) => !hidden.includes(p.id))
    .sort((a, b) => {
      const pin = Number(pinned.includes(b.id)) - Number(pinned.includes(a.id));
      if (pin) return pin;
      const aa = activity.get(a.id)!,
        bb = activity.get(b.id)!;
      if (order === 'projects-alpha') return a.name.localeCompare(b.name);
      if (order === 'projects-attention') {
        const priority =
          Number(bb.attention > 0) - Number(aa.attention > 0) ||
          Number(bb.unread > 0) - Number(aa.unread > 0);
        if (priority) return priority;
      }
      return bb.latest - aa.latest || a.name.localeCompare(b.name);
    });
  return (
    <div className="projectNavigation">
      <div className="projectNavPanel">
        <div className="sidebarHeading">
          CHATS{' '}
          <button
            aria-label="Add project"
            onClick={() => {
              props.onAdd();
            }}
          >
            <Plus size={14} />
          </button>
        </div>
        <div className="navigationFilters">
          <Select
            aria-label="Filter conversations by host"
            value={props.hostFilter}
            onChange={(e) => props.onHostFilter(e.target.value)}
          >
            <option value="">All hosts</option>
            {props.hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
                {h.state !== 'online' ? ' · offline' : ''}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Conversation view"
            value={order}
            onChange={(e) =>
              props.onPreferences({
                ...props.preferences,
                order: e.target.value as NavigationPreferences['order'],
              })
            }
          >
            <option value="projects">Projects · latest activity</option>
            <option value="projects-attention">Projects · needs attention</option>
            <option value="projects-alpha">Projects · alphabetical</option>
            <option value="chronological">Chronological</option>
            <option value="attention">Needs attention</option>
          </Select>
        </div>
        {!!sessions.filter((s) => props.pins.includes(keyOf(s))).length && (
          <section className="pinnedChats">
            <div className="sidebarHeading">PINNED</div>
            {sessions
              .filter((s) => props.pins.includes(keyOf(s)))
              .map((s) => (
                <ConversationRow key={keyOf(s)} {...props} onSelect={select} session={s} />
              ))}
          </section>
        )}
        {order.startsWith('projects') ? (
          <>
            {!projects.length && <small>Projects appear here as they’re discovered.</small>}
            {orderedProjects.map((project) => (
              <ProjectItem
                key={project.id}
                {...props}
                project={project}
                activity={activity.get(project.id)!}
                host={props.hosts.find((h) => h.id === project.host)}
                onNavigate={navigate}
                onSelect={select}
                onCreate={(p) => {
                  props.onCreate(p);
                }}
              />
            ))}
            {sessions.filter((s) => !props.projects.some((p) => projectHasPath(p, s.host, s.cwd)))
              .length > 0 && (
              <section>
                <div className="sidebarHeading">OTHER CONVERSATIONS</div>
                {sessions
                  .filter((s) => !props.projects.some((p) => projectHasPath(p, s.host, s.cwd)))
                  .slice(0, 12)
                  .map((s) => (
                    <ConversationRow key={keyOf(s)} {...props} onSelect={select} session={s} />
                  ))}
              </section>
            )}
          </>
        ) : (
          <section>
            {sessions
              .filter((s) => order !== 'attention' || props.status(s) === 'Needs attention')
              .slice(0, 40)
              .map((s) => (
                <ConversationRow key={keyOf(s)} {...props} onSelect={select} session={s} />
              ))}
            {order === 'attention' &&
              !sessions.some((s) => props.status(s) === 'Needs attention') && (
                <p className="muted">Nothing needs attention.</p>
              )}
            <button className="allProjectSessions" onClick={props.onSearch}>
              Search all conversations
            </button>
          </section>
        )}
        {!!hidden.length && (
          <details
            open={hiddenOpen}
            onToggle={(e) => setHiddenOpen(e.currentTarget.open)}
            className="hiddenProjects"
          >
            <summary>Hidden projects</summary>
            {props.projects
              .filter((p) => hidden.includes(p.id))
              .map((p) => (
                <button
                  key={p.id}
                  onClick={() =>
                    props.onPreferences({
                      ...props.preferences,
                      hiddenProjects: hidden.filter((id) => id !== p.id),
                    })
                  }
                >
                  Restore {p.name}
                </button>
              ))}
          </details>
        )}
      </div>
    </div>
  );
}
