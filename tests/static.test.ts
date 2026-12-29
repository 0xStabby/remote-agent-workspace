import { test, expect } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staticRoutes } from '../server/static.js';

test('newly published assets load without restart, with correct MIME types and no HTML fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cw-static-')),
    app = Fastify();
  try {
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'index.html'), '<html>Old release</html>');
    writeFileSync(join(root, 'assets/old.js'), 'window.oldRelease=true;');
    app.get('/api/ping', async () => ({ ok: true }));
    await staticRoutes(app, root);
    await app.ready();
    // Reproduce the deployment: the HTTP server is already running before a
    // new hashed script is copied and index.html is switched to the new release.
    writeFileSync(join(root, 'assets/new.js'), 'window.newRelease=true;');
    writeFileSync(join(root, 'assets/new.css'), 'body{color:green}');
    writeFileSync(join(root, 'index.html'), '<html><script src="/assets/new.js"></script></html>');
    const script = await app.inject('/assets/new.js');
    expect(script.statusCode).toBe(200);
    expect(script.headers['content-type']).toMatch(/(?:application|text)\/javascript/);
    expect(script.body).toBe('window.newRelease=true;');
    const css = await app.inject('/assets/new.css');
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
    expect((await app.inject('/assets/old.js')).statusCode).toBe(200);
    for (const path of [
      '/',
      '/workspaces',
      '/projects/example',
      '/hosts/host/sessions/thread',
      '/hosts/app-dev/files?path=%2Fhome%2Fdev%2Freport.md',
      '/home/dev/Repos/Example-Store/MORNING_REVIEW.md',
    ]) {
      const response = await app.inject(path);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.body).toContain('/assets/new.js');
    }
    for (const path of ['/assets/missing.js', '/api/not-a-route']) {
      const response = await app.inject(path);
      expect(response.statusCode).toBe(404);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.body).not.toContain('<html>');
    }
    expect((await app.inject('/api/ping')).json()).toEqual({ ok: true });
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
