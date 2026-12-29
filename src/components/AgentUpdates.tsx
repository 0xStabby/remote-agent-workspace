import { agentName } from '../lib/agent-name';
import { modelUpgrade } from '../lib/model-upgrades';
import React, { useEffect, useSyncExternalStore } from 'react';
import { api } from '../lib/api';
import type { Model } from '../../server/protocol-0.154/v2/Model';
import './agent-updates.css';

type Release = {
  tag?: string;
  installed: string;
  running?: string;
  latest: string;
  available: boolean;
  standalone: boolean;
};
type State = {
  models: Model[];
  added: string[];
  release?: Release;
  busy?: string;
  error?: string;
  modelError?: string;
  refreshing?: boolean;
  note?: string;
};
const hour = 3600000;
function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Session-only operation in private browsers. */
  }
}
function create(host: string, harness: string, threadId?: string) {
  const prefix = 'raw.' + harness + '.' + encodeURIComponent(host) + '.';
  const listeners = new Set<() => void>();
  let state: State = { models: [], added: [] },
    modelTime = 0,
    releaseTime = 0;
  const dismissed = new Map<string, number>();
  const patch = (changes: Partial<State>) => {
    state = { ...state, ...changes };
    listeners.forEach((f) => f());
  };
  function hide(key: string, delay: number) {
    const until = Date.now() + delay;
    dismissed.set(key, until);
    save(prefix + key, String(until));
    patch({});
  }
  const hidden = (key: string) => (dismissed.get(key) || Number(read(prefix + key))) > Date.now();
  async function models(force = false) {
    if (state.refreshing || (!force && Date.now() - modelTime < 15 * 60000)) return;
    patch({ refreshing: true, modelError: undefined });
    try {
      const result = await api<{ data: Model[] }>('models', { host, threadId });
      const list = result.data.filter((m) => m.model && !m.hidden);
      if (!list.length) {
        patch({ models: [], added: [] });
        return;
      }
      const ids = list.map((m) => m.model);
      let seen: string[] = [];
      try {
        const raw = JSON.parse(read(prefix + 'models') || '[]');
        if (Array.isArray(raw)) seen = raw;
      } catch {
        /* Reset a corrupt baseline. */
      }
      const added = seen.length ? ids.filter((id) => !seen.includes(id)) : [];
      if (added.length) save(prefix + 'added', JSON.stringify(added));
      let recent: string[] = [];
      try {
        const raw = JSON.parse(read(prefix + 'added') || '[]');
        if (Array.isArray(raw)) recent = raw;
      } catch {
        /* Ignore a corrupt notice. */
      }
      save(prefix + 'models', JSON.stringify([...new Set([...seen, ...ids])]));
      modelTime = Date.now();
      patch({ models: list, added: recent });
    } catch {
      patch({ modelError: 'Could not refresh models.' });
    } finally {
      patch({ refreshing: false });
    }
  }
  async function check(force = false) {
    if (state.busy || (!force && Date.now() - releaseTime < 6 * hour)) return;
    patch({ busy: 'Checking…', error: undefined });
    try {
      const release = await api<Release>('agent/update', { host, harness, action: 'check' });
      if (!release.installed || !release.latest) throw Error('No version available.');
      releaseTime = Date.now();
      patch({ release, note: undefined });
    } catch (e) {
      releaseTime = Date.now() - 6 * hour + 5 * 60000;
      patch({ error: String(e) });
    } finally {
      patch({ busy: undefined });
    }
  }
  async function apply(action: 'install' | 'restart', r: Release) {
    if (state.busy || state.release !== r) return;
    patch({
      busy: action === 'install' ? 'Installing…' : 'Restarting…',
      error: undefined,
      note: undefined,
    });
    try {
      await api('agent/update', {
        host,
        harness,
        action,
        target: r.latest,
        current: action === 'install' ? r.installed : r.running,
      });
      patch({
        release: {
          ...r,
          installed: r.latest,
          available: false,
          running:
            action === 'restart'
              ? r.latest
              : r.running || (harness !== 'codex' ? r.installed : undefined),
        },
        note:
          action === 'restart'
            ? 'Reconnecting…'
            : !r.running && harness === 'codex'
              ? 'Installed. Restart the agent to activate.'
              : undefined,
      });
      releaseTime = 0;
      if (action === 'restart') {
        modelTime = 0;
        setTimeout(() => {
          if (harness === 'codex') void models(true);
          void check(true);
        }, 6000);
      }
    } catch (e) {
      patch({ error: String(e) });
    } finally {
      patch({ busy: undefined });
    }
  }
  return {
    harness,
    subscribe(f: () => void) {
      listeners.add(f);
      return () => {
        listeners.delete(f);
      };
    },
    get: () => state,
    models,
    check,
    apply,
    hidden,
    hide,
  };
}
const stores = new Map<string, ReturnType<typeof create>>();
export function useAgentUpdates(
  host: string,
  mode: 'machine' | 'chat' | 'active' | 'off',
  harness = 'codex',
  threadId?: string,
) {
  const agentKey = JSON.stringify([host, harness]);
  const modelKey =
    harness === 'codex' || !threadId ? agentKey : JSON.stringify([host, harness, threadId]);
  if (!stores.has(agentKey)) stores.set(agentKey, create(host, harness));
  if (!stores.has(modelKey)) stores.set(modelKey, create(host, harness, threadId));
  const store = stores.get(agentKey)!;
  const catalog = stores.get(modelKey)!;
  const modelState = useSyncExternalStore(catalog.subscribe, catalog.get);
  const state = useSyncExternalStore(store.subscribe, store.get);
  useEffect(() => {
    if (mode === 'off') return;
    const refresh = () => {
      if (document.hidden) return;
      if (mode !== 'machine') void catalog.models();
      if (mode !== 'chat') void store.check();
    };
    refresh();
    if (mode === 'chat') return;
    const timer = setInterval(refresh, 15 * 60000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [store, catalog, mode]);
  return {
    store,
    catalog,
    ...state,
    models: modelState.models,
    added: modelState.added,
    refreshing: modelState.refreshing,
    modelError: modelState.modelError,
  };
}
type Feed = ReturnType<typeof useAgentUpdates>;
export function MachineUpdate({ host, harness }: { host: string; harness?: string }) {
  const feed = useAgentUpdates(host, 'machine', harness);
  return <ReleaseNotice feed={feed} host={host} machine />;
}
function ReleaseNotice({
  feed,
  host,
  machine = false,
}: {
  feed: Feed;
  host: string;
  machine?: boolean;
}) {
  const { release: r, store, busy, error, note } = feed;
  const label = store.harness === 'claude' ? 'Claude Agent ACP' : agentName(store.harness);
  const restart = r?.running && r.running !== r.installed && r.installed === r.latest;
  const show = (v?: string) => (v?.length === 40 ? v.slice(0, 9) : v);
  const key = (restart ? 'restart.' : 'release.') + r?.latest;
  if (!machine && (!r || store.hidden(key) || (!r.available && !restart && !note && !error)))
    return null;
  const action = restart ? 'restart' : 'install';
  return (
    <div className="agentNotice" role="status">
      {r && (
        <span>
          <strong>
            {label} {show(restart ? r.running : r.installed)}
          </strong>
          {restart
            ? ' · ' + (r.tag || r.installed) + ' ready to activate'
            : r.available
              ? ' → ' + (r.tag || r.latest)
              : ' · Up to date'}
          {!machine && ' · ' + host}
        </span>
      )}
      {r &&
        (restart || r.available) &&
        !busy &&
        (r.standalone ? (
          <button
            type="button"
            onClick={(e) => {
              const text =
                store.harness !== 'codex'
                  ? restart
                    ? 'Reconnect ' +
                      label +
                      ' on ' +
                      host +
                      ' to activate the update? Finish all work on this machine first.'
                    : 'Install ' +
                      label +
                      ' ' +
                      (r.tag || r.latest) +
                      ' on ' +
                      host +
                      '? RAW will stage and verify the upstream package. Reconnect separately to activate it.'
                  : restart
                    ? 'Restart Codex on ' +
                      host +
                      ' to activate ' +
                      r.latest +
                      '? All clients on this machine will disconnect briefly. Finish all work first. RAW checks for active conversations before restarting.'
                    : 'Install Codex ' +
                      r.latest +
                      ' on ' +
                      host +
                      ' using the official OpenAI installer? This changes the CLI for this machine. The running agent will stay on its current version until restarted.';
              if (e.currentTarget.ownerDocument.defaultView?.confirm(text))
                void store.apply(action, r);
            }}
          >
            {(restart ? 'Restart ' : 'Update ') + label}
          </button>
        ) : (
          <span>Update with your package manager.</span>
        ))}
      {busy && <span>{busy}</span>}
      {note && <span>{note}</span>}
      {error && <span>{error}</span>}
      {(machine || error) && (
        <button type="button" disabled={!!busy} onClick={() => void store.check(true)}>
          Check version
        </button>
      )}
      {!machine && !busy && (
        <button type="button" onClick={() => store.hide(key, 24 * hour)}>
          Later
        </button>
      )}
    </div>
  );
}
export function AgentNotices({
  feed,
  host,
  model,
  choose,
}: {
  feed: Feed;
  host: string;
  model: string;
  choose: (m: Model) => void;
}) {
  const { models, added, store } = feed;
  const next = modelUpgrade(models, model, added, (id) => store.hidden('model.' + id));
  if (!next) return <ReleaseNotice feed={feed} host={host} />;
  const dismiss = () => store.hide('model.' + next.model, 3650 * 24 * hour);
  return (
    <div className="agentNotice" role="status">
      <span>
        Try <strong>{next.displayName || next.model}</strong> in this chat?
      </span>
      <button
        type="button"
        onClick={() => {
          choose(next);
          dismiss();
        }}
      >
        Try model
      </button>
      <button type="button" onClick={() => store.hide('model.' + next.model, 24 * hour)}>
        Later
      </button>
      <button type="button" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}
