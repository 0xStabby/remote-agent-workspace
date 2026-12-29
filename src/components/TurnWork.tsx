import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Turn } from '../lib/types';
import { formatDuration } from './Timing';
import './turn-work.css';
export function TurnWork({
  turn,
  observedStartAt,
  ownerWindow,
  onInspect,
  children,
}: {
  turn: Turn;
  observedStartAt?: number;
  ownerWindow: Window;
  onInspect?: () => void;
  children: React.ReactNode;
}) {
  const active = turn.status === 'inProgress';
  const [choice, setChoice] = useState<boolean | null>(null),
    [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const tick = () =>
      setElapsed(
        observedStartAt != null
          ? Math.max(0, ownerWindow.performance.now() - observedStartAt)
          : turn.startedAt != null
            ? Date.now() - turn.startedAt * 1000
            : null,
      );
    tick();
    const timer = ownerWindow.setInterval(tick, 1000);
    return () => ownerWindow.clearInterval(timer);
  }, [active, observedStartAt, ownerWindow, turn.startedAt]);
  const ms = active
    ? elapsed
    : (turn.durationMs ??
      (turn.startedAt != null && turn.completedAt != null
        ? (turn.completedAt - turn.startedAt) * 1000
        : null));
  const duration =
    ms != null && Number.isFinite(ms) && ms >= 0
      ? formatDuration(Math.floor(ms / 1000) * 1000)
      : null;
  const label = active ? 'Working' : turn.status === 'failed' ? 'Work failed' : 'Worked';
  const open = choice ?? active;
  return (
    <details className="turnWork" open={open}>
      <summary
        onClick={(e) => {
          e.preventDefault();
          onInspect?.();
          setChoice(!open);
        }}
      >
        <span>
          {label}
          {duration ? ' for ' + duration : active ? '…' : ' · details'}
        </span>
        <ChevronRight size={17} aria-hidden="true" />
      </summary>
      <div className="turnWorkContents">{children}</div>
    </details>
  );
}
