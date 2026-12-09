/*
 * MiTRAA animated mascot (uses the true mascot artwork with 2.5D motion & FX).
 * States: idle, waving, thinking, happy, curious, speaking
 *
 *   const m = new Mascot(containerEl);
 *   m.setState('waving');
 *   m.getMouthScreenPos();  // {x, y} in px, relative to the container
 */

const lerp = (a, b, t) => a + (b - a) * t;
const ease = (k, dt) => 1 - Math.exp(-k * dt);

export class Mascot {
  constructor(container) {
    this.container = container;
    this.state = 'idle';
    this.stateTime = 0;
    this.pointer = { x: 0, y: 0 };
    this._last = performance.now();
    this.elapsed = 0;
    this.listeners = [];
    this._raf = null;

    this._build();
    this._bindEvents();

    this._loop = this._loop.bind(this);
    this._raf = requestAnimationFrame(this._loop);
  }

  on(fn) {
    this.listeners.push(fn);
  }

  _build() {
    this.container.innerHTML = '';

    this.stage = document.createElement('div');
    this.stage.className = 'mascot-stage';

    this.shadow = document.createElement('div');
    this.shadow.className = 'mascot-shadow';
    this.stage.appendChild(this.shadow);

    this.mover = document.createElement('div');
    this.mover.className = 'mascot-mover';

    this.img = document.createElement('img');
    this.img.className = 'mascot-img';
    this.img.src = new URL('../assets/mascot-cutout.png', import.meta.url).href;
    this.img.alt = 'MiTRAA penguin mascot';
    this.img.draggable = false;
    this.mover.appendChild(this.img);

    // Thought bubbles (for 'thinking' state)
    this.thoughts = [];
    for (let i = 0; i < 3; i++) {
      const b = document.createElement('span');
      b.className = 'mascot-thought';
      b.style.setProperty('--i', i);
      this.mover.appendChild(b);
      this.thoughts.push(b);
    }

    // Sparkles (for 'happy' state)
    this.sparkles = [];
    for (let i = 0; i < 8; i++) {
      const s = document.createElement('span');
      s.className = 'mascot-sparkle';
      s.dataset.a = ((i / 8) * Math.PI * 2).toFixed(3);
      s.dataset.r = (42 + (i % 3) * 8).toFixed(1);
      this.mover.appendChild(s);
      this.sparkles.push(s);
    }

    // Sound-wave rings (for 'speaking' state)
    this.rings = [];
    for (let i = 0; i < 3; i++) {
      const r = document.createElement('span');
      r.className = 'mascot-ring';
      this.mover.appendChild(r);
      this.rings.push(r);
    }

    this.stage.appendChild(this.mover);
    this.container.appendChild(this.stage);
  }

  _bindEvents() {
    window.addEventListener('pointermove', (e) => {
      const r = this.container.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const nx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, -(((e.clientY - r.top) / r.height) * 2 - 1)));
      this.pointer.x = nx;
      this.pointer.y = ny;
    });

    this.img.addEventListener('pointerdown', () => {
      this.listeners.forEach((fn) => fn('tap'));
    });
  }

  setState(name) {
    if (name === this.state) return;
    this.state = name;
    this.stateTime = 0;
  }

  /** Mouth position in px relative to the container (for speech bubbles). */
  getMouthScreenPos() {
    const cr = this.container.getBoundingClientRect();
    const ir = this.img.getBoundingClientRect();
    if (!ir.width || !ir.height) {
      return { x: cr.width * 0.5, y: cr.height * 0.42 };
    }
    // Beak/mouth sits at ~43.5% X, ~39% Y of the cutout image
    return {
      x: ir.left - cr.left + ir.width * 0.435,
      y: ir.top - cr.top + ir.height * 0.39,
    };
  }

  /** Head center position in px relative to the container. */
  getHeadScreenPos() {
    const cr = this.container.getBoundingClientRect();
    const ir = this.img.getBoundingClientRect();
    if (!ir.width || !ir.height) {
      return { x: cr.width * 0.5, y: cr.height * 0.3 };
    }
    return {
      x: ir.left - cr.left + ir.width * 0.5,
      y: ir.top - cr.top + ir.height * 0.28,
    };
  }

  _pose(t) {
    const s = this.state;
    const st = this.stateTime;
    const p = {
      y: 0,
      rot: 0,
      sx: 1,
      sy: 1,
      scale: 1,
      thoughts: 0,
      sparkles: 0,
      rings: 0,
    };

    const breathe = Math.sin(t * 2.2) * 0.018;
    p.sx = 1 - breathe * 0.5;
    p.sy = 1 + breathe;

    switch (s) {
      case 'waving':
        p.y = -Math.abs(Math.sin(st * 4.5)) * 10;
        p.rot = Math.sin(st * 5.0) * 5.5;
        p.sy = 1 + Math.abs(Math.sin(st * 4.5)) * 0.03;
        p.sx = 1 - Math.abs(Math.sin(st * 4.5)) * 0.02;
        break;
      case 'thinking':
        p.rot = -6 + Math.sin(st * 1.6) * 2;
        p.y = Math.sin(st * 1.5) * 3;
        p.thoughts = 1;
        break;
      case 'happy':
        p.y = -Math.abs(Math.sin(st * 8.5)) * 28;
        p.rot = Math.sin(st * 8.5) * 5;
        p.sy = 1 + Math.sin(st * 17) * 0.05;
        p.sx = 1 - Math.sin(st * 17) * 0.04;
        p.sparkles = 1;
        break;
      case 'curious':
        p.rot = 5 + Math.sin(st * 1.8) * 2;
        p.scale = 1.05;
        p.y = -3 + Math.sin(st * 2.2) * 2;
        break;
      case 'speaking':
        p.y = -Math.abs(Math.sin(st * 7.0)) * 9;
        p.rot = Math.sin(st * 3.5) * 3.2;
        p.sy = 1 + Math.abs(Math.sin(st * 12)) * 0.035;
        p.sx = 1 - Math.abs(Math.sin(st * 12)) * 0.025;
        p.rings = 1;
        break;
      default: // idle
        p.rot = Math.sin(t * 1.1) * 2.0;
        p.y = Math.sin(t * 2.2) * 3;
    }
    return p;
  }

  _loop() {
    const now = performance.now();
    const dt = Math.min((now - this._last) / 1000, 0.05);
    this._last = now;
    this.elapsed += dt;
    const t = this.elapsed;
    this.stateTime += dt;

    const p = this._pose(t);
    const k = ease(10, dt);
    this.cur = this.cur || { ...p };
    const c = this.cur;

    for (const key of Object.keys(p)) {
      c[key] = lerp(c[key], p[key], k);
    }

    const tiltX = this.pointer.x * 3.5;
    const shiftX = this.pointer.x * 5;
    const shiftY = -this.pointer.y * 3;

    this.mover.style.transform =
      `translate3d(${shiftX.toFixed(2)}px, ${(c.y + shiftY).toFixed(2)}px, 0) ` +
      `rotate(${(c.rot + tiltX).toFixed(2)}deg) ` +
      `scale(${(c.sx * c.scale).toFixed(4)}, ${(c.sy * c.scale).toFixed(4)})`;

    const shadowScale = Math.max(0.65, 1 + c.y * 0.01);
    this.shadow.style.transform = `translateX(-50%) scale(${shadowScale.toFixed(3)})`;
    this.shadow.style.opacity = (0.22 * shadowScale).toFixed(3);

    // Thought bubbles
    this.thoughts.forEach((b, i) => {
      const phase = (t * 0.65 + i * 0.25) % 1;
      b.style.opacity = (c.thoughts * (0.65 + 0.35 * Math.sin(t * 3 + i))).toFixed(3);
      b.style.transform = `translateY(${(-phase * 8).toFixed(1)}px)`;
    });

    // Sparkles
    this.sparkles.forEach((s, i) => {
      const a = parseFloat(s.dataset.a) + t * 1.4;
      const r = parseFloat(s.dataset.r);
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r * 0.85;
      const pulse = 0.5 + 0.5 * Math.sin(t * 8 + i * 1.7);
      s.style.opacity = (c.sparkles * pulse).toFixed(3);
      s.style.transform = `translate(${x.toFixed(1)}%, ${y.toFixed(1)}%) rotate(${(t * 90 + i * 45).toFixed(0)}deg) scale(${(0.7 + pulse * 0.5).toFixed(2)})`;
    });

    // Sound rings near the beak
    this.rings.forEach((r, i) => {
      const phase = (t * 1.2 + i / 3) % 1;
      const sc = 0.4 + phase * 1.5;
      r.style.opacity = (c.rings * (1 - phase) * 0.6).toFixed(3);
      r.style.transform = `translate(-50%, -50%) scale(${sc.toFixed(2)})`;
    });

    this._raf = requestAnimationFrame(this._loop);
  }
}
