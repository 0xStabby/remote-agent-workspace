import React, { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import GithubSlugger from 'github-slugger';
import { BookOpen, History } from 'lucide-react';
import { decode } from '../../lib/api';
import { fileType } from '../../lib/document-files';
import { resolveMember } from '../ArchiveReader';
import DocumentPreview from '../DocumentPreview';
import { short, useRead, type Scope, type Go } from './shared';

type BlobResult = { data: string; mode: string; folder?: boolean };
function Picture({
  scope,
  path,
  alt,
  width,
}: {
  scope: Scope;
  path: string;
  alt: string;
  width?: string | number;
}) {
  const { data, error } = useRead<BlobResult>(scope, 'file', { path });
  if (!data?.data || data.mode === '120000')
    return <span>{error ? 'Missing image · ' + path : alt}</span>;
  return (
    <img
      alt={alt}
      loading="lazy"
      width={width}
      src={'data:' + fileType(path) + ';base64,' + data.data}
    />
  );
}
// Keep Markdown renderers and loaded pictures mounted across workspace updates.
const Readme = React.memo(function Readme({
  scope,
  path,
  go,
  value,
  anchor,
}: {
  scope: Scope;
  path: string;
  go: Go;
  value: string;
  anchor?: string;
}) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const slugger = new GithubSlugger();
    const headings = root.current?.querySelectorAll('h1,h2,h3,h4,h5,h6');
    headings?.forEach((h) => h.setAttribute('data-section', slugger.slug(h.textContent || '')));
    if (anchor)
      Array.from(headings || [])
        .find((h) => h.getAttribute('data-section') === anchor)
        ?.scrollIntoView();
  }, [value, anchor]);
  return (
    <article className="artifactMarkdown repoReadme" ref={root}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          img: ({ src, alt, width }) => {
            const dest = typeof src === 'string' && resolveMember(path, src);
            if (!dest || !fileType(dest.path).startsWith('image/'))
              return <span>{alt || 'External image blocked'}</span>;
            return <Picture scope={scope} path={dest.path} alt={alt || dest.path} width={width} />;
          },
          a: ({ href, children }) => {
            if (href && /^(https?:\/\/|mailto:)/i.test(href))
              return (
                <a href={href} target="_blank" rel="noreferrer">
                  {children}
                </a>
              );
            const dest = href && resolveMember(path, href);
            if (!dest) return <span>{children}</span>;
            return (
              <a
                href={'#' + encodeURIComponent(dest.path)}
                onClick={(e) => {
                  e.preventDefault();
                  if (dest.path === path && dest.anchor) {
                    const h = Array.from(
                      root.current?.querySelectorAll('[data-section]') || [],
                    ).find((h) => h.getAttribute('data-section') === dest.anchor);
                    if (h) {
                      h.scrollIntoView();
                      return;
                    }
                  }
                  go({ page: 'Code', path: dest.path, file: true, anchor: dest.anchor });
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {value}
      </Markdown>
    </article>
  );
});
// Tokenize as text only. Untrusted source never becomes markup.
const token =
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\/\/.*|#.*|\b(?:const|var|let|def|async|await|class|export|import|as|return|function|from|if|elif|for|in|of|else|try|catch|except|throw|raise|type|interface|new|fn|pub|use|case|switch|match|true|false|null|None|True|False|\d+)\b)/g;
function Source({ value, focus }: { value: string; focus?: number }) {
  const selected = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'center' });
  }, [focus]);
  const [max, more] = useState(500);
  const lines = value.split('\n');
  const [start, earlier] = useState(Math.max(0, (focus || 0) - 250));
  return (
    <>
      {start > 0 && (
        <button
          onClick={() => {
            earlier(Math.max(0, start - 500));
            more(max + Math.min(500, start));
          }}
        >
          Show earlier lines
        </button>
      )}
      <pre className="repoSource">
        {lines.slice(start, start + max).map((line, i) => (
          <span
            className="repoLine"
            ref={start + i + 1 === focus ? selected : undefined}
            data-selected={start + i + 1 === focus}
            key={i}
          >
            <i>{start + i + 1}</i>
            {line.length > 4000
              ? line
              : line.split(token).map((v, n) =>
                  n % 2 ? (
                    <span
                      key={n}
                      className={
                        /^(#|\/\/)/.test(v) ? 'comment' : /^['"`]/.test(v) ? 'string' : 'keyword'
                      }
                    >
                      {v}
                    </span>
                  ) : (
                    v
                  ),
                )}
            {'\n'}
          </span>
        ))}
      </pre>
      {max + start < lines.length && (
        <button onClick={() => more(max + 500)}>Show more lines</button>
      )}
    </>
  );
}
export function FileView({
  scope,
  path,
  go,
  inline = false,
  line,
  anchor,
}: {
  scope: Scope;
  path: string;
  go: Go;
  inline?: boolean;
  line?: number;
  anchor?: string;
}) {
  const { data, error } = useRead<BlobResult>(scope, 'file', { path });
  const [source, setSource] = useState(!!line);
  if (!data) return <p role="status">{error || 'Reading ' + path + '…'}</p>;
  if (data.folder)
    return <button onClick={() => go({ page: 'Code', path })}>Open directory</button>;
  const type = data.mode === '120000' ? 'text/plain' : fileType(path);
  const md = type === 'text/markdown';
  const binary = atob(data.data.slice(0, 4096)).includes('\0');
  const plain = ['text/plain', 'application/json', 'text/html'].includes(type);
  return (
    <section className="repoBox">
      <div className="repoBar">
        <BookOpen size={16} />
        <strong>{path.split('/').at(-1)}</strong>
        {data.mode === '120000' && <small>Symbolic link</small>}
        {md && <button onClick={() => setSource(!source)}>{source ? 'Preview' : 'Source'}</button>}
        {!inline && scope.rev && (
          <button onClick={() => go({ page: 'Commits', path })}>
            <History size={14} />
            History
          </button>
        )}
        {!inline && scope.view === 'committed' && !binary && (
          <button onClick={() => go({ page: 'Code', path, file: true, blame: true })}>Blame</button>
        )}
      </div>
      {md && !source ? (
        <Readme scope={scope} go={go} path={path} value={decode(data.data)} anchor={anchor} />
      ) : source || plain ? (
        binary ? (
          <p>Binary file</p>
        ) : (
          <Source value={decode(data.data)} focus={line} />
        )
      ) : (
        <DocumentPreview file={{ path, type, data: data.data }} />
      )}
    </section>
  );
}
export function Blame({
  scope,
  path,
  open,
}: {
  scope: Scope;
  path: string;
  open: (id: string) => void;
}) {
  const { data, error } = useRead<{ lines: { id: string; author: string; text: string }[] }>(
    scope,
    'blame',
    { path },
  );
  if (!data) return <p role="status">{error || 'Loading line history…'}</p>;
  return (
    <pre className="repoSource">
      {data.lines.map((l, i) => (
        <span className="repoLine" key={i}>
          <button onClick={() => open(l.id)}>
            {short(l.id)} {l.author}
          </button>
          <i>{i + 1}</i>
          {l.text}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}
