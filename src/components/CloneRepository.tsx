import React, { useRef, useState } from 'react';
import { api } from '../lib/api';
import { cloneFolder, cloneSource } from '../lib/clone';
import type { HostView, Project } from '../lib/types';

export function CloneRepository({
  host,
  allowed,
  start,
}: {
  host: HostView;
  allowed: string[];
  start: (project: Project) => void;
}) {
  const [open, setOpen] = useState(false),
    [url, setUrl] = useState(''),
    [root, setRoot] = useState(host.roots[0]),
    [folder, setFolder] = useState<string>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState<Project>();
  const pending = useRef(false);
  const source = cloneSource(url, allowed);
  const name = folder ?? source?.folder ?? '';
  const valid = source && cloneFolder(name) && host.roots.includes(root);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      setSaved(await api<Project>('projects/clone', { host: host.id, root, url, folder: name }));
      setUrl('');
      setFolder(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the destination before trying again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (!open)
    return (
      <button className="cloneRepository" onClick={() => setOpen(true)}>
        Clone repository
      </button>
    );
  function close() {
    setOpen(false);
    setSaved(undefined);
    setError('');
    setUrl('');
    setFolder(undefined);
  }
  if (saved)
    return (
      <div className="cloneRepository" role="status">
        <strong>Project added</strong>
        <small>{saved.path}</small>
        <footer>
          <button onClick={close}>Done</button>
          <button className="primary" onClick={() => start(saved)}>
            New conversation
          </button>
        </footer>
      </div>
    );
  return (
    <form className="cloneRepository" onSubmit={submit}>
      <strong>Clone to {host.name}</strong>
      <label>
        Repository URL
        <input
          required
          disabled={busy}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={url}
          placeholder={'https://' + allowed[0] + '/owner/repo.git'}
          onChange={(e) => {
            setUrl(e.target.value.trim());
            setError('');
          }}
        />
      </label>
      <small>
        Use HTTPS or Git SSH without tokens. SSH uses the machine’s keys and verified hosts.
      </small>
      <small>
        {url && !source ? 'Check the URL and host. ' : ''}Allowed hosts · {allowed.join(', ')}
      </small>
      {host.roots.length > 1 && (
        <label>
          Project root
          <select disabled={busy} value={root} onChange={(e) => setRoot(e.target.value)}>
            {host.roots.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
      )}
      <label>
        New folder
        <input
          required
          disabled={busy}
          maxLength={100}
          autoCapitalize="none"
          value={name}
          onChange={(e) => {
            setFolder(e.target.value);
            setError('');
          }}
        />
      </label>
      <small>
        {name && !cloneFolder(name)
          ? 'Start with a letter, number or underscore. Dots and hyphens are also allowed.'
          : root.replace(/\/+$/, '') + '/' + name}
      </small>
      {error && <p role="alert">{error}</p>}
      {busy && (
        <small role="status">
          Cloning on {host.name}. Closing Machines won’t cancel the clone.
        </small>
      )}
      <footer>
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="primary" disabled={busy || !valid}>
          {busy ? 'Cloning…' : 'Clone and add'}
        </button>
      </footer>
    </form>
  );
}
