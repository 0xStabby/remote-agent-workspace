import { useLayoutEffect, useRef, useState } from 'react';

// Following is user intent, not a deduction from scroll position: hiding a pane,
// resizing its composer or growing its content can all generate scroll events.
export function useTranscriptFollow(content: unknown, ownerWindow: Window = window) {
  const scroll = useRef<HTMLDivElement>(null),
    body = useRef<HTMLDivElement>(null);
  const following = useRef(true),
    [away, setAway] = useState(false);
  const input = useRef({ until: 0, down: false, dragging: false });
  const pause = () => {
    following.current = false;
    setAway(true);
  };
  const follow = () => {
    input.current.until = 0;
    input.current.dragging = false;
    following.current = true;
    setAway(false);
    const el = scroll.current;
    if (el?.clientHeight) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(() => {
    const el = scroll.current;
    if (following.current && el?.clientHeight) el.scrollTop = el.scrollHeight;
  }, [content]);
  useLayoutEffect(() => {
    const el = scroll.current,
      inner = body.current;
    if (!el || !inner) return;
    let frame = 0,
      touchY = 0;
    const intent = input.current;
    const doc = ownerWindow.document;
    const schedule = () => {
      ownerWindow.cancelAnimationFrame(frame);
      frame = ownerWindow.requestAnimationFrame(() => {
        if (following.current && el.clientHeight) el.scrollTop = el.scrollHeight;
      });
    };
    const arm = (down: boolean) => {
      intent.until = performance.now() + 1200;
      intent.down = down;
    };
    const onScroll = () => {
      if (!el.clientHeight || doc.visibilityState === 'hidden') return;
      if (intent.dragging || performance.now() < intent.until) {
        // A queued layout scroll can arrive before the upward wheel movement.
        // Only a downward gesture or scrollbar drag may resume following.
        if (!intent.down && !intent.dragging) return;
        const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        if (intent.dragging) {
          following.current = bottom;
          setAway(!bottom);
        } else if (bottom) {
          following.current = true;
          setAway(false);
          intent.until = 0;
        } else schedule();
      } else schedule();
    };
    const wheel = (e: WheelEvent) => {
      if (!e.deltaY) return;
      arm(e.deltaY > 0);
      if (e.deltaY < 0) pause();
    };
    const touchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY || 0;
    };
    const touchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY || 0;
      arm(y < touchY);
      if (y > touchY) pause();
      touchY = y;
    };
    const pointerDown = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (e.clientX >= rect.left + el.clientWidth) {
        intent.dragging = true;
        arm(true);
        pause();
      }
    };
    const pointerUp = () => {
      if (intent.dragging) {
        intent.dragging = false;
        arm(true);
      }
    };
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"]'))
        return;
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
        const up = ['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey);
        arm(!up);
        if (up) pause();
      }
    };
    const visible = () => {
      intent.until = 0;
      intent.dragging = false;
      schedule();
    };
    const observer = new (ownerWindow as Window & typeof globalThis).ResizeObserver(schedule);
    observer.observe(el);
    observer.observe(inner);
    el.addEventListener('scroll', onScroll);
    el.addEventListener('wheel', wheel, { passive: true });
    el.addEventListener('touchstart', touchStart, { passive: true });
    el.addEventListener('touchmove', touchMove, { passive: true });
    el.addEventListener('pointerdown', pointerDown);
    el.addEventListener('keydown', key);
    ownerWindow.addEventListener('pointerup', pointerUp);
    ownerWindow.addEventListener('focus', visible);
    doc.addEventListener('visibilitychange', visible);
    schedule();
    return () => {
      ownerWindow.cancelAnimationFrame(frame);
      observer.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('touchstart', touchStart);
      el.removeEventListener('touchmove', touchMove);
      el.removeEventListener('pointerdown', pointerDown);
      el.removeEventListener('keydown', key);
      ownerWindow.removeEventListener('pointerup', pointerUp);
      ownerWindow.removeEventListener('focus', visible);
      doc.removeEventListener('visibilitychange', visible);
    };
  }, [ownerWindow]);
  return { scroll, body, away, pause, follow };
}
