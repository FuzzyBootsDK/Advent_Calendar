'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { processImage, removeImages, PhotoError } = require('../src/photos');

const NAME_RE = /^[a-f0-9]{32}(-t)?\.webp$/;
let dir;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-test-'));
});
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function solid(width, height, format, extra) {
  let img = sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } },
  });
  if (extra) img = img.withMetadata(extra);
  return img[format]().toBuffer();
}

test('valid PNG yields two webp files within size limits, names only', async () => {
  const res = await processImage(await solid(3000, 2000, 'png'), dir);
  assert.match(res.file, NAME_RE);
  assert.match(res.thumb, NAME_RE);
  assert.ok(res.file.endsWith('.webp') && !res.file.endsWith('-t.webp'));
  assert.ok(res.thumb.endsWith('-t.webp'));
  const big = await sharp(fs.readFileSync(path.join(dir, res.file))).metadata();
  const small = await sharp(fs.readFileSync(path.join(dir, res.thumb))).metadata();
  assert.equal(big.format, 'webp');
  assert.equal(small.format, 'webp');
  assert.equal(Math.max(big.width, big.height), 1600);
  assert.equal(Math.max(small.width, small.height), 320);
});

test('small images are never enlarged for display', async () => {
  const res = await processImage(await solid(100, 50, 'png'), dir);
  const big = await sharp(fs.readFileSync(path.join(dir, res.file))).metadata();
  assert.equal(big.width, 100);
  assert.equal(big.height, 50);
});

test('accepts JPEG and WebP input', async () => {
  for (const fmt of ['jpeg', 'webp']) {
    const res = await processImage(await solid(400, 300, fmt), dir);
    assert.match(res.file, NAME_RE);
  }
});

test('EXIF is stripped and orientation is honoured', async () => {
  const input = await solid(400, 200, 'jpeg', {
    orientation: 6,
    exif: { IFD0: { Copyright: 'secret-owner', ImageDescription: 'gps-home' } },
  });
  assert.ok((await sharp(input).metadata()).exif, 'fixture has EXIF');
  const res = await processImage(input, dir);
  const out = await sharp(fs.readFileSync(path.join(dir, res.file))).metadata();
  assert.equal(out.exif, undefined);
  assert.equal(out.orientation, undefined);
  // orientation 6 rotates 400x200 into 200x400
  assert.equal(out.width, 200);
  assert.equal(out.height, 400);
  const raw = fs.readFileSync(path.join(dir, res.file)).toString('latin1');
  assert.ok(!raw.includes('secret-owner'));
  const t = await sharp(fs.readFileSync(path.join(dir, res.thumb))).metadata();
  assert.equal(t.exif, undefined);
});

test('text buffer is rejected', async () => {
  await assert.rejects(processImage(Buffer.from('definitely not an image.jpg'), dir), PhotoError);
});

test('empty and non-buffer input are rejected', async () => {
  await assert.rejects(processImage(Buffer.alloc(0), dir), PhotoError);
  await assert.rejects(processImage(null, dir), PhotoError);
});

test('SVG is rejected', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
  await assert.rejects(processImage(svg, dir), PhotoError);
});

test('GIF and TIFF are rejected', async () => {
  const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).gif().toBuffer();
  const tiff = await solid(10, 10, 'tiff');
  await assert.rejects(processImage(gif, dir), PhotoError);
  await assert.rejects(processImage(tiff, dir), PhotoError);
});

test('10000x10000 PNG is rejected quickly with PhotoError', async () => {
  const big = await sharp({
    create: { width: 10000, height: 10000, channels: 3, background: '#000' },
    limitInputPixels: false,
  }).png({ compressionLevel: 9 }).toBuffer();
  const start = Date.now();
  await assert.rejects(processImage(big, dir), PhotoError);
  assert.ok(Date.now() - start < 5000, 'should fail fast');
});

test('failed uploads leave nothing behind', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-empty-'));
  try {
    await assert.rejects(processImage(Buffer.from('nope'), d), PhotoError);
    assert.deepEqual(fs.readdirSync(d), []);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('first file is cleaned up if writing the second fails', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-fail-'));
  const origWrite = fs.promises.writeFile;
  let calls = 0;
  fs.promises.writeFile = async (...args) => {
    calls += 1;
    if (calls === 2) throw new Error('disk full');
    return origWrite.apply(fs.promises, args);
  };
  try {
    await assert.rejects(processImage(await solid(300, 300, 'png'), d), /disk full/);
    assert.deepEqual(fs.readdirSync(d), []);
  } finally {
    fs.promises.writeFile = origWrite;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('names are random across calls', async () => {
  const buf = await solid(50, 50, 'png');
  const a = await processImage(buf, dir);
  const b = await processImage(buf, dir);
  assert.notEqual(a.file, b.file);
});

test('removeImages deletes both files and tolerates missing ones', async () => {
  const res = await processImage(await solid(60, 60, 'png'), dir);
  await removeImages(dir, res);
  assert.ok(!fs.existsSync(path.join(dir, res.file)));
  assert.ok(!fs.existsSync(path.join(dir, res.thumb)));
  await removeImages(dir, res);
});

test('removeImages refuses names that are not generated names', async () => {
  const outside = path.join(path.dirname(dir), 'victim-' + path.basename(dir) + '.webp');
  fs.writeFileSync(outside, 'x');
  try {
    const good = 'a'.repeat(32);
    const bad = [
      '../' + path.basename(outside),
      '..\\' + path.basename(outside),
      path.basename(dir) + '/../x.webp',
      outside,
      good + '.png',
      good + '-t.webp/',
      'A'.repeat(32) + '.webp',
      'abc.webp',
      '',
      undefined,
      null,
      42,
    ];
    for (const name of bad) {
      await assert.rejects(removeImages(dir, { file: name, thumb: good + '-t.webp' }), PhotoError, String(name));
      await assert.rejects(removeImages(dir, { file: good + '.webp', thumb: name }), PhotoError, String(name));
    }
    assert.ok(fs.existsSync(outside));
  } finally {
    fs.rmSync(outside, { force: true });
  }
});
