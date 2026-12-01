const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { hashPassword, verifyPassword, createAuth } = require('../src/auth');

const SECRET = 's'.repeat(40);
const PASSWORD = 'correct horse battery staple';
const MIN = 60 * 1000;

let hashPromise;
const getHash = () => (hashPromise ||= hashPassword(PASSWORD));

function makeClock(startMs = Date.UTC(2026, 11, 1, 12, 0, 0)) {
  let t = startMs;
  return { now: () => new Date(t), advance: (ms) => { t += ms; }, ms: () => t };
}

async function setup(opts = {}) {
  const clock = makeClock();
  const auth = createAuth({ secret: SECRET, passwordHash: await getHash(), now: clock.now, ...opts });
  return { auth, clock };
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    end(b) { this.body = b; this.ended = true; return this; },
  };
}

function run(mw, req) {
  const res = mockRes();
  let nexted = false;
  mw({ method: 'GET', headers: {}, ...req }, res, () => { nexted = true; });
  return { res, nexted };
}

const cookieValue = (setCookie) => setCookie.split(';')[0].split('=').slice(1).join('=');

test('hash round-trips and has the expected format', async () => {
  const h = await hashPassword('hunter2');
  assert.match(h, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(await verifyPassword('hunter2', h), true);
});

test('two hashes of the same password differ (random salt)', async () => {
  assert.notEqual(await hashPassword('x'), await hashPassword('x'));
});

test('wrong password is false', async () => {
  const h = await getHash();
  assert.equal(await verifyPassword('nope', h), false);
});

test('malformed stored hash or non-string input is false, never throws', async () => {
  const h = await getHash();
  const [, salt, hash] = h.split('$');
  const bad = [
    '', 'garbage', 'scrypt$', 'scrypt$zz$zz', `bcrypt$${salt}$${hash}`,
    `scrypt$${salt}`, `scrypt$${salt}$${hash.slice(2)}`, `scrypt$${salt.slice(2)}$${hash}`,
    `scrypt$${salt}$${hash}$extra`, null, undefined, 42, {},
  ];
  for (const b of bad) assert.equal(await verifyPassword(PASSWORD, b), false, String(b));
  assert.equal(await verifyPassword(null, h), false);
  assert.equal(await verifyPassword(undefined, h), false);
  assert.equal(await verifyPassword(123, h), false);
});

test('login success returns a cookie with the required attributes', async () => {
  const { auth } = await setup();
  const r = await auth.login(PASSWORD, '1.1.1.1');
  assert.equal(r.ok, true);
  assert.match(r.cookie, /^advent_admin=\d+\.[A-Za-z0-9_-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200$/);
  assert.ok(!/Secure/.test(r.cookie));
});

test('secureCookie option adds Secure', async () => {
  const { auth } = await setup({ secureCookie: true });
  const r = await auth.login(PASSWORD, '1.1.1.1');
  assert.match(r.cookie, /; Secure$|; Secure;/);
});

test('wrong password gives 401', async () => {
  const { auth } = await setup();
  assert.deepEqual(await auth.login('wrong', '1.1.1.1'), { ok: false, status: 401 });
});

test('5 wrong logins then the 6th (correct) is 429; window passing restores access', async () => {
  const { auth, clock } = await setup();
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await auth.login('wrong', '2.2.2.2'), { ok: false, status: 401 });
  }
  assert.deepEqual(await auth.login(PASSWORD, '2.2.2.2'), { ok: false, status: 429 });
  // other IPs unaffected
  assert.equal((await auth.login(PASSWORD, '3.3.3.3')).ok, true);
  clock.advance(14 * MIN);
  assert.deepEqual(await auth.login(PASSWORD, '2.2.2.2'), { ok: false, status: 429 });
  clock.advance(1 * MIN);
  assert.equal((await auth.login(PASSWORD, '2.2.2.2')).ok, true);
});

test('limited IP gets 429 without running scrypt (no CPU amplification)', async () => {
  const { auth } = await setup();
  for (let i = 0; i < 5; i++) await auth.login('wrong', '4.4.4.4');
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) await auth.login('wrong', '4.4.4.4');
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(ms < 500, `20 limited attempts took ${ms}ms`);
});

test('successful login resets the failure counter', async () => {
  const { auth } = await setup();
  for (let i = 0; i < 4; i++) await auth.login('wrong', '5.5.5.5');
  assert.equal((await auth.login(PASSWORD, '5.5.5.5')).ok, true);
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(await auth.login('wrong', '5.5.5.5'), { ok: false, status: 401 });
  }
  assert.equal((await auth.login(PASSWORD, '5.5.5.5')).ok, true);
});

test('failure map stays bounded', async () => {
  const { auth } = await setup({ maxTrackedIps: 10 });
  for (let i = 0; i < 40; i++) await auth.login('wrong', `10.0.0.${i}`);
  assert.ok(auth._trackedIps() <= 10);
});

test('expired failure entries are evicted', async () => {
  const { auth, clock } = await setup();
  for (let i = 0; i < 10; i++) await auth.login('wrong', `10.1.0.${i}`);
  clock.advance(16 * MIN);
  await auth.login('wrong', '10.2.0.1');
  assert.equal(auth._trackedIps(), 1);
});

test('requireSession accepts a fresh cookie', async () => {
  const { auth } = await setup();
  const { cookie } = await auth.login(PASSWORD, '1.1.1.1');
  const { res, nexted } = run(auth.requireSession, { headers: { cookie: `other=1; ${cookie.split(';')[0]}; x=y` } });
  assert.equal(nexted, true);
  assert.equal(res.ended, false);
});

test('requireSession rejects missing cookie with 401 and empty body', async () => {
  const { auth } = await setup();
  const { res, nexted } = run(auth.requireSession, {});
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 401);
  assert.ok(res.body === undefined || res.body === '');
  assert.equal(res.ended, true);
});

test('tampered cookie rejected', async () => {
  const { auth } = await setup();
  const { cookie } = await auth.login(PASSWORD, '1.1.1.1');
  const v = cookieValue(cookie);
  const [exp, sig] = v.split('.');
  const tampered = [
    `${Number(exp) + 3600000}.${sig}`, // extended expiry, old sig
    `${exp}.${sig.slice(0, -1)}${sig.slice(-1) === 'A' ? 'B' : 'A'}`,
    `${exp}.`, `.${sig}`, exp, 'garbage', `${exp}.${sig}.extra`, `abc.${sig}`,
  ];
  for (const t of tampered) {
    const { res, nexted } = run(auth.requireSession, { headers: { cookie: `advent_admin=${t}` } });
    assert.equal(nexted, false, t);
    assert.equal(res.statusCode, 401, t);
  }
});

test('expired cookie rejected', async () => {
  const { auth, clock } = await setup();
  const { cookie } = await auth.login(PASSWORD, '1.1.1.1');
  const hdr = { cookie: cookie.split(';')[0] };
  assert.equal(run(auth.requireSession, { headers: hdr }).nexted, true);
  clock.advance(12 * 60 * MIN - 1000);
  assert.equal(run(auth.requireSession, { headers: hdr }).nexted, true);
  clock.advance(2000);
  const r = run(auth.requireSession, { headers: hdr });
  assert.equal(r.nexted, false);
  assert.equal(r.res.statusCode, 401);
});

test('cookie signed with a different secret rejected', async () => {
  const { auth } = await setup();
  const other = createAuth({ secret: 'z'.repeat(40), passwordHash: await getHash(), now: () => new Date() });
  const { cookie } = await other.login(PASSWORD, '1.1.1.1');
  const r = run(auth.requireSession, { headers: { cookie: cookie.split(';')[0] } });
  assert.equal(r.nexted, false);
  assert.equal(r.res.statusCode, 401);
});

test('hand-forged cookie with correct format but wrong signature rejected', async () => {
  const { auth, clock } = await setup();
  const exp = clock.ms() + 3600000;
  const sig = crypto.createHmac('sha256', 'guess').update(String(exp)).digest('base64url');
  const r = run(auth.requireSession, { headers: { cookie: `advent_admin=${exp}.${sig}` } });
  assert.equal(r.nexted, false);
});

test('logout sets an expired cookie and does not end the response', async () => {
  const { auth } = await setup();
  const res = mockRes();
  auth.logout(res);
  assert.match(res.headers['set-cookie'], /^advent_admin=; /);
  assert.match(res.headers['set-cookie'], /Max-Age=0/);
  assert.match(res.headers['set-cookie'], /HttpOnly/);
  assert.equal(res.ended, false);
});

test('requireSameOrigin cases', async () => {
  const { auth } = await setup();
  const post = (headers) => run(auth.requireSameOrigin, { method: 'POST', headers: { host: 'admin.lan:8101', ...headers } });

  let r = post({ origin: 'https://evil.example' });
  assert.equal(r.nexted, false);
  assert.equal(r.res.statusCode, 403);
  assert.ok(r.res.body === undefined || r.res.body === '');

  assert.equal(post({ origin: 'http://admin.lan:8101' }).nexted, true);
  assert.equal(post({ origin: 'http://ADMIN.LAN:8101' }).nexted, true);
  assert.equal(post({ origin: 'http://admin.lan:9999' }).res.statusCode, 403);
  assert.equal(post({ origin: 'null' }).res.statusCode, 403);
  assert.equal(post({ origin: 'not a url' }).res.statusCode, 403);
  assert.equal(post({ 'sec-fetch-site': 'cross-site' }).res.statusCode, 403);
  assert.equal(post({ 'sec-fetch-site': 'same-site' }).res.statusCode, 403);
  assert.equal(post({}).res.statusCode, 403);
  assert.equal(post({ 'sec-fetch-site': 'same-origin' }).nexted, true);
  assert.equal(post({ 'sec-fetch-site': 'none' }).nexted, true);
  // Origin present wins over Sec-Fetch-Site
  assert.equal(post({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }).res.statusCode, 403);

  for (const method of ['PUT', 'DELETE', 'PATCH']) {
    assert.equal(run(auth.requireSameOrigin, { method, headers: { host: 'a', origin: 'https://evil.example' } }).res.statusCode, 403);
  }
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    assert.equal(run(auth.requireSameOrigin, { method, headers: { host: 'a', origin: 'https://evil.example' } }).nexted, true);
  }
});

test('requireSession and requireSameOrigin work through a real http server', async () => {
  const http = require('node:http');
  const { auth } = await setup();
  const server = http.createServer((req, res) => {
    auth.requireSameOrigin(req, res, () => auth.requireSession(req, res, () => { res.statusCode = 200; res.end('ok'); }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const { cookie } = await auth.login(PASSWORD, '1.1.1.1');
  const call = (headers) => new Promise((resolve, reject) => {
    const rq = http.request({ port, host: '127.0.0.1', method: 'POST', headers }, (rs) => {
      let b = ''; rs.on('data', (d) => { b += d; }); rs.on('end', () => resolve({ status: rs.statusCode, body: b }));
    });
    rq.on('error', reject); rq.end();
  });
  try {
    const c = cookie.split(';')[0];
    assert.deepEqual(await call({ cookie: c, 'sec-fetch-site': 'same-origin' }), { status: 200, body: 'ok' });
    assert.deepEqual(await call({ cookie: c, origin: 'https://evil.example' }), { status: 403, body: '' });
    assert.deepEqual(await call({ 'sec-fetch-site': 'same-origin' }), { status: 401, body: '' });
  } finally {
    server.close();
  }
});

test('concurrent logins cannot bypass the rate limit or scrypt guard', async () => {
  const { auth } = await setup();
  const orig = crypto.scrypt;
  let calls = 0;
  crypto.scrypt = (...a) => { calls += 1; return orig(...a); };
  try {
    const attempts = [];
    for (let i = 0; i < 29; i++) attempts.push(auth.login('wrong', '9.9.9.9'));
    attempts.push(auth.login(PASSWORD, '9.9.9.9'));
    const results = await Promise.all(attempts);
    assert.ok(results.filter((r) => r.status === 401).length <= 5);
    assert.equal(results.filter((r) => r.ok).length, 0);
    assert.equal(results.filter((r) => r.status === 429).length, 25);
    assert.deepEqual(results[29], { ok: false, status: 429 });
    assert.ok(calls <= 5, `scrypt ran ${calls} times`);
  } finally {
    crypto.scrypt = orig;
  }
});

test('login rejects a missing or non-string ip', async () => {
  const { auth } = await setup();
  for (const bad of [undefined, null, '', 42, {}]) {
    await assert.rejects(() => auth.login(PASSWORD, bad), TypeError);
  }
});

test('IPv4-mapped IPv6 shares a bucket with plain IPv4', async () => {
  const { auth } = await setup();
  for (let i = 0; i < 5; i++) await auth.login('wrong', i % 2 ? '::ffff:7.7.7.7' : '7.7.7.7');
  assert.deepEqual(await auth.login(PASSWORD, '::FFFF:7.7.7.7'), { ok: false, status: 429 });
  assert.deepEqual(await auth.login(PASSWORD, '7.7.7.7'), { ok: false, status: 429 });
  assert.equal(auth._trackedIps(), 1);
});

test('createAuth fails fast on a bad passwordHash', () => {
  for (const bad of [undefined, '', 'plaintext', 42]) {
    assert.throws(() => createAuth({ secret: SECRET, passwordHash: bad }));
  }
});

test('token minted far in the future (clock rewind) is rejected', async () => {
  const { auth, clock } = await setup();
  const { cookie } = await auth.login(PASSWORD, '1.1.1.1');
  const hdr = { cookie: cookie.split(';')[0] };
  clock.advance(-2 * MIN);
  assert.equal(run(auth.requireSession, { headers: hdr }).nexted, false);
});

test('token HMAC is bound to the cookie-name context label', async () => {
  const { auth, clock } = await setup();
  const exp = clock.ms() + 3600000;
  const bare = crypto.createHmac('sha256', SECRET).update(String(exp)).digest('base64url');
  assert.equal(run(auth.requireSession, { headers: { cookie: `advent_admin=${exp}.${bare}` } }).nexted, false);
  const good = crypto.createHmac('sha256', SECRET).update(`advent_admin|${exp}`).digest('base64url');
  assert.equal(run(auth.requireSession, { headers: { cookie: `advent_admin=${exp}.${good}` } }).nexted, true);
});

// ---- global failure ceiling (X-Real-IP spoofing through a trusting proxy defeats per-ip limits) ----

const ip = (i) => `10.1.${Math.floor(i / 250)}.${(i % 250) + 1}`;

test('global ceiling: 31st failure from a different ip is 429, even with the correct password', async () => {
  const { auth } = await setup();
  for (let i = 0; i < 30; i++) {
    assert.deepEqual(await auth.login('wrong', ip(i)), { ok: false, status: 401 });
  }
  assert.deepEqual(await auth.login('wrong', ip(30)), { ok: false, status: 429 });
  assert.deepEqual(await auth.login(PASSWORD, ip(31)), { ok: false, status: 429 });
});

test('global ceiling: a concurrent burst from 60 ips runs scrypt at most 30 times', async () => {
  const { auth } = await setup();
  const orig = crypto.scrypt;
  let calls = 0;
  crypto.scrypt = (...a) => { calls += 1; return orig(...a); };
  try {
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => auth.login('wrong', ip(i))));
    assert.equal(results.filter((r) => r.status === 401).length, 30);
    assert.equal(results.filter((r) => r.status === 429).length, 30);
    assert.ok(calls <= 30, `scrypt ran ${calls} times`);
  } finally {
    crypto.scrypt = orig;
  }
});

test('global ceiling: works again after the 15-minute window', async () => {
  const { auth, clock } = await setup();
  for (let i = 0; i < 30; i++) await auth.login('wrong', ip(i));
  assert.equal((await auth.login(PASSWORD, ip(40))).status, 429);
  clock.advance(14 * MIN);
  assert.equal((await auth.login(PASSWORD, ip(41))).status, 429);
  clock.advance(1 * MIN);
  assert.equal((await auth.login(PASSWORD, ip(42))).ok, true);
});

test('global ceiling: a successful login does not reset the global count', async () => {
  const { auth } = await setup();
  for (let i = 0; i < 20; i++) await auth.login('wrong', ip(i));
  assert.equal((await auth.login(PASSWORD, ip(50))).ok, true);
  for (let i = 100; i < 110; i++) {
    assert.deepEqual(await auth.login('wrong', ip(i)), { ok: false, status: 401 });
  }
  assert.deepEqual(await auth.login('wrong', ip(120)), { ok: false, status: 429 });
});

test('global ceiling: globalMaxFailures option is honoured; per-ip limit still applies below it', async () => {
  const { auth } = await setup({ globalMaxFailures: 3 });
  for (let i = 0; i < 3; i++) await auth.login('wrong', ip(i));
  assert.equal((await auth.login('wrong', ip(9))).status, 429);
  const { auth: a2 } = await setup();
  for (let i = 0; i < 5; i++) await a2.login('wrong', '7.7.7.7');
  assert.equal((await a2.login(PASSWORD, '7.7.7.7')).status, 429);
  assert.equal((await a2.login(PASSWORD, '7.7.7.8')).ok, true);
});
