import { site } from '../plugins/server.js';
import { startAccess } from './access.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import { staticRoutes } from './static.js';
import { loadConfig } from './config.js';
import { Store } from './store.js';
import { authRoutes } from './auth.js';
import { workspaceRoutes } from './api.js';
export async function buildApp(config = loadConfig()) {
  const store = new Store(config.dataDir);
  const app = Fastify({ logger: false, bodyLimit: 7 * 1024 * 1024, trustProxy: '127.0.0.1' });
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 128 * 1024 } });
  const auth = await authRoutes(app, store, config.origin, site.aliases?.[config.origin]);
  app.addHook('onSend', async (_r, reply, payload) => {
    if (!reply.hasHeader('Content-Security-Policy'))
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-src 'self' " +
          previewOrigins() +
          "; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'",
      );
    return payload;
  });
  app.setErrorHandler((err, _r, reply) => {
    const e = err as Error & { statusCode?: number };
    reply.code(e.statusCode || 400).send({ error: e.message.slice(0, 1000) });
  });
  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async () => ({ ok: true }));
  const { catalogue } = await workspaceRoutes(app, config, store, auth.sessions);
  function previewOrigins() {
    return [...new Set(catalogue.previewUrls().map((url) => new URL(url).origin))].join(' ');
  }
  await staticRoutes(app);
  app.addHook('onClose', async () => store.close());
  return app;
}
if (process.env.WORKSPACE_NO_START !== '1') {
  const config = loadConfig(),
    app = await buildApp(config);
  await app.listen({ host: config.bind, port: config.port });
  let proxy: ReturnType<typeof startAccess>,
    stopping = false;
  async function stop(code: number) {
    if (stopping) return;
    stopping = true;
    proxy?.kill('SIGTERM');
    await app.close();
    process.exitCode = code;
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void stop(0));
  try {
    proxy = startAccess(config);
    proxy?.once('error', (error) => {
      console.error(error.message);
      void stop(1);
    });
    proxy?.once('exit', () => {
      if (!stopping) {
        console.error('HTTPS proxy stopped. Check its output or run bash setup --configure.');
        void stop(1);
      }
    });
    console.log('Workspace listening on ' + config.bind + ':' + config.port);
    console.log('Browser URL ' + config.origin);
  } catch (error) {
    console.error((error as Error).message);
    await stop(1);
  }
}
