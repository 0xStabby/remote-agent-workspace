import { Select } from './Select';
import { ForkIcon } from './ForkIcon';
import { CopyChatId } from './CopyChatId';
import React, { useEffectEvent, useEffect, useRef, useState } from 'react';
import { MoreHorizontal, Pin, Search } from 'lucide-react';
import { api, keyOf } from '../lib/api';
import type { Session, HostView } from '../lib/types';
import { ordinaryClick, sessionPath } from '../hooks/useRoute';
export type ChatNavigationProps = {
  pins: string[];
  seen: Record<string, number>;
  activeKey?: string;
  status: (s: Session) => string;
  onPin: (s: Session) => void;
  onUnread: (s: Session) => void;
  onAction: (
    s: Session,
    action: 'rename' | 'archive' | 'unarchive',
    text?: string,
  ) => Promise<void>;
  onSelect: (s: Session) => void;
};
export function ConversationRow({ session: s, ...p }: ChatNavigationProps & { session: Session }) {
  const [menu, setMenu] = useState(false),
    [rename, setRename] = useState(false),
    [name, setName] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const title = s.name || s.preview?.slice(0, 75) || 'Untitled conversation',
    key = keyOf(s),
    state = p.status(s);
  async function action(kind: 'rename' | 'archive') {
    setBusy(true);
    setError('');
    try {
      await p.onAction(s, kind, name.trim());
      setMenu(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={'conversationNavRow ' + (p.activeKey === key ? 'chosen' : '')}>
      <a
        href={sessionPath(s)}
        aria-label={title}
        aria-description={state}
        aria-current={p.activeKey === key ? 'page' : undefined}
        title={title + ' · ' + state}
        onClick={(e) => {
          if (ordinaryClick(e)) {
            e.preventDefault();
            p.onSelect(s);
          }
        }}
      >
        <span
          className={
            'chatState ' +
            (state === 'Running'
              ? 'running'
              : state === 'Needs attention'
                ? 'attention'
                : s.updatedAt > (p.seen[key] || 0)
                  ? 'unread'
                  : '')
          }
          aria-label={
            state === 'Idle' ? (s.updatedAt > (p.seen[key] || 0) ? 'Unread' : 'Read') : state
          }
        />
        <ForkIcon session={s} />
        <span>{title}</span>
        {p.pins.includes(key) && <Pin size={11} />}
      </a>
      <button
        className="chatMenuButton"
        aria-label={'Conversation actions for ' + title}
        onClick={() => {
          setName(s.name || '');
          setRename(false);
          setMenu(true);
          setError('');
        }}
      >
        <MoreHorizontal size={14} />
      </button>
      {menu && (
        <div className="modalBackdrop" onClick={() => !busy && setMenu(false)}>
          <section
            className="modal nestedMenu"
            role="dialog"
            aria-label="Conversation actions"
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <h2>{title}</h2>
              <button disabled={busy} onClick={() => setMenu(false)}>
                Close
              </button>
            </header>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            {rename ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void action('rename');
                }}
              >
                <label>
                  Conversation name
                  <input
                    autoFocus
                    required
                    maxLength={200}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <button disabled={busy || !name.trim()}>Save name</button>
              </form>
            ) : (
              <>
                <CopyChatId id={s.id} />
                <button
                  onClick={() => {
                    p.onPin(s);
                    setMenu(false);
                  }}
                >
                  {p.pins.includes(key) ? 'Unpin conversation' : 'Pin conversation'}
                </button>
                <button
                  onClick={() => {
                    p.onUnread(s);
                    setMenu(false);
                  }}
                >
                  Mark unread
                </button>
                <button onClick={() => setRename(true)}>Rename conversation</button>
                <button
                  disabled={busy || state === 'Offline'}
                  onClick={() => void action('archive')}
                >
                  Archive conversation
                </button>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
type SearchRow = Session & { archived: boolean };
export function ConversationSearch({
  hosts,
  onClose,
  ...p
}: ChatNavigationProps & { hosts: HostView[]; onClose: () => void }) {
  const [query, setQuery] = useState(''),
    [scope, setScope] = useState('all'),
    [rows, setRows] = useState<SearchRow[]>([]),
    [cursors, setCursors] = useState<
      Record<string, { host: string; archived: boolean; cursor: string }>
    >({}),
    [loading, setLoading] = useState(false),
    [errors, setErrors] = useState<string[]>([]),
    [busy, setBusy] = useState(''),
    [retry, setRetry] = useState(0);
  const generation = useRef<symbol | null>(null),
    hostKey = hosts
      .filter((h) => h.state === 'online')
      .map((h) => h.id)
      .join('\0');
  const merge = (old: SearchRow[], incoming: SearchRow[]) =>
    [...new Map([...old, ...incoming].map((s) => [keyOf(s), s])).values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || keyOf(a).localeCompare(keyOf(b)),
    );
  const onlineHosts = useEffectEvent(() => hosts.filter((h) => h.state === 'online'));
  useEffect(() => {
    const version = Symbol();
    generation.current = version;
    setLoading(true);
    setRows([]);
    setCursors({});
    setErrors([]);
    const timer = setTimeout(() => {
      const requests = onlineHosts().flatMap((h) =>
        (scope === 'all' ? [false, true] : [scope === 'archived']).map((archived) => ({
          h,
          archived,
        })),
      );
      let remaining = requests.length;
      if (!remaining) setLoading(false);
      for (const { h, archived } of requests)
        void api('sessions/search', { host: h.id, search: query, archived })
          .then((result) => {
            if (version !== generation.current) return;
            setRows((old) =>
              merge(
                old,
                (result.data || []).map((s: Session) => ({ ...s, host: h.id, archived })),
              ),
            );
            if (result.nextCursor)
              setCursors((old) => ({
                ...old,
                [h.id + ':' + archived]: { host: h.id, archived, cursor: result.nextCursor },
              }));
          })
          .catch(() => {
            if (version === generation.current)
              setErrors((old) => [
                ...old,
                'Could not search ' +
                  h.name +
                  (archived ? ' archived conversations' : ' active conversations'),
              ]);
          })
          .finally(() => {
            if (--remaining === 0 && version === generation.current) setLoading(false);
          });
    }, 250);
    return () => {
      clearTimeout(timer);
      generation.current = null;
    };
  }, [query, scope, hostKey, retry]);
  async function more(key: string) {
    const version = generation.current,
      entry = cursors[key];
    setLoading(true);
    try {
      const r = await api('sessions/search', {
        host: entry.host,
        search: query,
        archived: entry.archived,
        cursor: entry.cursor,
      });
      if (version !== generation.current) return;
      setRows((old) =>
        merge(
          old,
          r.data.map((s: Session) => ({ ...s, host: entry.host, archived: entry.archived })),
        ),
      );
      setCursors((old) => {
        const next = { ...old };
        if (r.nextCursor) next[key] = { ...entry, cursor: r.nextCursor };
        else delete next[key];
        return next;
      });
    } catch {
      if (version === generation.current)
        setErrors((v) => [...v, 'Could not load more results. Please retry.']);
    } finally {
      if (version === generation.current) setLoading(false);
    }
  }
  return (
    <div className="modalBackdrop" onClick={onClose}>
      <section
        className="modal conversationSearch"
        role="dialog"
        aria-label="Search conversations"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <header>
          <h2>
            <Search size={17} />
            Search conversations
          </h2>
          <button onClick={onClose}>Close</button>
        </header>
        <input
          autoFocus
          aria-label="Search all conversations"
          maxLength={200}
          placeholder="Search messages, titles, IDs, or project paths…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label>
          Search in
          <Select
            aria-label="Conversation search scope"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="all">All conversations</option>
            <option value="active">Active conversations</option>
            <option value="archived">Archived conversations</option>
          </Select>
        </label>
        {hosts.some((h) => h.state !== 'online') && (
          <p className="muted">Offline hosts are unavailable for search.</p>
        )}
        {errors.map((e, i) => (
          <p key={i} className="error" role="alert">
            {e}
          </p>
        ))}
        {!!errors.length && (
          <button disabled={loading} onClick={() => setRetry((v) => v + 1)}>
            Retry search
          </button>
        )}
        <div className="conversationSearchResults">
          {rows.map((s) =>
            s.archived ? (
              <div className="archivedChat" key={keyOf(s)}>
                <div>
                  <span>
                    <ForkIcon session={s} />
                    {s.name || s.preview?.slice(0, 75) || 'Untitled conversation'}
                  </span>
                  <small>
                    Archived · {s.host} · {s.cwd}
                  </small>
                </div>
                <button
                  disabled={!!busy}
                  onClick={async () => {
                    const version = generation.current;
                    setBusy(keyOf(s));
                    try {
                      await p.onAction(s, 'unarchive');
                      if (version === generation.current)
                        setRows((v) =>
                          scope === 'archived'
                            ? v.filter((x) => keyOf(x) !== keyOf(s))
                            : v.map((x) => (keyOf(x) === keyOf(s) ? { ...x, archived: false } : x)),
                        );
                    } catch (e) {
                      if (version === generation.current) setErrors((v) => [...v, String(e)]);
                    } finally {
                      setBusy('');
                    }
                  }}
                >
                  Restore
                </button>
              </div>
            ) : (
              <div key={keyOf(s)}>
                <ConversationRow
                  {...p}
                  session={s}
                  onAction={async (chat, action, text) => {
                    const version = generation.current;
                    await p.onAction(chat, action, text);
                    if (version === generation.current)
                      setRows((v) =>
                        action === 'archive'
                          ? scope === 'active'
                            ? v.filter((x) => keyOf(x) !== keyOf(chat))
                            : v.map((x) =>
                                keyOf(x) === keyOf(chat) ? { ...x, archived: true } : x,
                              )
                          : v.map((x) =>
                              keyOf(x) === keyOf(chat) ? { ...x, name: text || x.name } : x,
                            ),
                      );
                  }}
                />
                <small>
                  {s.host} · {s.cwd}
                </small>
              </div>
            ),
          )}
        </div>
        {loading && <p role="status">Searching…</p>}
        {!loading && !rows.length && !errors.length && <p>No conversations found.</p>}
        {Object.entries(cursors).map(([key, entry]) => (
          <button key={key} disabled={loading} onClick={() => void more(key)}>
            More results · {hosts.find((h) => h.id === entry.host)?.name || entry.host} ·{' '}
            {entry.archived ? 'Archived' : 'Active'}
          </button>
        ))}
      </section>
    </div>
  );
}
