import React, { useState } from 'react';
import { ActivityImage } from './ActivityImage';

// Generated image results are base64 raster data, not remote image URLs.
function imageSource(result: string) {
  const data = result.replace(/^data:image\/(?:png|jpeg|gif|webp);base64,/, '');
  const type = data.startsWith('iVBORw0KGgo')
    ? 'png'
    : data.startsWith('/9j/')
      ? 'jpeg'
      : data.startsWith('R0lGOD')
        ? 'gif'
        : data.startsWith('UklGR')
          ? 'webp'
          : null;
  return type ? { url: `data:image/${type};base64,${data}`, type } : null;
}
export function GeneratedImage({
  item,
  host,
}: {
  item: { result?: string; status: string; savedPath?: string; failure?: unknown };
  host: string;
}) {
  const [failed, setFailed] = useState(false);
  const source = imageSource(item.result || '');
  if (source && !failed)
    return (
      <figure className="activityImage">
        <img
          src={source.url}
          alt="Generated image"
          loading="lazy"
          onError={() => setFailed(true)}
        />
        <figcaption>
          <span>Generated image</span>
          <a href={source.url} download={`generated-image.${source.type}`}>
            Download image
          </a>
        </figcaption>
      </figure>
    );
  if (item.savedPath)
    return <ActivityImage key={host + item.savedPath} host={host} path={item.savedPath} />;
  if (item.failure || item.status === 'failed')
    return (
      <p role="alert" className="error">
        Image generation failed.
      </p>
    );
  if (item.status === 'in_progress' || item.status === 'inProgress' || item.status === 'queued')
    return (
      <p role="status" className="muted">
        Generating image…
      </p>
    );
  return <p className="muted">Generated image preview unavailable.</p>;
}
