'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { createAuth } = require('./auth');
const { dayState, parseDateParam, DEFAULT_TIME_ZONE } = require('./gating');
const { DEFAULT_TITLE } = require('./config');
const { processImage, removeImages, processBackground, removeBackground, PhotoError } = require('./photos');
const { sceneView, backgroundHandler } = require('./scene');

const DAY_RE = /^(?:[1-9]|1\d|2[0-4])$/;
const ID_RE = /^[1-9]\d{0,9}$/;
const VARIANTS = { full: 'file', thumb: 'thumb' };
const STATUSES = ['ready', 'draft', 'empty'];
const MAX_TITLE = 120;
const MAX_STORY = 10000;
const MAX_PHOTOS = 12;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
// Backgrounds are shrunk to a ~300 KB WebP on arrival, so they may arrive much larger than day photos.
const MAX_BACKGROUND_BYTES = 30 * 1024 * 1024;

const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function createAdminApp({ db, config, now = () => new Date(), photosDir, trustProxyHops = 1 }) {
  const auth = createAuth({ secret: config.sessionSecret, passwordHash: config.adminPasswordHash, now });
  const app = express();
  app.disable('x-powered-by');
  // Exactly N proxy hops; never a private-range trust list (a LAN client could spoof X-Forwarded-For).
  app.set('trust proxy', trustProxyHops);
  // Why auth has a GLOBAL login-failure ceiling on top of the per-address one: a reverse proxy
  // that trusts a client-supplied X-Real-IP (for example from a private network range) lets any
  // such client choose the address that ends up as the rightmost X-Forwarded-For entry, i.e.
  // req.ip, and dodge the per-address limit. Cost: an attacker who can reach the admin can lock
  // it out for 15 minutes; restarting the process resets it.

  const notFound = (res) => res.status(404).end();
  const badRequest = (res, error) => res.status(400).json({ error });
  const visible = (state) => state === 'open' || state === 'today';

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': CSP,
    });
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/healthz', (req, res) => {
    res.json({ ok: true });
  });

  // Param validation. These run only after the guard below, so unauthenticated clients see 401 first.
  app.param('n', (req, res, next, v) => (DAY_RE.test(v) ? next() : notFound(res)));
  app.param('id', (req, res, next, v) => (ID_RE.test(v) ? next() : notFound(res)));
  app.param('variant', (req, res, next, v) =>
    (Object.prototype.hasOwnProperty.call(VARIANTS, v) ? next() : notFound(res)));

  const json = express.json({ limit: '64kb', type: 'application/json' });
  // Parsed body as a plain object, or null (missing, null, array, scalar).
  const bodyObject = (req) => (isPlainObject(req.body) ? req.body : null);

  // ---- login (same-origin only, no session) ----
  app.post('/api/admin/login', auth.requireSameOrigin, json, async (req, res) => {
    const body = bodyObject(req);
    if (!body || typeof body.password !== 'string') return badRequest(res, 'password is required');
    const ip = req.ip;
    if (typeof ip !== 'string' || ip === '') return badRequest(res, 'Cannot determine client address');
    const result = await auth.login(body.password, ip);
    if (!result.ok) {
      if (result.status === 429) res.set('Retry-After', '900');
      return res.status(result.status).end();
    }
    res.set('Set-Cookie', result.cookie);
    return res.status(204).end();
  });

  // ---- everything else under /api/admin: origin + session BEFORE any body/multipart parsing ----
  app.use('/api/admin', auth.requireSameOrigin, auth.requireSession);

  app.post('/api/admin/logout', (req, res) => {
    auth.logout(res);
    res.status(204).end();
  });

  // What the admin UI needs to label itself: the calendar's name, year and time zone.
  app.get('/api/admin/info', (req, res) => {
    res.json({ name: config.name || DEFAULT_TITLE, year: config.year, timezone: config.timezone || DEFAULT_TIME_ZONE });
  });

  const adminPhoto = (p) => ({
    id: p.id,
    isCover: p.isCover,
    url: `/api/admin/photos/${p.id}/full`,
    thumbUrl: `/api/admin/photos/${p.id}/thumb`,
  });

  // ---- days ----
  app.get('/api/admin/days', (req, res) => {
    res.json(db.getDays().map((d) => ({
      n: d.n, title: d.title, status: d.status, photoCount: db.listPhotos(d.n).length,
    })));
  });

  app.get('/api/admin/days/:n', (req, res) => {
    const n = Number(req.params.n);
    const day = db.getDay(n);
    if (!day) return notFound(res);
    res.json({ n, title: day.title, story: day.story, status: day.status, photos: db.listPhotos(n).map(adminPhoto) });
  });

  app.put('/api/admin/days/:n', json, (req, res) => {
    const body = bodyObject(req);
    if (!body) return badRequest(res, 'Expected a JSON object');
    const patch = {};
    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || body.title.length > MAX_TITLE) return badRequest(res, `title must be a string of at most ${MAX_TITLE} characters`);
      patch.title = body.title;
    }
    if (body.story !== undefined) {
      if (typeof body.story !== 'string' || body.story.length > MAX_STORY) return badRequest(res, `story must be a string of at most ${MAX_STORY} characters`);
      patch.story = body.story;
    }
    if (body.status !== undefined) {
      if (!STATUSES.includes(body.status)) return badRequest(res, 'status must be ready, draft or empty');
      patch.status = body.status;
    }
    const n = Number(req.params.n);
    const day = db.updateDay(n, patch);
    res.json({ n, title: day.title, story: day.story, status: day.status });
  });

  // ---- photos ----
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_PHOTOS, fields: 0, parts: MAX_PHOTOS },
  }).array('files', MAX_PHOTOS);

  async function discard(entries) {
    for (const e of entries) {
      try { db.deletePhoto(e.id); } catch (err) { console.error('rollback row failed:', err && err.message); }
      await removeImages(photosDir, e).catch((err) => console.error('rollback files failed:', err && err.message));
    }
  }

  app.post('/api/admin/days/:n/photos', upload, async (req, res) => {
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) return badRequest(res, 'No files uploaded');
    const n = Number(req.params.n);
    if (db.listPhotos(n).length + files.length > MAX_PHOTOS) {
      return badRequest(res, `A day can have at most ${MAX_PHOTOS} photos`);
    }
    const added = []; // { id, file, thumb }
    let pending = null; // written to disk but not yet recorded
    try {
      for (const f of files) {
        pending = await processImage(f.buffer, photosDir);
        const photo = db.addPhoto(n, pending);
        added.push({ id: photo.id, file: pending.file, thumb: pending.thumb });
        pending = null;
      }
    } catch (err) {
      if (pending) await removeImages(photosDir, pending).catch(() => {});
      await discard(added);
      throw err;
    }
    res.status(201).json(added.map((a) => adminPhoto(db.getPhoto(a.id))));
  });

  app.delete('/api/admin/photos/:id', async (req, res) => {
    const photo = db.getPhoto(Number(req.params.id));
    if (!photo) return notFound(res);
    db.deletePhoto(photo.id);
    try {
      await removeImages(photosDir, { file: photo.file, thumb: photo.thumb });
    } catch (err) {
      if (!(err && err.code === 'ENOENT')) console.error('photo file removal failed:', err && (err.code || err.message));
    }
    res.status(204).end();
  });

  app.put('/api/admin/days/:n/photos/order', json, (req, res) => {
    const body = bodyObject(req);
    const ids = body && body.ids;
    if (!Array.isArray(ids) || !ids.every((i) => Number.isInteger(i))) return badRequest(res, 'ids must be an array of photo ids');
    const n = Number(req.params.n);
    try {
      db.reorderPhotos(n, ids);
    } catch {
      return badRequest(res, 'ids must be exactly the photos of this day');
    }
    res.json(db.listPhotos(n).map(adminPhoto));
  });

  app.put('/api/admin/photos/:id/cover', (req, res) => {
    const photo = db.getPhoto(Number(req.params.id));
    if (!photo) return notFound(res);
    db.setCover(photo.id);
    res.json(db.listPhotos(photo.day).map(adminPhoto));
  });

  // Serves bytes for a photo; the file name comes from the DB only.
  function sendPhoto(res, next, photo, variant) {
    res.type('image/webp');
    res.sendFile(photo[VARIANTS[variant]], { root: photosDir, dotfiles: 'deny' }, (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy();
      res.removeHeader('Content-Type');
      if (err.code === 'ENOENT' || err.status === 404) return notFound(res);
      next(err);
    });
  }

  app.get('/api/admin/photos/:id/:variant', (req, res, next) => {
    const photo = db.getPhoto(Number(req.params.id));
    if (!photo) return notFound(res);
    sendPhoto(res, next, photo, req.params.variant); // admin sees locked days too
  });

  // ---- doors ----
  app.get('/api/admin/doors', (req, res) => {
    res.json(db.getDoors());
  });

  app.put('/api/admin/doors/:n', json, (req, res) => {
    const body = bodyObject(req);
    const ok = body && [body.x, body.y].every((v) => isNum(v) && v >= 0 && v <= 100);
    if (!ok) return badRequest(res, 'x and y must be numbers between 0 and 100');
    const n = Number(req.params.n);
    db.setDoor(n, body.x, body.y);
    res.json(db.getDoors().find((d) => d.n === n));
  });

  app.post('/api/admin/doors/reset', (req, res) => {
    db.resetDoors();
    res.json(db.getDoors());
  });

  app.post('/api/admin/doors/shuffle', (req, res) => {
    db.shuffleDoors();
    res.json(db.getDoors());
  });

  // ---- scene: background picture, snow, Santa and the star ----
  const uploadOne = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BACKGROUND_BYTES, files: 1, fields: 0, parts: 1 },
  }).single('file');

  app.get('/scene/:file', backgroundHandler(db, photosDir));

  app.get('/api/admin/scene', (req, res) => {
    res.json(sceneView(db));
  });

  app.put('/api/admin/scene', json, (req, res) => {
    const body = bodyObject(req);
    if (!body) return badRequest(res, 'Send the settings as a JSON object');
    try {
      db.updateScene({ snow: body.snow, santa: body.santa, santaSize: body.santaSize, santaY: body.santaY, star: body.star });
    } catch (err) {
      return badRequest(res, err.message);
    }
    res.json(sceneView(db));
  });

  async function dropOldBackground(old) {
    if (!old) return;
    await removeBackground(photosDir, old).catch((err) => console.error('old background removal failed:', err && (err.code || err.message)));
  }

  app.post('/api/admin/scene/background', uploadOne, async (req, res) => {
    if (!req.file) return badRequest(res, 'No file uploaded');
    const file = await processBackground(req.file.buffer, photosDir);
    let old;
    try {
      old = db.setBackground(file);
    } catch (err) {
      await removeBackground(photosDir, file).catch(() => {});
      throw err;
    }
    await dropOldBackground(old);
    res.status(201).json(sceneView(db));
  });

  app.delete('/api/admin/scene/background', async (req, res) => {
    await dropOldBackground(db.setBackground(null));
    res.json(sceneView(db));
  });

  // ---- preview: public shapes, public gating, evaluated at ?date= ----
  app.use('/api/admin/preview', (req, res, next) => {
    const date = req.query.date;
    if (date === undefined) {
      req.previewAt = now();
      req.previewSuffix = '';
    } else {
      try {
        req.previewAt = parseDateParam(date, config.timezone);
      } catch {
        return badRequest(res, 'date must be a valid YYYY-MM-DD');
      }
      req.previewSuffix = `?date=${encodeURIComponent(date)}`;
    }
    next();
  });

  app.get('/api/admin/preview/calendar', (req, res) => {
    const byDay = new Map(db.getDays().map((d) => [d.n, d]));
    let today = null;
    const doors = db.getDoors().map((d) => {
      const day = byDay.get(d.n);
      const state = dayState(req.previewAt, config.year, d.n, day ? day.status : 'empty', config.timezone);
      if (state === 'today') today = d.n;
      return { n: d.n, x: d.x, y: d.y, state };
    });
    res.json({
      year: config.year,
      name: config.name || DEFAULT_TITLE,
      timezone: config.timezone || DEFAULT_TIME_ZONE,
      today,
      doors,
      scene: sceneView(db),
    });
  });

  app.get('/api/admin/preview/days/:n', (req, res) => {
    const n = Number(req.params.n);
    const day = db.getDay(n);
    if (!day || !visible(dayState(req.previewAt, config.year, n, day.status, config.timezone))) return notFound(res);
    res.json({
      n,
      title: day.title,
      story: day.story,
      photos: db.listPhotos(n).map((p) => ({
        id: p.id,
        url: `/api/admin/preview/photos/${p.id}/full${req.previewSuffix}`,
        thumbUrl: `/api/admin/preview/photos/${p.id}/thumb${req.previewSuffix}`,
        isCover: p.isCover,
      })),
    });
  });

  app.get('/api/admin/preview/photos/:id/:variant', (req, res, next) => {
    const photo = db.getPhoto(Number(req.params.id));
    if (!photo) return notFound(res);
    const day = db.getDay(photo.day);
    if (!day || !visible(dayState(req.previewAt, config.year, photo.day, day.status, config.timezone))) return notFound(res);
    sendPhoto(res, next, photo, req.params.variant);
  });

  // ---- static ----
  const staticOpts = { dotfiles: 'ignore', index: ['index.html'], redirect: false };
  const webRoot = path.join(__dirname, '..', 'web');
  const adminRoot = path.join(webRoot, 'admin');
  const sharedRoot = path.join(webRoot, 'shared');
  // The page lives at /admin/ only; send the obvious entry points there.
  // Express routing is non-strict ('/admin' also matches '/admin/'), so compare the path: no loop.
  app.get(['/', '/admin'], (req, res, next) => (req.path === '/admin/' ? next() : res.redirect(302, '/admin/')));
  if (fs.existsSync(adminRoot)) app.use('/admin', express.static(adminRoot, staticOpts));
  if (fs.existsSync(sharedRoot)) app.use(express.static(sharedRoot, staticOpts));

  app.use((req, res) => notFound(res));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return res.destroy();
    if (err instanceof PhotoError) return res.status(400).json({ error: err.message });
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large' });
      return res.status(400).json({ error: 'Invalid upload' });
    }
    // body-parser errors (malformed JSON, too large, bad charset): fixed generic status, no message.
    if (err && typeof err.type === 'string' && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
      return res.status(err.status === 413 ? 413 : 400).end();
    }
    console.error('admin-app error:', err && err.message);
    return res.status(500).end();
  });

  return app;
}

module.exports = { createAdminApp };
