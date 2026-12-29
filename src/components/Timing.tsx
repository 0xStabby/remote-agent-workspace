import React from 'react';

export function formatDuration(ms: number) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${Number((ms / 1000).toFixed(1))}s`;
  const seconds = Math.floor(ms / 1000),
    minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m ${seconds % 60}s`;
}
export function Timing({
  timestamp,
  durationMs,
  label,
}: {
  timestamp?: number | null;
  durationMs?: number | null;
  label?: string;
}) {
  const date =
    typeof timestamp === 'number' && Number.isFinite(timestamp) ? new Date(timestamp * 1000) : null;
  const validDate = date && !Number.isNaN(date.getTime()) ? date : null;
  const duration =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? formatDuration(durationMs)
      : null;
  if (!validDate && !duration) return null;
  return (
    <span className="conversationTiming">
      {validDate && (
        <time
          dateTime={validDate.toISOString()}
          title={validDate.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' })}
        >
          {label && `${label} `}
          {validDate.toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            second: '2-digit',
          })}
        </time>
      )}
      {validDate && duration && <span aria-hidden="true"> · </span>}
      {duration && <span title="Recorded duration">Took {duration}</span>}
    </span>
  );
}
