/* Request-level guards for the API (Trainnery): who is asking, how often, and from where.
 *
 * Trainnery runs behind Cloudflare and Coolify's Traefik, then the web container's nginx, so the
 * socket address is a proxy's. Cloudflare's CF-Connecting-IP is the visitor; X-Forwarded-For's
 * first hop is the fallback. Both can be forged by someone who reaches the server without going
 * through Cloudflare: they could then pick a fresh bucket per request, or spend someone else's.
 * That is closed at the edge, not here — the origin must only accept Cloudflare (host firewall
 * on Cloudflare's ranges, or Authenticated Origin Pulls). What this file does guarantee is that
 * rotating keys cannot grow memory without bound (MAX_KEYS), and, with PROXY_HOPS set, that a
 * forged CF-Connecting-IP from a request that did not come through Cloudflare is ignored.
 */
import net from 'node:net';

const MAX_KEYS = 50000;

// Cloudflare's published edge ranges (https://www.cloudflare.com/ips/). CF-Connecting-IP is only
// believed when the peer our own proxies saw is one of these.
const CLOUDFLARE = new net.BlockList();
for (const r of ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'])
  CLOUDFLARE.addSubnet(r.split('/')[0], +r.split('/')[1], 'ipv4');
for (const r of ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32'])
  CLOUDFLARE.addSubnet(r.split('/')[0], +r.split('/')[1], 'ipv6');
export function isCloudflare(ip) {
  const a = String(ip || '').replace(/^::ffff:(?=\d+\.)/, '');
  const v = net.isIP(a);
  return v ? CLOUDFLARE.check(a, v === 4 ? 'ipv4' : 'ipv6') : false;
}

// PROXY_HOPS: how many proxies of our own sit in front of the API and append to X-Forwarded-For.
// Coolify: Traefik (which drops whatever X-Forwarded-For the visitor sent and writes the address it
// saw) then nginx = 2. The plain docker-compose: nginx only = 1. Their entries are the trustworthy
// tail of the header; the first of them is the peer that reached us. When that peer is a
// Cloudflare edge, CF-Connecting-IP is the visitor; otherwise the peer itself is, and a forged
// CF-Connecting-IP from someone who skipped Cloudflare buys nothing. 0 (unset): the old behaviour.
const HOPS = Math.max(0, Math.floor(Number(process.env.PROXY_HOPS) || 0));

export function clientIp(req, hops = HOPS) {
  const cf = req.headers['cf-connecting-ip'];
  if (hops > 0) {
    const chain = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
    const peer = chain.length >= hops ? chain[chain.length - hops] : String(req.socket?.remoteAddress || 'unknown');
    return cf && isCloudflare(peer) ? String(cf).trim() : peer;
  }
  if (cf) return String(cf).trim();
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return String(req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown');
}

/** Fixed-window counter per key. `take` answers 0 when allowed, else the seconds to wait. */
export function createLimiter({ limit, windowMs }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, h] of hits) if (now - h.start >= windowMs) hits.delete(k);
  }, windowMs).unref();
  return {
    take(key, now = Date.now()) {
      let h = hits.get(key);
      if (!h || now - h.start >= windowMs) {
        h = { start: now, n: 0 };
        hits.delete(key);
        // a full table drops its oldest window (Maps iterate in insertion order)
        if (hits.size >= MAX_KEYS) hits.delete(hits.keys().next().value);
        hits.set(key, h);
      }
      h.n++;
      return h.n <= limit ? 0 : Math.max(1, Math.ceil((h.start + windowMs - now) / 1000));
    }
  };
}

/** A state-changing request from another site is refused; same-site fetches send our Origin. */
export function crossSiteWrite(req, origin) {
  if (req.method === 'GET' || req.method === 'HEAD') return false;
  const o = req.headers.origin;
  return !!o && o !== origin;
}
