(function (global) {
  'use strict';
  const S = global.Shared;

  const COLORS = {
    me:    { light: '#8ee6ff', mid: '#2b8fd6', dark: '#0d3d63', glow: '#35d0ff' },
    enemy: { light: '#ffc79a', mid: '#e0522f', dark: '#6b1f12', glow: '#ff6b3d' }
  };

  function roundRect(g, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }

  function shortAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dpr = 1;
      this.w = 0; this.h = 0;
      this.cam = { x: S.WORLD_W / 2, y: S.WORLD_H / 2, scale: 1, shakeX: 0, shakeY: 0, shake: 0 };
      this.particles = [];
      this.floor = null;
      this.time = 0;
      this.resize();
      window.addEventListener('resize', () => this.resize());
      window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 250));
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.dpr = dpr;
      this.w = window.innerWidth;
      this.h = window.innerHeight;
      this.canvas.width = Math.max(1, Math.floor(this.w * dpr));
      this.canvas.height = Math.max(1, Math.floor(this.h * dpr));
      this.canvas.style.width = this.w + 'px';
      this.canvas.style.height = this.h + 'px';
    }

    getScale() {
      const s = Math.min(this.w / 1280, this.h / 800);
      return Math.max(0.42, Math.min(1.35, s));
    }

    worldToScreen(x, y) {
      return {
        x: (x - this.cam.x) * this.cam.scale + this.w / 2 + this.cam.shakeX,
        y: (y - this.cam.y) * this.cam.scale + this.h / 2 + this.cam.shakeY
      };
    }

    screenToWorld(x, y) {
      return {
        x: (x - this.w / 2 - this.cam.shakeX) / this.cam.scale + this.cam.x,
        y: (y - this.h / 2 - this.cam.shakeY) / this.cam.scale + this.cam.y
      };
    }

    buildFloor(map) {
      const c = document.createElement('canvas');
      c.width = S.WORLD_W;
      c.height = S.WORLD_H;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, S.WORLD_W, S.WORLD_H);
      grad.addColorStop(0, '#141a23');
      grad.addColorStop(0.5, '#10151d');
      grad.addColorStop(1, '#0c1017');
      g.fillStyle = grad;
      g.fillRect(0, 0, S.WORLD_W, S.WORLD_H);
      for (let r = 0; r < S.ROWS; r++) {
        for (let c2 = 0; c2 < S.COLS; c2++) {
          const x = c2 * S.TILE, y = r * S.TILE;
          g.fillStyle = ((r + c2) % 2 === 0) ? 'rgba(255,255,255,0.013)' : 'rgba(0,0,0,0.07)';
          g.fillRect(x, y, S.TILE, S.TILE);
          g.strokeStyle = 'rgba(110,190,255,0.032)';
          g.lineWidth = 1;
          g.strokeRect(x + 0.5, y + 0.5, S.TILE - 1, S.TILE - 1);
        }
      }
      g.save();
      g.strokeStyle = 'rgba(53,208,255,0.10)';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(S.WORLD_W / 2, S.WORLD_H / 2, 120, 0, Math.PI * 2);
      g.stroke();
      g.beginPath();
      g.arc(S.WORLD_W / 2, S.WORLD_H / 2, 34, 0, Math.PI * 2);
      g.stroke();
      g.restore();
      for (const sp of S.SPAWNS) {
        g.save();
        g.strokeStyle = 'rgba(53,208,255,0.16)';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(sp.x, sp.y, 42, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
      const vg = g.createRadialGradient(
        S.WORLD_W / 2, S.WORLD_H / 2, S.WORLD_H * 0.25,
        S.WORLD_W / 2, S.WORLD_H / 2, S.WORLD_W * 0.75
      );
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(0,0,0,0.55)');
      g.fillStyle = vg;
      g.fillRect(0, 0, S.WORLD_W, S.WORLD_H);
      this.floor = c;
    }

    burst(x, y, count, opt) {
      if (this.particles.length > 900) return;
      const speed = opt.speed || 120;
      const life = opt.life || 0.5;
      const size = opt.size || 3;
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = speed * (0.25 + Math.random() * 0.85);
        this.particles.push({
          x, y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: life * (0.55 + Math.random() * 0.8),
          max: life,
          size: size * (0.5 + Math.random()),
          color: opt.color || '#ffb347',
          drag: opt.drag === undefined ? 3.2 : opt.drag,
          glow: opt.glow !== false
        });
      }
    }

    shake(amount) {
      this.cam.shake = Math.min(16, this.cam.shake + amount);
    }

    drawWall(g, type, x, y) {
      if (type === S.BRICK) {
        g.fillStyle = '#4a1c19';
        g.fillRect(x, y, S.TILE, S.TILE);
        const bw = S.TILE / 2, bh = S.TILE / 4;
        for (let r = 0; r < 4; r++) {
          const off = (r % 2) ? bw / 2 : 0;
          for (let c = -1; c < 3; c++) {
            const bx = x + c * bw + off;
            const by = y + r * bh;
            const x0 = Math.max(x + 1, bx + 1);
            const x1 = Math.min(x + S.TILE - 1, bx + bw - 2);
            if (x1 <= x0) continue;
            const gg = g.createLinearGradient(0, by + 1, 0, by + bh - 2);
            gg.addColorStop(0, '#b8503f');
            gg.addColorStop(1, '#8a3529');
            g.fillStyle = gg;
            g.fillRect(x0, by + 1, x1 - x0, bh - 3);
          }
        }
        g.fillStyle = 'rgba(0,0,0,0.35)';
        g.fillRect(x, y + S.TILE - 3, S.TILE, 3);
      } else if (type === S.CONCRETE) {
        const gg = g.createLinearGradient(x, y, x, y + S.TILE);
        gg.addColorStop(0, '#6d7783');
        gg.addColorStop(1, '#3b424c');
        g.fillStyle = gg;
        g.fillRect(x, y, S.TILE, S.TILE);
        g.fillStyle = 'rgba(255,255,255,0.09)';
        g.fillRect(x + 3, y + 3, S.TILE - 6, 4);
        g.strokeStyle = 'rgba(0,0,0,0.4)';
        g.lineWidth = 1;
        g.strokeRect(x + 0.5, y + 0.5, S.TILE - 1, S.TILE - 1);
        g.fillStyle = 'rgba(0,0,0,0.3)';
        g.fillRect(x, y + S.TILE - 4, S.TILE, 4);
      } else if (type === S.METAL) {
        const gg = g.createLinearGradient(x, y, x + S.TILE, y + S.TILE);
        gg.addColorStop(0, '#5d6d82');
        gg.addColorStop(0.5, '#3a4757');
        gg.addColorStop(1, '#252e3a');
        g.fillStyle = gg;
        g.fillRect(x, y, S.TILE, S.TILE);
        g.fillStyle = 'rgba(190,225,255,0.28)';
        [[9, 9], [S.TILE - 9, 9], [9, S.TILE - 9], [S.TILE - 9, S.TILE - 9]].forEach(function (o) {
          g.beginPath();
          g.arc(x + o[0], y + o[1], 2.6, 0, Math.PI * 2);
          g.fill();
        });
        g.strokeStyle = 'rgba(150,210,255,0.20)';
        g.lineWidth = 2;
        g.strokeRect(x + 2, y + 2, S.TILE - 4, S.TILE - 4);
        g.fillStyle = 'rgba(0,0,0,0.35)';
        g.fillRect(x, y + S.TILE - 4, S.TILE, 4);
      }
    }

    drawPowerup(g, pu, t) {
      const info = S.PU_INFO[pu.ty] || S.PU_INFO.speed;
      const bob = Math.sin(t * 2.2 + pu.i) * 3;
      const x = pu.x, y = pu.y + bob;
      g.save();
      const rg = g.createRadialGradient(x, y, 2, x, y, 34);
      rg.addColorStop(0, info.color + 'cc');
      rg.addColorStop(0.4, info.color + '44');
      rg.addColorStop(1, info.color + '00');
      g.fillStyle = rg;
      g.beginPath();
      g.arc(x, y, 34, 0, Math.PI * 2);
      g.fill();
      g.translate(x, y);
      g.rotate(t * 1.1 + pu.i);
      g.fillStyle = 'rgba(8,12,18,0.85)';
      g.strokeStyle = info.color;
      g.lineWidth = 2.4;
      roundRect(g, -15, -15, 30, 30, 8);
      g.fill();
      g.stroke();
      g.restore();
      g.save();
      g.translate(x, y);
      g.fillStyle = info.color;
      g.font = 'bold 17px system-ui,sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(info.icon, 0, 1);
      g.restore();
    }

    drawTank(g, p, colors, opts) {
      const t = this.time;
      g.save();
      g.translate(p.x, p.y);
      if (p.sh) {
        g.save();
        g.strokeStyle = 'rgba(56,189,248,' + (0.55 + Math.sin(t * 8) * 0.25) + ')';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(0, 0, 28 + Math.sin(t * 5) * 1.5, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
      g.save();
      g.rotate(p.angle);
      g.fillStyle = 'rgba(0,0,0,0.38)';
      g.beginPath();
      g.ellipse(2, 4, 26, 21, 0, 0, Math.PI * 2);
      g.fill();
      g.restore();
      g.save();
      g.rotate(p.angle);
      g.fillStyle = '#1a2029';
      roundRect(g, -20, -21, 40, 10, 3); g.fill();
      roundRect(g, -20, 11, 40, 10, 3); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.06)';
      for (let i = -17; i < 18; i += 6) {
        g.fillRect(i, -21, 2, 10);
        g.fillRect(i, 11, 2, 10);
      }
      const hg = g.createLinearGradient(0, -16, 0, 16);
      hg.addColorStop(0, colors.light);
      hg.addColorStop(0.5, colors.mid);
      hg.addColorStop(1, colors.dark);
      g.fillStyle = hg;
      roundRect(g, -19, -14, 38, 28, 7);
      g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.5)';
      g.lineWidth = 1.5;
      g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.16)';
      roundRect(g, -14, -11, 28, 6, 3);
      g.fill();
      g.restore();
      g.save();
      g.rotate(p.turret);
      const bg = g.createLinearGradient(0, -5, 0, 5);
      bg.addColorStop(0, '#d5dee9');
      bg.addColorStop(0.5, '#8d99a9');
      bg.addColorStop(1, '#57616f');
      g.fillStyle = bg;
      roundRect(g, 6, -4.5, 30, 9, 3);
      g.fill();
      g.fillStyle = '#333c48';
      g.fillRect(33, -6, 6, 12);
      const tg = g.createRadialGradient(-4, -6, 2, 0, 0, 17);
      tg.addColorStop(0, colors.light);
      tg.addColorStop(1, colors.dark);
      g.fillStyle = tg;
      g.beginPath();
      g.arc(0, 0, 15, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.5)';
      g.lineWidth = 2;
      g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.20)';
      g.beginPath();
      g.arc(-3, -4, 7.5, 0, Math.PI * 2);
      g.fill();
      g.restore();
      g.restore();
      if (!p.dead && p.hp < S.TANK.maxHp) {
        const w = 42, h = 5;
        const x = p.x - w / 2, y = p.y - 34;
        g.fillStyle = 'rgba(0,0,0,0.6)';
        roundRect(g, x - 1, y - 1, w + 2, h + 2, 3); g.fill();
        const f = Math.max(0, p.hp / S.TANK.maxHp);
        g.fillStyle = f > 0.55 ? '#3ddc97' : f > 0.28 ? '#ffc857' : '#ff5a4d';
        roundRect(g, x, y, w * f, h, 2); g.fill();
      }
      if (opts && opts.name) {
        g.save();
        g.font = 'bold 11px system-ui,sans-serif';
        g.textAlign = 'center';
        g.fillStyle = 'rgba(0,0,0,0.55)';
        g.fillText(opts.name, p.x + 1, p.y - 41 + 1);
        g.fillStyle = colors.light;
        g.fillText(opts.name, p.x, p.y - 41);
        g.restore();
      }
    }

    render(dt, App) {
      this.time += dt;
      const g = this.ctx;
      const dpr = this.dpr;
      const w = this.w, h = this.h;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);

      const inGame = App.screen === 'game' || App.screen === 'over';
      if (!inGame || !App.match) {
        const bg = g.createRadialGradient(w / 2, h * 0.35, 40, w / 2, h * 0.35, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#152030');
        bg.addColorStop(1, '#05080d');
        g.fillStyle = bg;
        g.fillRect(0, 0, w, h);
        return;
      }

      const scale = this.getScale();
      this.cam.scale = scale;
      const viewW = w / scale, viewH = h / scale;
      const focus = App.local;
      let tx = focus.x + Math.cos(App.aimAngle) * 46;
      let ty = focus.y + Math.sin(App.aimAngle) * 46;
      if (viewW >= S.WORLD_W) tx = S.WORLD_W / 2;
      else tx = Math.max(viewW / 2, Math.min(S.WORLD_W - viewW / 2, tx));
      if (viewH >= S.WORLD_H) ty = S.WORLD_H / 2;
      else ty = Math.max(viewH / 2, Math.min(S.WORLD_H - viewH / 2, ty));
      const k = 1 - Math.exp(-9 * dt);
      if (!this._camInit) { this.cam.x = tx; this.cam.y = ty; this._camInit = true; }
      else { this.cam.x += (tx - this.cam.x) * k; this.cam.y += (ty - this.cam.y) * k; }
      this.cam.shake *= Math.pow(0.0015, dt);
      if (this.cam.shake < 0.15) this.cam.shake = 0;
      this.cam.shakeX = (Math.random() * 2 - 1) * this.cam.shake;
      this.cam.shakeY = (Math.random() * 2 - 1) * this.cam.shake;

      g.save();
      g.translate(w / 2 + this.cam.shakeX, h / 2 + this.cam.shakeY);
      g.scale(scale, scale);
      g.translate(-this.cam.x, -this.cam.y);
      if (this.floor) g.drawImage(this.floor, 0, 0);

      const c0 = Math.max(0, Math.floor((this.cam.x - viewW / 2) / S.TILE) - 1);
      const c1 = Math.min(S.COLS - 1, Math.ceil((this.cam.x + viewW / 2) / S.TILE) + 1);
      const r0 = Math.max(0, Math.floor((this.cam.y - viewH / 2) / S.TILE) - 1);
      const r1 = Math.min(S.ROWS - 1, Math.ceil((this.cam.y + viewH / 2) / S.TILE) + 1);

      for (const pu of App.powerups) this.drawPowerup(g, pu, this.time);

      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const v = App.match.map[r * S.COLS + c];
          if (v !== S.EMPTY) this.drawWall(g, v, c * S.TILE, r * S.TILE);
        }
      }

      for (const b of App.bullets) {
        const owner = b.o === App.me ? COLORS.me : COLORS.enemy;
        const tx2 = b.x - b.vx * 0.028;
        const ty2 = b.y - b.vy * 0.028;
        const lg = g.createLinearGradient(tx2, ty2, b.x, b.y);
        lg.addColorStop(0, owner.glow + '00');
        lg.addColorStop(1, owner.glow + 'ee');
        g.strokeStyle = lg;
        g.lineWidth = b.p ? 6 : 4.5;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(tx2, ty2);
        g.lineTo(b.x, b.y);
        g.stroke();
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(b.x, b.y, S.BULLET.radius, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = owner.glow;
        g.globalAlpha = 0.5;
        g.beginPath();
        g.arc(b.x, b.y, S.BULLET.radius + 5, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
      }

      const enemySnap = App.playersById[App.enemyId];
      if (enemySnap && !enemySnap.d) {
        const e = App.enemyRender;
        this.drawTank(g, {
          x: e.x, y: e.y, angle: e.angle, turret: e.turret,
          hp: enemySnap.hp, sh: !!enemySnap.sh, dead: false
        }, COLORS.enemy, { name: enemySnap.name || 'RAKİP' });
      }

      if (!App.local.dead) {
        this.drawTank(g, {
          x: App.local.x, y: App.local.y,
          angle: App.local.angle, turret: App.aimAngle,
          hp: App.local.hp, sh: App.local.sh, dead: false
        }, COLORS.me, { name: App.localName || 'SEN' });
      }

      for (const p of this.particles) {
        const a = Math.max(0, p.life / p.max);
        g.globalAlpha = a;
        g.fillStyle = p.color;
        if (p.glow) { g.shadowColor = p.color; g.shadowBlur = 10; }
        g.beginPath();
        g.arc(p.x, p.y, p.size * (0.4 + a * 0.6), 0, Math.PI * 2);
        g.fill();
        g.shadowBlur = 0;
      }
      g.globalAlpha = 1;
      g.restore();

      const vg = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.78);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(0,0,0,0.55)');
      g.fillStyle = vg;
      g.fillRect(0, 0, w, h);

      if (!App.isTouch && App.screen === 'game') {
        const mx = App.mouseX, my = App.mouseY;
        g.save();
        g.strokeStyle = 'rgba(53,208,255,0.85)';
        g.lineWidth = 1.6;
        g.beginPath();
        g.arc(mx, my, 11, 0, Math.PI * 2);
        g.stroke();
        g.beginPath();
        g.moveTo(mx - 17, my); g.lineTo(mx - 5, my);
        g.moveTo(mx + 5, my); g.lineTo(mx + 17, my);
        g.moveTo(mx, my - 17); g.lineTo(mx, my - 5);
        g.moveTo(mx, my + 5); g.lineTo(mx, my + 17);
        g.stroke();
        g.fillStyle = 'rgba(53,208,255,0.9)';
        g.beginPath();
        g.arc(mx, my, 1.6, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }

      const es = App.playersById[App.enemyId];
      if (es && !es.d && App.screen === 'game') {
        const sp = this.worldToScreen(es.x, es.y);
        const m = 34;
        if (sp.x < m || sp.x > w - m || sp.y < m || sp.y > h - m) {
          const cx = w / 2, cy = h / 2;
          const ang = Math.atan2(sp.y - cy, sp.x - cx);
          const rx = Math.min(w / 2 - m, Math.abs(Math.cos(ang)) > 1e-4 ? Math.abs((w / 2 - m) / Math.cos(ang)) : 1e9);
          const ry = Math.min(h / 2 - m, Math.abs(Math.sin(ang)) > 1e-4 ? Math.abs((h / 2 - m) / Math.sin(ang)) : 1e9);
          const d = Math.min(rx, ry);
          const ix = cx + Math.cos(ang) * d;
          const iy = cy + Math.sin(ang) * d;
          g.save();
          g.translate(ix, iy);
          g.rotate(ang);
          g.fillStyle = 'rgba(255,107,61,0.9)';
          g.beginPath();
          g.moveTo(12, 0);
          g.lineTo(-8, -8);
          g.lineTo(-8, 8);
          g.closePath();
          g.fill();
          g.restore();
        }
      }
    }

    update(dt) {
      const ps = this.particles;
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i];
        p.life -= dt;
        if (p.life <= 0) { ps.splice(i, 1); continue; }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const damp = 1 - Math.min(0.95, p.drag * dt);
        p.vx *= damp;
        p.vy *= damp;
      }
    }
  }

  global.Renderer = Renderer;
  global.shortAngle = shortAngle;
})(window);
