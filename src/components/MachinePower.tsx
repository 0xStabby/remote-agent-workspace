import React, { useState } from 'react';
import { api } from '../lib/api';
import type { MachineRequest } from '../lib/machines';
type Power = NonNullable<MachineRequest['power']>;
const names = { start: 'Start', stop: 'Stop', restart: 'Restart' };
export function MachinePower({
  power,
  reload,
  offline,
}: {
  power: Power;
  reload: () => Promise<void>;
  offline: boolean;
}) {
  const [choice, select] = useState<Power['actions'][number]>(),
    [when, setWhen] = useState(''),
    [later, setLater] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [sent, setSent] = useState(false);
  const stopAt =
    choice === 'stop' && power.scheduling && later ? new Date(when).getTime() : undefined;
  const invalid =
    stopAt !== undefined &&
    (!Number.isFinite(stopAt) ||
      stopAt < Date.now() + 60000 ||
      stopAt > Date.now() + 30 * 86400000);
  async function submit() {
    if (!choice || busy || offline || invalid) return;
    setBusy(true);
    try {
      await api('machines/power', {
        id: power.id,
        instance: power.instance,
        revision: power.revision,
        action: choice,
        stopAt,
      });
      setSent(true);
    } catch {
      setError(true);
    } finally {
      await reload();
      setBusy(false);
    }
  }
  return (
    <div className="machinePower">
      <small>
        RAW-managed · Last observed {power.state} · {new Date(power.checked).toLocaleString()}
      </small>
      {power.phase === 'scheduled' && power.stopAt ? (
        <small role="status">
          Shutdown scheduled for {new Date(power.stopAt).toLocaleString()}.{' '}
          {Date.now() >= power.stopAt + 300000
            ? 'Window elapsed. Check the manager before rescheduling.'
            : 'Save work before then. Cancel through the manager.'}
        </small>
      ) : power.phase === 'missed' || power.phase === 'cancelled' ? (
        <small role="status">
          Shutdown {power.phase}. Verify the guest and refresh power controls through the manager.
        </small>
      ) : power.phase === 'check' ? (
        <small role="status">
          Check the {power.last} result with the manager before another action.
        </small>
      ) : power.queued || sent ? (
        <small role="status">Power request awaiting manager review</small>
      ) : error ? (
        <small role="alert">Could not verify submission. Check the manager before retrying.</small>
      ) : choice ? (
        <>
          <strong>
            {names[choice]} {power.name}?
          </strong>
          <small>
            {choice === 'start'
              ? 'The guest will use host resources.'
              : 'Save your work first. This interrupts active sessions.'}{' '}
            {power.provider === 'vultr' && 'Cloud charges may continue while stopped.'} An operator
            must approve this request.
          </small>
          {choice === 'stop' && power.scheduling && (
            <>
              <label>
                Stop guest
                <select
                  disabled={busy}
                  value={later ? 'later' : 'now'}
                  onChange={(e) => setLater(e.target.value === 'later')}
                >
                  <option value="now">On approval</option>
                  <option value="later">At a scheduled time</option>
                </select>
              </label>
              {later && (
                <>
                  <label>
                    Shutdown time (local)
                    <input
                      type="datetime-local"
                      disabled={busy}
                      value={when}
                      onChange={(e) => setWhen(e.target.value)}
                    />
                  </label>
                  <small>
                    {invalid
                      ? 'Choose a time between one minute and 30 days from now.'
                      : 'Shutdown window starts at ' +
                        new Date(stopAt!).toUTCString() +
                        ' and lasts five minutes.'}
                  </small>
                </>
              )}
            </>
          )}
          <div>
            <button disabled={busy} onClick={() => select(undefined)}>
              Cancel
            </button>
            <button disabled={busy || offline || invalid} onClick={submit}>
              {busy ? 'Sending…' : stopAt !== undefined ? 'Request schedule' : 'Request ' + choice}
            </button>
          </div>
        </>
      ) : (
        <>
          {power.phase === 'declined' && <small>Previous request declined or unsuccessful</small>}
          {power.phase === 'confirmed' && (
            <small>Operator confirmed the previous {power.last}.</small>
          )}
          {power.actions.length === 0 ? (
            <small>Check available capacity with the manager.</small>
          ) : (
            <div>
              {power.actions.map((action) => (
                <button
                  disabled={offline}
                  key={action}
                  onClick={() => {
                    setWhen('');
                    setLater(false);
                    select(action);
                  }}
                >
                  {names[action]}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
