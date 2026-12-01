const DEFAULT_TIME_ZONE = 'Europe/Copenhagen';

const formatters = new Map();
function formatterFor(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

function localParts(now, timeZone) {
  const parts = {};
  for (const { type, value } of formatterFor(timeZone).formatToParts(now)) {
    parts[type] = Number(value);
  }
  return parts;
}

// Calendar date in the given IANA time zone at the given instant, independent of the machine's time zone.
function zonedDate(now, timeZone = DEFAULT_TIME_ZONE) {
  const { year, month, day } = localParts(now, timeZone);
  return { year, month, day };
}

const ymd = ({ year, month, day }) => year * 10000 + month * 100 + day;

function dayState(now, year, n, status, timeZone = DEFAULT_TIME_ZONE) {
  if (status !== 'ready') return 'locked';
  const doorDate = ymd({ year, month: 12, day: n });
  const today = ymd(zonedDate(now, timeZone));
  if (today < doorDate) return 'locked';
  // After 24 December nothing is "today" any more; every ready day is simply open.
  return today === doorDate ? 'today' : 'open';
}

// 'YYYY-MM-DD' -> that calendar day at 12:00 in the given time zone. Throws on anything else.
function parseDateParam(s, timeZone = DEFAULT_TIME_ZONE) {
  const match = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  if (!match) throw new Error(`Invalid date "${s}": expected YYYY-MM-DD`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error(`Invalid date "${s}": not a real calendar date`);
  }
  // UTC offsets run from -12:00 to +14:00 in quarter-hour steps; try each and keep the instant
  // whose local time in the zone is exactly 12:00 on that date.
  const noonUtc = Date.UTC(year, month - 1, day, 12);
  for (let offsetMin = -720; offsetMin <= 840; offsetMin += 15) {
    const candidate = new Date(noonUtc - offsetMin * 60000);
    const p = localParts(candidate, timeZone);
    if (p.year === year && p.month === month && p.day === day && p.hour === 12 && p.minute === 0) return candidate;
  }
  throw new Error(`Could not resolve noon for "${s}" in time zone ${timeZone}`);
}

module.exports = { DEFAULT_TIME_ZONE, zonedDate, dayState, parseDateParam };
