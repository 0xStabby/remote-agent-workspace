import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Target, Pause, Play, Pencil, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { Session } from '../lib/types';
import type { WorkspaceEvents } from '../lib/workspace-events';
import type { ThreadGoal } from '../../server/protocol-0.154/v2/ThreadGoal';
import './conversation-goal.css';
const labels: Record<ThreadGoal['status'], string> = {
  active: 'Pursuing goal',
  paused: 'Goal paused',
  blocked: 'Goal blocked',
  usageLimited: 'Goal usage limited',
  budgetLimited: 'Goal budget reached',
  complete: 'Goal complete',
};
function duration(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  return n < 60
    ? `${n}s`
    : n < 3600
      ? `${Math.floor(n / 60)}m ${n % 60}s`
      : `${Math.floor(n / 3600)}h ${Math.floor((n % 3600) / 60)}m`;
}
export function ConversationGoal({
  session,
  events,
  connected,
  ready,
  ownerWindow,
  onActiveChange,
}: {
  onActiveChange: (active: boolean) => void;
  session: Session;
  events: WorkspaceEvents;
  connected: boolean;
  ready: boolean;
  ownerWindow: Window;
}) {
  const [goal, setGoal] = useState<ThreadGoal | null>(null),
    [open, setOpen] = useState(false),
    [editing, setEditing] = useState(false),
    [objective, setObjective] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [known, setKnown] = useState(false);
  const active = connected && ready && known && goal?.status === 'active';
  useEffect(() => onActiveChange(active), [active, onActiveChange]);
  const reads = useRef(0),
    revision = useRef(0),
    pending = useRef(false),
    alive = useRef(true);
  const target = { host: session.host, threadId: session.id };
  const refresh = useCallback(async () => {
    const rev = revision.current,
      read = ++reads.current;
    try {
      const r = await api<{ goal: ThreadGoal | null }>('sessions/goal', {
        host: session.host,
        threadId: session.id,
      });
      if (alive.current && read === reads.current && rev === revision.current) {
        setGoal(r.goal);
        setKnown(true);
      }
    } catch {
      if (alive.current && read === reads.current && rev === revision.current) setKnown(false);
    }
  }, [session.host, session.id]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(
    () =>
      events.subscribe((e) => {
        if (e.type === 'resync' && (!e.host || e.host === session.host)) {
          setKnown(false);
          void refresh();
        }
        if (
          e.type !== 'event' ||
          e.host !== session.host ||
          e.message?.params?.threadId !== session.id
        )
          return;
        const m = e.message;
        if (m.method === 'thread/goal/updated' || m.method === 'thread/goal/cleared') {
          revision.current++;
          setGoal(m.method === 'thread/goal/cleared' ? null : m.params.goal);
          setKnown(true);
        }
      }),
    [events, session.id, session.host, refresh],
  );
  useEffect(() => {
    if (!connected || !ready) {
      setKnown(false);
      return;
    }
    void refresh();
    const timer = ownerWindow.setInterval(() => {
      if (ownerWindow.document.visibilityState === 'visible') void refresh();
    }, 5000);
    return () => ownerWindow.clearInterval(timer);
  }, [connected, ready, ownerWindow, refresh]);
  async function action(action: 'edit' | 'pause' | 'resume' | 'clear') {
    if (pending.current || !known || !ready || !connected) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const rev = ++revision.current;
    try {
      const r = await api('sessions/goal-action', {
        ...target,
        action,
        ...(action === 'edit' ? { objective } : {}),
      });
      if (!alive.current) return;
      if (revision.current === rev) setGoal(action === 'clear' ? null : r.goal);
      setEditing(false);
    } catch (e) {
      if (alive.current) {
        setError(`${String(e)} Check the current goal before trying again.`);
        setKnown(false);
      }
    } finally {
      pending.current = false;
      if (alive.current) {
        setBusy(false);
        await refresh();
      }
    }
  }
  if (!goal && !error) return null;
  const disabled = busy || !known || !ready || !connected || session.canAcceptDirectInput === false;
  return (
    <div className="conversationGoal">
      {open && (
        <section className="goalCard" aria-label="Conversation goal">
          {editing ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void action('edit');
              }}
            >
              <label>
                Goal objective
                <textarea
                  aria-label="Goal objective"
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  disabled={busy}
                  autoFocus
                />
              </label>
              <div className="goalActions">
                <button type="button" disabled={busy} onClick={() => setEditing(false)}>
                  Cancel
                </button>
                <button disabled={disabled || !objective.trim()}>Save goal</button>
              </div>
            </form>
          ) : (
            <>
              <p>{goal?.objective}</p>
              {goal && (
                <small>
                  {goal.tokensUsed.toLocaleString()} tokens used
                  {goal.tokenBudget !== null
                    ? ` / ${goal.tokenBudget.toLocaleString()}`
                    : ''} · {duration(goal.timeUsedSeconds)} working time
                </small>
              )}
              <div className="goalActions">
                <button
                  aria-label="Edit goal"
                  disabled={disabled}
                  onClick={() => {
                    setObjective(goal?.objective || '');
                    setEditing(true);
                  }}
                >
                  <Pencil size={17} />
                </button>
                {goal && goal.status !== 'complete' && (
                  <button
                    aria-label={goal.status === 'active' ? 'Pause goal' : 'Resume goal'}
                    disabled={disabled}
                    onClick={() => void action(goal.status === 'active' ? 'pause' : 'resume')}
                  >
                    {goal.status === 'active' ? <Pause size={17} /> : <Play size={17} />}
                  </button>
                )}
                <button
                  aria-label="Clear goal"
                  disabled={disabled}
                  onClick={() => {
                    if (ownerWindow.confirm('Clear this goal? The conversation will be kept.'))
                      void action('clear');
                  }}
                >
                  <Trash2 size={17} />
                </button>
              </div>
              {goal?.status === 'paused' && (
                <small>
                  Automatic goal continuation is paused. A running reply may still finish.
                </small>
              )}
            </>
          )}
        </section>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
          <button
            onClick={() => {
              setError('');
              void refresh();
            }}
          >
            Refresh goal
          </button>
        </div>
      )}
      {goal && (
        <button
          className={'goalPill ' + goal.status}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Target size={18} />
          <span>{labels[goal.status]}</span>
          <span>{duration(goal.timeUsedSeconds)}</span>
          {(!known || !connected) && <small>Reconnecting…</small>}
        </button>
      )}
    </div>
  );
}
