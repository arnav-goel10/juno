// Juno voice indicator: a quiet, monochrome 22px glyph.
// idle = dot, listening/speaking = level bars, thinking = white arc, working = blue arc.
// Public API (unchanged): new Orb(canvas), setState, setLevelSource, start, stop.

const WHITE = [245, 245, 247];
const BLUE = [10, 132, 255];
const GREY = [110, 110, 115];

// Per-state targets: dot / bars / arc visibility, colour, and base opacity.
const PRESETS = {
  idle:      { dot: 1, bars: 0, arc: 0, blue: 0, alpha: 0.7, src: 'none' },
  listening: { dot: 0, bars: 1, arc: 0, blue: 0, alpha: 1,   src: 'mic' },
  thinking:  { dot: 0, bars: 0, arc: 1, blue: 0, alpha: 1,   src: 'none' },
  speaking:  { dot: 0, bars: 1, arc: 0, blue: 0, alpha: 1,   src: 'out' },
  operating: { dot: 0, bars: 0, arc: 1, blue: 1, alpha: 1,   src: 'none' },
  building:  { dot: 0, bars: 0, arc: 1, blue: 1, alpha: 1,   src: 'none' },
  offline:   { dot: 1, bars: 0, arc: 0, blue: 0, alpha: 0.35, src: 'none' },
};

const BAR_SHAPE = [0.55, 0.85, 1, 0.8, 0.5];

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Orb {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.state = 'idle';
    const p = PRESETS.idle;
    this.p = { dot: p.dot, bars: p.bars, arc: p.arc, blue: p.blue, alpha: p.alpha };
    this.levels = () => ({ mic: 0, out: 0 });
    this.mic = 0;
    this.out = 0;
    this.bars = BAR_SHAPE.map(() => 0);
    this.angle = 0;
    this.last = 0;
    this.raf = 0;
    this._frame = this._frame.bind(this);
    this._fit = this._fit.bind(this);
    this._fit();
    window.addEventListener('resize', this._fit);
    this._watchDpr();
  }

  setState(state) {
    if (PRESETS[state]) this.state = state;
  }

  setLevelSource(fn) {
    if (typeof fn === 'function') this.levels = fn;
  }

  start() {
    if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this._frame);
    }
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  _watchDpr() {
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onChange = () => { this._fit(); this._watchDpr(); };
    mq.addEventListener('change', onChange, { once: true });
  }

  _fit() {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    const cw = rect.width || 22;
    const ch = rect.height || 22;
    const w = Math.max(1, Math.round(cw * dpr));
    const h = Math.max(1, Math.round(ch * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    this.cssW = cw;
    this.cssH = ch;
  }

  _frame(now) {
    this.raf = requestAnimationFrame(this._frame);
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (!this.cssW || this.canvas.width < 2) this._fit();

    const target = PRESETS[this.state] || PRESETS.idle;
    const k = 1 - Math.exp(-dt * 14); // ~180ms crossfade
    for (const key of ['dot', 'bars', 'arc', 'blue', 'alpha']) this.p[key] = lerp(this.p[key], target[key], k);

    let lv = { mic: 0, out: 0 };
    try { lv = this.levels() || lv; } catch { /* ignore */ }
    const follow = (cur, next) => lerp(cur, clamp01(next || 0), 1 - Math.exp(-dt * (next > cur ? 22 : 8)));
    this.mic = follow(this.mic, lv.mic);
    this.out = follow(this.out, lv.out);

    const level = target.src === 'mic' ? this.mic : target.src === 'out' ? this.out : 0;
    const t = now / 1000;
    for (let i = 0; i < this.bars.length; i++) {
      // Quiet floor so bars never vanish, plus a little per-bar variation driven by the level.
      const wobble = 0.75 + 0.25 * Math.sin(t * 9 + i * 1.9);
      const want = 0.18 + 0.82 * clamp01(level * 1.8) * BAR_SHAPE[i] * wobble;
      this.bars[i] = lerp(this.bars[i], want, 1 - Math.exp(-dt * 20));
    }

    this.angle = (this.angle + dt * Math.PI * 2 * 1.1) % (Math.PI * 2);
    this._draw();
  }

  _draw() {
    const { ctx, p } = this;
    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = this.cssW;
    const H = this.cssH;
    const cx = W / 2;
    const cy = H / 2;
    const S = Math.min(W, H);
    const base = this.state === 'offline' ? GREY : WHITE;
    const col = [lerp(base[0], BLUE[0], p.blue), lerp(base[1], BLUE[1], p.blue), lerp(base[2], BLUE[2], p.blue)];
    const rgba = (a) => `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${a})`;

    // Idle dot (6px at 22px).
    if (p.dot > 0.01) {
      ctx.fillStyle = rgba(p.alpha * p.dot);
      ctx.beginPath();
      ctx.arc(cx, cy, (S * 3) / 22 * (0.6 + 0.4 * p.dot), 0, Math.PI * 2);
      ctx.fill();
    }

    // Level bars: 5 x 2px, rounded, centred.
    if (p.bars > 0.01) {
      const n = this.bars.length;
      const bw = (S * 2) / 22;
      const gap = (S * 2) / 22;
      const total = n * bw + (n - 1) * gap;
      const x0 = cx - total / 2;
      const maxH = S * 0.68;
      ctx.fillStyle = rgba(p.alpha * p.bars);
      for (let i = 0; i < n; i++) {
        const h = Math.max(bw, maxH * this.bars[i] * (0.4 + 0.6 * p.bars));
        const x = x0 + i * (bw + gap);
        const y = cy - h / 2;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, y, bw, h, bw / 2);
        else ctx.rect(x, y, bw, h);
        ctx.fill();
      }
    }

    // Rotating arc: 1.5px, ~100 degrees.
    if (p.arc > 0.01) {
      const r = S * 0.32;
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      ctx.strokeStyle = rgba(0.14 * p.arc);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = rgba(p.alpha * p.arc);
      ctx.beginPath();
      ctx.arc(cx, cy, r, this.angle, this.angle + Math.PI * 0.6);
      ctx.stroke();
    }
  }
}
