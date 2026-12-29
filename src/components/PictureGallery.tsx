import React, { useEffectEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Images, X } from 'lucide-react';
import { api, keyOf } from '../lib/api';
import type { HostView, Session } from '../lib/types';
import './picture-gallery.css';
type Picture = {
  id: string;
  turnId: string;
  time: number | null;
  order: number;
  label: string;
  url: string;
  session: Session;
};
export function PictureGallery({
  hosts,
  scope,
  onClose,
  onSelect,
}: {
  hosts: HostView[];
  scope: Session | null;
  onClose: () => void;
  onSelect: (s: Session) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    paused = useRef(false);
  const [pictures, setPictures] = useState<Picture[]>([]),
    [progress, setProgress] = useState(''),
    [done, setDone] = useState(false),
    [errors, setErrors] = useState<string[]>([]),
    [stopped, setStopped] = useState(false);
  const [revision, setRevision] = useState(0),
    [archived, setArchived] = useState(false),
    [direction, setDirection] = useState('newest'),
    [size, setSize] = useState('large'),
    [query, setQuery] = useState(''),
    [selected, setSelected] = useState<Picture | null>(null),
    [limit, setLimit] = useState(120);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  // A scan uses a snapshot so status updates cannot restart a long history read.
  const scanInputs = useEffectEvent(() => ({ hosts, scope }));
  useEffect(() => {
    const { hosts, scope } = scanInputs();
    let cancelled = false;
    paused.current = false;
    setStopped(false);
    setPictures([]);
    setErrors([]);
    setDone(false);
    setSelected(null);
    setLimit(120);
    const alive = async () => {
      while (paused.current && !cancelled) await new Promise((r) => setTimeout(r, 200));
      return !cancelled;
    };
    async function scan(session: Session) {
      let cursor: string | undefined;
      const cursors = new Set<string>();
      try {
        do {
          if (!(await alive())) return;
          setProgress(session.name || session.preview?.slice(0, 70) || 'Untitled conversation');
          const page = await api<{ images: Omit<Picture, 'session'>[]; nextCursor: string | null }>(
            'gallery',
            { host: session.host, threadId: session.id, ...(cursor ? { cursor } : {}) },
          );
          if (cancelled) return;
          setPictures((old) => {
            const seen = new Set(old.map((p) => keyOf(p.session) + ':' + p.id));
            return [
              ...old,
              ...page.images
                .map((p) => ({ ...p, session }))
                .filter((p) => !seen.has(keyOf(session) + ':' + p.id)),
            ];
          });
          cursor = page.nextCursor || undefined;
          if (cursor && cursors.has(cursor)) throw new Error('Repeated history cursor');
          if (cursor) cursors.add(cursor);
        } while (cursor);
      } catch {
        if (!cancelled)
          setErrors((old) => [
            ...old,
            `Could not read ${session.name || session.id} on ${session.host}.`,
          ]);
      }
    }
    async function run() {
      if (scope) await scan(scope);
      else
        for (const host of hosts) {
          if (host.state !== 'online') {
            setErrors((old) => [...old, `${host.name} is offline; its pictures are not included.`]);
            continue;
          }
          for (const archive of archived ? [false, true] : [false]) {
            let cursor: string | undefined;
            const seen = new Set<string>();
            try {
              do {
                if (!(await alive())) return;
                setProgress('Finding conversations on ' + host.name);
                const page = await api<{ data: Session[]; nextCursor: string | null }>(
                  'sessions/list',
                  { host: host.id, archived: archive, ...(cursor ? { cursor } : {}) },
                );
                for (const thread of page.data) {
                  if (!(await alive())) return;
                  await scan({ ...thread, host: host.id });
                }
                cursor = page.nextCursor || undefined;
                if (cursor && seen.has(cursor)) throw new Error('Repeated conversation cursor');
                if (cursor) seen.add(cursor);
              } while (cursor);
            } catch {
              if (!cancelled)
                setErrors((old) => [
                  ...old,
                  `Could not finish listing conversations on ${host.name}.`,
                ]);
            }
          }
        }
      if (!cancelled) {
        setDone(true);
        setProgress('');
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [scope?.host, scope?.id, revision, archived]);
  const sorted = useMemo(
    () =>
      pictures
        .filter((p) =>
          `${p.label} ${p.session.name || ''} ${p.session.host}`
            .toLowerCase()
            .includes(query.toLowerCase()),
        )
        .sort((a, b) => {
          const difference =
            (a.time ?? a.session.createdAt) - (b.time ?? b.session.createdAt) ||
            keyOf(a.session).localeCompare(keyOf(b.session)) ||
            a.turnId.localeCompare(b.turnId) ||
            a.order - b.order;
          return direction === 'oldest' ? difference : -difference;
        }),
    [pictures, direction, query],
  );
  const index = selected
    ? sorted.findIndex((p) => p.id === selected.id && keyOf(p.session) === keyOf(selected.session))
    : -1;
  function move(delta: number) {
    const p = sorted[index + delta];
    if (p) setSelected(p);
  }
  return (
    <dialog
      ref={dialog}
      className="pictureGallery"
      aria-labelledby="gallery-title"
      onCancel={(e) => {
        e.preventDefault();
        if (selected) setSelected(null);
        else onClose();
      }}
      onKeyDown={(e) => {
        if (selected && e.key === 'ArrowLeft') {
          e.preventDefault();
          move(-1);
        }
        if (selected && e.key === 'ArrowRight') {
          e.preventDefault();
          move(1);
        }
      }}
    >
      <div className="galleryBody" inert={!!selected}>
        <header className="galleryHeader">
          <div>
            <p className="eyebrow">
              {scope ? 'CONVERSATION PICTURES' : 'PICTURES ACROSS YOUR CONVERSATIONS'}
            </p>
            <h1 id="gallery-title">
              <Images size={24} /> {scope ? scope.name || 'Conversation pictures' : 'All pictures'}
            </h1>
          </div>
          <button aria-label="Close pictures" onClick={onClose}>
            <X size={22} />
          </button>
        </header>
        <div className="galleryControls">
          <input
            aria-label="Search pictures"
            placeholder="Find a picture or conversation…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(120);
            }}
          />
          <label>
            Order{' '}
            <select
              aria-label="Picture order"
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
          <label>
            Tiles{' '}
            <select aria-label="Tile size" value={size} onChange={(e) => setSize(e.target.value)}>
              <option value="large">Large</option>
              <option value="medium">Medium</option>
              <option value="small">Small</option>
            </select>
          </label>
          {!scope && (
            <label>
              <input
                type="checkbox"
                checked={archived}
                onChange={(e) => setArchived(e.target.checked)}
              />{' '}
              Include archived
            </label>
          )}
          <button onClick={() => setRevision((n) => n + 1)}>Refresh pictures</button>
        </div>
        <div className="galleryStatus">
          <span role="status">
            {sorted.length} pictures
            {done ? ' · Scan complete' : stopped ? ' · Paused' : ' · Scanning…'}
            {!done && progress ? ' · ' + progress : ''}
          </span>
          {!done && (
            <button
              onClick={() => {
                paused.current = !paused.current;
                setStopped(paused.current);
              }}
            >
              {stopped ? 'Continue scan' : 'Pause scan'}
            </button>
          )}
        </div>
        {errors.length > 0 && (
          <details className="galleryErrors">
            <summary>
              {errors.length} unavailable conversation(s) or host(s) · Results are incomplete
            </summary>
            {errors.map((e, i) => (
              <p key={i}>{e}</p>
            ))}
            <button onClick={() => setRevision((n) => n + 1)}>Retry scan</button>
          </details>
        )}
        <div className="galleryScroll">
          <p className="muted">
            {done
              ? 'Pictures are ordered by conversation turn time.'
              : 'Pictures appear as conversations are scanned; their chronological positions may change.'}{' '}
            {pictures.some((p) => p.time === null) &&
              'Undated turns use the conversation creation date.'}
          </p>
          {!sorted.length && (
            <div className="empty">
              <Images size={40} />
              <h2>
                {done ? 'No pictures found' : stopped ? 'Scan paused' : 'Looking for pictures…'}
              </h2>
              <p>
                {query
                  ? 'Try a different search.'
                  : 'Attachments, generated images, viewed images, and local image links appear here.'}
              </p>
            </div>
          )}
          <div className={'galleryGrid ' + size}>
            {sorted.slice(0, limit).map((p) => (
              <article className="galleryTile" key={keyOf(p.session) + ':' + p.id}>
                <button
                  className="galleryImageButton"
                  aria-label={'View ' + p.label}
                  onClick={() => setSelected(p)}
                >
                  <GalleryPicture picture={p} />
                </button>
                <div className="galleryCaption">
                  <strong title={p.label}>{p.label}</strong>
                  <button
                    className="galleryConversation"
                    onClick={() => {
                      onClose();
                      onSelect(p.session);
                    }}
                  >
                    {p.session.name || 'Untitled conversation'}
                  </button>
                  <small>
                    {new Date((p.time ?? p.session.createdAt) * 1000).toLocaleString()} ·{' '}
                    {p.session.host}
                  </small>
                </div>
              </article>
            ))}
          </div>
          {sorted.length > limit && (
            <button className="galleryMore" onClick={() => setLimit((n) => n + 120)}>
              Show more pictures ({sorted.length - limit} remaining)
            </button>
          )}
        </div>
      </div>
      {selected && (
        <div className="galleryViewer" role="region" aria-label="Full-size picture">
          <header>
            <span>
              {selected.label} · {index + 1} / {sorted.length}
            </span>
            <button
              autoFocus
              aria-label="Close full-size picture"
              onClick={() => setSelected(null)}
            >
              <X />
            </button>
          </header>
          <div className="galleryViewerImage">
            <GalleryPicture key={keyOf(selected.session) + selected.id} picture={selected} retry />
          </div>
          <footer>
            <button aria-label="Previous picture" disabled={index <= 0} onClick={() => move(-1)}>
              <ArrowLeft />
            </button>
            <a href={selected.url} target="_blank" rel="noreferrer">
              Open original ↗
            </a>
            <button
              onClick={() => {
                onClose();
                onSelect(selected.session);
              }}
            >
              Open conversation
            </button>
            <button
              aria-label="Next picture"
              disabled={index < 0 || index >= sorted.length - 1}
              onClick={() => move(1)}
            >
              <ArrowRight />
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}
function GalleryPicture({ picture, retry = false }: { picture: Picture; retry?: boolean }) {
  const [failed, setFailed] = useState(false),
    [attempt, setAttempt] = useState(0);
  return failed ? (
    <span className="galleryMissing">
      Image unavailable
      {retry && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Retry image
        </button>
      )}
    </span>
  ) : (
    <img
      loading="lazy"
      decoding="async"
      src={picture.url + (attempt ? '&attempt=' + attempt : '')}
      alt={picture.label}
      onError={() => setFailed(true)}
    />
  );
}
