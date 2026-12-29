import React, { useEffect, useRef, useState } from 'react';
import './link-previews.css';
type Preview = { title: string; description: string; siteName: string; image?: string };
const pending = new Map<string, Promise<Preview | null>>();
let queue = Promise.resolve();
function load(url: string) {
  const existing = pending.get(url);
  if (existing) return existing;
  // Serial metadata reads avoid a burst when opening a long conversation.
  const result = queue.then(async () => {
    try {
      const r = await fetch('/api/link-preview', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(10000),
      });
      return r.ok ? ((await r.json()).preview as Preview | null) : null;
    } catch {
      return null;
    }
  });
  queue = result.then(() => {});
  pending.set(url, result);
  void result.finally(() => pending.delete(url));
  return result;
}
function Card({ url }: { url: string }) {
  const ref = useRef<HTMLDivElement>(null),
    [preview, setPreview] = useState<Preview | null>(null),
    [imageFailed, setImageFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          void load(url).then((value) => {
            if (alive) setPreview(value);
          });
        }
      },
      { rootMargin: '200px' },
    );
    if (ref.current) observer.observe(ref.current);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [url]);
  return (
    <div ref={ref} className="linkPreviewSlot">
      {preview && (
        <a
          className="linkPreview"
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label={'Link preview: ' + (preview.title || preview.siteName)}
        >
          {preview.image && !imageFailed && (
            <img src={preview.image} alt="" loading="lazy" onError={() => setImageFailed(true)} />
          )}
          <span className="linkPreviewText">
            <span className="linkPreviewSite">{preview.siteName}</span>
            {preview.title && <strong>{preview.title}</strong>}
            {preview.description && (
              <span className="linkPreviewDescription">{preview.description}</span>
            )}
            <span className="linkPreviewHost">{new URL(url).hostname}</span>
          </span>
        </a>
      )}
    </div>
  );
}
export function MessageLinks({ children, text }: { children: React.ReactNode; text: string }) {
  const ref = useRef<HTMLDivElement>(null),
    [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const found = new Set<string>();
    for (const a of ref.current?.querySelectorAll<HTMLAnchorElement>('a[href]') || []) {
      if (a.closest('pre')) continue;
      try {
        const u = new URL(a.getAttribute('href') || '');
        if (
          !['http:', 'https:'].includes(u.protocol) ||
          u.username ||
          u.password ||
          u.origin === location.origin
        )
          continue;
        u.hash = '';
        found.add(u.href);
        if (found.size === 3) break;
      } catch {}
    }
    const next = [...found];
    setUrls((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  }, [text]);
  return (
    <>
      <div ref={ref}>{children}</div>
      {urls.length > 0 && (
        <div className="linkPreviews">
          {urls.map((url) => (
            <Card key={url} url={url} />
          ))}
        </div>
      )}
    </>
  );
}
