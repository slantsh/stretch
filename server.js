import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Hevy, limitTransport, sender } from './lib/hevy.js';
import { createOAuth, oauthTransport } from './lib/oauth.js';
import { demoData, demoTransport } from './lib/demo.js';
import { openStore } from './lib/store.js';
import { createApp } from './lib/app.js';
import { readWebhook } from './lib/webhook.js';
import { clientAddress, createLimit } from './lib/limit.js';

const root = import.meta.dirname;
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

const clientId = process.env.HEVY_CLIENT_ID?.trim();
const clientSecret = process.env.HEVY_CLIENT_SECRET?.trim();
const demo = process.env.STRETCH_DEMO === '1' || !clientId || !clientSecret;
const contact = (process.env.CONTACT_EMAIL ?? '').replace(/[^\w.@+-]/g, '') || 'CONTACT EMAIL NOT SET';
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
const publicUrl = new URL(process.env.PUBLIC_URL || `http://localhost:${port}`);
const secure = publicUrl.protocol === 'https:' ? '; Secure' : '';
const dataDir = process.env.STRETCH_DATA || join(root, 'data');

if (!demo) await mkdir(dataDir, { recursive: true, mode: 0o700 });
const store = openStore(demo ? ':memory:' : join(dataDir, 'stretch.db'), clientSecret || 'demo');
if (demo) {
  store.saveUser('demo', 'demo');
  for (const [k, v] of Object.entries(demoData())) store.forUser('demo').set(k, v);
}
const oauth = createOAuth({ clientId, clientSecret, redirectUri: `${publicUrl.origin}/oauth/callback` });
const send = sender();

// Each login attempt asks Hevy, which allows 1,000 requests per 5 minutes for the whole server.
const loginsFrom = createLimit(20, 10 * 60_000), loginsTotal = createLimit(200, 5 * 60_000);

// Opening Stretch takes about 20 requests to Hevy, and importing every exercise about 60.
const hevyRequests = createLimit(200, 5 * 60_000);

const apps = new Map(); // user id -> { app, used }
function appFor(userId) {
  let entry = apps.get(userId);
  if (!entry) {
    const mine = store.forUser(userId);
    const transport = demo ? demoTransport() : oauthTransport({ oauth, store: mine, send });
    entry = { app: createApp({ demo, store: mine, hevy: new Hevy(limitTransport(transport, () => demo || hevyRequests(userId))) }) };
    apps.set(userId, entry);
  }
  entry.used = Date.now();
  return entry.app;
}
/** Forgets people nobody has needed for an hour. Everything that matters is in the database. */
function forgetIdle(idle = 3600_000) {
  for (const [id, { used }] of apps) if (Date.now() - used > idle) { apps.delete(id); lastCheck.delete(id); }
}
if (!demo) setInterval(forgetIdle, 10 * 60_000).unref();

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const FILES = new Set(['index.html', 'privacy.html', 'app.js', 'formula.js', 'style.css', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'preview.png', 'manifest.webmanifest']);

const routes = {
  'GET /api/state': app => app.state(),
  'PUT /api/bands': (app, _, body) => app.saveBands(body.bands, { range: body.range, formula: body.formula }),
  'PUT /api/unit': (app, _, body) => app.saveUnit(body.unit),
  'GET /api/routines': (app, url) => app.routines(url.searchParams.has('fresh')),
  'PUT /api/routines': (app, _, body) => app.saveRoutine(body),
  'GET /api/review': app => app.review(),
  'PUT /api/workouts': (app, _, body) => app.saveWorkout(body),
  'POST /api/note': (app, _, body) => app.readNote(body),
  'POST /api/workouts/ignore': (app, _, body) => app.ignoreWorkout(body),
  'PUT /api/auto': (app, _, body) => app.saveAuto(body.visibility),
  'GET /api/next': (app, url) => app.next(url.searchParams.has('fresh')),
  'GET /api/exercises': app => app.exercises(),
  'POST /api/exercises': (app, _, body) => app.addExercises(body.keys),
};

const cookies = req => Object.fromEntries((req.headers.cookie ?? '').split(/; */).map(c => c.split('=')).filter(c => c.length === 2));
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
const redirect = (res, location, setCookies = []) => res.writeHead(302, { location, 'set-cookie': setCookies, 'cache-control': 'no-store' }).end();

function login(req, res) {
  // Cookies belong to one hostname, so start on the same one Hevy will send people back to.
  if (req.headers.host !== publicUrl.host) return redirect(res, `${publicUrl.origin}/login`);
  const state = randomBytes(24).toString('base64url');
  redirect(res, oauth.authorizeUrl(state), [cookie('stretch_state', state, 600)]);
}

async function callback(req, res, url) {
  const clear = cookie('stretch_state', '', 0);
  const q = url.searchParams, expected = cookies(req).stretch_state;
  if (!expected || q.get('state') !== expected) return redirect(res, '/?login=expired', [clear]);
  if (!q.get('code')) return redirect(res, '/?login=declined', [clear]);
  if (!loginsFrom(clientAddress(req, !!process.env.FLY_APP_NAME)) || !loginsTotal('all')) return redirect(res, '/?login=busy', [clear]);
  let result;
  try { result = await oauth.exchange(q.get('code')); } catch (err) {
    console.error('Login failed:', err.message);
    return redirect(res, '/?login=failed', [clear]);
  }
  const { user, tokens } = result;
  if (!user.id) return redirect(res, '/?login=failed', [clear]);
  store.saveUser(user.id, user.username ?? 'Hevy user');
  const mine = store.forUser(user.id);
  mine.saveTokens(tokens);
  mine.set('disconnected', null);
  if (!mine.get('unit')) {
    const hevy = new Hevy((...args) => send(tokens.access, ...args));
    await hevy.unit().then(u => mine.set('unit', u), () => {}); // only a default; they can change it
  }
  const session = store.createSession(user.id);
  redirect(res, '/', [clear, cookie('stretch_session', session.token, session.maxAge)]);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > 1_000_000) throw Object.assign(new Error('Request is too large.'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString();
}
async function readJson(req) {
  // Requiring JSON makes browsers block other websites from posting here.
  if (!req.headers['content-type']?.startsWith('application/json')) throw Object.assign(new Error('Send JSON.'), { status: 415 });
  const raw = await readBody(req);
  try { return JSON.parse(raw) ?? {}; } catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); }
}

const server = createServer(async (req, res) => {
  const reply = (status, type, body) => {
    res.writeHead(status, {
      'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
    res.end(body);
  };
  try {
    const url = new URL(req.url, 'http://localhost');
    if (!demo && req.method === 'GET' && url.pathname === '/login') return login(req, res);
    if (!demo && req.method === 'GET' && url.pathname === '/oauth/callback') return await callback(req, res, url);
    if (url.pathname === '/healthz') return reply(200, 'text/plain', 'ok');
    if (!demo && req.method === 'POST' && url.pathname === '/hevy-webhook') {
      const event = readWebhook(await readBody(req), req.headers['hevy-signature'], clientSecret);
      if (!event) return reply(401, 'text/plain', 'Bad signature');
      reply(200, 'text/plain', 'ok'); // Hevy gives up after 5 seconds, so answer first
      if (event.type === 'workout.created' && store.hasUser(event.userId)) {
        appFor(event.userId).autoUpdate().catch(err => console.error('Update after a webhook failed:', err.message));
      }
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const body = req.method === 'GET' ? null : await readJson(req);
      const token = cookies(req).stretch_session;
      const userId = demo ? 'demo' : token && store.sessionUser(token);
      const action = `${req.method} ${url.pathname}`;
      if (!userId) return reply(401, 'application/json', '{"error":"Log in with Hevy first."}');
      if (!demo && (action === 'POST /api/logout' || action === 'POST /api/delete-data')) {
        if (action === 'POST /api/logout') store.deleteSession(token);
        else { store.deleteUser(userId); apps.delete(userId); }
        res.setHeader('set-cookie', cookie('stretch_session', '', 0));
        return reply(200, 'application/json', '{}');
      }
      const route = routes[action];
      if (!route) return reply(404, 'application/json', '{"error":"Not found"}');
      return reply(200, 'application/json', JSON.stringify(await route(appFor(userId), url, body)));
    }
    const file = /^\/privacy\/?$/i.test(url.pathname) ? 'privacy.html' : url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (req.method !== 'GET' || !FILES.has(file)) return reply(404, 'text/plain', 'Not found');
    const content = await readFile(join(root, 'public', file));
    reply(200, MIME[extname(file)], extname(file) === '.html' ? content.toString().replaceAll('{{contact}}', contact).replaceAll('{{origin}}', publicUrl.origin) : content);
  } catch (err) {
    if (!err.status) console.error(err);
    reply(err.status ?? 500, 'application/json', JSON.stringify({ error: err.status ? err.message : 'Something went wrong in Stretch.' }));
  }
});

/**
 * Looks for finished workouts and fixed notes. Online, Hevy's webhook reports new workouts, so the timer is only
 * a backup, and quicker for people with a freshly flagged note. At home there is no webhook, so it checks often.
 */
const often = Number(process.env.STRETCH_POLL_MS) || (secure ? 30_000 : 5000);
const backup = secure ? 15 * 60_000 : often;
const lastCheck = new Map();
async function autoUpdateAll() {
  const users = store.autoUsers();
  for (const id of users) {
    const app = appFor(id);
    if (Date.now() - (lastCheck.get(id) ?? 0) < (app.isFixing() ? often : backup) - 50) continue;
    lastCheck.set(id, Date.now());
    try {
      await app.autoUpdate();
    } catch (err) {
      if (err.status !== 401) console.error('Automatic update failed:', err.message);
      if (err.status === 429 && !err.justThem) break; // Hevy is limiting all of us
    }
  }
  // Hevy allows 1,000 requests per 5 minutes from one address. Use at most half, even if everyone is fixing notes.
  setTimeout(autoUpdateAll, Math.max(often, users.length * 600));
}
if (!demo) autoUpdateAll();

/** Once a day: notice people who disconnected Stretch in Hevy, and delete their data 3 days later. */
const DAY = 24 * 3600_000;
async function cleanUp() {
  for (const id of store.userIds()) {
    const user = store.forUser(id);
    if (user.tokens() && !user.get('disconnected', null)) await appFor(id).checkConnection().catch(() => {});
  }
  for (const id of store.deleteDisconnected(3 * DAY)) apps.delete(id);
}
if (!demo) {
  const daily = () => cleanUp().catch(err => console.error('Cleanup failed:', err.message));
  setTimeout(daily, 60_000);
  setInterval(daily, DAY);
}

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  server.close();
  server.closeAllConnections();
  store.close();
  process.exit(0);
});

server.listen(port, host, () => console.log(`Stretch: ${publicUrl.origin} (${demo ? 'demo mode, nothing is sent to Hevy' : 'log in with Hevy'})`));
