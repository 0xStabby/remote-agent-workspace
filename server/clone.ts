import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { cloneFolder, cloneSource } from '../src/lib/clone.js';
import type { Project } from '../src/lib/types.js';
import type { Host } from './rpc.js';
import { remote } from './remote.js';

export const defaultCloneHosts = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'];
const request = z
  .object({
    host: z.string(),
    root: z.string(),
    url: z.string(),
    folder: z.string().refine(cloneFolder),
  })
  .strict();
export function cloneRoutes(
  app: FastifyInstance,
  allowed: string[],
  lookup: (id: string) => Host | undefined,
  projects: () => Project[],
  save: (items: Project[]) => void,
  run = remote,
) {
  const pending = new Set<string>();
  app.post('/api/projects/clone', async (r, reply) => {
    const parsed = request.safeParse(r.body);
    if (!parsed.success || !cloneSource(parsed.data.url, allowed))
      return reply.code(400).send({ error: 'Choose a supported repository and folder.' });
    const { host, root, url, folder } = parsed.data;
    const target = lookup(host);
    if (!target?.roots.includes(root))
      return reply
        .code(403)
        .send({ error: 'Choose an online host and one of its configured roots.' });
    const path = join(root, folder);
    const existing = () => projects().find((p) => p.host === host && p.path === path);
    if (existing() || pending.has(host))
      return reply
        .code(409)
        .send({ error: 'This project already exists or another clone is running on this host.' });
    pending.add(host);
    try {
      const result = await run(target, root, { op: 'clone', url, folder, allowed });
      if (result?.exists)
        return reply.code(409).send({
          error: 'That directory already exists. Use Add project or choose another folder.',
        });
      if (result?.cloned !== true) throw Error();
      if (lookup(host) !== target)
        return reply.code(409).send({
          error: 'Cloned, but the host connection changed. Use Add project after reconnecting.',
        });
      const saved = existing();
      if (saved) return saved;
      const project: Project = {
        id: randomUUID(),
        host,
        path,
        name: folder,
        previews: [],
        repository: { root: path, commonDir: join(path, '.git') },
      };
      save([...projects(), project]);
      return project;
    } catch {
      return reply.code(502).send({
        error:
          'Could not confirm the clone. Check the folder, Git access and host key on the machine before retrying.',
      });
    } finally {
      pending.delete(host);
    }
  });
}
