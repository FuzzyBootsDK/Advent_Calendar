'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { startSanta, msUntilNextHour } = require('../web/shared/santa.js');

function env(search = '', withAnimate = true) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' + search, pretendToBeVisual: true });
  const win = dom.window;
  win.innerWidth = 1000; win.innerHeight = 600;
  const timers = [];
  win.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  win.clearTimeout = () => {};
  win.__timers = timers;
  win.__anims = [];
  if (withAnimate) {
    win.HTMLElement.prototype.animate = function (frames, opts) {
      const a = { frames, opts, cancel() { a.cancelled = true; }, onfinish: null };
      win.__anims.push(a);
      return a;
    };
  }
  return win;
}

test('msUntilNextHour counts to the top of the next hour', () => {
  assert.equal(msUntilNextHour(new Date(2026, 11, 2, 10, 59, 30, 0)), 30000);
  assert.equal(msUntilNextHour(new Date(2026, 11, 2, 10, 0, 0, 0)), 3600000);
  assert.equal(msUntilNextHour(new Date(2026, 11, 2, 10, 15, 0, 500)), 44 * 60000 + 59500);
});

test('schedules the first flight for the next full hour and nothing is shown until then', () => {
  const win = env();
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 30, 0, 0) });
  assert.equal(win.__timers[0].ms, 30 * 60000);
  assert.equal(win.document.querySelector('img'), null);
  s.stop();
});

test('at the hour Santa flies left to right, click-through and hidden from assistive tech, then is removed', () => {
  const win = env();
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 59, 0, 0) });
  win.__timers[0].fn();
  const img = win.document.querySelector('img');
  assert.ok(img);
  assert.equal(img.getAttribute('src'), '/santa.webp');
  assert.equal(img.getAttribute('alt'), '');
  assert.equal(img.getAttribute('aria-hidden'), 'true');
  assert.match(img.style.cssText, /pointer-events:\s*none/);
  const a = win.__anims[0];
  const first = a.frames[0].transform, last = a.frames[a.frames.length - 1].transform;
  const x = (t) => Number(/translateX\((-?[\d.]+)px\)/.exec(t)[1]);
  assert.ok(x(first) < 0, 'starts off the left edge');
  assert.ok(x(last) >= win.innerWidth, 'ends past the right edge');
  a.onfinish();
  assert.equal(win.document.querySelector('img'), null);
  assert.equal(win.__timers.length, 2, 'the next hour is scheduled');
  s.stop();
});

test('it flies even when reduced motion is on, like the snow', () => {
  const win = env();
  win.matchMedia = () => ({ matches: true });
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 59, 0, 0) });
  win.__timers[0].fn();
  assert.ok(win.document.querySelector('img'));
  s.stop();
});

test('?santa=off hides him entirely', () => {
  const win = env('?santa=off');
  assert.equal(startSanta(win.document, win), null);
  assert.equal(win.__timers.length, 0);
});

test('?santa=now flies once straight away, for a preview', () => {
  const win = env('?santa=now');
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 30, 0, 0) });
  assert.ok(win.document.querySelector('img'));
  s.stop();
});

test('a hidden tab skips the flight but keeps the schedule', () => {
  const win = env();
  Object.defineProperty(win.document, 'hidden', { value: true });
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 59, 0, 0) });
  win.__timers[0].fn();
  assert.equal(win.document.querySelector('img'), null);
  assert.equal(win.__timers.length, 2);
  s.stop();
});

test('stop removes a flight in progress and cancels the animation', () => {
  const win = env();
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 59, 0, 0) });
  win.__timers[0].fn();
  s.stop();
  assert.equal(win.document.querySelector('img'), null);
  assert.equal(win.__anims[0].cancelled, true);
});

test('without animation support it does nothing rather than throwing', () => {
  const win = env('?santa=now', false);
  assert.equal(startSanta(win.document, win), null);
  assert.equal(win.document.querySelector('img'), null);
});

test('the sleigh is sized and placed from the admin settings', () => {
  const win = env();
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 59, 0, 0), look: () => ({ size: 200, y: 20 }) });
  win.__timers[0].fn();
  const img = win.document.querySelector('img');
  assert.equal(img.style.width, '600px'); // 30% of 1000px is 300px, doubled
  assert.equal(img.style.top, '120px');   // 20% of 600px
  s.stop();
});

test('without settings the sleigh keeps its normal size and height, and no trail is drawn', () => {
  const win = env();
  const s = startSanta(win.document, win, { now: () => new Date(2026, 11, 2, 10, 59, 0, 0) });
  win.__timers[0].fn();
  const img = win.document.querySelector('img');
  assert.equal(img.style.width, '300px');
  assert.equal(img.style.top, '42px');
  assert.equal(win.document.querySelector('svg'), null);
  s.stop();
});
