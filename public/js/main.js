(function () {
  'use strict';

  const S = window.Shared;
  const net = new Net();
  const canvas = document.getElementById('game');
  const R = new Renderer(canvas);
  const $ = (id) => document.getElementById(id);
  const shortAngle = window.shortAngle;

  const Sfx = {
    ctx: null,
    enabled: true,
    init() {
      if (this.ctx) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
      } catch (e) { this.enabled = false; }
    },
    resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); },
    tone(freq, dur, type, vol, slideTo) {
      if (!this.enabled || !this.ctx) return;
      const c = this.ctx;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, c.currentTime);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, c.currentTime + dur);
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.exponentialRampToValueAtTime(vol || 0.08, c.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
      o.connect(g); g.connect(c.destination);
      o.start(); o.stop(c.currentTime + dur + 0.02);
    },
    shoot() { this.tone(320, 0.09, 'square', 0.05, 120); },
    hit() { this.tone(180, 0.12, 'sawtooth', 0.07, 60); },
    boom() { this.tone(90, 0.35, 'sawtooth', 0.12, 30); },
    pickup() { this.tone(660, 0.12, 'sine', 0.07, 1180); },
    use() { this.tone(440, 0.18, 'triangle', 0.08, 880); },
    win() { this.tone(523, 0.18, 'sine', 0.1, 784); setTimeout(() => this.tone(784, 0.3, 'sine', 0.1, 1046), 160); }
  };

  const App = {
    screen: 'lobby',
    me: null,
    enemyId: null,
    localName: '',
    playersById: {},
    local: { x: 0, y: 0, angle: 0, turret: 0, hp: 100, dead: false, sh: false },
    enemyRender: { x: 0, y: 0, angle: 0, turret: 0, init: false },
    match: null,
    bullets: [],
    bulletMap: {},
    powerups: [],
    room: null,
    ready: false,
    firing: false,
    aimAngle: 0,
    mouseX: 0,
    mouseY: 0,
    isTouch: false,
    stick: { x: 0, y: 0, active: false },
    aimStick: { active: false, ox: 0, oy: 0 },
    inputTimer: 0,
    pingMs: 0,
    lastSnap: 0,
    overShown: false
  };

  window.__app = App;

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  let toastTimer = null;
  function toast(msg, ms) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2600);
  }

  function setOverlay(on) {
    const o = $('overlay');
    if (on) o.classList.add('show'); else o.classList.remove('show');
  }

  function showPanel(name) {
    ['panel-lobby', 'panel-room', 'panel-over'].forEach(id => {
      const el = $(id);
      if (id === 'panel-' + name) el.classList.remove('hidden');
      else el.classList.add('hidden');
    });
    setOverlay(true);
  }

  const NAME_KEY = 'tank.name';
  const nameInput = $('inpName');
  nameInput.value = localStorage.getItem(NAME_KEY) || '';

  function getPlayerName() {
    const n = (nameInput.value || '').trim() || 'Komutan';
    return n.slice(0, 14);
  }

  function goLobby() {
    App.screen = 'lobby';
    App.match = null;
    App.bullets = [];
    App.bulletMap = {};
    App.powerups = [];
    App.playersById = {};
    App.overShown = false;
    hide($('hud'));
    hide($('touchui'));
    showPanel('lobby');
    R._camInit = false;
  }

  function goRoom(room) {
    App.room = room;
    App.screen = 'room';
    hide($('hud'));
    hide($('touchui'));
    showPanel('room');
    renderRoom(room);
  }

  function goGame(msg) {
    App.screen = 'game';
    App.overShown = false;
    App.match = { map: new Uint8Array(msg.map) };
    App.bullets = [];
    App.bulletMap = {};
    App.powerups = [];
    App.playersById = {};
    App.local.dead = false;
    App.local.hp = S.TANK.maxHp;
    App.local.sh = false;
    const sp = (msg.spawns || []).find(s => s.id === msg.you);
    if (sp) {
      App.local.x = sp.x;
      App.local.y = sp.y;
      App.local.angle = sp.a;
      App.local.turret = sp.tu;
      App.aimAngle = sp.tu;
    }
    App.enemyRender.init = false;
    R.buildFloor(App.match.map);
    R._camInit = false;
    R.particles.length = 0;
    setOverlay(false);
    show($('hud'));
    if (App.isTouch) show($('touchui'));
    updateHudNames();
    updateSlots();
  }

  function updateHudNames() {
    const room = App.room;
    if (!room) return;
    const meP = room.players.find(p => p.id === App.me);
    const enP = room.players.find(p => p.id !== App.me);
    App.localName = meP ? meP.name : 'SEN';
    $('hudNameMe').textContent = App.localName.toUpperCase();
    $('hudNameThem').textContent = enP ? enP.name.toUpperCase() : 'RAKİP';
    App.enemyId = enP ? enP.id : null;
  }

  function renderRooms(list) {
    $('roomCount').textContent = list.length;
    const box = $('roomList');
    if (!list.length) {
      box.innerHTML = '<div class="empty">Henüz açık oda yok. İlk odayı sen kur!</div>';
      return;
    }
    box.innerHTML = list.map(r => `
      <div class="roomitem">
        <div>
          <div class="rname">${escapeHtml(r.name)}</div>
          <div class="rmeta">
            <span class="rcode">${r.code}</span> · ${r.players}/2 oyuncu
          </div>
        </div>
        <button class="primary" data-join="${r.code}">Katıl</button>
      </div>
    `).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function renderRoom(room) {
    $('roomTitle').textContent = room.name;
    $('roomCode').textContent = room.code;
    const isHost = room.hostId === App.me;
    const meP = room.players.find(p => p.id === App.me);
    const rows = [];
    for (let i = 0; i < 2; i++) {
      const p = room.players[i];
      if (p) {
        const tags = [];
        if (p.id === room.hostId) tags.push('<span class="ptag host">ODA SAHİBİ</span>');
        tags.push(p.ready
          ? '<span class="ptag ready">HAZIR</span>'
          : '<span class="ptag wait">BEKLİYOR</span>');
        rows.push(`
          <div class="prow">
            <span class="dot ${p.connected ? '' : 'off'}"></span>
            <span class="pname">${escapeHtml(p.name)}${p.id === App.me ? ' (sen)' : ''}</span>
            ${tags.join('')}
          </div>`);
      } else {
        rows.push(`
          <div class="prow empty">
            <span class="dot off"></span>
            <span class="pname">Oyuncu bekleniyor…</span>
          </div>`);
      }
    }
    $('roomPlayers').innerHTML = rows.join('');
    const readyBtn = $('btnReady');
    const startBtn = $('btnStart');
    App.ready = meP ? !!meP.ready : false;
    readyBtn.textContent = App.ready ? 'Hazır Değilim' : 'Hazırım';
    readyBtn.className = App.ready ? 'ghost' : 'primary';
    const canStart = isHost && room.players.length === 2 && room.players.every(p => p.ready && p.connected);
    if (isHost) {
      startBtn.classList.remove('hidden');
      startBtn.disabled = !canStart;
    } else {
      startBtn.classList.add('hidden');
    }
  }

  function renderOver(msg) {
    App.screen = 'over';
    App.overShown = true;
    hide($('hud'));
    hide($('touchui'));
    const meP = msg.players.find(p => p.id === App.me);
    const enP = msg.players.find(p => p.id !== App.me);
    const win = msg.winnerId === App.me;
    const panel = $('panel-over');
    panel.classList.toggle('lose', !win);
    $('overTitle').textContent = win ? 'ZAFER' : 'YENİLGİ';
    $('overSub').textContent = win ? 'Rakibini alt ettin, komutan!' : 'Bir dahaki sefere!';
    $('overScore').innerHTML = `
      <div><span class="n">${escapeHtml(meP ? meP.name : 'SEN')}</span><span class="v">${meP ? meP.score : 0}</span></div>
      <div><span class="n">${escapeHtml(enP ? enP.name : 'RAKİP')}</span><span class="v">${enP ? enP.score : 0}</span></div>
    `;
    showPanel('over');
    if (win) Sfx.win();
  }

  function updateScoreHud() {
    const meP = App.playersById[App.me];
    let enemyP = App.enemyId ? App.playersById[App.enemyId] : null;
    if (!enemyP) {
      for (const k in App.playersById) {
        if (k !== App.me) { enemyP = App.playersById[k]; break; }
      }
    }
    $('hudScoreMe').textContent = meP ? meP.sc : 0;
    $('hudScoreThem').textContent = enemyP ? enemyP.sc : 0;
    const hp = meP ? meP.hp : 100;
    const fill = $('hpfill');
    const f = Math.max(0, Math.min(1, hp / S.TANK.maxHp));
    fill.style.width = (f * 100) + '%';
    fill.style.background = f > 0.55
      ? 'linear-gradient(90deg,#3ddc97,#35d0ff)'
      : f > 0.28
        ? 'linear-gradient(90deg,#ffc857,#ff9f1c)'
        : 'linear-gradient(90deg,#ff5a4d,#c81f1f)';
    $('ping').textContent = (App.pingMs || 0) + ' ms';
  }

  function updateSlots() {
    const meP = App.playersById[App.me];
    const inv = meP && meP.inv ? meP.inv : [];
    const box = $('slots');
    let html = '';
    for (let i = 0; i < 2; i++) {
      const type = inv[i];
      if (type) {
        const info = S.PU_INFO[type];
        html += `<div class="slot filled" data-slot="${i}" style="color:${info.color};border-color:${info.color}55;box-shadow:0 0 18px ${info.color}33">
          <span>${info.icon}</span><span class="lbl">${info.name}</span>
        </div>`;
      } else {
        html += `<div class="slot empty"><span>·</span><span class="lbl">boş</span></div>`;
      }
    }
    if (box.innerHTML !== html) box.innerHTML = html;
    const banner = $('deadBanner');
    if (meP && meP.d) {
      banner.classList.remove('hidden');
      banner.textContent = 'YENİDEN DOĞMA ' + (meP.rs ? meP.rs.toFixed(1) : '') + 's';
    } else {
      banner.classList.add('hidden');
    }
  }

  $('slots').addEventListener('click', (e) => {
    const el = e.target.closest('[data-slot]');
    if (!el) return;
    net.send({ t: 'activate', slot: Number(el.dataset.slot) });
    Sfx.use();
  });

  net.on('open', () => {
    if (App.screen === 'game' || App.screen === 'room') toast('Yeniden bağlandı');
  });

  net.on('close', () => {
    if (App.screen === 'game') toast('Bağlantı koptu — yeniden bağlanılıyor…', 4000);
  });

  net.on('hello', (msg) => {
    App.me = msg.id;
    App.localName = msg.name;
    App.token = msg.token;
    renderRooms(msg.rooms || []);
    if (msg.reconnected) toast('Oturum geri yüklendi');
  });

  net.on('rooms', (msg) => {
    if (App.screen === 'lobby') renderRooms(msg.rooms || []);
  });

  net.on('room', (msg) => {
    App.room = msg.room;
    if (msg.room.state === 'lobby') {
      goRoom(msg.room);
    } else {
      updateHudNames();
    }
  });

  net.on('start', (msg) => { goGame(msg); });

  net.on('snap', (msg) => {
    if (App.screen !== 'game') return;
    App.lastSnap = performance.now();
    for (const p of msg.pl) {
      const prev = App.playersById[p.i];
      const merged = Object.assign({}, prev || {}, p);
      if (prev && prev.name) merged.name = prev.name;
      App.playersById[p.i] = merged;
    }
    if (!App.enemyId) {
      for (const k in App.playersById) if (k !== App.me) App.enemyId = k;
    }
    const meSnap = App.playersById[App.me];
    if (meSnap) {
      const L = App.local;
      if (meSnap.d) {
        L.x = meSnap.x; L.y = meSnap.y; L.angle = meSnap.a;
        L.dead = true;
      } else {
        L.dead = false;
        const dx = meSnap.x - L.x;
        const dy = meSnap.y - L.y;
        const err = Math.hypot(dx, dy);
        if (err > 130) {
          L.x = meSnap.x; L.y = meSnap.y; L.angle = meSnap.a;
        } else {
          L.x += dx * 0.22;
          L.y += dy * 0.22;
          L.angle += shortAngle(meSnap.a - L.angle) * 0.22;
        }
        L.hp = meSnap.hp;
        L.sh = !!meSnap.sh;
      }
    }
    const seen = {};
    for (const b of msg.bl) {
      seen[b.i] = true;
      let lb = App.bulletMap[b.i];
      if (!lb) {
        lb = { i: b.i, x: b.x, y: b.y, vx: b.vx, vy: b.vy, o: b.o, p: !!b.p };
        App.bullets.push(lb);
        App.bulletMap[b.i] = lb;
      }
    }
    if (App.bullets.length !== Object.keys(seen).length) {
      App.bullets = App.bullets.filter(b => seen[b.i]);
      App.bulletMap = {};
      for (const b of App.bullets) App.bulletMap[b.i] = b;
    }
    App.powerups = msg.pu.map(p => ({ i: p.i, x: p.x, y: p.y, ty: p.ty }));
    if (msg.ev && msg.ev.length) handleEvents(msg.ev);
    updateScoreHud();
    updateSlots();
  });

  net.on('over', (msg) => { renderOver(msg); });
  net.on('err', (msg) => { toast(msg.msg || 'Bir hata oluştu'); });
  net.on('pong', (msg) => {
    if (typeof msg.ts === 'number') {
      const rtt = performance.now() - msg.ts;
      App.pingMs = Math.max(0, Math.round(rtt / 2));
    }
  });

  function handleEvents(events) {
    for (const ev of events) {
      switch (ev.k) {
        case 'shot': {
          if (ev.o === App.me) Sfx.shoot();
          R.burst(ev.x + Math.cos(ev.a) * 22, ev.y + Math.sin(ev.a) * 22, 4,
            { speed: 90, life: 0.28, size: 3, color: '#ffd28a' });
          break;
        }
        case 'impact': {
          R.burst(ev.x, ev.y, 6, { speed: 130, life: 0.32, size: 2.4, color: '#ffd28a' });
          break;
        }
        case 'chip': {
          R.burst(ev.x, ev.y, 5, { speed: 110, life: 0.4, size: 3, color: '#b8503f' });
          break;
        }
        case 'wall': {
          if (App.match) App.match.map[ev.row * S.COLS + ev.col] = S.EMPTY;
          R.burst(ev.x, ev.y, 18, { speed: 190, life: 0.7, size: 4, color: '#a8443a' });
          R.burst(ev.x, ev.y, 8, { speed: 90, life: 0.9, size: 6, color: '#6b2a22' });
          R.shake(3);
          break;
        }
        case 'hit': {
          Sfx.hit();
          R.burst(ev.x, ev.y, 12, { speed: 170, life: 0.5, size: 3, color: '#ffb347' });
          R.burst(ev.x, ev.y, 6, { speed: 100, life: 0.4, size: 4, color: '#ff5a4d' });
          R.shake(2.5);
          break;
        }
        case 'block': {
          R.burst(ev.x, ev.y, 10, { speed: 150, life: 0.4, size: 2.6, color: '#38bdf8' });
          break;
        }
        case 'death': {
          Sfx.boom();
          R.burst(ev.x, ev.y, 34, { speed: 260, life: 0.9, size: 5, color: '#ff9f1c' });
          R.burst(ev.x, ev.y, 20, { speed: 130, life: 1.1, size: 7, color: '#ff5a4d' });
          R.burst(ev.x, ev.y, 14, { speed: 80, life: 1.3, size: 8, color: '#5a5a5a' });
          R.shake(9);
          break;
        }
        case 'respawn': {
          R.burst(ev.x, ev.y, 16, { speed: 140, life: 0.6, size: 3, color: '#35d0ff' });
          break;
        }
        case 'pu': {
          R.burst(ev.x, ev.y, 14, { speed: 120, life: 0.8, size: 3.5,
            color: (S.PU_INFO[ev.type] || {}).color || '#fff' });
          break;
        }
        case 'pickup': {
          Sfx.pickup();
          R.burst(ev.x, ev.y, 12, { speed: 150, life: 0.5, size: 3,
            color: (S.PU_INFO[ev.type] || {}).color || '#fff' });
          break;
        }
        case 'power': {
          Sfx.use();
          R.burst(ev.x, ev.y, 18, { speed: 180, life: 0.6, size: 3,
            color: (S.PU_INFO[ev.type] || {}).color || '#fff' });
          break;
        }
      }
    }
  }

  const keys = Object.create(null);

  window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    keys[e.code] = true;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    if (e.code === 'Digit1') { net.send({ t: 'activate', slot: 0 }); Sfx.use(); }
    if (e.code === 'Digit2') { net.send({ t: 'activate', slot: 1 }); Sfx.use(); }
    if (e.code === 'KeyQ') { net.send({ t: 'activate', slot: 0 }); Sfx.use(); }
    if (e.code === 'KeyE') { net.send({ t: 'activate', slot: 1 }); Sfx.use(); }
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

  window.addEventListener('mousemove', (e) => {
    App.mouseX = e.clientX;
    App.mouseY = e.clientY;
    if (!App.isTouch) App.aimScreenMode = 'mouse';
  });

  canvas.addEventListener('mousedown', (e) => {
    if (e.button === 0 && App.screen === 'game') {
      App.firing = true;
      Sfx.init(); Sfx.resume();
    }
  });
  window.addEventListener('mouseup', (e) => { if (e.button === 0) App.firing = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  const isCoarse = window.matchMedia && window.matchMedia('(pointer:coarse)').matches;
  App.isTouch = isCoarse || ('ontouchstart' in window);
  if (App.isTouch) document.body.classList.add('touch');

  const stickZone = $('stickZone');
  const stickBase = $('stickBase');
  const stickKnob = $('stickKnob');
  let stickId = null;

  function stickMove(cx, cy) {
    const dx = cx - App.stick.ox;
    const dy = cy - App.stick.oy;
    const max = 56;
    const d = Math.hypot(dx, dy);
    const cl = d > max ? max / d : 1;
    const nx = dx * cl, ny = dy * cl;
    stickKnob.style.transform = `translate(-50%,-50%) translate(${nx}px,${ny}px)`;
    const dead = 7;
    if (d < dead) { App.stick.x = 0; App.stick.y = 0; return; }
    App.stick.x = nx / max;
    App.stick.y = ny / max;
  }

  stickZone.addEventListener('pointerdown', (e) => {
    if (stickId !== null) return;
    stickId = e.pointerId;
    try { stickZone.setPointerCapture(e.pointerId); } catch (err) {}
    App.stick.active = true;
    App.stick.ox = e.clientX;
    App.stick.oy = e.clientY;
    stickBase.style.left = e.clientX + 'px';
    stickBase.style.top = e.clientY + 'px';
    stickBase.classList.add('active');
    stickMove(e.clientX, e.clientY);
    Sfx.init(); Sfx.resume();
    e.preventDefault();
  });
  stickZone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== stickId) return;
    stickMove(e.clientX, e.clientY);
    e.preventDefault();
  });
  function endStick(e) {
    if (e.pointerId !== stickId) return;
    stickId = null;
    App.stick.active = false;
    App.stick.x = 0; App.stick.y = 0;
    stickBase.classList.remove('active');
    stickKnob.style.transform = 'translate(-50%,-50%)';
  }
  stickZone.addEventListener('pointerup', endStick);
  stickZone.addEventListener('pointercancel', endStick);

  const aimZone = $('aimZone');
  let aimId = null;

  aimZone.addEventListener('pointerdown', (e) => {
    if (aimId !== null) return;
    aimId = e.pointerId;
    try { aimZone.setPointerCapture(e.pointerId); } catch (err) {}
    App.aimStick.active = true;
    App.aimStick.ox = e.clientX;
    App.aimStick.oy = e.clientY;
    Sfx.init(); Sfx.resume();
    e.preventDefault();
  });
  aimZone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== aimId) return;
    const dx = e.clientX - App.aimStick.ox;
    const dy = e.clientY - App.aimStick.oy;
    if (Math.hypot(dx, dy) > 12) App.aimAngle = Math.atan2(dy, dx);
    e.preventDefault();
  });
  function endAim(e) {
    if (e.pointerId !== aimId) return;
    aimId = null;
    App.aimStick.active = false;
  }
  aimZone.addEventListener('pointerup', endAim);
  aimZone.addEventListener('pointercancel', endAim);

  const btnFire = $('btnFire');
  btnFire.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    btnFire.setPointerCapture(e.pointerId);
    App.firing = true;
    btnFire.classList.add('down');
    Sfx.init(); Sfx.resume();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => {
    btnFire.addEventListener(ev, () => {
      App.firing = false;
      btnFire.classList.remove('down');
    });
  });

  $('btnCreate').addEventListener('click', () => {
    const name = getPlayerName();
    localStorage.setItem(NAME_KEY, name);
    net.setName(name);
    if (!net.connected) { toast('Sunucuya bağlanılıyor…'); return; }
    net.send({ t: 'createRoom', name: $('inpRoomName').value.trim() });
  });

  $('btnJoin').addEventListener('click', () => {
    const code = $('inpCode').value.trim().toUpperCase();
    if (code.length < 4) { toast('4 haneli oda kodu girin'); return; }
    const name = getPlayerName();
    localStorage.setItem(NAME_KEY, name);
    net.setName(name);
    if (!net.connected) { toast('Sunucuya bağlanılıyor…'); return; }
    net.send({ t: 'joinRoom', code });
  });

  $('inpCode').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btnJoin').click();
  });

  $('roomList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-join]');
    if (!btn) return;
    const name = getPlayerName();
    localStorage.setItem(NAME_KEY, name);
    net.setName(name);
    net.send({ t: 'joinRoom', code: btn.dataset.join });
  });

  $('btnCopy').addEventListener('click', () => {
    const code = $('roomCode').textContent;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(code).then(() => toast('Oda kodu kopyalandı: ' + code));
    } else {
      toast('Oda kodu: ' + code);
    }
  });

  $('btnReady').addEventListener('click', () => {
    net.send({ t: 'ready', ready: !App.ready });
  });

  $('btnStart').addEventListener('click', () => {
    net.send({ t: 'start' });
  });

  $('btnLeave').addEventListener('click', () => {
    net.send({ t: 'leaveRoom' });
    goLobby();
  });

  $('btnRematch').addEventListener('click', () => {
    net.send({ t: 'rematch' });
    toast('Rakip de hazır olduğunda yeni maç başlar');
  });

  $('btnBackLobby').addEventListener('click', () => {
    net.send({ t: 'leaveRoom' });
    goLobby();
  });

  function readLocalInput() {
    let f = 0, t = 0;
    if (keys['KeyW'] || keys['ArrowUp']) f += 1;
    if (keys['KeyS'] || keys['ArrowDown']) f -= 1;
    if (keys['KeyA'] || keys['ArrowLeft']) t -= 1;
    if (keys['KeyD'] || keys['ArrowRight']) t += 1;
    if (App.stick.active) {
      f = -App.stick.y;
      t = App.stick.x;
      if (Math.abs(f) < 0.14) f = 0;
      if (Math.abs(t) < 0.14) t = 0;
    }
    return { f, t };
  }

  function sendInput() {
    const inp = readLocalInput();
    net.send({
      t: 'input',
      f: Math.round(inp.f * 100) / 100,
      tn: Math.round(inp.t * 100) / 100,
      a: App.aimAngle,
      fire: !!(App.firing || keys['Space'])
    });
  }

  function updateAim() {
    if (App.isTouch) return;
    const meScreen = R.worldToScreen(App.local.x, App.local.y);
    const dx = App.mouseX - meScreen.x;
    const dy = App.mouseY - meScreen.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) {
      App.aimAngle = Math.atan2(dy, dx);
    }
  }

  function updateLocal(dt) {
    const meSnap = App.playersById[App.me];
    if (!meSnap) return;
    const L = App.local;
    if (meSnap.d) { L.dead = true; return; }
    L.dead = false;
    const effects = (meSnap.ef && meSnap.ef.indexOf('speed') >= 0) ? { speed: 1 } : null;
    const inp = readLocalInput();
    S.updateTank(L, inp, dt, App.match.map, effects);
    L.turret = App.aimAngle;
  }

  function updateEnemy(dt) {
    const snap = App.enemyId ? App.playersById[App.enemyId] : null;
    const e = App.enemyRender;
    if (!snap) return;
    if (!e.init || snap.d) {
      e.x = snap.x; e.y = snap.y;
      e.angle = snap.a; e.turret = snap.tu;
      e.init = true;
      return;
    }
    const k = 1 - Math.exp(-20 * dt);
    e.x += (snap.x - e.x) * k;
    e.y += (snap.y - e.y) * k;
    e.angle += shortAngle(snap.a - e.angle) * k;
    e.turret = snap.tu;
  }

  let lastT = performance.now();
  let pingTimer = 0;

  function loop(now) {
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    if (App.screen === 'game' && App.match) {
      updateAim();
      updateLocal(dt);
      updateEnemy(dt);
      for (const b of App.bullets) {
        b.x += b.vx * dt;
        b.y += b.vy * dt;
      }
      App.inputTimer += dt;
      if (App.inputTimer >= 1 / 30) {
        App.inputTimer = 0;
        sendInput();
      }
      pingTimer += dt;
      if (pingTimer > 1.5) {
        pingTimer = 0;
        net.send({ t: 'ping', ts: performance.now() });
      }
    }
    R.update(dt);
    R.render(dt, App);
    requestAnimationFrame(loop);
  }

  document.addEventListener('contextmenu', (e) => {
    if (e.target.tagName !== 'INPUT') e.preventDefault();
  });
  document.addEventListener('touchstart', () => { Sfx.init(); Sfx.resume(); }, { passive: true });

  window.addEventListener('beforeunload', () => {
    if (App.screen === 'room' || App.screen === 'game' || App.screen === 'over') {
      net.send({ t: 'leaveRoom' });
    }
  });

  net.connect();
  showPanel('lobby');
  requestAnimationFrame(loop);
})();
