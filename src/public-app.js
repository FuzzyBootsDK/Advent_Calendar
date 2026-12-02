const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { dayState, DEFAULT_TIME_ZONE } = require('./gating');
const { sceneView, backgroundHandler } = require('./scene');
const { DEFAULT_TITLE } = require('./config');

const DAY_RE = /^(?:[1-9]|1\d|2[0-4])$/;
const ID_RE = /^[1-9]\d{0,9}$/;
const VARIANTS = { full: 'file', thumb: 'thumb' };

const DEFAULT_WEB_DIRS = ['public', 'shared'].map((d) => path.join(__dirname, '..', 'web', d));

// True for anything that must never come out of the static directories: admin paths
// (case-insensitive, percent-decoded, backslash and Windows trailing-dot tolerant),
// and anything API-like.
function isBlockedStaticPath(rawPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return true;
  }
  const segments = decoded
    .toLowerCase()
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.replace(/[. ]+$/, ''))
    .filter(Boolean);
  return ['admin', 'api', 'photos'].includes(segments[0]);
}

function createPublicApp({ db, config, now, photosDir, webDirs = DEFAULT_WEB_DIRS }) {
  const app = express();
  app.disable('x-powered-by');

  const visible = (state) => state === 'open' || state === 'today';
  const notFound = (res) => res.status(404).end();

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(['/api', '/photos'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/healthz', (req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/calendar', (req, res) => {
    const at = now();
    const byDay = new Map(db.getDays().map((d) => [d.n, d]));
    let today = null;
    const doors = db.getDoors().map((d) => {
      const day = byDay.get(d.n);
      const state = dayState(at, config.year, d.n, day ? day.status : 'empty', config.timezone);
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

  app.get('/scene/:file', backgroundHandler(db, photosDir));

  app.get('/api/days/:n', (req, res) => {
    if (!DAY_RE.test(req.params.n)) return notFound(res);
    const n = Number(req.params.n);
    const day = db.getDay(n);
    if (!day || !visible(dayState(now(), config.year, n, day.status, config.timezone))) return notFound(res);
    res.json({
      n,
      title: day.title,
      story: day.story,
      photos: db.listPhotos(n).map((p) => ({
        id: p.id,
        url: `/photos/${p.id}/full`,
        thumbUrl: `/photos/${p.id}/thumb`,
        isCover: p.isCover,
      })),
    });
  });

  app.get('/photos/:id/:variant', (req, res, next) => {
    const { id, variant } = req.params;
    if (!ID_RE.test(id) || !Object.prototype.hasOwnProperty.call(VARIANTS, variant)) return notFound(res);
    const photo = db.getPhoto(Number(id));
    if (!photo) return notFound(res);
    const day = db.getDay(photo.day);
    if (!day || !visible(dayState(now(), config.year, photo.day, day.status, config.timezone))) return notFound(res);
    const name = photo[VARIANTS[variant]];
    res.type('image/webp');
    res.sendFile(name, { root: photosDir, dotfiles: 'deny' }, (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy();
      res.removeHeader('Content-Type');
      if (err.code === 'ENOENT' || err.status === 404) return notFound(res);
      next(err);
    });
  });

  // Never serve anything admin-related or API-like from the static directories.
  const staticOpts = { dotfiles: 'ignore', index: ['index.html'], redirect: false };
  app.use((req, res, next) => (isBlockedStaticPath(req.path) ? notFound(res) : next()));
  for (const root of webDirs) {
    if (fs.existsSync(root)) app.use(express.static(root, staticOpts));
  }

  app.use((req, res) => notFound(res));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return res.destroy();
    res.status(500).end();
  });

  return app;
}

module.exports = { createPublicApp };
