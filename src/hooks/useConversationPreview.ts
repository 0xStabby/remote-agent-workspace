import { useEffect, useRef, useState } from 'react';
import { api, keyOf } from '../lib/api';
import type { Session } from '../lib/types';
import type { WorkspaceEvents } from '../lib/workspace-events';
export type ConversationPreview = {
  messages: { role: string; text: string }[];
  turnId: string | null;
  turnStatus: string | null;
  operation: string | null;
};
let active = 0;
const queue: (() => void)[] = [];
async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (active >= 3) await new Promise<void>((resolve) => queue.push(resolve));
  active++;
  try {
    return await work();
  } finally {
    active--;
    queue.shift()?.();
  }
}
export function useConversationPreview(session: Session, events: WorkspaceEvents, online: boolean) {
  const ref = useRef<HTMLDivElement>(null),
    [visible, setVisible] = useState(false),
    [preview, setPreview] = useState<ConversationPreview | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [version, setVersion] = useState(0);
  const key = keyOf(session);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { rootMargin: '100px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [key]);
  useEffect(() => {
    setPreview(null);
    setError('');
  }, [key]);
  useEffect(() => {
    if (!visible || !online) return;
    let cancelled = false,
      busy = false,
      timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      if (cancelled || busy || document.visibilityState !== 'visible') return;
      busy = true;
      setLoading(true);
      try {
        const result = await limited(async () =>
          cancelled
            ? null
            : api<ConversationPreview>('sessions/preview', {
                host: session.host,
                threadId: session.id,
              }),
        );
        if (!cancelled && result) {
          setPreview(result);
          setError('');
        }
      } catch {
        if (!cancelled) setError('Preview unavailable. Open the conversation or retry.');
      } finally {
        busy = false;
        if (!cancelled) setLoading(false);
      }
    };
    void read();
    const periodic = setInterval(() => void read(), 15000),
      focus = () => void read();
    window.addEventListener('focus', focus);
    const off = events.subscribe((e) => {
      if (
        e.type === 'resync' ||
        (e.type === 'event' &&
          e.host === session.host &&
          e.message.params?.threadId === session.id &&
          ['turn/started', 'turn/completed', 'item/completed'].includes(e.message.method))
      ) {
        clearTimeout(timer);
        timer = setTimeout(() => void read(), 700);
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearInterval(periodic);
      window.removeEventListener('focus', focus);
      off();
    };
  }, [session.host, session.id, visible, online, events, version]);
  return { ref, preview, error, loading, retry: () => setVersion((v) => v + 1) };
}
