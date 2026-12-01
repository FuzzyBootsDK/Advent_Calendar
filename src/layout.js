const ORDER = [17, 3, 22, 9, 14, 1, 20, 6, 11, 24, 4, 15, 8, 19, 2, 13, 23, 7, 18, 10, 5, 21, 12, 16];

function defaultDoors() {
  return ORDER.map((n, i) => {
    const col = i % 6;
    const row = Math.floor(i / 6);
    const x = 150 + col * 210 + (row % 2) * 70 + (((i * 37) % 5) - 2) * 12;
    const y = 190 + row * 158 + (((i * 53) % 5) - 2) * 9;
    return { n, x: x / 14.4, y: y / 9 };
  });
}

module.exports = { defaultDoors };
