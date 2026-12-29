import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { z } from 'zod';
import type { reading } from '../../server/resources';
type Sample = z.infer<typeof reading> & { at: number };
function bytes(n: number) {
  return n < 1024 ** 3 ? Math.round(n / 1024 ** 2) + ' MiB' : (n / 1024 ** 3).toFixed(1) + ' GiB';
}
function age(seconds: number) {
  return (
    (seconds >= 86400 ? Math.floor(seconds / 86400) + 'd ' : '') +
    Math.floor((seconds % 86400) / 3600) +
    'h ' +
    Math.floor((seconds % 3600) / 60) +
    'm'
  );
}
function Gauge({ label, value, text }: { label: string; value: number; text: string }) {
  return (
    <div className="resourceGauge">
      <span>{label}</span>
      <span>{text}</span>
      <meter aria-label={label} min={0} max={100} value={value} />
    </div>
  );
}
export function HostResources({ host }: { host: string }) {
  const [open, setOpen] = useState(false),
    [history, setHistory] = useState<Sample[]>([]),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let ended = false,
      pending = false;
    async function refresh() {
      if (ended || pending || document.hidden) return;
      pending = true;
      try {
        const data = await api<Sample>('machines/resources', { host });
        if (ended) return;
        setHistory((old) => (old.at(-1)?.at === data.at ? old : [...old.slice(-39), data]));
        setFailed(false);
      } catch {
        if (!ended) setFailed(true);
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ended = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [open, host]);
  const last = history.at(-1);
  return (
    <details
      className="hostResources"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) {
          setHistory([]);
          setFailed(false);
        }
      }}
    >
      <summary>Resources</summary>
      {open && (
        <>
          {failed && (
            <small role="status">
              Sample unavailable. {last ? 'Showing the last reading. ' : ''}Retrying while open.
            </small>
          )}
          {!last && !failed && <small>Reading host resources…</small>}
          {last && (
            <>
              <small>
                {last.os} · {last.cpus} logical CPUs · Up {age(last.uptime)}
              </small>
              {last.cpu === null ? (
                <small>CPU usage unavailable</small>
              ) : (
                <Gauge label="CPU" value={last.cpu} text={last.cpu + '%'} />
              )}
              {(['memory', 'swap', 'disk'] as const).map((k) => {
                const { total, available } = last[k];
                return (
                  total > 0 && (
                    <Gauge
                      key={k}
                      label={{ memory: 'RAM', disk: 'Disk', swap: 'Swap' }[k]}
                      value={100 * (1 - available / total)}
                      text={bytes(available) + ' free of ' + bytes(total)}
                    />
                  )
                );
              })}
              {history.length > 1 && (
                <div
                  className="resourceTrend"
                  role="img"
                  aria-label="CPU usage over recent samples"
                >
                  {history.map((s) => (
                    <span
                      key={s.at}
                      title={
                        new Date(s.at).toLocaleTimeString() +
                        ' · ' +
                        (s.cpu === null ? 'Unavailable' : s.cpu + '%')
                      }
                      style={{ height: s.cpu === null ? 0 : Math.max(2, s.cpu) + '%' }}
                    />
                  ))}
                </div>
              )}
              <small>
                {history.length > 1 ? 'CPU trend · ' : ''}Sampled{' '}
                {new Date(last.at).toLocaleTimeString()} · Every 15 s while visible
              </small>
              <small>
                Disk shows the first project root’s filesystem. RAM uses available memory.
              </small>
            </>
          )}
        </>
      )}
    </details>
  );
}
