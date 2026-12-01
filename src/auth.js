'use strict';
const crypto = require('node:crypto');

const COOKIE_NAME = 'advent_admin';
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_GLOBAL_MAX_FAILURES = 30;
const GLOBAL_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_TRACKED_IPS = 10000;
const SALT_BYTES = 16;
const KEY_BYTES = 64;

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    // Node defaults: N=16384, r=8, p=1.
    crypto.scrypt(password, salt, KEY_BYTES, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(plain) {
  if (typeof plain !== 'string') throw new TypeError('password must be a string');
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scryptAsync(plain, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(plain, stored) {
  try {
    if (typeof plain !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, saltHex, hashHex] = parts;
    if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return false;
    if (saltHex.length !== SALT_BYTES * 2 || hashHex.length !== KEY_BYTES * 2) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = await scryptAsync(plain, Buffer.from(saltHex, 'hex'));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function safeEqualStrings(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function normaliseIp(ip) {
  if (typeof ip !== 'string' || ip === '') throw new TypeError('login: ip must be a non-empty string');
  const lower = ip.toLowerCase();
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  return m ? m[1] : lower;
}

function empty(res, status) {
  res.statusCode = status;
  res.end();
}

/**
 * Rate limiting: fixed window per IP. The window starts at an IP's first
 * failure and lasts 15 minutes; MAX_FAILURES failures inside it lock the IP
 * out (429, no password check) until the window ends. A success clears the
 * IP's entry. Expired entries are swept on every login call, and the map is
 * capped (oldest-inserted entry evicted first).
 *
 * Global ceiling: a reverse proxy that trusts a client-supplied X-Real-IP lets
 * such a client pick the address the app sees and dodge the per-IP limit. On top
 * of it, more than globalMaxFailures (default 30) failed logins from ALL
 * clients inside a fixed 15-minute window (starting at the window's first
 * failure) make every login 429 (even the right password, no scrypt) until
 * the window ends. A success never resets the global count (it only gives
 * back its own reservation).
 */
function createAuth({ secret, passwordHash, now = () => new Date(), secureCookie = false, maxTrackedIps = DEFAULT_MAX_TRACKED_IPS, globalMaxFailures = DEFAULT_GLOBAL_MAX_FAILURES } = {}) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('createAuth: secret must be a string of at least 32 characters');
  }
  if (typeof passwordHash !== 'string' || !passwordHash.startsWith('scrypt$')) {
    throw new Error('createAuth: passwordHash must be a string starting with "scrypt$"');
  }
  const failures = new Map(); // ip -> { count, windowStart }
  let globalWindow = null; // { count, windowStart } across all clients

  const nowMs = () => now().getTime();
  const sign = (expiryMs) => crypto.createHmac('sha256', secret).update(`${COOKIE_NAME}|${expiryMs}`).digest('base64url');

  function sweep(t) {
    for (const [ip, f] of failures) {
      if (t - f.windowStart >= FAILURE_WINDOW_MS) failures.delete(ip);
      else break; // insertion order == windowStart order, rest are newer
    }
  }

  function isLimited(ip, t) {
    const f = failures.get(ip);
    return !!f && t - f.windowStart < FAILURE_WINDOW_MS && f.count >= MAX_FAILURES;
  }

  function recordFailure(ip, t) {
    const f = failures.get(ip);
    if (f && t - f.windowStart < FAILURE_WINDOW_MS) {
      f.count += 1;
      return;
    }
    failures.delete(ip);
    failures.set(ip, { count: 1, windowStart: t });
    while (failures.size > maxTrackedIps) {
      failures.delete(failures.keys().next().value);
    }
  }

  function globalLimited(t) {
    return !!globalWindow && t - globalWindow.windowStart < GLOBAL_FAILURE_WINDOW_MS && globalWindow.count >= globalMaxFailures;
  }

  // Returns the window object the attempt was reserved in.
  function reserveGlobal(t) {
    if (!globalWindow || t - globalWindow.windowStart >= GLOBAL_FAILURE_WINDOW_MS) {
      globalWindow = { count: 0, windowStart: t };
    }
    globalWindow.count += 1;
    return globalWindow;
  }

  function cookieAttrs(maxAge) {
    return `HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`;
  }

  async function login(password, ip) {
    const key = normaliseIp(ip);
    sweep(nowMs());
    if (isLimited(key, nowMs())) return { ok: false, status: 429 };
    // Reserve the attempt synchronously, before any await, so concurrent
    // requests cannot all pass the limit check. It counts as a failure until
    // the password verifies, at which point the entry is cleared.
    if (globalLimited(nowMs())) return { ok: false, status: 429 };
    recordFailure(key, nowMs());
    const reserved = reserveGlobal(nowMs());
    const ok = await verifyPassword(password, passwordHash);
    const t = nowMs();
    if (!ok) return { ok: false, status: 401 };
    failures.delete(key);
    // Give back only this attempt's own global reservation; never reset the count.
    if (reserved.count > 0) reserved.count -= 1;
    const expiry = t + SESSION_MS;
    return { ok: true, cookie: `${COOKIE_NAME}=${expiry}.${sign(expiry)}; ${cookieAttrs(SESSION_MS / 1000)}` };
  }

  function tokenFromRequest(req) {
    const header = req.headers && req.headers.cookie;
    if (typeof header !== 'string') return null;
    for (const part of header.split(';')) {
      const i = part.indexOf('=');
      if (i === -1) continue;
      if (part.slice(0, i).trim() === COOKIE_NAME) return part.slice(i + 1).trim();
    }
    return null;
  }

  function validToken(token) {
    if (typeof token !== 'string') return false;
    const m = /^(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) return false;
    if (!safeEqualStrings(m[2], sign(m[1]))) return false;
    const expiry = Number(m[1]);
    const t = nowMs();
    // Upper bound guards against tokens minted while the clock was far ahead.
    return expiry > t && expiry <= t + SESSION_MS + 60 * 1000;
  }

  function requireSession(req, res, next) {
    if (!validToken(tokenFromRequest(req))) return empty(res, 401);
    return next();
  }

  function logout(res) {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; ${cookieAttrs(0)}`);
  }

  function requireSameOrigin(req, res, next) {
    const method = String(req.method || '').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const headers = req.headers || {};
    const origin = headers.origin;
    if (origin !== undefined) {
      let originHost;
      try {
        const u = new URL(origin);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('scheme');
        originHost = u.host.toLowerCase();
      } catch {
        return empty(res, 403);
      }
      const host = typeof headers.host === 'string' ? headers.host.toLowerCase() : null;
      if (host === null || originHost !== host) return empty(res, 403);
      return next();
    }
    const site = headers['sec-fetch-site'];
    if (site === 'same-origin' || site === 'none') return next();
    return empty(res, 403);
  }

  return { login, requireSession, requireSameOrigin, logout, _trackedIps: () => failures.size };
}

module.exports = { hashPassword, verifyPassword, createAuth };
