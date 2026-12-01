const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const { mountCalendar } = require('../web/shared/calendar.js');

// Mounted calendars keep a refresh interval on their jsdom window; close every window at the end.
const openWindows = [];
test.after(() => { openWindows.forEach((w) => w.close()); });

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

function calendar(states, name, timezone) {
  const doors = [];
  for (let n = 1; n <= 24; n++) doors.push({ n, x: (n % 6) * 15 + 5, y: Math.floor(n / 6) * 20 + 20, state: states[n] || 'locked' });
  const todayN = Object.keys(states).find((k) => states[k] === 'today');
  return { year: 2026, name, timezone, today: todayN ? Number(todayN) : null, doors };
}

function setup({ states, days = {}, fail = false, name, timezone }) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const { window } = dom;
  openWindows.push(window);
  const calls = [];
  window.fetch = async (url) => {
    calls.push(url);
    if (fail) throw new Error('down');
    if (url.startsWith('/api/calendar')) return { ok: true, status: 200, json: async () => calendar(states, name, timezone) };
    const m = /^\/api\/days\/(\d+)/.exec(url);
    const day = m && days[Number(m[1])];
    if (!day) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => day };
  };
  const root = window.document.getElementById('root');
  return { window, document: window.document, root, calls, mount: (opts) => mountCalendar(root, { apiBase: '/api', ...opts }) };
}

const door = (t, n) => t.root.querySelector(`button[data-door="${n}"]`);
const day = (n, o = {}) => ({ n, title: 'Title ' + n, story: 'Story ' + n, photos: [], ...o });

test('hostile title and story render as text only', async () => {
  const t = setup({ states: { 5: 'today' }, days: { 5: day(5, { title: '<b>Hi</b>', story: '<img src=x onerror=alert(1)>' }) } });
  await t.mount();
  door(t, 5).click();
  await flush();
  const card = t.root.querySelector('[role="dialog"]');
  assert.ok(card);
  assert.strictEqual(card.querySelector('img'), null);
  assert.strictEqual(card.querySelector('b'), null);
  assert.ok(card.textContent.includes('<b>Hi</b>'));
  assert.ok(card.textContent.includes('<img src=x onerror=alert(1)>'));
});

test('blank lines split the story into paragraphs', async () => {
  const t = setup({ states: { 5: 'today' }, days: { 5: day(5, { story: 'One\n\nTwo' }) } });
  await t.mount();
  door(t, 5).click();
  await flush();
  const ps = t.root.querySelectorAll('[role="dialog"] .ac-story p');
  assert.strictEqual(ps.length, 2);
  assert.strictEqual(ps[0].textContent, 'One');
  assert.strictEqual(ps[1].textContent, 'Two');
});

test('locked door is disabled with a padlock and never fetches; open door fetches once', async () => {
  const t = setup({ states: { 3: 'open', 4: 'today' }, days: { 3: day(3) } });
  await t.mount();
  const locked = door(t, 9);
  assert.strictEqual(locked.disabled, true);
  assert.strictEqual(locked.getAttribute('aria-label'), 'Door 9, locked');
  assert.ok(locked.querySelector('svg'));
  assert.strictEqual(door(t, 3).getAttribute('aria-label'), 'Door 3');
  assert.strictEqual(door(t, 4).getAttribute('aria-label'), 'Door 4, opens today');
  assert.strictEqual(door(t, 3).querySelector('svg'), null);
  locked.click();
  locked.dispatchEvent(new t.window.MouseEvent('click', { bubbles: true }));
  await flush();
  assert.strictEqual(t.calls.filter((u) => u.includes('/days/')).length, 0);
  door(t, 3).click();
  await flush();
  assert.strictEqual(t.calls.filter((u) => u.includes('/days/3')).length, 1);
});

test('footer texts', async () => {
  let t = setup({ states: { 5: 'today' } });
  await t.mount();
  assert.ok(t.root.textContent.includes('Today is 5 December. The next door opens at midnight.'));
  t = setup({ states: { 5: 'today' }, timezone: 'Asia/Tokyo' });
  await t.mount();
  assert.strictEqual(t.root.querySelector('.ac-footer').textContent, 'Today is 5 December. The next door opens at midnight (Asia/Tokyo).');
  assert.ok(t.root.textContent.includes('Advent Calendar'));
  assert.ok(t.root.textContent.includes('24 doors. One opens every morning.'));
  const all = {};
  for (let n = 1; n <= 24; n++) all[n] = 'open';
  t = setup({ states: all });
  await t.mount();
  assert.ok(t.root.textContent.includes('All 24 doors are open.'));
  t = setup({ states: { 2: 'open' } });
  await t.mount();
  assert.ok(t.root.textContent.includes('A new door opens every morning.'));
});

test('date option is passed to calendar and day requests', async () => {
  const t = setup({ states: { 5: 'today' }, days: { 5: day(5) } });
  await t.mount({ date: '2026-12-05' });
  door(t, 5).click();
  await flush();
  assert.ok(t.calls.includes('/api/calendar?date=2026-12-05'));
  assert.ok(t.calls.includes('/api/days/5?date=2026-12-05'));
});

test('404 day shows no card and refetches the calendar', async () => {
  const t = setup({ states: { 5: 'today' }, days: {} });
  await t.mount();
  door(t, 5).click();
  await flush();
  assert.strictEqual(t.root.querySelector('[role="dialog"]'), null);
  assert.strictEqual(t.calls.filter((u) => u.startsWith('/api/calendar')).length, 2);
});

test('calendar failure shows a plain message', async () => {
  const t = setup({ states: {}, fail: true });
  await t.mount();
  assert.ok(t.root.textContent.includes('Could not load the calendar. Please try again.'));
});

test('unsafe photo urls are not used as src', async () => {
  const photos = [
    { id: 1, url: '//evil.example/x.png', thumbUrl: 'javascript:alert(1)', isCover: true },
    { id: 2, url: '/photos/2/full', thumbUrl: '/photos/2/thumb', isCover: false },
  ];
  const t = setup({ states: { 5: 'today' }, days: { 5: day(5, { photos }) } });
  await t.mount();
  door(t, 5).click();
  await flush();
  const srcs = [...t.root.querySelectorAll('[role="dialog"] img')].map((i) => i.getAttribute('src'));
  assert.ok(srcs.length > 0);
  for (const s of srcs) assert.ok(s.startsWith('/') && !s.startsWith('//'), s);
  assert.ok(!srcs.some((s) => s.includes('evil') || s.includes('javascript')));
});

test('Escape closes the card and focus returns to the door', async () => {
  const t = setup({ states: { 5: 'today' }, days: { 5: day(5) } });
  await t.mount();
  door(t, 5).focus();
  door(t, 5).click();
  await flush();
  assert.ok(t.root.querySelector('[role="dialog"]'));
  assert.ok(t.root.querySelector('[role="dialog"]').contains(t.document.activeElement));
  t.document.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(t.root.querySelector('[role="dialog"]'), null);
  assert.strictEqual(t.document.activeElement, door(t, 5));
});

test('neighbour links only for open or today neighbours and navigate', async () => {
  const t = setup({ states: { 4: 'open', 5: 'today' }, days: { 4: day(4), 5: day(5) } });
  await t.mount();
  door(t, 5).click();
  await flush();
  const links = [...t.root.querySelectorAll('[role="dialog"] .ac-nav button')].map((b) => b.textContent);
  assert.deepStrictEqual(links, ['← Door 4']);
  t.root.querySelector('[role="dialog"] .ac-nav button').click();
  await flush();
  assert.ok(t.root.querySelector('[role="dialog"]').textContent.includes('Title 4'));
  assert.strictEqual(t.root.querySelectorAll('[role="dialog"]').length, 1);
});

// ---- fix round 1: malformed payloads and remounting ----

const MSG = 'Could not load the calendar. Please try again.';

function rawSetup(handler) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const { window } = dom;
  openWindows.push(window);
  window.fetch = async (url) => handler(url);
  const root = window.document.getElementById('root');
  return { window, document: window.document, root, mount: (o) => mountCalendar(root, { apiBase: '/api', ...o }) };
}
const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

test('malformed calendar payloads end in the message without throwing', async () => {
  const bad = [{ doors: null }, { doors: 'x' }, null, 'str', {}];
  for (const body of bad) {
    const t = rawSetup(() => json(body));
    await t.mount();
    assert.ok(t.root.textContent.includes(MSG), JSON.stringify(body));
  }
});

test('malformed doors are skipped, good ones kept', async () => {
  const doors = [null, 7, { n: 3, x: 'a', y: 1, state: 'open' }, { n: 99, x: 1, y: 1, state: 'open' },
    { n: 1.5, x: 1, y: 1, state: 'open' }, { n: 4, x: Infinity, y: 1, state: 'open' }, { n: 5, x: 10, y: 20, state: 'open' }];
  const t = rawSetup(() => json({ doors }));
  await t.mount();
  assert.strictEqual(t.root.querySelectorAll('button[data-door]').length, 1);
  assert.ok(door(t, 5));
});

test('a day whose photos is an object or whose n is bad renders safely', async () => {
  const t = rawSetup((u) => (u.startsWith('/api/calendar')
    ? json(calendar({ 5: 'today', 6: 'open' }))
    : json(u.includes('/5') ? { n: 5, title: 'T', story: 'S', photos: { a: 1 } } : { n: '6; x', title: 'T', story: 'S', photos: [] })));
  await t.mount();
  door(t, 5).click();
  await flush();
  assert.ok(t.root.querySelector('[role="dialog"]'));
  assert.strictEqual(t.root.querySelectorAll('[role="dialog"] img').length, 0);
  t.document.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'Escape' }));
  door(t, 6).click();
  await flush();
  assert.strictEqual(t.root.querySelector('[role="dialog"]'), null);
});

test('refresh with a malformed calendar does not reject or wipe the doors', async () => {
  let calls = 0;
  const t = rawSetup((u) => {
    if (u.startsWith('/api/calendar')) return json(++calls === 1 ? calendar({ 5: 'today' }) : { doors: null });
    return json({}, false, 404);
  });
  await t.mount();
  door(t, 5).click();
  await flush();
  assert.ok(door(t, 5));
});

test('remount into the same root leaves one resize listener', async () => {
  const t = rawSetup(() => json(calendar({ 5: 'today' })));
  const added = [];
  const removed = [];
  const add = t.window.addEventListener.bind(t.window);
  const rem = t.window.removeEventListener.bind(t.window);
  t.window.addEventListener = (type, fn, o) => { if (type === 'resize') added.push(fn); add(type, fn, o); };
  t.window.removeEventListener = (type, fn, o) => { if (type === 'resize') removed.push(fn); rem(type, fn, o); };
  const h1 = await t.mount();
  assert.strictEqual(typeof h1.destroy, 'function');
  const staleFrame = t.root.querySelector('.ac-frame');
  await t.mount();
  assert.strictEqual(added.length, 2);
  assert.deepStrictEqual(removed, [added[0]]);
  staleFrame.style.transform = '';
  t.window.dispatchEvent(new t.window.Event('resize'));
  assert.strictEqual(staleFrame.style.transform, '', 'stale instance must not react');
  assert.ok(t.root.querySelector('.ac-frame').style.transform.includes('scale('));
  assert.strictEqual(t.root.querySelectorAll('.ac-frame').length, 1);
});

test('remount with a card open: Escape does nothing and no backdrop remains', async () => {
  const t = rawSetup((u) => (u.startsWith('/api/calendar') ? json(calendar({ 5: 'today' })) : json(day(5))));
  await t.mount();
  door(t, 5).click();
  await flush();
  assert.ok(t.root.querySelector('.ac-backdrop'));
  await t.mount();
  assert.strictEqual(t.root.querySelector('.ac-backdrop'), null);
  t.document.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  t.document.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  assert.strictEqual(t.root.querySelector('.ac-backdrop'), null);
});

test('a day response arriving after a remount does not render', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const t = rawSetup(async (u) => {
    if (u.startsWith('/api/calendar')) return json(calendar({ 5: 'today' }));
    await gate;
    return json(day(5));
  });
  await t.mount();
  door(t, 5).click();
  await flush();
  await t.mount();
  release();
  await flush();
  assert.strictEqual(t.root.querySelector('[role="dialog"]'), null);
  assert.strictEqual(t.root.querySelectorAll('.ac-backdrop').length, 0);
});

test('a calendar response arriving after a remount does not render', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let n = 0;
  const t = rawSetup(async () => {
    if (++n === 1) { await gate; return json(calendar({ 1: 'today' })); }
    return json(calendar({ 2: 'today' }));
  });
  const first = t.mount();
  await t.mount();
  release();
  await first;
  await flush();
  assert.ok(door(t, 2).classList.contains('ac-door--today'));
  assert.strictEqual(t.root.querySelectorAll('.ac-frame').length, 1);
  assert.ok(!door(t, 1).classList.contains('ac-door--today'));
});

// ---- auto refresh (midnight rollover) ----

function refreshSetup(handler) {
  const t = rawSetup(handler);
  let clock = 1000000;
  t.advance = (ms) => { clock += ms; };
  t.timers = [];
  t.cleared = [];
  t.window.setInterval = (fn, ms) => { t.timers.push({ fn, ms }); return t.timers.length; };
  t.window.clearInterval = (id) => { t.cleared.push(id); };
  t.listeners = { doc: [], win: [], docRemoved: [], winRemoved: [] };
  const dAdd = t.document.addEventListener.bind(t.document);
  const dRem = t.document.removeEventListener.bind(t.document);
  const wAdd = t.window.addEventListener.bind(t.window);
  const wRem = t.window.removeEventListener.bind(t.window);
  t.document.addEventListener = (type, fn, o) => { t.listeners.doc.push([type, fn]); dAdd(type, fn, o); };
  t.document.removeEventListener = (type, fn, o) => { t.listeners.docRemoved.push([type, fn]); dRem(type, fn, o); };
  t.window.addEventListener = (type, fn, o) => { t.listeners.win.push([type, fn]); wAdd(type, fn, o); };
  t.window.removeEventListener = (type, fn, o) => { t.listeners.winRemoved.push([type, fn]); wRem(type, fn, o); };
  t.visibility = (state) => {
    Object.defineProperty(t.document, 'visibilityState', { value: state, configurable: true });
    t.document.dispatchEvent(new t.window.Event('visibilitychange'));
  };
  t.mountR = (o) => t.mount({ nowMs: () => clock, ...o });
  return t;
}

const calendarCount = (calls) => calls.filter((u) => u.startsWith('/api/calendar')).length;

function trackedCalendar(states) {
  const calls = [];
  const h = (u) => {
    calls.push(u);
    return u.startsWith('/api/calendar') ? json(states()) : json(day(5));
  };
  return { calls, h };
}

test('refresh: becoming visible refetches once, redraws doors, and is throttled to 30s', async () => {
  let states = { 5: 'today' };
  const tr = trackedCalendar(() => calendar(states));
  const t = refreshSetup(tr.h);
  await t.mountR();
  assert.strictEqual(calendarCount(tr.calls), 1);
  t.advance(31000);
  states = { 5: 'open', 6: 'today' };
  t.visibility('visible');
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 2);
  assert.ok(door(t, 6).classList.contains('ac-door--today'));
  assert.match(t.root.querySelector('.ac-footer').textContent, /Today is 6 December/);
  // throttle: within 30s nothing, via visibility or focus
  t.advance(10000);
  t.visibility('visible');
  t.window.dispatchEvent(new t.window.Event('focus'));
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 2);
  t.advance(21000);
  t.window.dispatchEvent(new t.window.Event('focus'));
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 3);
  // hidden does not refresh
  t.advance(60000);
  t.visibility('hidden');
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 3);
});

test('refresh: a 5-minute timer refreshes while visible, not while hidden', async () => {
  const tr = trackedCalendar(() => calendar({ 5: 'today' }));
  const t = refreshSetup(tr.h);
  await t.mountR();
  assert.strictEqual(t.timers.length, 1);
  assert.strictEqual(t.timers[0].ms, 5 * 60 * 1000);
  t.advance(5 * 60 * 1000);
  Object.defineProperty(t.document, 'visibilityState', { value: 'hidden', configurable: true });
  t.timers[0].fn();
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 1);
  Object.defineProperty(t.document, 'visibilityState', { value: 'visible', configurable: true });
  t.timers[0].fn();
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 2);
});

test('refresh: destroy removes the listeners and the timer; remount keeps one set', async () => {
  const tr = trackedCalendar(() => calendar({ 5: 'today' }));
  const t = refreshSetup(tr.h);
  const h1 = await t.mountR();
  const added = t.listeners.doc.filter(([ty]) => ty === 'visibilitychange').map(([, f]) => f)
    .concat(t.listeners.win.filter(([ty]) => ty === 'focus').map(([, f]) => f));
  assert.strictEqual(added.length, 2);
  h1.destroy();
  const removed = t.listeners.docRemoved.concat(t.listeners.winRemoved).map(([, f]) => f);
  added.forEach((f) => assert.ok(removed.includes(f), 'listener removed'));
  assert.deepStrictEqual(t.cleared, [1]);
  t.advance(60000);
  t.visibility('visible');
  t.window.dispatchEvent(new t.window.Event('focus'));
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 1);
  // remount: previous instance torn down, exactly one live timer set
  const t2 = refreshSetup(tr.h);
  await t2.mountR();
  await t2.mountR();
  assert.strictEqual(t2.timers.length, 2);
  assert.deepStrictEqual(t2.cleared, [1]);
});

test('refresh: a failed refresh keeps the previous doors silently', async () => {
  let fail = false;
  const t = refreshSetup((u) => {
    if (u.startsWith('/api/calendar')) return fail ? json({}, false, 500) : json(calendar({ 5: 'today' }));
    return json(day(5));
  });
  await t.mountR();
  fail = true;
  t.advance(31000);
  t.visibility('visible');
  await flush();
  assert.ok(door(t, 5).classList.contains('ac-door--today'));
  assert.strictEqual(t.root.querySelector('.ac-error'), null);
});

test('refresh: skipped while a card is open, done after it closes', async () => {
  let states = { 5: 'today' };
  const tr = trackedCalendar(() => calendar(states));
  const t = refreshSetup(tr.h);
  await t.mountR();
  door(t, 5).click();
  await flush();
  assert.ok(t.root.querySelector('[role="dialog"]'));
  t.advance(31000);
  states = { 5: 'open', 6: 'today' };
  t.visibility('visible');
  t.window.dispatchEvent(new t.window.Event('focus'));
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 1, 'no refresh with a card open');
  t.document.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await flush();
  assert.strictEqual(calendarCount(tr.calls), 2, 'refresh after close');
  assert.ok(door(t, 6).classList.contains('ac-door--today'));
});

test('the heading and the page title show the configured name, as text', async () => {
  const t = setup({ states: {}, name: '<i>Our</i> Advent' });
  await t.mount();
  const h1 = t.root.querySelector('h1');
  assert.strictEqual(h1.textContent, '<i>Our</i> Advent');
  assert.strictEqual(h1.children.length, 0);
  assert.strictEqual(t.document.title, '<i>Our</i> Advent');
});

test('without a usable name the heading falls back to Advent Calendar', async () => {
  for (const name of [undefined, '', 42, null]) {
    const t = setup({ states: {}, name });
    await t.mount();
    assert.strictEqual(t.root.querySelector('h1').textContent, 'Advent Calendar');
    assert.strictEqual(t.document.title, 'Advent Calendar');
  }
});
