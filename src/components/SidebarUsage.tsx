import React, { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { HostView } from '../lib/types';
import type { WorkspaceEvents } from '../lib/workspace-events';
import type { GetAccountRateLimitsResponse } from '../../server/protocol-0.154/v2/GetAccountRateLimitsResponse';
import type { RateLimitWindow } from '../../server/protocol-0.154/v2/RateLimitWindow';

function windowLabel(window: RateLimitWindow, index: number) {
  const minutes = window.windowDurationMins;
  if (minutes === 10080) return 'Weekly';
  if (minutes && minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440} days`;
  if (minutes && minutes % 60 === 0) return `${minutes / 60} hours`;
  return minutes ? `${minutes} min` : index === 0 ? 'Primary' : 'Secondary';
}
export function SidebarUsage({ hosts, events }: { hosts: HostView[]; events: WorkspaceEvents }) {
  const host = hosts.find((h) => h.state === 'online') || hosts[0];
  const [state, setState] = useState<{
    host: string;
    data?: GetAccountRateLimitsResponse;
    error?: boolean;
    loaded?: boolean;
  }>({ host: '' });
  const refreshRef = useRef<() => Promise<void>>(async () => {}),
    resetBusy = useRef(false);
  const [selectedReset, setSelectedReset] = useState('');
  const [resetStatus, setResetStatus] = useState(''),
    [resetting, setResetting] = useState(false),
    [uncertain, setUncertain] = useState(false);
  const hostId = host?.id,
    hostState = host?.state;
  useEffect(() => {
    let stopped = false,
      pending: Promise<void> | undefined,
      version = 0;
    setState({ host: hostId || '' });
    setSelectedReset('');
    if (!hostId || hostState !== 'online') return;
    const id = hostId;
    async function refresh(fresh = false) {
      if (pending) {
        await pending;
        if (!fresh || stopped) return;
      }
      const requestVersion = version;
      const task = (async () => {
        try {
          const result = await api('account/usage', { host: id });
          if (!stopped && requestVersion === version)
            setState({ host: id, data: result, loaded: true });
        } catch {
          if (!stopped && requestVersion === version)
            setState((previous) => ({ ...previous, error: true }));
        }
      })();
      pending = task;
      try {
        await task;
      } finally {
        if (pending === task) pending = undefined;
      }
    }
    refreshRef.current = () => refresh(true);
    void refresh();
    const unsubscribe = events.subscribe((event) => {
      if (event.type === 'resync') void refresh();
      if (
        event.type === 'event' &&
        event.host === id &&
        event.message.method === 'account/rateLimits/updated'
      ) {
        const data = event.message.params?.rateLimits;
        // Other model pools must not replace the default account quota.
        if (data) {
          setState((previous) => {
            if (!previous.data || previous.data.rateLimits.limitId !== data.limitId)
              return previous;
            version++;
            return {
              ...previous,
              host: id,
              data: {
                ...previous.data,
                rateLimits: {
                  ...previous.data.rateLimits,
                  ...data,
                  credits: data.credits ?? previous.data.rateLimits.credits,
                },
              },
              loaded: true,
            };
          });
        }
      }
    });
    const foreground = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', foreground);
    const timer = setInterval(foreground, 60000);
    return () => {
      stopped = true;
      clearInterval(timer);
      unsubscribe();
      window.removeEventListener('focus', foreground);
    };
  }, [hostId, hostState, events]);
  const response = state.host === host?.id ? state.data : undefined;
  const data = response?.rateLimits,
    credits = data?.credits,
    resets = response?.rateLimitResetCredits;
  const balance =
    credits?.balance != null &&
    credits.balance.trim() !== '' &&
    Number.isFinite(Number(credits.balance))
      ? Number(credits.balance).toLocaleString(undefined, { maximumFractionDigits: 2 })
      : credits?.balance;
  const resetOptions = (resets?.credits ?? [])
    .filter((credit) => credit.status === 'available')
    .sort(
      (a, b) =>
        (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) ||
        a.grantedAt - b.grantedAt ||
        a.id.localeCompare(b.id),
    );
  const usableReset = (credit: (typeof resetOptions)[number]) =>
    credit.resetType === 'codexRateLimits' &&
    (credit.expiresAt === null || credit.expiresAt > Date.now() / 1000);
  const selected =
    resetOptions.find((credit) => credit.id === selectedReset && usableReset(credit)) ??
    resetOptions.find(usableReset);
  const expiration = (expiresAt: number | null) =>
    expiresAt === null ? 'No expiration' : `Expires ${new Date(expiresAt * 1000).toLocaleString()}`;
  async function applyReset() {
    if (resetBusy.current || uncertain || !host || !selected || !usableReset(selected)) return;
    if (
      !window.confirm(
        `Use ${selected.title || 'this reset'} now? ${expiration(selected.expiresAt)}. This consumes the selected reset for your account.`,
      )
    )
      return;
    resetBusy.current = true;
    setResetting(true);
    setResetStatus('');
    try {
      const result = await api('account/usage/reset', {
        host: host.id,
        idempotencyKey: crypto.randomUUID(),
        creditId: selected.id,
      });
      const messages: Record<string, string> = {
        reset: 'Usage reset applied.',
        nothingToReset: 'Nothing to reset.',
        noCredit: 'No resets available.',
        alreadyRedeemed: 'This reset was already used.',
      };
      setResetStatus(
        messages[result.outcome] || 'Reset result unavailable. Refresh usage before continuing.',
      );
      if (!messages[result.outcome]) setUncertain(true);
    } catch {
      setUncertain(true);
      setResetStatus(
        'Reset result could not be confirmed. Check usage before attempting another reset.',
      );
    } finally {
      await refreshRef.current();
      resetBusy.current = false;
      setResetting(false);
    }
  }
  const offline = !host || host.state !== 'online';
  const windows = [data?.primary, data?.secondary].flatMap((window, index) =>
    window && Number.isFinite(window.usedPercent) ? [{ window, index }] : [],
  );
  return (
    <section className="sidebarUsage" aria-label="Account usage">
      <div className="usageHeading">
        <strong>Usage</strong>
      </div>
      {windows.map(({ window, index }) => {
        const used = Math.max(0, Math.min(100, window.usedPercent)),
          remaining = 100 - used,
          label = windowLabel(window, index),
          reset = window.resetsAt ? new Date(window.resetsAt * 1000).toLocaleString() : null;
        return (
          <div
            className="usageWindow"
            key={index}
            title={reset ? `Resets ${reset}` : 'Reset time unavailable'}
          >
            <div>
              <span>{label}</span>
              <span>{Math.round(remaining)}% left</span>
            </div>
            <div
              role="progressbar"
              aria-label={`${label} usage remaining`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={remaining}
              aria-valuetext={`${Math.round(remaining)}% remaining out of 100%`}
              className="usageTrack"
              data-high={used >= 90}
            >
              <span style={{ width: `${remaining}%` }} />
            </div>
            {reset && <small>Resets {reset}</small>}
          </div>
        );
      })}
      {response && (
        <div className="usageBalances">
          <div>
            <span>Credits left</span>
            <strong>
              {credits?.unlimited
                ? 'Unlimited'
                : (balance ??
                  (credits?.hasCredits
                    ? 'Available · balance unavailable'
                    : credits?.hasCredits === false
                      ? '0'
                      : 'Unavailable'))}
            </strong>
          </div>
          <div>
            <span>Resets available</span>
            <strong>{resets ? String(resets.availableCount) : 'Unavailable'}</strong>
          </div>
          {resetOptions.length > 0 && (
            <fieldset
              className="usageResetOptions"
              disabled={offline || !!state.error || resetting || uncertain}
            >
              <legend>Choose a reset</legend>
              {resetOptions.map((credit, index) => (
                <label key={credit.id} className="usageResetOption">
                  <input
                    type="radio"
                    name="usage-reset"
                    value={credit.id}
                    checked={selected?.id === credit.id}
                    disabled={!usableReset(credit)}
                    onChange={() => setSelectedReset(credit.id)}
                  />
                  <span>
                    <span>{credit.title || `Reset ${index + 1}`}</span>
                    <small>{expiration(credit.expiresAt)}</small>
                    {credit.description && <small>{credit.description}</small>}
                    {!usableReset(credit) && <small>Unavailable</small>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {resets && Number(resets.availableCount) > resetOptions.length && (
            <small>
              {resetOptions.length
                ? 'Only the resets returned by the account are shown.'
                : 'Reset details unavailable. Check again shortly to choose a reset.'}
            </small>
          )}
          {resets && Number(resets.availableCount) > 0 && (
            <button
              disabled={offline || !!state.error || resetting || uncertain || !selected}
              onClick={() => void applyReset()}
            >
              {resetting ? 'Applying reset…' : 'Use reset'}
            </button>
          )}
          {resetStatus && <small role="status">{resetStatus}</small>}
        </div>
      )}
      {(offline || state.error || !windows.length) && (
        <small className="usageStatus">
          {offline
            ? 'Usage unavailable · offline'
            : state.error
              ? data
                ? 'Last known usage · refresh failed'
                : 'Usage unavailable'
              : state.loaded
                ? 'Usage limits not provided'
                : 'Loading usage…'}
        </small>
      )}
    </section>
  );
}
