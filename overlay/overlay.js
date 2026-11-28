// Juno overlay: edge line, click rings, collaborator cursor with name tag, drag lines, cards.
// Never intercepts input; the window is click-through and every element has pointer-events none.

const body = document.body;
const canvas = document.getElementById('fx');
const ctx = canvas.getContext('2d');
const layer = document.getElementById('layer');
const chipLabel = document.getElementById('chip-label');
const chipCaption = document.getElementById('chip-caption');
const cursorEl = document.getElementById('cursor');
const cursorTag = document.getElementById('cursor-tag');
const cursorKeys = document.getElementById('cursor-keys');
const cardStacks = {
  right: document.getElementById('cards-right'),
  center: document.getElementById('cards-center'),
};

const BLUE = [10, 132, 255];

let dpr = 1;
let W = 0;
let H = 0;

function resize() {
  dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  kick();
}
window.addEventListener('resize', resize);

const now = () => performance.now();
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

let tickCtx = null;
function clickTick() {
  try {
    if (!tickCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      tickCtx = new AC();
    }
    if (tickCtx.state === 'suspended') tickCtx.resume().catch(() => {});
    const t0 = tickCtx.currentTime;
    const osc = tickCtx.createOscillator();
    const amp = tickCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1800, t0);
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.exponentialRampToValueAtTime(0.03, t0 + 0.003);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.025);
    osc.connect(amp);
    amp.connect(tickCtx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.035);
    osc.onended = () => {
      try { osc.disconnect(); amp.disconnect(); } catch { }
    };
  } catch { }
}

// ---------- state ----------

const ripples = [];   // {x, y, t0, dur, double, right}
const trails = [];    // {pts:[[x,y]], t0, draw, hold, fade}
const scrolls = [];   // {x, y, t0, dir}

const ghost = {
  x: 0, y: 0,
  fromX: 0, fromY: 0, toX: 0, toY: 0,
  t0: 0, dur: 1,
  visible: false, seen: 0, // last activity timestamp
  path: null, // optional polyline to follow (drag)
};

const GHOST_IDLE_MS = 1200;

function glideTo(x, y, dur = 220) {
  if (!ghost.visible) {
    ghost.x = x; ghost.y = y;
    ghost.visible = true;
  }
  ghost.path = null;
  ghost.fromX = ghost.x; ghost.fromY = ghost.y;
  ghost.toX = x; ghost.toY = y;
  ghost.t0 = now();
  const dist = Math.hypot(x - ghost.x, y - ghost.y);
  ghost.dur = dist < 1 ? 1 : Math.max(120, Math.min(dur, 120 + dist * 0.25));
  ghost.seen = now();
}

function followPath(pts, dur) {
  if (!pts.length) return;
  if (!ghost.visible) { ghost.x = pts[0][0]; ghost.y = pts[0][1]; ghost.visible = true; }
  ghost.path = pts;
  ghost.t0 = now();
  ghost.dur = dur;
  ghost.seen = now();
}

function pointOnPath(pts, t) {
  if (pts.length === 1) return pts[0];
  let total = 0;
  const segs = [];
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segs.push(l); total += l;
  }
  let d = total * t;
  for (let i = 0; i < segs.length; i++) {
    if (d <= segs[i] || i === segs.length - 1) {
      const k = segs[i] ? Math.min(1, d / segs[i]) : 1;
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k];
    }
    d -= segs[i];
  }
  return pts[pts.length - 1];
}

// ---------- DOM fx ----------

// Name tag text on the cursor ("Juno", or "Juno · typing “Hi Alan…”").
let tagTimer = 0;
function setTagText(text, holdMs = 0) {
  clearTimeout(tagTimer);
  cursorTag.textContent = text || 'Juno';
  if (holdMs > 0) tagTimer = setTimeout(() => { cursorTag.textContent = 'Juno'; }, holdMs);
}

let capsTimer = 0;
function showCursorKeys(caps) {
  clearTimeout(capsTimer);
  cursorKeys.textContent = '';
  for (const c of caps) {
    const cap = document.createElement('span');
    cap.className = 'cap';
    cap.textContent = c;
    cursorKeys.appendChild(cap);
  }
  void cursorKeys.offsetWidth;
  cursorKeys.classList.add('on');
  capsTimer = setTimeout(() => {
    cursorKeys.classList.remove('on');
    setTimeout(() => { if (!cursorKeys.classList.contains('on')) cursorKeys.textContent = ''; }, 200);
  }, 900);
}

let toastEl = null;
let toastTimer = null;

function toast(kind, contentNode, x, y, holdMs = 1800) {
  if (toastEl) { toastEl.remove(); toastEl = null; }
  clearTimeout(toastTimer);
  const el = document.createElement('div');
  el.className = 'toast';
  const k = document.createElement('span');
  k.className = 'k';
  k.textContent = kind;
  el.appendChild(k);
  el.appendChild(contentNode);
  layer.appendChild(el);
  const rect = el.getBoundingClientRect();
  let left = x + 18;
  let top = y + 22;
  if (left + rect.width > W - 12) left = Math.max(12, x - rect.width - 18);
  if (top + rect.height > H - 12) top = Math.max(12, y - rect.height - 18);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  requestAnimationFrame(() => el.classList.add('in'));
  toastEl = el;
  toastTimer = setTimeout(() => {
    el.classList.remove('in');
    setTimeout(() => el.remove(), 260);
    if (toastEl === el) toastEl = null;
  }, holdMs);
}

function typedToast(text) {
  const s0 = String(text || '').replace(/\s+/g, ' ').trim();
  if (ghost.visible) {
    const short = s0.length > 24 ? `${s0.slice(0, 23).trimEnd()}…` : s0;
    setTagText(short ? `Juno · typing “${short}”` : 'Juno · typing', Math.min(4200, 1400 + s0.length * 18));
    ghost.seen = now() + Math.min(3000, s0.length * 18);
    kick();
    return;
  }
  const t = document.createElement('span');
  t.className = 't';
  const s = String(text || '');
  const shown = s.length > 240 ? `${s.slice(0, 240)}…` : s;
  const words = document.createTextNode('');
  const caret = document.createElement('span');
  caret.className = 'caret';
  t.appendChild(words);
  t.appendChild(caret);
  const x = ghost.visible ? ghost.x : W / 2;
  const y = ghost.visible ? ghost.y : H / 2;
  toast('Juno is typing', t, x, y, Math.min(4200, 1400 + shown.length * 18));
  // quick typewriter reveal
  let i = 0;
  const step = Math.max(1, Math.ceil(shown.length / 40));
  const iv = setInterval(() => {
    i = Math.min(shown.length, i + step);
    words.nodeValue = shown.slice(0, i);
    if (i >= shown.length) clearInterval(iv);
  }, 18);
}

const KEY_GLYPHS = {
  cmd: '⌘', command: '⌘', meta: '⌘', super: '⌘',
  shift: '⇧', alt: '⌥', option: '⌥', opt: '⌥',
  ctrl: '⌃', control: '⌃', fn: 'fn',
  enter: '↩', return: '↩', tab: '⇥', esc: 'esc', escape: 'esc',
  space: '␣', backspace: '⌫', delete: '⌫', del: '⌦',
  up: '↑', down: '↓', left: '←', right: '→',
  arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
  home: '↖', end: '↘', pageup: '⇞', pagedown: '⇟',
};

function keysToast(keys) {
  let list = [];
  if (Array.isArray(keys)) list = keys;
  else if (typeof keys === 'string') list = keys.split(/[+\s]+/);
  list = list.flatMap((k) => String(k).split('+')).filter(Boolean);
  if (!list.length) return;
  if (ghost.visible) {
    showCursorKeys(list.map((k) => KEY_GLYPHS[k.toLowerCase()] || (k.length === 1 ? k.toUpperCase() : k)));
    ghost.seen = now();
    kick();
    return;
  }
  const wrap = document.createElement('div');
  wrap.className = 'keys';
  for (const k of list) {
    const cap = document.createElement('span');
    cap.className = 'cap';
    const lower = k.toLowerCase();
    cap.textContent = KEY_GLYPHS[lower] || (k.length === 1 ? k.toUpperCase() : k);
    wrap.appendChild(cap);
  }
  const x = ghost.visible ? ghost.x : W / 2 - 60;
  const y = ghost.visible ? ghost.y : H / 2;
  toast('Juno pressed', wrap, x, y, 900);
}

const answerCards = [];

function closeAnswerCard(rec) {
  if (!rec || rec.closing) return;
  rec.closing = true;
  clearTimeout(rec.timer);
  const i = answerCards.indexOf(rec);
  if (i >= 0) answerCards.splice(i, 1);
  rec.el.classList.remove('in');
  rec.el.classList.add('out');
  setTimeout(() => rec.el.remove(), 240);
}

function clearAnswerCards() {
  for (const rec of [...answerCards]) closeAnswerCard(rec);
}

function showAnswerCard(evt) {
  const title = String(evt.title || '').trim();
  if (!title) return;
  const bullets = Array.isArray(evt.bullets)
    ? evt.bullets.map((b) => String(b || '').trim()).filter(Boolean).slice(0, 6)
    : [];
  const place = evt.place === 'center' ? 'center' : 'right';
  const stack = cardStacks[place] || cardStacks.right || layer;

  const card = document.createElement('section');
  card.className = 'answer-card';
  const inner = document.createElement('div');
  inner.className = 'answer-card-inner';
  const content = document.createElement('div');
  content.className = 'card-content';

  const h = document.createElement('div');
  h.className = 'card-title';
  h.textContent = title;
  content.append(h);

  if (bullets.length) {
    const list = document.createElement('ul');
    list.className = 'card-bullets';
    bullets.forEach((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      list.appendChild(li);
    });
    content.append(list);
  }

  try { renderRich(content, evt, card); } catch (e) { console.warn('[juno] card visual failed', e); }

  inner.appendChild(content);
  card.appendChild(inner);
  stack.appendChild(card);

  const rec = { el: card, timer: 0, closing: false };
  answerCards.push(rec);
  while (answerCards.length > 2) closeAnswerCard(answerCards[0]);
  requestAnimationFrame(() => { if (!rec.closing) card.classList.add('in'); });
  rec.timer = setTimeout(() => closeAnswerCard(rec), card.classList.contains('rich') ? 22000 : 14000);
}

// ---------- rich card visuals: stats, charts, tables ----------
const SVGNS = 'http://www.w3.org/2000/svg';
const PALETTE = ['#0A84FF', '#64D2FF', '#5E5CE6', '#30D158', '#FFD60A', '#FF9F0A', '#BF5AF2', '#8E8E93'];
function sv(tag, attrs, parent) {
  const n = document.createElementNS(SVGNS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}
function cnum(v) { const n = Number(String(v).replace(/[^0-9.+-]/g, '')); return Number.isFinite(n) ? n : 0; }
function fmt(n) {
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
  if (a >= 1e4) return (n / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'k';
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}
function countUp(el, target, prefix, suffix) {
  if (window.__junoStatic) { el.textContent = prefix + Number(cnum(target)).toLocaleString() + suffix; return; }
  const t0 = performance.now(); const dur = 900;
  const dec = String(target).includes('.') ? Math.min(2, String(target).split('.')[1].length) : 0;
  const end = cnum(target);
  const step = (t) => {
    const p = Math.max(0, Math.min(1, (t - t0) / dur)); const e = 1 - Math.pow(1 - p, 3);
    el.textContent = prefix + (end * e).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec }) + suffix;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function renderRich(content, evt, card) {
  let rich = false;
  if (evt.subtitle) { const s = document.createElement('div'); s.className = 'card-sub'; s.textContent = String(evt.subtitle).slice(0, 140); content.appendChild(s); }
  const stats = Array.isArray(evt.stats) ? evt.stats.slice(0, 4) : [];
  if (stats.length) {
    rich = true;
    const g = document.createElement('div'); g.className = 'card-stats';
    for (const st of stats) {
      const box = document.createElement('div'); box.className = 'stat';
      const v = document.createElement('div'); v.className = 'stat-v';
      const raw = String(st.value ?? '');
      const m = raw.match(/^([^0-9.-]*)([-0-9.,]+)(.*)$/);
      if (m) { v.textContent = m[1] + '0' + m[3]; setTimeout(() => countUp(v, m[2].replace(/,/g, ''), m[1], m[3]), 180); } else v.textContent = raw;
      const l = document.createElement('div'); l.className = 'stat-l'; l.textContent = String(st.label || '');
      box.append(v, l);
      if (st.delta) { const d = document.createElement('div'); const ds = String(st.delta); d.className = 'stat-d ' + (ds.trim().startsWith('-') ? 'down' : 'up'); d.textContent = ds; box.appendChild(d); }
      g.appendChild(box);
    }
    content.appendChild(g);
  }
  const ch = evt.chart && typeof evt.chart === 'object' ? evt.chart : null;
  if (ch && Array.isArray(ch.values) && ch.values.length) {
    rich = true;
    const wrap = document.createElement('div'); wrap.className = 'card-chart';
    const vals = ch.values.slice(0, 12).map(num);
    const labels = (Array.isArray(ch.labels) ? ch.labels : []).slice(0, 12).map((x) => String(x));
    const unit = ch.unit ? String(ch.unit) : '';
    const type = ['bar', 'line', 'donut', 'hbar'].includes(ch.type) ? ch.type : 'bar';
    if (type === 'donut') {
      const box = document.createElement('div'); box.className = 'donut-wrap';
      const svg = sv('svg', { viewBox: '0 0 120 120' }, null);
      const total = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
      const R = 46, C = 2 * Math.PI * R; let acc = 0;
      sv('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: 'rgba(255,255,255,.06)', 'stroke-width': 14 }, svg);
      vals.forEach((v, i) => {
        const frac = Math.max(0, v) / total; const len = Math.max(0, frac * C - 2);
        const c = sv('circle', { class: 'seg', cx: 60, cy: 60, r: R, stroke: PALETTE[i % PALETTE.length], 'stroke-dasharray': `${len} ${C}`, transform: `rotate(${-90 + (acc / total) * 360} 60 60)` }, svg);
        c.style.transitionDelay = (120 + i * 90) + 'ms';
        c.style.strokeDashoffset = String(len);
        setTimeout(() => { c.style.strokeDashoffset = '0'; }, 60);
        acc += Math.max(0, v);
      });
      const center = sv('text', { x: 60, y: 58, 'text-anchor': 'middle', fill: '#F5F5F7', 'font-size': 15, 'font-weight': 600, style: 'font-family:-apple-system,"SF Pro Display",sans-serif' }, svg); center.textContent = fmt(total) + unit;
      const cl = sv('text', { x: 60, y: 74, 'text-anchor': 'middle', fill: '#A1A1A6', 'font-size': 10, style: 'font-family:-apple-system,"SF Pro Text",sans-serif' }, svg); cl.textContent = ch.center_label ? String(ch.center_label).slice(0, 14) : 'total';
      const lg = document.createElement('div'); lg.className = 'legend';
      vals.forEach((v, i) => { const row = document.createElement('div'); row.innerHTML = `<i style="background:${PALETTE[i % PALETTE.length]}"></i>`; row.append(document.createTextNode(labels[i] || `#${i + 1}`)); const b = document.createElement('b'); b.textContent = fmt(v) + unit; row.appendChild(b); lg.appendChild(row); });
      box.append(svg, lg); wrap.appendChild(box);
    } else if (type === 'hbar') {
      const W = 368, rowH = 22, H = vals.length * rowH;
      const svg = sv('svg', { viewBox: `0 0 ${W} ${H}` }, wrap);
      const max = Math.max(...vals, 1); const lw = 110, bw = W - lw - 44;
      vals.forEach((v, i) => {
        const y = i * rowH;
        const t = sv('text', { class: 'lbl', x: 0, y: y + 14 }, svg); t.textContent = (labels[i] || '').slice(0, 18);
        sv('rect', { x: lw, y: y + 5, width: bw, height: 11, rx: 3, fill: 'rgba(255,255,255,.05)' }, svg);
        const r = sv('rect', { class: 'hbar' + (i ? ' ' : ''), x: lw, y: y + 5, width: Math.max(2, (v / max) * bw), height: 11, rx: 3 }, svg);
        r.style.transitionDelay = (100 + i * 70) + 'ms';
        const vt = sv('text', { class: 'val', x: lw + bw + 6, y: y + 14 }, svg); vt.textContent = fmt(v) + unit;
      });
    } else {
      const W = 368, H = 150, pad = { l: 4, r: 4, t: 18, b: 22 };
      const svg = sv('svg', { viewBox: `0 0 ${W} ${H}` }, wrap);
      const max = Math.max(...vals, 0) * 1.08 || 1; const min = Math.min(0, ...vals);
      const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
      const yOf = (v) => pad.t + ih - ((v - min) / (max - min)) * ih;
      [0, 0.5, 1].forEach((f) => sv('line', { class: 'axis', x1: pad.l, x2: W - pad.r, y1: pad.t + ih * f, y2: pad.t + ih * f }, svg));
      const n = vals.length; const slot = iw / n;
      if (type === 'bar') {
        const peak = vals.indexOf(Math.max(...vals));
        vals.forEach((v, i) => {
          const bwid = Math.min(34, slot * 0.62); const x = pad.l + slot * i + (slot - bwid) / 2; const y = yOf(Math.max(v, 0));
          const r = sv('rect', { class: 'bar' + (i === peak ? '' : ' dim'), x, y, width: bwid, height: Math.max(1, yOf(0) - y), rx: 4 }, svg);
          r.style.transitionDelay = (80 + i * 60) + 'ms';
          const vt = sv('text', { class: 'val', x: x + bwid / 2, y: y - 5, 'text-anchor': 'middle' }, svg); vt.textContent = fmt(v) + unit;
          const lt = sv('text', { class: 'lbl', x: x + bwid / 2, y: H - 6, 'text-anchor': 'middle' }, svg); lt.textContent = (labels[i] || '').slice(0, 8);
        });
      } else {
        const pts = vals.map((v, i) => [pad.l + slot * i + slot / 2, yOf(v)]);
        const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
        sv('path', { class: 'area', d: `${d} L ${pts[pts.length - 1][0]} ${yOf(min)} L ${pts[0][0]} ${yOf(min)} Z` }, svg);
        const line = sv('path', { class: 'line', d }, svg);
        const len = pts.reduce((a, p, i) => i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0, 0) + 1;
        line.style.strokeDasharray = String(len); line.style.strokeDashoffset = String(len);
        setTimeout(() => { line.style.strokeDashoffset = '0'; }, 60);
        pts.forEach((p, i) => {
          const c = sv('circle', { class: 'dot', cx: p[0], cy: p[1], r: 3.5 }, svg); c.style.transitionDelay = (300 + i * 80) + 'ms';
          const lt = sv('text', { class: 'lbl', x: p[0], y: H - 6, 'text-anchor': 'middle' }, svg); lt.textContent = (labels[i] || '').slice(0, 8);
        });
        const last = pts[pts.length - 1]; const vt = sv('text', { class: 'val', x: last[0], y: last[1] - 9, 'text-anchor': 'end' }, svg); vt.textContent = fmt(vals[vals.length - 1]) + unit;
      }
    }
    if (ch.caption) { const c = document.createElement('div'); c.className = 'card-sub'; c.style.marginTop = '6px'; c.textContent = String(ch.caption).slice(0, 120); wrap.appendChild(c); }
    content.appendChild(wrap);
  }
  const tb = evt.table && typeof evt.table === 'object' ? evt.table : null;
  if (tb && Array.isArray(tb.rows) && tb.rows.length) {
    rich = true;
    const t = document.createElement('table'); t.className = 'card-table';
    if (Array.isArray(tb.columns) && tb.columns.length) {
      const tr = document.createElement('tr'); tb.columns.slice(0, 4).forEach((c) => { const th = document.createElement('th'); th.textContent = String(c); tr.appendChild(th); }); const th = document.createElement('thead'); th.appendChild(tr); t.appendChild(th);
    }
    const body = document.createElement('tbody');
    tb.rows.slice(0, 8).forEach((row, i) => { const tr = document.createElement('tr'); tr.style.transitionDelay = (120 + i * 55) + 'ms'; (Array.isArray(row) ? row : [row]).slice(0, 4).forEach((c) => { const td = document.createElement('td'); td.textContent = String(c ?? ''); tr.appendChild(td); }); body.appendChild(tr); });
    t.appendChild(body); content.appendChild(t);
  }
  const dg = evt.diagram && typeof evt.diagram === 'object' ? evt.diagram : null;
  if (dg && Array.isArray(dg.nodes) && dg.nodes.length) { rich = true; card.classList.add('wide'); renderDiagram(content, dg); }
  if (typeof evt.svg === 'string' && evt.svg.includes('<svg')) { const ok = renderSketch(content, evt.svg); if (ok) { rich = true; card.classList.add('wide'); } }
  if (rich) card.classList.add('rich');
}

// ---------- diagrams: nodes pop in, arrows draw, pulses flow ----------
function renderDiagram(content, dg) {
  const nodes = dg.nodes.slice(0, 10).map((n, i) => (typeof n === 'string' ? { id: n, label: n } : { id: String(n.id ?? n.label ?? i), label: String(n.label ?? n.id ?? ''), sub: n.sub ? String(n.sub) : '', accent: !!n.accent }));
  const byId = new Map(nodes.map((n, i) => [n.id, i]));
  const edges = (Array.isArray(dg.edges) ? dg.edges : []).slice(0, 16).map((e) => Array.isArray(e) ? { from: String(e[0]), to: String(e[1]), label: e[2] ? String(e[2]) : '' } : { from: String(e.from), to: String(e.to), label: e.label ? String(e.label) : '' }).filter((e) => byId.has(e.from) && byId.has(e.to));
  let layout = dg.layout || 'auto';
  if (layout === 'auto') {
    const chain = edges.length === nodes.length - 1 && edges.every((e, i) => byId.get(e.from) === i && byId.get(e.to) === i + 1);
    layout = chain || !edges.length ? 'row' : 'tree';
  }
  const W = 488; const pos = [];
  let H = 150; const nw = Math.min(104, (W - 16) / Math.min(nodes.length, 5) - 16), nh = 52;
  if (layout === 'row') {
    const perRow = Math.min(nodes.length, 4); const rows = Math.ceil(nodes.length / perRow);
    const gap = (W - perRow * nw) / (perRow + 1);
    H = rows * 96 + 20;
    nodes.forEach((_, i) => { const r = Math.floor(i / perRow); let c = i % perRow; if (r % 2) c = perRow - 1 - c; pos.push([gap + c * (nw + gap) + nw / 2, 20 + r * 96 + nh / 2]); });
  } else if (layout === 'cycle') {
    H = 260; const R = 92;
    nodes.forEach((_, i) => { const a = -Math.PI / 2 + (i / nodes.length) * Math.PI * 2; pos.push([W / 2 + Math.cos(a) * R * 1.55, H / 2 + Math.sin(a) * R]); });
  } else {
    const indeg = nodes.map(() => 0); edges.forEach((e) => indeg[byId.get(e.to)]++);
    const level = nodes.map(() => -1); const q = []; indeg.forEach((d, i) => { if (!d) { level[i] = 0; q.push(i); } }); if (!q.length) { level[0] = 0; q.push(0); }
    while (q.length) { const i = q.shift(); edges.filter((e) => byId.get(e.from) === i).forEach((e) => { const j = byId.get(e.to); if (level[j] < 0) { level[j] = level[i] + 1; q.push(j); } }); }
    level.forEach((l, i) => { if (l < 0) level[i] = 0; });
    const maxL = Math.max(...level); H = (maxL + 1) * 92 + 16;
    for (let L = 0; L <= maxL; L++) { const row = level.map((l, i) => (l === L ? i : -1)).filter((i) => i >= 0); const gap = W / (row.length + 1); row.forEach((i, k) => { pos[i] = [gap * (k + 1), 16 + L * 92 + nh / 2]; }); }
  }
  const wrap = document.createElement('div'); wrap.className = 'card-chart diagram';
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}` }, wrap);
  const defs = sv('defs', {}, svg);
  const mk = sv('marker', { id: 'jarrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
  sv('path', { d: 'M0 0 L10 5 L0 10 z', fill: '#0A84FF' }, mk);
  const glow = sv('filter', { id: 'jglow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
  sv('feGaussianBlur', { stdDeviation: 3, result: 'b' }, glow); const fm = sv('feMerge', {}, glow); sv('feMergeNode', { in: 'b' }, fm); sv('feMergeNode', { in: 'SourceGraphic' }, fm);
  const edgeLayer = sv('g', {}, svg); const nodeLayer = sv('g', {}, svg); const pulseLayer = sv('g', {}, svg);
  const clip = (a, b) => { // shorten segment to node box edges
    const dx = b[0] - a[0], dy = b[1] - a[1]; const tx = Math.abs(dx) > 0 ? (nw / 2 + 4) / Math.abs(dx) : Infinity; const ty = Math.abs(dy) > 0 ? (nh / 2 + 4) / Math.abs(dy) : Infinity; const t = Math.min(tx, ty, 0.45);
    return [[a[0] + dx * t, a[1] + dy * t], [b[0] - dx * t, b[1] - dy * t]];
  };
  nodes.forEach((n, i) => {
    const [x, y] = pos[i]; const g = sv('g', { class: 'dnode', transform: `translate(${x} ${y})` }, nodeLayer);
    g.style.animationDelay = (120 + i * 140) + 'ms';
    sv('rect', { x: -nw / 2, y: -nh / 2, width: nw, height: nh, rx: 11, fill: n.accent ? 'rgba(10,132,255,.22)' : 'rgba(255,255,255,.06)', stroke: n.accent ? '#0A84FF' : 'rgba(255,255,255,.16)', 'stroke-width': 1.2 }, g);
    const t = sv('text', { 'text-anchor': 'middle', y: n.sub ? -2 : 5, class: 'dlabel' }, g); t.textContent = n.label.slice(0, 16);
    if (n.sub) { const s2 = sv('text', { 'text-anchor': 'middle', y: 14, class: 'dsub' }, g); s2.textContent = n.sub.slice(0, 18); }
  });
  edges.forEach((e, k) => {
    const [a, b] = clip(pos[byId.get(e.from)], pos[byId.get(e.to)]);
    const curve = layout === 'cycle' ? 0.18 : 0; const mx = (a[0] + b[0]) / 2 - (b[1] - a[1]) * curve, my = (a[1] + b[1]) / 2 + (b[0] - a[0]) * curve;
    const d = `M${a[0].toFixed(1)} ${a[1].toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
    const p = sv('path', { d, fill: 'none', stroke: '#0A84FF', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'marker-end': 'url(#jarrow)', class: 'dedge' }, edgeLayer);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) * 1.15 + 2; p.style.strokeDasharray = String(len); p.style.strokeDashoffset = String(len);
    const delay = 120 + (byId.get(e.from) + 1) * 140;
    setTimeout(() => { p.style.strokeDashoffset = '0'; }, delay);
    if (e.label) { const lt = sv('text', { x: mx, y: my - 6, 'text-anchor': 'middle', class: 'dsub elabel' }, edgeLayer); lt.textContent = e.label.slice(0, 16); lt.style.animationDelay = (delay + 300) + 'ms'; }
    const dot = sv('circle', { r: 3.2, fill: '#64D2FF', filter: 'url(#jglow)', opacity: 0 }, pulseLayer);
    const anim = sv('animateMotion', { dur: '1.8s', repeatCount: 'indefinite', begin: ((delay + 700) / 1000).toFixed(2) + 's', path: d }, dot);
    const op = sv('animate', { attributeName: 'opacity', values: '0;1;1;0', keyTimes: '0;0.15;0.8;1', dur: '1.8s', repeatCount: 'indefinite', begin: ((delay + 700) / 1000).toFixed(2) + 's' }, dot);
    void anim; void op;
  });
  if (dg.caption) { const c = document.createElement('div'); c.className = 'card-sub'; c.style.marginTop = '6px'; c.textContent = String(dg.caption).slice(0, 140); wrap.appendChild(c); }
  content.appendChild(wrap);
}

// ---------- live sketches: GPT streams SVG, new strokes ink in as they arrive ----------
const sketches = new Map();
function partialSvg(raw) {
  const s = String(raw || '');
  const i = s.indexOf('<svg'); if (i < 0) return null;
  let body = s.slice(i);
  const end = body.lastIndexOf('</svg>');
  if (end >= 0) body = body.slice(0, end + 6);
  else { const cut = body.lastIndexOf('>'); if (cut < 0) return null; body = body.slice(0, cut + 1); }
  const doc = new DOMParser().parseFromString('<body>' + body + '</body>', 'text/html');
  return doc.querySelector('svg');
}
function cleanSvg(svg) {
  svg.querySelectorAll('script,foreignObject,iframe,image,use,a,style').forEach((n) => n.remove());
  svg.querySelectorAll('*').forEach((n) => { for (const at of [...n.attributes]) { if (/^on/i.test(at.name) || /href/i.test(at.name) || /javascript:/i.test(at.value)) n.removeAttribute(at.name); } });
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${parseFloat(svg.getAttribute('width')) || 760} ${parseFloat(svg.getAttribute('height')) || 440}`);
  svg.removeAttribute('width'); svg.removeAttribute('height');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
}
function inkIn(svg, from) {
  const els = [...svg.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect,text')];
  els.forEach((el, idx) => {
    if (idx < from) return;
    const d = Math.min(idx - from, 12) * 45;
    if (el.tagName.toLowerCase() === 'text') { el.style.opacity = '0'; el.style.transition = `opacity 380ms ${d + 120}ms`; requestAnimationFrame(() => { el.style.opacity = '1'; }); return; }
    let len = 0; try { len = el.getTotalLength(); } catch { len = 0; }
    if (len > 0 && len < 8000) {
      const fill = el.getAttribute('fill');
      el.style.strokeDasharray = String(len); el.style.strokeDashoffset = String(len);
      el.style.transition = `stroke-dashoffset 700ms cubic-bezier(.65,0,.35,1) ${d}ms, fill-opacity 450ms ${d + 450}ms`;
      if (fill && fill !== 'none') el.style.fillOpacity = '0';
      requestAnimationFrame(() => requestAnimationFrame(() => { el.style.strokeDashoffset = '0'; el.style.fillOpacity = ''; }));
    } else { el.style.opacity = '0'; el.style.transition = `opacity 400ms ${d}ms`; requestAnimationFrame(() => { el.style.opacity = '1'; }); }
  });
  return els.length;
}
function updateSketch(evt) {
  const id = String(evt.id || 'sketch');
  let rec = sketches.get(id);
  if (!rec || !document.body.contains(rec.card)) {
    clearAnswerCards();
    const card = document.createElement('section'); card.className = 'answer-card rich sketch-card in';
    const inner = document.createElement('div'); inner.className = 'answer-card-inner';
    const head = document.createElement('div'); head.className = 'sketch-head';
    const h = document.createElement('div'); h.className = 'card-title'; h.textContent = String(evt.title || 'Sketch');
    const live = document.createElement('span'); live.className = 'sketch-live'; live.textContent = 'Drawing';
    head.append(h, live);
    const stage = document.createElement('div'); stage.className = 'sketch-stage';
    inner.append(head, stage);
    if (evt.caption) { const c = document.createElement('div'); c.className = 'card-sub'; c.textContent = String(evt.caption).slice(0, 160); inner.appendChild(c); }
    card.appendChild(inner);
    (document.getElementById('sketch-layer') || document.body).appendChild(card);
    rec = { card, stage, live, count: 0, timer: 0 };
    sketches.set(id, rec);
  }
  const svg = partialSvg(evt.svg);
  if (svg) {
    cleanSvg(svg);
    const imported = document.importNode(svg, true);
    rec.stage.replaceChildren(imported);
    const prev = rec.count;
    // Previously drawn strokes appear instantly; only the new ones ink in.
    const total = inkIn(imported, prev);
    rec.count = Math.max(prev, total);
  }
  clearTimeout(rec.timer);
  if (evt.done) {
    rec.live.textContent = 'Done'; rec.live.classList.add('done');
    rec.timer = setTimeout(() => { rec.card.classList.add('out'); setTimeout(() => { rec.card.remove(); sketches.delete(id); }, 300); }, 26000);
  } else rec.timer = setTimeout(() => { rec.card.remove(); sketches.delete(id); }, 60000);
}

// ---------- freeform sketches: sanitized SVG, drawn in like ink ----------
function renderSketch(content, raw) {
  let doc;
  try { doc = new DOMParser().parseFromString(String(raw).slice(0, 20000), 'image/svg+xml'); } catch { return false; }
  const src = doc && doc.documentElement;
  if (!src || src.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return false;
  src.querySelectorAll('script,foreignObject,iframe,image,use,a,style').forEach((n) => n.remove());
  src.querySelectorAll('*').forEach((n) => { for (const at of [...n.attributes]) { if (/^on/i.test(at.name) || /href/i.test(at.name) || /javascript:/i.test(at.value)) n.removeAttribute(at.name); } });
  const svg = document.importNode(src, true);
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${parseFloat(svg.getAttribute('width')) || 480} ${parseFloat(svg.getAttribute('height')) || 260}`);
  svg.removeAttribute('width'); svg.removeAttribute('height');
  const wrap = document.createElement('div'); wrap.className = 'card-chart sketch';
  wrap.appendChild(svg); content.appendChild(wrap);
  let i = 0;
  svg.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect').forEach((el) => {
    let len = 0; try { len = el.getTotalLength(); } catch { len = 0; }
    const d = 80 + Math.min(i++, 30) * 60;
    if (len > 0 && len < 6000) {
      const fill = el.getAttribute('fill');
      el.style.strokeDasharray = String(len); el.style.strokeDashoffset = String(len);
      el.style.transition = `stroke-dashoffset 900ms cubic-bezier(.65,0,.35,1) ${d}ms, fill-opacity 500ms ${d + 600}ms`;
      if (fill && fill !== 'none') el.style.fillOpacity = '0';
      setTimeout(() => { el.style.strokeDashoffset = '0'; el.style.fillOpacity = ''; }, 40);
    }
  });
  svg.querySelectorAll('text').forEach((t, k) => { t.style.opacity = '0'; t.style.transition = `opacity 400ms ${400 + k * 80}ms`; setTimeout(() => { t.style.opacity = '1'; }, 40); });
  return true;
}

// ---------- canvas render loop ----------

let raf = 0;
function kick() { if (!raf) raf = requestAnimationFrame(frame); }

function drawRipple(r, t) {
  // One 1.5px system-blue ring, 8px -> 28px radius, fading over 350ms.
  const p = Math.min(1, (t - r.t0) / r.dur);
  const e = easeOut(p);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = rgba(BLUE, 1 - p);
  ctx.beginPath(); ctx.arc(r.x, r.y, 8 + e * 20, 0, Math.PI * 2); ctx.stroke();
  return p < 1;
}

function drawTrail(tr, t) {
  const el = t - tr.t0;
  const drawP = Math.min(1, el / tr.draw);
  const fadeStart = tr.draw + tr.hold;
  const alpha = el < fadeStart ? 1 : Math.max(0, 1 - (el - fadeStart) / tr.fade);
  if (alpha <= 0) return false;
  const pts = tr.pts;
  if (pts.length < 2) return el < fadeStart + tr.fade;
  const end = pointOnPath(pts, easeInOut(drawP));
  // build visible polyline up to `end`
  const vis = [pts[0]];
  let total = 0;
  const lens = [];
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    lens.push(l); total += l;
  }
  let remaining = total * easeInOut(drawP);
  for (let i = 1; i < pts.length; i++) {
    if (remaining >= lens[i - 1]) { vis.push(pts[i]); remaining -= lens[i - 1]; } else { vis.push(end); break; }
  }
  const a = pts[0];
  const b = pts[pts.length - 1];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.save();
  ctx.strokeStyle = rgba(BLUE, 0.8 * alpha);
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(vis[0][0], vis[0][1]);
  for (let i = 1; i < vis.length; i++) ctx.lineTo(vis[i][0], vis[i][1]);
  ctx.stroke();
  ctx.restore();
  // endpoints
  ctx.fillStyle = rgba(BLUE, 0.9 * alpha);
  ctx.beginPath(); ctx.arc(a[0], a[1], 3, 0, Math.PI * 2); ctx.fill();
  if (drawP >= 1) {
    ctx.strokeStyle = rgba(BLUE, alpha);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(b[0], b[1], 6, 0, Math.PI * 2); ctx.stroke();
  }
  return true;
}

function drawScroll(s, t) {
  const p = Math.min(1, (t - s.t0) / 800);
  const alpha = 1 - p;
  const off = easeOut(p) * 18 * s.dir;
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.strokeStyle = rgba(BLUE, 0.85 * alpha);
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 2; i++) {
    const y = off + i * 9 * s.dir;
    ctx.beginPath();
    ctx.moveTo(-7, y - 4 * s.dir);
    ctx.lineTo(0, y + 3 * s.dir);
    ctx.lineTo(7, y - 4 * s.dir);
    ctx.stroke();
  }
  ctx.restore();
  return p < 1;
}

function drawGhost(t) {
  if (!ghost.visible) { cursorEl.classList.remove('on'); return false; }
  const k = Math.min(1, (t - ghost.t0) / ghost.dur);
  if (ghost.path) {
    const [x, y] = pointOnPath(ghost.path, easeInOut(k));
    ghost.x = x; ghost.y = y;
  } else {
    const e = easeOut(k);
    ghost.x = ghost.fromX + (ghost.toX - ghost.fromX) * e;
    ghost.y = ghost.fromY + (ghost.toY - ghost.fromY) * e;
  }
  const idle = t - ghost.seen - ghost.dur;
  if (idle >= GHOST_IDLE_MS) {
    ghost.visible = false;
    cursorEl.classList.remove('on');
    return false;
  }
  // Arrow tip sits at (3.5, 1.5) inside the 18px SVG.
  cursorEl.style.transform = `translate3d(${(ghost.x - 3.5).toFixed(1)}px, ${(ghost.y - 1.5).toFixed(1)}px, 0)`;
  cursorEl.classList.add('on');
  return true;
}

function sweep(list, fn, t) {
  for (let i = list.length - 1; i >= 0; i--) if (!fn(list[i], t)) list.splice(i, 1);
}

function frame() {
  raf = 0;
  const t = now();
  ctx.clearRect(0, 0, W, H);
  sweep(trails, drawTrail, t);
  sweep(scrolls, drawScroll, t);
  sweep(ripples, drawRipple, t);
  const ghostLive = drawGhost(t);
  if (ripples.length || trails.length || scrolls.length || ghostLive) kick();
}

// ---------- events ----------

function normPath(path) {
  if (!Array.isArray(path)) return [];
  return path
    .map((p) => (Array.isArray(p) ? [cnum(p[0]), cnum(p[1])] : (p && typeof p === 'object' ? [cnum(p.x), cnum(p.y)] : null)))
    .filter(Boolean);
}

function setOperating(on, label, mode) {
  const building = !!on && (mode === 'build' || mode === 'building' || /build/i.test(String(label || '')));
  body.classList.toggle('operating', !!on);
  body.classList.toggle('building', building);
  if (on) {
    // Chip reads "Juno" + caption; the label's verb becomes the default caption.
    chipLabel.textContent = 'Juno';
    const main = label ? String(label).split('·')[0].trim().replace(/^juno( is)?\s*/i, '') : '';
    if (!chipCaption.textContent) {
      const verb = (main || (building ? 'building' : 'working')).toLowerCase();
      chipCaption.textContent = verb.charAt(0).toUpperCase() + verb.slice(1);
    }
  } else {
    chipCaption.textContent = '';
  }
}

function setCaption(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || chipCaption.textContent === t) return;
  chipCaption.textContent = t.length > 80 ? `${t.slice(0, 79)}…` : t;
  chipCaption.classList.remove('swap');
  void chipCaption.offsetWidth;
  chipCaption.classList.add('swap');
}

let booted = false;
function bootSweep() {
  if (booted) return;
  booted = true;
  body.classList.remove('boot-out');
  body.classList.add('boot');
  setTimeout(() => body.classList.add('boot-out'), 2100);
  setTimeout(() => body.classList.remove('boot', 'boot-out'), 2800);
}

function keyLabel(keys) {
  let list = Array.isArray(keys) ? keys : String(keys || '').split(/[+\s]+/);
  list = list.flatMap((k) => String(k).split('+')).filter(Boolean);
  return list.map((k) => KEY_GLYPHS[k.toLowerCase()] || (k.length === 1 ? k.toUpperCase() : k)).join('');
}

function setIsland(evt) {
  const bottom = cnum(evt.bottom, 72);
  const top = evt.visible === false ? 14 : bottom + 12;
  document.documentElement.style.setProperty('--chip-top', `${Math.round(top)}px`);
}

function handle(evt) {
  if (!evt || typeof evt !== 'object') return;
  switch (evt.type) {
    case 'operate':
      if (evt.on) clearAnswerCards();
      setOperating(evt.on, evt.label, evt.mode);
      if (!evt.on) { ghost.seen = now() - GHOST_IDLE_MS; kick(); }
      break;
    case 'island':
      setIsland(evt);
      break;
    case 'caption':
      setCaption(evt.text);
      break;
    case 'boot':
      bootSweep();
      break;
    case 'card':
      showAnswerCard(evt);
      break;
    case 'sketch':
      updateSketch(evt);
      break;
    case 'cards:clear':
      clearAnswerCards();
      break;
    case 'click': {
      const x = cnum(evt.x); const y = cnum(evt.y);
      const button = String(evt.button || 'left');
      const isDouble = evt.double === true || cnum(evt.count, 1) > 1 || button === 'double';
      glideTo(x, y, 220);
      const delay = Math.min(220, ghost.dur);
      setTimeout(() => {
        clickTick();
        ripples.push({ x, y, t0: now(), dur: 350, double: isDouble, right: button === 'right' });
        if (isDouble) setTimeout(() => { ripples.push({ x, y, t0: now(), dur: 350 }); kick(); }, 120);
        ghost.seen = now();
        if (evt.keys) showCursorKeys([keyLabel(evt.keys)]);
        kick();
      }, delay);
      break;
    }
    case 'double_click': {
      handle({ type: 'click', x: evt.x, y: evt.y, button: 'left', double: true });
      break;
    }
    case 'move':
      glideTo(cnum(evt.x), cnum(evt.y), 220);
      break;
    case 'drag': {
      const pts = normPath(evt.path);
      if (!pts.length) break;
      const len = pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);
      const draw = Math.max(260, Math.min(900, 200 + len * 0.6));
      trails.push({ pts, t0: now(), draw, hold: 900, fade: 600 });
      followPath(pts, draw);
      const last = pts[pts.length - 1];
      void last;
      break;
    }
    case 'scroll': {
      const x = cnum(evt.x, W / 2); const y = cnum(evt.y, H / 2);
      const dy = cnum(evt.scroll_y, cnum(evt.dy, 1));
      glideTo(x, y, 220);
      scrolls.push({ x, y, t0: now(), dir: dy < 0 ? -1 : 1 });
      break;
    }
    case 'type':
      typedToast(evt.text);
      break;
    case 'key':
    case 'keypress':
      keysToast(evt.keys);
      break;
    default:
      break;
  }
  kick();
}

resize();

if (window.junoOverlay && typeof window.junoOverlay.onOverlay === 'function') {
  window.junoOverlay.onOverlay(handle);
}

// Exposed for quick manual testing from devtools.
window.__junoOverlayTest = handle;

// Visual QA: overlay/index.html?mock=1[&boot=1]
if (!window.junoOverlay && new URLSearchParams(location.search).has('mock')) {
  const q = new URLSearchParams(location.search);
  // Mock desktop: plain mid-grey wallpaper plus a light window so the overlay reads in context.
  document.documentElement.style.background = '#6b6e75';
  const win = document.createElement('div');
  win.style.cssText = 'position:fixed;left:8%;top:18%;width:58%;height:62%;border-radius:10px;background:#f5f5f7;box-shadow:0 20px 50px rgba(0,0,0,.3),0 0 0 1px rgba(0,0,0,.12);z-index:-1';
  win.innerHTML = '<div style="height:28px;border-bottom:1px solid #ddd;background:#ececee;border-radius:10px 10px 0 0"></div><div style="padding:20px 24px;font:13px -apple-system;color:#333">New message<br><br>To: Alan<br><br>Hi Alan,</div>';
  document.body.prepend(win);
  if (q.has('boot')) {
    handle({ type: 'boot', name: 'Arnav' });
  } else {
    const mockMode = q.get('mode') || 'drive';
    const build = mockMode === 'build';
    handle({ type: 'island', bottom: 72, visible: true });
    handle({ type: 'operate', on: true, mode: build ? 'build' : 'drive', label: build ? 'JUNO IS BUILDING' : 'JUNO IS DRIVING' });
    handle({ type: 'caption', text: 'Clicking the Window menu in Notes' });
    if (q.has('static')) { const st = document.createElement('style'); st.textContent = '*{transition:none!important;animation:none!important}'; document.head.appendChild(st); window.__junoStatic = true; }
    if (q.has('draw')) {
      fetch('.mock-draw.svg').then((r) => r.text()).then((svg) => handle({ type: 'card', title: 'How a linked list works', svg, place: 'center' }));
      handle({ type: 'card', title: 'Linked list', diagram: { layout: 'row', nodes: [{ id: 'h', label: 'head', accent: true }, { id: 'a', label: '7', sub: 'node' }, { id: 'b', label: '12', sub: 'node' }, { id: 'c', label: '5', sub: 'node' }, { id: 'n', label: 'null' }], edges: [{ from: 'h', to: 'a' }, { from: 'a', to: 'b', label: 'next' }, { from: 'b', to: 'c', label: 'next' }, { from: 'c', to: 'n' }] } });
    } else if (q.has('rich')) {

      handle({ type: 'card', title: 'Storage on this Mac', subtitle: 'Macintosh HD · 994 GB', stats: [{ value: '612 GB', label: 'Used' }, { value: '382 GB', label: 'Free', delta: '+24 GB this week' }], chart: { type: 'donut', labels: ['Apps', 'Photos', 'Developer', 'System', 'Other'], values: [148, 201, 96, 82, 85], unit: ' GB', center_label: 'GB used' } });
      handle({ type: 'card', title: 'Screen time this week', chart: { type: 'bar', labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], values: [5.2, 6.8, 4.9, 7.4, 8.1, 3.2, 2.7], unit: 'h', caption: 'Friday was your heaviest day' } });
    } else handle({
      type: 'card',
      title: 'Inbox triage',
      bullets: [
        'Maya confirmed the 6:30pm demo slot',
        'Two sponsor emails need short replies tonight',
        'No urgent messages from the hackathon crew',
        'Calendar is clear for the final rehearsal block',
      ],
      place: q.get('place') === 'center' ? 'center' : 'right',
    });
    if (!mockMode.startsWith('guide')) handle({ type: 'move', x: W * 0.2, y: H * 0.7 });
    if (!mockMode.startsWith('guide')) setTimeout(() => handle({ type: 'click', x: W * 0.34, y: H * 0.45, button: 'left' }), cnum(q.get('clickAt'), 300));
    setTimeout(() => handle({ type: 'type', text: 'Hi Alan, quick update on the demo' }), q.has('typing') ? 650 : 1e9);
    if (q.has('keys')) setTimeout(() => handle({ type: 'key', keys: 'cmd+t' }), 700);
    if (!mockMode.startsWith('guide')) {
      setTimeout(() => {
        if (typeof window.__junoGuideTest === 'function') {
          window.__junoGuideTest({ type: 'guide', off: true });
          window.__junoGuideTest({ type: 'guide-key', off: true });
        }
      }, 700);
    }
  }
}
