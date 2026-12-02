'use strict';

const { BACKGROUND_NAME_RE } = require('./photos');

// The scene settings as the pages see them: the background is a URL, not a file name.
function sceneView(db) {
  const s = db.getScene();
  return { ...s, background: s.background ? `/scene/${s.background}` : null };
}

// GET /scene/:file serves the current background only. The name is content-addressed (a
// random id per upload), so it can be cached for good; a new upload gets a new name.
function backgroundHandler(db, photosDir) {
  return (req, res, next) => {
    const file = req.params.file;
    if (!BACKGROUND_NAME_RE.test(file) || db.getScene().background !== file) return res.status(404).end();
    res.type('image/webp');
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(file, { root: photosDir, dotfiles: 'deny' }, (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy();
      res.removeHeader('Content-Type');
      res.removeHeader('Cache-Control');
      if (err.code === 'ENOENT' || err.status === 404) return res.status(404).end();
      next(err);
    });
  };
}

module.exports = { sceneView, backgroundHandler };
