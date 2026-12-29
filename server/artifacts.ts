import type { FastifyInstance } from 'fastify';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import type { Host } from './rpc.js';
import type { Project } from '../src/lib/types.js';
import { readPreview } from './preview-queue.js';
import { downloadArtifact } from './remote.js';
import { artifactUrl, localFileLink } from '../src/lib/artifacts.js';

const mime: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
  '.csv': 'text/csv',
};
export async function artifactFile(host: Host, path: string, page?: number) {
  // Opening a file uses the SSH account's filesystem permissions, like image previews.
  const normalized = posix.resolve(path);
  const type = mime[posix.extname(normalized).toLowerCase()] || 'text/plain';
  const result =
    type === 'video/mp4'
      ? await readPreview(host, normalized, 'artifactInfo')
      : page === undefined
        ? await readPreview(host, normalized, 'artifactRead')
        : await readPreview(
            host,
            normalized,
            'artifactPage',
            page,
            type === 'text/plain' || type === 'application/json',
          );
  const pagination =
    result.size === undefined
      ? undefined
      : {
          size: result.size as number,
          page: result.page as number,
          hasNext: result.hasNext as boolean,
        };
  return {
    path: normalized,
    data: (result.data || '') as string,
    entries: result.entries as { name: string; directory: boolean }[] | undefined,
    type: result.entries ? 'application/x-directory' : type,
    pagination,
  };
}
const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
export async function artifactHtml(host: Host, file: Awaited<ReturnType<typeof artifactFile>>) {
  let html = Buffer.from(file.data, 'base64').toString('utf8');
  const base = posix.dirname(file.path);
  // Embed local images so a sandboxed document needs no credentials or network.
  const images = [...html.matchAll(/<img\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1[^>]*>/gi)];
  let total = 0;
  for (const match of images) {
    const link = localFileLink(match[2], base);
    if (!link) continue;
    try {
      const image = await artifactFile(host, link.path);
      total += image.data.length;
      if (!image.type.startsWith('image/') || total > 32 * 1024 * 1024) continue;
      html = html.replace(
        match[0],
        match[0].replace(match[2], `data:${image.type};base64,${image.data}`),
      );
    } catch {
      /* Missing or unreadable images stay visibly missing. */
    }
  }
  html = html.replace(
    /<a\b([^>]*?)\bhref\s*=\s*(["'])(.*?)\2([^>]*?)>/gi,
    (whole, before, quote, href, after) => {
      const link = localFileLink(href.replaceAll('&amp;', '&'), base);
      if (!link) return whole;
      return `<a ${before.replace(/\btarget\s*=\s*(["']).*?\1/gi, '')}href="${escape(artifactUrl(host.id, link.path, link.hash))}" ${after.replace(/\btarget\s*=\s*(["']).*?\1/gi, '')} target="_blank" rel="noopener noreferrer">`;
    },
  );
  return html;
}
export function artifactRoutes(
  app: FastifyInstance,
  host: (id: string) => Host,
  projects: () => Project[],
) {
  const query = z.object({ host: z.string().min(1), path: z.string().startsWith('/').max(4000) });
  app.get('/api/artifacts/resolve', async (r) => {
    const { path } = z.object({ path: z.string().startsWith('/').max(4000) }).parse(r.query);
    const matches = projects()
      .filter((p) => path === p.path || path.startsWith(p.path + '/'))
      .sort((a, b) => b.path.length - a.path.length);
    return {
      hosts: [
        ...new Map(
          matches
            .filter((p) => p.path.length === matches[0]?.path.length)
            .map((p) => [p.host, { id: p.host, name: p.host, project: p.name }]),
        ).values(),
      ],
    };
  });
  app.get('/api/artifacts/read', async (r) => {
    const q = query
      .extend({
        page: z.coerce
          .number()
          .int()
          .min(0)
          .max(Math.floor(Number.MAX_SAFE_INTEGER / (256 * 1024)))
          .default(0),
      })
      .parse(r.query);
    return artifactFile(host(q.host), q.path, q.page);
  });
  app.get('/api/artifacts/content', async (r, reply) => {
    const q = query.extend({ download: z.enum(['1']).optional() }).parse(r.query),
      h = host(q.host);
    reply.header(
      'Content-Security-Policy',
      "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    );
    const path = posix.resolve(q.path);
    const video = !q.download && posix.extname(path).toLowerCase() === '.mp4';
    if (q.download || video) {
      const controller = new AbortController();
      reply.raw.once('close', () => controller.abort());
      // Ignore unsupported multipart ranges and serve the full representation.
      const match =
        video && r.method === 'GET' && !r.headers['if-range']
          ? /^bytes=(\d{0,20})-(\d{0,20})$/i.exec(r.headers.range || '')
          : null;
      const range = match && (match[1] || match[2]) ? match.slice(1) : undefined;
      const file = await downloadArtifact(h, path, controller.signal, range);
      if (video) {
        reply.header('Accept-Ranges', 'bytes');
        if (range) {
          if (!file.length)
            return reply.code(416).header('Content-Range', `bytes */${file.size}`).send();
          reply
            .code(206)
            .header(
              'Content-Range',
              `bytes ${file.start}-${file.start + file.length - 1n}/${file.size}`,
            );
        }
        return reply
          .type('video/mp4')
          .header('Content-Length', file.length.toString())
          .send(Readable.from(file.body, { objectMode: false }));
      }
      return reply
        .header(
          'Content-Disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(posix.basename(path))}`,
        )
        .header('Content-Length', file.size.toString())
        .type('application/octet-stream')
        .send(Readable.from(file.body, { objectMode: false }));
    }
    const file = await artifactFile(h, q.path);
    if (file.entries) throw new Error('Select a file inside this folder to download it');
    if (file.type === 'text/html')
      return reply.type('text/html; charset=utf-8').send(await artifactHtml(h, file));
    return reply.type(file.type).send(Buffer.from(file.data, 'base64'));
  });
}
