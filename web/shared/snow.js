(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AdventSnow = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // A light, decorative snowfall on a click-through canvas. Visitors who prefer reduced
  // motion get a still dusting of flakes instead (add ?snow=on to the address to force the
  // falling version). Paused while the tab is hidden.
  function startSnow(doc, win, opts) {
    var o = opts || {};
    if (!doc || !win || typeof win.requestAnimationFrame !== 'function') return null;
    var forced = /[?&]snow=on(&|$)/.test((win.location && win.location.search) || '');
    var still = !forced && !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);

    var canvas = doc.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:5;transition:opacity .4s';
    doc.body.appendChild(canvas);
    var ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) { canvas.remove(); return null; }

    var w = 0, h = 0, flakes = [], raf = 0, last = 0;
    var COUNT = o.count || 70;

    function resize() {
      var dpr = Math.min(win.devicePixelRatio || 1, 2);
      w = win.innerWidth; h = win.innerHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function flake(anywhere) {
      var near = Math.random();
      return {
        x: Math.random() * w, y: anywhere ? Math.random() * h : -10,
        r: 0.8 + near * 2.2, v: 18 + near * 38, drift: Math.random() * Math.PI * 2,
        a: 0.35 + near * 0.5,
      };
    }
    function tick(t) {
      raf = win.requestAnimationFrame(tick);
      var dt = Math.min((t - (last || t)) / 1000, 0.1); last = t;
      var dim = doc.querySelector('[role=dialog]');
      canvas.style.opacity = dim ? '0.25' : '1';
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#FFFFFF';
      for (var i = 0; i < flakes.length; i++) {
        var f = flakes[i];
        f.drift += dt * 0.8;
        f.y += f.v * dt; f.x += Math.sin(f.drift) * 12 * dt;
        if (f.y > h + 10) flakes[i] = f = flake(false);
        if (f.x < -10) f.x = w + 10; else if (f.x > w + 10) f.x = -10;
        ctx.globalAlpha = f.a;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.2832); ctx.fill();
      }
    }
    function onVisibility() {
      if (doc.hidden) { win.cancelAnimationFrame(raf); raf = 0; }
      else if (!raf) { last = 0; raf = win.requestAnimationFrame(tick); }
    }

    function draw() {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#FFFFFF';
      for (var i = 0; i < flakes.length; i++) {
        ctx.globalAlpha = flakes[i].a;
        ctx.beginPath(); ctx.arc(flakes[i].x, flakes[i].y, flakes[i].r, 0, 6.2832); ctx.fill();
      }
    }

    resize();
    for (var i = 0; i < COUNT; i++) flakes.push(flake(true));
    function onResize() { resize(); if (still) draw(); }
    win.addEventListener('resize', onResize);
    if (!still) doc.addEventListener('visibilitychange', onVisibility);
    if (still) { draw(); } else { raf = win.requestAnimationFrame(tick); }

    return { stop: function () {
      win.cancelAnimationFrame(raf); raf = 0;
      win.removeEventListener('resize', onResize);
      doc.removeEventListener('visibilitychange', onVisibility);
      canvas.remove();
    } };
  }

  return { startSnow: startSnow };
});
