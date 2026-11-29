'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const S = require('./public/js/shared.js');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
});

const rooms = new Map();
const sessions = new Map();
let idSeq = 1;

function uid(p) { return p + (idSeq++); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[(Math.random() * chars.length) | 0];
  } while (rooms.has(code));
  return code;
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function roomPublic(room) {
  return {
    code: room.code,
    name: room.name,
    hostId: room.hostId,
    state: room.state,
    players: room.players.map(p => ({
      id: p.id, name: p.name, ready: p.ready,
      connected: p.connected, score: p.score
    }))
  };
}

function broadcastRoom(room) {
  const payload = { t: 'room', room: roomPublic(room) };
  for (const p of room.players) send(p.ws, payload);
}

function roomList() {
  const out = [];
  for (const room of rooms.values()) {
    if (room.state !== 'lobby') continue;
    out.push({
      code: room.code, name: room.name,
      players: room.players.length, max: 2,
      host: room.players[0] ? room.players[0].name : ''
    });
  }
  return out;
}

function broadcastLobby() {
  const payload = { t: 'rooms', rooms: roomList() };
  for (const sess of sessions.values()) {
    if (!sess.roomCode) send(sess.ws, payload);
  }
}

function createPlayer(sess) {
  return {
    id: sess.id, name: sess.name, token: sess.token, ws: sess.ws,
    connected: true, disconnectedAt: 0, ready: false,
    x: S.SPAWNS[0].x, y: S.SPAWNS[0].y,
    angle: 0, turret: 0, hp: S.TANK.maxHp, score: 0,
    dead: false, respawnAt: 0, invulnUntil: 0,
    input: { f: 0, t: 0, a: 0, fire: false },
    nextFire: 0, inventory: [], effects: {}, rematch: false
  };
}

function joinRoomInternal(sess, room) {
  if (room.players.length >= 2) {
    send(sess.ws, { t: 'err', msg: 'Oda dolu.' });
    return false;
  }
  if (room.state !== 'lobby') {
    send(sess.ws, { t: 'err', msg: 'Maç devam ediyor.' });
    return false;
  }
  const p = createPlayer(sess);
  room.players.push(p);
  sess.roomCode = room.code;
  broadcastRoom(room);
  broadcastLobby();
  return true;
}

function removeFromRoom(sess) {
  const room = rooms.get(sess.roomCode);
  sess.roomCode = null;
  if (!room) return;
  const idx = room.players.findIndex(p => p.id === sess.id);
  if (idx === -1) return;
  const wasPlaying = room.state === 'playing';
  const p = room.players[idx];
  room.players.splice(idx, 1);
  if (room.players.length === 0) {
    rooms.delete(room.code);
    broadcastLobby();
    return;
  }
  if (room.hostId === p.id) room.hostId = room.players[0].id;
  if (wasPlaying) endMatch(room, room.players[0].id);
  broadcastRoom(room);
  broadcastLobby();
}

function startMatch(room) {
  room.state = 'playing';
  room.map = S.createMap();
  room.wallHp = new Map();
  room.bullets = [];
  room.powerups = [];
  room.nextBulletId = 1;
  room.nextPuId = 1;
  room.puTimer = 3.5;
  room.events = [];
  room.winnerId = null;

  const order = room.players.slice(0, 2);
  order.forEach((p, i) => {
    const sp = S.SPAWNS[i];
    p.x = sp.x; p.y = sp.y;
    p.angle = sp.angle; p.turret = sp.angle;
    p.hp = S.TANK.maxHp;
    p.score = 0; p.dead = false; p.respawnAt = 0; p.invulnUntil = 0;
    p.nextFire = 0; p.inventory = []; p.effects = {}; p.rematch = false;
    p.ready = false;
    p.input = { f: 0, t: 0, a: sp.angle, fire: false };
  });

  for (const p of room.players) {
    send(p.ws, {
      t: 'start',
      map: Array.from(room.map),
      you: p.id,
      spawns: room.players.map(x => ({ id: x.id, x: x.x, y: x.y, a: x.angle, tu: x.turret }))
    });
  }
  broadcastRoom(room);
  broadcastLobby();
}

function endMatch(room, winnerId) {
  if (room.state === 'ended') return;
  room.state = 'ended';
  room.winnerId = winnerId;
  room.bullets = [];
  room.powerups = [];
  for (const p of room.players) { p.rematch = false; p.ready = false; p.input.fire = false; }
  const payload = {
    t: 'over', winnerId,
    players: room.players.map(p => ({ id: p.id, name: p.name, score: p.score }))
  };
  for (const p of room.players) send(p.ws, payload);
  broadcastRoom(room);
  broadcastLobby();
}

function simulateRoom(room, dt, now) {
  if (room.state !== 'playing') return;
  const map = room.map;

  for (const p of room.players) {
    for (const k in p.effects) if (p.effects[k] <= now) delete p.effects[k];
    if (p.dead) {
      if (now >= p.respawnAt) respawnPlayer(room, p, now);
      continue;
    }
    S.updateTank(p, p.input, dt, map, p.effects);
    p.turret = p.input.a;
    if (p.input.fire && now >= p.nextFire) fireBullet(room, p, now);
  }

  separateTanks(room);
  updateBullets(room, dt, now);
  updatePowerups(room, dt, now);

  for (const p of room.players) {
    if (p.score >= 10) { endMatch(room, p.id); return; }
  }
}

function separateTanks(room) {
  if (room.players.length < 2) return;
  const a = room.players[0], b = room.players[1];
  if (a.dead || b.dead) return;
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  const min = S.TANK.radius * 2;
  if (d > 0.001 && d < min) {
    const nx = dx / d, ny = dy / d;
    const push = (min - d) / 2;
    S.moveTank(a, -nx * push, -ny * push, room.map);
    S.moveTank(b, nx * push, ny * push, room.map);
  }
}

function fireBullet(room, p, now) {
  const rapid = !!p.effects.rapidfire;
  const cd = S.TANK.fireCooldown * (rapid ? 0.38 : 1);
  p.nextFire = now + cd * 1000;
  const dmg = p.effects.damage ? S.BULLET.heavy : S.BULLET.damage;
  const pierce = !!p.effects.pierce;
  const spread = p.effects.multishot ? [-0.17, 0, 0.17] : [0];
  for (const off of spread) {
    const a = p.turret + off;
    const ca = Math.cos(a), sa = Math.sin(a);
    room.bullets.push({
      id: room.nextBulletId++,
      o: p.id,
      x: p.x + ca * (S.TANK.radius + 10),
      y: p.y + sa * (S.TANK.radius + 10),
      vx: ca * S.BULLET.speed, vy: sa * S.BULLET.speed,
      dmg, pierce, life: S.BULLET.life, dead: false
    });
  }
  room.events.push({ k: 'shot', x: p.x, y: p.y, a: p.turret, o: p.id });
}

function damageBrick(room, col, row, dmg, x, y) {
  const idx = row * S.COLS + col;
  const hp = (room.wallHp.has(idx) ? room.wallHp.get(idx) : 40) - dmg;
  if (hp <= 0) {
    room.map[idx] = S.EMPTY;
    room.wallHp.delete(idx);
    room.events.push({ k: 'wall', col, row, x, y });
  } else {
    room.wallHp.set(idx, hp);
    room.events.push({ k: 'chip', col, row, x, y });
  }
}

function updateBullets(room, dt, now) {
  const map = room.map;
  for (const b of room.bullets) {
    if (b.dead) continue;
    const steps = 3;
    const sdt = dt / steps;
    for (let s = 0; s < steps; s++) {
      b.x += b.vx * sdt;
      b.y += b.vy * sdt;
      b.life -= sdt;
      if (b.life <= 0 || b.x < -20 || b.y < -20 || b.x > S.WORLD_W + 20 || b.y > S.WORLD_H + 20) {
        b.dead = true; break;
      }
      const col = Math.floor(b.x / S.TILE);
      const row = Math.floor(b.y / S.TILE);
      const v = S.tileAt(map, col, row);
      if (v !== S.EMPTY) {
        if (v === S.BRICK && b.pierce) continue;
        if (v === S.BRICK) damageBrick(room, col, row, b.dmg, b.x, b.y);
        room.events.push({ k: 'impact', x: b.x, y: b.y, o: b.o });
        b.dead = true;
        break;
      }
      for (const p of room.players) {
        if (p.id === b.o || p.dead) continue;
        const dx = p.x - b.x, dy = p.y - b.y;
        const rr = S.TANK.radius + S.BULLET.radius;
        if (dx * dx + dy * dy <= rr * rr) {
          hitPlayer(room, b, p, now);
          b.dead = true;
          break;
        }
      }
      if (b.dead) break;
    }
  }
  if (room.bullets.some(b => b.dead)) room.bullets = room.bullets.filter(b => !b.dead);
}

function hitPlayer(room, b, target, now) {
  if (now < target.invulnUntil) {
    room.events.push({ k: 'impact', x: b.x, y: b.y, o: b.o });
    return;
  }
  if (target.effects.shield) {
    room.events.push({ k: 'block', x: b.x, y: b.y, o: b.o, id: target.id });
    return;
  }
  target.hp -= b.dmg;
  const shooter = room.players.find(p => p.id === b.o);
  if (shooter) shooter.score += 1;
  room.events.push({ k: 'hit', x: b.x, y: b.y, o: b.o, id: target.id, dmg: b.dmg });
  if (target.hp <= 0) {
    target.hp = 0;
    target.dead = true;
    target.respawnAt = now + S.TANK.respawnDelay * 1000;
    target.effects = {};
    target.inventory = [];
    target.input.fire = false;
    room.events.push({ k: 'death', x: target.x, y: target.y, id: target.id, o: b.o });
  }
}

function respawnPlayer(room, p, now) {
  const enemy = room.players.find(x => x.id !== p.id);
  let best = S.SPAWNS[0];
  if (enemy) {
    let bestD = -1;
    for (const sp of S.SPAWNS) {
      const d = Math.hypot(sp.x - enemy.x, sp.y - enemy.y);
      if (d > bestD) { bestD = d; best = sp; }
    }
  }
  p.x = best.x; p.y = best.y;
  p.angle = best.angle; p.turret = best.angle;
  p.hp = S.TANK.maxHp;
  p.dead = false;
  p.invulnUntil = now + 1400;
  p.effects = {};
  p.input.fire = false;
  room.events.push({ k: 'respawn', x: p.x, y: p.y, id: p.id });
}

function updatePowerups(room, dt, now) {
  room.puTimer -= dt;
  if (room.puTimer <= 0) {
    if (room.powerups.length < 3) {
      const free = S.POWERUP_POINTS.filter(pt =>
        !room.powerups.some(pu => Math.hypot(pu.x - pt.x, pu.y - pt.y) < 10));
      if (free.length) {
        const pt = free[(Math.random() * free.length) | 0];
        const type = S.PU_TYPES[(Math.random() * S.PU_TYPES.length) | 0];
        const pu = { id: room.nextPuId++, x: pt.x, y: pt.y, type };
        room.powerups.push(pu);
        room.events.push({ k: 'pu', x: pu.x, y: pu.y, type, id: pu.id });
      }
    }
    room.puTimer = 6 + Math.random() * 4;
  }
  for (const p of room.players) {
    if (p.dead || p.inventory.length >= 2) continue;
    for (let i = room.powerups.length - 1; i >= 0; i--) {
      const pu = room.powerups[i];
      if (Math.hypot(pu.x - p.x, pu.y - p.y) < 34) {
        p.inventory.push(pu.type);
        room.powerups.splice(i, 1);
        room.events.push({ k: 'pickup', x: pu.x, y: pu.y, type: pu.type, id: p.id });
        break;
      }
    }
  }
}

function activatePower(room, p, slot, now) {
  if (!p || p.dead) return;
  const type = p.inventory[slot];
  if (!type) return;
  const active = Object.keys(p.effects);
  if (active.length >= 2 && !p.effects[type]) return;
  p.inventory.splice(slot, 1);
  p.effects[type] = now + S.PU_INFO[type].dur * 1000;
  room.events.push({ k: 'power', id: p.id, type, x: p.x, y: p.y });
}

function snapshotFor(room, now) {
  const snap = {
    t: 'snap', ts: now,
    pl: room.players.map(p => ({
      i: p.id,
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
      a: Math.round(p.angle * 1000) / 1000,
      tu: Math.round(p.turret * 1000) / 1000,
      hp: p.hp, sc: p.score,
      d: p.dead ? 1 : 0,
      iv: now < p.invulnUntil ? 1 : 0,
      sh: p.effects.shield ? 1 : 0,
      ef: Object.keys(p.effects),
      inv: p.inventory.slice(),
      rs: p.dead ? Math.max(0, (p.respawnAt - now) / 1000) : 0
    })),
    bl: room.bullets.map(b => ({
      i: b.id, x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10,
      vx: b.vx, vy: b.vy, o: b.o, p: b.pierce ? 1 : 0
    })),
    pu: room.powerups.map(pu => ({ i: pu.id, x: pu.x, y: pu.y, ty: pu.type })),
    ev: room.events
  };
  room.events = [];
  return snap;
}

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const sess = { ws, id: null, name: '', token: null, roomCode: null };
  sessions.set(ws, sess);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg.t !== 'string') return;
    try { handleMessage(sess, msg); } catch (e) { console.error('[msg]', e); }
  });

  ws.on('close', () => {
    sessions.delete(ws);
    const room = rooms.get(sess.roomCode);
    if (!room) return;
    const p = room.players.find(x => x.id === sess.id);
    if (p) {
      p.connected = false;
      p.ws = null;
      p.disconnectedAt = Date.now();
      p.input.fire = false;
      broadcastRoom(room);
    }
  });

  ws.on('error', () => {});
});

function handleMessage(sess, msg) {
  switch (msg.t) {
    case 'hello': return onHello(sess, msg);
    case 'createRoom': return onCreateRoom(sess, msg);
    case 'joinRoom': return onJoinRoom(sess, msg);
    case 'leaveRoom': removeFromRoom(sess); return;
    case 'ready': {
      const room = rooms.get(sess.roomCode);
      if (!room || room.state !== 'lobby') return;
      const p = room.players.find(x => x.id === sess.id);
      if (!p) return;
      p.ready = !!msg.ready;
      broadcastRoom(room);
      return;
    }
    case 'start': {
      const room = rooms.get(sess.roomCode);
      if (!room || room.state !== 'lobby') return;
      if (room.hostId !== sess.id) return;
      if (room.players.length !== 2) return;
      if (!room.players.every(p => p.ready && p.connected)) return;
      startMatch(room);
      return;
    }
    case 'input': {
      const room = rooms.get(sess.roomCode);
      if (!room || room.state !== 'playing') return;
      const p = room.players.find(x => x.id === sess.id);
      if (!p || p.dead) return;
      p.input.f = clamp(Number(msg.f) || 0, -1, 1);
      p.input.t = clamp(Number(msg.tn) || 0, -1, 1);
      const a = Number(msg.a);
      if (Number.isFinite(a)) p.input.a = a;
      p.input.fire = !!msg.fire;
      return;
    }
    case 'activate': {
      const room = rooms.get(sess.roomCode);
      if (!room || room.state !== 'playing') return;
      const p = room.players.find(x => x.id === sess.id);
      activatePower(room, p, msg.slot | 0, Date.now());
      return;
    }
    case 'rematch': {
      const room = rooms.get(sess.roomCode);
      if (!room || room.state !== 'ended') return;
      const p = room.players.find(x => x.id === sess.id);
      if (!p) return;
      p.rematch = true;
      if (room.players.length === 2 && room.players.every(x => x.rematch && x.connected)) {
        startMatch(room);
      } else {
        broadcastRoom(room);
      }
      return;
    }
    case 'ping':
      send(sess.ws, { t: 'pong', ts: msg.ts });
      return;
    default: return;
  }
}

function onHello(sess, msg) {
  if (sess.id) return;
  const name = (String(msg.name || '').trim() || 'Komutan').slice(0, 14);

  if (msg.token) {
    for (const room of rooms.values()) {
      const p = room.players.find(pl => pl.token === msg.token);
      if (p && !p.connected) {
        p.ws = sess.ws;
        p.connected = true;
        p.disconnectedAt = 0;
        p.name = name;
        sess.id = p.id;
        sess.name = name;
        sess.token = p.token;
        sess.roomCode = room.code;
        send(sess.ws, { t: 'hello', id: sess.id, name, token: sess.token, rooms: roomList(), reconnected: true });
        broadcastRoom(room);
        if (room.state === 'playing' || room.state === 'ended') {
          send(sess.ws, {
            t: 'start',
            map: Array.from(room.map || S.createMap()),
            you: p.id,
            spawns: room.players.map(x => ({ id: x.id, x: x.x, y: x.y, a: x.angle, tu: x.turret })),
            resumed: true
          });
          if (room.state === 'ended') {
            send(sess.ws, {
              t: 'over',
              winnerId: room.winnerId,
              players: room.players.map(x => ({ id: x.id, name: x.name, score: x.score }))
            });
          }
        }
        return;
      }
    }
  }

  sess.id = uid('u');
  sess.name = name;
  sess.token = crypto.randomBytes(16).toString('hex');
  send(sess.ws, { t: 'hello', id: sess.id, name, token: sess.token, rooms: roomList() });
}

function onCreateRoom(sess, msg) {
  if (sess.roomCode) return;
  if (!sess.id) return;
  const name = (String(msg.name || '').trim() || (sess.name + "'in Odası")).slice(0, 20);
  const room = {
    code: makeRoomCode(), name, hostId: sess.id,
    state: 'lobby', players: [],
    map: null, wallHp: null, bullets: [], powerups: [],
    nextBulletId: 1, nextPuId: 1, puTimer: 0, events: [],
    winnerId: null, createdAt: Date.now()
  };
  rooms.set(room.code, room);
  joinRoomInternal(sess, room);
}

function onJoinRoom(sess, msg) {
  if (sess.roomCode) return;
  const code = String(msg.code || '').toUpperCase().trim();
  const room = rooms.get(code);
  if (!room) { send(sess.ws, { t: 'err', msg: 'Oda bulunamadı.' }); return; }
  joinRoomInternal(sess, room);
}

const STEP = 1 / 60;
let accumulator = 0;
let lastTime = Date.now();
let frame = 0;

setInterval(() => {
  const now = Date.now();
  let delta = (now - lastTime) / 1000;
  lastTime = now;
  if (delta > 0.25) delta = 0.25;
  accumulator += delta;

  let iter = 0;
  while (accumulator >= STEP && iter < 6) {
    const t = Date.now();
    for (const room of rooms.values()) simulateRoom(room, STEP, t);
    accumulator -= STEP;
    iter++;
  }

  frame++;
  if (frame % 2 === 0) {
    for (const room of rooms.values()) {
      if (room.state !== 'playing') continue;
      const data = JSON.stringify(snapshotFor(room, Date.now()));
      for (const p of room.players) {
        if (p.ws && p.ws.readyState === 1) p.ws.send(data);
      }
    }
  }
}, 16);

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    let dirty = false;
    for (let i = room.players.length - 1; i >= 0; i--) {
      const p = room.players[i];
      if (!p.connected && p.disconnectedAt && now - p.disconnectedAt > 60000) {
        room.players.splice(i, 1);
        dirty = true;
      }
    }
    if (room.players.length === 0) { rooms.delete(code); dirty = true; continue; }
    if (dirty) {
      if (!room.players.some(p => p.id === room.hostId)) room.hostId = room.players[0].id;
      if (room.state === 'playing') endMatch(room, room.players[0].id);
      broadcastRoom(room);
      broadcastLobby();
    }
  }
}, 5000);

server.listen(PORT, () => {
  console.log('==========================================');
  console.log('  TANK ARENA sunucusu calisiyor');
  console.log('  http://localhost:' + PORT);
  console.log('==========================================');
});