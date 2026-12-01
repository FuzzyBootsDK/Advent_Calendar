'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./config');
const { openDb } = require('./db');
const { createPublicApp } = require('./public-app');
const { createAdminApp } = require('./admin-app');

function listen(app, port, host) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
    // Keep-alive sockets would otherwise hold close() open.
    if (server.closeAllConnections) server.closeAllConnections();
  });
}

async function startServers(config, opts = {}) {
  const now = opts.now || (() => new Date());
  const host = opts.host || '0.0.0.0';
  const photosDir = path.join(config.dataDir, 'photos');
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(photosDir, { recursive: true });

  const db = openDb(path.join(config.dataDir, 'advent.db'));
  const publicApp = createPublicApp({ db, config, now, photosDir });
  const adminApp = createAdminApp({ db, config, now, photosDir, trustProxyHops: 1 });

  let publicServer;
  let adminServer;
  try {
    publicServer = await listen(publicApp, config.publicPort, host);
    adminServer = await listen(adminApp, config.adminPort, host);
  } catch (err) {
    if (publicServer) await closeServer(publicServer);
    db.close();
    throw err;
  }

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await Promise.all([closeServer(publicServer), closeServer(adminServer)]);
    db.close();
  }
  return { publicServer, adminServer, close };
}

async function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  let servers;
  try {
    servers = await startServers(config);
  } catch (err) {
    console.error(`Failed to start: ${err.code ? `${err.code} ` : ''}${err.message}`);
    process.exit(1);
  }
  console.log(`public listener on port ${servers.publicServer.address().port}`);
  console.log(`admin listener on port ${servers.adminServer.address().port}`);

  const shutdown = () => {
    servers.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (require.main === module) main();

module.exports = { startServers };
