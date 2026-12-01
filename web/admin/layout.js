/* Door layout editor: drag (or arrow-key) the 24 doors over the scene.
 * Classic script (UMD-style). Positions are percentages of the 1440x900 picture. */
(function () {
  'use strict';

  var FRAME_W = 1440;
  var FRAME_H = 900;
  var SAVE_DELAY_MS = 400;

  function clampPct(v) { return Math.min(100, Math.max(0, v)); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function norm(v) { return round2(clampPct(v)); }

  function mountLayoutEditor(root, opts) {
    opts = opts || {};
    var doc = root.ownerDocument;
    var win = opts.win || doc.defaultView;
    var rawFetch = opts.fetch || function (u, i) { return win.fetch(u, i); };
    var dead = false;

    function el(tag, cls, text) {
      var e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    }
    function button(text, onClick) {
      var b = el('button', 'adm-btn', text);
      b.type = 'button';
      b.addEventListener('click', onClick);
      return b;
    }

    function api(path, method, json) {
      var req = { method: method || 'GET', credentials: 'same-origin' };
      if (json !== undefined) {
        req.headers = { 'Content-Type': 'application/json' };
        req.body = JSON.stringify(json);
      }
      return rawFetch(path, req).then(function (res) {
        if (res.status === 401) {
          if (typeof opts.onUnauthorized === 'function') opts.onUnauthorized();
          var e = new Error('unauthorized');
          e.unauthorized = true;
          throw e;
        }
        return res;
      });
    }

    var doors = {};     // n -> { n, x, y, saved: {x,y}, el, seq }
    var selected = null;
    var drag = null;
    var timers = {};    // n -> timer id for the keyboard debounce
    var stage, frame, tag, panelTitle, panelX, panelY, msg;

    function setMsg(text) { msg.textContent = text || ''; }

    function fit() {
      if (!stage) return;
      var w = stage.getBoundingClientRect().width || root.clientWidth || FRAME_W;
      var s = w / FRAME_W;
      frame.style.transform = 'scale(' + s + ')';
      stage.style.height = Math.round(FRAME_H * s) + 'px';
    }
    win.addEventListener('resize', fit);

    function place(d) {
      d.el.style.left = d.x + '%';
      d.el.style.top = d.y + '%';
      if (selected === d.n) updateSelection();
    }

    function updateSelection() {
      Object.keys(doors).forEach(function (k) {
        doors[k].el.classList.toggle('is-selected', Number(k) === selected);
      });
      var d = doors[selected];
      if (!d) {
        tag.hidden = true;
        panelTitle.textContent = 'No door selected';
        panelX.textContent = '–';
        panelY.textContent = '–';
        return;
      }
      tag.hidden = false;
      tag.textContent = d.x + '%, ' + d.y + '%';
      tag.style.left = d.x + '%';
      tag.style.top = d.y + '%';
      panelTitle.textContent = 'Door ' + d.n;
      panelX.textContent = d.x + '%';
      panelY.textContent = d.y + '%';
    }

    function select(n) {
      selected = n;
      updateSelection();
    }

    // d.saved is what the server last confirmed; d.want is the latest position we asked
    // for (equal to saved when nothing is in flight). Always send a new desired position,
    // even one equal to saved, while an older request is still in flight.
    function commit(d) {
      if (dead) return;
      if (d.x === d.want.x && d.y === d.want.y) return;
      var seq = ++d.seq;
      var sent = { x: d.x, y: d.y };
      d.want = sent;
      api('/api/admin/doors/' + d.n, 'PUT', sent).then(function (res) {
        if (!res.ok) throw new Error('door ' + res.status);
        d.saved = sent; // the server applied it, even if a newer request has superseded it
        if (dead || seq !== d.seq) return;
        setMsg('');
      }).catch(function (e) {
        if (e && e.unauthorized) return;
        if (dead || seq !== d.seq) return;
        d.x = d.saved.x;
        d.y = d.saved.y;
        d.want = { x: d.saved.x, y: d.saved.y };
        place(d);
        setMsg('Could not save the new position for door ' + d.n + '. It was put back.');
      });
    }

    // Sends every move still waiting on the keyboard debounce.
    function flush() {
      Object.keys(timers).forEach(function (k) {
        if (!timers[k]) return;
        win.clearTimeout(timers[k]);
        timers[k] = null;
        if (doors[k]) commit(doors[k]);
      });
    }

    function schedule(d) {
      if (timers[d.n]) win.clearTimeout(timers[d.n]);
      timers[d.n] = win.setTimeout(function () {
        timers[d.n] = null;
        commit(d);
      }, SAVE_DELAY_MS);
    }

    function pointerPct(e, rect) {
      return {
        x: ((e.clientX - rect.left) / (rect.width || FRAME_W)) * 100,
        y: ((e.clientY - rect.top) / (rect.height || FRAME_H)) * 100,
      };
    }

    function makeDoor(src) {
      var d = { n: src.n, x: norm(src.x), y: norm(src.y), seq: 0 };
      d.saved = { x: d.x, y: d.y };
      d.want = { x: d.x, y: d.y };
      var e = el('div', 'adl-door');
      e.setAttribute('role', 'button');
      e.tabIndex = 0;
      e.setAttribute('data-door', String(d.n));
      e.setAttribute('aria-label', 'Door ' + d.n);
      e.appendChild(el('span', 'adl-door-n', String(d.n)));
      d.el = e;

      e.addEventListener('pointerdown', function (ev) {
        if (ev.button) return;
        ev.preventDefault();
        select(d.n);
        try { if (ev.pointerId !== undefined) e.setPointerCapture(ev.pointerId); } catch (x) { /* optional */ }
        var rect = stage.getBoundingClientRect();
        drag = { d: d, rect: rect, start: pointerPct(ev, rect), x0: d.x, y0: d.y };
        e.classList.add('is-dragging');
      });
      e.addEventListener('pointermove', function (ev) {
        if (!drag || drag.d !== d) return;
        var p = pointerPct(ev, drag.rect);
        d.x = norm(drag.x0 + p.x - drag.start.x);
        d.y = norm(drag.y0 + p.y - drag.start.y);
        place(d);
      });
      function end(ev) {
        if (!drag || drag.d !== d) return;
        drag = null;
        e.classList.remove('is-dragging');
        try { if (ev.pointerId !== undefined) e.releasePointerCapture(ev.pointerId); } catch (x) { /* optional */ }
        commit(d);
      }
      e.addEventListener('pointerup', end);
      e.addEventListener('pointercancel', end);
      e.addEventListener('focus', function () { select(d.n); });
      e.addEventListener('keydown', function (ev) {
        var dx = 0, dy = 0;
        var step = ev.shiftKey ? 5 : 1;
        if (ev.key === 'ArrowLeft') dx = -step;
        else if (ev.key === 'ArrowRight') dx = step;
        else if (ev.key === 'ArrowUp') dy = -step;
        else if (ev.key === 'ArrowDown') dy = step;
        else return;
        ev.preventDefault();
        d.x = norm(d.x + dx);
        d.y = norm(d.y + dy);
        place(d);
      });
      e.addEventListener('keyup', function (ev) {
        if (ev.key.indexOf('Arrow') === 0) schedule(d);
      });
      return d;
    }

    function draw(list) {
      flush();
      timers = {};
      drag = null;
      Object.keys(doors).forEach(function (k) { doors[k].el.remove(); });
      doors = {};
      (Array.isArray(list) ? list : []).forEach(function (src) {
        if (!src || !Number.isInteger(src.n) || src.n < 1 || src.n > 24) return;
        if (typeof src.x !== 'number' || typeof src.y !== 'number') return;
        var d = makeDoor(src);
        doors[d.n] = d;
        frame.insertBefore(d.el, tag);
        place(d);
      });
      if (!doors[selected]) selected = null;
      updateSelection();
    }

    function bulk(path, question, failText) {
      if (!win.confirm(question)) return;
      flush();
      setMsg('');
      api(path, 'POST').then(function (res) {
        if (!res.ok) throw new Error('bulk ' + res.status);
        return res.json();
      }).then(function (list) {
        if (!dead) draw(list);
      }).catch(function (e) {
        if (e && e.unauthorized) return;
        if (!dead) setMsg(failText);
      });
    }

    function build() {
      root.textContent = '';
      var wrap = el('div', 'adl-wrap');
      var main = el('div', 'adl-main');
      stage = el('div', 'adl-stage');
      frame = el('div', 'adl-frame');
      var scene = el('img', 'adl-scene');
      scene.src = '/scene.svg';
      scene.alt = '';
      frame.appendChild(scene);
      tag = el('div', 'adl-tag');
      tag.hidden = true;
      frame.appendChild(tag);
      stage.appendChild(frame);
      main.appendChild(stage);
      main.appendChild(el('p', 'adm-help', 'Drag a door to move it, or focus it and use the arrow keys (Shift moves 5%). Positions are saved as percentages of the picture, so they stay put at any window size.'));
      wrap.appendChild(main);

      var side = el('div', 'adl-side');
      var card = el('div', 'adl-card');
      panelTitle = el('span', 'adl-card-title', 'No door selected');
      card.appendChild(panelTitle);
      var cols = el('div', 'adl-cols');
      function stat(label) {
        var c = el('div', 'adl-stat');
        c.appendChild(el('span', 'adl-stat-label', label));
        var v = el('span', 'adl-stat-value', '–');
        c.appendChild(v);
        cols.appendChild(c);
        return v;
      }
      panelX = stat('Across');
      panelY = stat('Down');
      card.appendChild(cols);
      card.appendChild(button('Reset all to grid', function () {
        bulk('/api/admin/doors/reset', 'Reset all 24 doors to the default grid?', 'Could not reset the doors.');
      }));
      card.appendChild(button('Shuffle door numbers', function () {
        bulk('/api/admin/doors/shuffle', 'Shuffle the door numbers? The doors stay where they are but swap numbers.', 'Could not shuffle the doors.');
      }));
      msg = el('p', 'adm-msg adm-error');
      msg.setAttribute('role', 'status');
      card.appendChild(msg);
      side.appendChild(card);
      wrap.appendChild(side);
      root.appendChild(wrap);
      fit();
    }

    var handle = {
      destroy: function () {
        if (dead) return;
        flush();
        dead = true;
        win.removeEventListener('resize', fit);
        timers = {};
        root.textContent = '';
      },
    };

    return api('/api/admin/doors').then(function (res) {
      if (!res.ok) throw new Error('doors ' + res.status);
      return res.json();
    }).then(function (list) {
      if (dead) return;
      build();
      draw(list);
    }).catch(function (e) {
      if (e && e.unauthorized) return;
      if (dead) return;
      root.textContent = '';
      root.appendChild(el('p', 'adm-error', 'Could not load the door layout.'));
    }).then(function () { return handle; });
  }

  var exported = { mountLayoutEditor: mountLayoutEditor };
  if (typeof window !== 'undefined') window.AdventAdminLayout = exported;
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
})();
