const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { openDb } = require('../src/db');
const { hashPassword } = require('../src/auth');
const { createAdminApp } = require('../src/admin-app');
const { createPublicApp } = require('../src/public-app');

const PASSWORD = 'correct horse battery staple';
const SECRET = 's'.repeat(40);
let passwordHash;

test.before(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

async function setup({ initialNow = '2026-12-01T10:00:00Z', trustProxyHops = 1, config: extraConfig = {} } = {}) {
  const db = openDb(':memory:');
  const photosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'advent-adm-'));
  const state = { now: new Date(initialNow) };
  const config = { year: 2026, sessionSecret: SECRET, adminPasswordHash: passwordHash, ...extraConfig };
  const now = () => state.now;
  const app = createAdminApp({ db, config, now, photosDir, trustProxyHops });
  const pub = createPublicApp({ db, config, now, photosDir });
  const listen = (a) => new Promise((resolve) => { const s = a.listen(0, '127.0.0.1', () => resolve(s)); });
  const server = await listen(app);
  const pubServer = await listen(pub);
  const base = `http://127.0.0.1:${server.address().port}`;
  const pubBase = `http://127.0.0.1:${pubServer.address().port}`;
  const t = {
    db, state, base, pubBase, photosDir, cookie: null,
    close() {
      server.close(); pubServer.close(); db.close();
      fs.rmSync(photosDir, { recursive: true, force: true });
    },
    req(method, p, { body, headers = {}, raw, cookie = true, origin = true } = {}) {
      const h = { ...headers };
      if (origin) h.Origin = base;
      if (cookie && t.cookie) h.Cookie = t.cookie;
      let payload = raw;
      if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
      return fetch(base + p, { method, headers: h, body: payload });
    },
    async login() {
      const res = await t.req('POST', '/api/admin/login', { body: { password: PASSWORD }, cookie: false });
      assert.strictEqual(res.status, 204);
      t.cookie = res.headers.get('set-cookie').split(';')[0];
    },
  };
  return t;
}

const png = (color = '#c33') =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).png().toBuffer();

async function upload(t, n, buffers, { field = 'files', filename = 'p.png', cookie = true } = {}) {
  const form = new FormData();
  buffers.forEach((b, i) => form.append(field, new Blob([b]), typeof filename === 'function' ? filename(i) : filename));
  return t.req('POST', `/api/admin/days/${n}/photos`, { raw: form, cookie });
}

const listDir = (d) => fs.readdirSync(d).sort();

test('every route returns 401 without a session', async () => {
  const t = await setup();
  try {
    const routes = [
      ['POST', '/api/admin/logout'],
      ['GET', '/api/admin/info'],
      ['GET', '/api/admin/days'],
      ['GET', '/api/admin/days/1'],
      ['PUT', '/api/admin/days/1', {}],
      ['POST', '/api/admin/days/1/photos'],
      ['PUT', '/api/admin/days/1/photos/order', { ids: [] }],
      ['DELETE', '/api/admin/photos/1'],
      ['PUT', '/api/admin/photos/1/cover'],
      ['GET', '/api/admin/photos/1/full'],
      ['GET', '/api/admin/photos/1/thumb'],
      ['GET', '/api/admin/doors'],
      ['PUT', '/api/admin/doors/1', { x: 1, y: 1 }],
      ['POST', '/api/admin/doors/reset'],
      ['POST', '/api/admin/doors/shuffle'],
      ['GET', '/api/admin/scene'],
      ['PUT', '/api/admin/scene', {}],
      ['POST', '/api/admin/scene/background'],
      ['DELETE', '/api/admin/scene/background'],
      ['GET', '/api/admin/preview/calendar'],
      ['GET', '/api/admin/preview/calendar?date=2026-12-24'],
      ['GET', '/api/admin/preview/days/1'],
      ['GET', '/api/admin/preview/photos/1/full'],
      ['GET', '/api/admin/preview/photos/1/thumb'],
    ];
    for (const [method, p, body] of routes) {
      const res = await t.req(method, p, { body, cookie: false });
      assert.strictEqual(res.status, 401, `${method} ${p}`);
      assert.strictEqual(await res.text(), '', `${method} ${p} body`);
    }
  } finally { t.close(); }
});

test('security headers on every response, no-store on API, no x-powered-by', async () => {
  const t = await setup();
  try {
    for (const p of ['/healthz', '/api/admin/days', '/nope']) {
      const res = await t.req('GET', p, { cookie: false });
      assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
      assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
      assert.strictEqual(res.headers.get('referrer-policy'), 'no-referrer');
      assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'/);
      assert.strictEqual(res.headers.get('x-powered-by'), null);
    }
    const api = await t.req('GET', '/api/admin/days', { cookie: false });
    assert.strictEqual(api.headers.get('cache-control'), 'no-store');
    const h = await t.req('GET', '/healthz');
    assert.deepStrictEqual(await h.json(), { ok: true });
    const missing = await t.req('GET', '/nope');
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(await missing.text(), '');
  } finally { t.close(); }
});

test('login: wrong password 401, right 204 with cookie flags, bad bodies 400, logout expires cookie', async () => {
  const t = await setup();
  try {
    const bad = await t.req('POST', '/api/admin/login', { body: { password: 'nope' }, cookie: false });
    assert.strictEqual(bad.status, 401);
    assert.strictEqual(await bad.text(), '');
    for (const body of [{}, { password: 5 }, null, [], 'x']) {
      const res = await t.req('POST', '/api/admin/login', { body, cookie: false });
      assert.strictEqual(res.status, 400, JSON.stringify(body));
    }
    const malformed = await t.req('POST', '/api/admin/login', { raw: '{oops', headers: { 'Content-Type': 'application/json' }, cookie: false });
    assert.strictEqual(malformed.status, 400);
    const ok = await t.req('POST', '/api/admin/login', { body: { password: PASSWORD }, cookie: false });
    assert.strictEqual(ok.status, 204);
    const cookie = ok.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    t.cookie = cookie.split(';')[0];
    assert.strictEqual((await t.req('GET', '/api/admin/days')).status, 200);
    const out = await t.req('POST', '/api/admin/logout');
    assert.strictEqual(out.status, 204);
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  } finally { t.close(); }
});

test('foreign Origin is refused on login and on a write', async () => {
  const t = await setup();
  try {
    const login = await t.req('POST', '/api/admin/login', {
      body: { password: PASSWORD }, cookie: false, origin: false, headers: { Origin: 'http://evil.example' },
    });
    assert.strictEqual(login.status, 403);
    await t.login();
    const write = await t.req('PUT', '/api/admin/days/1', {
      body: { title: 'x' }, origin: false, headers: { Origin: 'http://evil.example' },
    });
    assert.strictEqual(write.status, 403);
    assert.strictEqual(t.db.getDay(1).title, '');
  } finally { t.close(); }
});

test('6th wrong password from one IP is 429 even with the right password; XFF spoofing cannot dodge it', async () => {
  const t = await setup({ trustProxyHops: 1 });
  try {
    const attempt = (xff, password) => t.req('POST', '/api/admin/login', {
      body: { password }, cookie: false, headers: { 'X-Forwarded-For': xff },
    });
    // The proxy (1 hop) appends the real client address; the client prefixes junk to try to look different.
    for (let i = 0; i < 5; i++) {
      const res = await attempt(`10.9.9.${i}, 203.0.113.7`, 'wrong');
      assert.strictEqual(res.status, 401);
    }
    const locked = await attempt('10.9.9.99, 203.0.113.7', PASSWORD);
    assert.strictEqual(locked.status, 429);
    assert.strictEqual(locked.headers.get('retry-after'), '900');
    assert.strictEqual(await locked.text(), '');
    const other = await attempt('203.0.113.8', PASSWORD);
    assert.strictEqual(other.status, 204);
  } finally { t.close(); }
});

test('PUT day validation: bad status, oversize story/title, wrong types, null body; empty object allowed', async () => {
  const t = await setup();
  try {
    await t.login();
    const bads = [
      { status: 'bogus' }, { status: 5 },
      { story: 'x'.repeat(10001) }, { title: 'x'.repeat(121) },
      { title: 5 }, { story: null },
    ];
    for (const body of bads) {
      const res = await t.req('PUT', '/api/admin/days/3', { body });
      assert.strictEqual(res.status, 400, JSON.stringify(body).slice(0, 40));
    }
    for (const raw of ['null', '[]', '"s"', '7']) {
      const res = await t.req('PUT', '/api/admin/days/3', { raw, headers: { 'Content-Type': 'application/json' } });
      assert.strictEqual(res.status, 400, raw);
    }
    const noBody = await t.req('PUT', '/api/admin/days/3');
    assert.strictEqual(noBody.status, 400);
    const big = await t.req('PUT', '/api/admin/days/3', { raw: JSON.stringify({ story: 'x'.repeat(70000) }), headers: { 'Content-Type': 'application/json' } });
    assert.strictEqual(big.status, 413);
    assert.deepStrictEqual(t.db.getDay(3), { n: 3, title: '', story: '', status: 'empty' });
    const ok = await t.req('PUT', '/api/admin/days/3', { body: { title: 'a'.repeat(120), story: 'x'.repeat(10000), status: 'draft', extra: 1 } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(t.db.getDay(3).status, 'draft');
    assert.strictEqual((await t.req('PUT', '/api/admin/days/3', { body: {} })).status, 200);
    assert.strictEqual((await t.req('PUT', '/api/admin/days/25', { body: {} })).status, 404);
    assert.strictEqual((await t.req('PUT', '/api/admin/days/07', { body: {} })).status, 404);
  } finally { t.close(); }
});

test('markup in a story round-trips verbatim as JSON data', async () => {
  const t = await setup();
  try {
    await t.login();
    const story = '<script>alert(1)</script>';
    const put = await t.req('PUT', '/api/admin/days/2', { body: { title: '<b>t</b>', story, status: 'draft' } });
    assert.strictEqual(put.status, 200);
    const day = await (await t.req('GET', '/api/admin/days/2')).json();
    assert.strictEqual(day.story, story);
    assert.strictEqual(day.title, '<b>t</b>');
    assert.match((await t.req('GET', '/api/admin/days/2')).headers.get('content-type'), /application\/json/);
    const list = await (await t.req('GET', '/api/admin/days')).json();
    assert.strictEqual(list.length, 24);
    assert.deepStrictEqual(list[1], { n: 2, title: '<b>t</b>', status: 'draft', photoCount: 0 });
  } finally { t.close(); }
});

test('upload, list, serve bytes of a locked day, reorder, cover, delete', async () => {
  const t = await setup();
  try {
    await t.login();
    const res = await upload(t, 5, [await png('#c33'), await png('#3c3')]);
    assert.strictEqual(res.status, 201);
    const photos = await res.json();
    assert.strictEqual(photos.length, 2);
    assert.strictEqual(photos[0].isCover, true);
    assert.strictEqual(photos[1].isCover, false);
    assert.strictEqual(photos[0].url, `/api/admin/photos/${photos[0].id}/full`);
    assert.strictEqual(listDir(t.photosDir).length, 4);

    const day = await (await t.req('GET', '/api/admin/days/5')).json();
    assert.strictEqual(day.photos.length, 2);
    assert.strictEqual(day.status, 'empty');

    // admin serves bytes without date gating
    const bytes = await t.req('GET', photos[0].thumbUrl);
    assert.strictEqual(bytes.status, 200);
    assert.strictEqual(bytes.headers.get('content-type'), 'image/webp');
    assert.strictEqual((await t.req('GET', `/api/admin/photos/${photos[0].id}/original`)).status, 404);
    assert.strictEqual((await t.req('GET', '/api/admin/photos/9999/full')).status, 404);
    assert.strictEqual((await t.req('GET', '/api/admin/photos/0/full')).status, 404);

    const [a, b] = photos.map((p) => p.id);
    const order = await t.req('PUT', '/api/admin/days/5/photos/order', { body: { ids: [b, a] } });
    assert.strictEqual(order.status, 200);
    assert.deepStrictEqual(t.db.listPhotos(5).map((p) => p.id), [b, a]);
    assert.strictEqual((await t.req('PUT', '/api/admin/days/5/photos/order', { body: { ids: [a] } })).status, 400);
    assert.strictEqual((await t.req('PUT', '/api/admin/days/5/photos/order', { body: { ids: 'x' } })).status, 400);
    assert.strictEqual((await t.req('PUT', '/api/admin/days/5/photos/order', { body: { ids: [a, a] } })).status, 400);

    assert.strictEqual((await t.req('PUT', `/api/admin/photos/${b}/cover`)).status, 200);
    assert.strictEqual(t.db.getPhoto(b).isCover, true);
    assert.strictEqual((await t.req('PUT', '/api/admin/photos/9999/cover')).status, 404);

    assert.strictEqual((await t.req('DELETE', '/api/admin/photos/9999')).status, 404);
    const del = await t.req('DELETE', `/api/admin/photos/${a}`);
    assert.strictEqual(del.status, 204);
    assert.strictEqual(t.db.getPhoto(a), undefined);
    assert.strictEqual(listDir(t.photosDir).length, 2);
    // deleting a row whose files are already gone still succeeds
    const rows = t.db.getPhoto(b);
    fs.rmSync(path.join(t.photosDir, rows.file));
    assert.strictEqual((await t.req('DELETE', `/api/admin/photos/${b}`)).status, 204);
  } finally { t.close(); }
});

test('a text file renamed x.jpg is rejected and nothing is written', async () => {
  const t = await setup();
  try {
    await t.login();
    const res = await upload(t, 4, [Buffer.from('this is not an image')], { filename: 'x.jpg' });
    assert.strictEqual(res.status, 400);
    assert.ok(typeof (await res.json()).error === 'string');
    assert.deepStrictEqual(listDir(t.photosDir), []);
    assert.strictEqual(t.db.listPhotos(4).length, 0);
  } finally { t.close(); }
});

test('the 13th photo is refused before processing and photosDir is unchanged', async () => {
  const t = await setup();
  try {
    await t.login();
    const img = await png();
    const first = await upload(t, 6, Array(12).fill(img));
    assert.strictEqual(first.status, 201);
    const before = listDir(t.photosDir);
    assert.strictEqual(before.length, 24);
    const res = await upload(t, 6, [img]);
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(listDir(t.photosDir), before);
    assert.strictEqual(t.db.listPhotos(6).length, 12);
    // 13 files in one request is refused by the multipart limits
    const many = await upload(t, 7, Array(13).fill(img));
    assert.strictEqual(many.status, 400);
    assert.strictEqual(t.db.listPhotos(7).length, 0);
  } finally { t.close(); }
});

test('a batch with one bad file stores nothing and adds no rows', async () => {
  const t = await setup();
  try {
    await t.login();
    const img = await png();
    const res = await upload(t, 8, [img, img, Buffer.from('garbage')]);
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(listDir(t.photosDir), []);
    assert.strictEqual(t.db.listPhotos(8).length, 0);
    // earlier photos on the day are untouched by a failed batch
    assert.strictEqual((await upload(t, 8, [img])).status, 201);
    const before = listDir(t.photosDir);
    assert.strictEqual((await upload(t, 8, [img, Buffer.from('garbage')])).status, 400);
    assert.deepStrictEqual(listDir(t.photosDir), before);
    assert.strictEqual(t.db.listPhotos(8).length, 1);
  } finally { t.close(); }
});

test('upload limits: wrong field name 400, oversize file 413, empty request 400, bad day 404', async () => {
  const t = await setup();
  try {
    await t.login();
    const img = await png();
    assert.strictEqual((await upload(t, 9, [img], { field: 'other' })).status, 400);
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 1);
    const res = await upload(t, 9, [big]);
    assert.strictEqual(res.status, 413);
    assert.deepStrictEqual(listDir(t.photosDir), []);
    assert.strictEqual((await t.req('POST', '/api/admin/days/9/photos', { body: {} })).status, 400);
    assert.strictEqual((await upload(t, 25, [img])).status, 404);
  } finally { t.close(); }
});

test('multipart upload without a session is refused quickly with 401', async () => {
  const t = await setup();
  try {
    const started = Date.now();
    const res = await upload(t, 1, [Buffer.alloc(5 * 1024 * 1024, 1)], { cookie: false });
    assert.strictEqual(res.status, 401);
    assert.ok(Date.now() - started < 2000);
    assert.deepStrictEqual(listDir(t.photosDir), []);
  } finally { t.close(); }
});

test('doors: list, update, range checks, reset and shuffle return 24 doors', async () => {
  const t = await setup();
  try {
    await t.login();
    const doors = await (await t.req('GET', '/api/admin/doors')).json();
    assert.strictEqual(doors.length, 24);
    assert.deepStrictEqual(Object.keys(doors[0]).sort(), ['n', 'x', 'y']);
    const ok = await t.req('PUT', '/api/admin/doors/3', { body: { x: 12.5, y: 99 } });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(await ok.json(), { n: 3, x: 12.5, y: 99 });
    const bads = [{ x: 101, y: 5 }, { x: -1, y: 5 }, { x: 5 }, { x: '5', y: 5 }, { x: null, y: 5 }, { x: 5, y: 100.01 }];
    for (const body of bads) {
      assert.strictEqual((await t.req('PUT', '/api/admin/doors/3', { body })).status, 400, JSON.stringify(body));
    }
    assert.strictEqual((await t.req('PUT', '/api/admin/doors/0', { body: { x: 1, y: 1 } })).status, 404);
    assert.deepStrictEqual(t.db.getDoors().find((d) => d.n === 3), { n: 3, x: 12.5, y: 99 });
    const reset = await (await t.req('POST', '/api/admin/doors/reset')).json();
    assert.strictEqual(reset.length, 24);
    assert.notDeepStrictEqual(reset.find((d) => d.n === 3), { n: 3, x: 12.5, y: 99 });
    const shuffled = await (await t.req('POST', '/api/admin/doors/shuffle')).json();
    assert.strictEqual(shuffled.length, 24);
    assert.notDeepStrictEqual(shuffled, reset);
  } finally { t.close(); }
});

test('preview shows a future ready day while the public app still 404s; locked day 404 in preview', async () => {
  const t = await setup({ initialNow: '2026-12-01T10:00:00Z' });
  try {
    await t.login();
    t.db.updateDay(24, { title: 'Christmas Eve', story: 'Ho ho', status: 'ready' });
    const added = await (await upload(t, 24, [await png()])).json();
    t.db.updateDay(23, { title: 'Draft', story: 's', status: 'draft' });
    const pid = added[0].id;

    const pubDay = await fetch(`${t.pubBase}/api/days/24`);
    assert.strictEqual(pubDay.status, 404);
    assert.strictEqual((await fetch(`${t.pubBase}/photos/${pid}/full`)).status, 404);

    const day = await t.req('GET', '/api/admin/preview/days/24?date=2026-12-24');
    assert.strictEqual(day.status, 200);
    const body = await day.json();
    assert.strictEqual(body.title, 'Christmas Eve');
    assert.deepStrictEqual(body.photos, [{
      id: pid, isCover: true,
      url: `/api/admin/preview/photos/${pid}/full?date=2026-12-24`,
      thumbUrl: `/api/admin/preview/photos/${pid}/thumb?date=2026-12-24`,
    }]);
    const img = await t.req('GET', body.photos[0].thumbUrl);
    assert.strictEqual(img.status, 200);
    assert.strictEqual(img.headers.get('content-type'), 'image/webp');

    const cal = await (await t.req('GET', '/api/admin/preview/calendar?date=2026-12-24')).json();
    assert.strictEqual(cal.today, 24);
    assert.strictEqual(cal.doors.find((d) => d.n === 24).state, 'today');
    assert.strictEqual(cal.doors.find((d) => d.n === 23).state, 'locked');
    const calNow = await (await t.req('GET', '/api/admin/preview/calendar')).json();
    assert.strictEqual(calNow.today, null);
    assert.strictEqual(calNow.doors.find((d) => d.n === 24).state, 'locked');

    // default date: now (1 Dec) -> day 24 still locked, empty 404 (same as public)
    const locked = await t.req('GET', '/api/admin/preview/days/24');
    assert.strictEqual(locked.status, 404);
    assert.strictEqual(await locked.text(), '');
    const lockedPhoto = await t.req('GET', `/api/admin/preview/photos/${pid}/full?date=2026-12-23`);
    assert.strictEqual(lockedPhoto.status, 404);
    // a draft day is locked even in preview
    const draft = await t.req('GET', '/api/admin/preview/days/23?date=2026-12-24');
    assert.strictEqual(draft.status, 404);
    assert.strictEqual(await draft.text(), '');
    // photo routes validate params
    assert.strictEqual((await t.req('GET', `/api/admin/preview/photos/${pid}/original?date=2026-12-24`)).status, 404);
  } finally { t.close(); }
});

test('preview with a garbage date is 400', async () => {
  const t = await setup();
  try {
    await t.login();
    for (const q of ['garbage', '2026-13-01', '2026-02-30', '', '2026-12-24&date=2026-12-24']) {
      for (const p of ['calendar', 'days/1', 'photos/1/full']) {
        const res = await t.req('GET', `/api/admin/preview/${p}?date=${q}`);
        assert.strictEqual(res.status, 400, `${p} ${q}`);
      }
    }
  } finally { t.close(); }
});

test('errors never leak internals: malformed params 404, unknown API route empty 404', async () => {
  const t = await setup();
  try {
    await t.login();
    for (const p of ['/api/admin/days/0', '/api/admin/days/abc', '/api/admin/photos/01/full', '/api/admin/nothing']) {
      const res = await t.req('GET', p);
      assert.strictEqual(res.status, 404, p);
      assert.strictEqual(await res.text(), '', p);
    }
    assert.strictEqual((await t.req('DELETE', '/api/admin/photos/12345678901')).status, 404);
  } finally { t.close(); }
});

// Raw-socket probe: send only headers + a little body, and require the status line while the socket is still open.
function earlyStatus(t, { cookie, origin }) {
  const net = require('node:net');
  const port = Number(new URL(t.base).port);
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = '';
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('no response within 1s while body unsent')); }, 1000);
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      const m = /^HTTP\/1\.1 (\d{3})/.exec(buf);
      if (m) {
        clearTimeout(timer);
        const stillOpen = !sock.destroyed && !sock.readableEnded;
        sock.destroy();
        resolve({ status: Number(m[1]), stillOpen });
      }
    });
    sock.on('error', () => {});
    sock.on('connect', () => {
      const headers = [
        'POST /api/admin/days/5/photos HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        `Origin: ${origin}`,
        'Content-Type: multipart/form-data; boundary=x',
        `Content-Length: ${100 * 1024 * 1024}`,
        ...(cookie ? [`Cookie: ${cookie}`] : []),
        '', '',
      ].join('\r\n');
      sock.write(headers + '--x\r\nContent-Disposition: form-data; name="files"; filename="a.png"\r\n\r\n' + 'A'.repeat(300));
    });
  });
}

test('unauthenticated 100 MB multipart is answered 401 from the headers alone, before any body is read', async () => {
  const t = await setup();
  try {
    const r = await earlyStatus(t, { cookie: null, origin: t.base });
    assert.strictEqual(r.status, 401);
    assert.ok(r.stillOpen);
  } finally { t.close(); }
});

test('foreign Origin with a valid session is answered 403 from the headers alone, before any body is read', async () => {
  const t = await setup();
  try {
    await t.login();
    const r = await earlyStatus(t, { cookie: t.cookie, origin: 'http://evil.example' });
    assert.strictEqual(r.status, 403);
    assert.ok(r.stillOpen);
  } finally { t.close(); }
});

test('/ and /admin redirect to /admin/, which serves the page, all with security headers', async () => {
  const t = await setup();
  try {
    for (const p of ['/', '/admin']) {
      const res = await fetch(t.base + p, { redirect: 'manual' });
      assert.strictEqual(res.status, 302, p);
      assert.strictEqual(res.headers.get('location'), '/admin/');
      assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
      assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
      assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    }
    const page = await fetch(t.base + '/admin/');
    assert.strictEqual(page.status, 200);
    assert.match(await page.text(), /<html/i);
    assert.strictEqual((await fetch(t.base + '/nope')).status, 404);
  } finally { t.close(); }
});

// ---- configurable name and time zone ----

test('GET /api/admin/info needs a session, then reports name, year and timezone', async () => {
  const t = await setup({ config: { name: 'Family Advent', timezone: 'America/New_York' } });
  try {
    assert.strictEqual((await t.req('GET', '/api/admin/info', { cookie: false })).status, 401);
    await t.login();
    const res = await t.req('GET', '/api/admin/info');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('cache-control'), 'no-store');
    assert.deepStrictEqual(await res.json(), { name: 'Family Advent', year: 2026, timezone: 'America/New_York' });
  } finally { t.close(); }
});

test('GET /api/admin/info falls back to the defaults when the config has no name or zone', async () => {
  const t = await setup();
  try {
    await t.login();
    assert.deepStrictEqual(
      await (await t.req('GET', '/api/admin/info')).json(),
      { name: 'Advent Calendar', year: 2026, timezone: 'Europe/Copenhagen' },
    );
  } finally { t.close(); }
});

test('preview uses the configured time zone for "now" and for ?date=', async () => {
  // 20:00Z on 5 December is already 6 December in Tokyo (but still the 5th in Copenhagen).
  const t = await setup({
    initialNow: '2026-12-05T20:00:00Z',
    config: { name: 'Tokyo Advent', timezone: 'Asia/Tokyo' },
  });
  try {
    await t.login();
    for (const n of [5, 6]) t.db.updateDay(n, { title: `T${n}`, story: 's', status: 'ready' });
    const cal = await (await t.req('GET', '/api/admin/preview/calendar')).json();
    assert.strictEqual(cal.name, 'Tokyo Advent');
    assert.strictEqual(cal.timezone, 'Asia/Tokyo');
    assert.strictEqual(cal.today, 6);
    assert.strictEqual(cal.doors.find((d) => d.n === 5).state, 'open');
    assert.strictEqual((await t.req('GET', '/api/admin/preview/days/6')).status, 200);
    assert.strictEqual((await t.req('GET', '/api/admin/preview/days/7')).status, 404);
  } finally { t.close(); }
});

test('preview ?date= is local noon of the configured zone, also in zones far from Copenhagen', async () => {
  const t = await setup({ config: { timezone: 'Pacific/Pago_Pago' } });
  try {
    await t.login();
    t.db.updateDay(5, { title: 'T5', story: 's', status: 'ready' });
    const cal = await (await t.req('GET', '/api/admin/preview/calendar?date=2026-12-05')).json();
    assert.strictEqual(cal.today, 5);
    const next = await (await t.req('GET', '/api/admin/preview/calendar?date=2026-12-06')).json();
    assert.strictEqual(next.doors.find((d) => d.n === 5).state, 'open');
  } finally { t.close(); }
});
