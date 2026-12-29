type Card = { title: string; description: string; siteName: string; image?: string; icon?: string };
export interface PreviewProvider {
  matches(url: URL): boolean;
  metadata(url: URL): Promise<Card | null>;
  image(path: string): Promise<{ bytes: Buffer; type: string }>;
}
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Parser } from 'htmlparser2';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export function publicAddress(address: string) {
  try {
    return ipaddr.parse(address).range() === 'unicast';
  } catch {
    return false;
  }
}
export function previewUrl(raw: string) {
  const url = new URL(raw);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    url.href.length > 4096
  )
    throw Error('Unsupported preview URL');
  url.hash = '';
  return url;
}
// Resolve each redirect separately, then pin the checked address to the socket.
export async function fetchPreview(
  raw: string,
  image = false,
  signal = AbortSignal.timeout(8000),
  redirects = 0,
): Promise<{ bytes: Buffer; type: string; url: string }> {
  const url = previewUrl(raw),
    hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (hostname.endsWith('.local')) throw Error('Non-public preview address');
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await Promise.race([
        lookup(hostname, { all: true }),
        new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(Error('Preview timeout')), { once: true });
        }),
      ]);
  signal.throwIfAborted();
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw Error('Non-public preview address');
  return requestPreview(url, addresses[0], image, signal, redirects);
}
export function requestPreview(
  url: URL,
  address: { address: string; family: number },
  image: boolean,
  signal: AbortSignal,
  redirects: number,
  ca?: Buffer,
): Promise<{ bytes: Buffer; type: string; url: string }> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        signal,
        ca,
        agent: false,
        family: address.family,
        lookup: ((_host: any, options: any, callback: any) =>
          options.all
            ? callback(null, [address])
            : callback(null, address.address, address.family)) as any,
        headers: {
          'User-Agent': 'CodexWorkspace-LinkPreview/1.0',
          Accept: image
            ? 'image/png,image/jpeg,image/webp,image/gif,image/x-icon,image/vnd.microsoft.icon'
            : 'text/html,application/xhtml+xml',
          'Accept-Encoding': 'identity',
        },
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode || 0) && res.headers.location) {
          res.destroy();
          if (ca || redirects >= 3) return reject(Error('Too many redirects'));
          void fetchPreview(
            new URL(res.headers.location, url).href,
            image,
            signal,
            redirects + 1,
          ).then(resolve, reject);
          return;
        }
        const type = (res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (
          res.statusCode !== 200 ||
          !(image
            ? /^image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)$/.test(type)
            : ['text/html', 'application/xhtml+xml'].includes(type))
        ) {
          res.destroy();
          reject(Error('Preview unavailable'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const limit = image ? 2 * 1024 * 1024 : 512 * 1024;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            if (image) res.destroy(Error('Preview too large'));
            else {
              chunks.push(chunk.subarray(0, chunk.length - (size - limit)));
              resolve({ bytes: Buffer.concat(chunks), type, url: url.href });
              res.destroy();
            }
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => resolve({ bytes: Buffer.concat(chunks), type, url: url.href }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
export function parsePreview(html: string, base: string) {
  const meta = new Map<string, string>();
  let title = '',
    inTitle = false;
  let icon: string | undefined,
    priority = 0;
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'link' && attrs.href) {
          const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
          const rank = rel.some((token) => /^apple-touch-icon(-precomposed)?$/.test(token))
            ? 2
            : rel.includes('icon')
              ? 1
              : 0;
          if (rank > priority && attrs.type?.toLowerCase() !== 'image/svg+xml') {
            try {
              const candidate = previewUrl(new URL(attrs.href, base).href);
              if (!/\.svg$/i.test(candidate.pathname)) {
                icon = candidate.href;
                priority = rank;
              }
            } catch {}
          }
        }
        if (name === 'title') inTitle = true;
        if (name === 'meta') {
          const key = (attrs.property || attrs.name || '').toLowerCase();
          if (attrs.content && !meta.has(key)) meta.set(key, attrs.content);
        }
      },
      ontext(text) {
        if (inTitle) title += text;
      },
      onclosetag(name) {
        if (name === 'title') inTitle = false;
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  const clean = (s: string | undefined, n: number) =>
    (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  let image: string | undefined;
  try {
    const raw = meta.get('og:image') || meta.get('twitter:image');
    if (raw) image = previewUrl(new URL(raw, base).href).href;
  } catch {}
  return {
    title: clean(meta.get('og:title') || meta.get('twitter:title') || title, 250),
    description: clean(
      meta.get('og:description') || meta.get('twitter:description') || meta.get('description'),
      500,
    ),
    siteName: clean(meta.get('og:site_name') || new URL(base).hostname, 100),
    image,
    icon,
  };
}
export function linkPreviewRoutes(
  app: FastifyInstance,
  fetcher = fetchPreview,
  trusted?: PreviewProvider,
) {
  // Retain only image authorization, never reuse completed metadata responses.
  const imageSources = new Map<string, { expires: number; image: string; privateSite: boolean }>();
  const pending = new Map<string, Promise<Card | null>>();
  let active = 0;
  const schema = z.object({ url: z.string().max(4096) });
  async function metadata(url: string) {
    if (pending.has(url)) return pending.get(url)!;
    if (active >= 6) return null;
    active++;
    const work = (async () => {
      let value: Card | null = null;
      try {
        const page = new URL(url);
        if (trusted?.matches(page)) value = await trusted.metadata(page);
        else {
          const result = await fetcher(url);
          value = parsePreview(result.bytes.toString('utf8'), result.url);
          value.icon ??= new URL('/favicon.ico', result.url).href;
        }
        if (value && !value.title && !value.description && !value.image) value = null;
      } catch {
      } finally {
        active--;
      }
      return value;
    })();
    pending.set(url, work);
    try {
      return await work;
    } finally {
      pending.delete(url);
    }
  }
  app.post('/api/link-preview', async (r, reply) => {
    reply.header('Cache-Control', 'no-store');
    const raw = schema.parse(r.body).url;
    let url: string;
    try {
      url = previewUrl(raw).href;
    } catch {
      return { preview: null };
    }
    const value = await metadata(url);
    function proxy(image?: string) {
      if (!image) return undefined;
      const id = randomUUID();
      if (imageSources.size >= 300) imageSources.delete(imageSources.keys().next().value!);
      imageSources.set(id, {
        expires: Date.now() + 3600000,
        image,
        privateSite: trusted?.matches(new URL(url)) ?? false,
      });
      return '/api/link-preview/image?' + new URLSearchParams({ id });
    }
    return {
      preview: value ? { ...value, image: proxy(value.image), icon: proxy(value.icon) } : null,
    };
  });
  app.get('/api/link-preview/image', async (r, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = z.object({ id: z.string().optional() }).parse(r.query),
      entry = id ? imageSources.get(id) : undefined;
    const image = entry && entry.expires > Date.now() ? entry.image : undefined;
    if (!image || active >= 6) return reply.code(404).send();
    active++;
    try {
      const result = entry?.privateSite ? await trusted!.image(image) : await fetcher(image, true);
      return reply.header('X-Content-Type-Options', 'nosniff').type(result.type).send(result.bytes);
    } catch {
      return reply.code(404).send();
    } finally {
      active--;
    }
  });
}
