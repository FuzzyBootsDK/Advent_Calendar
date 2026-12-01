const Database = require('better-sqlite3');
const { defaultDoors } = require('./layout');

const STATUSES = ['ready', 'draft', 'empty'];
const MAX_PHOTOS = 12;

function checkDay(n) {
  if (!Number.isInteger(n) || n < 1 || n > 24) throw new Error('Invalid day: ' + n);
}

function openDb(path) {
  const raw = new Database(path);
  raw.pragma('journal_mode = WAL'); // ignored (returns "memory") for :memory:
  raw.pragma('foreign_keys = ON');
  raw.exec(`
    CREATE TABLE IF NOT EXISTS days (
      n INTEGER PRIMARY KEY CHECK (n BETWEEN 1 AND 24),
      title TEXT NOT NULL DEFAULT '',
      story TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'empty' CHECK (status IN ('ready','draft','empty'))
    );
    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day INTEGER NOT NULL REFERENCES days(n) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      is_cover INTEGER NOT NULL DEFAULT 0,
      file TEXT NOT NULL,
      thumb TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS photos_day ON photos(day, position);
    CREATE TABLE IF NOT EXISTS doors (
      n INTEGER PRIMARY KEY CHECK (n BETWEEN 1 AND 24),
      x REAL NOT NULL,
      y REAL NOT NULL
    );
  `);

  const insDay = raw.prepare('INSERT OR IGNORE INTO days (n) VALUES (?)');
  const insDoor = raw.prepare('INSERT OR IGNORE INTO doors (n, x, y) VALUES (?, ?, ?)');
  raw.transaction(() => {
    for (let n = 1; n <= 24; n++) insDay.run(n);
    for (const d of defaultDoors()) insDoor.run(d.n, d.x, d.y);
  })();

  const q = {
    days: raw.prepare('SELECT n, title, story, status FROM days ORDER BY n'),
    day: raw.prepare('SELECT n, title, story, status FROM days WHERE n = ?'),
    setDay: raw.prepare('UPDATE days SET title = ?, story = ?, status = ? WHERE n = ?'),
    photos: raw.prepare('SELECT id, day, position, is_cover, file, thumb FROM photos WHERE day = ? ORDER BY position, id'),
    photo: raw.prepare('SELECT id, day, position, is_cover, file, thumb FROM photos WHERE id = ?'),
    count: raw.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(position), -1) AS m FROM photos WHERE day = ?'),
    insPhoto: raw.prepare('INSERT INTO photos (day, position, is_cover, file, thumb) VALUES (?, ?, ?, ?, ?)'),
    delPhoto: raw.prepare('DELETE FROM photos WHERE id = ?'),
    setPos: raw.prepare('UPDATE photos SET position = ? WHERE id = ?'),
    clearCover: raw.prepare('UPDATE photos SET is_cover = 0 WHERE day = ?'),
    setCover: raw.prepare('UPDATE photos SET is_cover = 1 WHERE id = ?'),
    doors: raw.prepare('SELECT n, x, y FROM doors ORDER BY n'),
    setDoor: raw.prepare('UPDATE doors SET x = ?, y = ? WHERE n = ?'),
  };

  const toDay = (r) => ({ n: r.n, title: r.title, story: r.story, status: r.status });
  const toPhoto = (r) => ({ id: r.id, day: r.day, position: r.position, isCover: r.is_cover === 1, file: r.file, thumb: r.thumb });
  const toDoor = (r) => ({ n: r.n, x: r.x, y: r.y });

  function getDay(n) {
    checkDay(n);
    return toDay(q.day.get(n));
  }

  return {
    getDays() {
      return q.days.all().map(toDay);
    },
    getDay,
    updateDay(n, patch = {}) {
      const cur = getDay(n);
      const next = {
        title: patch.title !== undefined ? patch.title : cur.title,
        story: patch.story !== undefined ? patch.story : cur.story,
        status: patch.status !== undefined ? patch.status : cur.status,
      };
      if (typeof next.title !== 'string' || typeof next.story !== 'string') throw new Error('title and story must be strings');
      if (!STATUSES.includes(next.status)) throw new Error('Invalid status: ' + next.status);
      q.setDay.run(next.title, next.story, next.status, n);
      return getDay(n);
    },
    listPhotos(day) {
      checkDay(day);
      return q.photos.all(day).map(toPhoto);
    },
    getPhoto(id) {
      const r = q.photo.get(id);
      return r ? toPhoto(r) : undefined;
    },
    addPhoto(day, { file, thumb } = {}) {
      checkDay(day);
      if (typeof file !== 'string' || typeof thumb !== 'string' || !file || !thumb) throw new Error('file and thumb are required');
      return raw.transaction(() => {
        const { c, m } = q.count.get(day);
        if (c >= MAX_PHOTOS) throw new Error('Day ' + day + ' already has ' + MAX_PHOTOS + ' photos');
        const info = q.insPhoto.run(day, m + 1, c === 0 ? 1 : 0, file, thumb);
        return toPhoto(q.photo.get(Number(info.lastInsertRowid)));
      })();
    },
    deletePhoto(id) {
      raw.transaction(() => {
        const p = q.photo.get(id);
        if (!p) return;
        q.delPhoto.run(id);
        if (p.is_cover === 1) {
          const rest = q.photos.all(p.day);
          if (rest.length) q.setCover.run(rest[0].id);
        }
      })();
    },
    reorderPhotos(day, ids) {
      checkDay(day);
      raw.transaction(() => {
        const current = q.photos.all(day).map((r) => r.id);
        const ok = Array.isArray(ids) && ids.length === current.length &&
          new Set(ids).size === ids.length && ids.every((i) => current.includes(i));
        if (!ok) throw new Error('ids must be exactly the photos of day ' + day);
        ids.forEach((id, i) => q.setPos.run(i, id));
      })();
    },
    setCover(id) {
      raw.transaction(() => {
        const p = q.photo.get(id);
        if (!p) throw new Error('No such photo: ' + id);
        q.clearCover.run(p.day);
        q.setCover.run(id);
      })();
    },
    getDoors() {
      return q.doors.all().map(toDoor);
    },
    setDoor(n, x, y) {
      if (!Number.isInteger(n) || n < 1 || n > 24) throw new Error('Invalid door: ' + n);
      for (const v of [x, y]) {
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
          throw new Error('x and y must be numbers between 0 and 100');
        }
      }
      q.setDoor.run(x, y, n);
    },
    resetDoors() {
      raw.transaction(() => {
        for (const d of defaultDoors()) q.setDoor.run(d.x, d.y, d.n);
      })();
    },
    shuffleDoors() {
      raw.transaction(() => {
        const doors = q.doors.all();
        const positions = doors.map((d) => ({ x: d.x, y: d.y }));
        const sig = (arr) => arr.map((p) => p.x + ',' + p.y).join('|');
        const original = sig(positions);
        let shuffled = null;
        for (let attempt = 0; attempt < 20 && !shuffled; attempt++) {
          const s = positions.slice();
          for (let i = s.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [s[i], s[j]] = [s[j], s[i]];
          }
          if (sig(s) !== original) shuffled = s;
        }
        if (!shuffled) shuffled = positions.slice(1).concat(positions[0]);
        doors.forEach((d, i) => q.setDoor.run(shuffled[i].x, shuffled[i].y, d.n));
      })();
    },
    close() {
      raw.close();
    },
  };
}

module.exports = { openDb };
