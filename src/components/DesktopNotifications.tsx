import React, { useEffectEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, Check } from 'lucide-react';
import type { useExploreState } from '../hooks/useExploreState';
import type { NotificationEntry } from '../lib/explore-state';
import type { WorkspaceEvents } from '../lib/workspace-events';
import type { Session } from '../lib/types';
import { api } from '../lib/api';
import { notificationText, replyPreview } from '../lib/notification-copy';
import { sessionPath } from '../hooks/useRoute';
import { playCompletionSound, unlockCompletionSound } from '../lib/completion-sound';
const soundPreference = 'workspace-completion-sound';
const preference = 'workspace-desktop-notifications';
export function DesktopNotifications({
  events,
  sessions,
  navigate,
  reading,
  historyOpen = false,
  closeHistory = () => {},
  open = false,
  onClose = () => {},
}: {
  reading: ReturnType<typeof useExploreState>;
  historyOpen?: boolean;
  closeHistory?: () => void;
  open?: boolean;
  onClose?: () => void;
  events: WorkspaceEvents;
  sessions: Session[];
  navigate: (path: string) => void;
}) {
  const supported = typeof Notification !== 'undefined' && window.isSecureContext;
  const [enabled, setEnabled] = useState(() => localStorage.getItem(preference) === 'true'),
    [permission, setPermission] = useState(supported ? Notification.permission : 'denied'),
    [error, setError] = useState('');
  const [sound, setSound] = useState(() => localStorage.getItem(soundPreference) !== 'false');
  const current = useRef({ enabled, sound, sessions, navigate, reading });
  current.current = { enabled, sound, sessions, navigate, reading };
  useEffect(() => {
    const unlock = () => {
      if (current.current.sound) void unlockCompletionSound();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);
  const [notices, setNotices] = useState<
    { key: string; host: string; id: string; title: string }[]
  >([]);
  const autoReadAttempts = useRef(new Set<string>());
  const desktop = useRef(new Map<string, Notification>()),
    timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const visible = (key: string) => {
    let result = false;
    events.emit({
      type: 'conversation-visibility-query',
      key,
      respond: () => {
        result = true;
      },
    });
    return result;
  };
  function clearConversation(key: string) {
    setNotices((list) => list.filter((n) => n.host + ':' + n.id !== key));
    for (const [id, n] of desktop.current)
      if (id.startsWith(key + ':')) {
        n.close();
        desktop.current.delete(id);
      }
  }
  function mark(ids: string[], read = true) {
    if (ids.length)
      void current.current.reading.mutate({
        kind: 'notification-read',
        ids,
        read,
        baseRevision: current.current.reading.state.revision,
      });
  }
  function autoRead(entries: NotificationEntry[]) {
    const fresh = entries.filter(
      (n) => !autoReadAttempts.current.has(n.id + ':' + n.unreadRevision),
    );
    for (const n of fresh) autoReadAttempts.current.add(n.id + ':' + n.unreadRevision);
    mark(fresh.map((n) => n.id));
  }
  function readConversation(key: string) {
    clearConversation(key);
    autoRead(
      (current.current.reading.state.notifications || []).filter((n) => n.key === key && !n.read),
    );
  }
  const onViewed = useEffectEvent(readConversation);
  const isViewed = useEffectEvent(visible);
  const markVisibleRead = useEffectEvent(autoRead);
  useEffect(() => {
    const off = events.subscribe((e) => {
      if (e.type === 'conversation-viewed') onViewed(e.session.host + ':' + e.session.id);
    });
    return off;
  }, [events]);
  useEffect(() => {
    const pending = (reading.state.notifications || []).filter((n) => !n.read && isViewed(n.key));
    if (pending.length) markVisibleRead(pending);
    const readIds = new Set(
      (reading.state.notifications || []).filter((n) => n.read).map((n) => n.id),
    );
    setNotices((list) =>
      list.some((n) => readIds.has(n.key)) ? list.filter((n) => !readIds.has(n.key)) : list,
    );
    for (const id of readIds) {
      desktop.current.get(id)?.close();
      desktop.current.delete(id);
    }
  }, [reading.state]);
  useEffect(
    () => () => {
      for (const timer of timers.current) clearTimeout(timer);
      for (const n of desktop.current.values()) n.close();
    },
    [],
  );
  function openConversation(host: string, id: string) {
    readConversation(host + ':' + id);
    closeHistory();
    window.focus();
    window.dispatchEvent(
      new CustomEvent('workspace-focus-conversation', { detail: host + ':' + id }),
    );
    current.current.navigate(sessionPath({ host, id }));
  }
  const seen = useRef(new Set<string>()),
    previews = useRef(new Map<string, string>());
  useEffect(() => {
    const update = () => {
      if (supported) setPermission(Notification.permission);
      setEnabled(localStorage.getItem(preference) === 'true');
      setSound(localStorage.getItem(soundPreference) !== 'false');
    };
    window.addEventListener('focus', update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('storage', update);
    };
  }, [supported]);
  const onCompletion = useEffectEvent((event: any) => {
    const message = event.type === 'event' ? event.message : null;
    if (message?.method === 'item/completed' && current.current.enabled) {
      const p = message.params,
        preview = replyPreview([p.item]);
      if (preview) {
        previews.current.set(JSON.stringify([event.host, p.threadId, p.turnId]), preview);
        if (previews.current.size > 100)
          previews.current.delete(previews.current.keys().next().value!);
      }
      return;
    }
    if (message?.method !== 'turn/completed' && event.type !== 'reply-recovered') return;
    const { threadId, turn } = message?.params || event;
    if (turn?.status !== 'completed' || !turn.id || !threadId) return;
    const key = event.host + ':' + threadId + ':' + turn.id + ':completed';
    if (seen.current.has(key)) return;
    if (event.type === 'reply-recovered')
      void current.current.reading.mutate({
        kind: 'notification-record',
        key: event.host + ':' + threadId,
        turnId: turn.id,
      });
    seen.current.add(key);
    if (seen.current.size > 1000) seen.current.delete(seen.current.values().next().value!);
    if ((current.current.reading.state.notifications || []).some((n) => n.id === key && n.read))
      return;
    if (visible(event.host + ':' + threadId)) {
      readConversation(event.host + ':' + threadId);
      return;
    }
    void (async () => {
      // Like the CLI, alert only when the goal is no longer continuing across turns.
      const { goal } = await api('sessions/goal', { host: event.host, threadId }).catch(() => ({
        goal: null,
      }));
      if (
        goal?.status === 'active' ||
        visible(event.host + ':' + threadId) ||
        (current.current.reading.state.notifications || []).some((n) => n.id === key && n.read)
      )
        return;
      const session = current.current.sessions.find(
        (s) => s.host === event.host && s.id === threadId,
      );
      setNotices((list) =>
        [
          ...list,
          {
            key,
            host: event.host,
            id: threadId,
            title:
              notificationText(session?.name || session?.preview, 90) ||
              'Conversation on ' + event.host,
          },
        ].slice(-5),
      );
      const timer = setTimeout(() => {
        setNotices((list) => list.filter((n) => n.key !== key));
        timers.current.delete(timer);
      }, 7000);
      timers.current.add(timer);
      if (current.current.sound) void playCompletionSound();
      if (!supported || !current.current.enabled || Notification.permission !== 'granted') return;
      let preview =
        replyPreview(turn.items) ||
        previews.current.get(JSON.stringify([event.host, threadId, turn.id])) ||
        '';
      previews.current.delete(JSON.stringify([event.host, threadId, turn.id]));
      try {
        let session = current.current.sessions.find(
          (s) => s.host === event.host && s.id === threadId,
        );
        // Summary completion events may omit items, including after reconnection.
        await Promise.all([
          !preview
            ? api('sessions/history', { host: event.host, threadId })
                .then((r) => {
                  preview = replyPreview(r.data?.find((t: any) => t.id === turn.id)?.items);
                })
                .catch(() => {})
            : undefined,
          !session?.name && !session?.preview
            ? api('sessions/read', { host: event.host, threadId })
                .then((r) => {
                  session = r.thread;
                })
                .catch(() => {})
            : undefined,
        ]);
        if (
          !current.current.enabled ||
          Notification.permission !== 'granted' ||
          visible(event.host + ':' + threadId) ||
          (current.current.reading.state.notifications || []).some((n) => n.id === key && n.read)
        )
          return;
        const title =
          notificationText(session?.name || session?.preview, 90) ||
          'Conversation on ' + event.host;
        const notification = new Notification('RAW · ' + title, {
          body: preview || 'Reply finished. Open the conversation to read it.',
          tag: 'codex:' + key,
        });
        desktop.current.set(key, notification);
        notification.onclick = () => {
          openConversation(event.host, threadId);
          setNotices((list) => list.filter((n) => n.key !== key));
          notification.close();
        };
        notification.onerror = () =>
          setError(
            'The browser could not display a notification. Check your browser and desktop notification settings.',
          );
      } catch {
        setError(
          'Notifications are unavailable in this browser. Check your browser and desktop notification settings.',
        );
      }
    })();
  });
  useEffect(() => events.subscribe((event) => onCompletion(event)), [events]);
  async function enable() {
    setError('');
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result === 'granted') {
        localStorage.setItem(preference, 'true');
        setEnabled(true);
      }
    } catch {
      setError('Could not request notification permission. Try your browser’s site settings.');
    }
  }
  function disable() {
    localStorage.setItem(preference, 'false');
    setEnabled(false);
  }
  return (
    <>
      {historyOpen && (
        <NotificationHistory
          entries={reading.state.notifications || []}
          sessions={sessions}
          onClose={closeHistory}
          onRead={mark}
          onOpen={openConversation}
          error={reading.error}
        />
      )}
      <div
        className="completionNotices"
        role="region"
        aria-label="Finished conversations"
        aria-live="polite"
      >
        {notices.map((notice) => (
          <div className="completionNotice" key={notice.key}>
            <button
              className="completionNoticeOpen"
              onClick={() => {
                openConversation(notice.host, notice.id);
                setNotices((list) => list.filter((n) => n.key !== notice.key));
              }}
            >
              <strong>Reply finished</strong>
              <span>{notice.title}</span>
              <small>Go to conversation ↗</small>
            </button>
            <button
              aria-label={'Dismiss notification for ' + notice.title}
              onClick={() => setNotices((list) => list.filter((n) => n.key !== notice.key))}
            >
              <X size={16} />
            </button>
          </div>
        ))}
      </div>
      {open && (
        <div className="modalBackdrop">
          <section
            className="modal"
            role="dialog"
            aria-label="Desktop notifications"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
            }}
          >
            <header>
              <h2>Desktop notifications</h2>
              <button onClick={() => onClose()}>Close</button>
            </header>
            <p>
              Get a desktop notification when Codex finishes a reply. Click it to open the
              conversation.
            </p>
            <p className="muted">
              Keep this workspace open in a browser tab. This setting applies to this browser.
              Notifications show the conversation title and a short reply preview.
            </p>
            {!supported ? (
              <p>Desktop notifications are not supported in this browser.</p>
            ) : permission === 'denied' ? (
              <p>
                Notifications are blocked. Allow notifications for this site in your browser’s site
                settings, then return here.
              </p>
            ) : enabled && permission === 'granted' ? (
              <>
                <p>Desktop notifications are on.</p>
                <button onClick={disable}>Turn off notifications</button>
              </>
            ) : (
              <button className="primary" onClick={() => void enable()}>
                Enable notifications
              </button>
            )}
            <hr />
            <label>
              <input
                type="checkbox"
                checked={sound}
                onChange={(e) => {
                  const value = e.target.checked;
                  localStorage.setItem(soundPreference, String(value));
                  setSound(value);
                  if (value) void unlockCompletionSound();
                }}
              />{' '}
              Play a sound when a reply finishes
            </label>
            <button
              onClick={() => {
                void unlockCompletionSound()
                  .then(() => playCompletionSound())
                  .then((ok) => {
                    if (!ok)
                      setError(
                        'Sound is blocked. Allow audio for this site in your browser settings.',
                      );
                  });
              }}
            >
              Test sound
            </button>
            <p className="muted">
              Sound works after you interact with this page, even with desktop notifications off.
            </p>
            {error && <p role="alert">{error}</p>}
          </section>
        </div>
      )}
    </>
  );
}

function NotificationHistory({
  entries,
  sessions,
  onClose,
  onRead,
  onOpen,
  error,
}: {
  entries: NotificationEntry[];
  sessions: Session[];
  onClose: () => void;
  onRead: (ids: string[], read?: boolean) => void;
  onOpen: (host: string, id: string) => void;
  error: string;
}) {
  const requestedTitles = useRef(new Set<string>());
  const dialog = useRef<HTMLDialogElement>(null),
    [unreadOnly, setUnreadOnly] = useState(false),
    [titles, setTitles] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let cancelled = false;
    const missing = [...new Set(entries.map((n) => n.key))].filter(
      (key) =>
        !requestedTitles.current.has(key) && !sessions.some((s) => s.host + ':' + s.id === key),
    );
    void (async () => {
      for (const key of missing) {
        if (cancelled) return;
        requestedTitles.current.add(key);
        const colon = key.indexOf(':');
        try {
          const r = await api('sessions/read', {
            host: key.slice(0, colon),
            threadId: key.slice(colon + 1),
          });
          if (cancelled) {
            requestedTitles.current.delete(key);
            return;
          }
          setTitles((t) => ({
            ...t,
            [key]: notificationText(r.thread?.name || r.thread?.preview, 90),
          }));
        } catch {
          if (cancelled) return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [entries, sessions]);
  const unread = entries.filter((n) => !n.read),
    shown = unreadOnly ? unread : entries;
  return (
    <dialog
      ref={dialog}
      className="notificationHistory"
      aria-labelledby="notification-history-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') e.stopPropagation();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <header>
        <div>
          <h2 id="notification-history-title">Notifications</h2>
          <small>{unread.length ? unread.length + ' unread' : 'All caught up'}</small>
        </div>
        <button autoFocus aria-label="Close notification history" onClick={onClose}>
          <X size={18} />
        </button>
      </header>
      <div className="notificationFilters">
        <div>
          <button aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>
            All
          </button>
          <button aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>
            Unread
          </button>
        </div>
        <button disabled={!unread.length} onClick={() => onRead(unread.map((n) => n.id))}>
          Mark all read
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="notificationHistoryList">
        {shown.length ? (
          shown.map((n) => {
            const colon = n.key.indexOf(':'),
              host = n.key.slice(0, colon),
              id = n.key.slice(colon + 1),
              session = sessions.find((s) => s.host === host && s.id === id),
              title =
                notificationText(session?.name || session?.preview, 90) ||
                titles[n.key] ||
                'Conversation on ' + host;
            return (
              <article
                className={'notificationHistoryRow' + (n.read ? '' : ' isUnread')}
                key={n.id}
                data-notification-id={n.id}
              >
                <button className="notificationHistoryOpen" onClick={() => onOpen(host, id)}>
                  <span className="notificationReadDot" />
                  <span>
                    <strong>{title}</strong>
                    <span>Reply finished</span>
                    <small>
                      {host} ·{' '}
                      <time dateTime={new Date(n.at).toISOString()}>
                        {new Date(n.at).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </time>
                    </small>
                  </span>
                </button>
                <button
                  className="notificationReadAction"
                  aria-label={(n.read ? 'Mark unread: ' : 'Mark read: ') + title}
                  title={n.read ? 'Mark unread' : 'Mark read'}
                  onClick={() => onRead([n.id], !n.read)}
                >
                  {n.read ? <span className="notificationReadDot" /> : <Check size={16} />}
                </button>
              </article>
            );
          })
        ) : (
          <p className="empty">
            {unreadOnly ? 'No unread notifications.' : 'Finished replies will appear here.'}
          </p>
        )}
      </div>
      <footer>Read updates stay here. Your latest 200 notifications are saved.</footer>
    </dialog>
  );
}
