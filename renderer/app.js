// Juno Island HUD: state machine, pill + panel UI, wiring to RealtimeLink and Orb.
import { RealtimeLink } from './realtime.js';
import { Orb } from './orb.js';
import { listenOn, listenOff, toolStart as sfxToolStart, done as sfxDone, error as sfxError } from './sfx.js';

const MOCK = !window.juno && new URLSearchParams(location.search).has('mock');
const mockListeners = new Set();
const juno = window.juno || (MOCK ? mockBridge() : previewBridge());
const $ = (id) => document.getElementById(id);

const el = {
  island: $('island'),
  pill: $('pill'),
  pillMain: $('pill-main'),
  orb: $('orb'),
  word: $('status-word'),
  detail: $('status-detail'),
  captionBox: $('caption-box'),
  caption: $('caption'),
  esc: $('esc-hint'),
  timer: $('timer'),
  mic: $('mic-btn'),
  panel: $('panel'),
  feed: $('feed'),
  empty: $('empty'),
  onboarding: $('onboarding'),
  obTitle: $('ob-title'),
  obText: $('ob-text'),
  obCode: $('ob-code'),
  obRetry: $('ob-retry'),
  obDocs: $('ob-docs'),
  composer: $('composer'),
  input: $('text-input'),
  conn: $('conn-label'),
  wave: $('wave'),
  mission: $('mission'),
  missionTitle: $('mission-title'),
  missionStamp: $('mission-stamp'),
  missionFill: $('mission-fill'),
  missionSteps: $('mission-steps'),
};
const waveBars = el.wave ? [...el.wave.children] : [];
const PLAN_TOOLS = new Set(['set_plan', 'update_plan']);

const MARGIN = 8;
const IDLE_COLLAPSE_MS = 8000;
const HIDE_IDLE_MS = 2500;
let hideIdleSince = 0;
let hiddenByIdle = false;

// ---------- icons (hand-drawn, 20x20 grid) ----------

const ICONS = {
  terminal: '<svg viewBox="0 0 20 20"><rect x="2.75" y="3.75" width="14.5" height="12.5" rx="3"/><path d="M6.25 8.25L8.75 10.5 6.25 12.75M10.75 12.75h3"/></svg>',
  script: '<svg viewBox="0 0 20 20"><path d="M5.25 14.5V5.25c0-.83.67-1.5 1.5-1.5h8.5c.83 0 1.5.67 1.5 1.5v1.5h-2.5"/><path d="M5.25 14.5a1.75 1.75 0 0 0 3.5 0v-1.25h7.5v1.25c0 .97-.78 1.75-1.75 1.75H7"/><path d="M8.5 7.25h3.75M8.5 10h3.75"/></svg>',
  arrow: '<svg viewBox="0 0 20 20"><path d="M8.5 4.75H6a2 2 0 0 0-2 2v7.25a2 2 0 0 0 2 2h7.25a2 2 0 0 0 2-2V11.5"/><path d="M11.25 3.75h5v5M16.25 3.75L9.5 10.5"/></svg>',
  eye: '<svg viewBox="0 0 20 20"><path d="M2.25 10s2.9-5.25 7.75-5.25S17.75 10 17.75 10 14.85 15.25 10 15.25 2.25 10 2.25 10z"/><circle cx="10" cy="10" r="2.4"/></svg>',
  cursor: '<svg viewBox="0 0 20 20"><path d="M4.75 3.75l10.5 4.9-4.45 1.35-1.9 4.5z"/><path d="M10.8 10l3.95 3.95"/></svg>',
  hammer: '<svg viewBox="0 0 20 20"><path d="M10.6 8.4L4.1 14.9a1.5 1.5 0 0 0 2.12 2.12l6.5-6.5"/><path d="M8.4 6.2l2.3-2.3c1.5-1 3.5-.8 4.8.5l.9.9-1.4 1.4 1.2 1.2-2.1 2.1z"/></svg>',
  brain: '<svg viewBox="0 0 20 20"><path d="M10 4.6v11"/><path d="M10 5.3a2.5 2.5 0 0 0-4.5-.7 2.5 2.5 0 0 0-1.9 3.8 2.7 2.7 0 0 0 .5 4.6A2.6 2.6 0 0 0 10 15.6"/><path d="M10 5.3a2.5 2.5 0 0 1 4.5-.7 2.5 2.5 0 0 1 1.9 3.8 2.7 2.7 0 0 1-.5 4.6 2.6 2.6 0 0 1-5.9 2.6"/><path d="M7.2 9.2h1.2M11.6 10.8h1.2"/></svg>',
  compass: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.25"/><path d="M12.9 7.1l-1.7 4.1-4.1 1.7 1.7-4.1z"/></svg>',
  spark: '<svg viewBox="0 0 20 20"><path d="M10 3.5l1.6 4.9 4.9 1.6-4.9 1.6L10 16.5l-1.6-4.9L3.5 10l4.9-1.6z"/></svg>',
  check: '<svg viewBox="0 0 20 20"><path d="M5 10.5l3.2 3.2L15 6.8"/></svg>',
  cross: '<svg viewBox="0 0 20 20"><path d="M6 6l8 8M14 6l-8 8"/></svg>',
  ask: '<svg viewBox="0 0 20 20"><path d="M7.6 7.6a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.4"/><path d="M10 14.6v.1"/></svg>',
};

const appName = (a) => String((a && (a.app || a.target)) || '').replace(/^.*\//, '').replace(/\.app$/, '') || 'it';
const clip = (t, n = 36) => { const v = String(t || '').replace(/\s+/g, ' ').trim(); return v.length > n ? `${v.slice(0, n - 1)}…` : v; };

const TOOLS = {
  run_shell: { label: 'Running a command', done: 'Ran a command', icon: 'terminal', preview: (a) => a.command },
  run_applescript: { label: 'Running a script', done: 'Ran a script', icon: 'script', preview: (a) => firstLine(a.script) },
  open_target: { label: (a) => `Opening ${appName(a)}`, done: (a) => `Opened ${appName(a)}`, icon: 'arrow', preview: (a) => (a.app ? `${a.target || ''}  →  ${a.app}` : a.target) },
  look_at_screen: { label: 'Looking at the screen', done: 'Looked at the screen', icon: 'eye', preview: (a) => a.question },
  operate_computer: { label: 'Using the Mac', done: (a) => (a.task ? clip(a.task, 44) : 'Used the Mac'), icon: 'cursor', preview: (a) => a.task },
  remember: { label: 'Remembering', done: 'Saved to memory', icon: 'brain', preview: (a) => a.fact },
  recall: { label: 'Recalling', done: 'Checked memory', icon: 'brain', preview: (a) => a.query || 'everything I know' },
  get_context: { label: 'Checking context', done: 'Checked context', icon: 'compass', preview: () => 'frontmost app · clipboard · time' },
};

function toolMeta(name, args) {
  const m = TOOLS[name];
  const a = args || {};
  if (!m) {
    const words = String(name || 'tool').replace(/_/g, ' ');
    return { label: words.charAt(0).toUpperCase() + words.slice(1), done: words.charAt(0).toUpperCase() + words.slice(1), icon: 'spark', preview: (x) => JSON.stringify(x) };
  }
  const val = (v) => { try { return typeof v === 'function' ? v(a) : v; } catch { return ''; } };
  return { ...m, label: val(m.label), done: val(m.done) || val(m.label) };
}

function sentence(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

function firstLine(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  return lines.length > 1 ? `${lines[0]}  …` : lines[0];
}

function fmtDuration(ms) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms / 100) / 10).toFixed(1)}s`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------- state ----------

const ui = {
  expanded: false,
  connection: 'idle',
  convo: 'idle',
  hearing: false,
  mic: false,
  onboarding: false,
  step: null,
  opStart: 0,
  lastActivity: performance.now(),
  hover: false,
  cards: new Map(),
  userBubbles: new Map(),
  junoBubbles: new Map(),
  captionHint: true,
};

const link = new RealtimeLink(juno);
const orb = new Orb(el.orb);
orb.setLevelSource(() => ({ mic: link.micLevel(), out: link.outputLevel() }));
orb.start();

let cueManualMicOn = false;
let suppressMicOnUntil = 0;
let toolSuccessSinceUser = false;
let lastDoneSoundAt = 0;

function cueMicOnIfOff() {
  if (!link.micEnabled) cueManualMicOn = true;
}

function playDone() {
  const t = performance.now();
  if (t - lastDoneSoundAt < 1400) return;
  lastDoneSoundAt = t;
  sfxDone();
}

function benignToolStop(output) {
  const out = String(output || '');
  return /^NEEDS_CONFIRMATION/.test(out) || /abort|cancel+ed|stopped by user/i.test(out.slice(0, 100));
}

// ---------- status / mode ----------

function runningCards() {
  return [...ui.cards.values()].filter((c) => c.running);
}

function deriveMode() {
  if (ui.onboarding) return { mode: 'offline', word: 'Set up Juno', detail: '' };
  switch (ui.connection) {
    case 'connecting':
      return { mode: 'thinking', word: 'Connecting', detail: '' };
    case 'reconnecting':
      return { mode: 'thinking', word: 'Reconnecting', detail: link.retry ? `try ${link.retry}` : '' };
    case 'failed':
      return { mode: 'offline', word: 'Offline', detail: '' };
    default:
      break;
  }
  const running = runningCards();
  if (ui.convo === 'operating' || running.length) {
    const card = running[running.length - 1];
    const building = running.some((c) => c.name === '__none__');
    let detail = '';
    if (card) {
      const last = card.lines.lastElementChild;
      detail = clip(sentence(last ? last.textContent : card.doing), 34);
    }
    return { mode: building ? 'building' : 'operating', word: 'Working', detail };
  }
  if (ui.convo === 'speaking') return { mode: 'speaking', word: 'Speaking', detail: '' };
  if (ui.convo === 'thinking') return { mode: 'thinking', word: 'Thinking', detail: '' };
  if (ui.convo === 'listening') return { mode: 'listening', word: 'Listening', detail: '' };
  if (ui.connection === 'connected') return { mode: ui.mic ? 'listening' : 'idle', word: ui.mic ? 'Listening' : 'Ready', detail: '' };
  return { mode: 'idle', word: 'Ready', detail: '' };
}

function renderStatus() {
  const { mode, word, detail } = deriveMode();
  el.island.dataset.mode = mode;
  orb.setState(mode === 'building' ? 'building' : mode);
  if (el.word.textContent !== word) el.word.textContent = word;
  const d = detail ? `·  ${detail}` : '';
  if (el.detail.textContent !== d) el.detail.textContent = d;

  const working = runningCards().length > 0;
  el.esc.hidden = !working;
  el.timer.hidden = !working;
  el.mic.dataset.on = String(ui.mic);
  el.conn.textContent = ui.connection === 'idle' ? 'offline' : ui.connection;
  el.conn.dataset.state = ui.connection;

  if (ui.captionHint && !ui.greeting) setHint();
}

function setHint() {
  let hint = '⌥Space to talk';
  if (ui.onboarding) hint = 'Click to finish setup';
  else if (ui.connection === 'connected') hint = ui.mic ? 'Go ahead' : 'Say “Hey Juno” or ⌥Space';
  else if (ui.connection === 'failed') hint = 'Click to retry';
  el.caption.textContent = hint;
  el.caption.classList.add('hint');
  fitCaption();
}

function setCaption(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return;
  ui.captionHint = false;
  endGreeting();
  el.caption.classList.remove('hint');
  el.caption.textContent = t.length > 220 ? `…${t.slice(-220)}` : t;
  fitCaption();
  clearTimeout(setCaption.timer);
  setCaption.timer = setTimeout(() => {
    ui.captionHint = true;
    if (!runningCards().length) setHint();
  }, 9000);
}

function fitCaption() {
  el.captionBox.classList.toggle('fits', el.caption.scrollWidth <= el.captionBox.clientWidth + 1);
}

// ---------- expand / collapse + sizing ----------

function bump() {
  ui.lastActivity = performance.now();
}

function expand() {
  bump();
  if (ui.expanded) return;
  ui.expanded = true;
  el.island.classList.remove('closing');
  el.island.dataset.expanded = 'true';
  scrollFeed(true);
}

function collapse() {
  if (!ui.expanded) return;
  el.island.classList.add('closing');
  clearTimeout(collapse.timer);
  collapse.timer = setTimeout(() => {
    if (!el.island.classList.contains('closing')) return;
    el.island.classList.remove('closing');
    ui.expanded = false;
    el.island.dataset.expanded = 'false';
    if (document.activeElement === el.input) el.input.blur();
  }, 190);
}

function toggleExpanded() {
  if (ui.expanded && !el.island.classList.contains('closing')) collapse();
  else expand();
}

let lastSize = { width: 0, height: 0 };
let sizeRaf = 0;
let shrinkTimer = null;

function requestResize() {
  if (sizeRaf) return;
  sizeRaf = requestAnimationFrame(() => {
    sizeRaf = 0;
    const r = el.island.getBoundingClientRect();
    const size = { width: Math.ceil(r.width + MARGIN * 2), height: Math.ceil(r.height + MARGIN * 2) };
    if (size.width === lastSize.width && size.height === lastSize.height) return;
    const grows = size.width >= lastSize.width && size.height >= lastSize.height;
    clearTimeout(shrinkTimer);
    const send = () => {
      lastSize = size;
      try { juno.resize(size); } catch { /* ignore */ }
    };
    // Grow immediately so nothing clips; shrink once layout has settled.
    if (grows) send();
    else shrinkTimer = setTimeout(send, 60);
  });
}

new ResizeObserver(requestResize).observe(el.island);
new ResizeObserver(fitCaption).observe(el.captionBox);

function canAutoCollapse() {
  return (
    ui.expanded &&
    !ui.hover &&
    !ui.onboarding &&
    document.activeElement !== el.input &&
    !el.input.value &&
    !runningCards().length &&
    !ui.hearing &&
    (ui.convo === 'idle' || ui.convo === 'listening')
  );
}

// ---------- feed ----------

function nearBottom() {
  return el.feed.scrollHeight - el.feed.scrollTop - el.feed.clientHeight < 40;
}

function scrollFeed(force) {
  if (force || nearBottom()) {
    requestAnimationFrame(() => { el.feed.scrollTop = el.feed.scrollHeight; });
  }
}

function append(node) {
  const stick = nearBottom();
  el.empty.hidden = true;
  el.feed.appendChild(node);
  // Keep the feed light.
  while (el.feed.children.length > 80) {
    const first = el.feed.children[1] || null;
    if (!first) break;
    first.remove();
  }
  if (stick) scrollFeed(true);
}

function bubble(kind, text = '') {
  const n = document.createElement('div');
  n.className = `msg ${kind}`;
  n.textContent = text;
  return n;
}

function notice(text, isErr) {
  const n = bubble(`notice${isErr ? ' err' : ''}`, text);
  append(n);
}

function userPending(itemId) {
  if (!itemId || ui.userBubbles.has(itemId)) return;
  const n = bubble('user pending');
  ui.userBubbles.set(itemId, n);
  append(n);
}

function userText(itemId, text, final) {
  let n = itemId ? ui.userBubbles.get(itemId) : null;
  if (!n) {
    if (final && !text) return;
    n = bubble('user');
    if (itemId) ui.userBubbles.set(itemId, n);
    append(n);
  }
  if (final) {
    if (!text) { n.remove(); ui.userBubbles.delete(itemId); return; }
    n.classList.remove('pending');
    n.textContent = text;
  } else {
    n.textContent += text;
  }
  scrollFeed();
}

function junoDelta(itemId, delta) {
  const key = itemId || '_';
  let n = ui.junoBubbles.get(key);
  if (!n) {
    n = bubble('juno live');
    ui.junoBubbles.set(key, n);
    append(n);
  }
  n.textContent += delta;
  scrollFeed();
  return n;
}

function junoDone(itemId, text) {
  const key = itemId || '_';
  let n = ui.junoBubbles.get(key);
  if (!n && text) n = junoDelta(key, '');
  if (!n) return;
  if (text) n.textContent = text;
  n.classList.remove('live');
  ui.junoBubbles.delete(key);
  if (!n.textContent.trim()) n.remove();
}

// ---------- action cards ----------

function createCard({ callId, name, args, startedAt }) {
  const meta = toolMeta(name, args);
  const root = document.createElement('div');
  root.className = 'card running';

  const head = document.createElement('div');
  head.className = 'card-head';

  const icon = document.createElement('div');
  icon.className = 'tool-icon';
  icon.innerHTML = ICONS[meta.icon] || ICONS.spark;

  const titles = document.createElement('div');
  titles.className = 'card-titles';
  const label = document.createElement('div');
  label.className = 'card-label';
  label.textContent = meta.label;
  const preview = document.createElement('div');
  preview.className = 'card-preview';
  let pv = '';
  try { pv = meta.preview(args || {}) || ''; } catch { pv = ''; }
  preview.textContent = String(pv);
  preview.title = String(pv);
  titles.append(label, preview);

  const metaBox = document.createElement('div');
  metaBox.className = 'card-meta';
  const time = document.createElement('span');
  time.className = 'card-time';
  time.textContent = '0.0s';
  const status = document.createElement('span');
  status.className = 'card-status';
  status.innerHTML = '<span class="spinner"></span>';
  metaBox.append(time, status);

  head.append(icon, titles, metaBox);

  const lines = document.createElement('div');
  lines.className = 'card-lines';

  root.append(head, lines);

  const card = { callId, name, args: args || {}, doing: meta.label, root, time, status, lines, label, startedAt: startedAt || performance.now(), running: true };
  ui.cards.set(callId, card);
  append(root);
  return card;
}

function addCardLine(card, text) {
  const t = String(text || '').trim();
  if (!t) return;
  const line = document.createElement('div');
  line.className = 'card-line';
  line.textContent = t;
  card.lines.appendChild(line);
  while (card.lines.children.length > 4) card.lines.firstChild.remove();
  scrollFeed();
}

function finishCard(card, { ok, output, ms, aborted }) {
  if (!card) return;
  card.running = false;
  const out = String(output || '').trim();
  const needsConfirm = /^NEEDS_CONFIRMATION/.test(out);
  const stopped = aborted || /abort|cancel+ed|stopped by user/i.test(out.slice(0, 80)) && !ok;
  card.root.classList.remove('running');
  card.root.classList.add(needsConfirm ? 'ask' : ok ? 'ok' : 'fail');
  card.status.innerHTML = needsConfirm ? ICONS.ask : ok ? ICONS.check : ICONS.cross;
  card.time.textContent = fmtDuration(ms != null ? ms : performance.now() - card.startedAt);
  const m = toolMeta(card.name, card.args);
  card.label.textContent = stopped ? `${m.label} · stopped` : ok || needsConfirm ? m.done : `${m.label} failed`;

  let summary = '';
  if (needsConfirm) summary = 'Needs your go-ahead';
  else if (!ok && out) summary = out;
  if (summary) {
    let o = card.root.querySelector('.card-out');
    if (!o) {
      o = document.createElement('div');
      o.className = 'card-out';
      card.root.appendChild(o);
    }
    o.textContent = summary.slice(0, 400);
  }
}

function activeCardFor(toolName) {
  const running = runningCards();
  for (let i = running.length - 1; i >= 0; i--) {
    if (!toolName || running[i].name === toolName) return running[i];
  }
  return running[running.length - 1] || null;
}

// ---------- onboarding ----------

function showOnboarding(message, kind) {
  ui.onboarding = true;
  const msg = String(message || '');
  const keyIssue = /api[_ ]?key|OPENAI_API_KEY|401|unauthori[sz]ed|missing/i.test(msg);
  if (keyIssue) {
    el.obTitle.textContent = 'Juno needs an OpenAI key';
    el.obText.textContent = 'Add your key to ~/.juno/.env, then try again. It stays on this Mac.';
    el.obCode.textContent = 'mkdir -p ~/.juno\necho "OPENAI_API_KEY=sk-..." >> ~/.juno/.env';
    el.obCode.hidden = false;
    el.obDocs.hidden = false;
  } else {
    el.obTitle.textContent = kind === 'network' ? 'Can’t reach OpenAI' : 'Couldn’t start a session';
    el.obText.textContent = msg || 'Something went wrong while connecting.';
    el.obCode.hidden = true;
    el.obDocs.hidden = true;
  }
  el.onboarding.hidden = false;
  expand();
  renderStatus();
}

function hideOnboarding() {
  ui.onboarding = false;
  el.onboarding.hidden = true;
  renderStatus();
}

el.obRetry.addEventListener('click', () => {
  hideOnboarding();
  cueMicOnIfOff();
  link.connect({ mic: true });
});

el.obDocs.addEventListener('click', () => {
  try { juno.openExternal('https://platform.openai.com/api-keys'); } catch { /* ignore */ }
});

// ---------- link events ----------

link.on('connection', ({ state }) => {
  const prev = ui.connection;
  ui.connection = state;
  if (state === 'connected') {
    if (prev === 'reconnecting') suppressMicOnUntil = performance.now() + 1200;
    hideOnboarding();
  }
  if (state === 'failed') cueManualMicOn = false;
  if (state === 'reconnecting') setCaption('Connection dropped, reconnecting');
  renderStatus();
});

link.on('state', ({ state, hearing }) => {
  ui.convo = state;
  ui.hearing = !!hearing;
  if (state !== 'idle' && state !== 'listening') bump();
  if (hearing) bump();
  if (state !== 'operating') ui.step = null;
  renderStatus();
});

link.on('mic', ({ enabled }) => {
  const wasOn = ui.mic;
  ui.mic = !!enabled;
  if (typeof juno.setMicState === 'function') {
    try { juno.setMicState(ui.mic); } catch { /* wake helper is optional */ }
  }
  if (!wasOn && ui.mic) {
    const automaticReconnect = performance.now() < suppressMicOnUntil;
    if (!automaticReconnect && cueManualMicOn) listenOn();
    cueManualMicOn = false;
  } else if (wasOn && !ui.mic) {
    listenOff();
    cueManualMicOn = false;
  }
  renderStatus();
});

link.on('user:pending', ({ itemId }) => {
  toolSuccessSinceUser = false;
  userPending(itemId);
  bump();
});

link.on('user:delta', ({ itemId, delta }) => {
  userText(itemId, delta, false);
  const n = ui.userBubbles.get(itemId);
  if (n) setCaption(n.textContent);
  bump();
});

link.on('user:transcript', ({ itemId, text }) => {
  // Switching tasks: a real new request while Juno is still working stops the old task so it never gets stuck.
  try {
    const words = String(text || '').trim().split(/\s+/).filter((w) => /[a-z]/i.test(w));
    const ack = /^(ok(ay)?|cool|nice|thanks?|thank you|great|yes|yeah|yep|no|nope|sure|alright)[.!]?$/i.test(String(text || '').trim());
    if (!MOCK && words.length >= 3 && !ack && (link.activeTools > 0 || runningCards().length)) juno.abort();
  } catch { /* ignore */ }
  userText(itemId, text, true);
  if (text) {
    setCaption(text);
    expand();
  }
});

// ---------- live subtitles: Juno's words reveal one by one under the pill ----------
const subs = (() => {
  const box = document.createElement('div'); box.className = 'subs'; box.hidden = true;
  const p = document.createElement('p'); p.className = 'subs-text'; box.appendChild(p);
  const pill = document.getElementById('pill'); pill.insertAdjacentElement('afterend', box);
  let item = null; let buf = ''; let shown = 0; let hideT = 0; let queue = []; let pump = 0;
  const MAX_WORDS = 18;
  function flush() {
    pump = 0;
    if (!queue.length) return;
    const w = queue.shift();
    const span = document.createElement('span'); span.className = 'w'; span.textContent = w;
    p.appendChild(span); p.appendChild(document.createTextNode(' '));
    const spans = p.querySelectorAll('.w');
    spans.forEach((s, i) => s.classList.toggle('old', i < spans.length - 7));
    if (spans.length > MAX_WORDS) { for (let i = 0; i < spans.length - MAX_WORDS; i++) { const s = spans[i]; const nx = s.nextSibling; s.remove(); if (nx && nx.nodeType === 3) nx.remove(); } }
    pump = setTimeout(flush, queue.length > 6 ? 28 : 62);
  }
  return {
    delta(itemId, delta) {
      if (itemId !== item) { item = itemId; buf = ''; shown = 0; queue = []; p.textContent = ''; }
      clearTimeout(hideT); box.hidden = false; box.classList.remove('out');
      el.island.classList.add('has-subs');
      buf += delta;
      const words = buf.split(/\s+/).filter(Boolean);
      const complete = /\s$/.test(buf) ? words.length : words.length - 1;
      while (shown < complete) queue.push(words[shown++]);
      if (!pump) flush();
    },
    done(text) {
      const words = String(text || buf).split(/\s+/).filter(Boolean);
      while (shown < words.length) queue.push(words[shown++]);
      if (!pump) flush();
      clearTimeout(hideT);
      hideT = setTimeout(() => { box.classList.add('out'); setTimeout(() => { if (box.classList.contains('out')) { box.hidden = true; el.island.classList.remove('has-subs'); } }, 380); }, 3800);
    },
  };
})();

link.on('assistant:delta', ({ itemId, delta }) => {
  const n = junoDelta(itemId, delta);
  setCaption(n.textContent);
  try { subs.delta(itemId, delta); } catch { /* visuals only */ }
  expand();
});

link.on('assistant:done', ({ itemId, text }) => {
  junoDone(itemId, text);
  try { subs.done(text); } catch { /* visuals only */ }
  if (toolSuccessSinceUser && !runningCards().length) {
    playDone();
    toolSuccessSinceUser = false;
  }
  bump();
});

link.on('tool:start', (evt) => {
  if (PLAN_TOOLS.has(evt.name)) { bump(); return; }
  sfxToolStart();
  if (!runningCards().length) ui.opStart = performance.now();
  ui.step = null;
  createCard(evt);
  const meta = toolMeta(evt.name, evt.args);
  setCaption(meta.label);
  expand();
  renderStatus();
});

link.on('tool:end', (evt) => {
  const card = ui.cards.get(evt.callId);
  finishCard(card, evt);
  const realError = evt.ok === false && !benignToolStop(evt.output);
  if (card && realError) {
    flashError();
    sfxError();
    toolSuccessSinceUser = false;
  } else if (evt.ok && !PLAN_TOOLS.has(evt.name)) {
    toolSuccessSinceUser = true;
  } else if (!evt.ok) {
    toolSuccessSinceUser = false;
  }
  bump();
  renderStatus();
});

link.on('error', ({ message, kind, fatal }) => {
  if (fatal && (kind === 'session' || kind === 'network')) {
    showOnboarding(message, kind);
    return;
  }
  if (kind === 'mic') {
    notice(message, true);
    setCaption(message);
    expand();
    return;
  }
  if (kind === 'server') {
    flashError();
    notice(message.length > 90 ? `${message.slice(0, 90)}…` : message, true);
  }
});

// ---------- main-process events ----------

if (typeof juno.onEvent === 'function') {
  juno.onEvent((evt) => {
    if (!evt || typeof evt !== 'object') return;
    switch (evt.type) {
      case 'hotkey:talk':
        bump();
        hideOnboardingIfRetrying();
        if (evt.source === 'tray' && typeof evt.muted === 'boolean') {
          if (evt.muted) link.setMic(false);
          else { cueMicOnIfOff(); link.connect({ mic: true }); }
        } else if (evt.source === 'wake') {
          if (link.micEnabled) listenOn();
          cueMicOnIfOff();
          link.connect({ mic: true });
        } else {
          cueMicOnIfOff();
          link.toggleMic();
        }
        break;
      case 'tool:progress': {
        if (evt.kind === 'plan') { setPlan(evt); bump(); break; }
        if (evt.kind === 'plan:update') { updatePlan(evt); bump(); break; }
        if (PLAN_TOOLS.has(evt.tool)) break;
        const card = activeCardFor(evt.tool);
        if (card) addCardLine(card, evt.text);
        if (evt.step != null) ui.step = evt.step;
        if (evt.text) setCaption(evt.text);
        bump();
        renderStatus();
        break;
      }
      case 'tool:aborted':
        plan.done = true;
        for (const card of runningCards()) {
          addCardLine(card, 'Stopped');
          card.label.textContent = `${toolMeta(card.name, card.args).label} · stopping`;
        }
        setCaption('Stopped');
        notice('Stopped');
        bump();
        break;
      case 'show':
        orb.start();
        el.island.classList.remove('appear');
        void el.island.offsetWidth;
        el.island.classList.add('appear');
        break;
      case 'boot':
        greet(evt.name, evt.greeting);
        // Pre-connect the voice link with the mic muted so the first "Hey Juno" answers instantly.
        if (!MOCK) setTimeout(() => { if (!link.connected) link.connect({ mic: false }).catch(() => {}); }, 2800);
        break;
      case 'hide':
        break;
      default:
        break;
    }
  });
}

function hideOnboardingIfRetrying() {
  if (ui.onboarding) hideOnboarding();
}

// ---------- user input ----------

el.pillMain.addEventListener('click', () => {
  if (ui.connection === 'failed' && !ui.onboarding) {
    cueMicOnIfOff();
    link.connect({ mic: true });
    return;
  }
  toggleExpanded();
});

el.mic.addEventListener('click', (e) => {
  e.stopPropagation();
  bump();
  hideOnboardingIfRetrying();
  cueMicOnIfOff();
  link.toggleMic();
});

el.input.addEventListener('input', () => {
  el.composer.classList.toggle('has-text', !!el.input.value.trim());
  bump();
});

el.input.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (el.input.value) el.input.value = '';
    else { el.input.blur(); collapse(); }
    el.composer.classList.remove('has-text');
  }
});

el.composer.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = el.input.value.trim();
  if (!text) return;
  el.input.value = '';
  el.composer.classList.remove('has-text');
  sendText(text);
});

el.feed.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (chip && chip.dataset.say) sendText(chip.dataset.say);
});

function sendText(text) {
  hideOnboardingIfRetrying();
  toolSuccessSinceUser = false;
  append(bubble('user', text));
  setCaption(text);
  expand();
  link.sendText(text);
}

el.island.addEventListener('mouseenter', () => { ui.hover = true; });
el.island.addEventListener('mouseleave', () => { ui.hover = false; bump(); });

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && runningCards().length && typeof juno.abort === 'function') {
    juno.abort();
  }
});

// ---------- ticking ----------

let lastLvl = -1;
function tick() {
  requestAnimationFrame(tick);
  const lvl = Math.round(link.micLevel() * 20) / 20;
  if (lvl !== lastLvl) {
    lastLvl = lvl;
    el.mic.style.setProperty('--lvl', String(lvl));
  }
  drawWave(performance.now());
}
requestAnimationFrame(tick);

const WAKE_IDLE_MUTE_MS = 20000;
let wakeIdleSince = 0;

setInterval(() => {
  const now = performance.now();
  const running = runningCards();
  for (const card of running) card.time.textContent = fmtDuration(now - card.startedAt);
  if (running.length) {
    const s = Math.floor((now - ui.opStart) / 1000);
    el.timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    bump();
  }

  const wakeBusy = ui.hearing || running.length > 0 || link.responseActive || link.inflightResponseCreate ||
    link.activeTools > 0 || link.toolBatches.size > 0 ||
    ui.convo === 'thinking' || ui.convo === 'speaking' || ui.convo === 'operating';
  if (!ui.mic || wakeBusy) {
    wakeIdleSince = 0;
  } else {
    if (!wakeIdleSince) wakeIdleSince = now;
    if (now - wakeIdleSince >= WAKE_IDLE_MUTE_MS) {
      wakeIdleSince = 0;
      link.setMic(false);
      setCaption('Say “Hey Juno” or ⌥Space');
    }
  }

  if (canAutoCollapse() && now - ui.lastActivity > IDLE_COLLAPSE_MS) collapse();

  // Voice-only: the pill disappears when Juno isn't listening, thinking, speaking or working.
  if (!MOCK) {
    const planBusy = plan && plan.steps.length && !plan.done && (running.length > 0 || now - ui.lastActivity < 10000);
    const busy = ui.mic || wakeBusy || link.assistantAudio || ui.onboarding || planBusy;
    if (busy) {
      if (hiddenByIdle) { try { juno.show && juno.show(); } catch { /* ignore */ } }
      hideIdleSince = 0; hiddenByIdle = false;
    }
    else {
      if (!hideIdleSince) hideIdleSince = now;
      if (!hiddenByIdle && now - hideIdleSince > HIDE_IDLE_MS) {
        hiddenByIdle = true;
        plan.steps = []; plan.done = true; el.mission.hidden = true;
        collapse();
        try { juno.hide(); } catch { /* ignore */ }
      }
    }
  }
}, 250);

renderStatus();

// ---------- mission board ----------

const plan = { title: '', steps: [], t0: 0, done: false };
const STEP_ICON = {
  done: '<svg viewBox="0 0 12 12"><path d="M3 6.2l2 2 4-4.4"/></svg>',
  failed: '<svg viewBox="0 0 12 12"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5"/></svg>',
};

function stepLabel(s) {
  if (s == null) return '';
  if (typeof s === 'string') return s;
  return String(s.title || s.label || s.text || s.step || s.name || '');
}

function setPlan(evt) {
  const steps = Array.isArray(evt.steps) ? evt.steps : [];
  plan.title = String(evt.title || 'Plan');
  plan.steps = steps.map((st) => ({
    label: stepLabel(st),
    status: (st && typeof st === 'object' && st.status) || 'pending',
    note: (st && typeof st === 'object' && st.note) || '',
    node: null,
  }));
  plan.t0 = performance.now();
  plan.done = false;
  el.missionTitle.textContent = plan.title;
  el.missionStamp.hidden = true;
  el.mission.classList.remove('complete');
  el.missionSteps.textContent = '';
  plan.steps.forEach((st, i) => {
    const li = document.createElement('li');
    li.className = 'step';
    li.style.animationDelay = `${60 + i * 55}ms`;
    li.innerHTML = '<span class="step-glyph"></span><span class="step-text"><div class="step-label"></div><div class="step-note"></div></span>';
    li.querySelector('.step-label').textContent = st.label;
    st.node = li;
    el.missionSteps.appendChild(li);
    paintStep(st, false);
  });
  el.mission.hidden = false;
  // restart entrance animation
  el.mission.style.animation = 'none';
  void el.mission.offsetWidth;
  el.mission.style.animation = '';
  expand();
  requestAnimationFrame(updateRail);
  if (!plan.steps.some((s) => s.status === 'active')) setCaption(plan.title);
}

function paintStep(st, animate) {
  const li = st.node;
  if (!li) return;
  const prev = li.dataset.status;
  li.dataset.status = st.status;
  li.className = `step ${st.status}${animate && st.status === 'done' && prev !== 'done' ? ' pop' : ''}`;
  li.querySelector('.step-glyph').innerHTML = STEP_ICON[st.status] || '';
  li.querySelector('.step-note').textContent = st.note || '';
}

function updatePlan(evt) {
  const i = Number(evt.index);
  if (!Number.isInteger(i) || !plan.steps[i]) return;
  const st = plan.steps[i];
  const status = ['pending', 'active', 'done', 'failed'].includes(evt.status) ? evt.status : st.status;
  if (status === 'active') {
    // only one active step at a time
    for (const o of plan.steps) if (o !== st && o.status === 'active') { o.status = 'done'; paintStep(o, true); }
  }
  st.status = status;
  if (evt.note != null) st.note = String(evt.note);
  paintStep(st, true);
  if (status === 'active') setCaption(`${st.label}${st.note ? ` · ${st.note}` : ''}`);
  if (status === 'active' && ui.expanded === false) expand();
  updateRail();
  const finished = plan.steps.length && plan.steps.every((s) => s.status === 'done' || s.status === 'failed');
  if (finished && !plan.done) {
    plan.done = true;
    const failed = plan.steps.filter((s) => s.status === 'failed').length;
    el.missionStamp.textContent = failed ? `${failed} failed · ${fmtDuration(performance.now() - plan.t0)}` : `Done · ${fmtDuration(performance.now() - plan.t0)}`;
    el.missionStamp.hidden = false;
    el.mission.classList.add('complete');
    if (failed) sfxError();
    else {
      playDone();
      toolSuccessSinceUser = false;
    }
  }
}

function updateRail() {
  let last = -1;
  plan.steps.forEach((s, i) => { if (s.status !== 'pending') last = i; });
  const rows = plan.steps.map((s) => s.node).filter(Boolean);
  if (!rows.length) return;
  const lastRow = rows[rows.length - 1];
  const total = Math.max(1, lastRow.offsetTop + 10 - 9);
  const h = last < 0 ? 0 : Math.max(0, rows[last].offsetTop + 10 - 9);
  el.missionFill.style.height = `${Math.min(100, (h / total) * 100)}%`;
}

// ---------- waveform ----------

const WAVE_SHAPE = [0.5, 0.82, 1, 0.78, 0.46];
let waveLevel = 0;
function drawWave(now) {
  if (!waveBars.length) return;
  const mode = el.island.dataset.mode;
  let target = 0;
  if (MOCK) target = mode === 'listening' || mode === 'speaking' ? 0.55 + 0.35 * Math.sin(now / 260) : 0;
  else if (mode === 'listening') target = link.micLevel();
  else if (mode === 'speaking') target = link.outputLevel();
  target = Math.min(1, target * 1.6);
  waveLevel += (target - waveLevel) * (target > waveLevel ? 0.5 : 0.15);
  for (let i = 0; i < waveBars.length; i++) {
    const jitter = 0.62 + 0.38 * Math.sin(now / 95 + i * 1.7) * Math.sin(now / 160 + i);
    const idle = 0.06 + 0.04 * Math.sin(now / 700 + i * 0.9);
    const h = Math.max(idle, waveLevel * WAVE_SHAPE[i] * jitter);
    waveBars[i].style.setProperty('--h', h.toFixed(3));
  }
}

// ---------- error flash ----------

function flashError() {
  el.island.classList.remove('flash-err');
  void el.island.offsetWidth;
  el.island.classList.add('flash-err');
  clearTimeout(flashError.t);
  flashError.t = setTimeout(() => el.island.classList.remove('flash-err'), 950);
}

// ---------- boot greeting ----------

function greetingFor(name) {
  const h = new Date().getHours();
  const part = h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : 'Good evening';
  return name ? `${part}, ${name}` : part;
}

let greeted = false;
function greet(name, greeting) {
  if (greeted) return;
  greeted = true;
  clearTimeout(greet.fallback);
  const text = String(greeting || greetingFor(name ? String(name) : ''));
  ui.greeting = true;
  const delay = el.island.classList.contains('booting') ? 220 : 60;
  setTimeout(() => {
    if (!ui.greeting) return;
    el.caption.classList.remove('hint');
    el.caption.classList.add('greet');
    el.caption.textContent = text;
    fitCaption();
    greet.hold = setTimeout(() => {
      endGreeting();
      if (ui.captionHint) setHint();
    }, 2000);
  }, delay);
}

function endGreeting() {
  if (!ui.greeting) return;
  ui.greeting = false;
  clearTimeout(greet.hold);
  el.caption.classList.remove('typing', 'greet');
}

// Drop-in morph plays once per launch; greet even if main never sends a boot event.
setTimeout(() => el.island.classList.remove('booting'), MOCK && !new URLSearchParams(location.search).has('boot') ? 0 : 1600);
greet.fallback = setTimeout(() => greet(''), MOCK ? 0 : 2600);

// ---------- preview bridge (only when opened outside Electron) ----------

function previewBridge() {
  console.warn('[juno] window.juno missing: running in preview mode');
  return {
    getSession: async () => ({ ok: false, error: 'OPENAI_API_KEY is missing (preview mode)' }),
    runTool: async (name) => ({ ok: true, output: `preview: ${name}` }),
    resize: () => {},
    onEvent: () => () => {},
    openExternal: (url) => window.open(url, '_blank'),
    quit: () => {},
    hide: () => {},
    setMicState: () => {},
  };
}

function mockBridge() {
  return {
    getSession: async () => ({ ok: false, error: 'mock mode' }),
    runTool: async (name) => ({ ok: true, output: `mock: ${name}` }),
    resize: () => {},
    onEvent: (cb) => { mockListeners.add(cb); return () => mockListeners.delete(cb); },
    openExternal: () => {},
    quit: () => {},
    hide: () => {},
    abort: () => {},
    setMicState: () => {},
  };
}

// Visual QA: index.html?mock=1[&state=operating|building|listening|speaking|idle][&collapsed=1][&boot=1][&done=1]
if (MOCK) {
  const q = new URLSearchParams(location.search);
  if (!q.has('clear')) {
    document.documentElement.style.background = '#5a6470';
  }
  const push = (evt) => mockListeners.forEach((cb) => cb(evt));
  const state = q.get('state') || 'operating';
  greeted = false;
  clearTimeout(greet.fallback);
  if (q.has('boot')) {
    push({ type: 'boot', name: 'Arnav' });
  } else {
    ui.connection = 'connected';
    ui.mic = true;
    if (state !== 'idle') {
      append(bubble('user', 'Plan a quick launch for Juno: slide deck, a tweet, and open it all.'));
      const j = bubble('juno', 'On it. Three moves.');
      append(j);
      link.emit('tool:start', { callId: 'p0', name: 'set_plan', args: {} });
      push({ type: 'tool:progress', tool: 'set_plan', kind: 'plan', title: 'Launch Juno tonight', steps: ['Find the slides in Finder', 'Draft the launch tweet in Notes', 'Open both side by side'] });
      link.emit('tool:end', { callId: 'p0', name: 'set_plan', ok: true, output: 'ok', ms: 4 });
      push({ type: 'tool:progress', tool: 'update_plan', kind: 'plan:update', index: 0, status: 'done', note: '~/Desktop/juno-builds/juno-landing' });
      const c1 = createCard({ callId: 'd1', name: 'operate_computer', args: { task: 'Open the Keynote deck and start from slide 1, dark glass, liquid light' } });
      finishCard(c1, { ok: true, output: '', ms: 41200 });
      const c2 = createCard({ callId: 'd2', name: 'open_target', args: { app: 'Notes', target: 'Notes' } });
      finishCard(c2, { ok: true, output: '', ms: 620 });
      if (q.has('done')) {
        plan.t0 = performance.now() - 14200;
        push({ type: 'tool:progress', tool: 'update_plan', kind: 'plan:update', index: 1, status: 'done' });
        push({ type: 'tool:progress', tool: 'update_plan', kind: 'plan:update', index: 2, status: 'done' });
        append(bubble('juno', 'Done. Page is live on the left, tweet on the right.'));
        ui.convo = 'speaking';
      } else {
        push({ type: 'tool:progress', tool: 'update_plan', kind: 'plan:update', index: 1, status: 'active', note: 'typing into Notes' });
        if (state === 'operating') {
          link.emit('tool:start', { callId: 'd3', name: 'operate_computer', args: { task: 'Arrange Safari and Notes side by side' }, startedAt: performance.now() - 7400 });
          ui.opStart = performance.now() - 7400;
          push({ type: 'tool:progress', tool: 'operate_computer', text: 'clicking Window menu in Notes', step: 4 });
          push({ type: 'tool:progress', tool: 'operate_computer', text: 'moving Notes to the right', step: 4 });
          ui.convo = 'operating';
        } else if (state === 'building') {
          link.emit('tool:start', { callId: 'd3', name: 'operate_computer', args: { task: 'Open the deck in Keynote' }, startedAt: performance.now() - 12400 });
          ui.opStart = performance.now() - 12400;
          push({ type: 'tool:progress', tool: 'operate_computer', text: 'opening Keynote' });
          ui.convo = 'operating';
        } else {
          ui.convo = state;
        }
      }
    }
    if (q.has('collapsed')) {
      ui.expanded = false;
      el.island.dataset.expanded = 'false';
    }
    renderStatus();
  }
}
