/* Admin app: login, day editor, preview overlay and the door-layout tab.
 * Classic script (UMD-style). Every server-provided string goes into the DOM
 * with textContent / value only; innerHTML is used for static chrome at most. */
(function () {
  'use strict';

  var MAX_PHOTOS = 12;
  var STATUS_LABEL = { ready: 'Ready', draft: 'Draft', empty: 'Empty' };
  var FIELDS = ['title', 'story', 'status'];

  function safeSrc(u) {
    return typeof u === 'string' && u.charAt(0) === '/' && u.charAt(1) !== '/' && u.charAt(1) !== '\\' ? u : null;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function mountAdmin(root, opts) {
    opts = opts || {};
    var doc = root.ownerDocument;
    var win = opts.win || doc.defaultView;
    var rawFetch = opts.fetch || function (u, i) { return win.fetch(u, i); };
    var uid = 0;
    var dead = false;

    function el(tag, cls, text) {
      var e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    }
    function button(text, cls, onClick) {
      var b = el('button', cls, text);
      b.type = 'button';
      if (onClick) b.addEventListener('click', onClick);
      return b;
    }
    function labelled(labelText, input) {
      input.id = 'adm-f' + (++uid);
      var l = el('label', 'adm-label', labelText);
      l.setAttribute('for', input.id);
      return l;
    }

    // ---- API ----------------------------------------------------------
    function unauthorized() {
      var e = new Error('unauthorized');
      e.unauthorized = true;
      return e;
    }
    // Same-origin request; a 401 sends the user back to the login screen.
    function api(path, init) {
      init = init || {};
      var req = { method: init.method || 'GET', credentials: 'same-origin' };
      if (init.json !== undefined) {
        req.headers = { 'Content-Type': 'application/json' };
        req.body = JSON.stringify(init.json);
      } else if (init.form) {
        req.body = init.form; // the browser sets the multipart header
      }
      return rawFetch(path, req).then(function (res) {
        if (res.status === 401) {
          if (!dead) showLogin();
          throw unauthorized();
        }
        return res;
      });
    }
    function errorText(res, fallback) {
      return res.json().then(function (b) {
        return b && typeof b.error === 'string' && b.error ? b.error : fallback;
      }, function () { return fallback; });
    }

    // ---- login ----------------------------------------------------------
    var teardownApp = null;

    function showLogin(message) {
      if (teardownApp) { teardownApp(); teardownApp = null; }
      root.textContent = '';
      root.className = 'adm-root adm-login';
      var form = el('form', 'adm-login-box');
      form.appendChild(el('h1', null, 'Advent Calendar · Admin'));
      var pw = el('input', 'adm-input');
      pw.type = 'password';
      pw.autocomplete = 'current-password';
      pw.required = true;
      form.appendChild(labelled('Password', pw));
      form.appendChild(pw);
      var err = el('p', 'adm-error');
      err.setAttribute('role', 'alert');
      if (message) err.textContent = message;
      var submit = el('button', 'adm-btn adm-btn--primary', 'Sign in');
      submit.type = 'submit';
      form.appendChild(submit);
      form.appendChild(err);
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var password = pw.value;
        pw.value = '';
        err.textContent = '';
        submit.disabled = true;
        rawFetch('/api/admin/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: password }),
        }).then(function (res) {
          password = '';
          if (dead) return;
          if (res.status === 204 || res.status === 200) return loadApp();
          submit.disabled = false;
          err.textContent = res.status === 401 ? 'Wrong password.'
            : res.status === 429 ? 'Too many attempts. Try again in 15 minutes.'
              : 'Could not sign in.';
          pw.focus();
        }, function () {
          password = '';
          if (dead) return;
          submit.disabled = false;
          err.textContent = 'Could not sign in.';
        });
      });
      root.appendChild(form);
      pw.focus();
    }

    // ---- app shell ------------------------------------------------------
    var DEFAULT_NAME = 'Advent Calendar';

    // The calendar's name, year and time zone, as the server reports them. Anything unusable
    // becomes null (name: the default), and the UI then leaves that detail out.
    function cleanInfo(b) {
      var info = { name: DEFAULT_NAME, year: null, timezone: null };
      if (!b || typeof b !== 'object') return info;
      if (typeof b.name === 'string' && b.name.trim() !== '') info.name = b.name;
      if (Number.isInteger(b.year) && b.year >= 1000 && b.year <= 9999) info.year = b.year;
      if (typeof b.timezone === 'string' && b.timezone !== '') info.timezone = b.timezone;
      return info;
    }
    // A failed info request is not fatal; only a 401 (handled by api) is rethrown.
    function loadInfo() {
      return api('/api/admin/info').then(function (res) {
        return res.ok ? res.json().then(cleanInfo, function () { return cleanInfo(null); }) : cleanInfo(null);
      }, function (err) {
        if (err && err.unauthorized) throw err;
        return cleanInfo(null);
      });
    }

    function loadApp() {
      var daysP = api('/api/admin/days').then(function (res) {
        if (!res.ok) throw new Error('days ' + res.status);
        return res.json();
      });
      return Promise.all([daysP, loadInfo()]).then(function (r) {
        if (!dead) showApp(Array.isArray(r[0]) ? r[0] : [], r[1]);
      }).catch(function (e) {
        if (e && e.unauthorized) return;
        if (dead) return;
        root.textContent = '';
        root.className = 'adm-root';
        root.appendChild(el('p', 'adm-error', 'Could not load the admin. Reload the page to try again.'));
      });
    }

    function showApp(daysList, info) {
      if (teardownApp) teardownApp();
      root.textContent = '';
      root.className = 'adm-root';

      var S = { info: info, days: daysList, sel: null, detail: null, saved: null, form: null, token: 0, tab: 'days' };
      var layoutHandle = null;
      var layoutToken = 0;
      var previewOpen = false;
      var previewSeq = 0;
      var previewHandle = null;
      var previewEls = null;
      var lastFocus = null;

      // top bar
      var bar = el('header', 'adm-bar');
      var left = el('div', 'adm-bar-left');
      var heading = S.info.name + ' · Admin';
      doc.title = heading;
      left.appendChild(el('span', 'adm-brand', heading));
      var tablist = el('div', 'adm-tabs');
      tablist.setAttribute('role', 'tablist');
      var tabDays = el('button', 'adm-tab', 'Days');
      var tabLayout = el('button', 'adm-tab', 'Scene and doors');
      [tabDays, tabLayout].forEach(function (t) { t.type = 'button'; t.setAttribute('role', 'tab'); tablist.appendChild(t); });
      left.appendChild(tablist);
      bar.appendChild(left);
      var right = el('div', 'adm-bar-right');
      var dateIn = el('input', 'adm-date');
      dateIn.type = 'date';
      var dateLabel = labelled('Preview as visitor on', dateIn);
      dateLabel.className = 'adm-bar-label';
      right.appendChild(dateLabel);
      right.appendChild(dateIn);
      var openBtn = button('Open preview', 'adm-btn adm-btn--yellow', function () { openPreview(dateIn.value); });
      right.appendChild(openBtn);
      right.appendChild(button('Sign out', 'adm-btn adm-btn--ghost', signOut));
      bar.appendChild(right);
      root.appendChild(bar);

      var daysPanel = el('div', 'adm-panel adm-days');
      daysPanel.setAttribute('role', 'tabpanel');
      var layoutPanel = el('div', 'adm-panel adm-layout');
      layoutPanel.setAttribute('role', 'tabpanel');
      layoutPanel.hidden = true;
      root.appendChild(daysPanel);
      root.appendChild(layoutPanel);

      // ---- tabs ----
      function setTab(name) {
        S.tab = name;
        var isDays = name === 'days';
        tabDays.setAttribute('aria-selected', String(isDays));
        tabLayout.setAttribute('aria-selected', String(!isDays));
        tabDays.tabIndex = isDays ? 0 : -1;
        tabLayout.tabIndex = isDays ? -1 : 0;
        daysPanel.hidden = !isDays;
        layoutPanel.hidden = isDays;
        if (isDays) stopLayout(); else startLayout();
      }
      function startLayout() {
        stopLayout();
        var mod = win.AdventAdminLayout;
        layoutPanel.textContent = '';
        if (!mod || typeof mod.mountLayoutEditor !== 'function') {
          layoutPanel.appendChild(el('p', 'adm-error', 'The layout editor could not be loaded.'));
          return;
        }
        var tok = ++layoutToken;
        mod.mountLayoutEditor(layoutPanel, { fetch: rawFetch, win: win, onUnauthorized: function () { if (!dead) showLogin(); } })
          .then(function (h) {
            if (tok !== layoutToken || dead) { if (h && h.destroy) h.destroy(); return; }
            layoutHandle = h;
          });
      }
      function stopLayout() {
        layoutToken++;
        if (layoutHandle) { layoutHandle.destroy(); layoutHandle = null; }
      }
      tabDays.addEventListener('click', function () { setTab('days'); });
      tabLayout.addEventListener('click', function () { setTab('layout'); });
      tablist.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          var next = S.tab === 'days' ? tabLayout : tabDays;
          next.click();
          next.focus();
        }
      });

      // ---- days list ----
      var side = el('aside', 'adm-side');
      var sideHead = el('div', 'adm-side-head');
      sideHead.appendChild(el('span', 'adm-side-title', '24 days'));
      var counts = el('span', 'adm-side-counts');
      sideHead.appendChild(counts);
      var listEl = el('div', 'adm-list');
      side.appendChild(sideHead);
      side.appendChild(listEl);
      var editor = el('section', 'adm-editor');
      daysPanel.appendChild(side);
      daysPanel.appendChild(editor);

      function renderList() {
        var focused = doc.activeElement && doc.activeElement.getAttribute && doc.activeElement.getAttribute('data-day');
        var c = { ready: 0, draft: 0, empty: 0 };
        listEl.textContent = '';
        S.days.forEach(function (d) {
          var st = STATUS_LABEL[d.status] ? d.status : 'empty';
          c[st]++;
          var row = el('button', 'adm-day' + (d.n === S.sel ? ' is-selected' : ''));
          row.type = 'button';
          row.setAttribute('data-day', String(d.n));
          if (d.n === S.sel) row.setAttribute('aria-current', 'true');
          row.appendChild(el('span', 'adm-day-n', 'Day ' + d.n));
          var n = typeof d.photoCount === 'number' ? d.photoCount : 0;
          row.appendChild(el('span', 'adm-day-photos', n + (n === 1 ? ' photo' : ' photos')));
          row.appendChild(el('span', 'adm-chip adm-chip--' + st, STATUS_LABEL[st]));
          row.addEventListener('click', function () { selectDay(d.n); });
          listEl.appendChild(row);
        });
        counts.textContent = c.ready + ' ready · ' + c.draft + ' draft · ' + c.empty + ' empty';
        if (focused) {
          var again = listEl.querySelector('[data-day="' + focused + '"]');
          if (again) again.focus();
        }
      }
      function listEntry(n) {
        for (var i = 0; i < S.days.length; i++) if (S.days[i].n === n) return S.days[i];
        return null;
      }

      function isDirty() {
        if (!S.saved || !S.form) return false;
        return FIELDS.some(function (k) { return S.form[k] !== S.saved[k]; });
      }

      function selectDay(n) {
        if (S.sel === n) return;
        if (isDirty() && !win.confirm('Discard unsaved changes?')) return;
        loadDay(n);
      }

      function loadDay(n) {
        var tok = ++S.token;
        S.sel = n;
        S.detail = null; S.saved = null; S.form = null;
        renderList();
        editor.textContent = '';
        editor.appendChild(el('p', 'adm-muted', 'Loading…'));
        return api('/api/admin/days/' + n).then(function (res) {
          if (!res.ok) throw new Error('day ' + res.status);
          return res.json();
        }).then(function (d) {
          if (tok !== S.token || dead) return;
          S.detail = {
            n: n,
            photos: Array.isArray(d.photos) ? d.photos : [],
          };
          S.saved = {
            title: typeof d.title === 'string' ? d.title : '',
            story: typeof d.story === 'string' ? d.story : '',
            status: STATUS_LABEL[d.status] ? d.status : 'empty',
          };
          S.form = { title: S.saved.title, story: S.saved.story, status: S.saved.status };
          renderEditor();
        }).catch(function (e) {
          if (e && e.unauthorized) return;
          if (tok !== S.token || dead) return;
          editor.textContent = '';
          editor.appendChild(el('p', 'adm-error', 'Could not load day ' + n + '.'));
        });
      }

      var saveBtn, saveMsg, titleIn, storyIn, statusSel, gridEl, photoMsg, addInput, addLabel, fullNote;

      function renderEditor() {
        var n = S.sel;
        editor.textContent = '';
        var head = el('div', 'adm-editor-head');
        var hl = el('div');
        hl.appendChild(el('h1', 'adm-h1', 'Day ' + n));
        hl.appendChild(el('p', 'adm-sub', 'Opens ' + n + ' December at 00:00' + (S.info.timezone ? ', ' + S.info.timezone + ' time' : '')));
        head.appendChild(hl);
        var actions = el('div', 'adm-actions');
        actions.appendChild(button('Preview this day', 'adm-btn', function () {
          dayDate(n).then(openPreview, function () { /* signed out: the login screen is showing */ });
        }));
        saveBtn = button('Save', 'adm-btn adm-btn--primary', save);
        actions.appendChild(saveBtn);
        head.appendChild(actions);
        editor.appendChild(head);
        saveMsg = el('p', 'adm-msg');
        saveMsg.setAttribute('role', 'status');
        editor.appendChild(saveMsg);

        titleIn = el('input', 'adm-input');
        titleIn.type = 'text';
        titleIn.maxLength = 120;
        titleIn.value = S.form.title;
        var f1 = el('div', 'adm-field');
        f1.appendChild(labelled('Title', titleIn));
        f1.appendChild(titleIn);
        editor.appendChild(f1);

        storyIn = el('textarea', 'adm-input adm-story');
        storyIn.maxLength = 10000;
        storyIn.value = S.form.story;
        var f2 = el('div', 'adm-field');
        f2.appendChild(labelled('Story', storyIn));
        f2.appendChild(storyIn);
        editor.appendChild(f2);

        var f3 = el('div', 'adm-field');
        f3.appendChild(el('span', 'adm-label', 'Photos'));
        gridEl = el('div', 'adm-grid');
        f3.appendChild(gridEl);
        photoMsg = el('p', 'adm-msg');
        photoMsg.setAttribute('role', 'status');
        f3.appendChild(photoMsg);
        editor.appendChild(f3);

        statusSel = el('select', 'adm-select');
        Object.keys(STATUS_LABEL).forEach(function (k) {
          var o = el('option', null, STATUS_LABEL[k]);
          o.value = k;
          statusSel.appendChild(o);
        });
        statusSel.value = S.form.status;
        var f4 = el('div', 'adm-status-row');
        f4.appendChild(labelled('Status', statusSel));
        f4.appendChild(statusSel);
        f4.appendChild(el('span', 'adm-help', 'Visitors see a day once its date arrives and it is Ready.'));
        editor.appendChild(f4);

        function onEdit() {
          S.form.title = titleIn.value;
          S.form.story = storyIn.value;
          S.form.status = statusSel.value;
          saveMsg.textContent = '';
          updateSave();
        }
        titleIn.addEventListener('input', onEdit);
        storyIn.addEventListener('input', onEdit);
        statusSel.addEventListener('input', onEdit);
        statusSel.addEventListener('change', onEdit);
        renderPhotos();
        updateSave();
      }

      function updateSave() {
        if (saveBtn) saveBtn.disabled = !isDirty();
      }

      function save() {
        if (!isDirty()) return;
        var n = S.sel;
        var patch = {};
        FIELDS.forEach(function (k) { if (S.form[k] !== S.saved[k]) patch[k] = S.form[k]; });
        saveBtn.disabled = true;
        saveMsg.textContent = '';
        saveMsg.className = 'adm-msg';
        api('/api/admin/days/' + n, { method: 'PUT', json: patch }).then(function (res) {
          if (!res.ok) {
            return errorText(res, 'Could not save.').then(function (m) {
              if (n !== S.sel) return;
              saveMsg.className = 'adm-msg adm-error';
              saveMsg.textContent = m;
              updateSave();
            });
          }
          return res.json().then(function (d) {
            var entry = listEntry(n);
            if (entry) {
              if (typeof d.title === 'string') entry.title = d.title;
              if (STATUS_LABEL[d.status]) entry.status = d.status;
            }
            renderList();
            if (n !== S.sel) return;
            S.saved = {
              title: typeof d.title === 'string' ? d.title : S.form.title,
              story: typeof d.story === 'string' ? d.story : S.form.story,
              status: STATUS_LABEL[d.status] ? d.status : S.form.status,
            };
            saveMsg.className = 'adm-msg adm-ok';
            saveMsg.textContent = 'Saved.';
            updateSave();
          });
        }).catch(function (e) {
          if (e && e.unauthorized) return;
          if (n !== S.sel || dead) return;
          saveMsg.className = 'adm-msg adm-error';
          saveMsg.textContent = 'Could not save.';
          updateSave();
        });
      }

      // ---- photos ----
      function setPhotos(list) {
        S.detail.photos = Array.isArray(list) ? list : [];
        var entry = listEntry(S.detail.n);
        if (entry) entry.photoCount = S.detail.photos.length;
        renderList();
        renderPhotos();
      }
      function photoMessage(text, isError) {
        photoMsg.className = 'adm-msg' + (isError ? ' adm-error' : '');
        photoMsg.textContent = text;
      }
      // Runs a photo request for the current day and applies the returned list.
      function photoCall(path, init, failText, done) {
        var n = S.detail.n;
        photoMessage('', false);
        return api(path, init).then(function (res) {
          if (n !== S.sel) return null;
          if (!res.ok) {
            return errorText(res, failText).then(function (m) { photoMessage(m, true); });
          }
          return done(res);
        }).catch(function (e) {
          if (e && e.unauthorized) return;
          if (n === S.sel && !dead) photoMessage(failText, true);
        });
      }
      function movePhoto(i, delta) {
        var ids = S.detail.photos.map(function (p) { return p.id; });
        var j = i + delta;
        if (j < 0 || j >= ids.length) return;
        var t = ids[i]; ids[i] = ids[j]; ids[j] = t;
        photoCall('/api/admin/days/' + S.detail.n + '/photos/order', { method: 'PUT', json: { ids: ids } },
          'Could not reorder the photos.', function (res) { return res.json().then(setPhotos); });
      }
      function makeCover(p) {
        photoCall('/api/admin/photos/' + p.id + '/cover', { method: 'PUT' },
          'Could not set the cover.', function (res) { return res.json().then(setPhotos); });
      }
      function deletePhoto(p) {
        if (!win.confirm('Delete this photo? This cannot be undone.')) return;
        photoCall('/api/admin/photos/' + p.id, { method: 'DELETE' }, 'Could not delete the photo.', function () {
          // The server promotes the first remaining photo when the cover goes; mirror that.
          var rest = S.detail.photos.filter(function (x) { return x.id !== p.id; });
          if (rest.length && !rest.some(function (x) { return x.isCover; })) rest[0] = Object.assign({}, rest[0], { isCover: true });
          setPhotos(rest);
        });
      }
      function upload(files) {
        if (!files || !files.length) return;
        var form = new win.FormData();
        for (var i = 0; i < files.length; i++) form.append('files', files[i]);
        addInput.disabled = true;
        photoMessage('Uploading…', false);
        var n = S.detail.n;
        api('/api/admin/days/' + n + '/photos', { method: 'POST', form: form }).then(function (res) {
          if (n !== S.sel) return;
          if (!res.ok) {
            return errorText(res, 'Could not upload the photos.').then(function (m) { photoMessage(m, true); });
          }
          return res.json().then(function (added) {
            photoMessage('', false);
            setPhotos(S.detail.photos.concat(Array.isArray(added) ? added : []));
          });
        }).catch(function (e) {
          if (e && e.unauthorized) return;
          if (n === S.sel && !dead) photoMessage('Could not upload the photos.', true);
        }).then(function () {
          if (n === S.sel && addInput) {
            try { addInput.value = ''; } catch (e) { /* not resettable */ }
            addInput.disabled = S.detail.photos.length >= MAX_PHOTOS;
          }
        });
      }

      function renderPhotos() {
        gridEl.textContent = '';
        var photos = S.detail.photos;
        photos.forEach(function (p, i) {
          var fig = el('div', 'adm-photo' + (p.isCover ? ' is-cover' : ''));
          fig.setAttribute('role', 'group');
          fig.setAttribute('aria-label', 'Photo ' + (i + 1) + ' of ' + photos.length);
          fig.setAttribute('data-photo', String(p.id));
          var src = safeSrc(p.thumbUrl);
          var box = el('div', 'adm-thumb');
          if (src) {
            var img = el('img');
            img.alt = '';
            img.src = src;
            box.appendChild(img);
          }
          if (p.isCover) box.appendChild(el('span', 'adm-cover-badge', 'Cover'));
          fig.appendChild(box);
          var row = el('div', 'adm-photo-actions');
          var cover = button('Make cover', 'adm-mini', function () { makeCover(p); });
          cover.disabled = !!p.isCover;
          var earlier = button('Move earlier', 'adm-mini', function () { movePhoto(i, -1); });
          earlier.disabled = i === 0;
          var later = button('Move later', 'adm-mini', function () { movePhoto(i, 1); });
          later.disabled = i === photos.length - 1;
          row.appendChild(cover);
          row.appendChild(earlier);
          row.appendChild(later);
          row.appendChild(button('Delete', 'adm-mini adm-mini--danger', function () { deletePhoto(p); }));
          fig.appendChild(row);
          gridEl.appendChild(fig);
        });

        var full = photos.length >= MAX_PHOTOS;
        addLabel = el('label', 'adm-add' + (full ? ' is-disabled' : ''));
        addLabel.appendChild(el('span', null, '+ Add photos'));
        addInput = el('input', 'adm-file');
        addInput.type = 'file';
        addInput.accept = 'image/jpeg,image/png,image/webp';
        addInput.multiple = true;
        addInput.disabled = full;
        addInput.setAttribute('aria-label', 'Add photos');
        addInput.addEventListener('change', function () { upload(addInput.files); });
        addLabel.appendChild(addInput);
        gridEl.appendChild(addLabel);
        fullNote = el('p', 'adm-help', full
          ? 'A day can have at most ' + MAX_PHOTOS + ' photos. Delete one to add another.'
          : 'JPEG, PNG or WebP, up to ' + MAX_PHOTOS + ' photos per day.');
        gridEl.appendChild(fullNote);
      }

      // ---- preview overlay ----
      // Today's date as YYYY-MM-DD in the calendar's time zone (the browser's own zone when
      // the server did not tell us one, or the zone is unusable here).
      function today() {
        var d = new win.Date();
        var IntlApi = win.Intl || (typeof Intl !== 'undefined' ? Intl : null);
        if (S.info.timezone && IntlApi) {
          try {
            var parts = {};
            new IntlApi.DateTimeFormat('en-CA', { timeZone: S.info.timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
              .formatToParts(d).forEach(function (p) { parts[p.type] = p.value; });
            if (parts.year && parts.month && parts.day) return parts.year + '-' + parts.month + '-' + parts.day;
          } catch (e) { /* fall through to the browser date */ }
        }
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
      }
      // The calendar year comes from the server (/api/admin/info); the date input's year and
      // then the clock are only fallbacks. Resolves to YYYY-12-DD.
      function dayDate(n) {
        var year;
        if (S.info.year !== null) {
          year = String(S.info.year);
        } else {
          var m = /^(\d{4})-/.exec(dateIn.value);
          year = m ? m[1] : today().slice(0, 4);
        }
        return Promise.resolve(year + '-12-' + pad2(n));
      }
      function calendarApi() {
        return win.AdventCalendar && typeof win.AdventCalendar.mountCalendar === 'function' ? win.AdventCalendar : null;
      }
      function mountPreview(date) {
        var seq = ++previewSeq;
        if (previewHandle) { previewHandle.destroy(); previewHandle = null; }
        previewEls.banner.textContent = 'Preview mode: showing the calendar as visitors would see it on ' + date + '.';
        previewEls.date.value = date;
        dateIn.value = date;
        var cal = calendarApi();
        if (!cal) { previewEls.stage.textContent = 'The calendar could not be loaded.'; return; }
        previewEls.stage.textContent = '';
        cal.mountCalendar(previewEls.stage, { apiBase: '/api/admin/preview', date: date, setTitle: false }).then(function (h) {
          if (!h) return;
          if (seq !== previewSeq || !previewOpen) { h.destroy(); return; }
          previewHandle = h;
        }).catch(function () {
          if (seq === previewSeq && previewOpen) previewEls.stage.textContent = 'The calendar could not be loaded.';
        });
      }
      function onPreviewKey(e) {
        // With a visitor card open, the first Escape belongs to the card (it closes itself).
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        if (previewEls && previewEls.stage.querySelector('[role="dialog"]')) return;
        e.preventDefault();
        closePreview();
      }
      function openPreview(date) {
        var d = date || today();
        if (previewOpen) { mountPreview(d); return; }
        previewOpen = true;
        lastFocus = doc.activeElement;
        var overlay = el('div', 'adm-overlay');
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'Visitor preview');
        var stage = el('div', 'adm-preview-stage');
        var top = el('div', 'adm-preview-bar');
        var banner = el('p', 'adm-preview-banner');
        top.appendChild(banner);
        var pd = el('input', 'adm-date');
        pd.type = 'date';
        var pl = labelled('Date', pd);
        pl.className = 'adm-bar-label';
        top.appendChild(pl);
        top.appendChild(pd);
        var close = button('Close', 'adm-btn adm-btn--yellow', closePreview);
        top.appendChild(close);
        overlay.appendChild(top);
        overlay.appendChild(stage);
        root.appendChild(overlay);
        previewEls = { overlay: overlay, stage: stage, banner: banner, date: pd, close: close };
        pd.addEventListener('change', function () { if (pd.value) mountPreview(pd.value); });
        doc.addEventListener('keydown', onPreviewKey);
        mountPreview(d);
        close.focus();
      }
      function closePreview() {
        if (!previewOpen) return;
        previewOpen = false;
        previewSeq++;
        doc.removeEventListener('keydown', onPreviewKey);
        if (previewHandle) { previewHandle.destroy(); previewHandle = null; }
        if (previewEls) { previewEls.overlay.remove(); previewEls = null; }
        if (lastFocus && lastFocus.focus) lastFocus.focus();
      }
      dateIn.addEventListener('change', function () {
        if (previewOpen && dateIn.value) mountPreview(dateIn.value);
      });

      function signOut() {
        var done = function () { if (!dead) showLogin(); };
        rawFetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' }).then(done, done);
      }

      teardownApp = function () {
        closePreview();
        stopLayout();
      };

      setTab('days');
      renderList();
      if (S.days.length) {
        var first = S.days[0].n;
        loadDay(first);
      }
    }

    // ---- boot ----------------------------------------------------------
    var handle = {
      destroy: function () {
        if (dead) return;
        dead = true;
        if (teardownApp) { teardownApp(); teardownApp = null; }
        root.textContent = '';
      },
    };
    root.className = 'adm-root';
    return loadApp().then(function () { return handle; });
  }

  var exported = { mountAdmin: mountAdmin };
  if (typeof window !== 'undefined') window.AdventAdmin = exported;
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
})();
