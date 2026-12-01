const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { startServers } = require('../src/server');
const { hashPassword } = require('../src/auth');

const GOOD_HASH = ['scrypt', 'ab'.repeat(16), '0f'.repeat(64)].join('$');
const SERVER_JS = path.join(__dirname, '..', 'src', 'server.js');

async function makeConfig() {
  const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'advent-server-')), 'nested', 'data');
  return {
    year: 2026,
    publicPort: 0,
    adminPort: 0,
    dataDir,
    adminPasswordHash: await hashPassword('test-password'),
    sessionSecret: 'x'.repeat(40),
  };
}

const get = (port, p) => fetch(`http://127.0.0.1:${port}${p}`, { redirect: 'manual' });

function canConnect(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
  });
}

test('startServers serves both listeners and creates the data layout', async () => {
  const config = await makeConfig();
  const s = await startServers(config, { host: '127.0.0.1' });
  try {
    const pub = s.publicServer.address().port;
    const adm = s.adminServer.address().port;
    assert.notEqual(pub, 0);
    assert.notEqual(adm, 0);
    assert.notEqual(pub, adm);

    assert.equal((await get(pub, '/healthz')).status, 200);
    assert.equal((await get(adm, '/healthz')).status, 200);
    assert.equal((await get(pub, '/api/admin/days')).status, 404);
    assert.equal((await get(pub, '/admin/')).status, 404);
    assert.equal((await get(adm, '/api/admin/days')).status, 401);

    assert.ok(fs.statSync(path.join(config.dataDir, 'photos')).isDirectory());
    assert.ok(fs.statSync(path.join(config.dataDir, 'advent.db')).isFile());
  } finally {
    await s.close();
  }
});

test('close() releases both ports', async () => {
  const s = await startServers(await makeConfig(), { host: '127.0.0.1' });
  const pub = s.publicServer.address().port;
  const adm = s.adminServer.address().port;
  assert.equal(await canConnect(pub), true);
  await s.close();
  assert.equal(await canConnect(pub), false);
  assert.equal(await canConnect(adm), false);
});

test('startServers rejects when a port is already in use', async () => {
  const blocker = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const config = await makeConfig();
  config.publicPort = blocker.address().port;
  try {
    await assert.rejects(startServers(config, { host: '127.0.0.1' }), /EADDRINUSE/);
  } finally {
    blocker.close();
  }
});

function runServer(env) {
  return spawnSync(process.execPath, [SERVER_JS], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
    timeout: 15000,
  });
}

test('running server.js with a missing session secret exits 1 naming the variable, no stack', () => {
  const r = runServer({ ADVENT_ADMIN_PASSWORD_HASH: GOOD_HASH });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ADVENT_SESSION_SECRET/);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
});

test('running server.js with equal ports exits 1 naming both variables', () => {
  const r = runServer({
    ADVENT_ADMIN_PASSWORD_HASH: GOOD_HASH,
    ADVENT_SESSION_SECRET: 'x'.repeat(40),
    ADVENT_PUBLIC_PORT: '18555',
    ADVENT_ADMIN_PORT: '18555',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ADVENT_PUBLIC_PORT/);
  assert.match(r.stderr, /ADVENT_ADMIN_PORT/);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
});

test('running server.js with a truncated password hash exits 1 naming the variable', () => {
  const r = runServer({
    ADVENT_ADMIN_PASSWORD_HASH: ['scrypt', 'ab'.repeat(16)].join('$'),
    ADVENT_SESSION_SECRET: 'x'.repeat(40),
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ADVENT_ADMIN_PASSWORD_HASH/);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
});
