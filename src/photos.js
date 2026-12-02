'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const MAX_INPUT_PIXELS = 40_000_000;
const DISPLAY_EDGE = 1600;
const THUMB_EDGE = 320;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);
const NAME_RE = /^[a-f0-9]{32}(-t)?\.webp$/;

class PhotoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PhotoError';
  }
}

function render(buffer, edge) {
  // rotate() applies EXIF orientation; without withMetadata() all metadata is dropped.
  return sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
}

async function processImage(buffer, dir) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new PhotoError('No image data');
  }

  let display;
  let thumb;
  try {
    const meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (!ALLOWED_FORMATS.has(meta.format)) {
      throw new PhotoError('Unsupported image type');
    }
    // metadata() only reads the header, so enforce the pixel limit explicitly.
    if (!meta.width || !meta.height || meta.width * meta.height > MAX_INPUT_PIXELS) {
      throw new PhotoError('Image dimensions too large');
    }
    display = await render(buffer, DISPLAY_EDGE);
    thumb = await render(buffer, THUMB_EDGE);
  } catch (err) {
    if (err instanceof PhotoError) throw err;
    throw new PhotoError('Could not read image');
  }

  const id = crypto.randomBytes(16).toString('hex');
  const file = `${id}.webp`;
  const thumbName = `${id}-t.webp`;
  const filePath = path.join(dir, file);
  const thumbPath = path.join(dir, thumbName);

  await fs.promises.writeFile(filePath, display, { flag: 'wx' });
  try {
    await fs.promises.writeFile(thumbPath, thumb, { flag: 'wx' });
  } catch (err) {
    await fs.promises.rm(filePath, { force: true }).catch(() => {});
    await fs.promises.rm(thumbPath, { force: true }).catch(() => {});
    throw err;
  }
  return { file, thumb: thumbName };
}

// The scene background is cropped to the calendar's 16:10 shape. 2160x1350 is 1.5x the
// 1440x900 frame, which keeps it sharp on high-density screens without a large download.
const BACKGROUND_W = 2160;
const BACKGROUND_H = 1350;

async function processBackground(buffer, dir) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new PhotoError('No image data');
  let out;
  try {
    const meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (!ALLOWED_FORMATS.has(meta.format)) throw new PhotoError('Unsupported image type');
    if (!meta.width || !meta.height || meta.width * meta.height > MAX_INPUT_PIXELS) {
      throw new PhotoError('Image dimensions too large');
    }
    out = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width: BACKGROUND_W, height: BACKGROUND_H, fit: 'cover', position: 'centre' })
      .webp({ quality: 80 })
      .toBuffer();
  } catch (err) {
    if (err instanceof PhotoError) throw err;
    throw new PhotoError('Could not read image');
  }
  const file = `${crypto.randomBytes(16).toString('hex')}.webp`;
  await fs.promises.writeFile(path.join(dir, file), out, { flag: 'wx' });
  return file;
}

async function removeBackground(dir, file) {
  if (typeof file !== 'string' || !NAME_RE.test(file) || file.endsWith('-t.webp')) {
    throw new PhotoError('Invalid image name');
  }
  await fs.promises.rm(path.join(dir, file), { force: true });
}

async function removeImages(dir, { file, thumb } = {}) {
  for (const name of [file, thumb]) {
    if (typeof name !== 'string' || !NAME_RE.test(name)) {
      throw new PhotoError('Invalid image name');
    }
  }
  for (const name of [file, thumb]) {
    await fs.promises.rm(path.join(dir, name), { force: true });
  }
}

module.exports = { processImage, removeImages, processBackground, removeBackground, PhotoError, BACKGROUND_NAME_RE: /^[a-f0-9]{32}.webp$/ };
