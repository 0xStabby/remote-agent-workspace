import React, { useEffect, useState } from 'react';
import { Folder, ArrowUp } from 'lucide-react';
import { api } from '../lib/api';
import { Select } from './Select';

export function DirectoryPicker({
  host,
  roots,
  value,
  onChange,
}: {
  host: string;
  roots: string[];
  value: string;
  onChange: (path: string) => void;
}) {
  const [entries, setEntries] = useState<string[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setEntries([]);
    const timer = setTimeout(() => {
      void api<{ entries: { name: string }[] }>('projects/directories', { host, path: value })
        .then((result) => {
          if (active) setEntries(result.entries.map((e) => e.name));
        })
        .catch((e) => {
          if (active) setError(String(e.message || e));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [host, value, retry]);
  const path = value.replace(/\/+$/, '') || '/',
    root = roots
      .filter((r) => path === r || path.startsWith(r.replace(/\/$/, '') + '/'))
      .sort((a, b) => b.length - a.length)[0];
  const parent = path.slice(0, path.lastIndexOf('/')) || '/';
  return (
    <div className="directoryPicker">
      <label>
        Directory on the VM
        <input required value={value} onChange={(e) => onChange(e.target.value)} />
      </label>
      <div className="directoryToolbar">
        <button type="button" disabled={!root || path === root} onClick={() => onChange(parent)}>
          <ArrowUp size={15} />
          Up
        </button>
        {roots.length > 1 && (
          <Select
            aria-label="Project root"
            value={root || ''}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="" disabled>
              Choose a root
            </option>
            {roots.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        )}
        <button type="button" onClick={() => setRetry((n) => n + 1)}>
          Refresh
        </button>
      </div>
      <div className="directoryList" aria-label="Folders" aria-busy={loading}>
        {loading ? (
          <p role="status">Loading folders…</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : entries.length ? (
          entries.map((name) => (
            <button
              type="button"
              key={name}
              onClick={() => onChange((path === '/' ? '' : path) + '/' + name)}
            >
              <Folder size={17} />
              <span>{name}</span>
            </button>
          ))
        ) : (
          <p>No subfolders. You can select this directory.</p>
        )}
      </div>
      <small className="muted">Open a folder to select it, or enter a path above.</small>
    </div>
  );
}
