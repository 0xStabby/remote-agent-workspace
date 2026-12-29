import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import GithubSlugger from 'github-slugger';
import { base64, fileType, zipFile } from '../lib/document-files';
import DocumentPreview from './DocumentPreview';

type Target = { path: string; anchor?: string };
export function resolveMember(from: string, url: string): Target | undefined {
  try {
    const [raw, ...hash] = url.split('#');
    const name = decodeURIComponent(raw.split('?')[0]);
    if (/^(?:\/|[a-z][\w+.-]*:)|[\\\0]/i.test(name)) return;
    const parts = from.split('/');
    if (name) {
      parts.pop();
      for (const part of name.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
          if (!parts.length) return;
        } else parts.push(part);
        if (part === '..') parts.pop();
      }
    }
    return { path: parts.join('/'), anchor: decodeURIComponent(hash.join('#')) };
  } catch {
    return;
  }
}

type Folder = { folders: Map<string, Folder>; files: string[] };
function folder(): Folder {
  return { folders: new Map(), files: [] };
}
function tree(names: string[]) {
  const root = folder();
  for (const path of names) {
    const parts = path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.folders.has(part)) node.folders.set(part, folder());
      node = node.folders.get(part)!;
    }
    node.files.push(path);
  }
  return root;
}
function Files({
  node,
  active,
  open,
  prefix = '',
}: {
  node: Folder;
  active: string;
  open: (path: string) => void;
  prefix?: string;
}) {
  return (
    <>
      {node.files.map((path) => (
        <button
          key={path}
          title={path}
          aria-current={active === path ? 'page' : undefined}
          onClick={() => open(path)}
        >
          {path.split('/').at(-1)}
        </button>
      ))}
      {[...node.folders].map(([name, child]) => {
        const dir = prefix + name + '/';
        return (
          <details key={dir} open={active.startsWith(dir) || undefined}>
            <summary>{name}/</summary>
            <Files node={child} prefix={dir} active={active} open={open} />
          </details>
        );
      })}
    </>
  );
}

function Member({
  bytes,
  path,
  names,
  go,
}: {
  bytes: Uint8Array;
  path: string;
  names: Set<string>;
  go: (target: Target) => void;
}) {
  const result = useMemo(() => {
    try {
      return { data: zipFile(bytes, path) };
    } catch (error) {
      return { error: String(error) };
    }
  }, [bytes, path]);
  if (!result.data) return <p role="alert">{result.error}</p>;
  const type = fileType(path);
  if (type !== 'text/markdown')
    return <DocumentPreview file={{ path, type, data: base64(result.data) }} />;
  // Only archive members can supply images. Never request a host file or remote URL.
  const cache = new Map<string, string>();
  function image(src: string) {
    const member = resolveMember(path, src)?.path;
    if (!member || !names.has(member) || !fileType(member).startsWith('image/')) return;
    try {
      if (!cache.has(member))
        cache.set(member, 'data:' + fileType(member) + ';base64,' + base64(zipFile(bytes, member)));
      return cache.get(member);
    } catch {
      return;
    }
  }
  return (
    <article className="artifactMarkdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          img: ({ src, alt, width }) => {
            const url = typeof src === 'string' && image(src);
            return url ? (
              <img src={url} alt={alt || ''} width={width} />
            ) : (
              <span className="missingMember">Image unavailable · {alt || src}</span>
            );
          },
          a: ({ href, children }) => {
            if (href && /^(https?:\/\/|mailto:)/i.test(href))
              return (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              );
            const dest = href ? resolveMember(path, href) : undefined;
            if (!dest || !names.has(dest.path))
              return <span title="Not included in this archive">{children}</span>;
            return (
              <a
                href={'#' + encodeURIComponent(dest.path)}
                onClick={(e) => {
                  e.preventDefault();
                  go(dest);
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {new TextDecoder().decode(result.data)}
      </Markdown>
    </article>
  );
}

export default function ArchiveReader({ bytes, paths }: { bytes: Uint8Array; paths: string[] }) {
  const names = useMemo(() => new Set(paths), [paths]);
  const docs = useMemo(
    () =>
      [...names]
        .filter((p) => fileType(p) === 'text/markdown')
        .sort((a, b) => {
          const rank = (p: string) =>
            /(^|\/)readme\.md$/i.test(p) ? p.split('/').length : Infinity;
          return rank(a) - rank(b) || a.localeCompare(b);
        }),
    [names],
  );
  const root = useMemo(
    () => tree([...docs, ...[...names].filter((n) => !docs.includes(n)).sort()]),
    [names, docs],
  );
  const [current, setCurrent] = useState<Target>({ path: docs[0] });
  const [visible, show] = useState(() => !matchMedia('(max-width: 760px)').matches);
  const reader = useRef<HTMLDivElement>(null);
  const index = docs.indexOf(current.path);
  function go(target: Target) {
    setCurrent(target);
    if (matchMedia('(max-width: 760px)').matches) show(false);
  }
  useLayoutEffect(() => {
    const panel = reader.current!;
    panel.scrollTop = 0;
    const slugger = new GithubSlugger();
    for (const heading of panel.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (slugger.slug(heading.textContent || '') === current.anchor) {
        panel.scrollTop = heading.getBoundingClientRect().top - panel.getBoundingClientRect().top;
        break;
      }
    }
  }, [current]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        window.getSelection()?.toString()
      )
        return;
      if (e.key === 'Escape') show(false);
      if (e.key === 'ArrowRight' && index + 1 < docs.length) go({ path: docs[index + 1] });
      if (e.key === 'ArrowLeft' && index > 0) go({ path: docs[index - 1] });
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [index, docs]);
  return (
    <section className="archiveReader">
      <nav aria-label="Archive navigation">
        <button aria-expanded={visible} onClick={() => show(!visible)}>
          Files
        </button>
        <strong title={current.path}>{current.path}</strong>
        <button
          aria-label="Previous document"
          disabled={index < 1}
          onClick={() => go({ path: docs[index - 1] })}
        >
          ←
        </button>
        <small>
          {index < 0 ? '–' : index + 1} / {docs.length}
        </small>
        <button
          aria-label="Next document"
          disabled={index + 1 >= docs.length}
          onClick={() => go({ path: docs[index + 1] })}
        >
          →
        </button>
      </nav>
      <div className="archivePages">
        {visible && (
          <aside aria-label="Archive files">
            <Files node={root} active={current.path} open={(path) => go({ path })} />
          </aside>
        )}
        <div className="archivePage" ref={reader} tabIndex={0}>
          <Member key={current.path} bytes={bytes} path={current.path} names={names} go={go} />
        </div>
      </div>
    </section>
  );
}
