import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, chmodSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
export const secret = () => randomBytes(32).toString('base64url');
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export class Store {
  readonly db: DatabaseSync;
  readonly setupPath: string;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, 'workspace.sqlite');
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec(
      `PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,created INTEGER,expires INTEGER,verified INTEGER); CREATE TABLE IF NOT EXISTS passkeys(id TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,value TEXT NOT NULL,expires INTEGER); CREATE TABLE IF NOT EXISTS recovery(id TEXT PRIMARY KEY);`,
    );
    this.setupPath = join(dir, 'setup-token');
    if (!this.get('password') && !existsSync(this.setupPath))
      writeFileSync(this.setupPath, secret(), { mode: 0o600 });
  }
  get<T = any>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key=?').get(key) as
      { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  set(key: string, value: unknown) {
    this.db
      .prepare('INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, JSON.stringify(value));
  }
  setupMatches(token: string) {
    return (
      !this.get('password') &&
      existsSync(this.setupPath) &&
      digest(token) === digest(readFileSync(this.setupPath, 'utf8').trim())
    );
  }
  session(token: string | undefined) {
    if (!token) return;
    return this.db
      .prepare('SELECT * FROM sessions WHERE id=? AND expires>?')
      .get(digest(token), Date.now()) as
      { id: string; created: number; expires: number; verified: number } | undefined;
  }
  createSession() {
    const token = secret(),
      now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires<?').run(now);
    this.db
      .prepare('INSERT INTO sessions VALUES(?,?,?,?)')
      .run(digest(token), now, now + 30 * 86400000, now);
    return token;
  }
  challenge(value: unknown) {
    const id = secret();
    this.db.prepare('DELETE FROM challenges WHERE expires<?').run(Date.now());
    this.db
      .prepare('INSERT INTO challenges VALUES(?,?,?)')
      .run(digest(id), JSON.stringify(value), Date.now() + 300000);
    return id;
  }
  takeChallenge(id: string) {
    const row = this.db
      .prepare('DELETE FROM challenges WHERE id=? AND expires>? RETURNING value')
      .get(digest(id), Date.now()) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  recoveryCodes() {
    this.db.exec('DELETE FROM recovery');
    const codes = Array.from({ length: 8 }, () => randomBytes(12).toString('hex'));
    for (const c of codes) this.db.prepare('INSERT INTO recovery VALUES(?)').run(digest(c));
    return codes;
  }
  close() {
    this.db.close();
  }
}
