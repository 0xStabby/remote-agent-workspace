import type { FastifyInstance } from 'fastify';
import statics from '@fastify/static';
import { resolve } from 'node:path';

export async function staticRoutes(app: FastifyInstance, root = resolve('dist/public')) {
  // Resolve files on each request so publishing a new hashed bundle does not
  // require restarting the server to register its URL.
  await app.register(statics, { root, wildcard: true });
  app.get('/projects/:projectId', async (_r, reply) => reply.sendFile('index.html'));
  app.get('/hosts/:host/files', async (_r, reply) => reply.sendFile('index.html'));
  for (const prefix of ['home', 'root', 'tmp', 'opt', 'mnt', 'workspace', 'var', 'Users'])
    app.get('/' + prefix + '/*', async (_r, reply) => reply.sendFile('index.html'));
  app.get('/workspaces', async (_r, reply) => reply.sendFile('index.html'));
  app.get('/hosts/:host/sessions/:threadId', async (_r, reply) => reply.sendFile('index.html'));
}
