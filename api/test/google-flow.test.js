/* Google sign-in flow (audit run 2): the state Google returns is only accepted from the browser
 * that started the flow. Runs the real API with dummy Google settings; nothing here reaches
 * Google, because every callback below is refused (or cancelled) before the code exchange. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gflow-'));
const PORT = 3990 + Math.floor(Math.random() * 9);
const BASE = 'http://127.0.0.1:' + PORT;
fs.writeFileSync(path.join(DATA, 'secret'), 'e'.repeat(64));
fs.writeFileSync(path.join(DATA, 'db.json'), JSON.stringify({ users: [], creds: [], subs: [], invites: [], links: [] }));

let server;
test.before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), ORIGIN: 'http://localhost:' + PORT, RP_ID: 'localhost',
      GOOGLE_CLIENT_ID: 'dummy.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'dummy' }
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('API did not start')), 15000);
    server.stdout.on('data', d => { if (String(d).includes('gym-api on')) { clearTimeout(t); resolve(); } });
    server.on('exit', c => reject(new Error('API exited ' + c)));
  });
});
test.after(() => { server?.kill(); });

const go = (url, headers = {}) => fetch(BASE + url, { redirect: 'manual', headers: { 'CF-Connecting-IP': '203.0.113.' + Math.floor(Math.random() * 250 + 1), ...headers } });

async function start() {
  const r = await go('/api/auth/google/start');
  assert.equal(r.status, 302);
  const state = new URL(r.headers.get('location')).searchParams.get('state');
  const set = r.headers.get('set-cookie') || '';
  assert.match(set, new RegExp('gg_state=' + state + ';'), 'the state is kept in this browser');
  assert.match(set, /HttpOnly/);
  assert.match(set, /Path=\/api\/auth\/google/);
  return state;
}

test('google: a callback without this browser\'s state cookie is refused', async () => {
  const state = await start();
  const r = await go('/api/auth/google/callback?state=' + state + '&code=c');
  assert.match(r.headers.get('location'), /google=expired/);
  assert.ok(!(r.headers.get('set-cookie') || '').includes('gymsid=e'), 'no session');
});

test('google: a state cookie from another flow does not match', async () => {
  const mine = await start(), theirs = await start();
  const r = await go('/api/auth/google/callback?state=' + theirs + '&code=c', { Cookie: 'gg_state=' + mine });
  assert.match(r.headers.get('location'), /google=expired/);
});

test('google: the browser that started the flow gets past the check, and the cookie is cleared', async () => {
  const state = await start();
  const r = await go('/api/auth/google/callback?state=' + state + '&error=access_denied', { Cookie: 'gg_state=' + state });
  assert.match(r.headers.get('location'), /google=cancelled/, 'reached the step after the state check');
  assert.match(r.headers.get('set-cookie') || '', /gg_state=; .*Max-Age=0/);
});
