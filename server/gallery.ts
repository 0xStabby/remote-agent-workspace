import type { Turn } from './protocol-0.154/v2/Turn.js';
import { imageType } from './images.js';

export type GalleryImage = {
  id: string;
  turnId: string;
  time: number | null;
  order: number;
  label: string;
  path?: string;
  data?: string;
};
// Extract only explicit raster images, never arbitrary tool text or external URLs.
export function galleryImages(turns: Turn[]): GalleryImage[] {
  const images: GalleryImage[] = [];
  for (const turn of turns) {
    let order = 0,
      itemId = '';
    const seen = new Set<string>();
    function add(value: unknown, label: string, raw = false) {
      if (typeof value !== 'string' || !value) return;
      let path: string | undefined, data: string | undefined;
      if (/^data:image\/(png|jpeg|webp|gif);base64,/.test(value)) data = value;
      else if (raw && /^(iVBORw0KGgo|\/9j\/|R0lGOD|UklGR)/.test(value))
        data =
          'data:image/' +
          (value.startsWith('iVB')
            ? 'png'
            : value.startsWith('/9j/')
              ? 'jpeg'
              : value.startsWith('R0l')
                ? 'gif'
                : 'webp') +
          ';base64,' +
          value;
      else if (value.startsWith('/')) path = value;
      const identity = path || data;
      if (!identity || seen.has(identity)) return;
      seen.add(identity);
      images.push({
        id: turn.id + ':' + itemId + ':' + order,
        turnId: turn.id,
        time: turn.startedAt ?? turn.completedAt ?? null,
        order: order++,
        label: path ? path.split('/').at(-1) || label : label,
        ...(path ? { path } : { data }),
      });
    }
    function content(value: any, depth = 0) {
      if (!value || typeof value !== 'object' || depth > 8) return;
      if (Array.isArray(value)) {
        for (const v of value) content(v, depth + 1);
        return;
      }
      if (value.type === 'image') {
        add(value.url, 'Attached image');
        add(value.data, 'Tool image', true);
      }
      if (value.type === 'input_image') add(value.image_url, 'Tool image');
      if (value.type === 'inputImage') add(value.imageUrl, 'Tool image');
      if (value.type === 'localImage') add(value.path, 'Attached image');
      // Structured MCP and function results may wrap image content in these fields.
      for (const key of ['content', 'contentItems', 'output', 'result'])
        if (value[key]) content(value[key], depth + 1);
    }
    for (const item of turn.items) {
      itemId = item.id;
      order = 0;
      if (item.type === 'imageView') add(item.path, 'Viewed image');
      else if (item.type === 'imageGeneration') {
        const count = images.length;
        if (item.result) add(item.result, 'Generated image', true);
        if (
          !item.result ||
          (images.length === count &&
            !/^(data:image\/|iVBORw0KGgo|\/9j\/|R0lGOD|UklGR)/.test(item.result))
        )
          add(item.savedPath, 'Generated image');
      } else if (item.type === 'agentMessage') {
        for (const match of item.text.matchAll(
          /!?\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g,
        )) {
          let path = match[1] || match[2];
          try {
            path = decodeURIComponent(path);
          } catch {}
          if (/\.(png|jpe?g|webp|gif|ico)$/i.test(path)) add(path, 'Image');
        }
      } else content(item);
    }
  }
  return images;
}
export function galleryBytes(data: string) {
  const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  return { bytes, type: imageType(bytes) };
}

// A small, short-lived read cache avoids re-reading a large turn for every tile.
// Nothing is persisted: Codex remains the owner of conversation history.
export function galleryReader(
  read: (
    host: string,
    threadId: string,
    cursor?: string,
    direction?: 'asc' | 'desc',
  ) => Promise<{
    data: Turn[];
    nextCursor: string | null;
    backwardsCursor?: string | null;
    pageCursor?: string | null;
  }>,
) {
  const cache = new Map<
    string,
    {
      at: number;
      size: number;
      value: {
        images: GalleryImage[];
        nextCursor: string | null;
        backwardsCursor?: string | null;
        pageCursor?: string | null;
      };
    }
  >();
  const pending = new Map<
    string,
    Promise<{
      images: GalleryImage[];
      nextCursor: string | null;
      backwardsCursor?: string | null;
      pageCursor?: string | null;
    }>
  >();
  let queue = Promise.resolve();
  return (
    host: string,
    threadId: string,
    cursor?: string,
    direction: 'asc' | 'desc' = 'desc',
    refresh = false,
  ) => {
    const key = JSON.stringify([host, threadId, cursor || null, direction]);
    for (const [k, v] of cache) if (Date.now() - v.at > 60000) cache.delete(k);
    const found = cache.get(key);
    if (found && !refresh) return Promise.resolve(found.value);
    const running = pending.get(key);
    if (running) return running;
    const task = queue
      .then(async () => {
        const page = await read(host, threadId, cursor, direction),
          value = {
            images: galleryImages(page.data),
            nextCursor: page.nextCursor,
            backwardsCursor: page.backwardsCursor,
            pageCursor: page.pageCursor,
          };
        const size = value.images.reduce((n, i) => n + (i.data?.length || i.path?.length || 0), 0);
        while (
          cache.size &&
          ([...cache.values()].reduce((n, v) => n + v.size, 0) + size > 80 * 1024 * 1024 ||
            cache.size >= 100)
        )
          cache.delete(cache.keys().next().value!);
        if (size <= 80 * 1024 * 1024) cache.set(key, { at: Date.now(), size, value });
        return value;
      })
      .finally(() => pending.delete(key));
    queue = task.then(
      () => {},
      () => {},
    );
    pending.set(key, task);
    return task;
  };
}
