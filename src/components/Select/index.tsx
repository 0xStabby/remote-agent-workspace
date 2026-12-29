import React, {
  Children,
  Fragment,
  isValidElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import './style.css';

type Option = { value: string; label: string; disabled: boolean; group?: string };
type Props = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'multiple' | 'size'>;
function text(nodes: React.ReactNode): string {
  return Children.toArray(nodes)
    .map((node) =>
      isValidElement<{ children?: React.ReactNode }>(node)
        ? text(node.props.children)
        : String(node),
    )
    .join('');
}
function optionsFrom(children: React.ReactNode, group?: string, disabled = false): Option[] {
  const result: Option[] = [];
  Children.forEach(children, (node) => {
    if (
      !isValidElement<{
        children?: React.ReactNode;
        value?: string | number;
        label?: string;
        disabled?: boolean;
      }>(node)
    )
      return;
    if (node.type === Fragment) result.push(...optionsFrom(node.props.children, group, disabled));
    if (node.type === 'optgroup')
      result.push(
        ...optionsFrom(node.props.children, node.props.label, disabled || !!node.props.disabled),
      );
    if (node.type === 'option') {
      const label = node.props.label ?? text(node.props.children);
      result.push({
        value: String(node.props.value ?? text(node.props.children)),
        label,
        disabled: disabled || !!node.props.disabled,
        group,
      });
    }
  });
  return result;
}

// Native select retains form participation and genuine React change events.
// The visible combobox/listbox owns interaction and is portaled into its window.
export function Select({
  children,
  className = '',
  value,
  defaultValue,
  onChange,
  disabled,
  id,
  style,
  ...props
}: Props) {
  const uid = useId(),
    triggerId = id || 'select-' + uid,
    listId = triggerId + '-list';
  const trigger = useRef<HTMLButtonElement>(null),
    native = useRef<HTMLSelectElement>(null),
    menu = useRef<HTMLDivElement>(null);
  const [local, setLocal] = useState(String(defaultValue ?? '')),
    [open, setOpen] = useState(false),
    [highlight, setHighlight] = useState(-1);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 240, maxHeight: 320 }),
    [doc, setDoc] = useState<Document | null>(null);
  const typeahead = useRef({ text: '', at: 0 }),
    options = optionsFrom(children);
  const selectedValue = String(
      value ?? (defaultValue === undefined && !local ? (options[0]?.value ?? '') : local),
    ),
    selected = options.findIndex((o) => o.value === selectedValue);
  const unavailable = disabled || !options.length;
  function show(last = false) {
    if (unavailable) return;
    const document = trigger.current!.ownerDocument;
    setDoc(document);
    setHighlight(
      selected >= 0 && !options[selected].disabled
        ? selected
        : last
          ? options.findLastIndex((o) => !o.disabled)
          : options.findIndex((o) => !o.disabled),
    );
    typeahead.current = { text: '', at: 0 };
    setOpen(true);
  }
  function close(focus = false) {
    setOpen(false);
    if (focus) trigger.current?.focus();
  }
  function choose(index: number) {
    const option = options[index];
    if (!option || option.disabled) return;
    close(true);
    if (option.value === selectedValue) return;
    const el = native.current!;
    el.value = option.value;
    el.dispatchEvent(
      new (el.ownerDocument.defaultView as Window & typeof globalThis).Event('change', {
        bubbles: true,
      }),
    );
  }
  function move(direction: number) {
    let index = highlight;
    for (let i = 0; i < options.length; i++) {
      index = (index + direction + options.length) % options.length;
      if (!options[index].disabled) {
        setHighlight(index);
        break;
      }
    }
  }
  function key(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        close();
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        if (open) choose(highlight);
        else show();
        return;
      }
      if (!open) {
        show(e.key === 'ArrowUp' || e.key === 'End');
        if (e.key === 'Home' || e.key === 'End')
          setHighlight(
            e.key === 'Home'
              ? options.findIndex((o) => !o.disabled)
              : options.findLastIndex((o) => !o.disabled),
          );
        return;
      }
      if (e.key === 'Home' || e.key === 'End')
        setHighlight(
          e.key === 'Home'
            ? options.findIndex((o) => !o.disabled)
            : options.findLastIndex((o) => !o.disabled),
        );
      else move(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Tab') {
      close();
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!open) show();
      const now = Date.now(),
        previous = typeahead.current;
      const query = now - previous.at < 650 ? previous.text + e.key : e.key;
      typeahead.current = { text: query, at: now };
      const search = [...options.keys()].map(
        (_, i) => (Math.max(highlight, 0) + 1 + i) % options.length,
      );
      let match = search.find(
        (i) =>
          !options[i].disabled &&
          options[i].label.toLocaleLowerCase().startsWith(query.toLocaleLowerCase()),
      );
      if (match === undefined && new Set(query.toLocaleLowerCase()).size === 1)
        match = search.find(
          (i) =>
            !options[i].disabled &&
            options[i].label.toLocaleLowerCase().startsWith(e.key.toLocaleLowerCase()),
        );
      if (match !== undefined) setHighlight(match);
    }
  }
  useLayoutEffect(() => {
    if (!open || !doc) return;
    if (unavailable) {
      close();
      return;
    }
    const win = doc.defaultView!;
    function place() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect?.width || !rect.height) {
        close();
        return;
      }
      const viewport = win.visualViewport,
        leftEdge = viewport?.offsetLeft || 0,
        topEdge = viewport?.offsetTop || 0,
        width = viewport?.width || win.innerWidth,
        height = viewport?.height || win.innerHeight;
      const below = topEdge + height - rect.bottom - 12,
        above = rect.top - topEdge - 12,
        up = below < Math.min(260, options.length * 36 + 10) && above > below;
      const maxHeight = Math.max(50, Math.min(320, up ? above : below)),
        menuWidth = Math.min(Math.max(rect.width, 240), width - 16),
        actualHeight = Math.min(menu.current?.scrollHeight || 320, maxHeight);
      setPosition({
        left: Math.max(leftEdge + 8, Math.min(rect.left, leftEdge + width - menuWidth - 8)),
        top: up ? Math.max(topEdge + 8, rect.top - actualHeight - 6) : rect.bottom + 6,
        width: menuWidth,
        maxHeight,
      });
    }
    const outside = (e: Event) => {
      const node = e.target as Node;
      if (!trigger.current?.contains(node) && !menu.current?.contains(node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    place();
    const observer = new (win as Window & typeof globalThis).ResizeObserver(place);
    observer.observe(trigger.current!);
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside);
    doc.addEventListener('keydown', escape, true);
    doc.addEventListener('scroll', place, true);
    win.addEventListener('resize', place);
    win.visualViewport?.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside);
      doc.removeEventListener('keydown', escape, true);
      doc.removeEventListener('scroll', place, true);
      win.removeEventListener('resize', place);
      win.visualViewport?.removeEventListener('resize', place);
    };
  }, [open, doc, unavailable, children, options.length]);
  useLayoutEffect(() => {
    if (open)
      menu.current
        ?.querySelector<HTMLElement>('[data-highlighted="true"]')
        ?.scrollIntoView({ block: 'nearest' });
  }, [open, highlight]);
  return (
    <div className={'customSelect ' + className} style={style}>
      <button
        ref={trigger}
        id={triggerId}
        type="button"
        role="combobox"
        className="selectTrigger"
        disabled={unavailable}
        aria-label={props['aria-label']}
        aria-labelledby={props['aria-labelledby']}
        aria-describedby={props['aria-describedby']}
        aria-required={props.required || undefined}
        aria-invalid={props['aria-invalid']}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-haspopup="listbox"
        aria-activedescendant={open && highlight >= 0 ? listId + '-' + highlight : undefined}
        data-value={selectedValue}
        title={props.title || options[selected]?.label}
        onKeyDown={key}
        onClick={() => (open ? close() : show())}
      >
        <span>{options[selected]?.label || 'Choose an option'}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <select
        {...props}
        ref={native}
        id={triggerId + '-native'}
        className="selectNative"
        aria-hidden="true"
        aria-label={undefined}
        aria-labelledby={undefined}
        tabIndex={-1}
        disabled={disabled}
        value={selectedValue}
        onChange={(e) => {
          setLocal(e.target.value);
          onChange?.(e);
        }}
        onInvalid={(e) => {
          e.preventDefault();
          trigger.current?.focus();
          show();
        }}
      >
        {children}
      </select>
      {open &&
        doc &&
        createPortal(
          <div
            ref={menu}
            id={listId}
            role="listbox"
            aria-label={props['aria-label'] || 'Options'}
            className="selectMenu"
            style={position}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.pointerType === 'mouse') e.preventDefault();
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {options.map((option, index) => (
              <Fragment key={option.value + '-' + index}>
                {option.group && option.group !== options[index - 1]?.group && (
                  <div className="selectGroup">{option.group}</div>
                )}
                <div
                  id={listId + '-' + index}
                  role="option"
                  aria-selected={index === selected}
                  aria-disabled={option.disabled || undefined}
                  data-value={option.value}
                  data-highlighted={index === highlight}
                  className="selectOption"
                  onPointerMove={(e) => {
                    if (e.pointerType === 'mouse' && !option.disabled) setHighlight(index);
                  }}
                  onClick={() => choose(index)}
                >
                  <span>{option.label}</span>
                  {index === selected && <Check size={15} aria-hidden="true" />}
                </div>
              </Fragment>
            ))}
          </div>,
          doc.body,
        )}
    </div>
  );
}
