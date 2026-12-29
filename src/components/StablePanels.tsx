import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
type Entry = { element: HTMLDivElement; window: Window };
const Context = createContext<
  ((key: string, slot: HTMLDivElement, ownerWindow?: Window) => () => void) | null
>(null);
// Moving a panel's DOM container preserves its React instance, including pending
// sends, image attachments, editor drafts and terminal connections.
export function StablePanels({
  panels,
  children,
}: {
  panels: Map<string, (owner: Window) => React.ReactNode>;
  children: React.ReactNode;
}) {
  const entries = useRef(new Map<string, Entry>()),
    [, redraw] = useState(0);
  const attach = useCallback((key: string, slot: HTMLDivElement, ownerWindow?: Window) => {
    let entry = entries.current.get(key);
    const owner = ownerWindow || slot.ownerDocument.defaultView!;
    if (!entry) {
      const element = slot.ownerDocument.createElement('div');
      element.className = 'stablePanel';
      entry = { element, window: owner };
      entries.current.set(key, entry);
      redraw((v) => v + 1);
    }
    if (entry.window !== owner) {
      entry.window = owner;
      redraw((v) => v + 1);
    }
    slot.appendChild(entry.element);
    return () => {
      if (entry!.element.parentElement === slot) entry!.element.remove();
    };
  }, []);
  useLayoutEffect(() => {
    for (const key of entries.current.keys()) if (!panels.has(key)) entries.current.delete(key);
  }, [panels]);
  return (
    <Context.Provider value={attach}>
      {children}
      {[...entries.current]
        .filter(([key]) => panels.has(key))
        .map(([key, entry]) => createPortal(panels.get(key)!(entry.window), entry.element, key))}
    </Context.Provider>
  );
}
export function PanelSlot({
  id,
  onFocus,
  ownerWindow,
}: {
  id: string;
  onFocus?: () => void;
  ownerWindow?: Window;
}) {
  const ref = useRef<HTMLDivElement>(null),
    attach = useContext(Context)!;
  useLayoutEffect(() => attach(id, ref.current!, ownerWindow), [id, attach, ownerWindow]);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (!onFocus) return;
    el.addEventListener('focusin', onFocus);
    return () => el.removeEventListener('focusin', onFocus);
  }, [onFocus]);
  return <div className="panelSlot" ref={ref} />;
}
