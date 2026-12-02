/* Visitor calendar. Classic script (UMD-style) so pages can load it with a plain
 * <script src> and node tests can require() it. All server-provided text goes
 * into the DOM with textContent only. */
(function () {
  'use strict';

  var DEFAULT_NAME = 'Advent Calendar';
  var FRAME_W = 1440;
  var FRAME_H = 900;
  var REFRESH_THROTTLE_MS = 30 * 1000;
  var REFRESH_INTERVAL_MS = 5 * 60 * 1000;
  var PADLOCK =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
    '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
  var CLOSE_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">' +
    '<path d="M5 5l14 14M19 5L5 19"/></svg>';

  function isOpenable(state) {
    return state === 'open' || state === 'today';
  }

  // Only same-origin absolute paths are allowed as image sources.
  function safeSrc(u) {
    return typeof u === 'string' && u.charAt(0) === '/' && u.charAt(1) !== '/' && u.charAt(1) !== '\\' ? u : null;
  }

  function validDay(n) {
    return typeof n === 'number' && n % 1 === 0 && n >= 1 && n <= 24;
  }

  // Keeps only well-formed doors; returns null when the payload is unusable.
  function cleanCalendar(cal) {
    if (!cal || typeof cal !== 'object' || !Array.isArray(cal.doors)) return null;
    var doors = [];
    cal.doors.forEach(function (d) {
      if (!d || typeof d !== 'object' || !validDay(d.n)) return;
      if (typeof d.x !== 'number' || typeof d.y !== 'number' || !isFinite(d.x) || !isFinite(d.y)) return;
      doors.push({ n: d.n, x: d.x, y: d.y, state: isOpenable(d.state) ? d.state : 'locked' });
    });
    var name = typeof cal.name === 'string' && cal.name.trim() !== '' ? cal.name : DEFAULT_NAME;
    var timezone = typeof cal.timezone === 'string' && cal.timezone !== '' ? cal.timezone : null;
    return { name: name, timezone: timezone, doors: doors, scene: cleanScene(cal.scene) };
  }

  var DEFAULT_SCENE = { background: null, snow: true, santa: true, santaSize: 100, santaY: 7, star: { show: true, x: 16.67, y: 11.11, size: 200 } };

  // The look of the page: background picture, whether snow and Santa show, and the star.
  // Anything missing or odd falls back to the built-in scene, so an old server still works.
  function cleanScene(raw) {
    var d = DEFAULT_SCENE;
    if (!raw || typeof raw !== 'object') return { background: d.background, snow: d.snow, santa: d.santa, santaSize: d.santaSize, santaY: d.santaY, star: { show: d.star.show, x: d.star.x, y: d.star.y, size: d.star.size } };
    var st = raw.star && typeof raw.star === 'object' ? raw.star : {};
    function num(v, lo, hi, dflt) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : dflt; }
    return {
      background: typeof raw.background === 'string' && /^\/scene\/[a-f0-9]{32}\.webp$/.test(raw.background) ? raw.background : null,
      snow: raw.snow !== false,
      santa: raw.santa !== false,
      santaSize: num(raw.santaSize, 30, 250, d.santaSize),
      santaY: num(raw.santaY, 0, 80, d.santaY),
      star: { show: st.show !== false, x: num(st.x, 0, 100, d.star.x), y: num(st.y, 0, 100, d.star.y), size: num(st.size, 40, 500, d.star.size) },
    };
  }

  // One live instance per root, so a remount can tear the previous one down.
  var instances = new WeakMap();

  function mountCalendar(root, opts) {
    var previous = instances.get(root);
    if (previous) previous.destroy();
    var doc = root.ownerDocument;
    var win = doc.defaultView;
    var apiBase = (opts && opts.apiBase) || '';
    var date = opts && opts.date;
    // The admin preview must not retitle the admin page, so it passes setTitle: false.
    var setTitle = !(opts && opts.setTitle === false);
    var nowMs = opts && typeof opts.nowMs === 'function' ? opts.nowMs : function () { return Date.now(); };

    function url(path) {
      var u = apiBase + path;
      if (date) u += (u.indexOf('?') === -1 ? '?' : '&') + 'date=' + encodeURIComponent(date);
      return u;
    }

    function el(tag, cls, text) {
      var e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    }

    var frame, heading, doorsLayer, footer, card, cardToken = 0;
    var doorState = {};
    var onKey = null;
    var onVisible = null;
    var onFocus = null;
    var timer = null;
    var lastRefresh = 0;
    var refreshSkipped = false;

    function fit() {
      if (!frame) return;
      // Fit the root's own box (the admin preview gives it less than the full window);
      // fall back to the window where the root reports no size.
      var w = root.clientWidth || win.innerWidth;
      var h = root.clientHeight || win.innerHeight;
      var scale = Math.min(w / FRAME_W, h / FRAME_H);
      if (!(scale > 0)) scale = 1;
      frame.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
    }
    win.addEventListener('resize', fit);

    var dead = false;
    var handle = {
      destroy: function () {
        if (dead) return;
        dead = true;
        cardToken++;
        win.removeEventListener('resize', fit);
        stopAutoRefresh();
        if (onKey) { doc.removeEventListener('keydown', onKey); onKey = null; }
        if (card) { card.remove(); card = null; }
        if (instances.get(root) === handle) instances.delete(root);
      },
    };
    instances.set(root, handle);

    function fetchCalendar() {
      return win.fetch(url('/calendar')).then(function (res) {
        if (!res.ok) throw new Error('calendar ' + res.status);
        return res.json();
      }).then(function (cal) {
        var clean = cleanCalendar(cal);
        if (!clean) throw new Error('bad calendar payload');
        return clean;
      });
    }

    function footerText(cal) {
      var today = null;
      var allOpen = cal.doors.length === 24;
      cal.doors.forEach(function (d) {
        if (d.state === 'today') today = d.n;
        if (d.state !== 'open') allOpen = false;
      });
      if (today !== null) {
        return 'Today is ' + today + ' December. The next door opens at midnight' +
          (cal.timezone ? ' (' + cal.timezone + ')' : '') + '.';
      }
      if (allOpen) return 'All 24 doors are open.';
      return 'A new door opens every morning.';
    }

    function drawDoors(cal) {
      heading.textContent = cal.name;
      if (setTitle) doc.title = cal.name;
      doorState = {};
      doorsLayer.textContent = '';
      cal.doors.forEach(function (d) {
        doorState[d.n] = d.state;
        var locked = !isOpenable(d.state);
        var b = el('button', 'ac-door ac-door--' + (locked ? 'locked' : d.state));
        b.type = 'button';
        b.setAttribute('data-door', String(d.n));
        b.style.left = d.x + '%';
        b.style.top = d.y + '%';
        if (locked) {
          b.disabled = true;
          b.setAttribute('aria-label', 'Door ' + d.n + ', locked');
          var lock = el('span', 'ac-lock');
          lock.innerHTML = PADLOCK; // static markup only
          b.appendChild(lock);
        } else {
          b.setAttribute('aria-label', d.state === 'today' ? 'Door ' + d.n + ', opens today' : 'Door ' + d.n);
          b.addEventListener('click', function () { openDay(d.n); });
        }
        b.appendChild(el('span', 'ac-door-n', String(d.n)));
        doorsLayer.appendChild(b);
      });
      footer.textContent = footerText(cal);
    }

    var sceneEl = null, starEl = null;

    function applyScene(scene) {
      if (sceneEl) {
        var want = scene.background || '/scene.svg';
        if (sceneEl.getAttribute('src') !== want) sceneEl.setAttribute('src', want);
      }
      if (starEl) {
        var st = scene.star;
        starEl.style.display = st.show ? '' : 'none';
        starEl.style.left = st.x + '%';
        starEl.style.top = st.y + '%';
        starEl.style.width = st.size + 'px';
        starEl.style.height = st.size + 'px';
        starEl.style.marginLeft = (-st.size / 2) + 'px';
        starEl.style.marginTop = (-st.size / 2) + 'px';
      }
      if (opts && typeof opts.onScene === 'function') opts.onScene(scene);
    }

    function refresh() {
      return fetchCalendar().then(function (cal) {
        if (dead) return;
        drawDoors(cal);
        applyScene(cal.scene);
      }).catch(function () { /* keep what is shown */ });
    }

    // Keeps door states and the footer current across midnight without a reload.
    function autoRefresh() {
      if (dead || !doorsLayer) return;
      if (card) { refreshSkipped = true; return; }
      var t = nowMs();
      if (t - lastRefresh < REFRESH_THROTTLE_MS) return;
      lastRefresh = t;
      refreshSkipped = false;
      refresh();
    }

    function startAutoRefresh() {
      lastRefresh = nowMs();
      onVisible = function () { if (doc.visibilityState === 'visible') autoRefresh(); };
      onFocus = function () { autoRefresh(); };
      doc.addEventListener('visibilitychange', onVisible);
      win.addEventListener('focus', onFocus);
      timer = win.setInterval(function () {
        if (doc.visibilityState === 'visible') autoRefresh();
      }, REFRESH_INTERVAL_MS);
    }

    function stopAutoRefresh() {
      if (onVisible) { doc.removeEventListener('visibilitychange', onVisible); onVisible = null; }
      if (onFocus) { win.removeEventListener('focus', onFocus); onFocus = null; }
      if (timer !== null) { win.clearInterval(timer); timer = null; }
    }

    function closeCard() {
      cardToken++;
      if (!card) return;
      var n = card.getAttribute('data-day');
      card.remove();
      card = null;
      if (onKey) { doc.removeEventListener('keydown', onKey); onKey = null; }
      var d = doorsLayer.querySelector('button[data-door="' + n + '"]');
      if (d && !d.disabled) d.focus();
      if (refreshSkipped) autoRefresh();
    }

    function openDay(n) {
      var token = ++cardToken;
      return win.fetch(url('/days/' + n)).then(function (res) {
        if (dead || token !== cardToken) return null;
        if (!res.ok) { refresh(); return null; }
        return res.json();
      }).then(function (data) {
        if (dead || token !== cardToken) return;
        if (!data || typeof data !== 'object' || !validDay(data.n) || data.n !== n) return;
        showCard(n, data);
      }).catch(function () { /* network or payload error: show nothing */ });
    }

    function showCard(n, data) {
      var origin = card ? card.getAttribute('data-day') : String(n);
      if (card) { card.remove(); card = null; }

      var backdrop = el('div', 'ac-backdrop');
      backdrop.setAttribute('data-day', origin);
      var box = el('div', 'ac-card');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-label', 'Door ' + n);
      box.tabIndex = -1;

      // Photos
      var left = el('div', 'ac-photos');
      var photos = (Array.isArray(data.photos) ? data.photos : []).filter(function (p) { return p && safeSrc(p.url); });
      var main = el('div', 'ac-photo-main');
      var mainImg = null;
      if (photos.length) {
        mainImg = el('img');
        mainImg.alt = '';
        mainImg.src = photos[0].url;
        main.appendChild(mainImg);
      } else {
        main.textContent = 'No photo';
      }
      left.appendChild(main);
      if (photos.length > 1) {
        var strip = el('div', 'ac-thumbs');
        photos.forEach(function (p, i) {
          var tb = el('button', 'ac-thumb' + (i === 0 ? ' is-current' : ''));
          tb.type = 'button';
          tb.setAttribute('aria-label', 'Photo ' + (i + 1));
          var src = safeSrc(p.thumbUrl) || p.url;
          var ti = el('img');
          ti.alt = '';
          ti.src = src;
          tb.appendChild(ti);
          tb.addEventListener('click', function () {
            mainImg.src = p.url;
            strip.querySelectorAll('.ac-thumb').forEach(function (x) { x.classList.remove('is-current'); });
            tb.classList.add('is-current');
          });
          strip.appendChild(tb);
        });
        left.appendChild(strip);
      }

      // Text
      var right = el('div', 'ac-text');
      var head = el('div', 'ac-head');
      head.appendChild(el('span', 'ac-label', 'DAY ' + n + ' · ' + n + ' DECEMBER'));
      var close = el('button', 'ac-close');
      close.type = 'button';
      close.setAttribute('aria-label', 'Close');
      close.innerHTML = CLOSE_ICON; // static markup only
      close.addEventListener('click', closeCard);
      head.appendChild(close);
      right.appendChild(head);
      right.appendChild(el('h2', 'ac-title', typeof data.title === 'string' ? data.title : ''));
      var story = el('div', 'ac-story');
      String(typeof data.story === 'string' ? data.story : '').split(/\n\s*\n/).forEach(function (para) {
        if (para.trim() !== '') story.appendChild(el('p', null, para.trim()));
      });
      right.appendChild(story);
      right.appendChild(el('div', 'ac-spacer'));

      var nav = el('div', 'ac-nav');
      if (n > 1 && isOpenable(doorState[n - 1])) {
        var prev = el('button', 'ac-link', '← Door ' + (n - 1));
        prev.type = 'button';
        prev.addEventListener('click', function () { openDay(n - 1); });
        nav.appendChild(prev);
      }
      if (n < 24 && isOpenable(doorState[n + 1])) {
        var next = el('button', 'ac-link ac-link--next', 'Door ' + (n + 1) + ' →');
        next.type = 'button';
        next.addEventListener('click', function () { openDay(n + 1); });
        nav.appendChild(next);
      }
      right.appendChild(nav);

      box.appendChild(left);
      box.appendChild(right);
      backdrop.appendChild(box);
      backdrop.addEventListener('click', function (e) { if (e.target === backdrop) closeCard(); });
      frame.appendChild(backdrop);
      card = backdrop;

      if (!onKey) {
        onKey = function (e) {
          if (e.key === 'Escape') { closeCard(); return; }
          if (e.key === 'Tab' && card) {
            var f = card.querySelectorAll('button');
            if (!f.length) return;
            var first = f[0], last = f[f.length - 1];
            if (!card.contains(doc.activeElement)) { e.preventDefault(); first.focus(); }
            else if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
          }
        };
        doc.addEventListener('keydown', onKey);
      }
      close.focus();
    }

    function build() {
      root.textContent = '';
      root.classList.add('ac-root');
      frame = el('div', 'ac-frame');
      sceneEl = el('img', 'ac-scene');
      sceneEl.src = '/scene.svg';
      sceneEl.alt = '';
      frame.appendChild(sceneEl);
      starEl = el('img', 'ac-star');
      starEl.src = '/star.svg';
      starEl.alt = '';
      starEl.setAttribute('aria-hidden', 'true');
      frame.appendChild(starEl);
      var head = el('div', 'ac-heading');
      heading = el('h1', null, DEFAULT_NAME);
      head.appendChild(heading);
      head.appendChild(el('p', null, '24 doors. One opens every morning.'));
      frame.appendChild(head);
      doorsLayer = el('div', 'ac-doors');
      frame.appendChild(doorsLayer);
      footer = el('p', 'ac-footer');
      frame.appendChild(footer);
      root.appendChild(frame);
      fit();
    }

    return fetchCalendar().then(function (cal) {
      if (dead) return;
      build();
      drawDoors(cal);
      applyScene(cal.scene);
      startAutoRefresh();
    }).catch(function () {
      if (dead) return;
      root.textContent = '';
      root.appendChild(el('p', 'ac-error', 'Could not load the calendar. Please try again.'));
    }).then(function () { return handle; });
  }

  var api = { mountCalendar: mountCalendar };
  if (typeof window !== 'undefined') window.AdventCalendar = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
