import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { Store } from '../server/store.js';
import { authRoutes } from '../server/auth.js';
test('private hostnames enforce their own origins and passkey RP IDs', async () => {
  const dir = mkdtempSync(tmpdir() + '/alias-'),
    store = new Store(dir),
    app = Fastify();
  try {
    await app.register(cookie);
    await authRoutes(app, store, 'https://primary.example.org', ['https://secondary.example.org']);
    for (const host of ['primary.example.org', 'secondary.example.org']) {
      for (const origin of [
        'https://primary.example.org',
        'https://secondary.example.org',
        'https://other.example.org',
      ]) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/passkey/options',
          headers: { host, origin },
        });
        if (origin === 'https://' + host) {
          expect(res.statusCode).toBe(200);
          expect(res.json().options.rpId).toBe(host);
        } else expect(res.statusCode).toBe(403);
      }
    }
  } finally {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
