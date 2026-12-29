import React, { useState } from 'react';
export function ActivityImage({ host, path }: { host: string; path: string }) {
  const [failed, setFailed] = useState(false),
    [loaded, setLoaded] = useState(false),
    [attempt, setAttempt] = useState(0);
  const name = path.split('/').at(-1) || 'Image';
  const url =
    '/api/images?' +
    new URLSearchParams({
      host,
      path,
      ...(attempt ? { attempt: String(attempt) } : {}),
    }).toString();
  return (
    <figure className="activityImage">
      {!failed && (
        <a href={url} target="_blank" rel="noreferrer" aria-label={`Open ${name} full size`}>
          <img
            src={url}
            alt={name}
            loading="lazy"
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        </a>
      )}
      {!failed && !loaded && <p className="muted">Loading image…</p>}
      {failed && (
        <div className="imageUnavailable">
          <p>
            Image preview unavailable. The file may have moved, be inaccessible, exceed 4 MB, or use
            an unsupported format.
          </p>
          <button
            onClick={() => {
              setFailed(false);
              setLoaded(false);
              setAttempt((n) => n + 1);
            }}
          >
            Retry image
          </button>
        </div>
      )}
      <figcaption>
        <code>{path}</code>
        {!failed && (
          <a href={url} target="_blank" rel="noreferrer">
            Open full size ↗
          </a>
        )}
      </figcaption>
    </figure>
  );
}
