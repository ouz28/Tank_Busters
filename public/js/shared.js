(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Shared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TILE = 64;
  const COLS = 25;
  const ROWS = 15;
  const WORLD_W = TILE * COLS;
  const WORLD_H = TILE * ROWS;

  const EMPTY = 0;
  const BRICK = 1;
  const CONCRETE = 2;
  const METAL = 3;

  const HALF_MAP = [
    '#############',
    '#............',
    '#..BBB...###.',
    '#..B.B...#.#.',
    '#..BBB...###.',
    '#............',
    '#.M....BB....',
    '#......BB....',
    '#.M....BB....',
    '#............',
    '#..BBB...###.',
    '#..B.B...#.#.',
    '#..BBB...###.',
    '#............',
    '#############'
  ];

  function createMap() {
    const map = new Uint8Array(COLS * ROWS);
    const conv = { '.': EMPTY, '#': CONCRETE, 'B': BRICK, 'M': METAL };
    for (let r = 0; r < ROWS; r++) {
      const half = HALF_MAP[r];
      const mirror = half.slice(0, COLS - half.length).split('').reverse().join('');
      const row = half + mirror;
      for (let c = 0; c < COLS; c++) {
        map[r * COLS + c] = conv[row[c]] !== undefined ? conv[row[c]] : EMPTY;
      }
    }
    return map;
  }

  const SPAWNS = [
    { x: 2.5 * TILE, y: 7.5 * TILE, angle: 0 },
    { x: 22.5 * TILE, y: 7.5 * TILE, angle: Math.PI }
  ];

  const POWERUP_POINTS = [
    { x: 12.5 * TILE, y: 2.5 * TILE },
    { x: 12.5 * TILE, y: 12.5 * TILE },
    { x: 4.5 * TILE, y: 7.5 * TILE },
    { x: 20.5 * TILE, y: 7.5 * TILE }
  ];

  const TANK = {
    radius: 17,
    speed: 175,
    reverseSpeed: 115,
    turnSpeed: 2.6,
    maxHp: 100,
    fireCooldown: 0.55,
    respawnDelay: 2.0
  };

  const BULLET = {
    speed: 640,
    radius: 4,
    life: 1.7,
    damage: 20,
    heavy: 34
  };

  const PU_TYPES = ['speed', 'damage', 'multishot', 'shield', 'rapidfire', 'pierce'];

  const PU_INFO = {
    speed:     { name: 'Hız',        icon: '»', color: '#3ddc97', dur: 7 },
    damage:    { name: 'Güçlü Mermi', icon: '✦', color: '#ff9f1c', dur: 8 },
    multishot: { name: 'Çoklu Atış', icon: '≡', color: '#a78bfa', dur: 7 },
    shield:    { name: 'Kalkan',     icon: '◈', color: '#38bdf8', dur: 6 },
    rapidfire: { name: 'Hızlı Ateş', icon: '⚡', color: '#f43f5e', dur: 7 },
    pierce:    { name: 'Delici',     icon: '➤', color: '#eab308', dur: 7 }
  };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function tileAt(map, col, row) {
    if (col < 0 || row < 0 || col >= COLS || row >= ROWS) return CONCRETE;
    return map[row * COLS + col];
  }

  function circleRect(cx, cy, r, rx, ry, rw, rh) {
    const nx = cx < rx ? rx : (cx > rx + rw ? rx + rw : cx);
    const ny = cy < ry ? ry : (cy > ry + rh ? ry + rh : cy);
    const dx = cx - nx, dy = cy - ny;
    return dx * dx + dy * dy < r * r;
  }

  function moveTank(t, dx, dy, map) {
    const r = TANK.radius;
    if (dx !== 0) {
      t.x += dx;
      const r0 = Math.floor((t.y - r) / TILE), r1 = Math.floor((t.y + r) / TILE);
      const c0 = Math.floor((t.x - r) / TILE), c1 = Math.floor((t.x + r) / TILE);
      let limit = dx > 0 ? Infinity : -Infinity;
      for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) {
          if (tileAt(map, col, row) === EMPTY) continue;
          const rx = col * TILE, ry = row * TILE;
          if (!circleRect(t.x, t.y, r, rx, ry, TILE, TILE)) continue;
          if (dx > 0) limit = Math.min(limit, rx - r);
          else limit = Math.max(limit, rx + TILE + r);
        }
      }
      if (limit !== Infinity && limit !== -Infinity) t.x = limit;
    }
    if (dy !== 0) {
      t.y += dy;
      const r0 = Math.floor((t.y - r) / TILE), r1 = Math.floor((t.y + r) / TILE);
      const c0 = Math.floor((t.x - r) / TILE), c1 = Math.floor((t.x + r) / TILE);
      let limit = dy > 0 ? Infinity : -Infinity;
      for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) {
          if (tileAt(map, col, row) === EMPTY) continue;
          const rx = col * TILE, ry = row * TILE;
          if (!circleRect(t.x, t.y, r, rx, ry, TILE, TILE)) continue;
          if (dy > 0) limit = Math.min(limit, ry - r);
          else limit = Math.max(limit, ry + TILE + r);
        }
      }
      if (limit !== Infinity && limit !== -Infinity) t.y = limit;
    }
  }

  function updateTank(t, input, dt, map, effects) {
    const speedMul = effects && effects.speed ? 1.65 : 1;
    const turnMul = effects && effects.speed ? 1.2 : 1;
    const turn = clamp(input.t || 0, -1, 1);
    t.angle += turn * TANK.turnSpeed * turnMul * dt;
    if (t.angle > Math.PI) t.angle -= Math.PI * 2;
    if (t.angle < -Math.PI) t.angle += Math.PI * 2;
    const f = clamp(input.f || 0, -1, 1);
    if (f !== 0) {
      const spd = (f >= 0 ? TANK.speed : TANK.reverseSpeed) * speedMul;
      const vx = Math.cos(t.angle) * f * spd;
      const vy = Math.sin(t.angle) * f * spd;
      moveTank(t, vx * dt, vy * dt, map);
    }
  }

  return {
    TILE, COLS, ROWS, WORLD_W, WORLD_H,
    EMPTY, BRICK, CONCRETE, METAL,
    TANK, BULLET, SPAWNS, POWERUP_POINTS,
    PU_TYPES, PU_INFO,
    createMap, tileAt, circleRect, moveTank, updateTank, clamp
  };
});
