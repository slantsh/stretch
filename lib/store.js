import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const SESSION_MS = 60 * 24 * 3600_000;
const hash = s => createHash('sha256').update(s).digest('hex');

/** `secret` encrypts Hevy tokens at rest. If it changes, people just have to log in again. */
export function openStore(file, secret) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, tokens BLOB);
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS kv (
      user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (user_id, key));
  `);
  const key = Buffer.from(hkdfSync('sha256', secret, 'stretch', 'hevy-tokens', 32));

  const seal = obj => {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), data]);
  };
  const open = blob => {
    try {
      const b = Buffer.from(blob), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]));
    } catch { return null; }
  };

  return {
    saveUser(id, username) {
      db.prepare('INSERT INTO users (id, username) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET username = excluded.username').run(id, username);
    },
    deleteUser(id) { db.prepare('DELETE FROM users WHERE id = ?').run(id); },

    userIds: () => db.prepare('SELECT id FROM users').all().map(r => r.id),
    hasUser: id => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id),
    close: () => db.close(),

    /**
     * Deletes people whose Hevy connection ended more than `grace` ago, and people who can't come back
     * without logging in again anyway: no readable tokens and no session left.
     */
    deleteDisconnected(grace, now = Date.now()) {
      const gone = this.userIds().filter(id => {
        const user = this.forUser(id), ended = user.get('disconnected', null);
        if (ended) return now - ended > grace;
        return !user.tokens() && !db.prepare('SELECT 1 FROM sessions WHERE user_id = ? AND expires > ?').get(id, now);
      });
      gone.forEach(id => this.deleteUser(id));
      return gone;
    },

    /** People who turned on automatic updates. */
    autoUsers() {
      return db.prepare("SELECT user_id FROM kv WHERE key = 'auto' AND value != 'null'").all().map(r => r.user_id);
    },

    createSession(userId) {
      db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
      const token = randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash(token), userId, Date.now() + SESSION_MS);
      return { token, maxAge: SESSION_MS / 1000 };
    },
    sessionUser(token) {
      return db.prepare('SELECT user_id FROM sessions WHERE hash = ? AND expires > ?').get(hash(token), Date.now())?.user_id ?? null;
    },
    deleteSession(token) { db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash(token)); },

    /** Everything below only ever touches this one user's rows. */
    forUser(userId) {
      return {
        userId,
        username: () => db.prepare('SELECT username FROM users WHERE id = ?').get(userId)?.username,
        tokens() {
          const row = db.prepare('SELECT tokens FROM users WHERE id = ?').get(userId);
          return row?.tokens ? open(row.tokens) : null;
        },
        saveTokens(t) { db.prepare('UPDATE users SET tokens = ? WHERE id = ?').run(t && seal(t), userId); },
        get(k, fallback) {
          const row = db.prepare('SELECT value FROM kv WHERE user_id = ? AND key = ?').get(userId, k);
          return row ? JSON.parse(row.value) : fallback;
        },
        set(k, value) {
          db.prepare('INSERT INTO kv VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value').run(userId, k, JSON.stringify(value));
        },
      };
    },
  };
}
