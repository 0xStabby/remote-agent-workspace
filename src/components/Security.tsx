import React, { useEffect, useState } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
import { api } from '../lib/api';
export function Security({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<any>({ sessions: [], passkeys: [] }),
    [error, setError] = useState('');
  const load = () =>
    api('security')
      .then(setData)
      .catch((e) => setError(String(e)));
  useEffect(() => {
    void load();
  }, []);
  async function passkey() {
    try {
      const r = await api('security/passkeys/options', {});
      const response = await startRegistration({ optionsJSON: r.options });
      await api('security/passkeys/verify', {
        ticket: r.ticket,
        response,
        name: prompt('Name this passkey', 'My device') || 'My device',
      });
      await load();
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <div className="modalBackdrop">
      <section className="modal" role="dialog" aria-label="Security">
        <header>
          <h2>Security</h2>
          <button onClick={onClose}>Close</button>
        </header>
        <p className="muted">Sign in within the last five minutes to change security settings.</p>
        {error && <p className="error">{error}</p>}
        <button onClick={() => void api('auth/logout', {}).then(() => location.reload())}>
          Sign out
        </button>
        <h3>Passkeys</h3>
        {data.passkeys.map((p: any) => (
          <div className="toolbar" key={p.id}>
            <span>{p.name}</span>
            <button
              onClick={() =>
                void api('security/passkeys/remove', { id: p.id })
                  .then(load)
                  .catch((e) => setError(String(e)))
              }
            >
              Remove
            </button>
          </div>
        ))}
        <button className="primary" onClick={passkey}>
          Add a passkey
        </button>
        <h3>Signed-in devices</h3>
        {data.sessions.map((s: any) => (
          <div className="toolbar" key={s.id}>
            <span>
              {s.current ? 'This browser' : 'Browser session'}
              <small>{new Date(s.created).toLocaleString()}</small>
            </span>
            <button
              onClick={() =>
                void api('security/revoke', { id: s.id })
                  .then(load)
                  .catch((e) => setError(String(e)))
              }
            >
              Revoke
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
