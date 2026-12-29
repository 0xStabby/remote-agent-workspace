import { test, expect } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { authRoutes } from '../server/auth.js';
test('requires setup secret and same origin, revokes sessions and consumes recovery codes once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-auth-'));
  const store = new Store(dir),
    app = Fastify();
  await app.register(cookie);
  await authRoutes(app, store, 'https://codex.example.test');
  const origin = 'https://codex.example.test',
    password = 'a-test-only-password';
  const post = (url: string, payload: object, cookies?: Record<string, string>) =>
    app.inject({ method: 'POST', url, headers: { origin }, payload, cookies });
  try {
    expect((await app.inject('/api/security')).statusCode).toBe(401);
    expect((await app.inject('/api/images?host=example-dev&path=/root/image.png')).statusCode).toBe(
      401,
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/setup',
          payload: { token: 'wrong', password },
        })
      ).statusCode,
    ).toBe(403);
    expect((await post('/api/auth/setup', { token: 'wrong', password })).statusCode).toBe(403);
    const setup = await post('/api/auth/setup', {
      token: readFileSync(store.setupPath, 'utf8'),
      password,
    });
    expect(setup.statusCode).toBe(200);
    expect(setup.cookies[0]).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict' });
    const cookies = { '__Host-workspace': setup.cookies[0].value };
    expect((await app.inject({ url: '/api/security', cookies })).statusCode).toBe(200);
    const code = setup.json().recoveryCodes[0];
    expect((await post('/api/auth/recover', { code, password: password + 'new' })).statusCode).toBe(
      200,
    );
    expect((await app.inject({ url: '/api/security', cookies })).statusCode).toBe(401);
    expect((await post('/api/auth/recover', { code, password })).statusCode).toBe(401);
    expect((await post('/api/auth/login', { password })).statusCode).toBe(401);
    expect((await post('/api/auth/login', { password: password + 'new' })).statusCode).toBe(200);
  } finally {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
