const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { defaultDoors } = require('../src/layout');

const key = (d) => `${d.x},${d.y}`;

test('fresh db seeds 24 empty days and 24 doors', () => {
  const db = openDb(':memory:');
  const days = db.getDays();
  assert.strictEqual(days.length, 24);
  assert.deepStrictEqual(days.map((d) => d.n), Array.from({ length: 24 }, (_, i) => i + 1));
  for (const d of days) assert.deepStrictEqual(d, { n: d.n, title: '', story: '', status: 'empty' });
  assert.strictEqual(db.getDoors().length, 24);
  assert.deepStrictEqual(db.getDoors().sort((a, b) => a.n - b.n), defaultDoors().sort((a, b) => a.n - b.n));
});

test('updateDay validates status', () => {
  const db = openDb(':memory:');
  assert.throws(() => db.updateDay(1, { status: 'bogus' }));
  const d = db.updateDay(1, { title: 'T', story: 'S', status: 'ready' });
  assert.deepStrictEqual(d, { n: 1, title: 'T', story: 'S', status: 'ready' });
  assert.strictEqual(db.updateDay(1, { title: 'U' }).status, 'ready');
  assert.throws(() => db.updateDay(25, { title: 'x' }));
  assert.throws(() => db.getDay(0));
});

test('photos: first is cover, delete cover promotes next, max 12', () => {
  const db = openDb(':memory:');
  const a = db.addPhoto(3, { file: 'a.jpg', thumb: 'ta.jpg' });
  const b = db.addPhoto(3, { file: 'b.jpg', thumb: 'tb.jpg' });
  const c = db.addPhoto(3, { file: 'c.jpg', thumb: 'tc.jpg' });
  assert.strictEqual(a.isCover, true);
  assert.strictEqual(b.isCover, false);
  assert.deepStrictEqual(db.getPhoto(a.id), a);
  assert.strictEqual(db.getPhoto(9999), undefined);
  db.deletePhoto(a.id);
  const list = db.listPhotos(3);
  assert.deepStrictEqual(list.map((p) => p.id), [b.id, c.id]);
  assert.strictEqual(list[0].isCover, true);
  assert.strictEqual(list[1].isCover, false);
  db.setCover(c.id);
  assert.deepStrictEqual(db.listPhotos(3).map((p) => p.isCover), [false, true]);
  const db2 = openDb(':memory:');
  for (let i = 0; i < 12; i++) db2.addPhoto(1, { file: `${i}.jpg`, thumb: `t${i}.jpg` });
  assert.throws(() => db2.addPhoto(1, { file: 'x.jpg', thumb: 'tx.jpg' }));
  assert.strictEqual(db2.listPhotos(1).length, 12);
});

test('reorderPhotos', () => {
  const db = openDb(':memory:');
  const a = db.addPhoto(1, { file: 'a', thumb: 'ta' });
  const b = db.addPhoto(1, { file: 'b', thumb: 'tb' });
  const o = db.addPhoto(2, { file: 'o', thumb: 'to' });
  assert.throws(() => db.reorderPhotos(1, [a.id, o.id]));
  assert.throws(() => db.reorderPhotos(1, [a.id]));
  assert.throws(() => db.reorderPhotos(1, [a.id, a.id]));
  db.reorderPhotos(1, [b.id, a.id]);
  assert.deepStrictEqual(db.listPhotos(1).map((p) => p.id), [b.id, a.id]);
});

test('setDoor validates and resetDoors restores', () => {
  const db = openDb(':memory:');
  db.setDoor(5, 10, 20);
  const d = db.getDoors().find((x) => x.n === 5);
  assert.deepStrictEqual(d, { n: 5, x: 10, y: 20 });
  assert.throws(() => db.setDoor(5, -1, 20));
  assert.throws(() => db.setDoor(5, 10, 101));
  assert.throws(() => db.setDoor(5, NaN, 20));
  assert.throws(() => db.setDoor(5, 10, Infinity));
  db.resetDoors();
  assert.deepStrictEqual(db.getDoors().sort((a, b) => a.n - b.n), defaultDoors().sort((a, b) => a.n - b.n));
});

test('shuffleDoors keeps positions and numbers but changes pairing', () => {
  const db = openDb(':memory:');
  const before = db.getDoors();
  db.shuffleDoors();
  const after = db.getDoors();
  assert.deepStrictEqual(after.map((d) => d.n).sort((a, b) => a - b), before.map((d) => d.n).sort((a, b) => a - b));
  assert.deepStrictEqual(after.map(key).sort(), before.map(key).sort());
  const pair = (ds) => ds.map((d) => `${d.n}:${key(d)}`).sort().join('|');
  assert.notStrictEqual(pair(after), pair(before));
});
