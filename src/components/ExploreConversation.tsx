import { agentName } from '../lib/agent-name';
import React, { useState } from 'react';
import { ArrowUpRight, Send, Pin, Check } from 'lucide-react';
import { api, keyOf } from '../lib/api';
import type { Session } from '../lib/types';
import type { WorkspaceEvents } from '../lib/workspace-events';
import { sessionPath, ordinaryClick } from '../hooks/useRoute';
import { useConversationPreview } from '../hooks/useConversationPreview';
export function ExploreConversation({
  harness = 'codex',
  session: s,
  events,
  status,
  title,
  location,
  unread,
  pinned,
  onOpen,
  onRead,
  onPin,
  wall = false,
}: {
  harness?: string;
  session: Session;
  events: WorkspaceEvents;
  status: string;
  title: string;
  location: string;
  unread: boolean;
  pinned: boolean;
  onOpen: (s: Session) => void;
  onRead: (s: Session) => void;
  onPin: (s: Session) => void;
  wall?: boolean;
}) {
  const online = !['Offline', 'Reconnecting'].includes(status),
    p = useConversationPreview(s, events, online),
    draftKey = 'explore-draft:' + keyOf(s);
  const [text, setText] = useState(() => sessionStorage.getItem(draftKey) || ''),
    [sending, setSending] = useState(false),
    [error, setError] = useState('');
  const draft = (value: string) => {
    setText(value);
    sessionStorage.setItem(draftKey, value);
  };
  async function send() {
    if (sending || !text.trim()) return;
    const submitted = text;
    setSending(true);
    setError('');
    try {
      // Explicit submit attaches through the existing daemon and checks the active turn.
      const r = await api('sessions/open', { host: s.host, threadId: s.id });
      if (r.thread.canAcceptDirectInput === false)
        throw Error('This agent cannot accept direct input. Open its parent conversation.');
      const turn = r.initialTurnsPage?.data?.find((t: any) => t.status === 'inProgress');
      if (r.thread.status?.activeFlags?.some((f: string) => f.includes('waiting')))
        throw Error(
          'This conversation needs a response to a question or approval. Open it to respond.',
        );
      if (r.thread.status?.type === 'active' && !turn)
        throw Error('Active turn is unavailable. Open the conversation to continue.');
      if (turn && harness !== 'codex')
        throw Error('Wait for this reply to finish before sending another message.');
      await api('sessions/action', {
        host: s.host,
        threadId: s.id,
        action: turn ? 'steer' : 'send',
        text: submitted,
        ...(turn ? { turnId: turn.id } : {}),
      });
      setText((current) => {
        if (current === submitted) {
          sessionStorage.removeItem(draftKey);
          return '';
        }
        return current;
      });
      p.retry();
    } catch (e) {
      setError(
        String(e) + ' The message was not retried. Check the conversation before sending again.',
      );
      p.retry();
    } finally {
      setSending(false);
    }
  }
  return (
    <article className={'exploreConversation ' + (wall ? 'wallConversation' : '')}>
      <header>
        <div>
          <a
            href={sessionPath(s)}
            onClick={(e) => {
              if (ordinaryClick(e)) {
                e.preventDefault();
                onOpen(s);
              }
            }}
          >
            {title}
            <ArrowUpRight size={14} />
          </a>
          <small>
            {s.host} · {location}
          </small>
        </div>
        <span className={'exploreStatus state-' + status.toLowerCase().replaceAll(' ', '-')}>
          {status}
        </span>
      </header>
      <div className="exploreTranscript" ref={p.ref}>
        {!online && <p className="muted">{status}. Last available preview below.</p>}
        {p.error ? (
          <p role="status">
            {p.error} <button onClick={p.retry}>Retry</button>
          </p>
        ) : p.loading && !p.preview ? (
          <p className="muted">Loading latest turn…</p>
        ) : null}
        {p.preview?.messages.map((m, i) => (
          <div className={'exploreMessage ' + m.role} key={i}>
            <small>{m.role === 'user' ? 'You' : agentName(harness)}</small>
            <p>{m.text}</p>
          </div>
        ))}
        {!p.preview?.messages.length && !p.loading && (
          <p className="muted">
            {s.preview ? `Opening message: ${s.preview}` : 'No messages in the latest turn.'}
          </p>
        )}
        {p.preview?.operation && (
          <small className="muted">Latest operation: {p.preview.operation}</small>
        )}
      </div>
      <div className="exploreConversationActions">
        <button onClick={() => onRead(s)} disabled={!unread}>
          <Check size={13} />
          {unread ? 'Mark read' : 'Read'}
        </button>
        <button onClick={() => onPin(s)} aria-pressed={pinned}>
          <Pin size={13} />
          {pinned ? 'Pinned' : 'Pin'}
        </button>
      </div>
      {wall && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            aria-label={'Reply to ' + title}
            placeholder={
              s.canAcceptDirectInput === false ? 'Open parent to direct this agent' : 'Reply here…'
            }
            rows={2}
            value={text}
            onChange={(e) => draft(e.target.value)}
            disabled={sending || s.canAcceptDirectInput === false}
          />
          <button
            aria-label={'Send to ' + title}
            disabled={
              sending ||
              !online ||
              !text.trim() ||
              s.canAcceptDirectInput === false ||
              status === 'Needs attention'
            }
          >
            <Send size={16} />
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </article>
  );
}
