'use strict';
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
let passwordHash;
test.before(async () => { passwordHash = await hashPassword(PASSWORD); });

async function setup() {
  const db = openDb(':memory:');
  const photosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'advent-scene-'));
  const config = { year: 2026, sessionSecret: 's'.repeat(40), adminPasswordHash: passwordHash };
  const now = () => new Date('2026-12-01T10:00:00Z');
  const listen = (a) => new Promise((r) => { const s = a.listen(0, '127.0.0.1', () => r(s)); });
  const admin = await listen(createAdminApp({ db, config, now, photosDir }));
  const pub = await listen(createPublicApp({ db, config, now, photosDir }));
  const base = `http://127.0.0.1:${admin.address().port}`;
  const pubBase = `http://127.0.0.1:${pub.address().port}`;
  const t = {
    db, photosDir, base, pubBase, cookie: null,
    close() { admin.close(); pub.close(); db.close(); try { fs.rmSync(photosDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* Windows may still hold a served file */ } },
    req(method, p, { body, raw, cookie = true } = {}) {
      const h = { Origin: base };
      if (cookie && t.cookie) h.Cookie = t.cookie;
      let payload = raw;
      if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
      return fetch(base + p, { method, headers: h, body: payload });
    },
    pubGet: (p) => fetch(pubBase + p),
  };
  const res = await t.req('POST', '/api/admin/login', { body: { password: PASSWORD }, cookie: false });
  t.cookie = res.headers.get('set-cookie').split(';')[0];
  return t;
}

const picture = (w = 3000, h = 2000, format = 'png') =>
  sharp({ create: { width: w, height: h, channels: 3, background: '#123a6e' } })[format]().toBuffer();

async function uploadBackground(t, buffer, filename = 'bg.png') {
  const form = new FormData();
  form.append('file', new Blob([buffer]), filename);
  return t.req('POST', '/api/admin/scene/background', { raw: form });
}

test('the scene starts as the built-in one with snow, Santa and the star on', async () => {
  const t = await setup();
  try {
    const res = await t.req('GET', '/api/admin/scene');
    assert.deepStrictEqual(await res.json(), {
      background: null, snow: true, santa: true, santaSize: 100, santaY: 7,
      star: { show: true, x: 16.67, y: 11.11, size: 200 },
    });
  } finally { t.close(); }
});

test('the public calendar carries the scene settings', async () => {
  const t = await setup();
  try {
    t.db.updateScene({ snow: false, star: { show: false } });
    const cal = await (await t.pubGet('/api/calendar')).json();
    assert.strictEqual(cal.scene.snow, false);
    assert.strictEqual(cal.scene.star.show, false);
    assert.strictEqual(cal.scene.background, null);
  } finally { t.close(); }
});

test('settings merge: a partial update keeps the rest', async () => {
  const t = await setup();
  try {
    let res = await t.req('PUT', '/api/admin/scene', { body: { star: { x: 40.5, size: 320 } } });
    assert.strictEqual(res.status, 200);
    res = await t.req('PUT', '/api/admin/scene', { body: { snow: false } });
    assert.deepStrictEqual(await res.json(), {
      background: null, snow: false, santa: true, santaSize: 100, santaY: 7,
      star: { show: true, x: 40.5, y: 11.11, size: 320 },
    });
  } finally { t.close(); }
});

test('settings reject bad values with 400 and change nothing', async () => {
  const t = await setup();
  try {
    const bad = [
      { snow: 'yes' }, { santa: 1 }, { star: { show: null } }, { star: { x: -1 } }, { star: { y: 100.5 } },
      { star: { size: 39 } }, { star: { size: 501 } }, { star: { size: 'big' } }, { star: [] }, { star: null },
      { santaSize: 29 }, { santaSize: 251 }, { santaSize: 'big' }, { santaY: -1 }, { santaY: 81 }, { santaY: null },
    ];
    for (const body of bad) {
      const res = await t.req('PUT', '/api/admin/scene', { body });
      assert.strictEqual(res.status, 400, JSON.stringify(body));
    }
    const res = await t.req('PUT', '/api/admin/scene', { raw: '[]', body: undefined });
    assert.ok(res.status === 400 || res.status === 415, 'status ' + res.status);
    assert.deepStrictEqual(t.db.getScene().star, { show: true, x: 16.67, y: 11.11, size: 200 });
  } finally { t.close(); }
});

test('Santa size and height are saved, merged and served to the public page', async () => {
  const t = await setup();
  try {
    const res = await t.req('PUT', '/api/admin/scene', { body: { santaSize: 150, santaY: 25 } });
    assert.strictEqual(res.status, 200);
    const cal = await (await t.pubGet('/api/calendar')).json();
    assert.strictEqual(cal.scene.santaSize, 150);
    assert.strictEqual(cal.scene.santaY, 25);
    await t.req('PUT', '/api/admin/scene', { body: { snow: false } });
    assert.strictEqual(t.db.getScene().santaSize, 150, 'untouched by other changes');
  } finally { t.close(); }
});

test('a database from before the sleigh settings gains them with the defaults', () => {
  const Database = require('better-sqlite3');
  const os = require('os'), fs = require('fs'), path = require('path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'adv-mig-')), 'old.db');
  const old = new Database(file);
  old.exec('CREATE TABLE scene (id INTEGER PRIMARY KEY CHECK (id = 1), background TEXT, snow INTEGER NOT NULL DEFAULT 1, santa INTEGER NOT NULL DEFAULT 1, star_show INTEGER NOT NULL DEFAULT 1, star_x REAL NOT NULL DEFAULT 16.67, star_y REAL NOT NULL DEFAULT 11.11, star_size REAL NOT NULL DEFAULT 200); INSERT INTO scene (id) VALUES (1);');
  old.close();
  const db = require('../src/db').openDb(file);
  assert.strictEqual(db.getScene().santaSize, 100);
  assert.strictEqual(db.getScene().santaY, 7);
  db.close();
});

test('an uploaded background is cropped to 16:10, stored, and served publicly and immutably', async () => {
  const t = await setup();
  try {
    const res = await uploadBackground(t, await picture());
    assert.strictEqual(res.status, 201);
    const scene = await res.json();
    assert.match(scene.background, /^\/scene\/[a-f0-9]{32}\.webp$/);
    const file = scene.background.slice('/scene/'.length);
    const meta = await sharp(path.join(t.photosDir, file)).metadata();
    assert.deepStrictEqual([meta.format, meta.width, meta.height], ['webp', 2160, 1350]);

    for (const get of [t.pubGet, (p) => t.req('GET', p, { cookie: false })]) {
      const got = await get(scene.background);
      assert.strictEqual(got.status, 200);
      assert.strictEqual(got.headers.get('content-type'), 'image/webp');
      assert.match(got.headers.get('cache-control'), /immutable/);
    }
    const cal = await (await t.pubGet('/api/calendar')).json();
    assert.strictEqual(cal.scene.background, scene.background);
  } finally { t.close(); }
});

test('replacing the background removes the old file; resetting removes the last one', async () => {
  const t = await setup();
  try {
    const a = (await (await uploadBackground(t, await picture(2400, 1600))).json()).background;
    const b = (await (await uploadBackground(t, await picture(1800, 1200, 'jpeg'), 'b.jpg')).json()).background;
    assert.notStrictEqual(a, b);
    assert.deepStrictEqual(fs.readdirSync(t.photosDir), [b.slice('/scene/'.length)]);
    assert.strictEqual((await t.pubGet(a)).status, 404, 'the old one is no longer served');

    const res = await t.req('DELETE', '/api/admin/scene/background');
    assert.strictEqual((await res.json()).background, null);
    assert.deepStrictEqual(fs.readdirSync(t.photosDir), []);
    assert.strictEqual((await t.pubGet(b)).status, 404);
  } finally { t.close(); }
});

test('uploads that are not usable images get 400 and leave no file behind', async () => {
  const t = await setup();
  try {
    assert.strictEqual((await uploadBackground(t, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.svg')).status, 400);
    assert.strictEqual((await uploadBackground(t, Buffer.from('not an image'))).status, 400);
    assert.strictEqual((await uploadBackground(t, Buffer.from('GIF89a'), 'x.gif')).status, 400);
    assert.strictEqual((await t.req('POST', '/api/admin/scene/background', { raw: new FormData() })).status, 400);
    assert.deepStrictEqual(fs.readdirSync(t.photosDir), []);
    assert.strictEqual(t.db.getScene().background, null);
  } finally { t.close(); }
});

test('only the current background name is served; anything else is 404', async () => {
  const t = await setup();
  try {
    await uploadBackground(t, await picture(2400, 1600));
    for (const p of ['/scene/' + 'a'.repeat(32) + '.webp', '/scene/..%2Fsecret.webp', '/scene/x.webp', '/scene/' + 'a'.repeat(32) + '-t.webp']) {
      assert.strictEqual((await t.pubGet(p)).status, 404, p);
    }
  } finally { t.close(); }
});

test('a background may be larger than a day photo (up to 30 MB), but not beyond that', async () => {
  const t = await setup();
  try {
    // Noise does not compress, so this PNG is well over the 10 MB a day photo may be.
    const noise = require('node:crypto').randomBytes(2600 * 2600 * 3);
    const big = await sharp(noise, { raw: { width: 2600, height: 2600, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    assert.ok(big.length > 10 * 1024 * 1024 && big.length < 30 * 1024 * 1024, 'test picture is ' + big.length);
    assert.strictEqual((await uploadBackground(t, big)).status, 201);

    const tooBig = Buffer.alloc(31 * 1024 * 1024, 1);
    assert.strictEqual((await uploadBackground(t, tooBig)).status, 413);
  } finally { t.close(); }
});
