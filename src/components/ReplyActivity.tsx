import { ChevronRight } from 'lucide-react';
import { progressSummary } from '../lib/reply-activity';
import './reply-activity.css';
import React, { useEffect, useState } from 'react';
import type { Pending, Turn } from '../lib/types';
import { replyActivity } from '../lib/reply-activity';
function duration(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  return n < 60
    ? n + 's'
    : n < 3600
      ? Math.floor(n / 60) + 'm ' + (n % 60) + 's'
      : Math.floor(n / 3600) + 'h ' + Math.floor((n % 3600) / 60) + 'm ' + (n % 60) + 's';
}
export function ReplyActivity({
  agent = 'Codex',
  turn,
  observedStartAt,
  pending,
  loading,
  connected,
  requests,
  flags,
  lastActivity,
  checkedAt,
  ownerWindow,
}: {
  agent?: string;
  turn?: Turn;
  observedStartAt?: number;
  pending: string | null;
  loading: boolean;
  connected: boolean;
  requests: Pending[];
  flags: string[];
  lastActivity: number;
  checkedAt: number;
  ownerWindow: Window;
}) {
  const [openedAt] = useState(Date.now),
    [now, setNow] = useState(Date.now),
    [monotonicNow, setMonotonicNow] = useState(() => ownerWindow.performance.now());
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
      setMonotonicNow(ownerWindow.performance.now());
    };
    tick();
    const timer = ownerWindow.setInterval(tick, 1000);
    ownerWindow.addEventListener('focus', tick);
    return () => {
      ownerWindow.clearInterval(timer);
      ownerWindow.removeEventListener('focus', tick);
    };
  }, [ownerWindow]);
  const activity = replyActivity(turn, requests, flags, agent),
    quiet = Math.max(0, (now - lastActivity) / 1000);
  const title = !connected
    ? 'Reconnecting…'
    : pending === 'interrupt'
      ? 'Stopping…'
      : pending === 'send'
        ? 'Sending message…'
        : pending === 'steer'
          ? 'Sending your update…'
          : loading
            ? 'Loading conversation…'
            : ['Preparing reply', 'Working'].includes(activity.title)
              ? 'Thinking'
              : activity.title;
  const detail = !connected
    ? 'Connection lost. Status will refresh when reconnected.'
    : pending || loading
      ? ''
      : turn?.items.at(-1)?.type === 'reasoning'
        ? progressSummary(turn.items.at(-1)) || activity.detail
        : turn?.items.at(-1)?.type === 'agentMessage'
          ? `${agent} is working on this reply.`
          : activity.detail;
  const elapsed =
    (observedStartAt != null
      ? monotonicNow - observedStartAt
      : now - (turn?.startedAt ? turn.startedAt * 1000 : openedAt)) / 1000;
  const animated = connected && !activity.waiting && pending !== 'interrupt';
  return (
    <details
      className={'inlineActivity' + (activity.waiting ? ' needsInput' : '')}
      data-testid="reply-activity"
    >
      <summary>
        <span
          className={animated ? 'activityLabel isLoading' : 'activityLabel'}
          role="status"
          aria-live="polite"
        >
          {title}
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </summary>
      <div className="inlineActivityBody">
        <p className="inlineActivityTime">
          Working for <span aria-label="Elapsed time">{duration(elapsed)}</span>
        </p>
        {detail && <p className="inlineActivityDetail">{detail}</p>}
        {turn && connected && !activity.waiting && (
          <p className="inlineActivityFreshness">
            {quiet >= 30
              ? 'No new activity for ' + duration(quiet)
              : 'Last activity ' + duration(quiet) + ' ago'}{' '}
            ·{' '}
            {checkedAt
              ? 'Status checked ' + duration((now - checkedAt) / 1000) + ' ago'
              : 'Checking status…'}
          </p>
        )}
      </div>
    </details>
  );
}
