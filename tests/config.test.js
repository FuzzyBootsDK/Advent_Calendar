const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');

const SECRET = 'x'.repeat(32);
const SALT = 'ab'.repeat(16);
const KEY = '0f'.repeat(64);
const HASH = ['scrypt', SALT, KEY].join('$');
const base = () => ({
  ADVENT_ADMIN_PASSWORD_HASH: HASH,
  ADVENT_SESSION_SECRET: SECRET,
});

test('applies defaults', () => {
  const c = loadConfig(base());
  assert.equal(c.year, 2026);
  assert.equal(c.publicPort, 8100);
  assert.equal(c.adminPort, 8101);
  assert.equal(c.dataDir, './data');
  assert.equal(c.adminPasswordHash, HASH);
  assert.equal(c.sessionSecret, SECRET);
});

test('reads overrides from env', () => {
  const c = loadConfig({
    ...base(),
    ADVENT_YEAR: '2027',
    ADVENT_PUBLIC_PORT: '9000',
    ADVENT_ADMIN_PORT: '9001',
    ADVENT_DATA_DIR: '/var/advent',
  });
  assert.equal(c.year, 2027);
  assert.equal(c.publicPort, 9000);
  assert.equal(c.adminPort, 9001);
  assert.equal(c.dataDir, '/var/advent');
});

test('missing admin password hash throws naming the variable', () => {
  const env = base();
  delete env.ADVENT_ADMIN_PASSWORD_HASH;
  assert.throws(() => loadConfig(env), /ADVENT_ADMIN_PASSWORD_HASH/);
});

test('missing session secret throws naming the variable', () => {
  const env = base();
  delete env.ADVENT_SESSION_SECRET;
  assert.throws(() => loadConfig(env), /ADVENT_SESSION_SECRET/);
});

test('short session secret throws without echoing the value', () => {
  const env = { ...base(), ADVENT_SESSION_SECRET: 'short-secret' };
  assert.throws(
    () => loadConfig(env),
    (err) => /ADVENT_SESSION_SECRET/.test(err.message) && !err.message.includes('short-secret'),
  );
});

test('non-numeric year or port throws naming the variable', () => {
  assert.throws(() => loadConfig({ ...base(), ADVENT_YEAR: 'abc' }), /ADVENT_YEAR/);
  assert.throws(() => loadConfig({ ...base(), ADVENT_PUBLIC_PORT: '0' }), /ADVENT_PUBLIC_PORT/);
  assert.throws(() => loadConfig({ ...base(), ADVENT_ADMIN_PORT: '70000' }), /ADVENT_ADMIN_PORT/);
});

test('rejects hex, exponent and padded numbers for ports and year', () => {
  for (const bad of ['0x1F', '1e3', ' 8100 ', '8100.0', '+8100', '-1']) {
    assert.throws(() => loadConfig({ ...base(), ADVENT_PUBLIC_PORT: bad }), /ADVENT_PUBLIC_PORT/, bad);
    assert.throws(() => loadConfig({ ...base(), ADVENT_ADMIN_PORT: bad }), /ADVENT_ADMIN_PORT/, bad);
  }
  assert.throws(() => loadConfig({ ...base(), ADVENT_YEAR: '0x7EA' }), /ADVENT_YEAR/);
  assert.throws(() => loadConfig({ ...base(), ADVENT_YEAR: '2e3' }), /ADVENT_YEAR/);
  assert.throws(() => loadConfig({ ...base(), ADVENT_YEAR: ' 2026' }), /ADVENT_YEAR/);
});

test('public and admin ports must differ, naming both variables', () => {
  assert.throws(
    () => loadConfig({ ...base(), ADVENT_PUBLIC_PORT: '9000', ADVENT_ADMIN_PORT: '9000' }),
    (err) => /ADVENT_PUBLIC_PORT/.test(err.message) && /ADVENT_ADMIN_PORT/.test(err.message),
  );
  assert.throws(() => loadConfig({ ...base(), ADVENT_ADMIN_PORT: '8100' }), /ADVENT_PUBLIC_PORT/);
});

test('accepts a real hashPassword output and upper-case hex', async () => {
  const { hashPassword } = require('../src/auth');
  const real = await hashPassword('pw');
  assert.equal(loadConfig({ ...base(), ADVENT_ADMIN_PASSWORD_HASH: real }).adminPasswordHash, real);
  const upper = ['scrypt', SALT.toUpperCase(), KEY.toUpperCase()].join('$');
  assert.equal(loadConfig({ ...base(), ADVENT_ADMIN_PASSWORD_HASH: upper }).adminPasswordHash, upper);
});

test('malformed admin password hash throws naming the variable, hints at quoting, never echoes', () => {
  const bad = [
    ['scrypt', SALT].join('$'), // what Compose leaves after eating the $<letter> segment
    ['scrypt', '', SALT].join('$'),
    'scrypt',
    ['scrypt', SALT.slice(2), KEY].join('$'),
    ['scrypt', SALT, KEY.slice(2)].join('$'),
    ['scrypt', SALT, KEY + '00'].join('$'),
    ['scrypt', 'zz'.repeat(16), KEY].join('$'),
    ['bcrypt', SALT, KEY].join('$'),
    ` ${HASH}`,
    `${HASH}\n`,
  ];
  for (const h of bad) {
    assert.throws(
      () => loadConfig({ ...base(), ADVENT_ADMIN_PASSWORD_HASH: h }),
      (err) => /ADVENT_ADMIN_PASSWORD_HASH/.test(err.message)
        && /single-quoted/.test(err.message)
        && !err.message.includes(SALT),
      JSON.stringify(h),
    );
  }
});

test('timezone and title default', () => {
  const c = loadConfig(base());
  assert.equal(c.timezone, 'Europe/Copenhagen');
  assert.equal(c.name, 'Advent Calendar');
});

test('ADVENT_TIMEZONE accepts IANA names and rejects anything else naming only the variable', () => {
  assert.equal(loadConfig({ ...base(), ADVENT_TIMEZONE: 'America/New_York' }).timezone, 'America/New_York');
  assert.equal(loadConfig({ ...base(), ADVENT_TIMEZONE: 'Pacific/Auckland' }).timezone, 'Pacific/Auckland');
  for (const bad of ['Mars/Olympus', 'not a zone', 'Copenhagen/Europe-secret']) {
    assert.throws(
      () => loadConfig({ ...base(), ADVENT_TIMEZONE: bad }),
      (err) => /ADVENT_TIMEZONE/.test(err.message) && !err.message.includes(bad),
      bad,
    );
  }
});

test('ADVENT_TITLE is trimmed and validated', () => {
  assert.equal(loadConfig({ ...base(), ADVENT_TITLE: '  The Smiths\u2019 Advent  ' }).name, 'The Smiths\u2019 Advent');
  assert.equal(loadConfig({ ...base(), ADVENT_TITLE: 'x'.repeat(60) }).name.length, 60);
  assert.equal(loadConfig({ ...base(), ADVENT_TITLE: '' }).name, 'Advent Calendar');
  for (const bad of ['x'.repeat(61), '   ', 'bad\ntitle', 'bad\u0000title', 'tab\there', 'del\u007fx', 'c1\u0085x']) {
    assert.throws(() => loadConfig({ ...base(), ADVENT_TITLE: bad }), /ADVENT_TITLE/, JSON.stringify(bad));
  }
});

test('ADVENT_TITLE length counts code points, not UTF-16 units', () => {
  const emoji = '\u{1F384}';
  assert.equal([...loadConfig({ ...base(), ADVENT_TITLE: emoji.repeat(60) }).name].length, 60);
  assert.throws(() => loadConfig({ ...base(), ADVENT_TITLE: emoji.repeat(61) }), /ADVENT_TITLE/);
});

test('ADVENT_TITLE rejects Unicode format and bidi control characters', () => {
  for (const bad of ['a\u202eb', 'a\u200bb', 'a\u2066b', 'a\ufeffb', 'a\u00adb']) {
    assert.throws(() => loadConfig({ ...base(), ADVENT_TITLE: bad }), /ADVENT_TITLE/, JSON.stringify(bad));
  }
});

test('ADVENT_TIMEZONE is trimmed and canonicalised', () => {
  assert.equal(loadConfig({ ...base(), ADVENT_TIMEZONE: '  Asia/Tokyo ' }).timezone, 'Asia/Tokyo');
  assert.equal(loadConfig({ ...base(), ADVENT_TIMEZONE: 'america/new_york' }).timezone, 'America/New_York');
  assert.equal(loadConfig({ ...base(), ADVENT_TIMEZONE: 'europe/copenhagen' }).timezone, 'Europe/Copenhagen');
  assert.equal(loadConfig({ ...base(), ADVENT_TIMEZONE: '   ' }).timezone, 'Europe/Copenhagen');
  assert.throws(
    () => loadConfig({ ...base(), ADVENT_TIMEZONE: ' Mars/Olympus ' }),
    (err) => /ADVENT_TIMEZONE/.test(err.message) && !err.message.includes('Mars'),
  );
});
