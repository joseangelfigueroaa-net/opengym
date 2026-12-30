/* Audit run 2 (Dec 2026) regressions that need no server: the rate limiter's visitor address and
 * what a trainer sees of a client's comments and reactions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { clientIp, isCloudflare } from '../lib/security.js';
import { summaryFor } from '../trainer/social.js';

const req = headers => ({ headers, socket: { remoteAddress: '10.0.4.4' } });

test('limiter: behind Traefik + nginx, CF-Connecting-IP counts only when the peer is Cloudflare', () => {
  // the production shape: Traefik wrote the Cloudflare edge, nginx appended Traefik
  assert.equal(clientIp(req({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '172.70.82.59, 10.0.4.4' }), 2), '203.0.113.7');
  // someone straight at the origin forging the header: their own address is the key
  assert.equal(clientIp(req({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '198.51.100.9, 10.0.4.4' }), 2), '198.51.100.9');
  // a forged X-Forwarded-For prefix never reaches the trusted tail
  assert.equal(clientIp(req({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '172.70.82.59, 198.51.100.9, 10.0.4.4' }), 2), '198.51.100.9');
  // nginx alone (self-hosted compose)
  assert.equal(clientIp(req({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9, 198.51.100.9' }), 1), '198.51.100.9');
  // unset: the old behaviour, which the API tests rely on
  assert.equal(clientIp(req({ 'cf-connecting-ip': '1.2.3.4' }), 0), '1.2.3.4');
});

test('limiter: Cloudflare ranges, both families', () => {
  assert.ok(isCloudflare('172.70.82.59'));
  assert.ok(isCloudflare('::ffff:104.16.1.1'));
  assert.ok(isCloudflare('2606:4700::1'));
  assert.ok(!isCloudflare('198.51.100.9'));
  assert.ok(!isCloudflare('not an ip'));
});

test('social: a new trainer sees only their own and the client\'s comments and reactions', () => {
  const file = {
    comments: { r1: [{ id: 'a', by: 'old', text: 'old trainer' }, { id: 'b', by: 'new', text: 'mine' }], r2: [{ id: 'c', by: 'old', text: 'x' }] },
    reactions: { 'w:1': [{ by: 'old', e: '🔥' }, { by: 'c', e: '💪' }] }
  };
  const seen = summaryFor(file, 'new', 'c');
  assert.deepEqual(seen.comments, { r1: [{ id: 'b', by: 'new', text: 'mine' }] });
  assert.deepEqual(seen.reactions, { 'w:1': [{ by: 'c', e: '💪' }] });
  assert.equal(summaryFor(file, 'c', 'c').comments.r2.length, 1, 'the client still sees all of it');
});
