import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, keyOf } from '../lib/api';
import { emptyExplore, type ExploreOperation, type ExploreState } from '../lib/explore-state';
import type { Session } from '../lib/types';
import type { WorkspaceEvents } from '../lib/workspace-events';
export function useExploreState(enabled: boolean, events: WorkspaceEvents) {
  const [state, setState] = useState(emptyExplore),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(0);
  const current = useRef(state),
    ready = useRef(false),
    chain = useRef(Promise.resolve()),
    recent = useRef(new Map<string, number>());
  const install = useCallback((next: ExploreState) => {
    if (
      !Number.isInteger(next?.revision) ||
      !next.threads ||
      !next.settings ||
      !Array.isArray(next.activity)
    )
      throw Error('Shared view state is unavailable. Refresh after the update.');
    if (next.revision >= current.current.revision) {
      current.current = next;
      setState(next);
    }
    ready.current = true;
    setLoaded(true);
  }, []);
  const refresh = useCallback(async () => {
    try {
      install(await api('explore-state'));
    } catch (e) {
      setError(String(e));
    }
  }, [install]);
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const off = events.subscribe((e) => {
      if (e.type === 'explore-state') install(e.state);
      if (e.type === 'resync') void refresh();
    });
    const foreground = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', foreground);
    document.addEventListener('visibilitychange', foreground);
    const timer = setInterval(foreground, 15000);
    return () => {
      off();
      clearInterval(timer);
      window.removeEventListener('focus', foreground);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [enabled, events, refresh, install]);
  const mutate = useCallback(
    (operation: ExploreOperation) => {
      if (!ready.current) {
        setError('Shared state is still loading. Try again when connected.');
        return Promise.resolve(false);
      }
      setSaving((v) => v + 1);
      const run = async () => {
        try {
          install(await api('explore-state', operation));
          setError('');
          return true;
        } catch (e) {
          setError('Could not confirm shared state. The action was not retried. ' + String(e));
          await refresh();
          return false;
        } finally {
          setSaving((v) => v - 1);
        }
      };
      const result = chain.current.then(run);
      chain.current = result.then(() => {});
      return result;
    },
    [install, refresh],
  );
  const view = useCallback(
    (s: Session, force = false) => {
      const key = keyOf(s),
        now = Date.now();
      if (!ready.current || (!force && now - (recent.current.get(key) || 0) < 2000)) return;
      recent.current.set(key, now);
      void mutate({
        kind: 'view',
        key,
        through: s.updatedAt,
        baseRevision: current.current.revision,
      });
    },
    [mutate],
  );
  useEffect(
    () =>
      events.subscribe((e) => {
        if (e.type === 'conversation-viewed') view(e.session);
      }),
    [events, view],
  );
  const seen = useMemo(
    () => Object.fromEntries(Object.entries(state.threads).map(([k, v]) => [k, v.seenThrough])),
    [state.threads],
  );
  const pins = useMemo(
    () => Object.keys(state.threads).filter((k) => state.threads[k].pinned),
    [state.threads],
  );
  return {
    state,
    seen,
    pins,
    loaded,
    error,
    saving,
    refresh,
    mutate,
    view,
    clearError: () => setError(''),
    pin: (s: Session) =>
      void mutate({
        kind: 'pin',
        key: keyOf(s),
        value: !current.current.threads[keyOf(s)]?.pinned,
      }),
    unread: (s: Session) => void mutate({ kind: 'unread', key: keyOf(s) }),
    markAll: (sessions: Session[]) =>
      void mutate({
        kind: 'read-many',
        entries: sessions.map((s) => ({ key: keyOf(s), through: s.updatedAt })),
        baseRevision: current.current.revision,
      }),
  };
}
