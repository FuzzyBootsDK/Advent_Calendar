#!/usr/bin/env node
'use strict';
// DEV ONLY: serves the public calendar on :8100 with throwaway sample data so a human
// can look at the page. Uses a temp dir and an in-memory DB; never touches ./data.
// DEV_NOW (ISO timestamp) overrides the fixed clock of 2026-12-05T12:00:00Z.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { openDb } = require('../src/db');
const { processImage } = require('../src/photos');
const { createPublicApp } = require('../src/public-app');

(async () => {
  const photosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'advent-dev-'));
  const db = openDb(':memory:');
  const colours = ['#E03E57', '#F8B323', '#14614A', '#123A6E'];
  for (let n = 1; n <= 6; n++) {
    db.updateDay(n, {
      title: `Sample door ${n}`,
      story: `First paragraph of the story for day ${n}.\n\nSecond paragraph, with\na single line break.`,
      status: 'ready',
    });
    for (let i = 0; i < (n % 3) + 1; i++) {
      const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: colours[(n + i) % 4] } }).png().toBuffer();
      db.addPhoto(n, await processImage(png, photosDir));
    }
  }
  const now = new Date(process.env.DEV_NOW || '2026-12-05T12:00:00Z');
  const app = createPublicApp({ db, config: { year: 2026 }, now: () => now, photosDir });
  app.listen(8100, '127.0.0.1', () => console.log(`Dev calendar at http://127.0.0.1:8100/ (clock ${now.toISOString()})`));
})();
