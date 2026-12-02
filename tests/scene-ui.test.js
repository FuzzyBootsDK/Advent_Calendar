'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const { mountCalendar } = require('../web/shared/calendar.js');

const openWindows = [];
test.after(() => { openWindows.forEach((w) => w.close()); });
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

const BG = '/scene/' + 'a'.repeat(32) + '.webp';

function payload(scene) {
  const doors = [];
  for (let n = 1; n <= 24; n++) doors.push({ n, x: 10, y: 10, state: 'locked' });
  const cal = { year: 2026, name: 'Test', timezone: 'Europe/Copenhagen', today: null, doors };
  if (scene !== undefined) cal.scene = scene;
  return cal;
}

function setup(first, second) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const { window } = dom;
  openWindows.push(window);
  let calls = 0;
  window.fetch = async () => ({ ok: true, status: 200, json: async () => payload(++calls === 1 ? first : second) });
  const root = window.document.getElementById('root');
  let now = 1000;
  const seen = [];
  const mount = () => mountCalendar(root, { apiBase: '/api', nowMs: () => now, onScene: (s) => seen.push(s) });
  return { window, root, seen, mount, later: () => { now += 60000; window.dispatchEvent(new window.Event('focus')); } };
}

const sceneImg = (t) => t.root.querySelector('img.ac-scene');
const star = (t) => t.root.querySelector('img.ac-star');

test('without scene data (an older server) the built-in scene and star show', async () => {
  const t = setup(undefined);
  await t.mount();
  assert.strictEqual(sceneImg(t).getAttribute('src'), '/scene.svg');
  assert.strictEqual(star(t).getAttribute('src'), '/star.svg');
  assert.strictEqual(star(t).style.display, '');
  assert.strictEqual(star(t).style.left, '16.67%');
  assert.strictEqual(star(t).style.top, '11.11%');
  assert.strictEqual(star(t).style.width, '200px');
  assert.strictEqual(t.seen[0].snow, true);
  assert.strictEqual(t.seen[0].santa, true);
});

test('an uploaded background replaces the built-in scene', async () => {
  const t = setup({ background: BG, snow: true, santa: true, star: { show: true, x: 50, y: 20, size: 300 } });
  await t.mount();
  assert.strictEqual(sceneImg(t).getAttribute('src'), BG);
  assert.strictEqual(star(t).style.left, '50%');
  assert.strictEqual(star(t).style.top, '20%');
  assert.strictEqual(star(t).style.width, '300px');
  assert.strictEqual(star(t).style.height, '300px');
  assert.strictEqual(star(t).style.marginLeft, '-150px');
  assert.strictEqual(star(t).style.marginTop, '-150px');
});

test('a hidden star is not shown, and the star is click-through and hidden from assistive tech', async () => {
  const t = setup({ background: null, snow: false, santa: false, star: { show: false, x: 10, y: 10, size: 100 } });
  await t.mount();
  assert.strictEqual(star(t).style.display, 'none');
  assert.strictEqual(star(t).getAttribute('aria-hidden'), 'true');
  assert.strictEqual(star(t).getAttribute('alt'), '');
  assert.deepStrictEqual([t.seen[0].snow, t.seen[0].santa], [false, false]);
});

test('a refresh applies changed settings without a reload', async () => {
  const t = setup(
    { background: null, snow: true, santa: true, star: { show: true, x: 10, y: 10, size: 100 } },
    { background: BG, snow: false, santa: true, star: { show: false, x: 70, y: 30, size: 250 } },
  );
  await t.mount();
  t.later();
  await flush();
  assert.strictEqual(sceneImg(t).getAttribute('src'), BG);
  assert.strictEqual(star(t).style.display, 'none');
  assert.strictEqual(star(t).style.left, '70%');
  assert.strictEqual(t.seen.length, 2);
  assert.strictEqual(t.seen[1].snow, false);
});

test('hostile or out-of-range scene values fall back to safe defaults', async () => {
  const t = setup({
    background: 'https://evil.example/x.png', snow: 'no', santa: null,
    star: { show: 'x', x: 'left', y: 9999, size: -5 },
  });
  await t.mount();
  assert.strictEqual(sceneImg(t).getAttribute('src'), '/scene.svg');
  assert.strictEqual(star(t).style.left, '16.67%');
  assert.strictEqual(star(t).style.top, '11.11%');
  assert.strictEqual(star(t).style.width, '200px');
});
