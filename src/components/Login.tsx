import React, { useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { api } from '../lib/api';
export function Login({ setup, onLogin }: { setup: boolean; onLogin: (codes?: string[]) => void }) {
  const [password, setPassword] = useState(''),
    [token, setToken] = useState(''),
    [recovery, setRecovery] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api(
        setup ? 'auth/setup' : recovery ? 'auth/recover' : 'auth/login',
        setup ? { password, token } : recovery ? { password, code: token } : { password },
      );
      onLogin(r.recoveryCodes);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function passkey() {
    setBusy(true);
    try {
      const r = await api('auth/passkey/options', {});
      const response = await startAuthentication({ optionsJSON: r.options });
      await api('auth/passkey/verify', { ticket: r.ticket, response });
      onLogin();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <div className="loginCard">
        <div className="brandMark">
          <img src="/logo.svg" width="52" height="52" alt="" />
          RAW
        </div>
        <p className="eyebrow">REMOTE AGENT WORKSPACE</p>
        <h1>
          Pick up where
          <br />
          you left off.
        </h1>
        <p className="muted">Your agents. Your machines. Anywhere.</p>
        <form onSubmit={submit}>
          <h2>{setup ? 'Set up your workspace' : recovery ? 'Recover access' : 'Welcome back'}</h2>
          {(setup || recovery) && (
            <label>
              {setup ? 'One-time setup token' : 'Recovery code'}
              <input
                autoComplete="off"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
          )}
          <label>
            {setup || recovery ? 'New password (12+ characters)' : 'Password'}
            <input
              autoFocus
              required
              minLength={setup || recovery ? 12 : 1}
              type="password"
              autoComplete={setup || recovery ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy}>
            {setup ? 'Create workspace' : recovery ? 'Reset password' : 'Sign in'}
          </button>
        </form>
        {!setup && (
          <div className="loginActions">
            <button disabled={busy} onClick={passkey}>
              Use a passkey
            </button>
            <button onClick={() => setRecovery(!recovery)}>
              {recovery ? 'Back to sign in' : 'Use a recovery code'}
            </button>
          </div>
        )}
        <small>Private network access · No telemetry</small>
      </div>
    </main>
  );
}
