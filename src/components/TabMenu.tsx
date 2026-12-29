import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function TabMenu({
  anchor,
  onClose,
  children,
  viewKey,
}: {
  anchor: HTMLElement;
  viewKey: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [position, setPosition] = useState({ left: 0, top: 0 });
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const menu = ref.current!,
      doc = anchor.ownerDocument,
      win = doc.defaultView!;
    const place = () => {
      const a = anchor.getBoundingClientRect(),
        m = menu.getBoundingClientRect();
      setPosition({
        left: Math.max(8, Math.min(a.right - m.width, win.innerWidth - m.width - 8)),
        top: Math.max(8, Math.min(a.bottom + 5, win.innerHeight - m.height - 8)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    (
      menu.querySelector<HTMLElement>('input') ||
      menu.querySelector<HTMLElement>(':scope > button') ||
      menu.querySelector<HTMLElement>('button')
    )?.focus();
    const outside = (e: PointerEvent) => {
      if (!menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close.current();
        anchor.focus();
      } else if (
        ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) &&
        !(e.target instanceof HTMLInputElement)
      ) {
        const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const index = items.indexOf(doc.activeElement as HTMLButtonElement);
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
        e.preventDefault();
      } else if (e.key === 'Tab') {
        const items = [...menu.querySelectorAll<HTMLElement>('button:not(:disabled),input')];
        if (doc.activeElement === (e.shiftKey ? items[0] : items.at(-1))) close.current();
      }
    };
    doc.addEventListener('pointerdown', outside);
    menu.addEventListener('keydown', key);
    win.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      doc.removeEventListener('pointerdown', outside);
      menu.removeEventListener('keydown', key);
      win.removeEventListener('resize', place);
    };
  }, [anchor, viewKey]);
  return createPortal(
    <div
      ref={ref}
      className="conversationTabMenu"
      role="dialog"
      aria-label="Conversation group"
      style={position}
    >
      {children}
    </div>,
    anchor.ownerDocument.body,
  );
}
