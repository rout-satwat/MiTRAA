/*
 * MiTRAA interactive mascot — crisp artwork + real 3D tilt, springy physics & tap reactions.
 * States: idle, waving, thinking, happy, curious, speaking
 *
 *   const m = new Mascot(containerEl);
 *   m.setState('waving');
 *   m.on(fn)                 // fn('tap') on every tap
 *   m.getMouthScreenPos();   // {x, y} px relative to the container
 *
 * Interactions (work on any state):
 *   - move mouse / finger  -> penguin turns in 3D to look at you, light follows
 *   - tap                  -> cycles: hop, spin, wiggle, squish (+ heart/star burst)
 *   - drag                 -> stretch & lean, springs back like jelly when released
 *   - 5 quick taps         -> dizzy spin
 *   - left alone           -> looks around and does little hops now and then
 */

const lerp = (a, b, t) => a + (b - a) * t;
const ease = (k, dt) => 1 - Math.exp(-k * dt);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

const ACTIONS = ['hop', 'spin', 'wiggle', 'squish'];
const ACTION_LEN = { hop: 0.75, spin: 0.9, wiggle: 0.8, squish: 0.6, dizzy: 1.8, peek: 1.6, minihop: 0.5 };

export class Mascot {
  constructor(container) {
    this.container = container;
    this.state = 'idle';
    this.stateTime = 0;
    this.pointer = { x: 0, y: 0 };      // -1..1 relative to the mascot
    this.look = { x: 0, y: 0 };         // smoothed look direction
    this.elapsed = 0;
    this.listeners = [];
    this._last = performance.now();

    this.action = null;                  // { name, t }
    this.actionIdx = 0;
    this.tapTimes = [];
    this.idleClock = 0;
    this.nextIdleTrick = 6 + Math.random() * 4;

    // drag spring (offset in px + velocity)
    this.drag = { on: false, sx: 0, sy: 0, x: 0, y: 0, vx: 0, vy: 0, moved: false };
    this.squash = { v: 0, vel: 0 };     // springy squash after landing / release

    this._build();
    this._bindEvents();
    this._loop = this._loop.bind(this);
    this._raf = requestAnimationFrame(this._loop);
  }

  on(fn) { this.listeners.push(fn); }

  /* ------------------------------------------------------------ build */
  _build() {
    this.container.innerHTML = '';
    const src = new URL('../assets/mascot-cutout.png', import.meta.url).href;

    this.stage = document.createElement('div');
    this.stage.className = 'mascot-stage';

    this.shadow = document.createElement('div');
    this.shadow.className = 'mascot-shadow';
    this.stage.appendChild(this.shadow);

    this.mover = document.createElement('div');
    this.mover.className = 'mascot-mover';

    this.body = document.createElement('div');      // gets the 3D rotation
    this.body.className = 'mascot-body';

    this.img = document.createElement('img');
    this.img.className = 'mascot-img';
    this.img.src = src;
    this.img.alt = 'MiTRAA penguin mascot — tap or drag me!';
    this.img.draggable = false;
    this.img.decoding = 'async';
    this.body.appendChild(this.img);

    // glossy light that follows the pointer, clipped to the penguin's shape
    this.sheen = document.createElement('div');
    this.sheen.className = 'mascot-sheen';
    this.sheen.style.webkitMaskImage = this.sheen.style.maskImage = `url("${src}")`;
    this.body.appendChild(this.sheen);

    this.mover.appendChild(this.body);

    this.thoughts = [];
    for (let i = 0; i < 3; i++) {
      const b = document.createElement('span');
      b.className = 'mascot-thought';
      b.style.setProperty('--i', i);
      this.mover.appendChild(b);
      this.thoughts.push(b);
    }

    this.sparkles = [];
    for (let i = 0; i < 8; i++) {
      const s = document.createElement('span');
      s.className = 'mascot-sparkle';
      s.dataset.a = ((i / 8) * Math.PI * 2).toFixed(3);
      s.dataset.r = (42 + (i % 3) * 8).toFixed(1);
      this.mover.appendChild(s);
      this.sparkles.push(s);
    }

    this.rings = [];
    for (let i = 0; i < 3; i++) {
      const r = document.createElement('span');
      r.className = 'mascot-ring';
      this.mover.appendChild(r);
      this.rings.push(r);
    }

    this.stars = [];                                 // dizzy stars
    for (let i = 0; i < 4; i++) {
      const s = document.createElement('span');
      s.className = 'mascot-dizzy';
      s.textContent = i % 2 ? '★' : '✦';
      this.mover.appendChild(s);
      this.stars.push(s);
    }

    this.fx = document.createElement('div');        // burst particles layer
    this.fx.className = 'mascot-fx';
    this.stage.appendChild(this.mover);
    this.stage.appendChild(this.fx);
    this.container.appendChild(this.stage);
  }

  /* ----------------------------------------------------------- events */
  _bindEvents() {
    const toLocal = (e) => {
      const r = this.img.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const span = Math.max(r.width, 200) * 1.4;
      return { x: clamp((e.clientX - cx) / span, -1, 1), y: clamp((e.clientY - cy) / span, -1, 1) };
    };

    window.addEventListener('pointermove', (e) => {
      const p = toLocal(e);
      this.pointer.x = p.x; this.pointer.y = p.y;
      this.idleClock = 0;
      if (this.drag.on) {
        const dx = e.clientX - this.drag.sx, dy = e.clientY - this.drag.sy;
        if (Math.hypot(dx, dy) > 8) this.drag.moved = true;
        // rubber-band: the further you pull, the harder it resists
        this.drag.x = Math.sign(dx) * Math.min(90, Math.abs(dx) * 0.45);
        this.drag.y = Math.sign(dy) * Math.min(70, Math.abs(dy) * 0.4);
      }
    }, { passive: true });

    this.img.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.drag.on = true; this.drag.moved = false;
      this.drag.sx = e.clientX; this.drag.sy = e.clientY;
      this.squash.v = -0.08;                          // little press-in
      this.img.setPointerCapture?.(e.pointerId);
    });

    const release = (e) => {
      if (!this.drag.on) return;
      this.drag.on = false;
      if (this.drag.moved) {
        // fling back: spring takes it from here, plus a boing
        this.squash.vel += 2.2;
        this._burst(e, ['✨'], 4);
      } else {
        this._tap(e);
      }
    };
    this.img.addEventListener('pointerup', release);
    this.img.addEventListener('pointercancel', () => { this.drag.on = false; });

    // keyboard access
    this.img.tabIndex = 0;
    this.img.setAttribute('role', 'button');
    this.img.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this._tap(null); }
    });
  }

  _tap(e) {
    const now = performance.now();
    this.tapTimes = this.tapTimes.filter((t) => now - t < 2000);
    this.tapTimes.push(now);

    if (this.tapTimes.length >= 5) {
      this.tapTimes = [];
      this._play('dizzy');
      this._burst(e, ['💫', '⭐', '✨'], 8);
    } else {
      this._play(ACTIONS[this.actionIdx++ % ACTIONS.length]);
      this._burst(e, ['💜', '⭐', '✨', '💖'], 6);
    }
    navigator.vibrate?.(12);
    this.listeners.forEach((fn) => fn('tap'));
  }

  _play(name) {
    if (REDUCED && name !== 'squish') name = 'squish';
    this.action = { name, t: 0 };
  }

  /** Emoji burst from the tap point (or the chest when triggered by keyboard). */
  _burst(e, glyphs, n) {
    if (REDUCED) return;
    const cr = this.container.getBoundingClientRect();
    const ir = this.img.getBoundingClientRect();
    const x = e && e.clientX ? e.clientX - cr.left : ir.left - cr.left + ir.width / 2;
    const y = e && e.clientY ? e.clientY - cr.top : ir.top - cr.top + ir.height / 2;
    for (let i = 0; i < n; i++) {
      const p = document.createElement('span');
      p.className = 'mascot-particle';
      p.textContent = glyphs[i % glyphs.length];
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.4;
      const dist = 60 + Math.random() * 70;
      p.style.left = `${x}px`;
      p.style.top = `${y}px`;
      p.style.setProperty('--dx', `${(Math.cos(ang) * dist).toFixed(0)}px`);
      p.style.setProperty('--dy', `${(Math.sin(ang) * dist).toFixed(0)}px`);
      p.style.setProperty('--rot', `${((Math.random() - 0.5) * 120).toFixed(0)}deg`);
      p.style.animationDelay = `${(i * 25)}ms`;
      this.fx.appendChild(p);
      setTimeout(() => p.remove(), 1100 + i * 25);
    }
  }

  setState(name) {
    if (name === this.state) return;
    this.state = name;
    this.stateTime = 0;
  }

  getMouthScreenPos() {
    const cr = this.container.getBoundingClientRect();
    const ir = this.img.getBoundingClientRect();
    if (!ir.width || !ir.height) return { x: cr.width * 0.5, y: cr.height * 0.42 };
    return { x: ir.left - cr.left + ir.width * 0.435, y: ir.top - cr.top + ir.height * 0.39 };
  }

  getHeadScreenPos() {
    const cr = this.container.getBoundingClientRect();
    const ir = this.img.getBoundingClientRect();
    if (!ir.width || !ir.height) return { x: cr.width * 0.5, y: cr.height * 0.3 };
    return { x: ir.left - cr.left + ir.width * 0.5, y: ir.top - cr.top + ir.height * 0.28 };
  }

  /* ------------------------------------------------------------ poses */
  _pose(t) {
    const st = this.stateTime;
    const p = { y: 0, rot: 0, sx: 1, sy: 1, scale: 1, ry: 0, thoughts: 0, sparkles: 0, rings: 0, dizzy: 0 };

    const breathe = Math.sin(t * 2.2) * 0.02;
    p.sx = 1 - breathe * 0.5;
    p.sy = 1 + breathe;

    switch (this.state) {
      case 'waving':
        p.y = -Math.abs(Math.sin(st * 4.5)) * 12;
        p.rot = Math.sin(st * 5.0) * 6;
        p.ry = Math.sin(st * 2.5) * 10;
        p.sy += Math.abs(Math.sin(st * 4.5)) * 0.03;
        break;
      case 'thinking':
        p.rot = -7 + Math.sin(st * 1.6) * 2;
        p.ry = -12;
        p.y = Math.sin(st * 1.5) * 3;
        p.thoughts = 1;
        break;
      case 'happy':
        p.y = -Math.abs(Math.sin(st * 8.5)) * 30;
        p.rot = Math.sin(st * 8.5) * 6;
        p.sy += Math.sin(st * 17) * 0.05;
        p.sx -= Math.sin(st * 17) * 0.04;
        p.sparkles = 1;
        break;
      case 'curious':
        p.rot = 6 + Math.sin(st * 1.8) * 2;
        p.ry = 14;
        p.scale = 1.05;
        p.y = -3 + Math.sin(st * 2.2) * 2;
        break;
      case 'speaking':
        p.y = -Math.abs(Math.sin(st * 7.0)) * 9;
        p.rot = Math.sin(st * 3.5) * 3.5;
        p.ry = Math.sin(st * 1.7) * 8;
        p.sy += Math.abs(Math.sin(st * 12)) * 0.035;
        p.sx -= Math.abs(Math.sin(st * 12)) * 0.025;
        p.rings = 1;
        break;
      default: // idle
        p.rot = Math.sin(t * 1.1) * 2.5;
        p.y = Math.sin(t * 2.2) * 4;
    }

    // one-shot actions layered on top of the state
    const a = this.action;
    if (a) {
      const k = clamp(a.t / ACTION_LEN[a.name], 0, 1);
      const bell = Math.sin(k * Math.PI);
      switch (a.name) {
        case 'hop':
          p.y -= bell * 60;
          p.sy += (k < 0.15 ? -0.12 : bell * 0.08);
          p.sx -= (k < 0.15 ? -0.1 : bell * 0.06);
          break;
        case 'minihop':
          p.y -= bell * 18;
          break;
        case 'spin':
          p.ry += 360 * (1 - Math.pow(1 - k, 3));
          p.y -= bell * 25;
          break;
        case 'wiggle':
          p.rot += Math.sin(k * Math.PI * 8) * 12 * (1 - k);
          p.sx += Math.sin(k * Math.PI * 8) * 0.04 * (1 - k);
          break;
        case 'squish':
          p.sy -= bell * 0.22;
          p.sx += bell * 0.18;
          break;
        case 'peek':
          p.ry += bell * 28 * (k < 0.5 ? 1 : -1);
          p.rot += bell * 5;
          break;
        case 'dizzy':
          p.rot += Math.sin(k * Math.PI * 6) * 14 * (1 - k);
          p.ry += 720 * (1 - Math.pow(1 - Math.min(1, k * 1.6), 3));
          p.dizzy = 1;
          break;
      }
      if (k >= 1) {
        if (a.name === 'hop' || a.name === 'spin') this.squash.vel -= 1.6;   // landing boing
        this.action = null;
      }
    }
    return p;
  }

  /* ------------------------------------------------------------- loop */
  _loop() {
    const now = performance.now();
    const dt = Math.min((now - this._last) / 1000, 0.05);
    this._last = now;
    this.elapsed += dt;
    this.stateTime += dt;
    if (this.action) this.action.t += dt;
    const t = this.elapsed;

    // idle tricks so it never feels static
    this.idleClock += dt;
    if (this.state === 'idle' && !this.action && this.idleClock > this.nextIdleTrick) {
      this._play(Math.random() < 0.5 ? 'peek' : 'minihop');
      this.idleClock = 0;
      this.nextIdleTrick = 6 + Math.random() * 5;
    }

    const p = this._pose(t);
    const k = ease(12, dt);
    this.cur = this.cur || { ...p };
    const c = this.cur;
    for (const key of Object.keys(p)) {
      // rotations from actions must track exactly, everything else eases
      c[key] = key === 'ry' && this.action ? p[key] : lerp(c[key], p[key], k);
    }
    if (!this.action && Math.abs(c.ry) > 180) c.ry = (((c.ry + 180) % 360) + 360) % 360 - 180;   // unwind after spins

    // look-at-pointer (when not being dragged): real 3D turn
    const lk = ease(6, dt);
    this.look.x = lerp(this.look.x, this.pointer.x, lk);
    this.look.y = lerp(this.look.y, this.pointer.y, lk);

    // drag spring (Hooke + damping) when released
    const d = this.drag;
    if (!d.on) {
      const ax = -170 * d.x - 14 * d.vx, ay = -170 * d.y - 14 * d.vy;
      d.vx += ax * dt; d.vy += ay * dt;
      d.x += d.vx * dt; d.y += d.vy * dt;
    }
    // squash spring
    const sq = this.squash;
    sq.vel += (-220 * sq.v - 12 * sq.vel) * dt;
    sq.v += sq.vel * dt;

    const stretch = Math.hypot(d.x, d.y) / 300;
    const lean = d.x * 0.18;
    const sy = c.sy * (1 + sq.v + stretch * 0.4);
    const sx = c.sx * (1 - sq.v * 0.8 - stretch * 0.15);

    this.mover.style.transform =
      `translate3d(${(d.x + this.look.x * 6).toFixed(2)}px, ${(c.y + d.y + this.look.y * 4).toFixed(2)}px, 0) ` +
      `rotate(${(c.rot + lean).toFixed(2)}deg) ` +
      `scale(${(sx * c.scale).toFixed(4)}, ${(sy * c.scale).toFixed(4)})`;

    const rotY = c.ry + this.look.x * 22;
    const rotX = -this.look.y * 14;
    this.body.style.transform = `rotateY(${rotY.toFixed(2)}deg) rotateX(${rotX.toFixed(2)}deg)`;

    // light follows pointer; dims when penguin faces away
    const facing = Math.abs(Math.cos((rotY * Math.PI) / 180));
    this.sheen.style.setProperty('--lx', `${(50 + this.look.x * 35).toFixed(1)}%`);
    this.sheen.style.setProperty('--ly', `${(30 + this.look.y * 30).toFixed(1)}%`);
    this.sheen.style.opacity = (0.55 * facing).toFixed(3);
    this.img.style.filter =
      `drop-shadow(${(-this.look.x * 10).toFixed(1)}px 16px 24px rgba(74,63,194,.22)) brightness(${(0.9 + 0.1 * facing).toFixed(3)})`;

    const lift = c.y + d.y;
    const shadowScale = clamp(1 + lift * 0.008, 0.5, 1.15);
    this.shadow.style.transform = `translateX(calc(-50% + ${(d.x * 0.6).toFixed(1)}px)) scale(${shadowScale.toFixed(3)})`;
    this.shadow.style.opacity = (0.25 * shadowScale).toFixed(3);

    this.thoughts.forEach((b, i) => {
      const phase = (t * 0.65 + i * 0.25) % 1;
      b.style.opacity = (c.thoughts * (0.65 + 0.35 * Math.sin(t * 3 + i))).toFixed(3);
      b.style.transform = `translateY(${(-phase * 8).toFixed(1)}px)`;
    });

    this.sparkles.forEach((s, i) => {
      const a = parseFloat(s.dataset.a) + t * 1.4;
      const r = parseFloat(s.dataset.r);
      const pulse = 0.5 + 0.5 * Math.sin(t * 8 + i * 1.7);
      s.style.opacity = (c.sparkles * pulse).toFixed(3);
      s.style.transform = `translate(${(Math.cos(a) * r).toFixed(1)}%, ${(Math.sin(a) * r * 0.85).toFixed(1)}%) rotate(${(t * 90 + i * 45).toFixed(0)}deg) scale(${(0.7 + pulse * 0.5).toFixed(2)})`;
    });

    this.rings.forEach((r, i) => {
      const phase = (t * 1.2 + i / 3) % 1;
      r.style.opacity = (c.rings * (1 - phase) * 0.6).toFixed(3);
      r.style.transform = `translate(-50%, -50%) scale(${(0.4 + phase * 1.5).toFixed(2)})`;
    });

    this.stars.forEach((s, i) => {
      const a = t * 5 + (i / 4) * Math.PI * 2;
      s.style.opacity = c.dizzy.toFixed(3);
      s.style.transform = `translate(${(Math.cos(a) * 70).toFixed(1)}px, ${(Math.sin(a) * 16).toFixed(1)}px)`;
    });

    this._raf = requestAnimationFrame(this._loop);
  }
}
