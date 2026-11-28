// Guide Mode overlay: a quiet system-blue ring around the target plus a graphite callout.
// Loaded as a separate module so the main overlay can keep its own event handling.

const EASE = 'cubic-bezier(.2,.8,.2,1)';
const RING = 44;

const css = `
  #juno-guide-layer,
  #juno-guide-layer * {
    pointer-events: none !important;
    box-sizing: border-box;
  }
  #juno-guide-layer {
    position: fixed;
    inset: 0;
    z-index: 30;
    overflow: hidden;
    font-family: -apple-system, "SF Pro Text", "Helvetica Neue", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .juno-guide-dim { display: none; }
  .juno-guide-ring {
    position: fixed;
    left: 0;
    top: 0;
    width: ${RING}px;
    height: ${RING}px;
    opacity: 0;
    transform: translate(-100px, -100px);
    transition: transform 220ms ${EASE}, opacity 200ms ${EASE};
    will-change: transform, opacity;
  }
  .juno-guide-ring.on { opacity: 1; }
  .juno-guide-ring::before {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 12px;
    border: 2px solid #0A84FF;
    animation: junoGuidePulse 1.6s ease-in-out infinite;
  }
  .juno-guide-halo, .juno-guide-core { display: none; }
  .juno-guide-label {
    position: fixed;
    max-width: 280px;
    padding: 9px 12px 10px;
    border-radius: 10px;
    background: rgba(28,28,30,.82);
    backdrop-filter: blur(24px) saturate(160%);
    -webkit-backdrop-filter: blur(24px) saturate(160%);
    box-shadow: inset 0 0 0 1px rgba(255,255,255,.09), 0 12px 40px rgba(0,0,0,.35);
    color: #F5F5F7;
    opacity: 0;
    transform: translateY(4px);
    transition:
      left 220ms ${EASE},
      top 220ms ${EASE},
      opacity 200ms ${EASE},
      transform 200ms ${EASE};
    will-change: left, top, opacity, transform;
  }
  .juno-guide-label.on {
    opacity: 1;
    transform: none;
  }
  .juno-guide-text {
    display: block;
    font: 500 13px/1.35 -apple-system, "SF Pro Text", sans-serif;
    letter-spacing: -0.005em;
  }
  .juno-guide-step {
    display: block;
    margin-top: 3px;
    color: #6E6E73;
    font: 400 11px/1.2 -apple-system, "SF Pro Text", sans-serif;
  }
  .juno-guide-step:empty { display: none; }
  .juno-guide-key-toast {
    position: fixed;
    left: 50%;
    bottom: 82px;
    max-width: min(520px, calc(100vw - 48px));
    padding: 12px 14px 13px;
    border-radius: 14px;
    background: rgba(28,28,30,.82);
    backdrop-filter: blur(24px) saturate(160%);
    -webkit-backdrop-filter: blur(24px) saturate(160%);
    box-shadow: inset 0 0 0 1px rgba(255,255,255,.09), 0 12px 40px rgba(0,0,0,.35);
    color: #F5F5F7;
    opacity: 0;
    transform: translate(-50%, 8px);
    transition: opacity 220ms ${EASE}, transform 220ms ${EASE};
  }
  .juno-guide-key-toast.on {
    opacity: 1;
    transform: translate(-50%, 0);
  }
  .juno-guide-key-label {
    margin-bottom: 9px;
    color: #F5F5F7;
    font: 500 13px/1.3 -apple-system, "SF Pro Text", sans-serif;
    letter-spacing: -0.005em;
    text-align: center;
  }
  .juno-guide-keycaps {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .juno-guide-keycap {
    min-width: 32px;
    padding: 7px 9px;
    border-radius: 6px;
    background: rgba(255,255,255,.07);
    box-shadow: inset 0 0 0 1px rgba(255,255,255,.12), 0 1px 0 rgba(0,0,0,.4);
    color: #F5F5F7;
    font: 500 13px/1 -apple-system, "SF Pro Text", sans-serif;
    text-align: center;
  }
  .juno-guide-keycap.mod { color: #F5F5F7; }
  .juno-guide-keycap.text {
    max-width: 410px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-inline: 11px;
    color: #F5F5F7;
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
    font-size: 11.5px;
  }
  .juno-guide-plus {
    color: #6E6E73;
    font: 500 11px/1 -apple-system, "SF Pro Text", sans-serif;
  }
  @keyframes junoGuidePulse {
    0%, 100% { transform: scale(1); opacity: 1; }
    50% { transform: scale(1.08); opacity: .55; }
  }
`;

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
const MODS = new Set(['cmd', 'command', 'meta', 'super', 'shift', 'alt', 'option', 'opt', 'ctrl', 'control', 'fn']);

function inject() {
  const style = document.createElement('style');
  style.id = 'juno-guide-style';
  style.textContent = css;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'juno-guide-layer';
  root.innerHTML = `
    <div class="juno-guide-dim" aria-hidden="true"></div>
    <div class="juno-guide-ring" aria-hidden="true"><div class="juno-guide-halo"></div><div class="juno-guide-core"></div></div>
    <div class="juno-guide-label" aria-hidden="true"><span class="juno-guide-text"></span><span class="juno-guide-step"></span></div>
    <div class="juno-guide-key-toast" aria-hidden="true">
      <div class="juno-guide-key-label"></div>
      <div class="juno-guide-keycaps"></div>
    </div>
  `;
  document.body.appendChild(root);
  return {
    root,
    dim: root.querySelector('.juno-guide-dim'),
    ring: root.querySelector('.juno-guide-ring'),
    label: root.querySelector('.juno-guide-label'),
    labelText: root.querySelector('.juno-guide-text'),
    labelStep: root.querySelector('.juno-guide-step'),
    keyToast: root.querySelector('.juno-guide-key-toast'),
    keyLabel: root.querySelector('.juno-guide-key-label'),
    keyCaps: root.querySelector('.juno-guide-keycaps'),
  };
}

const ui = inject();
let guideOn = false;
let gx = window.innerWidth / 2;
let gy = window.innerHeight / 2;
let keyTimer = 0;
let ringPlaced = false;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// No screen dim in v3; kept as a no-op so callers stay unchanged.
function paintSpotlight() {}

function placeLabel(x, y) {
  const width = ui.label.offsetWidth || 190;
  const height = ui.label.offsetHeight || 39;
  let left = x + RING / 2 + 12;
  if (left + width > window.innerWidth - 14) left = x - width - RING / 2 - 12;
  left = clamp(left, 12, Math.max(12, window.innerWidth - width - 12));
  const top = clamp(y - height / 2, 12, Math.max(12, window.innerHeight - height - 12));
  ui.label.style.left = `${Math.round(left)}px`;
  ui.label.style.top = `${Math.round(top)}px`;
}

function showGuide(evt) {
  const x = Number(evt.x);
  const y = Number(evt.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  gx = x;
  gy = y;
  const label = String(evt.label || 'Do this step').trim() || 'Do this step';
  ui.labelText.textContent = label;
  const step = Number(evt.step);
  const total = Number(evt.total ?? evt.steps);
  ui.labelStep.textContent = typeof evt.stepText === 'string' ? evt.stepText
    : Number.isFinite(step) && step > 0 ? (Number.isFinite(total) && total > 0 ? `Step ${step} of ${total}` : `Step ${step}`) : '';
  hideKeys();
  const firstPlacement = !ringPlaced;
  if (firstPlacement) ui.ring.style.transitionProperty = 'none';
  ui.ring.style.transform = `translate(${Math.round(x - RING / 2)}px, ${Math.round(y - RING / 2)}px)`;
  ringPlaced = true;
  paintSpotlight(x, y);
  placeLabel(x, y);
  requestAnimationFrame(() => {
    ui.ring.style.transitionProperty = '';
    ui.dim.classList.add('on');
    ui.ring.classList.add('on');
    ui.label.classList.add('on');
    placeLabel(x, y);
  });
  guideOn = true;
}

function hideTarget() {
  guideOn = false;
  ui.dim.classList.remove('on');
  ui.ring.classList.remove('on');
  ui.label.classList.remove('on');
}

function hideGuide() {
  hideTarget();
  hideKeys();
}

function keyText(k) {
  const s = String(k || '').trim();
  if (!s) return '';
  const lower = s.toLowerCase();
  return KEY_GLYPHS[lower] || (s.length === 1 ? s.toUpperCase() : s.replace(/^key/i, '').replace(/^digit/i, ''));
}

function splitKeys(keys) {
  const list = Array.isArray(keys) ? keys : String(keys || '').split(/[+\s]+/);
  return list.flatMap((k) => String(k).split('+')).map((k) => k.trim()).filter(Boolean);
}

function renderKeycaps(keys, text) {
  ui.keyCaps.textContent = '';
  const parts = splitKeys(keys);
  const typeText = String(text || '').trim();
  if (typeText) {
    const cap = document.createElement('span');
    cap.className = 'juno-guide-keycap text';
    cap.textContent = typeText.length > 54 ? `${typeText.slice(0, 53)}…` : typeText;
    ui.keyCaps.appendChild(cap);
    return;
  }
  parts.forEach((part, index) => {
    if (index) {
      const plus = document.createElement('span');
      plus.className = 'juno-guide-plus';
      plus.textContent = '+';
      ui.keyCaps.appendChild(plus);
    }
    const cap = document.createElement('span');
    const lower = part.toLowerCase();
    cap.className = `juno-guide-keycap${MODS.has(lower) ? ' mod' : ''}${part.length > 3 && !KEY_GLYPHS[lower] ? ' text' : ''}`;
    cap.textContent = keyText(part);
    ui.keyCaps.appendChild(cap);
  });
  if (!parts.length) {
    const cap = document.createElement('span');
    cap.className = 'juno-guide-keycap';
    cap.textContent = 'key';
    ui.keyCaps.appendChild(cap);
  }
}

function showKeys(evt) {
  clearTimeout(keyTimer);
  hideTarget();
  ui.keyLabel.textContent = String(evt.label || 'Use the keyboard').trim() || 'Use the keyboard';
  renderKeycaps(evt.keys, evt.text);
  requestAnimationFrame(() => ui.keyToast.classList.add('on'));
  keyTimer = setTimeout(hideKeys, 6800);
}

function hideKeys() {
  clearTimeout(keyTimer);
  keyTimer = 0;
  ui.keyToast.classList.remove('on');
}

function handle(evt) {
  if (!evt || typeof evt !== 'object') return;
  if (evt.type === 'guide') {
    if (evt.off) hideGuide();
    else showGuide(evt);
  } else if (evt.type === 'guide-key') {
    if (evt.off) hideKeys();
    else showKeys(evt);
  }
}

if (window.junoOverlay && typeof window.junoOverlay.onOverlay === 'function') {
  window.junoOverlay.onOverlay(handle);
}

window.__junoGuideTest = handle;

window.addEventListener('resize', () => {
  if (guideOn) {
    paintSpotlight(gx, gy);
    placeLabel(gx, gy);
  }
});

// Visual QA extension of overlay/index.html?mock=1: use mode=guide or mode=guide-key.
if (!window.junoOverlay && new URLSearchParams(location.search).has('mock')) {
  const q = new URLSearchParams(location.search);
  const mode = q.get('mode') || 'drive';
  if (mode.startsWith('guide')) setTimeout(() => {
    if (mode.startsWith('guide') && typeof window.__junoOverlayTest === 'function') {
      window.__junoOverlayTest({ type: 'operate', on: false });
      window.__junoOverlayTest({ type: 'cards:clear' });
    }
    if (mode === 'guide-key') {
      handle({ type: 'guide-key', label: 'Press Command and Space', keys: ['cmd', 'space'] });
    } else if (mode === 'guide-type') {
      handle({ type: 'guide-key', label: 'Type this exact text', keys: [], text: 'Juno ships tonight.' });
    } else {
      handle({ type: 'guide', x: window.innerWidth * 0.58, y: window.innerHeight * 0.43, label: 'Click the Apple menu', step: 2, total: 4 });
    }
  }, 0);
}
