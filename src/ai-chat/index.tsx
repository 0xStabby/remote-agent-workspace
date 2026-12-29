import React, { useState } from 'react';
import { flushSync } from 'react-dom';
import { Terminal, ChevronRight } from 'lucide-react';
import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from './CodeBlock';
export { useTranscriptFollow } from './useTranscriptFollow';

function MarkdownCodeBlock({
  node,
  ...props
}: React.ComponentPropsWithoutRef<'pre'> & { node?: unknown }) {
  return <CodeBlock {...props} />;
}
const defaults: Components = {
  pre: MarkdownCodeBlock,
  img: ({ alt }) => alt || null,
  a: ({ children, href }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a target="_blank" rel="noreferrer" href={href}>
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
};
export function ChatMarkdown({ children, components, remarkPlugins, ...rest }: Options) {
  return (
    <Markdown
      {...rest}
      components={{ ...defaults, ...components }}
      remarkPlugins={[remarkGfm, ...(remarkPlugins ?? [])]}
    >
      {children}
    </Markdown>
  );
}

export function Message({
  user,
  role,
  timing,
  children,
}: {
  user: boolean;
  role?: React.ReactNode;
  timing?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <article className={'message ' + (user ? 'user' : 'agent')}>
      {role && (
        <div className="messageRole">
          <span>{role}</span>
          {timing}
        </div>
      )}
      {children}
    </article>
  );
}

export function Transcript<T>({
  items,
  renderItem,
  itemKey,
  onShowEarlier,
  groupWork,
}: {
  items: T[];
  renderItem: (item: T) => React.ReactNode;
  itemKey: (item: T) => string;
  onShowEarlier?: (() => void) | undefined;
  groupWork?: {
    key: (item: T) => string | undefined;
    wrap: (item: T, content: React.ReactNode) => React.ReactNode;
  };
}) {
  const [windowSize, setWindowSize] = useState(60);
  const sections: { key: string; work: string | undefined; first: T; nodes: React.ReactNode[] }[] =
    [];
  for (const item of items.slice(-windowSize)) {
    const work = groupWork?.key(item);
    const previous = sections.at(-1);
    const node = renderItem(item);
    if (work && previous?.work === work) previous.nodes.push(node);
    else sections.push({ key: itemKey(item), work, first: item, nodes: [node] });
  }
  return (
    <>
      {items.length > windowSize && (
        <button
          type="button"
          onClick={() => {
            onShowEarlier?.();
            setWindowSize((v) => v + 60);
          }}
        >
          Show {Math.min(60, items.length - windowSize)} earlier items
        </button>
      )}
      {sections.map((s) => (
        <React.Fragment key={s.key}>
          {s.work && groupWork ? groupWork.wrap(s.first, s.nodes) : s.nodes}
        </React.Fragment>
      ))}
    </>
  );
}

export function Activity({
  label,
  children,
  onInspect,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  onInspect?: (() => void) | undefined;
}) {
  return (
    <details className="transcriptActivity">
      <summary onClick={() => onInspect?.()}>
        <Terminal size={16} aria-hidden="true" />
        <span>{label}</span>
        <ChevronRight className="toolChevron" size={16} aria-hidden="true" />
      </summary>
      <div className="transcriptActivityContents">{children}</div>
    </details>
  );
}

type ComposerProps = Omit<React.ComponentPropsWithRef<'textarea'>, 'onChange' | 'value'> & {
  value: string;
  onText: (text: string) => void;
  onSend: () => void;
  ownerWindow?: Window;
  before?: React.ReactNode;
  children: React.ReactNode;
};
export function Composer({
  value,
  onText,
  onSend,
  ownerWindow = window,
  before,
  children,
  ...field
}: ComposerProps) {
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      {before}
      <textarea
        enterKeyHint="enter"
        {...field}
        value={value}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'j') {
            e.preventDefault();
            const el = e.currentTarget,
              start = el.selectionStart,
              end = el.selectionEnd;
            flushSync(() => onText(value.slice(0, start) + '\n' + value.slice(end)));
            el.setSelectionRange(start + 1, start + 1);
          } else if (
            e.key === 'Enter' &&
            !e.shiftKey &&
            !ownerWindow.matchMedia('(max-width:700px), (pointer:coarse)').matches
          ) {
            e.preventDefault();
            if (!e.repeat) e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {children}
    </form>
  );
}
