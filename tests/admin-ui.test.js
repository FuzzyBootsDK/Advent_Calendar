const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const { mountAdmin } = require('../web/admin/admin.js');
const { mountLayoutEditor } = require('../web/admin/layout.js');

const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const HOSTILE = '<img src=x onerror=alert(1)>';

function makeDays(over = {}) {
  const days = [];
  for (let n = 1; n <= 24; n++) days.push({ n, title: '', status: 'empty', photoCount: 0, ...(over[n] || {}) });
  return days;
}
const photo = (id, isCover = false) => ({ id, isCover, url: `/api/admin/photos/${id}/full`, thumbUrl: `/api/admin/photos/${id}/thumb` });

// A tiny stand-in for the admin API. Everything is recorded in `calls`.
function setup(o = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const { window } = dom;
  const state = {
    authed: o.authed !== false,
    loginStatus: o.loginStatus || 204,
    days: o.days || makeDays({ 1: { title: 'One', status: 'draft' } }),
    details: o.details || {
      1: { n: 1, title: 'One', story: 'Story one', status: 'draft', photos: [] },
      2: { n: 2, title: 'Two', story: 'Story two', status: 'ready', photos: [] },
    },
    doors: o.doors || Array.from({ length: 24 }, (_, i) => ({ n: i + 1, x: 10 + (i % 6) * 15, y: 20 + Math.floor(i / 6) * 20 })),
    scene: { santaSize: 100, santaY: 7, ...(o.scene || { background: null, snow: true, santa: true, star: { show: true, x: 16.67, y: 11.11, size: 200 } }) },
    sceneStatus: 200,
    putStatus: 200,
    uploadStatus: 201,
    uploadBody: [photo(99)],
    doorPutStatus: 200,
    doorPutStatuses: [],
    holdPuts: false,
    held: [],
    calls: [],
  };
  const confirms = [];
  let answer = true;
  window.confirm = (m) => { confirms.push(m); return answer; };
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    state.calls.push({ url, method, body, init });
    let m;
    if (url === '/api/admin/login') return reply(state.loginStatus);
    if (url === '/api/admin/logout') { state.authed = false; return reply(204); }
    if (!state.authed) return reply(401);
    if (url === '/api/admin/days') return reply(200, state.days);
    if ((m = /^\/api\/admin\/days\/(\d+)$/.exec(url))) {
      const n = Number(m[1]);
      if (method === 'GET') return reply(200, state.details[n]);
      if (state.putStatus !== 200) return reply(state.putStatus, state.putStatus === 400 ? { error: 'title must be short' } : undefined);
      Object.assign(state.details[n], body);
      return reply(200, { n, title: state.details[n].title, story: state.details[n].story, status: state.details[n].status });
    }
    if ((m = /^\/api\/admin\/days\/(\d+)\/photos$/.exec(url))) {
      return reply(state.uploadStatus, state.uploadStatus === 201 ? state.uploadBody : { error: 'Unsupported image type' });
    }
    if ((m = /^\/api\/admin\/days\/(\d+)\/photos\/order$/.exec(url))) {
      const photos = body.ids.map((id) => state.details[m[1]].photos.find((p) => p.id === id));
      return reply(200, photos);
    }
    if ((m = /^\/api\/admin\/photos\/(\d+)\/cover$/.exec(url))) {
      const id = Number(m[1]);
      return reply(200, state.details[1].photos.map((p) => ({ ...p, isCover: p.id === id })));
    }
    if ((m = /^\/api\/admin\/photos\/(\d+)$/.exec(url)) && method === 'DELETE') return reply(204);
    if (url === '/api/admin/info') return state.info ? reply(200, state.info) : reply(404);
    if (url === '/api/admin/doors') return reply(200, state.doors);
    if (url === '/api/admin/scene') {
      if (method === 'GET') return reply(200, state.scene);
      if (state.sceneStatus !== 200) return reply(state.sceneStatus, { error: 'nope' });
      state.scene = { ...state.scene, ...(body.snow !== undefined ? { snow: body.snow } : {}), ...(body.santa !== undefined ? { santa: body.santa } : {}), ...(body.santaSize !== undefined ? { santaSize: body.santaSize } : {}), ...(body.santaY !== undefined ? { santaY: body.santaY } : {}), star: { ...state.scene.star, ...(body.star || {}) } };
      return reply(200, state.scene);
    }
    if (url === '/api/admin/scene/background') {
      if (state.sceneStatus !== 200) return reply(state.sceneStatus, { error: 'Unsupported image type' });
      state.scene = { ...state.scene, background: method === 'DELETE' ? null : '/scene/' + 'b'.repeat(32) + '.webp' };
      return reply(method === 'DELETE' ? 200 : 201, state.scene);
    }
    if ((m = /^\/api\/admin\/doors\/(\d+)$/.exec(url))) {
      const st = state.doorPutStatuses.length ? state.doorPutStatuses.shift() : state.doorPutStatus;
      const result = st !== 200 ? reply(st) : reply(200, { n: Number(m[1]), x: body.x, y: body.y });
      if (state.holdPuts) return new Promise((resolve) => state.held.push(() => resolve(result)));
      return result;
    }
    if (url === '/api/admin/doors/reset') return reply(200, state.doors.map((d) => ({ ...d, x: 1, y: 2 })));
    if (url === '/api/admin/doors/shuffle') return reply(200, state.doors.map((d) => ({ ...d, x: 3, y: 4 })));
    return reply(404);
  };
  window.HTMLElement.prototype.setPointerCapture = () => {};
  window.HTMLElement.prototype.releasePointerCapture = () => {};
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0 };
  };
  const root = window.document.getElementById('root');
  const t = {
    window, document: window.document, root, state, confirms,
    setAnswer(v) { answer = v; },
    fetch,
    mount: () => mountAdmin(root, { fetch, win: window }),
    mountLayout: () => mountLayoutEditor(root, { fetch, win: window }),
    puts: () => state.calls.filter((c) => c.method === 'PUT'),
    btn: (text, scope = root) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === text),
  };
  return t;
}

const type = (t, el, value) => {
  el.value = value;
  el.dispatchEvent(new t.window.Event('input', { bubbles: true }));
  el.dispatchEvent(new t.window.Event('change', { bubbles: true }));
};
const dayBtn = (t, n) => t.root.querySelector(`[data-day="${n}"]`);

// ---------------------------------------------------------------- admin

test('hostile title and story render as text; thumbnails are the only images', async () => {
  const t = setup({
    days: makeDays({ 1: { title: HOSTILE, status: 'ready', photoCount: 2 } }),
    details: { 1: { n: 1, title: HOSTILE, story: HOSTILE, status: 'ready', photos: [photo(1, true), photo(2)] } },
  });
  await t.mount();
  await flush();
  assert.strictEqual(t.root.querySelector('input[type="text"]').value, HOSTILE);
  assert.strictEqual(t.root.querySelector('textarea').value, HOSTILE);
  const imgs = [...t.root.querySelectorAll('img')];
  assert.strictEqual(imgs.length, 2);
  for (const i of imgs) assert.ok(i.getAttribute('src').startsWith('/api/admin/photos/'));
  assert.strictEqual(t.root.querySelector('[onerror]'), null);
});

test('login: 401 shows the login screen, wrong password and rate limit messages, success loads the days', async () => {
  const t = setup({ authed: false, loginStatus: 401 });
  await t.mount();
  const pw = t.root.querySelector('input[type="password"]');
  assert.ok(pw);
  assert.ok(t.root.querySelector(`label[for="${pw.id}"]`));
  assert.ok(t.btn('Sign in'));
  pw.value = 'nope';
  t.btn('Sign in').click();
  await flush();
  assert.ok(t.root.textContent.includes('Wrong password.'));
  assert.strictEqual(pw.value, '');

  t.state.loginStatus = 429;
  pw.value = 'x';
  t.btn('Sign in').click();
  await flush();
  assert.ok(t.root.textContent.includes('Too many attempts. Try again in 15 minutes.'));

  t.state.loginStatus = 500;
  pw.value = 'x';
  t.btn('Sign in').click();
  await flush();
  assert.ok(t.root.textContent.includes('Could not sign in.'));

  t.state.loginStatus = 204;
  t.state.authed = true;
  pw.value = 'secret-pw';
  t.btn('Sign in').click();
  await flush();
  const login = t.state.calls.filter((c) => c.url === '/api/admin/login').pop();
  assert.deepStrictEqual(login.body, { password: 'secret-pw' });
  assert.strictEqual(login.init.credentials, 'same-origin');
  assert.strictEqual(login.init.headers['Content-Type'], 'application/json');
  assert.strictEqual(t.root.querySelector('input[type="password"]'), null);
  assert.ok(dayBtn(t, 24));
  assert.ok(!t.root.innerHTML.includes('secret-pw'));
});

test('shell: tabs, 24 days with status chips and photo counts, selected day highlighted', async () => {
  const t = setup({ days: makeDays({ 1: { status: 'ready', photoCount: 3 }, 2: { status: 'draft' } }) });
  await t.mount();
  await flush();
  const tabs = [...t.root.querySelectorAll('[role="tab"]')];
  assert.deepStrictEqual(tabs.map((x) => x.textContent), ['Days', 'Scene and doors']);
  assert.strictEqual(tabs[0].getAttribute('aria-selected'), 'true');
  assert.strictEqual(tabs[1].getAttribute('aria-selected'), 'false');
  assert.strictEqual(t.root.querySelectorAll('[data-day]').length, 24);
  assert.ok(dayBtn(t, 1).textContent.includes('Day 1'));
  assert.ok(dayBtn(t, 1).textContent.includes('Ready'));
  assert.ok(dayBtn(t, 1).textContent.includes('3 photos'));
  assert.ok(dayBtn(t, 2).textContent.includes('Draft'));
  assert.ok(dayBtn(t, 3).textContent.includes('Empty'));
  assert.strictEqual(dayBtn(t, 1).getAttribute('aria-current'), 'true');
  assert.strictEqual(t.root.querySelector('h1').textContent, 'Day 1');
  assert.ok(t.root.textContent.includes('Visitors see a day once its date arrives and it is Ready.'));
  assert.strictEqual(t.root.querySelector('input[type="text"]').getAttribute('maxlength'), '120');
  assert.strictEqual(t.root.querySelector('textarea').getAttribute('maxlength'), '10000');
});

test('Save is disabled until something changes and sends only the changed fields', async () => {
  const t = setup();
  await t.mount();
  await flush();
  const save = t.btn('Save');
  assert.strictEqual(save.disabled, true);
  type(t, t.root.querySelector('input[type="text"]'), 'New title');
  assert.strictEqual(save.disabled, false);
  save.click();
  await flush();
  const puts = t.puts();
  assert.strictEqual(puts.length, 1);
  assert.strictEqual(puts[0].url, '/api/admin/days/1');
  assert.deepStrictEqual(puts[0].body, { title: 'New title' });
  assert.strictEqual(puts[0].init.credentials, 'same-origin');
  assert.strictEqual(puts[0].init.headers['Content-Type'], 'application/json');
  assert.ok(t.root.textContent.includes('Saved.'));
  assert.strictEqual(t.btn('Save').disabled, true);
  assert.ok(dayBtn(t, 1).textContent.includes('Draft'));

  type(t, t.root.querySelector('select'), 'ready');
  type(t, t.root.querySelector('textarea'), 'Other story');
  t.btn('Save').click();
  await flush();
  assert.deepStrictEqual(t.puts()[1].body, { story: 'Other story', status: 'ready' });
});

test('a save error is shown, with the server message on 400', async () => {
  const t = setup();
  await t.mount();
  await flush();
  t.state.putStatus = 400;
  type(t, t.root.querySelector('input[type="text"]'), 'x');
  t.btn('Save').click();
  await flush();
  assert.ok(t.root.textContent.includes('title must be short'));
  assert.strictEqual(t.btn('Save').disabled, false);
  t.state.putStatus = 500;
  t.btn('Save').click();
  await flush();
  assert.ok(t.root.textContent.includes('Could not save.'));
});

test('switching days with unsaved edits asks first and stays put when declined', async () => {
  const t = setup();
  await t.mount();
  await flush();
  type(t, t.root.querySelector('input[type="text"]'), 'Edited');
  t.setAnswer(false);
  dayBtn(t, 2).click();
  await flush();
  assert.deepStrictEqual(t.confirms, ['Discard unsaved changes?']);
  assert.strictEqual(t.root.querySelector('input[type="text"]').value, 'Edited');
  assert.strictEqual(t.state.calls.filter((c) => c.url === '/api/admin/days/2').length, 0);
  t.setAnswer(true);
  dayBtn(t, 2).click();
  await flush();
  assert.strictEqual(t.confirms.length, 2);
  assert.strictEqual(t.root.querySelector('input[type="text"]').value, 'Two');
  // clean switch: no prompt
  dayBtn(t, 1).click();
  await flush();
  assert.strictEqual(t.confirms.length, 2);
});

test('a 401 mid-session returns to the login screen', async () => {
  const t = setup();
  await t.mount();
  await flush();
  type(t, t.root.querySelector('input[type="text"]'), 'x');
  t.state.authed = false;
  t.btn('Save').click();
  await flush();
  assert.ok(t.root.querySelector('input[type="password"]'));
  assert.strictEqual(t.root.querySelector('textarea'), null);
});

test('sign out posts to logout and shows the login screen', async () => {
  const t = setup();
  await t.mount();
  await flush();
  t.btn('Sign out').click();
  await flush();
  assert.ok(t.state.calls.some((c) => c.url === '/api/admin/logout' && c.method === 'POST'));
  assert.ok(t.root.querySelector('input[type="password"]'));
});

function withPhotos(t, n, ids) {
  t.state.details[1].photos = ids.map((id, i) => photo(id, i === 0));
  t.state.days[0].photoCount = n;
}

test('delete asks for confirmation and does nothing when declined', async () => {
  const t = setup();
  withPhotos(t, 2, [1, 2]);
  await t.mount();
  await flush();
  t.setAnswer(false);
  t.btn('Delete').click();
  await flush();
  assert.strictEqual(t.confirms.length, 1);
  assert.strictEqual(t.state.calls.filter((c) => c.method === 'DELETE').length, 0);
  assert.strictEqual(t.root.querySelectorAll('img').length, 2);
  t.setAnswer(true);
  t.btn('Delete').click();
  await flush();
  const del = t.state.calls.filter((c) => c.method === 'DELETE');
  assert.strictEqual(del.length, 1);
  assert.strictEqual(del[0].url, '/api/admin/photos/1');
  assert.strictEqual(t.root.querySelectorAll('img').length, 1);
});

test('cover and reorder buttons call the API and redraw from the response', async () => {
  const t = setup();
  withPhotos(t, 3, [1, 2, 3]);
  await t.mount();
  await flush();
  const figs = () => [...t.root.querySelectorAll('[data-photo]')];
  assert.strictEqual(figs().length, 3);
  assert.ok(figs()[0].textContent.includes('Cover'));
  t.btn('Make cover', figs()[1]).click();
  await flush();
  assert.ok(t.puts().some((c) => c.url === '/api/admin/photos/2/cover'));
  assert.ok(figs()[1].textContent.includes('Cover'));
  t.btn('Move later', figs()[0]).click();
  await flush();
  const order = t.puts().find((c) => c.url === '/api/admin/days/1/photos/order');
  assert.deepStrictEqual(order.body, { ids: [2, 1, 3] });
  assert.deepStrictEqual(figs().map((f) => f.getAttribute('data-photo')), ['2', '1', '3']);
  assert.strictEqual(t.btn('Move earlier', figs()[0]).disabled, true);
  assert.strictEqual(t.btn('Move later', figs()[2]).disabled, true);
});

test('12 photos disables adding and explains why', async () => {
  const t = setup();
  withPhotos(t, 12, Array.from({ length: 12 }, (_, i) => i + 1));
  await t.mount();
  await flush();
  const input = t.root.querySelector('input[type="file"]');
  assert.strictEqual(input.disabled, true);
  assert.ok(t.root.textContent.includes('at most 12'));
});

test('uploading sends every file under the field name "files" and shows the new photos', async () => {
  const t = setup();
  await t.mount();
  await flush();
  const input = t.root.querySelector('input[type="file"]');
  assert.strictEqual(input.getAttribute('accept'), 'image/jpeg,image/png,image/webp');
  assert.strictEqual(input.multiple, true);
  const files = [new t.window.File(['a'], 'a.png', { type: 'image/png' }), new t.window.File(['b'], 'b.png', { type: 'image/png' })];
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new t.window.Event('change', { bubbles: true }));
  await flush();
  const up = t.state.calls.find((c) => c.url === '/api/admin/days/1/photos');
  assert.strictEqual(up.method, 'POST');
  assert.ok(up.body instanceof t.window.FormData);
  assert.strictEqual(up.body.getAll('files').length, 2);
  assert.strictEqual(up.init.credentials, 'same-origin');
  assert.strictEqual(up.init.headers && up.init.headers['Content-Type'], undefined);
  assert.strictEqual(t.root.querySelectorAll('[data-photo]').length, 1);

  t.state.uploadStatus = 400;
  const input2 = t.root.querySelector('input[type="file"]');
  Object.defineProperty(input2, 'files', { value: files, configurable: true });
  input2.dispatchEvent(new t.window.Event('change', { bubbles: true }));
  await flush();
  assert.ok(t.root.textContent.includes('Unsupported image type'));
});

function previewSetup() {
  const t = setup();
  const mounts = [];
  t.window.AdventCalendar = {
    mountCalendar: async (el, o) => {
      const h = { destroyed: 0, destroy() { this.destroyed++; } };
      mounts.push({ el, o, h });
      return h;
    },
  };
  return { t, mounts };
}

test('Open preview mounts the visitor calendar on the chosen date; Escape and Close destroy it', async () => {
  const { t, mounts } = previewSetup();
  await t.mount();
  await flush();
  const date = t.root.querySelector('input[type="date"]');
  assert.ok(t.root.querySelector(`label[for="${date.id}"]`));
  date.value = '2026-12-14';
  t.btn('Open preview').click();
  await flush();
  const dlg = t.root.querySelector('[role="dialog"]');
  assert.ok(dlg);
  assert.deepStrictEqual(mounts[0].o, { apiBase: '/api/admin/preview', date: '2026-12-14', setTitle: false });
  assert.ok(dlg.contains(mounts[0].el));
  assert.ok(dlg.textContent.includes('Preview mode: showing the calendar as visitors would see it on 2026-12-14.'));
  t.document.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(mounts[0].h.destroyed, 1);
  assert.strictEqual(t.root.querySelector('[role="dialog"]'), null);

  t.btn('Open preview').click();
  await flush();
  t.btn('Close', t.root.querySelector('[role="dialog"]')).click();
  assert.strictEqual(mounts[1].h.destroyed, 1);
  assert.strictEqual(t.root.querySelector('[role="dialog"]'), null);
});

test('preview defaults to today and remounts when the date changes', async () => {
  const { t, mounts } = previewSetup();
  await t.mount();
  await flush();
  t.btn('Open preview').click();
  await flush();
  assert.match(mounts[0].o.date, /^\d{4}-\d{2}-\d{2}$/);
  const inner = t.root.querySelector('[role="dialog"] input[type="date"]');
  assert.ok(inner);
  type(t, inner, '2026-12-04');
  await flush();
  assert.strictEqual(mounts.length, 2);
  assert.strictEqual(mounts[0].h.destroyed, 1);
  assert.strictEqual(mounts[1].o.date, '2026-12-04');
});

test('Preview this day opens the preview on that day', async () => {
  const { t, mounts } = previewSetup();
  await t.mount();
  await flush();
  dayBtn(t, 2).click();
  await flush();
  t.btn('Preview this day').click();
  await flush();
  assert.ok(/^\d{4}-12-02$/.test(mounts[0].o.date));
});

async function previewDayDate(t, mounts, inputValue) {
  await t.mount();
  await flush();
  dayBtn(t, 2).click();
  await flush();
  const dateIn = t.root.querySelector('input.adm-date');
  dateIn.value = inputValue;
  t.btn('Preview this day').click();
  await flush();
  return mounts[0].o.date;
}

test('Preview this day takes the year from the admin info API, not the date input or the clock', async () => {
  const { t, mounts } = previewSetup();
  t.state.info = { name: 'Advent Calendar', year: 2026, timezone: 'Europe/Copenhagen' };
  assert.strictEqual(await previewDayDate(t, mounts, '2027-01-05'), '2026-12-02');
  assert.ok(t.state.calls.some((c) => c.url === '/api/admin/info'));
  assert.ok(!t.state.calls.some((c) => c.url.startsWith('/api/admin/preview/calendar')));
});

test('Preview this day falls back to the date input year, then the current year, when the API gives none', async () => {
  const a = previewSetup();
  assert.strictEqual(await previewDayDate(a.t, a.mounts, '2031-03-04'), '2031-12-02');
  const b = previewSetup();
  const year = new b.t.window.Date().getFullYear();
  assert.strictEqual(await previewDayDate(b.t, b.mounts, ''), year + '-12-02');
});

// --------------------------------------------------------------- layout

const doorEl = (t, n) => t.root.querySelector(`[data-door="${n}"]`);
const ptr = (t, type, x, y) => new t.window.MouseEvent(type, { clientX: x, clientY: y, bubbles: true });

test('layout: 24 doors positioned by percentage, scene image, fitted to the container', async () => {
  const t = setup();
  await t.mountLayout();
  assert.strictEqual(t.root.querySelectorAll('[data-door]').length, 24);
  assert.strictEqual(doorEl(t, 1).style.left, '10%');
  assert.strictEqual(doorEl(t, 1).style.top, '20%');
  const scene = t.root.querySelector('img');
  assert.strictEqual(scene.getAttribute('src'), '/scene.svg');
  assert.strictEqual(scene.getAttribute('alt'), '');
  assert.strictEqual(doorEl(t, 1).tabIndex, 0);
  assert.ok(t.root.querySelector('[style*="scale(1)"]'));
});

test('layout: dragging clamps to 0-100 and saves rounded percentages on release', async () => {
  const t = setup();
  await t.mountLayout();
  const d = doorEl(t, 8); // x 25, y 40 -> pointer at 360,360
  d.dispatchEvent(ptr(t, 'pointerdown', 360, 360));
  d.dispatchEvent(ptr(t, 'pointermove', 5000, -300));
  assert.strictEqual(d.style.left, '100%');
  assert.strictEqual(d.style.top, '0%');
  d.dispatchEvent(ptr(t, 'pointerup', 5000, -300));
  await flush();
  const put = t.puts().pop();
  assert.strictEqual(put.url, '/api/admin/doors/8');
  assert.deepStrictEqual(put.body, { x: 100, y: 0 });
  assert.strictEqual(put.init.credentials, 'same-origin');

  const e = doorEl(t, 9); // x 40, y 40
  e.dispatchEvent(ptr(t, 'pointerdown', 576, 360));
  e.dispatchEvent(ptr(t, 'pointermove', 576 - 20, 360 + 5));
  e.dispatchEvent(ptr(t, 'pointerup', 576 - 20, 360 + 5));
  await flush();
  assert.deepStrictEqual(t.puts().pop().body, { x: 38.61, y: 40.56 });
});

test('layout: selected door shows a tag and the side panel; a click without moving saves nothing', async () => {
  const t = setup();
  await t.mountLayout();
  const d = doorEl(t, 8);
  d.dispatchEvent(ptr(t, 'pointerdown', 360, 360));
  d.dispatchEvent(ptr(t, 'pointerup', 360, 360));
  await flush();
  assert.strictEqual(t.puts().length, 0);
  assert.ok(d.classList.contains('is-selected'));
  assert.ok(t.root.textContent.includes('Door 8'));
  assert.ok(t.root.textContent.includes('Across'));
  assert.ok(t.root.textContent.includes('Down'));
  assert.ok(t.root.textContent.includes('25%, 40%'));
});

test('layout: a failed save reverts the door to its previous position', async () => {
  const t = setup();
  await t.mountLayout();
  t.state.doorPutStatus = 500;
  const d = doorEl(t, 8);
  d.dispatchEvent(ptr(t, 'pointerdown', 360, 360));
  d.dispatchEvent(ptr(t, 'pointermove', 700, 700));
  d.dispatchEvent(ptr(t, 'pointerup', 700, 700));
  await flush();
  assert.strictEqual(d.style.left, '25%');
  assert.strictEqual(d.style.top, '40%');
  assert.ok(t.root.textContent.includes('Could not save'));
});

test('layout: arrow keys move by 1% (Shift 5%) and save after a debounce on keyup', async () => {
  const t = setup();
  const timers = [];
  t.window.setTimeout = (fn) => { timers.push(fn); return timers.length; };
  t.window.clearTimeout = (id) => { timers[id - 1] = null; };
  await t.mountLayout();
  const d = doorEl(t, 8); // 25, 40
  const key = (type, k, shift = false) => d.dispatchEvent(new t.window.KeyboardEvent(type, { key: k, shiftKey: shift, bubbles: true }));
  key('keydown', 'ArrowRight');
  key('keyup', 'ArrowRight');
  key('keydown', 'ArrowDown', true);
  key('keyup', 'ArrowDown', true);
  assert.strictEqual(d.style.left, '26%');
  assert.strictEqual(d.style.top, '45%');
  assert.strictEqual(t.puts().length, 0);
  timers.filter(Boolean).forEach((fn) => fn());
  await flush();
  assert.strictEqual(t.puts().length, 1);
  assert.deepStrictEqual(t.puts()[0].body, { x: 26, y: 45 });
});

test('layout: reset and shuffle ask first, then redraw from the returned list', async () => {
  const t = setup();
  await t.mountLayout();
  t.setAnswer(false);
  t.btn('Reset all to grid').click();
  await flush();
  assert.strictEqual(t.confirms.length, 1);
  assert.strictEqual(t.state.calls.filter((c) => c.method === 'POST').length, 0);
  t.setAnswer(true);
  t.btn('Reset all to grid').click();
  await flush();
  assert.strictEqual(t.state.calls.filter((c) => c.url === '/api/admin/doors/reset').length, 1);
  assert.strictEqual(doorEl(t, 3).style.left, '1%');
  t.btn('Shuffle door numbers').click();
  await flush();
  assert.strictEqual(t.state.calls.filter((c) => c.url === '/api/admin/doors/shuffle').length, 1);
  assert.strictEqual(doorEl(t, 3).style.left, '3%');
  assert.strictEqual(t.confirms.length, 3);
});

test('layout: destroy removes the resize listener', async () => {
  const t = setup();
  const added = [];
  const removed = [];
  const add = t.window.addEventListener.bind(t.window);
  const rem = t.window.removeEventListener.bind(t.window);
  t.window.addEventListener = (type, fn, o) => { if (type === 'resize') added.push(fn); add(type, fn, o); };
  t.window.removeEventListener = (type, fn, o) => { if (type === 'resize') removed.push(fn); rem(type, fn, o); };
  const h = await t.mountLayout();
  assert.strictEqual(added.length, 1);
  h.destroy();
  assert.deepStrictEqual(removed, added);
});

test('Scene and doors tab mounts the layout editor and a layout 401 returns to login', async () => {
  const t = setup();
  t.window.AdventAdminLayout = { mountLayoutEditor };
  await t.mount();
  await flush();
  [...t.root.querySelectorAll('[role="tab"]')][1].click();
  await flush();
  assert.strictEqual(t.root.querySelectorAll('[data-door]').length, 24);
  assert.strictEqual([...t.root.querySelectorAll('[role="tab"]')][1].getAttribute('aria-selected'), 'true');
  t.state.authed = false;
  t.btn('Reset all to grid').click();
  await flush();
  assert.ok(t.root.querySelector('input[type="password"]'));
});

// ------------------------------------------------------------ fix round 1

test('Escape with a visitor card open closes only the card (real calendar.js); a second Escape closes the preview', async () => {
  const t = setup();
  const real = require('../web/shared/calendar.js');
  const handles = [];
  t.window.AdventCalendar = {
    mountCalendar: async (el, o) => { const h = await real.mountCalendar(el, o); const d = h.destroy; h.destroyed = 0; h.destroy = () => { h.destroyed++; d(); }; handles.push(h); return h; },
  };
  t.window.fetch = async (url) => {
    if (url.startsWith('/api/admin/preview/calendar')) {
      const doors = Array.from({ length: 24 }, (_, i) => ({ n: i + 1, x: 10 + (i % 6) * 12, y: 20 + Math.floor(i / 6) * 15, state: i + 1 === 5 ? 'open' : 'locked' }));
      return reply(200, { year: 2026, today: null, doors });
    }
    if (url.startsWith('/api/admin/preview/days/5')) return reply(200, { n: 5, title: 'Five', story: 'Story', photos: [] });
    return reply(404, {});
  };
  await t.mount();
  await flush();
  t.btn('Open preview').click();
  await flush();
  const stage = t.root.querySelector('.adm-preview-stage');
  stage.querySelector('[data-door="5"]').click();
  await flush();
  assert.ok(stage.querySelector('.ac-card'));
  const esc = () => t.document.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  esc();
  assert.strictEqual(stage.querySelector('.ac-card'), null);
  assert.ok(t.root.querySelector('.adm-overlay'));
  assert.strictEqual(handles[0].destroyed, 0);
  esc();
  assert.strictEqual(t.root.querySelector('.adm-overlay'), null);
  assert.strictEqual(handles[0].destroyed, 1);
});

test('preview: the banner is its own row before the stage; a mount rejection shows an error', async () => {
  const t = setup();
  t.window.AdventCalendar = { mountCalendar: () => Promise.reject(new Error('boom')) };
  await t.mount();
  await flush();
  t.btn('Open preview').click();
  await flush();
  const ov = t.root.querySelector('.adm-overlay');
  assert.ok(ov.children[0].classList.contains('adm-preview-bar'));
  assert.ok(ov.children[1].classList.contains('adm-preview-stage'));
  assert.ok(ov.children[1].textContent.includes('could not be loaded'));
});

const arrow = (t, d, type, k = 'ArrowRight') => d.dispatchEvent(new t.window.KeyboardEvent(type, { key: k, bubbles: true }));
function fakeTimers(t) {
  const timers = [];
  t.window.setTimeout = (fn) => { timers.push(fn); return timers.length; };
  t.window.clearTimeout = (id) => { timers[id - 1] = null; };
}

test('layout: a pending keyboard move is sent when the editor is destroyed', async () => {
  const t = setup();
  fakeTimers(t);
  const h = await t.mountLayout();
  const d = doorEl(t, 8);
  arrow(t, d, 'keydown');
  arrow(t, d, 'keyup');
  assert.strictEqual(t.puts().length, 0);
  h.destroy();
  await flush();
  assert.deepStrictEqual(t.puts().map((c) => [c.url, c.body]), [['/api/admin/doors/8', { x: 26, y: 40 }]]);
});

test('layout: a pending keyboard move is sent before Reset and Shuffle', async () => {
  const t = setup();
  fakeTimers(t);
  await t.mountLayout();
  const d = doorEl(t, 8);
  arrow(t, d, 'keydown');
  arrow(t, d, 'keyup');
  t.btn('Reset all to grid').click();
  await flush();
  const order = t.state.calls.map((c) => c.method + ' ' + c.url);
  assert.ok(order.indexOf('PUT /api/admin/doors/8') > -1);
  assert.ok(order.indexOf('PUT /api/admin/doors/8') < order.indexOf('POST /api/admin/doors/reset'));
});

test('layout: dragging A to B and back to A while B is in flight still sends A', async () => {
  const t = setup();
  t.state.holdPuts = true;
  await t.mountLayout();
  const d = doorEl(t, 8); // 25, 40
  d.dispatchEvent(ptr(t, 'pointerdown', 360, 360));
  d.dispatchEvent(ptr(t, 'pointermove', 700, 700));
  d.dispatchEvent(ptr(t, 'pointerup', 700, 700));
  d.dispatchEvent(ptr(t, 'pointerdown', 700, 700));
  d.dispatchEvent(ptr(t, 'pointermove', 360, 360));
  d.dispatchEvent(ptr(t, 'pointerup', 360, 360));
  assert.strictEqual(t.puts().length, 2);
  assert.deepStrictEqual(t.puts()[1].body, { x: 25, y: 40 });
  t.state.held.forEach((f) => f());
  await flush();
  assert.strictEqual(d.style.left, '25%');
  assert.strictEqual(d.style.top, '40%');
});

test('layout: when the second of two quick moves fails, the door reverts to the last confirmed position', async () => {
  const t = setup();
  t.state.holdPuts = true;
  t.state.doorPutStatuses = [200, 500];
  await t.mountLayout();
  const d = doorEl(t, 8);
  d.dispatchEvent(ptr(t, 'pointerdown', 360, 360));
  d.dispatchEvent(ptr(t, 'pointermove', 700, 700));
  d.dispatchEvent(ptr(t, 'pointerup', 700, 700));
  d.dispatchEvent(ptr(t, 'pointerdown', 700, 700));
  d.dispatchEvent(ptr(t, 'pointermove', 900, 900));
  d.dispatchEvent(ptr(t, 'pointerup', 900, 900));
  assert.strictEqual(t.puts().length, 2);
  t.state.held[0]();
  await flush();
  t.state.held[1]();
  await flush();
  assert.strictEqual(d.style.left, '48.61%');
  assert.strictEqual(d.style.top, '77.78%');
  assert.ok(t.root.textContent.includes('Could not save'));
});

test('layout: dragging at a scale other than 1 maps pointer deltas to the right percentages', async () => {
  const t = setup();
  t.window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 720, height: 450, right: 720, bottom: 450, x: 0, y: 0 });
  await t.mountLayout();
  assert.ok(t.root.querySelector('[style*="scale(0.5)"]'));
  const d = doorEl(t, 8); // 25, 40 -> pointer 180,180
  d.dispatchEvent(ptr(t, 'pointerdown', 180, 180));
  d.dispatchEvent(ptr(t, 'pointermove', 180 + 72, 180 + 45));
  d.dispatchEvent(ptr(t, 'pointerup', 180 + 72, 180 + 45));
  await flush();
  assert.deepStrictEqual(t.puts().pop().body, { x: 35, y: 50 });
});

// ------------------------------------------------- configured name and zone

const bar = (t) => t.root.querySelector('.adm-brand');
const sub = (t) => t.root.querySelector('.adm-sub');

test('the admin header and page title use the configured name, as text', async () => {
  const t = setup({ details: { 2: { n: 2, title: '', story: '', status: 'empty', photos: [] } } });
  t.state.info = { name: HOSTILE, year: 2026, timezone: 'Europe/Copenhagen' };
  await t.mount();
  await flush();
  assert.strictEqual(bar(t).textContent, HOSTILE + ' · Admin');
  assert.strictEqual(t.document.title, HOSTILE + ' · Admin');
  assert.strictEqual(bar(t).children.length, 0);
  assert.strictEqual(t.root.querySelector('[onerror]'), null);
});

test('the day editor shows the configured time zone, as text', async () => {
  const t = setup();
  t.state.info = { name: 'Family Advent', year: 2026, timezone: 'Pacific/Auckland' };
  await t.mount();
  await flush();
  dayBtn(t, 2).click();
  await flush();
  assert.strictEqual(sub(t).textContent, 'Opens 2 December at 00:00, Pacific/Auckland time');
  assert.ok(!t.root.textContent.includes('Copenhagen'));
  assert.strictEqual(sub(t).children.length, 0);
});

test('without usable info the header falls back to the default name and the editor names no zone', async () => {
  for (const info of [null, { name: 5, year: 'x', timezone: '' }]) {
    const t = setup();
    if (info) t.state.info = info;
    await t.mount();
    await flush();
    assert.strictEqual(bar(t).textContent, 'Advent Calendar · Admin');
    dayBtn(t, 2).click();
    await flush();
    assert.strictEqual(sub(t).textContent, 'Opens 2 December at 00:00');
  }
});

test('a failing info request does not stop the admin from loading', async () => {
  const t = setup();
  t.state.info = { name: 'X', year: 2026, timezone: 'UTC' };
  const inner = t.fetch;
  t.fetch = async (url, init) => { if (url === '/api/admin/info') throw new Error('down'); return inner(url, init); };
  await mountAdmin(t.root, { fetch: t.fetch, win: t.window });
  await flush();
  assert.ok(dayBtn(t, 2));
  assert.strictEqual(bar(t).textContent, 'Advent Calendar · Admin');
});

// ------------------------------------------- preview "today" in the configured zone

function freezeClock(t, iso) {
  const RealDate = t.window.Date;
  t.window.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(iso); }
    static now() { return new RealDate(iso).getTime(); }
  };
}

test('Open preview defaults to today in the configured zone, not the browser date', async () => {
  const { t, mounts } = previewSetup();
  t.state.info = { name: 'X', year: 2026, timezone: 'Asia/Tokyo' };
  freezeClock(t, '2026-12-05T20:00:00Z'); // already 6 December in Tokyo
  await t.mount();
  await flush();
  t.root.querySelector('input.adm-date').value = '';
  t.btn('Open preview').click();
  await flush();
  assert.strictEqual(mounts[0].o.date, '2026-12-06');
});

test('Open preview falls back to the browser date without info', async () => {
  const { t, mounts } = previewSetup();
  freezeClock(t, '2026-12-05T12:00:00Z');
  await t.mount();
  await flush();
  t.root.querySelector('input.adm-date').value = '';
  t.btn('Open preview').click();
  await flush();
  const d = new t.window.Date();
  const pad = (v) => String(v).padStart(2, '0');
  assert.strictEqual(mounts[0].o.date, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
});

test('the year fallback for Preview this day also uses the configured zone', async () => {
  const { t, mounts } = previewSetup();
  t.state.info = { name: 'X', year: null, timezone: 'Asia/Tokyo' };
  freezeClock(t, '2026-12-31T20:00:00Z'); // 1 January 2027 in Tokyo
  assert.strictEqual(await previewDayDate(t, mounts, ''), '2027-12-02');
});

// ---------------------------------------------------------------- scene

const sceneSetup = async (o) => { const t = setup(o); await t.mountLayout(); return t; };
const star = (t) => t.root.querySelector('.adl-star');
const checkbox = (t, label) => [...t.root.querySelectorAll('label.adl-check')].find((l) => l.textContent.includes(label)).querySelector('input');
const scenePuts = (t) => t.puts().filter((c) => c.url === '/api/admin/scene');
const BG = '/scene/' + 'b'.repeat(32) + '.webp';

test('scene: the card shows the saved switches, star size and the background', async () => {
  const t = await sceneSetup({ scene: { background: BG, snow: false, santa: true, star: { show: true, x: 50, y: 20, size: 300 } } });
  assert.strictEqual(t.root.querySelector('img.adl-scene').getAttribute('src'), BG);
  assert.strictEqual(checkbox(t, 'Snow').checked, false);
  assert.strictEqual(checkbox(t, 'Santa').checked, true);
  assert.strictEqual(checkbox(t, 'star').checked, true);
  assert.strictEqual(t.root.querySelector('#adl-star-size').value, '300');
  assert.strictEqual(star(t).style.left, '50%');
  assert.strictEqual(star(t).style.width, '300px');
  assert.strictEqual(star(t).style.marginLeft, '-150px');
  assert.strictEqual(t.btn('Use the built-in scene').disabled, false);
});

test('scene: switches save at once; hiding the star hides it and greys out its size', async () => {
  const t = await sceneSetup();
  assert.strictEqual(t.btn('Use the built-in scene').disabled, true, 'nothing to reset yet');
  checkbox(t, 'Snow').click();
  await flush();
  checkbox(t, 'Santa').click();
  await flush();
  checkbox(t, 'star').click();
  await flush();
  assert.deepStrictEqual(scenePuts(t).map((c) => c.body), [{ snow: false }, { santa: false }, { star: { show: false } }]);
  assert.strictEqual(star(t).style.display, 'none');
  assert.strictEqual(t.root.querySelector('#adl-star-size').disabled, true);
});

test('scene: dragging the star saves its new position as percentages', async () => {
  const t = await sceneSetup();
  const s = star(t); // at 16.67%, 11.11% = about (240, 100) in the 1440x900 frame
  s.dispatchEvent(ptr(t, 'pointerdown', 240, 100));
  s.dispatchEvent(ptr(t, 'pointermove', 720, 450));
  assert.strictEqual(s.style.left, '50%');
  assert.strictEqual(s.style.top, '50%');
  s.dispatchEvent(ptr(t, 'pointerup', 720, 450));
  await flush();
  assert.deepStrictEqual(scenePuts(t).map((c) => c.body), [{ star: { x: 50, y: 50 } }]);
});

test('scene: arrow keys nudge the star and save after a pause', async () => {
  const t = await sceneSetup();
  const s = star(t);
  s.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
  s.dispatchEvent(new t.window.KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
  assert.strictEqual(scenePuts(t).length, 0, 'not yet, it waits for a pause');
  await new Promise((r) => setTimeout(r, 600));
  assert.deepStrictEqual(scenePuts(t).map((c) => c.body), [{ star: { x: 21.67, y: 11.11 } }]);
});

test('scene: the size slider previews live and saves when released', async () => {
  const t = await sceneSetup();
  const slider = t.root.querySelector('#adl-star-size');
  slider.value = '350';
  slider.dispatchEvent(new t.window.Event('input', { bubbles: true }));
  assert.strictEqual(star(t).style.width, '350px');
  assert.strictEqual(scenePuts(t).length, 0);
  slider.dispatchEvent(new t.window.Event('change', { bubbles: true }));
  await flush();
  assert.deepStrictEqual(scenePuts(t).map((c) => c.body), [{ star: { size: 350 } }]);
});

test('scene: a failed save puts the screen back and says so', async () => {
  const t = await sceneSetup();
  t.state.sceneStatus = 500;
  checkbox(t, 'Snow').click();
  await flush();
  assert.strictEqual(checkbox(t, 'Snow').checked, true);
  assert.match(t.root.querySelector('.adm-error').textContent, /Could not change the snow/);
});

test('scene: uploading a picture sends it as a file and shows it as the background', async () => {
  const t = await sceneSetup();
  const input = t.root.querySelector('input[type=file]');
  assert.strictEqual(input.accept, 'image/jpeg,image/png,image/webp');
  const file = new t.window.File(['x'], 'night.png', { type: 'image/png' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new t.window.Event('change', { bubbles: true }));
  await flush();
  const post = t.state.calls.find((c) => c.method === 'POST' && c.url === '/api/admin/scene/background');
  assert.ok(post, 'posted');
  assert.ok(post.body instanceof t.window.FormData);
  assert.strictEqual(post.body.get('file').name, 'night.png');
  assert.strictEqual(t.root.querySelector('img.adl-scene').getAttribute('src'), BG);
  assert.strictEqual(t.btn('Upload a background picture').disabled, false);
});

test('scene: a refused upload shows the server message and keeps the old picture', async () => {
  const t = await sceneSetup();
  t.state.sceneStatus = 400;
  const input = t.root.querySelector('input[type=file]');
  Object.defineProperty(input, 'files', { value: [new t.window.File(['x'], 'a.gif')], configurable: true });
  input.dispatchEvent(new t.window.Event('change', { bubbles: true }));
  await flush();
  assert.match(t.root.querySelector('.adm-error').textContent, /Unsupported image type/);
  assert.strictEqual(t.root.querySelector('img.adl-scene').getAttribute('src'), '/scene.svg');
});

test('scene: going back to the built-in scene asks first, then deletes the upload', async () => {
  const t = await sceneSetup({ scene: { background: BG, snow: true, santa: true, star: { show: true, x: 10, y: 10, size: 200 } } });
  t.confirms.length = 0;
  t.setAnswer(false);
  t.btn('Use the built-in scene').click();
  await flush();
  assert.strictEqual(t.confirms.length, 1);
  assert.ok(!t.state.calls.some((c) => c.method === 'DELETE'));
  t.setAnswer(true);
  t.btn('Use the built-in scene').click();
  await flush();
  assert.ok(t.state.calls.some((c) => c.method === 'DELETE' && c.url === '/api/admin/scene/background'));
  assert.strictEqual(t.root.querySelector('img.adl-scene').getAttribute('src'), '/scene.svg');
});

test('scene: Santa’s route is drawn in the admin, sized and placed from the saved settings', async () => {
  const t = await sceneSetup({ scene: { background: null, snow: true, santa: true, santaSize: 200, santaY: 20, star: { show: true, x: 10, y: 10, size: 200 } } });
  const sleigh = t.root.querySelector('img.adl-santa');
  assert.ok(sleigh);
  assert.strictEqual(sleigh.style.width, '864px'); // 432 px at 100%
  assert.strictEqual(sleigh.style.top, '180px');   // 20% of 900
  assert.ok(t.root.querySelector('svg.adl-path polyline[stroke-dasharray]'), 'the dotted route');
  assert.strictEqual(t.root.querySelector('#adl-santa-size').value, '200');
  assert.strictEqual(t.root.querySelector('#adl-santa-y').value, '20');
});

test('scene: the size and height sliders preview live and save when let go', async () => {
  const t = await sceneSetup();
  const size = t.root.querySelector('#adl-santa-size');
  size.value = '150';
  size.dispatchEvent(new t.window.Event('input', { bubbles: true }));
  assert.strictEqual(t.root.querySelector('img.adl-santa').style.width, '648px');
  assert.strictEqual(scenePuts(t).length, 0, 'not saved while dragging');
  size.dispatchEvent(new t.window.Event('change', { bubbles: true }));
  await flush();
  const y = t.root.querySelector('#adl-santa-y');
  y.value = '30';
  y.dispatchEvent(new t.window.Event('change', { bubbles: true }));
  await flush();
  assert.deepStrictEqual(scenePuts(t).map((c) => c.body), [{ santaSize: 150 }, { santaY: 30 }]);
});

test('scene: switching Santa off hides his route and greys out the sliders', async () => {
  const t = await sceneSetup();
  checkbox(t, 'Santa').click();
  await flush();
  assert.strictEqual(t.root.querySelector('img.adl-santa').style.display, 'none');
  assert.strictEqual(t.root.querySelector('#adl-santa-size').disabled, true);
  assert.strictEqual(t.btn('Preview Santa’s flight').disabled, true);
});

test('scene: the preview button flies the sleigh across the picture', async () => {
  const t = await sceneSetup();
  const anims = [];
  t.window.HTMLElement.prototype.animate = function (frames, opts) { const a = { frames, opts, onfinish: null }; anims.push(a); return a; };
  t.btn('Preview Santa’s flight').click();
  assert.strictEqual(anims.length, 1);
  assert.ok(anims[0].frames[0].transform.includes('translateX(-'), 'starts off the left edge');
  assert.ok(Number(/translateX\((-?\d+)px/.exec(anims[0].frames[3].transform)[1]) >= 1440, 'ends past the right edge');
  t.btn('Preview Santa’s flight').click();
  assert.strictEqual(anims.length, 1, 'a second click while flying does nothing');
  anims[0].onfinish();
  t.btn('Preview Santa’s flight').click();
  assert.strictEqual(anims.length, 2);
});
