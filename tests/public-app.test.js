const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createPublicApp } = require('../src/public-app');

const config = { year: 2026 };
const hex = (c) => c.repeat(32);

function setup(initialNow, extra = {}) {
  const db = openDb(':memory:');
  const photosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'advent-pub-'));
  const state = { now: new Date(initialNow) };
  const app = createPublicApp({ db, config, now: () => state.now, photosDir, ...extra });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        db, state, base, photosDir,
        get: (p) => fetch(base + p),
        close: () => { server.close(); db.close(); fs.rmSync(photosDir, { recursive: true, force: true }); },
      });
    });
  });
}

function seedDay(t, n, { title = 'T' + n, story = 'S' + n, status = 'ready', photos = 1 } = {}) {
  t.db.updateDay(n, { title, story, status });
  const out = [];
  for (let i = 0; i < photos; i++) {
    const file = hex('a') .slice(0, 28) + String(n).padStart(2, '0') + i + i + '.webp';
    const thumb = hex('b').slice(0, 28) + String(n).padStart(2, '0') + i + i + '.webp';
    fs.writeFileSync(path.join(t.photosDir, file), 'FULLBYTES');
    fs.writeFileSync(path.join(t.photosDir, thumb), 'THUMBBYTES');
    out.push(t.db.addPhoto(n, { file, thumb }));
  }
  return out;
}

const empty404 = async (res) => {
  assert.strictEqual(res.status, 404);
  assert.strictEqual(await res.text(), '');
};

test('locked day: calendar locked, day 404 empty, photo 404 empty', async () => {
  const t = await setup('2026-12-04T22:00:00Z');
  try {
    const [p] = seedDay(t, 5);
    const cal = await (await t.get('/api/calendar')).json();
    assert.strictEqual(cal.year, 2026);
    assert.strictEqual(cal.doors.length, 24);
    assert.strictEqual(cal.doors.find((d) => d.n === 5).state, 'locked');
    await empty404(await t.get('/api/days/5'));
    await empty404(await t.get(`/photos/${p.id}/full`));
    await empty404(await t.get(`/photos/${p.id}/thumb`));
  } finally { t.close(); }
});

test('opens at 23:00:00Z on 4 Dec, not at 22:59:59Z', async () => {
  const t = await setup('2026-12-04T22:59:59Z');
  try {
    const [p] = seedDay(t, 5, { title: 'Five', story: 'Story five' });
    await empty404(await t.get('/api/days/5'));
    t.state.now = new Date('2026-12-04T23:00:00Z');
    const cal = await (await t.get('/api/calendar')).json();
    assert.strictEqual(cal.doors.find((d) => d.n === 5).state, 'today');
    assert.strictEqual(cal.today, 5);
    const res = await t.get('/api/days/5');
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), {
      n: 5, title: 'Five', story: 'Story five',
      photos: [{ id: p.id, url: `/photos/${p.id}/full`, thumbUrl: `/photos/${p.id}/thumb`, isCover: true }],
    });
    const img = await t.get(`/photos/${p.id}/full`);
    assert.strictEqual(img.status, 200);
    assert.strictEqual(img.headers.get('content-type'), 'image/webp');
    assert.strictEqual(await img.text(), 'FULLBYTES');
    const th = await t.get(`/photos/${p.id}/thumb`);
    assert.strictEqual(th.status, 200);
    assert.strictEqual(await th.text(), 'THUMBBYTES');
  } finally { t.close(); }
});

test('later day becomes open (not today) and today is null after the day', async () => {
  const t = await setup('2026-12-06T12:00:00Z');
  try {
    seedDay(t, 5);
    const cal = await (await t.get('/api/calendar')).json();
    assert.strictEqual(cal.doors.find((d) => d.n === 5).state, 'open');
    assert.strictEqual(cal.today, null);
  } finally { t.close(); }
});

test('reverting to draft hides the day and photo at once', async () => {
  const t = await setup('2026-12-05T12:00:00Z');
  try {
    const [p] = seedDay(t, 5);
    assert.strictEqual((await t.get('/api/days/5')).status, 200);
    assert.strictEqual((await t.get(`/photos/${p.id}/full`)).status, 200);
    t.db.updateDay(5, { status: 'draft' });
    await empty404(await t.get('/api/days/5'));
    await empty404(await t.get(`/photos/${p.id}/full`));
    const cal = await (await t.get('/api/calendar')).json();
    assert.strictEqual(cal.doors.find((d) => d.n === 5).state, 'locked');
  } finally { t.close(); }
});

test('locked title/story never appears in calendar or 404 bodies', async () => {
  const t = await setup('2026-12-02T12:00:00Z');
  try {
    const [p] = seedDay(t, 10, { title: 'SECRETTITLE', story: 'SECRETSTORY' });
    const calRes = await t.get('/api/calendar');
    const body = await calRes.text();
    assert.ok(!body.includes('SECRETTITLE'));
    assert.ok(!body.includes('SECRETSTORY'));
    assert.ok(!/title|story|status|photo/i.test(body));
    for (const d of JSON.parse(body).doors) assert.deepStrictEqual(Object.keys(d).sort(), ['n', 'state', 'x', 'y']);
    for (const u of ['/api/days/10', `/photos/${p.id}/full`, '/api/days/11', '/nope']) {
      const r = await t.get(u);
      assert.strictEqual(r.status, 404);
      assert.strictEqual(await r.text(), '');
    }
  } finally { t.close(); }
});

test('invalid day params are 404', async () => {
  const t = await setup('2026-12-24T12:00:00Z');
  try {
    seedDay(t, 1);
    for (const u of ['/api/days/25', '/api/days/0', '/api/days/05', '/api/days/1e1', '/api/days/%2e%2e', '/api/days/-1', '/api/days/1.0', '/api/days/abc']) {
      await empty404(await t.get(u));
    }
    assert.strictEqual((await t.get('/api/days/1')).status, 200);
  } finally { t.close(); }
});

test('invalid photo params are 404', async () => {
  const t = await setup('2026-12-24T12:00:00Z');
  try {
    const [p] = seedDay(t, 1);
    for (const u of ['/photos/../../etc/passwd', '/photos/abc/full', '/photos/1/original', `/photos/${p.id}/FULL`,
      `/photos/0${p.id}/full`, '/photos/99999/full', '/photos/12345678901/full', `/photos/${p.id}/full/x`, `/photos/${p.id}`]) {
      await empty404(await t.get(u));
    }
  } finally { t.close(); }
});

test('admin routes do not exist', async () => {
  const t = await setup('2026-12-24T12:00:00Z');
  try {
    for (const u of ['/api/admin/days', '/api/admin', '/admin', '/admin/']) await empty404(await t.get(u));
    const post = await fetch(t.base + '/api/admin/days', { method: 'POST' });
    assert.strictEqual(post.status, 404);
  } finally { t.close(); }
});

test('headers: no-store on api and photos, nosniff everywhere, no x-powered-by', async () => {
  const t = await setup('2026-12-24T12:00:00Z');
  try {
    const [p] = seedDay(t, 1);
    for (const u of ['/api/calendar', '/api/days/1', '/api/days/2', '/api/nothing', `/photos/${p.id}/full`, '/photos/9999/full']) {
      const r = await t.get(u);
      assert.strictEqual(r.headers.get('cache-control'), 'no-store', u);
      assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff', u);
      assert.strictEqual(r.headers.get('x-powered-by'), null, u);
      await r.arrayBuffer();
    }
    const h = await t.get('/healthz');
    assert.strictEqual(h.status, 200);
    assert.deepStrictEqual(await h.json(), { ok: true });
    assert.strictEqual(h.headers.get('x-content-type-options'), 'nosniff');
    const nf = await t.get('/whatever');
    assert.strictEqual(nf.headers.get('x-content-type-options'), 'nosniff');
    await nf.arrayBuffer();
  } finally { t.close(); }
});

test('unexpected errors give an empty 500 without leaking internals', async () => {
  const t = await setup('2026-12-24T12:00:00Z');
  try {
    const [p] = seedDay(t, 1);
    // photo record points at a file that does not exist -> sendFile error path
    fs.rmSync(path.join(t.photosDir, p.file));
    const r = await t.get(`/photos/${p.id}/full`);
    assert.strictEqual(r.status, 404);
    assert.strictEqual(await r.text(), '');
    t.db.getDays = () => { throw new Error('boom /secret/path'); };
    const r2 = await t.get('/api/calendar');
    assert.strictEqual(r2.status, 500);
    assert.strictEqual(await r2.text(), '');
  } finally { t.close(); }
});

function webSetup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'advent-web-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>HOME</h1>');
  fs.writeFileSync(path.join(dir, 'calendar.js'), 'var x = 1;');
  fs.writeFileSync(path.join(dir, '.secret'), 'DOTSECRET');
  fs.mkdirSync(path.join(dir, 'admin'));
  fs.writeFileSync(path.join(dir, 'admin', 'index.html'), 'ADMINPAGE');
  fs.mkdirSync(path.join(dir, 'empty'));
  return dir;
}

test('static: serves index and assets, hides dotfiles, traversal and admin paths', async () => {
  const dir = webSetup();
  const t = await setup('2026-12-05T12:00:00Z', { webDirs: [dir] });
  try {
    const home = await t.get('/');
    assert.strictEqual(home.status, 200);
    assert.strictEqual(await home.text(), '<h1>HOME</h1>');
    const js = await t.get('/calendar.js');
    assert.strictEqual(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    for (const u of ['/.secret', '/%2e%2e/src/db.js', '/..%2fsrc/db.js', '/Admin/', '/%61dmin/', '/ADMIN/index.html',
      '/admin', '/admin/index.html', '/%2561dmin/index.html', '/empty/', '/empty']) {
      const r = await t.get(u);
      assert.strictEqual(r.status, 404, u);
      assert.ok(!(await r.text()).includes('ADMINPAGE'), u);
    }
  } finally { t.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('static: security headers on every response', async () => {
  const dir = webSetup();
  const t = await setup('2026-12-05T12:00:00Z', { webDirs: [dir] });
  try {
    for (const u of ['/', '/calendar.js', '/api/calendar', '/api/days/1', '/healthz', '/nope', '/photos/1/full']) {
      const r = await t.get(u);
      assert.strictEqual(r.headers.get('content-security-policy'),
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'", u);
      assert.strictEqual(r.headers.get('x-frame-options'), 'DENY', u);
      assert.strictEqual(r.headers.get('referrer-policy'), 'no-referrer', u);
      await r.arrayBuffer();
    }
  } finally { t.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- configurable name and time zone ----

test('calendar carries the configured name and gates on the configured zone', async () => {
  const zoned = { config: { year: 2026, name: 'Our Advent', timezone: 'America/New_York' } };
  const before = await setup('2026-12-01T04:59:59Z', zoned);
  try {
    seedDay(before, 1);
    const cal = await (await before.get('/api/calendar')).json();
    assert.deepStrictEqual(Object.keys(cal), ['year', 'name', 'timezone', 'today', 'doors', 'scene']);
    assert.strictEqual(cal.name, 'Our Advent');
    assert.strictEqual(cal.timezone, 'America/New_York');
    assert.strictEqual(cal.today, null);
    assert.strictEqual(cal.doors.find((d) => d.n === 1).state, 'locked');
    await empty404(await before.get('/api/days/1'));
  } finally { before.close(); }
  const after = await setup('2026-12-01T05:00:00Z', zoned);
  try {
    const [p] = seedDay(after, 1);
    const cal = await (await after.get('/api/calendar')).json();
    assert.strictEqual(cal.today, 1);
    assert.strictEqual((await after.get('/api/days/1')).status, 200);
    assert.strictEqual((await after.get(`/photos/${p.id}/full`)).status, 200);
  } finally { after.close(); }
});

test('without a configured name the calendar reports the default one', async () => {
  const t = await setup('2026-12-02T12:00:00Z');
  try {
    const cal = await (await t.get('/api/calendar')).json();
    assert.strictEqual(cal.name, 'Advent Calendar');
    assert.strictEqual(cal.timezone, 'Europe/Copenhagen');
  } finally { t.close(); }
});

test('Tokyo: the day opens at 15:00Z the day before, for the day and its photos', async () => {
  const zoned = { config: { year: 2026, timezone: 'Asia/Tokyo' } };
  const t = await setup('2026-12-04T14:59:59Z', zoned);
  try {
    const [p] = seedDay(t, 5);
    await empty404(await t.get('/api/days/5'));
    await empty404(await t.get(`/photos/${p.id}/full`));
    t.state.now = new Date('2026-12-04T15:00:00Z');
    assert.strictEqual((await t.get('/api/days/5')).status, 200);
    assert.strictEqual((await t.get(`/photos/${p.id}/full`)).status, 200);
  } finally { t.close(); }
});
