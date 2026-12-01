const test = require('node:test');
const assert = require('node:assert');
const { defaultDoors } = require('../src/layout');

test('defaultDoors has 24 unique numbers within 0-100', () => {
  const d = defaultDoors();
  assert.strictEqual(d.length, 24);
  assert.deepStrictEqual(d.map((x) => x.n).sort((a, b) => a - b), Array.from({ length: 24 }, (_, i) => i + 1));
  for (const { x, y } of d) {
    assert.ok(x >= 0 && x <= 100, `x ${x}`);
    assert.ok(y >= 0 && y <= 100, `y ${y}`);
  }
});

test('defaultDoors follows the design formula', () => {
  const d = defaultDoors();
  assert.strictEqual(d[0].n, 17);
  assert.ok(Math.abs(d[0].x - (150 + 0 + 0 + (((0 * 37) % 5) - 2) * 12) / 14.4) < 1e-9);
  assert.ok(Math.abs(d[0].y - (190 + (((0 * 53) % 5) - 2) * 9) / 9) < 1e-9);
});
