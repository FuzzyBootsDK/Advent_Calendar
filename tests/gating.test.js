const test = require('node:test');
const assert = require('node:assert/strict');
const { zonedDate, dayState, parseDateParam } = require('../src/gating');

const at = (iso) => new Date(iso);

test('door 1 opens at 00:00 Copenhagen on 1 December (23:00 UTC the day before)', () => {
  assert.equal(dayState(at('2026-11-30T22:59:59Z'), 2026, 1, 'ready'), 'locked');
  assert.equal(dayState(at('2026-11-30T23:00:00Z'), 2026, 1, 'ready'), 'today');
});

test('a ready day is today on its date and open afterwards', () => {
  assert.equal(dayState(at('2026-12-05T12:00:00Z'), 2026, 5, 'ready'), 'today');
  assert.equal(dayState(at('2026-12-06T12:00:00Z'), 2026, 5, 'ready'), 'open');
  assert.equal(dayState(at('2026-12-04T12:00:00Z'), 2026, 5, 'ready'), 'locked');
});

test('draft and empty days are always locked', () => {
  assert.equal(dayState(at('2026-12-06T12:00:00Z'), 2026, 5, 'draft'), 'locked');
  assert.equal(dayState(at('2026-12-06T12:00:00Z'), 2026, 5, 'empty'), 'locked');
  assert.equal(dayState(at('2026-12-05T12:00:00Z'), 2026, 5, 'draft'), 'locked');
});

test('after 24 December every ready day is open and none is today', () => {
  for (const iso of ['2026-12-25T12:00:00Z', '2027-01-03T12:00:00Z']) {
    for (let n = 1; n <= 24; n++) {
      assert.equal(dayState(at(iso), 2026, n, 'ready'), 'open');
    }
    assert.equal(dayState(at(iso), 2026, 24, 'draft'), 'locked');
    assert.equal(dayState(at(iso), 2026, 24, 'empty'), 'locked');
  }
});

test('nothing is open before December of the calendar year', () => {
  assert.equal(dayState(at('2026-06-01T12:00:00Z'), 2026, 1, 'ready'), 'locked');
  assert.equal(dayState(at('2025-12-24T12:00:00Z'), 2026, 1, 'ready'), 'locked');
});

test('zonedDate defaults to the Copenhagen calendar date, not UTC', () => {
  assert.deepEqual(zonedDate(at('2026-11-30T23:00:00Z')), { year: 2026, month: 12, day: 1 });
  assert.deepEqual(zonedDate(at('2026-11-30T22:59:59Z')), { year: 2026, month: 11, day: 30 });
  assert.deepEqual(zonedDate(at('2026-07-01T22:30:00Z')), { year: 2026, month: 7, day: 2 });
});

test('parseDateParam returns the day at 12:00 Copenhagen', () => {
  const d = parseDateParam('2026-12-14');
  assert.equal(d.toISOString(), '2026-12-14T11:00:00.000Z');
  assert.deepEqual(zonedDate(d), { year: 2026, month: 12, day: 14 });
  assert.equal(parseDateParam('2026-07-14').toISOString(), '2026-07-14T10:00:00.000Z');
});

test('parseDateParam throws on anything that is not a real YYYY-MM-DD date', () => {
  for (const bad of ['14/12', '', '2026-13-40', '2026-02-30', '2026-12-1', ' 2026-12-14', undefined, null, 20261214]) {
    assert.throws(() => parseDateParam(bad), Error, `expected throw for ${String(bad)}`);
  }
});

// ---- configurable time zone ----

test('zonedDate follows the given time zone', () => {
  assert.deepEqual(zonedDate(at('2026-12-01T04:59:59Z'), 'America/New_York'), { year: 2026, month: 11, day: 30 });
  assert.deepEqual(zonedDate(at('2026-12-01T05:00:00Z'), 'America/New_York'), { year: 2026, month: 12, day: 1 });
  assert.deepEqual(zonedDate(at('2026-12-01T05:00:00Z'), 'UTC'), { year: 2026, month: 12, day: 1 });
});

const OPENINGS = [
  ['America/New_York', '2026-12-01T04:59:59Z', '2026-12-01T05:00:00Z'],
  ['Asia/Tokyo', '2026-11-30T14:59:59Z', '2026-11-30T15:00:00Z'],
  ['Pacific/Auckland', '2026-11-30T10:59:59Z', '2026-11-30T11:00:00Z'], // NZDT, +13
  ['Europe/Copenhagen', '2026-11-30T22:59:59Z', '2026-11-30T23:00:00Z'],
];
for (const [zone, before, after] of OPENINGS) {
  test(`door 1 opens at local midnight in ${zone}`, () => {
    assert.equal(dayState(at(before), 2026, 1, 'ready', zone), 'locked');
    assert.equal(dayState(at(after), 2026, 1, 'ready', zone), 'today');
    // and the next door opens exactly 24 hours later
    assert.equal(dayState(at(after), 2026, 2, 'ready', zone), 'locked');
    assert.equal(dayState(new Date(at(after).getTime() + 86400000), 2026, 2, 'ready', zone), 'today');
  });
}

test('the same instant is a different day in different zones', () => {
  const now = at('2026-12-05T20:00:00Z');
  assert.equal(dayState(now, 2026, 5, 'ready', 'America/New_York'), 'today');
  assert.equal(dayState(now, 2026, 5, 'ready', 'Asia/Tokyo'), 'open');
  assert.equal(dayState(now, 2026, 6, 'ready', 'Asia/Tokyo'), 'today');
});

test('parseDateParam returns local noon in the given zone', () => {
  assert.equal(parseDateParam('2026-12-14', 'America/New_York').toISOString(), '2026-12-14T17:00:00.000Z');
  assert.equal(parseDateParam('2026-12-14', 'Asia/Tokyo').toISOString(), '2026-12-14T03:00:00.000Z');
  assert.equal(parseDateParam('2026-12-14', 'Pacific/Auckland').toISOString(), '2026-12-13T23:00:00.000Z');
  assert.equal(parseDateParam('2026-12-14', 'Asia/Kolkata').toISOString(), '2026-12-14T06:30:00.000Z');
  assert.equal(parseDateParam('2026-12-14', 'Pacific/Kiritimati').toISOString(), '2026-12-13T22:00:00.000Z');
  assert.equal(parseDateParam('2026-12-14', 'Pacific/Pago_Pago').toISOString(), '2026-12-14T23:00:00.000Z');
  for (const zone of ['America/New_York', 'Asia/Tokyo', 'Pacific/Auckland']) {
    assert.deepEqual(zonedDate(parseDateParam('2026-12-14', zone), zone), { year: 2026, month: 12, day: 14 });
    assert.equal(dayState(parseDateParam('2026-12-14', zone), 2026, 14, 'ready', zone), 'today');
  }
});
