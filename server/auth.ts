import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hash, verify, argon2id } from 'argon2';
import { unlinkSync } from 'node:fs';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { z } from 'zod';
import { Store, digest } from './store.js';
export async function authRoutes(
  app: FastifyInstance,
  store: Store,
  origin: string,
  aliases: readonly string[] = [],
) {
  const secure = origin.startsWith('https:');
  const cookie = secure ? '__Host-workspace' : 'workspace';
  const allowed = new Map<string, string>();
  for (const alias of aliases) {
    const url = new URL(alias);
    if (!secure || url.protocol !== 'https:' || alias !== url.origin)
      throw Error('Invalid HTTPS origin alias');
    allowed.set(url.host, alias);
  }
  const requestOrigin = (r: FastifyRequest) => allowed.get(r.headers.host ?? '') ?? origin;
  const rp = (r: FastifyRequest) => new URL(requestOrigin(r)).hostname;
  const keysFor = (r: FastifyRequest) =>
    store.db
      .prepare('SELECT id,value FROM passkeys')
      .all()
      .filter(
        (row) => (JSON.parse(row.value as string).rpID ?? new URL(origin).hostname) === rp(r),
      );
  const sessions = (r: FastifyRequest) => store.session(r.cookies[cookie]);
  const issue = (reply: FastifyReply) =>
    reply.setCookie(cookie, store.createSession(), {
      path: '/',
      httpOnly: true,
      secure,
      sameSite: 'strict',
      maxAge: 30 * 86400,
    });
  const recent = (r: FastifyRequest) => {
    const s = sessions(r);
    if (!s || Date.now() - s.verified > 300000)
      throw Object.assign(new Error('Sign in again before changing security settings'), {
        statusCode: 403,
      });
    return s;
  };
  const attempts = new Map<string, { count: number; until: number }>();
  app.addHook('onRequest', async (r, reply) => {
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer');
    const path = r.url.split('?')[0];
    if (
      (r.method !== 'GET' && r.method !== 'HEAD') ||
      path === '/api/events' ||
      path === '/api/terminal'
    )
      if (r.headers.origin !== requestOrigin(r))
        return reply.code(403).send({ error: 'Invalid origin' });
    if (path.startsWith('/api/auth/') && r.method === 'POST') {
      const key = r.ip,
        now = Date.now();
      for (const [k, a] of attempts) if (a.until < now) attempts.delete(k);
      const a = attempts.get(key) || { count: 0, until: now + 60000 };
      a.count++;
      attempts.set(key, a);
      if (a.count > 15)
        return reply.code(429).send({ error: 'Too many attempts; try again in a minute' });
    }
    if (
      path.startsWith('/api/') &&
      ![
        '/api/auth/status',
        '/api/auth/login',
        '/api/auth/setup',
        '/api/auth/recover',
        '/api/auth/passkey/options',
        '/api/auth/passkey/verify',
      ].includes(path) &&
      !sessions(r)
    )
      return reply.code(401).send({ error: 'Sign in required' });
  });
  app.get('/api/auth/status', async (r) => ({
    authenticated: !!sessions(r),
    setupRequired: !store.get('password'),
  }));
  app.post('/api/auth/setup', async (r, reply) => {
    const b = z.object({ token: z.string(), password: z.string().min(12).max(1024) }).parse(r.body);
    if (!store.setupMatches(b.token)) return reply.code(403).send({ error: 'Invalid setup token' });
    const password = await hash(b.password, { type: argon2id });
    if (!store.setupMatches(b.token)) return reply.code(409).send({ error: 'Already configured' });
    store.set('password', password);
    unlinkSync(store.setupPath);
    issue(reply);
    return { recoveryCodes: store.recoveryCodes() };
  });
  app.post('/api/auth/login', async (r, reply) => {
    const { password } = z.object({ password: z.string().max(1024) }).parse(r.body);
    const saved = store.get<string>('password');
    if (!saved || !(await verify(saved, password)))
      return reply.code(401).send({ error: 'Invalid password' });
    issue(reply);
    return { ok: true };
  });
  app.post('/api/auth/recover', async (r, reply) => {
    const b = z.object({ code: z.string(), password: z.string().min(12).max(1024) }).parse(r.body);
    const password = await hash(b.password, { type: argon2id });
    const used = store.db
      .prepare('DELETE FROM recovery WHERE id=? RETURNING id')
      .get(digest(b.code));
    if (!used) return reply.code(401).send({ error: 'Invalid recovery code' });
    store.set('password', password);
    store.db.exec('DELETE FROM sessions');
    issue(reply);
    return { ok: true };
  });
  app.post('/api/auth/logout', async (r, reply) => {
    const token = r.cookies[cookie];
    if (token) store.db.prepare('DELETE FROM sessions WHERE id=?').run(digest(token));
    reply.clearCookie(cookie, { path: '/' });
    return { ok: true };
  });
  app.get('/api/security', async (r) => ({
    sessions: store.db
      .prepare('SELECT id,created,expires FROM sessions WHERE expires>?')
      .all(Date.now())
      .map((s) => ({ ...s, current: s.id === sessions(r)?.id })),
    passkeys: store.db
      .prepare('SELECT id,value FROM passkeys')
      .all()
      .map((x) => ({ id: x.id, name: JSON.parse(x.value as string).name })),
  }));
  app.post('/api/security/revoke', async (r) => {
    recent(r);
    const { id } = z.object({ id: z.string() }).parse(r.body);
    store.db.prepare('DELETE FROM sessions WHERE id=?').run(id);
    return { ok: true };
  });
  app.post('/api/security/passkeys/remove', async (r) => {
    recent(r);
    const { id } = z.object({ id: z.string() }).parse(r.body);
    store.db.prepare('DELETE FROM passkeys WHERE id=?').run(id);
    return { ok: true };
  });
  app.post('/api/security/passkeys/options', async (r) => {
    const session = recent(r);
    const keys = keysFor(r);
    const options = await generateRegistrationOptions({
      rpName: 'Remote Agent Workspace',
      rpID: rp(r),
      userName: 'owner',
      attestationType: 'none',
      excludeCredentials: keys.map((x) => ({ id: x.id as string })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const ticket = store.challenge({
      kind: 'register',
      origin: requestOrigin(r),
      challenge: options.challenge,
      session: session.id,
    });
    return { options, ticket };
  });
  app.post('/api/security/passkeys/verify', async (r) => {
    const session = recent(r);
    const b = z
      .object({ ticket: z.string(), response: z.any(), name: z.string().max(80) })
      .parse(r.body);
    const c = store.takeChallenge(b.ticket);
    if (c?.kind !== 'register' || c.origin !== requestOrigin(r) || c.session !== session.id)
      throw new Error('Expired registration');
    const v = await verifyRegistrationResponse({
      response: b.response,
      expectedChallenge: c.challenge,
      expectedOrigin: requestOrigin(r),
      expectedRPID: rp(r),
      requireUserVerification: true,
    });
    if (!v.verified || !v.registrationInfo) throw new Error('Passkey verification failed');
    const key = v.registrationInfo.credential;
    store.db.prepare('INSERT INTO passkeys VALUES(?,?)').run(
      key.id,
      JSON.stringify({
        ...key,
        rpID: rp(r),
        publicKey: Buffer.from(key.publicKey).toString('base64'),
        name: b.name,
      }),
    );
    return { ok: true };
  });
  app.post('/api/auth/passkey/options', async (r) => {
    const options = await generateAuthenticationOptions({
      rpID: rp(r),
      userVerification: 'required',
      allowCredentials: keysFor(r).map((x) => ({ id: x.id as string })),
    });
    return {
      options,
      ticket: store.challenge({
        kind: 'login',
        origin: requestOrigin(r),
        challenge: options.challenge,
      }),
    };
  });
  app.post('/api/auth/passkey/verify', async (r, reply) => {
    const b = z.object({ ticket: z.string(), response: z.any() }).parse(r.body);
    const c = store.takeChallenge(b.ticket),
      row = store.db
        .prepare('SELECT value FROM passkeys WHERE id=?')
        .get(String(b.response?.id)) as { value: string } | undefined;
    if (
      c?.kind !== 'login' ||
      c.origin !== requestOrigin(r) ||
      !row ||
      !keysFor(r).some((k) => k.id === b.response.id)
    )
      return reply.code(401).send({ error: 'Invalid passkey challenge' });
    const key = JSON.parse(row.value);
    const v = await verifyAuthenticationResponse({
      response: b.response,
      expectedChallenge: c.challenge,
      expectedOrigin: requestOrigin(r),
      expectedRPID: rp(r),
      credential: { ...key, publicKey: Buffer.from(key.publicKey, 'base64') },
      requireUserVerification: true,
    });
    if (!v.verified) return reply.code(401).send({ error: 'Passkey verification failed' });
    key.counter = v.authenticationInfo.newCounter;
    store.db.prepare('UPDATE passkeys SET value=? WHERE id=?').run(JSON.stringify(key), key.id);
    issue(reply);
    return { ok: true };
  });
  return { sessions, cookie };
}
