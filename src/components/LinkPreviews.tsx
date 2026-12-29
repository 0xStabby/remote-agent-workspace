import { artifactUrl } from '../lib/artifacts';
import React, { useEffect, useRef, useState } from 'react';
import './link-previews.css';
type Preview = {
  title: string;
  description: string;
  siteName: string;
  image?: string;
  icon?: string;
};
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
  const host = new URL(url).hostname;
  const ref = useRef<HTMLDivElement>(null),
    [preview, setPreview] = useState<Preview | null>(null),
    [iconFailed, setIconFailed] = useState(false),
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
            <span className="linkPreviewHeading">
              {preview.icon && !iconFailed && (
                <img
                  className="linkPreviewIcon"
                  src={preview.icon}
                  alt=""
                  loading="lazy"
                  onError={() => setIconFailed(true)}
                />
              )}
              <span className="linkPreviewIdentity">
                <strong>{preview.title || preview.siteName || host}</strong>
                <span className="linkPreviewHost">
                  {preview.siteName &&
                  preview.siteName !== host &&
                  preview.siteName !== preview.title &&
                  preview.title
                    ? preview.siteName + ' · '
                    : ''}
                  {host}
                </span>
              </span>
            </span>
            {preview.description && (
              <span className="linkPreviewDescription">{preview.description}</span>
            )}
          </span>
        </a>
      )}
    </div>
  );
}
function VideoCard({ host, path }: { host: string; path: string }) {
  const [failed, setFailed] = useState(false);
  const name = path.split('/').at(-1);
  return (
    <figure className="videoPreview">
      <video
        controls
        playsInline
        preload="none"
        aria-label={name}
        src={'/api/artifacts/content?' + new URLSearchParams({ host, path })}
        onError={() => setFailed(true)}
      />
      <figcaption>
        {failed && <span role="alert">Playback failed. Open the file to download it. </span>}
        <a href={artifactUrl(host, path)} target="_blank" rel="noreferrer">
          {name} ↗
        </a>
      </figcaption>
    </figure>
  );
}

export function MessageLinks({
  children,
  text,
  host,
}: {
  children: React.ReactNode;
  text: string;
  host?: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [videos, setVideos] = useState<string[]>([]),
    [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const found = new Set<string>();
    const clips = new Set<string>();
    const viewer = host && artifactUrl(host, '');
    for (const a of ref.current?.querySelectorAll<HTMLAnchorElement>('a[href]') || []) {
      if (a.closest('pre')) continue;
      try {
        const href = a.getAttribute('href') || '';
        if (viewer && href.startsWith(viewer)) {
          const path = new URL(href, location.origin).searchParams.get('path');
          if (path?.startsWith('/') && /\.mp4$/i.test(path)) clips.add(path);
          continue;
        }
        if (found.size === 3) continue;
        const u = new URL(href);
        if (
          !['http:', 'https:'].includes(u.protocol) ||
          u.username ||
          u.password ||
          u.origin === location.origin
        )
          continue;
        u.hash = '';
        found.add(u.href);
      } catch {}
    }
    setVideos([...clips]);
    const next = [...found];
    setUrls((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  }, [text, host]);
  return (
    <>
      <div ref={ref}>{children}</div>
      {(urls.length > 0 || videos.length > 0) && (
        <div className="linkPreviews">
          {host &&
            videos.map((path) => (
              <VideoCard key={artifactUrl(host, path)} host={host} path={path} />
            ))}
          {urls.map((url) => (
            <Card key={url} url={url} />
          ))}
        </div>
      )}
    </>
  );
}
