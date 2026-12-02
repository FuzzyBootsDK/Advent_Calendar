/* Scene and door editor: drag (or arrow-key) the 24 doors and the star over the scene.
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

    function api(path, method, json, form) {
      var req = { method: method || 'GET', credentials: 'same-origin' };
      if (form !== undefined) {
        req.body = form;
      } else if (json !== undefined) {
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
    var scene = null;       // what the server last confirmed: { background, snow, santa, star }
    var sceneEl, starEl, pathEl, sleighEl, flightAnim = null, starTimer = null, starDrag = null, controls = {};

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

    // ---- the scene: background picture, switches, and the star ----
    function placeStar() {
      var st = scene.star;
      starEl.style.display = st.show ? '' : 'none';
      starEl.style.left = st.x + '%';
      starEl.style.top = st.y + '%';
      starEl.style.width = st.size + 'px';
      starEl.style.height = st.size + 'px';
      starEl.style.marginLeft = (-st.size / 2) + 'px';
      starEl.style.marginTop = (-st.size / 2) + 'px';
    }

    // Where Santa flies, drawn on the picture so it can be matched to the background. The numbers
    // are the same as on the public page for a 1440 px wide window: the sleigh is 30% of the width
    // at 100%, and flies santaY percent down the page. This preview only ever shows in the admin.
    function placeSleigh() {
      var width = Math.round(432 * scene.santaSize / 100);
      var top = Math.round(900 * scene.santaY / 100);
      var bob = 27;
      sleighEl.style.width = width + 'px';
      sleighEl.style.top = top + 'px';
      sleighEl.style.left = Math.round(1440 * 0.35) + 'px';
      sleighEl.style.transform = 'translateY(' + (-bob) + 'px)';
      var yc = top + Math.round((sleighEl.offsetHeight || width * 0.4) * 0.6);
      pathEl.setAttribute('points', [[0, yc], [504, yc - bob], [1008, yc + bob], [1440, yc]].map(function (p) { return p.join(','); }).join(' '));
      var on = scene.santa;
      pathEl.parentNode.style.display = on ? '' : 'none';
      sleighEl.style.display = on ? '' : 'none';
    }

    function previewFlight() {
      if (flightAnim || !sleighEl.animate) return;
      var width = Math.round(432 * scene.santaSize / 100);
      var bob = 27;
      sleighEl.style.left = '0px';
      flightAnim = sleighEl.animate([
        { transform: 'translateX(' + (-width - 20) + 'px) translateY(0px)' },
        { transform: 'translateX(504px) translateY(' + (-bob) + 'px)', offset: 0.35 },
        { transform: 'translateX(1008px) translateY(' + bob + 'px)', offset: 0.7 },
        { transform: 'translateX(1460px) translateY(0px)' },
      ], { duration: 7000, easing: 'linear' });
      var done = function () { flightAnim = null; if (!dead) placeSleigh(); };
      flightAnim.onfinish = done;
      flightAnim.oncancel = done;
    }

    function syncSceneControls() {
      controls.santaSize.value = String(scene.santaSize);
      controls.santaSizeValue.textContent = Math.round(scene.santaSize) + '%';
      controls.santaY.value = String(scene.santaY);
      controls.santaYValue.textContent = Math.round(scene.santaY) + '%';
      controls.santaSize.disabled = controls.santaY.disabled = controls.preview.disabled = !scene.santa;
      sceneEl.setAttribute('src', scene.background || '/scene.svg');
      controls.snow.checked = scene.snow;
      controls.santa.checked = scene.santa;
      controls.star.checked = scene.star.show;
      controls.size.value = String(scene.star.size);
      controls.sizeValue.textContent = Math.round(scene.star.size) + ' px';
      controls.size.disabled = !scene.star.show;
      controls.reset.disabled = !scene.background;
      placeStar();
      if (!flightAnim) placeSleigh();
    }

    // Saves part of the scene settings. On failure the screen goes back to what the server has.
    function saveScene(patch, failText) {
      setMsg('');
      return api('/api/admin/scene', 'PUT', patch).then(function (res) {
        if (!res.ok) throw new Error('scene ' + res.status);
        return res.json();
      }).then(function (next) {
        if (dead) return;
        scene = next;
        syncSceneControls();
      }).catch(function (e) {
        if (e && e.unauthorized) return;
        if (dead) return;
        syncSceneControls();
        setMsg(failText);
      });
    }

    function uploadBackground(file) {
      if (!file) return;
      var form = new win.FormData();
      form.append('file', file);
      setMsg('Uploading…');
      controls.upload.disabled = true;
      api('/api/admin/scene/background', 'POST', undefined, form).then(function (res) {
        if (!res.ok) {
          return res.json().catch(function () { return {}; }).then(function (b) {
            throw new Error((b && b.error) || 'Could not upload the picture.');
          });
        }
        return res.json();
      }).then(function (next) {
        if (dead) return;
        scene = next;
        syncSceneControls();
        setMsg('');
      }).catch(function (e) {
        if (e && e.unauthorized) return;
        if (!dead) setMsg(e && e.message ? e.message : 'Could not upload the picture.');
      }).then(function () {
        if (dead) return;
        controls.upload.disabled = false;
        controls.file.value = '';
      });
    }

    function resetBackground() {
      if (!win.confirm('Go back to the built-in scene? The uploaded picture is deleted.')) return;
      setMsg('');
      api('/api/admin/scene/background', 'DELETE').then(function (res) {
        if (!res.ok) throw new Error('reset ' + res.status);
        return res.json();
      }).then(function (next) {
        if (dead) return;
        scene = next;
        syncSceneControls();
      }).catch(function (e) {
        if (e && e.unauthorized) return;
        if (!dead) setMsg('Could not go back to the built-in scene.');
      });
    }

    function showStarTag() {
      tag.hidden = false;
      tag.textContent = 'Star ' + scene.star.x + '%, ' + scene.star.y + '%';
      tag.style.left = scene.star.x + '%';
      tag.style.top = scene.star.y + '%';
    }

    function commitStar() {
      var st = scene.star;
      saveScene({ star: { x: st.x, y: st.y } }, 'Could not save the new position for the star. It was put back.');
    }

    function makeStar() {
      var e = el('div', 'adl-star');
      e.setAttribute('role', 'button');
      e.tabIndex = 0;
      e.setAttribute('aria-label', 'Star. Drag it, or use the arrow keys.');
      var img = el('img', 'adl-star-img');
      img.src = '/star.svg';
      img.alt = '';
      e.appendChild(img);

      e.addEventListener('pointerdown', function (ev) {
        if (ev.button) return;
        ev.preventDefault();
        select(null);
        try { if (ev.pointerId !== undefined) e.setPointerCapture(ev.pointerId); } catch (x) { /* optional */ }
        var rect = stage.getBoundingClientRect();
        starDrag = { rect: rect, start: pointerPct(ev, rect), x0: scene.star.x, y0: scene.star.y };
        e.classList.add('is-dragging');
        showStarTag();
      });
      e.addEventListener('pointermove', function (ev) {
        if (!starDrag) return;
        var p = pointerPct(ev, starDrag.rect);
        scene.star.x = norm(starDrag.x0 + p.x - starDrag.start.x);
        scene.star.y = norm(starDrag.y0 + p.y - starDrag.start.y);
        placeStar();
        showStarTag();
      });
      function end(ev) {
        if (!starDrag) return;
        starDrag = null;
        e.classList.remove('is-dragging');
        try { if (ev.pointerId !== undefined) e.releasePointerCapture(ev.pointerId); } catch (x) { /* optional */ }
        tag.hidden = true;
        commitStar();
      }
      e.addEventListener('pointerup', end);
      e.addEventListener('pointercancel', end);
      e.addEventListener('keydown', function (ev) {
        var dx = 0, dy = 0;
        var step = ev.shiftKey ? 5 : 1;
        if (ev.key === 'ArrowLeft') dx = -step;
        else if (ev.key === 'ArrowRight') dx = step;
        else if (ev.key === 'ArrowUp') dy = -step;
        else if (ev.key === 'ArrowDown') dy = step;
        else return;
        ev.preventDefault();
        scene.star.x = norm(scene.star.x + dx);
        scene.star.y = norm(scene.star.y + dy);
        placeStar();
        showStarTag();
      });
      e.addEventListener('keyup', function (ev) {
        if (ev.key.indexOf('Arrow') !== 0) return;
        if (starTimer) win.clearTimeout(starTimer);
        starTimer = win.setTimeout(function () { starTimer = null; tag.hidden = true; commitStar(); }, SAVE_DELAY_MS);
      });
      return e;
    }

    function buildSceneCard() {
      var card = el('div', 'adl-card');
      card.appendChild(el('span', 'adl-card-title', 'Scene'));

      function toggle(label, onChange) {
        var row = el('label', 'adl-check');
        var box = el('input');
        box.type = 'checkbox';
        box.addEventListener('change', function () { onChange(box.checked); });
        row.appendChild(box);
        row.appendChild(el('span', null, label));
        card.appendChild(row);
        return box;
      }
      controls.snow = toggle('Snow falling', function (on) {
        saveScene({ snow: on }, 'Could not change the snow.');
      });
      controls.santa = toggle('Santa flies by every hour', function (on) {
        saveScene({ santa: on }, 'Could not change Santa.');
      });
      function slider(label, id, min, max, step, unit, key) {
        var row = el('div', 'adl-size');
        var lab = el('label', 'adl-size-label', label);
        var input = el('input');
        input.type = 'range';
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.id = id;
        lab.setAttribute('for', id);
        var value = el('span', 'adl-size-value', '');
        // Live preview while dragging; saved once it is let go.
        input.addEventListener('input', function () {
          scene[key] = Number(input.value);
          value.textContent = Math.round(scene[key]) + unit;
          if (!flightAnim) placeSleigh();
        });
        input.addEventListener('change', function () {
          var patch = {};
          patch[key] = Number(input.value);
          saveScene(patch, 'Could not change Santa.');
        });
        row.appendChild(lab);
        row.appendChild(input);
        row.appendChild(value);
        card.appendChild(row);
        return { input: input, value: value };
      }
      var sz = slider('Santa size', 'adl-santa-size', 30, 250, 10, '%', 'santaSize');
      controls.santaSize = sz.input;
      controls.santaSizeValue = sz.value;
      var hy = slider('Santa height', 'adl-santa-y', 0, 80, 1, '%', 'santaY');
      controls.santaY = hy.input;
      controls.santaYValue = hy.value;
      controls.preview = button('Preview Santa’s flight', previewFlight);
      card.appendChild(controls.preview);
      card.appendChild(el('p', 'adm-help', 'The dotted line is Santa’s route and shows only here, never on the calendar. Size and height are saved as percentages, so they match the picture at any window size.'));
      controls.star = toggle('Show the star', function (on) {
        saveScene({ star: { show: on } }, 'Could not change the star.');
      });

      var sizeRow = el('div', 'adl-size');
      var sizeLabel = el('label', 'adl-size-label', 'Star size');
      controls.size = el('input');
      controls.size.type = 'range';
      controls.size.min = '40';
      controls.size.max = '500';
      controls.size.step = '10';
      controls.size.id = 'adl-star-size';
      sizeLabel.setAttribute('for', 'adl-star-size');
      controls.sizeValue = el('span', 'adl-size-value', '');
      // Live preview while dragging the slider; saved once it is let go.
      controls.size.addEventListener('input', function () {
        scene.star.size = Number(controls.size.value);
        controls.sizeValue.textContent = Math.round(scene.star.size) + ' px';
        placeStar();
      });
      controls.size.addEventListener('change', function () {
        saveScene({ star: { size: Number(controls.size.value) } }, 'Could not change the star size.');
      });
      sizeRow.appendChild(sizeLabel);
      sizeRow.appendChild(controls.size);
      sizeRow.appendChild(controls.sizeValue);
      card.appendChild(sizeRow);

      controls.file = el('input');
      controls.file.type = 'file';
      controls.file.accept = 'image/jpeg,image/png,image/webp';
      controls.file.hidden = true;
      controls.file.addEventListener('change', function () {
        uploadBackground(controls.file.files && controls.file.files[0]);
      });
      card.appendChild(controls.file);
      controls.upload = button('Upload a background picture', function () { controls.file.click(); });
      card.appendChild(controls.upload);
      controls.reset = button('Use the built-in scene', resetBackground);
      card.appendChild(controls.reset);
      card.appendChild(el('p', 'adm-help', 'JPEG, PNG or WebP, up to 30 MB. The picture is cropped to the calendar\u2019s wide 16:10 shape, so keep the important parts away from the very top and bottom edges.'));
      return card;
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
      sceneEl = el('img', 'adl-scene');
      sceneEl.src = '/scene.svg';
      sceneEl.alt = '';
      frame.appendChild(sceneEl);
      var pathSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      pathSvg.setAttribute('class', 'adl-path');
      pathSvg.setAttribute('viewBox', '0 0 1440 900');
      pathSvg.setAttribute('aria-hidden', 'true');
      pathEl = doc.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      pathEl.setAttribute('fill', 'none');
      pathEl.setAttribute('stroke', '#FFFFFF');
      pathEl.setAttribute('stroke-width', '5');
      pathEl.setAttribute('stroke-linecap', 'round');
      pathEl.setAttribute('stroke-dasharray', '1 16');
      pathSvg.appendChild(pathEl);
      frame.appendChild(pathSvg);
      sleighEl = el('img', 'adl-santa');
      sleighEl.src = '/santa.webp';
      sleighEl.alt = '';
      sleighEl.addEventListener('load', function () { if (scene && !flightAnim) placeSleigh(); });
      frame.appendChild(sleighEl);
      starEl = makeStar();
      frame.appendChild(starEl);
      tag = el('div', 'adl-tag');
      tag.hidden = true;
      frame.appendChild(tag);
      stage.appendChild(frame);
      main.appendChild(stage);
      main.appendChild(el('p', 'adm-help', 'Drag a door or the star to move it, or focus it and use the arrow keys (Shift moves 5%). Positions are saved as percentages of the picture, so they stay put at any window size.'));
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
      side.appendChild(buildSceneCard());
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
        if (starTimer) { win.clearTimeout(starTimer); starTimer = null; }
        timers = {};
        root.textContent = '';
      },
    };

    function getJson(path) {
      return api(path).then(function (res) {
        if (!res.ok) throw new Error(path + ' ' + res.status);
        return res.json();
      });
    }

    return Promise.all([getJson('/api/admin/doors'), getJson('/api/admin/scene')]).then(function (got) {
      if (dead) return;
      scene = got[1];
      build();
      syncSceneControls();
      draw(got[0]);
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
