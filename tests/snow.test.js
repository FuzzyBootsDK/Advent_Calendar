'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { startSnow } = require('../web/shared/snow.js');

function env(reduced, withCtx = true, search = '') {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' + search });
  const win = dom.window;
  win.matchMedia = () => ({ matches: reduced });
  let frames = 0;
  win.requestAnimationFrame = (fn) => { frames++; return frames; };
  win.cancelAnimationFrame = () => {};
  win.__frames = () => frames;
  const noop = () => {};
  win.HTMLCanvasElement.prototype.getContext = withCtx
    ? () => ({ setTransform: noop, clearRect: noop, beginPath: noop, arc: noop, fill: noop })
    : () => null;
  return win;
}

test('adds a click-through, hidden-from-AT canvas and removes it on stop', () => {
  const win = env(false);
  const s = startSnow(win.document, win);
  const c = win.document.querySelector('canvas');
  assert.ok(c);
  assert.equal(c.getAttribute('aria-hidden'), 'true');
  assert.match(c.style.cssText, /pointer-events:\s*none/);
  s.stop();
  assert.equal(win.document.querySelector('canvas'), null);
});

test('reduced motion gets a still dusting: a canvas but no animation loop', () => {
  const win = env(true);
  const s = startSnow(win.document, win);
  assert.ok(win.document.querySelector('canvas'));
  assert.equal(win.__frames(), 0);
  s.stop();
  assert.equal(win.document.querySelector('canvas'), null);
});

test('?snow=on forces the falling version even with reduced motion', () => {
  const win = env(true, true, '?snow=on');
  startSnow(win.document, win);
  assert.equal(win.__frames(), 1);
});

test('normal motion runs the animation loop', () => {
  const win = env(false);
  startSnow(win.document, win);
  assert.equal(win.__frames(), 1);
});

test('cleans up when a 2d context is unavailable', () => {
  const win = env(false, false);
  assert.equal(startSnow(win.document, win), null);
  assert.equal(win.document.querySelector('canvas'), null);
});
