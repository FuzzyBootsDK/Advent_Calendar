function requireString(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

function intVar(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid environment variable ${name}: expected an integer from ${min} to ${max}`);
  }
  return n;
}

const DEFAULT_TITLE = 'Advent Calendar';
const { DEFAULT_TIME_ZONE } = require('./gating');

// IANA zone name (e.g. America/New_York). Trimmed, then canonicalised by the runtime's own
// resolution (so "america/new_york" becomes "America/New_York"). Only the variable name is
// echoed on failure.
function timeZoneVar(env, name, fallback) {
  const raw = env[name] === undefined ? '' : env[name].trim();
  if (raw === '') return fallback;
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: raw }).resolvedOptions().timeZone;
  } catch {
    throw new Error(`Invalid environment variable ${name}: expected an IANA time zone name such as Europe/Copenhagen`);
  }
}

// Trimmed, 1-60 characters (counted as code points), no control characters: Unicode Cc and Cf
// (which includes bidi overrides and zero-width characters) plus line/paragraph separators.
function titleVar(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = raw.trim();
  const length = [...value].length;
  if (length < 1 || length > 60 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) {
    throw new Error(`Invalid environment variable ${name}: expected 1 to 60 characters without control characters`);
  }
  return value;
}

// Exactly what hashPassword in auth.js produces: 16-byte salt, 64-byte key.
const HASH_SHAPE = /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/i;

function loadConfig(env) {
  const sessionSecret = requireString(env, 'ADVENT_SESSION_SECRET');
  if (sessionSecret.length < 32) {
    throw new Error('Environment variable ADVENT_SESSION_SECRET must be at least 32 characters');
  }
  const adminPasswordHash = requireString(env, 'ADVENT_ADMIN_PASSWORD_HASH');
  if (!HASH_SHAPE.test(adminPasswordHash)) {
    throw new Error(
      'Environment variable ADVENT_ADMIN_PASSWORD_HASH is not a valid scrypt hash (scrypt$<32 hex>$<128 hex>). '
      + 'It contains $ characters, so it must be single-quoted in .env or Compose truncates it.',
    );
  }
  const publicPort = intVar(env, 'ADVENT_PUBLIC_PORT', 8100, 1, 65535);
  const adminPort = intVar(env, 'ADVENT_ADMIN_PORT', 8101, 1, 65535);
  if (publicPort === adminPort) {
    throw new Error('ADVENT_PUBLIC_PORT and ADVENT_ADMIN_PORT must differ');
  }
  return {
    name: titleVar(env, 'ADVENT_TITLE', DEFAULT_TITLE),
    timezone: timeZoneVar(env, 'ADVENT_TIMEZONE', DEFAULT_TIME_ZONE),
    year: intVar(env, 'ADVENT_YEAR', 2026, 1970, 9999),
    publicPort,
    adminPort,
    dataDir: env.ADVENT_DATA_DIR || './data',
    adminPasswordHash,
    sessionSecret,
  };
}

module.exports = { loadConfig, DEFAULT_TITLE };
