import React, { useEffect, useState, useRef, useLayoutEffect, lazy, Suspense } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { Check, Copy } from 'lucide-react';
import { api, decode } from '../lib/api';
import { artifactUrl, localFileLink } from '../lib/artifacts';
import './artifacts.css';
import { ordinaryClick } from '../hooks/useRoute';
const DocumentPreview = lazy(() => import('./DocumentPreview'));

function LargeTextPreview({ url }: { url: string }) {
  const [chunks, setChunks] = useState<string[]>([]);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok || !response.body) throw new Error('Could not read file');
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        const blockSize = 256 * 1024;
        let buffer = '';
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          const ready: string[] = [];
          while (buffer.length > blockSize) {
            const newline = buffer.lastIndexOf('\n', blockSize - 1);
            let end = newline >= blockSize - 8192 ? newline + 1 : blockSize;
            // Keep a surrogate pair together when splitting a very long line.
            const last = buffer.charCodeAt(end - 1);
            if (last >= 0xd800 && last <= 0xdbff) end--;
            ready.push(buffer.slice(0, end));
            buffer = buffer.slice(end);
          }
          if (ready.length) setChunks((previous) => [...previous, ...ready]);
        }
        if (controller.signal.aborted) return;
        if (buffer) setChunks((previous) => [...previous, buffer]);
        setStatus('loaded');
      } catch {
        if (!controller.signal.aborted) setStatus('failed');
      }
    }
    void load();
    return () => controller.abort();
  }, [url]);
  return (
    <section className="artifactLargeText" aria-label="File contents">
      {chunks.map((chunk, index) => (
        <pre className="artifactText" key={index}>
          {chunk}
        </pre>
      ))}
      {status === 'loading' && <p role="status">Loading file contents…</p>}
      {status === 'failed' && (
        <p className="error" role="alert">
          Could not load the full preview. Reload to try again or use Download.
        </p>
      )}
    </section>
  );
}

export function ArtifactViewer({ host: initialHost, path }: { host: string; path: string }) {
  const container = useRef<HTMLElement>(null);
  const entry = history.state?.artifact as
    { parent?: string; root?: string; scroll?: number } | undefined;
  const currentUrl = location.pathname + location.search;
  function openReport(event: React.MouseEvent<HTMLAnchorElement>, url: string | undefined) {
    if (!url || !url.startsWith('/hosts/') || !url.includes('/files?') || !ordinaryClick(event))
      return;
    event.preventDefault();
    history.replaceState(
      { ...history.state, artifact: { ...entry, scroll: container.current?.scrollTop || 0 } },
      '',
    );
    history.pushState(
      { artifact: { parent: currentUrl, root: entry?.root || currentUrl } },
      '',
      url,
    );
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  const [host, setHost] = useState(initialHost),
    [choices, setChoices] = useState<{ id: string; project: string }[]>([]),
    [file, setFile] = useState<{
      data: string;
      type: string;
      path: string;
      entries?: { name: string; directory: boolean }[];
      pagination?: { page: number; size: number; hasNext: boolean };
    } | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    if (!host)
      void api('artifacts/resolve?' + new URLSearchParams({ path }))
        .then((r) => {
          if (cancelled) return;
          if (r.hosts.length === 1) {
            location.replace(artifactUrl(r.hosts[0].id, path));
            return;
          }
          setChoices(r.hosts);
          if (!r.hosts.length)
            setError(
              'Choose the file link from its conversation so the workspace knows which host owns it.',
            );
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        });
    return () => {
      cancelled = true;
    };
  }, [host, path]);
  useEffect(() => {
    if (!host) return;
    let cancelled = false;
    setFile(null);
    setError('');
    void api('artifacts/read?' + new URLSearchParams({ host, path }))
      .then((r) => {
        if (!cancelled) setFile(r);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [host, path]);
  useLayoutEffect(() => {
    if (file && container.current) container.current.scrollTop = entry?.scroll || 0;
  }, [file, entry?.scroll]);
  const pagination = file?.pagination;
  const base = path.slice(0, path.lastIndexOf('/')) || '/',
    content = '/api/artifacts/content?' + new URLSearchParams({ host, path }),
    text = file ? decode(file.data) : '';
  const download = content + '&download=1';
  const canCopy =
    file &&
    !file.entries &&
    (file.type.startsWith('text/') || file.type === 'application/json') &&
    !text.includes('\u0000');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const copyRequest = useRef<AbortController | null>(null);
  useEffect(() => () => copyRequest.current?.abort(), [host, path]);
  async function copyContents() {
    if (!canCopy || copyStatus === 'copying') return;
    setCopyStatus('copying');
    const controller = new AbortController();
    copyRequest.current = controller;
    try {
      const clipboard = navigator.clipboard;
      if (!pagination) await clipboard.writeText(text);
      else {
        if (!clipboard?.write || typeof ClipboardItem !== 'function')
          throw new Error('Clipboard unavailable');
        const contents = fetch(download, { signal: controller.signal }).then(async (response) => {
          if (!response.ok) throw new Error('Could not read the full file');
          return new Blob([await response.blob()], { type: 'text/plain' });
        });
        // A browser can reject the clipboard write before consuming the fetch promise.
        void contents.catch(() => {});
        // Start the clipboard write during the click so activation survives the download.
        await clipboard.write([new ClipboardItem({ 'text/plain': contents })]);
      }
      setCopyStatus('copied');
    } catch {
      if (!controller.signal.aborted) setCopyStatus('failed');
    } finally {
      controller.abort();
      copyRequest.current = null;
    }
  }
  function href(value: string | undefined) {
    if (!value) return value;
    const local = localFileLink(value, base);
    return local ? artifactUrl(host, local.path, local.hash) : value;
  }
  function image(value: string | undefined) {
    if (!value) return value;
    const local = localFileLink(value, base);
    return local
      ? '/api/artifacts/content?' + new URLSearchParams({ host, path: local.path })
      : value;
  }
  return (
    <main ref={container} className="artifactViewer">
      <header>
        <nav aria-label="Report navigation">
          {entry?.parent && (
            <button type="button" onClick={() => history.back()}>
              ← Back to previous report
            </button>
          )}
          {entry?.root && entry.root !== currentUrl && (
            <a href={entry.root} onClick={(e) => openReport(e, entry.root)}>
              Review overview
            </a>
          )}
          <a href="/workspaces">Workspace</a>
        </nav>
        <div>
          <strong>{path.split('/').at(-1) || 'File'}</strong>
          <small>
            {host} · {path}
          </small>
        </div>
        {canCopy && (
          <button
            type="button"
            aria-label="Copy entire file"
            title="Copy entire file"
            disabled={copyStatus === 'copying'}
            onClick={() => void copyContents()}
          >
            {copyStatus === 'copied' ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
          </button>
        )}
        {file && !file.entries && <a href={download}>Download</a>}
        {copyStatus !== 'idle' && (
          <small role="status">
            {copyStatus === 'copying'
              ? 'Copying entire file…'
              : copyStatus === 'copied'
                ? 'Copied to clipboard'
                : 'Could not copy file. Use Download to get the full file.'}
          </small>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!host && choices.length > 0 && (
        <section>
          <h2>Which host contains this file?</h2>
          {choices.map((c) => (
            <button key={c.id} onClick={() => setHost(c.id)}>
              {c.id} · {c.project}
            </button>
          ))}
        </section>
      )}
      {host && !file && !error && <p role="status">Opening file…</p>}
      {file &&
        (file.entries ? (
          <section>
            <h2>Folder contents</h2>
            <ul className="directoryPreview">
              {file.entries.map((e) => (
                <li key={e.name}>
                  <a
                    href={artifactUrl(host, path.replace(/\/$/, '') + '/' + e.name)}
                    onClick={(event) =>
                      openReport(event, artifactUrl(host, path.replace(/\/$/, '') + '/' + e.name))
                    }
                  >
                    {e.name}
                    {e.directory ? '/' : ''}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : file.type === 'video/mp4' ? (
          <video
            key={content}
            className="artifactVideo"
            aria-label={path.split('/').at(-1)}
            controls
            playsInline
            preload="metadata"
            src={content}
            onError={() =>
              setError('This video could not be played. Try reloading or use Download.')
            }
          />
        ) : pagination ? (
          canCopy ? (
            <LargeTextPreview key={download} url={download} />
          ) : (
            <p>Use Download to open the full file.</p>
          )
        ) : [
            'application/pdf',
            'application/zip',
            'text/csv',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          ].includes(file.type) ? (
          <Suspense fallback={<p role="status">Loading preview…</p>}>
            <DocumentPreview key={path} file={file} />
          </Suspense>
        ) : file.type.startsWith('image/') ? (
          <img
            className="artifactImage"
            src={`data:${file.type};base64,${file.data}`}
            alt={path.split('/').at(-1)}
          />
        ) : file.type === 'text/html' ? (
          <iframe
            className="artifactHtml"
            title="HTML review preview"
            src={content}
            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          />
        ) : file.type === 'text/markdown' ? (
          <article className="artifactMarkdown">
            <Markdown
              rehypePlugins={[rehypeRaw, rehypeSanitize]}
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ href: link, children }) => (
                  <a href={href(link)} onClick={(e) => openReport(e, href(link))}>
                    {children}
                  </a>
                ),
                img: ({ src, alt, width, title }) => (
                  <img
                    src={image(typeof src === 'string' ? src : undefined)}
                    alt={alt || ''}
                    width={width}
                    title={title}
                  />
                ),
              }}
            >
              {text}
            </Markdown>
          </article>
        ) : (
          <pre className="artifactText">
            {text.includes('\u0000') ? 'Binary file — use Download to open it.' : text}
          </pre>
        ))}
    </main>
  );
}
