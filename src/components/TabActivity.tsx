import React, { createContext, useContext, useCallback, useEffect, useId, useState } from 'react';
import { keyOf } from '../lib/api';
import type { WorkspaceEvents } from '../lib/workspace-events';
import type { Session } from '../lib/types';
export type TabStatus = 'Running' | 'Needs attention' | 'Idle' | 'Offline' | 'Reconnecting';
export const TabActivityContext = createContext<(session: Session) => TabStatus>(() => 'Idle');
// Chat state includes pending sends, streamed turns and recovered history. List
// metadata alone may remain idle while the daemon is already running a turn.
const ReportActivity = createContext<
  (instance: string, key: string, status: TabStatus | null) => void
>(() => {});
export function useReportTabActivity(session: Session, status: TabStatus | null) {
  const report = useContext(ReportActivity),
    instance = useId(),
    key = keyOf(session);
  useEffect(() => {
    report(instance, key, status);
  }, [report, instance, key, status]);
  useEffect(() => () => report(instance, key, null), [report, instance, key]);
}
export function TabActivityProvider({
  events,
  status,
  children,
}: {
  events: WorkspaceEvents;
  status: (session: Session) => TabStatus;
  children: React.ReactNode;
}) {
  const [reports, setReports] = useState<Record<string, { key: string; status: TabStatus }>>({});
  const [eventStatus, setEventStatus] = useState<Record<string, TabStatus>>({});
  useEffect(
    () =>
      events.subscribe((event) => {
        if (event.type === 'resync') {
          setEventStatus({});
          return;
        }
        if (event.type !== 'event') return;
        const { method, params: p } = event.message,
          key = event.host + ':' + p?.threadId;
        let next: TabStatus | undefined;
        if (method === 'turn/started') next = 'Running';
        if (method === 'turn/completed') next = 'Idle';
        if (method === 'thread/status/changed')
          next =
            p.status?.type === 'active'
              ? p.status.activeFlags?.some((f: string) => f.includes('waiting'))
                ? 'Needs attention'
                : 'Running'
              : 'Idle';
        if (p?.threadId && next)
          setEventStatus((old) => (old[key] === next ? old : { ...old, [key]: next! }));
      }),
    [events],
  );
  const report = useCallback(
    (instance: string, key: string, status: TabStatus | null) =>
      setReports((old) => {
        if (status === null) {
          if (!old[instance]) return old;
          const next = { ...old };
          delete next[instance];
          return next;
        }
        if (old[instance]?.key === key && old[instance]?.status === status) return old;
        return { ...old, [instance]: { key, status } };
      }),
    [],
  );
  return (
    <ReportActivity.Provider value={report}>
      <TabActivityContext.Provider
        value={(session) => {
          const fallback = status(session);
          if (['Offline', 'Reconnecting'].includes(fallback)) return fallback;
          const live = Object.values(reports)
            .filter((r) => r.key === keyOf(session))
            .map((r) => r.status);
          return live.includes('Needs attention')
            ? 'Needs attention'
            : live.includes('Running')
              ? 'Running'
              : live[0] || eventStatus[keyOf(session)] || fallback;
        }}
      >
        {children}
      </TabActivityContext.Provider>
    </ReportActivity.Provider>
  );
}
export function TabActivity({ sessions }: { sessions: Session[] }) {
  const status = useContext(TabActivityContext),
    states = sessions.map(status);
  const current: TabStatus = states.includes('Needs attention')
    ? 'Needs attention'
    : states.includes('Running')
      ? 'Running'
      : states.includes('Reconnecting')
        ? 'Reconnecting'
        : states.includes('Offline')
          ? 'Offline'
          : 'Idle';
  const label =
    sessions.length > 1
      ? `${current} · ${states.filter((s) => s === 'Running').length} running, ${states.filter((s) => s === 'Needs attention').length} need attention`
      : current;
  return (
    <span
      className={'tabActivity ' + current.toLowerCase().replaceAll(' ', '-')}
      role="img"
      aria-label={label}
      title={label}
    >
      {current === 'Needs attention'
        ? '!'
        : current === 'Offline' || current === 'Reconnecting'
          ? '?'
          : null}
    </span>
  );
}
