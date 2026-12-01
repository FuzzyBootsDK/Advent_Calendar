#!/usr/bin/env node
'use strict';
// DEV ONLY: serves the admin on 127.0.0.1:8101 with throwaway sample data so a human can
// click through it. In-memory DB and a temp photo dir; never touches ./data.
// The password below is a public, fake dev value. DEV_NOW overrides the fixed clock
// of 2026-12-05T12:00:00Z.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { openDb } = require('../src/db');
const { hashPassword } = require('../src/auth');
const { processImage } = require('../src/photos');
const { createAdminApp } = require('../src/admin-app');

const PASSWORD = 'dev-password-not-secret';

(async () => {
  const photosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'advent-dev-admin-'));
  const db = openDb(':memory:');
  const colours = ['#E03E57', '#F8B323', '#14614A', '#123A6E'];
  for (let n = 1; n <= 9; n++) {
    db.updateDay(n, {
      title: `Sample door ${n}`,
      story: `First paragraph for day ${n}.\n\nSecond paragraph.`,
      status: n <= 5 ? 'ready' : 'draft',
    });
    for (let i = 0; i < (n % 3) + 1; i++) {
      const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: colours[(n + i) % 4] } }).png().toBuffer();
      db.addPhoto(n, await processImage(png, photosDir));
    }
  }
  const config = {
    year: 2026,
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    adminPasswordHash: await hashPassword(PASSWORD),
  };
  const now = new Date(process.env.DEV_NOW || '2026-12-05T12:00:00Z');
  const app = createAdminApp({ db, config, now: () => now, photosDir });
  app.listen(8101, '127.0.0.1', () => {
    console.log(`Dev admin at http://127.0.0.1:8101/admin/ (clock ${now.toISOString()})`);
    console.log(`Dev password: ${PASSWORD}`);
  });
})();
