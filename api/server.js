/* opengym-api — passkey (WebAuthn) auth + per-user state storage for openGym
   No framework, JSON-file storage, signed session cookies.               */
import http from 'node:http';
import crypto from 'node:crypto';
import { parse as legacyParse } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse
} from '@simplewebauthn/server';
import webpush from 'web-push';
import * as coachConfig from './coach/config.js';
import * as coachJobs from './coach/jobs.js';
import { coachRoutes } from './coach/routes.js';
import { startCadence } from './coach/cadence.js';
import { trainerRoutes } from './trainer/routes.js';
import * as trainer from './trainer/logic.js';
import * as gym from './trainer/gym.js';
import * as classes from './trainer/classes.js';
import { createStore } from './lib/store.js';
import { clientIp, createLimiter, crossSiteWrite } from './lib/security.js';
import * as GG from './lib/google.js';

const PORT = +(process.env.PORT || 3000);
const DATA = process.env.DATA_DIR || '/data';
const RP_ID = process.env.RP_ID || 'localhost';
const ORIGIN = process.env.ORIGIN || 'http://localhost:8080';
const RP_NAME = process.env.RP_NAME || 'openGym';
// Admin dashboard (issue): admins are matched by uid; INVITE_ONLY gates new signups behind a
// code the admin generates. Both default off so a fresh self-hosted instance stays open.
const ADMIN_UIDS = (process.env.ADMIN_UIDS || '').split(',').map(s => s.trim()).filter(Boolean);
const INVITE_ONLY = /^(1|true|yes|on)$/i.test(process.env.INVITE_ONLY || '');
// 90 days keeps someone who trains a few times a week permanently signed in without a stolen
// cookie staying good for a year. Overridable because a family instance and one on the open
// internet don't want the same number. Only affects cookies minted from now on — the expiry is
// baked into each cookie when it's issued, so lowering this never cuts an existing session short.
const SESSION_DAYS = Math.max(1, +(process.env.SESSION_DAYS || 90) || 90);
const MAX_BODY = 5 * 1024 * 1024;        // a whole training history, or an uploaded file
const SMALL_BODY = 256 * 1024;            // everything else: no form or message comes near this
// Files travel as base64 inside JSON (a 3.5 MB photo is about 4.7 MB on the wire), so those routes get the big limit
const LARGE_BODIES = new Set(['PUT /api/data', 'POST /api/trainer/content', 'POST /api/photos', 'POST /api/me/avatar', 'POST /api/gym/logo']);
// Secure cookies require HTTPS; over plain http://localhost the flag would drop the cookie
const SECURE = /^https:/i.test(ORIGIN) ? ' Secure;' : '';

fs.mkdirSync(DATA, { recursive: true });
// Per-user JSON files and db.json go through this: cached in memory, written in the background
// (lib/store.js). Nothing else may write those files while the server runs.
const files = createStore({ dir: DATA });
// 0700 is what stops the unprivileged user that Coach jobs run as from reading any of this —
// state files, db.json, the session secret, the provider credential. The Agent SDK process gets
// its job payload in a temp directory and nothing else. Best-effort: a bind-mounted host directory
// may refuse the chmod, and that is not a reason to refuse to boot.
try { fs.chmodSync(DATA, 0o700); } catch { /* host filesystem says no — carry on */ }

/* ---------- secret + db ---------- */
const secretFile = path.join(DATA, 'secret');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const SECRET = fs.readFileSync(secretFile, 'utf8').trim();

const dbFile = path.join(DATA, 'db.json');
let db = { users: [], creds: [], subs: [], invites: [] };
try { db = JSON.parse(fs.readFileSync(dbFile, 'utf8')); } catch {}
db.subs = db.subs || [];
db.invites = db.invites || [];
gym.ensureShape(db);
const isAdmin = user => !!user && (user.admin === true || ADMIN_UIDS.includes(user.id));
// What the app learns about the signed-in account. `trainer` is null for everyone but trainers.
const publicUser = user => ({ id: user.id, name: user.name, avatar: user.avatar ? user.avatar.v : null, admin: isAdmin(user), google: !!user.google, trainer: trainer.isTrainer(user) ? { plan: trainer.planOf(user), features: trainer.featuresOf(user) } : null, gym: gym.roleOf(db, user) });
// A trainer's invite link doubles as a signup code on an invite-only instance, so a new client
// can create a profile from the link alone. Signing up reserves the link for that profile
// (signupBy); accepting it afterwards is what links the two and spends it.
const trainerCodeOk = code => { try { trainer.usableInvite(db, code); return true; } catch { return false; } };
// A gym's link works the same way: its member code lets anyone sign up (the gym's plan caps how
// many join), and a staff link is reserved for the profile it creates.
const gymCodeOk = code => { try { gym.usableInvite(db, code); return true; } catch { return false; } };
const linkCodeOk = code => trainerCodeOk(code) || gymCodeOk(code);
function claimLinkCode(user, code) {
  if (trainerCodeOk(code)) { const t = trainer.usableInvite(db, code).inv; t.signupBy = user.id; user.invitedBy = 'trainer:' + t.trainerId; return; }
  const g = gym.usableInvite(db, code).inv;
  if (g.kind === 'trainer') g.signupBy = user.id;
  user.invitedBy = 'gym:' + g.gymId;
}
// db.json changes on every sign-in, link and invite. Several changes in one tick become one
// write, serialized once, off the request path; compact, since nobody edits it by hand.
let dbDirty = false;
function saveDb() {
  if (dbDirty) return;
  dbDirty = true;
  setImmediate(() => { dbDirty = false; files.write('db.json', db); });
}
// Fields of the synced state the server itself reads, and the type it reads them as.
const STATE_ARRAYS = ['workouts', 'routines', 'bodyweight', 'customEx'];
const STATE_OBJECTS = ['week', 'dayPlan', 'reminder', 'coach', 'exWeights'];
const safeId = uid => String(uid).replace(/[^a-zA-Z0-9_-]/g, '');
const stateName = uid => 'state-' + safeId(uid) + '.json';
const readState = uid => files.read(stateName(uid), null);
function writeState(uid, S) {
  files.write(stateName(uid), S);
  noteReminder(uid, S);
}

// Users by id. Every request resolves its session through this, so it is a Map rather than a
// scan of db.users; rebuilt when the list changes (users are only ever appended).
let usersById = new Map(), usersSeen = -1;
function userById(id) {
  if (usersSeen !== db.users.length) {
    usersById = new Map(db.users.map(u => [u.id, u]));
    usersSeen = db.users.length;
  }
  return usersById.get(id) || null;
}

/* ---------- push notifications (Web Push / VAPID) ---------- */
const vapidFile = path.join(DATA, 'vapid.json');
let vapid;
try { vapid = JSON.parse(fs.readFileSync(vapidFile, 'utf8')); }
catch { vapid = webpush.generateVAPIDKeys(); fs.writeFileSync(vapidFile, JSON.stringify(vapid), { mode: 0o600 }); }
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || (SECURE ? ORIGIN : 'mailto:admin@localhost');
webpush.setVapidDetails(VAPID_SUBJECT, vapid.publicKey, vapid.privateKey);

// The endpoint is a URL the browser hands us and the server then POSTs to, so it has to be one
// of the real push services — anything else would let a signed-in user aim the API at an
// internal host. Keys are the two short base64url strings the spec defines, nothing more.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/, /^web\.push\.apple\.com$/, /(^|\.)push\.apple\.com$/];
const MAX_SUBS_PER_USER = 10;
// web-push connects with the legacy url.parse, not WHATWG URL. The two disagree on input with
// whitespace, control characters or backslashes (WHATWG silently drops a tab, the legacy parser
// ends the host there), so such endpoints are refused outright and both must name the same host.
const UNSAFE_URL_CHARS = /[\x00-\x20\x7f\\]/;
function validPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024 || UNSAFE_URL_CHARS.test(endpoint)) return false;
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !PUSH_HOSTS.some(re => re.test(u.hostname))) return false;
  return legacyHost(endpoint) === u.hostname;
}
const legacyHost = endpoint => { try { return legacyParse(endpoint).hostname; } catch { return null; } };
const KEY_RE = /^[A-Za-z0-9_-]{8,200}={0,2}$/;
function cleanSubscription(sub) {
  if (!sub || typeof sub !== 'object' || !validPushEndpoint(sub.endpoint)) return null;
  const { p256dh, auth } = sub.keys || {};
  if (!KEY_RE.test(String(p256dh || '')) || !KEY_RE.test(String(auth || ''))) return null;
  return { endpoint: sub.endpoint, keys: { p256dh, auth } };
}

async function sendPush(userId, payload) {
  const user = userById(userId);
  if (!user || user.disabled) return;
  // subscriptions stored before the endpoint check existed are skipped rather than trusted
  const subs = db.subs.filter(s => s.userId === userId && validPushEndpoint(s.endpoint));
  if (!subs.length) return;
  const body = JSON.stringify(payload);
  let dirty = false;
  await Promise.all(subs.map(async sub => {
    // urgency 'high' is the one lever we have over delivery speed — iOS/Android throttle
    // low-urgency background push more aggressively under battery-saving modes. TTL is left
    // at the library default (long) so a briefly-offline device still gets it once reconnected,
    // rather than risking it being dropped for the sake of shaving off latency that TTL doesn't
    // actually control anyway.
    // timeout: a push service that stalls must not hold a request or timer open indefinitely
    try { await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, body, { urgency: 'high', timeout: 10000 }); }
    catch (e) {
      console.error('push send failed', userId, e.statusCode, e.body || e.message);
      if (e.statusCode === 404 || e.statusCode === 410) {
        db.subs = db.subs.filter(s => s.endpoint !== sub.endpoint); dirty = true;
      }
    }
  }));
  if (dirty) saveDb();
}

// Rest-timer alerts: client schedules on start/extend, cancels on skip or on-screen completion —
// this only fires when the tab was backgrounded/suspended and never got to cancel it itself.
const restTimers = new Map(); // userId -> Timeout
function scheduleRestTimer(userId, sec) {
  const t = restTimers.get(userId);
  if (t) clearTimeout(t);
  restTimers.set(userId, setTimeout(() => {
    restTimers.delete(userId);
    sendPush(userId, { title: 'Rest over 💪', body: 'Time for your next set.', tag: 'rest-timer' });
  }, sec * 1000));
}
function cancelRestTimer(userId) {
  const t = restTimers.get(userId);
  if (t) { clearTimeout(t); restTimers.delete(userId); }
}

// "Workout planned today" reminder — one per user per day, at their chosen time.
// Duplicated (not imported) from frontend/src/lib/history.js effectiveRoutineId — tiny pure helper, not worth sharing across the two runtimes.
function effectiveRoutineId(S, iso) {
  const ov = S.dayPlan?.[iso];
  if (ov === 'rest') return null;
  if (ov && Array.isArray(S.routines) && S.routines.some(r => r?.id === ov)) return ov;
  const wd = new Date(iso + 'T12:00:00').getDay();
  return S.week?.[wd] || null;
}
// Computes "now" in an arbitrary IANA zone (e.g. "Europe/Lisbon") instead of the server's own —
// each user's reminder fires by their own clock, wherever they and their phone actually are.
function userNow(tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(new Date());
    const g = t => parts.find(p => p.type === t)?.value;
    const date = `${g('year')}-${g('month')}-${g('day')}`;
    // Weekday is derived from the zone's own date, not the server's — a Sunday-evening review
    // has to be Sunday where the user is, which is what the reminder already assumes for time.
    return { date, hhmm: `${g('hour')}:${g('minute')}`, weekday: new Date(date + 'T12:00:00Z').getUTCDay() };
  } catch { return null; } // unknown/invalid tz string — skip this user rather than guess
}
// The sweep runs every 10 s, so it must not touch the disk: each user's reminder settings are
// kept here, refreshed whenever their state is saved, and the full state is only read for the
// one minute a reminder is due.
const reminders = new Map();               // uid -> { time, tz } for users with reminders on
function noteReminder(uid, S) {
  const r = S && S.reminder;
  if (r && r.on && r.time) reminders.set(uid, { time: r.time, tz: r.tz || 'UTC' });
  else reminders.delete(uid);
}
let remindersLoaded = false;
setInterval(() => {
  const subscribed = new Set(db.subs.map(s => s.userId));
  if (!remindersLoaded) {                  // first sweep after boot: learn everyone's settings once
    remindersLoaded = true;
    for (const id of subscribed) noteReminder(id, readState(id));
  }
  for (const [uid, r] of reminders) {
    // One user's state is that user's to write, so nothing in it may stop the sweep — let alone
    // the process — for everyone else. The day is marked done before anything reads the state,
    // so a state that throws costs that user one reminder, not one crash every ten seconds.
    try {
      if (!subscribed.has(uid)) continue;
      const user = userById(uid);
      if (!user || user.disabled) continue;
      const now = userNow(r.tz);
      if (!now || r.time !== now.hhmm) continue;
      if (user.lastReminder === now.date) continue;
      user.lastReminder = now.date;
      saveDb();
      const S = readState(uid);
      if (!S) continue;
      const workouts = Array.isArray(S.workouts) ? S.workouts : [];
      if (workouts.some(w => w?.d === now.date)) continue;
      const rid = effectiveRoutineId(S, now.date);
      if (!rid) continue; // rest day — nothing planned
      const routine = (Array.isArray(S.routines) ? S.routines : []).find(r => r?.id === rid);
      console.log('reminder firing', user.id, rid);
      sendPush(user.id, {
        title: routine ? `${String(routine.emoji || '🏋️')} ${String(routine.name || '')} today` : 'Workout planned today',
        body: "It's on your plan — let's go 💪",
        tag: 'day-reminder'
      }).catch(e => console.error('reminder push failed', uid, e.message));
    } catch (e) { console.error('reminder sweep skipped', uid, e.message); }
  }
// Checked every 10s (not 60s) — ticks aren't aligned to the top of the minute, so a 60s
// interval could sit on your target minute for up to 59s before noticing. 10s caps that at ~9s.
}, 10000).unref();

/* ---------- sessions (signed cookie) ---------- */
function sign(payload) {
  const mac = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return payload + '.' + mac;
}
function verifySig(token) {
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const payload = token.slice(0, i), mac = token.slice(i + 1);
  const expect = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  try {
    if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  } catch { return null; }
  return payload;
}
// Session payload is `<uid>:<expiry>:<version>`, where the version is the user's `sv` counter.
// Bumping `sv` (POST /api/logout/all) makes every cookie ever handed out for that account stop
// verifying, which is the only revocation there was before short of deleting ./data/secret and
// signing out the whole instance. Cookies minted before `sv` existed have no third field and are
// read as version 0, matching a user who has never bumped — they stay valid until they expire.
const sessionVersion = user => user.sv || 0;
function makeSession(user) {
  const exp = Date.now() + SESSION_DAYS * 86400000;
  return sign(user.id + ':' + exp + ':' + sessionVersion(user));
}
function readCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(c => {
    const i = c.indexOf('='); return i < 0 ? ['', ''] : [c.slice(0, i).trim(), c.slice(i + 1).trim()];
  }));
}
function readSession(req) {
  const tok = readCookies(req).gymsid;
  if (!tok) return null;
  const payload = verifySig(tok);
  if (!payload) return null;
  const [uid, exp, ver] = payload.split(':');
  if (!uid || +exp < Date.now()) return null;
  const user = userById(uid);
  if (!user) return null;
  if (user.disabled) return null;           // disabled accounts are locked out everywhere
  // Missing third field = pre-versioning cookie = version 0. Anything non-numeric is a malformed
  // payload (it still had to pass the HMAC, so this is belt-and-braces) and is refused outright.
  const claimed = ver === undefined ? 0 : Number(ver);
  if (!Number.isInteger(claimed) || claimed !== sessionVersion(user)) return null;
  return user;
}
// Guard for /api/admin/* — resolves the caller and 401/403s if they aren't an admin.
function requireAdmin(req, res) {
  const user = readSession(req);
  if (!user) { json(res, 401, { error: 'not signed in' }); return null; }
  if (!isAdmin(user)) { json(res, 403, { error: 'forbidden' }); return null; }
  return user;
}
function sessionCookie(user) {
  return `gymsid=${makeSession(user)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly;${SECURE} SameSite=Lax`;
}
const clearCookie = `gymsid=; Path=/; Max-Age=0; HttpOnly;${SECURE} SameSite=Lax`;
// Short-lived, scoped to the Google callback; Lax still travels on Google's top-level redirect back.
const googleStateCookie = (state, maxAge = 300) => `gg_state=${state}; Path=/api/auth/google; Max-Age=${maxAge}; HttpOnly;${SECURE} SameSite=Lax`;
const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/* ---------- challenge store (in-memory, 5 min TTL) ---------- */
const challenges = new Map(); // cid -> {challenge, name?, uid?, exp}
function putChallenge(data) {
  const cid = crypto.randomBytes(16).toString('base64url');
  if (challenges.size >= 20000) challenges.delete(challenges.keys().next().value);   // oldest first
  challenges.set(cid, { ...data, exp: Date.now() + 5 * 60000 });
  return cid;
}
function takeChallenge(cid) {
  const c = challenges.get(cid);
  challenges.delete(cid);
  if (!c || c.exp < Date.now()) return null;
  return c;
}
setInterval(() => { for (const [k, v] of challenges) if (v.exp < Date.now()) challenges.delete(k); }, 60000).unref();

/* ---------- helpers ---------- */
function json(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(extraHeaders || {}) });
  res.end(body);
}
// A 302 to a page of the app (or to Google), optionally setting the session cookie on the way.
function redirect(res, location, cookie) {
  const cookies = [].concat(cookie || []);
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
  res.end();
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    const max = req.bodyLimit || SMALL_BODY;          // set per route by the dispatcher below
    req.on('data', d => {
      size += d.length;
      // answer 413 rather than cutting the connection; the rest of the upload is never read
      if (size > max) { const e = new Error('body too large'); e.status = 413; req.pause(); reject(e); return; }
      chunks.push(d);
    });
    req.on('end', () => {
      let v;
      try { v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; }
      catch { const e = new Error('bad json'); e.status = 400; reject(e); return; }
      // every handler reads fields off the body: `null`, a number or a list is not a request
      if (!v || typeof v !== 'object' || Array.isArray(v)) { const e = new Error('body must be a JSON object'); e.status = 400; reject(e); return; }
      resolve(v);
    });
    req.on('error', reject);
  });
}
const b64uToBuf = s => Buffer.from(s, 'base64url');

/* ---------- live presence (in-memory) ---------- */
// Clients heartbeat /api/activity while a workout is on screen; the admin dashboard reads who's
// live. Purely ephemeral — never persisted. Expires shortly after the last ping.
const presence = new Map();               // uid -> { name, exIdx, exTotal, setsDone, setsTotal, startedAt, updatedAt }
const PRESENCE_TTL = 70000;               // ~3.5× the 20s client heartbeat
function livePresence(uid) {
  const p = presence.get(uid);
  if (!p) return null;
  if (Date.now() - p.updatedAt > PRESENCE_TTL) { presence.delete(uid); return null; }
  return p;
}
setInterval(() => { for (const [k, v] of presence) if (Date.now() - v.updatedAt > PRESENCE_TTL) presence.delete(k); }, 30000).unref();

/* ---------- routes ---------- */
// Deletes an account for good, with everything filed under it: the account, its passkeys, its
// workouts, records, photos, messages and content, its gym seat and its links. Its clients stay,
// without a trainer, and the notes it kept on them go. Throws gym.GymError for a gym owner (the
// gym has to be closed or handed over first). Returns how many clients were left without it.
async function deleteAccount(u) {
  const g = gym.forgetUser(gym.ensureShape(db), u.id);
  const clients = trainer.forgetUser(db, u.id);
  db.users = db.users.filter(x => x.id !== u.id);
  db.creds = db.creds.filter(c => c.userId !== u.id);
  db.subs = db.subs.filter(s => s.userId !== u.id);
  presence.delete(u.id); cancelRestTimer(u.id); reminders.delete(u.id);
  saveDb();
  for (const cid of clients) {
    const name = 'assign-' + safeId(cid) + '.json', f = files.read(name, {});
    if (f.profile && (!f.profile.by || f.profile.by === u.id)) files.write(name, { ...f, profile: null });
  }
  const id = safeId(u.id);
  const names = ['state', 'records', 'assign', 'chat', 'social', 'photos', 'content'].map(k => k + '-' + id + '.json');
  if (g) {
    names.push('gymchat-' + safeId(g.id) + '-' + id + '.json');
    // their days at the gym go; an open retention episode closes as "left"
    const vn = 'visits-' + safeId(g.id) + '.json', vf = files.read(vn, {});
    if (vf.days && vf.days[u.id]) { delete vf.days[u.id]; files.write(vn, vf); }
    const rn = 'retention-' + safeId(g.id) + '.json', rf = files.read(rn, {});
    const open = (rf.episodes || []).find(e => e.userId === u.id && !e.end);
    if (open) { open.end = new Date().toISOString().slice(0, 10); open.outcome = 'left'; files.write(rn, rf); }
    // their seats in classes still to come go to whoever waits; classes they taught lose their teacher
    const cn = 'classes-' + safeId(g.id) + '.json', cf = files.read(cn, null);
    if (cf) { classes.forgetMember(cf, u.id, Date.now(), classes.tzOf(g)); classes.forgetInstructor(cf, u.id); files.write(cn, cf); }
  }
  await Promise.all(names.map(n => files.remove(n)));
  for (const dir of ['content', 'photos']) await fs.promises.rm(path.join(DATA, dir, id), { recursive: true, force: true });
  await fs.promises.rm(path.join(DATA, 'avatars', id), { force: true });
  coachJobs.clearUser(u.id);
  return clients.length;
}

const routes = {
  // public, for uptime monitors: up or not, and nothing about who uses the instance
  'GET /api/health': async (req, res) => json(res, 200, { ok: true }),

  // Public config the login screen needs before anyone is signed in. `coach` is absent unless
  // the instance has both switched the Coach on and successfully connected a provider — the
  // single flag every piece of Coach UI hangs off, so an unconfigured instance is byte-for-byte
  // the app it was before the feature existed.
  'GET /api/config': async (req, res) => {
    const coach = coachConfig.publicConfig();
    json(res, 200, { invite_only: INVITE_ONLY, google: !!GG.googleConfig(), ...(coach ? { coach } : {}) });
  },

  'GET /api/me': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    json(res, 200, { user: publicUser(user) });
  },

  'POST /api/register/options': async (req, res) => {
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 40);
    if (!name) return json(res, 400, { error: 'name required' });
    const code = String(body.code || '').trim().toUpperCase();
    if (INVITE_ONLY && !db.invites.some(i => i.code === code && !i.usedBy && !i.revoked) && !linkCodeOk(code))
      return json(res, 403, { error: 'a valid invite code is required' });
    const uid = crypto.randomBytes(12).toString('base64url');
    const options = await generateRegistrationOptions({
      rpName: RP_NAME, rpID: RP_ID,
      userID: Buffer.from(uid), userName: name, userDisplayName: name,
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
      excludeCredentials: []
    });
    const cid = putChallenge({ challenge: options.challenge, name, uid, code });
    json(res, 200, { cid, options });
  },

  'POST /api/register/verify': async (req, res) => {
    const body = await readBody(req);
    const c = takeChallenge(body.cid);
    if (!c || !c.uid) return json(res, 400, { error: 'challenge expired — try again' });
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: body.credential,
        expectedChallenge: c.challenge,
        expectedOrigin: ORIGIN,
        expectedRPID: RP_ID,
        requireUserVerification: false
      });
    } catch (e) { return json(res, 400, { error: 'verification failed: ' + e.message }); }
    if (!verification.verified) return json(res, 400, { error: 'not verified' });
    const { credential } = verification.registrationInfo;
    if (db.creds.find(x => x.id === credential.id)) return json(res, 409, { error: 'credential already registered' });
    // Re-check the invite at the last moment (it may have been used/revoked since options), then burn it.
    let invite = null;
    if (INVITE_ONLY) {
      invite = db.invites.find(i => i.code === c.code && !i.usedBy && !i.revoked);
      if (!invite && !linkCodeOk(c.code)) return json(res, 403, { error: 'invite code is no longer valid — ask for a new one' });
    }
    const user = { id: c.uid, name: c.name, created: new Date().toISOString() };
    if (invite) { user.invitedBy = invite.code; invite.usedBy = user.id; invite.usedAt = user.created; }
    // A trainer's link let them in instead: it now belongs to this profile, which still has to
    // accept it (Join), and it cannot sign anyone else up.
    else if (INVITE_ONLY) claimLinkCode(user, c.code);
    db.users.push(user);
    db.creds.push({
      id: credential.id, userId: user.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter || 0,
      transports: body.credential?.response?.transports || []
    });
    saveDb();
    json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(user) });
  },

  'POST /api/login/options': async (req, res) => {
    const options = await generateAuthenticationOptions({
      rpID: RP_ID, userVerification: 'preferred', allowCredentials: []
    });
    const cid = putChallenge({ challenge: options.challenge });
    json(res, 200, { cid, options });
  },

  'POST /api/login/verify': async (req, res) => {
    const body = await readBody(req);
    const c = takeChallenge(body.cid);
    if (!c) return json(res, 400, { error: 'challenge expired — try again' });
    const cred = db.creds.find(x => x.id === body.credential?.id);
    if (!cred) return json(res, 404, { error: 'unknown passkey — create a profile first' });
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: body.credential,
        expectedChallenge: c.challenge,
        expectedOrigin: ORIGIN,
        expectedRPID: RP_ID,
        requireUserVerification: false,
        credential: {
          id: cred.id,
          publicKey: b64uToBuf(cred.publicKey),
          counter: cred.counter,
          transports: cred.transports
        }
      });
    } catch (e) { return json(res, 400, { error: 'verification failed: ' + e.message }); }
    if (!verification.verified) return json(res, 400, { error: 'not verified' });
    cred.counter = verification.authenticationInfo.newCounter;
    saveDb();
    const user = userById(cred.userId);
    if (!user) return json(res, 500, { error: 'user missing' });
    if (user.disabled) return json(res, 403, { error: 'this account has been disabled' });
    json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(user) });
  },

  // Sign in with Google. Start: from the sign-in screen (a new or returning person, with an invite
  // code if the instance needs one), or from Settings with ?link=1 by someone already signed in.
  // The state, PKCE verifier and nonce wait on the server for five minutes.
  'GET /api/auth/google/start': async (req, res) => {
    const g = GG.googleConfig();
    if (!g) return json(res, 404, { error: 'not available' });
    const url = new URL(req.url, 'http://x');
    const linking = url.searchParams.get('link') === '1';
    const me = linking ? readSession(req) : null;
    if (linking && !me) return redirect(res, '/#/settings?google=signin');
    const { verifier, challenge } = GG.pkce();
    const nonce = crypto.randomBytes(16).toString('base64url');
    const state = putChallenge({ google: true, link: me ? me.id : null, nonce, verifier, code: String(url.searchParams.get('code') || '').trim().toUpperCase() });
    // The state is also kept in this browser: the callback only accepts it from the browser that
    // started the flow, so a link someone else started can't sign you in or attach your Google.
    redirect(res, GG.authUrl({ clientId: g.id, redirectUri: ORIGIN + '/api/auth/google/callback', state, challenge, nonce }), googleStateCookie(state));
  },

  'GET /api/auth/google/callback': async (req, res) => {
    const g = GG.googleConfig();
    const url = new URL(req.url, 'http://x');
    const mine = readCookies(req).gg_state;
    // the state cookie has done its job either way; clear it if this browser had one
    const go = (to, cookie) => redirect(res, to, (mine ? [googleStateCookie('', 0)] : []).concat(cookie || []));
    const fail = why => go('/#/login?google=' + why);
    if (!g) return fail('off');
    const state = url.searchParams.get('state');
    if (!state || !mine || !safeEqual(mine, state)) return fail('expired');
    const c = takeChallenge(state);
    if (!c || !c.google) return fail('expired');
    if (url.searchParams.get('error') || !url.searchParams.get('code')) return fail('cancelled');
    let claims;
    try {
      const tok = await GG.exchangeCode({ clientId: g.id, secret: g.secret, redirectUri: ORIGIN + '/api/auth/google/callback', code: url.searchParams.get('code'), verifier: c.verifier });
      claims = GG.checkClaims(tok, { clientId: g.id, nonce: c.nonce });
    } catch (e) { console.error('google sign-in refused:', e.message); return fail('failed'); }
    const linked = db.users.find(u => u.google === claims.sub);
    if (c.link) {
      const me = userById(c.link);
      if (!me) return fail('failed');
      // linking is for the person still signed in on this browser, not whoever started it
      if (readSession(req)?.id !== me.id) return go('/#/settings?google=signin');
      if (linked && linked.id !== me.id) return go('/#/settings?google=taken');
      me.google = claims.sub; saveDb();
      return go('/#/settings?google=linked');
    }
    if (linked) {
      if (linked.disabled) return fail('disabled');
      return go('/#/home', sessionCookie(linked));
    }
    // a new profile: the same rules as a passkey sign-up on this instance
    let invite = null;
    if (INVITE_ONLY) {
      invite = db.invites.find(i => i.code === c.code && !i.usedBy && !i.revoked);
      if (!invite && !linkCodeOk(c.code)) return fail('invite');
    }
    const user = { id: crypto.randomBytes(12).toString('base64url'), name: String(claims.given_name || claims.name || 'Trainnery').trim().slice(0, 40) || 'Trainnery', created: new Date().toISOString(), google: claims.sub };
    if (invite) { user.invitedBy = invite.code; invite.usedBy = user.id; invite.usedAt = user.created; }
    else if (INVITE_ONLY) claimLinkCode(user, c.code);
    db.users.push(user);
    saveDb();
    go('/#/home', sessionCookie(user));
  },

  'POST /api/logout': async (req, res) => json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie }),

  // "Sign out everywhere" — bumps this user's session version, which invalidates every cookie
  // ever issued for the account, on every device, including a copy someone else walked off with.
  // The caller's own cookie is cleared here too, so the browser doing it doesn't sit on a token
  // it no longer accepts. Passkeys are untouched: signing back in works immediately.
  // Deleting your own account (App Store 5.1.1(v), Google Play's account-deletion policy): the same
  // deletion an admin can run, started by the person, who confirms it explicitly. The session
  // cookie is cleared with it. Admins can't do it to themselves; a gym owner closes the gym first.
  'POST /api/me/delete': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    const body = await readBody(req);
    if (body.confirm !== 'delete my account') return json(res, 400, { error: 'confirmation missing' });
    if (isAdmin(user)) return json(res, 400, { error: 'an admin account cannot delete itself' });
    try { await deleteAccount(user); }
    catch (e) { if (e instanceof gym.GymError) return json(res, 409, { error: e.message, code: 'owns_gym' }); throw e; }
    json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
  },

  'POST /api/logout/all': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    user.sv = sessionVersion(user) + 1;
    saveDb();
    json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
  },

  'GET /api/data': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    json(res, 200, { state: readState(user.id) });
  },

  'PUT /api/data': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    const body = await readBody(req);
    if (!body.state || typeof body.state !== 'object' || Array.isArray(body.state)) return json(res, 400, { error: 'state required' });
    // The blob is the user's own, but the server reads parts of it back (reminders, the trainer's
    // view, the Coach), so those parts must at least have the shape that code expects.
    const bad = STATE_ARRAYS.find(k => body.state[k] != null && !Array.isArray(body.state[k]))
      || STATE_OBJECTS.find(k => body.state[k] != null && (typeof body.state[k] !== 'object' || Array.isArray(body.state[k])));
    if (bad) return json(res, 400, { error: `state.${bad} has the wrong type` });
    delete body.state.active;              // in-progress workouts stay device-local
    writeState(user.id, body.state);
    json(res, 200, { ok: true, ts: body.state._ts || null });
  },

  'GET /api/push/public-key': async (req, res) => json(res, 200, { key: vapid.publicKey }),

  'POST /api/push/subscribe': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    const body = await readBody(req);
    const sub = cleanSubscription(body.subscription);
    if (!sub) return json(res, 400, { error: 'invalid subscription' });
    // Same endpoint = same browser: whoever subscribes it last owns it (a shared device that
    // changed account). Each account keeps its newest MAX_SUBS_PER_USER devices.
    db.subs = db.subs.filter(s => s.endpoint !== sub.endpoint);
    db.subs.push({ userId: user.id, endpoint: sub.endpoint, keys: sub.keys, created: new Date().toISOString() });
    const mine = db.subs.filter(s => s.userId === user.id);
    if (mine.length > MAX_SUBS_PER_USER) {
      const drop = new Set(mine.slice(0, mine.length - MAX_SUBS_PER_USER));
      db.subs = db.subs.filter(s => !drop.has(s));
    }
    saveDb();
    noteReminder(user.id, readState(user.id));   // a reminder set before subscribing starts firing now
    json(res, 200, { ok: true });
  },

  'POST /api/push/unsubscribe': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    const body = await readBody(req);
    db.subs = db.subs.filter(s => !(s.userId === user.id && s.endpoint === body.endpoint));
    saveDb();
    json(res, 200, { ok: true });
  },

  'POST /api/push/test': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    await sendPush(user.id, { title: 'openGym', body: 'Test notification ✅ — this is what alerts look like.', tag: 'test' });
    json(res, 200, { ok: true });
  },

  'POST /api/push/rest-timer': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    const body = await readBody(req);
    const sec = Math.max(1, Math.min(3600, Math.round(+body.seconds || 0)));
    if (!sec) return json(res, 400, { error: 'seconds required' });
    scheduleRestTimer(user.id, sec);
    json(res, 200, { ok: true });
  },

  'POST /api/push/rest-timer/cancel': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    cancelRestTimer(user.id);
    json(res, 200, { ok: true });
  },

  // Live-workout heartbeat: client pings while a workout is on screen; { active:false } drops it.
  'POST /api/activity': async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    const body = await readBody(req);
    if (body.active) {
      presence.set(user.id, {
        name: String(body.name || '').slice(0, 60),
        exIdx: +body.exIdx || 0, exTotal: +body.exTotal || 0,
        setsDone: +body.setsDone || 0, setsTotal: +body.setsTotal || 0,
        startedAt: +body.startedAt || Date.now(),
        updatedAt: Date.now()
      });
    } else presence.delete(user.id);
    json(res, 200, { ok: true });
  },

  /* ---------- admin dashboard ---------- */
  // One row per user, cheap enough for a personal instance (reads each state file once).
  'GET /api/admin/users': async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const users = db.users.map(u => {
      const S = trainer.cleanState(readState(u.id));   // state saved before PUT checked its shape
      const workouts = S.workouts;
      const last = workouts[workouts.length - 1];
      return {
        id: u.id, name: u.name, created: u.created || null,
        disabled: !!u.disabled, admin: isAdmin(u), invitedBy: u.invitedBy || null, demo: !!u.demo,
        trainer: trainer.isTrainer(u) ? trainer.planOf(u) : null,
        gym: gym.roleOf(db, u),
        clients: trainer.clientIdsOf(db, u.id).length,
        workouts: workouts.length,
        lastWorkout: last ? last.d : null,
        lastSync: S._ts || null,
        hasPush: db.subs.some(s => s.userId === u.id),
        live: livePresence(u.id)
      };
    });
    json(res, 200, { users, invite_only: INVITE_ONLY, now: Date.now() });
  },

  // Drill-down: full workout history + body-weight log for one user.
  'GET /api/admin/user': async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const id = new URL(req.url, 'http://x').searchParams.get('id');
    const u = userById(id);
    if (!u) return json(res, 404, { error: 'no such user' });
    const S = trainer.cleanState(readState(u.id));
    json(res, 200, {
      user: { id: u.id, name: u.name, created: u.created || null, disabled: !!u.disabled, admin: isAdmin(u), invitedBy: u.invitedBy || null, demo: !!u.demo,
        trainer: trainer.isTrainer(u) ? trainer.planOf(u) : null, clients: trainer.clientIdsOf(db, u.id).length,
        gym: (g => g ? { name: g.name, plan: g.plan, brand: g.brand || null } : null)(gym.ownedGym(db, u.id)), gymRole: gym.roleOf(db, u) },
      unit: S.unit || 'kg',
      lastSync: S._ts || null,
      routines: S.routines.map(r => ({ id: r.id, name: r.name, emoji: r.emoji, count: (Array.isArray(r.ex) ? r.ex : []).length })),
      bodyweight: S.bodyweight,
      workouts: S.workouts.slice().reverse()   // newest first for display
    });
  },

  'POST /api/admin/user/disable': async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const body = await readBody(req);
    const u = userById(body.id);
    if (!u) return json(res, 404, { error: 'no such user' });
    if (isAdmin(u)) return json(res, 400, { error: 'cannot disable an admin' });
    u.disabled = !!body.disabled;
    if (u.disabled) {
      // every cookie issued so far dies now, so re-enabling later doesn't revive them
      // (including one someone else walked off with)
      u.sv = sessionVersion(u) + 1;
      // locked out everywhere means the server stops acting for them too: no "training now",
      // no pushes to their devices, no rest timer still counting
      presence.delete(u.id);
      cancelRestTimer(u.id);
      db.subs = db.subs.filter(s => s.userId !== u.id);
      reminders.delete(u.id);
    }
    saveDb();
    json(res, 200, { ok: true, id: u.id, disabled: u.disabled });
  },

  // Deletes an account and everything filed under it: passkeys, devices, workouts, records,
  // chats, photos, content, its gym seat and its links. Its clients stay, without a trainer.
  // Admins, yourself and gym owners (close the gym first) are refused.
  'POST /api/admin/user/delete': async (req, res) => {
    const admin = requireAdmin(req, res); if (!admin) return;
    const body = await readBody(req);
    const u = userById(body.id);
    if (!u) return json(res, 404, { error: 'no such user' });
    if (u.id === admin.id || isAdmin(u)) return json(res, 400, { error: 'cannot delete an admin' });
    let clients;
    try { clients = await deleteAccount(u); }
    catch (e) { if (e instanceof gym.GymError) return json(res, 409, { error: e.message, code: 'owns_gym' }); throw e; }
    json(res, 200, { ok: true, id: u.id, clients });
  },

  'GET /api/admin/invites': async (req, res) => {
    if (!requireAdmin(req, res)) return;
    // resolve usedBy uid → name for display
    const invites = db.invites.map(i => ({
      ...i, usedByName: i.usedBy ? (userById(i.usedBy) || {}).name || null : null
    }));
    json(res, 200, { invites, invite_only: INVITE_ONLY });
  },

  'POST /api/admin/invites/new': async (req, res) => {
    const admin = requireAdmin(req, res); if (!admin) return;
    const body = await readBody(req);
    let code;
    // 16 hex chars = 64 bits, up from 8 chars / 32 bits. The app has no rate limiting by design
    // (that's the reverse proxy's job) and /api/register/options tells a caller whether a code is
    // good, so the code itself has to be the thing that isn't worth guessing. Codes already in
    // db.json keep working — validation is an exact string compare, never a length or format check.
    do { code = crypto.randomBytes(8).toString('hex').toUpperCase(); } while (db.invites.some(i => i.code === code));
    const invite = { code, note: String(body.note || '').slice(0, 60), createdBy: admin.id, created: new Date().toISOString() };
    db.invites.push(invite);
    saveDb();
    json(res, 200, { invite });
  },

  'POST /api/admin/invites/revoke': async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const body = await readBody(req);
    const inv = db.invites.find(i => i.code === String(body.code || '').toUpperCase());
    if (!inv) return json(res, 404, { error: 'no such code' });
    if (inv.usedBy) return json(res, 400, { error: 'already used — cannot revoke' });
    db.invites = db.invites.filter(i => i.code !== inv.code);
    saveDb();
    json(res, 200, { ok: true });
  },

  /* ---------- AI Coach ---------- */
  // Routes live in coach/routes.js and are handed the helpers above rather than importing
  // them: they are closures over db and SECRET, and passing them in keeps that module free of
  // a cycle. Every one of them is inert while the feature is unconfigured.
  ...coachRoutes({ json, readBody, readSession, requireAdmin }),

  /* ---------- trainers and clients (Trainnery) ---------- */
  ...trainerRoutes({ json, readBody, readSession, requireAdmin, getDb: () => db, saveDb, readState, writeState, userById, files, dataDir: DATA, sendPush })
};

/* ---------- Coach: boot recovery, notifications, scheduled reviews ---------- */
// A job that was running when the process died is not coming back; say so rather than leaving
// a spinner that never resolves.
coachJobs.recoverOnBoot();
// A ready proposal is the one Coach event worth a notification. Failures and "nothing to
// change" stay silent on purpose (FR-38/E4).
coachJobs.setProposalHook((uid, pending) => {
  const n = (pending?.changes || []).length;
  if (!n) return;
  sendPush(uid, {
    title: 'Your Coach has been reading',
    body: n === 1 ? '1 suggestion after this week' : `${n} suggestions after this week`,
    tag: 'coach-proposal', url: '#/coach'
  });
});
// A disabled account gets no scheduled reviews: they would spend the owner's provider on data
// its owner can no longer see.
startCadence({ users: () => db.users.filter(u => !u.disabled), userNow });

// Per visitor (lib/security.js): sign-in, sign-up and invite links are where guessing would
// happen, so they get a tight budget; everything else a generous one that a gym full of clients
// on one Wi-Fi never reaches.
const AUTH_ROUTES = /^(POST \/api\/(register|login)\/|GET \/api\/invite$|POST \/api\/invite\/accept$|GET \/api\/auth\/google\/)/;
const limits = {
  auth: createLimiter({ limit: 20, windowMs: 60000 }),
  write: createLimiter({ limit: 300, windowMs: 60000 }),
  read: createLimiter({ limit: 900, windowMs: 60000 })
};

const server = http.createServer(async (req, res) => {
  // A request-target the URL parser refuses (e.g. '//[') is a bad request, never a crash: the
  // parse used to sit outside the try below, and its rejection took the whole process down.
  let url;
  try { url = new URL(req.url, 'http://x'); }
  catch { return json(res, 400, { error: 'bad request' }, { Connection: 'close' }); }
  const key = req.method + ' ' + url.pathname;
  const handler = routes[key];
  if (!handler) return json(res, 404, { error: 'not found' });
  if (crossSiteWrite(req, ORIGIN)) return json(res, 403, { error: 'forbidden' });
  const ip = clientIp(req);
  const wait = (AUTH_ROUTES.test(key) && limits.auth.take(ip)) || (req.method === 'GET' ? limits.read : limits.write).take(ip);
  if (wait) return json(res, 429, { error: 'too many requests — try again in a minute' }, { 'Retry-After': String(wait) });
  req.bodyLimit = LARGE_BODIES.has(key) ? MAX_BODY : SMALL_BODY;
  try { await handler(req, res); }
  catch (e) {
    // a refused request body (too large, not JSON) is the caller's mistake, not a crash
    if (e.status && !res.headersSent) return json(res, e.status, { error: e.message }, { Connection: 'close' });
    console.error(key, e);
    if (!res.headersSent) json(res, 500, { error: 'server error' });
  }
}).listen(PORT, () => console.log(`gym-api on :${PORT} (rpID=${RP_ID}, origin=${ORIGIN})`));

// Last line of defence: a rejection nobody awaited is logged, not a reason to drop every
// signed-in user's connection. (Node's default since v15 is to exit.)
process.on('unhandledRejection', e => console.error('unhandled rejection:', e));

// A deploy stops the container with SIGTERM: finish the writes still in flight, then exit.
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => {
  server.close();
  if (dbDirty) { dbDirty = false; files.write('db.json', db); }
  await files.flush();
  process.exit(0);
});
