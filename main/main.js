'use strict';
// Juno main process: windows, tray, global shortcuts, IPC, tool execution.

const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');
const {
  app, BrowserWindow, Tray, Menu, nativeImage, globalShortcut, ipcMain,
  screen, shell, session, systemPreferences,
} = require('electron');
const config = require('./config');

const ROOT = config.root;
const PRELOAD = path.join(__dirname, 'preload.js');

const COLLAPSED = { width: 420, height: 64 };
const MAX_SIZE = { width: 460, height: 620 };
const ASSETS = path.join(ROOT, 'assets');
const ISLAND_TOP_GAP = 8;

let island = null;
let overlay = null;
let tray = null;
let islandVisible = true;
let micMuted = false;

// ---------- helpers ----------

function primaryDisplay() { return screen.getPrimaryDisplay(); }

function alive(win) { return win && !win.isDestroyed(); }

function sendIsland(evt) {
  if (alive(island)) island.webContents.send('juno:event', evt);
}

function sendOverlay(evt) {
  if (alive(overlay)) overlay.webContents.send('overlay', evt);
}

function clip(text, max = 6000) {
  const s = typeof text === 'string' ? text : (text == null ? '' : String(text));
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.7);
  const tail = max - head - 40;
  return s.slice(0, head) + `\n…[${s.length - head - tail} chars clipped]…\n` + s.slice(-tail);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- island geometry ----------

let islandSize = { ...COLLAPSED };
let resizeTimer = null;

function islandBoundsFor(size) {
  const wa = primaryDisplay().workArea;
  const width = Math.round(size.width);
  const height = Math.round(size.height);
  return {
    x: Math.round(wa.x + (wa.width - width) / 2),
    y: Math.round(wa.y + ISLAND_TOP_GAP),
    width,
    height,
  };
}

function notifyOverlayIsland() {
  if (!alive(island)) return;
  const b = island.getBounds();
  const d = primaryDisplay().bounds;
  sendOverlay({ type: 'island', bottom: b.y - d.y + b.height, visible: islandVisible });
}

function clampSize(size) {
  const w = Number(size && size.width) || islandSize.width;
  const h = Number(size && size.height) || islandSize.height;
  return {
    width: Math.max(120, Math.min(MAX_SIZE.width, Math.round(w))),
    height: Math.max(36, Math.min(MAX_SIZE.height, Math.round(h))),
  };
}

// Smooth eased resize that keeps the island anchored top-center.
function animateIslandTo(size, duration = 220) {
  if (!alive(island)) return;
  const target = clampSize(size);
  if (resizeTimer) { clearInterval(resizeTimer); resizeTimer = null; }
  const from = island.getBounds();
  const start = Date.now();
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  const step = () => {
    if (!alive(island)) { clearInterval(resizeTimer); resizeTimer = null; return; }
    const t = Math.min(1, (Date.now() - start) / duration);
    const k = ease(t);
    const cur = {
      width: from.width + (target.width - from.width) * k,
      height: from.height + (target.height - from.height) * k,
    };
    island.setBounds(islandBoundsFor(cur));
    if (t >= 1) {
      clearInterval(resizeTimer);
      resizeTimer = null;
      islandSize = target;
      island.setBounds(islandBoundsFor(target));
      notifyOverlayIsland();
    }
  };
  if (from.width === target.width && from.height === target.height) {
    islandSize = target;
    island.setBounds(islandBoundsFor(target));
    notifyOverlayIsland();
    return;
  }
  resizeTimer = setInterval(step, 1000 / 60);
  step();
}

// ---------- boot greeting ----------

function userName() {
  const fromEnv = (process.env.JUNO_USER_NAME || '').trim();
  if (fromEnv) return fromEnv;
  let u = '';
  try { u = os.userInfo().username || ''; } catch (_) { /* ignore */ }
  u = u.replace(/[._-]+/g, ' ').trim().split(' ')[0] || '';
  return u ? u.charAt(0).toUpperCase() + u.slice(1) : '';
}

function greetingFor(name) {
  const h = new Date().getHours();
  const part = h >= 5 && h < 12 ? 'Morning' : h >= 12 && h < 17 ? 'Afternoon' : h >= 17 && h < 23 ? 'Evening' : 'Late one';
  return name ? `${part}, ${name}.` : `${part}.`;
}

const loaded = { island: false, overlay: false };
let bootSent = false;
function markLoaded(which) {
  loaded[which] = true;
  if (bootSent || !loaded.island || !loaded.overlay) return;
  bootSent = true;
  const name = userName();
  // Small delay so both windows are actually on screen when the light sweep starts.
  setTimeout(() => {
    sendOverlay({ type: 'boot', name });
    sendIsland({ type: 'boot', name, greeting: greetingFor(name) });
  }, 250);
}

// ---------- windows ----------

function createIsland() {
  const b = islandBoundsFor(islandSize);
  island = new BrowserWindow({
    ...b,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: 'Juno',
    roundedCorners: false,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  island.setAlwaysOnTop(true, 'screen-saver', 2);
  island.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  if (process.env.JUNO_HIDE_HUD !== '1') island.setContentProtection(true);
  island.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  island.webContents.once('did-finish-load', () => markLoaded('island'));
  island.once('ready-to-show', () => {
    island.showInactive();
    islandVisible = true;
    notifyOverlayIsland();
  });
  island.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  island.on('closed', () => { island = null; });
}

function createOverlay() {
  const d = primaryDisplay().bounds;
  overlay = new BrowserWindow({
    x: d.x, y: d.y, width: d.width, height: d.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    fullscreenable: false,
    show: false,
    title: 'Juno Overlay',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  overlay.setIgnoreMouseEvents(true, { forward: true });
  overlay.setAlwaysOnTop(true, 'screen-saver', 1);
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  if (process.env.JUNO_HIDE_HUD !== '1') overlay.setContentProtection(true);
  overlay.loadFile(path.join(ROOT, 'overlay', 'index.html'));
  overlay.webContents.once('did-finish-load', () => markLoaded('overlay'));
  overlay.once('ready-to-show', () => {
    overlay.setBounds(primaryDisplay().bounds);
    overlay.showInactive();
    notifyOverlayIsland();
  });
  overlay.on('closed', () => { overlay = null; });
}

function relayout() {
  if (alive(overlay)) overlay.setBounds(primaryDisplay().bounds);
  if (alive(island)) island.setBounds(islandBoundsFor(islandSize));
  notifyOverlayIsland();
}

function showIsland() {
  if (!alive(island)) return;
  // Never steal focus: Juno drives whatever app the user is in.
  island.showInactive();
  islandVisible = true;
  sendIsland({ type: 'show' });
  notifyOverlayIsland();
  rebuildTrayMenu();
}

function hideIsland() {
  if (!alive(island)) return;
  island.hide();
  islandVisible = false;
  sendIsland({ type: 'hide' });
  notifyOverlayIsland();
  rebuildTrayMenu();
}

function toggleIsland() {
  if (alive(island) && island.isVisible()) hideIsland(); else showIsland();
}

// ---------- tray ----------

function rebuildTrayMenu() {
  if (!tray) return;
  const shown = alive(island) && island.isVisible();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: shown ? 'Hide Juno' : 'Show Juno', accelerator: 'Alt+Shift+Space', click: toggleIsland },
    {
      label: 'Mute mic', type: 'checkbox', checked: micMuted,
      click: (item) => {
        micMuted = item.checked;
        // Island toggles mic via the same path as the talk hotkey.
        sendIsland({ type: 'hotkey:talk', source: 'tray', muted: micMuted });
      },
    },
    { label: 'Stop current action', accelerator: 'Escape', enabled: running.size > 0, click: abortCurrent },
    { type: 'separator' },
    { label: 'Quit Juno', accelerator: 'Cmd+Q', click: () => app.quit() },
  ]));
}

function createTray() {
  let img = nativeImage.createEmpty();
  try {
    const fromFile = nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png'));
    if (!fromFile.isEmpty()) { img = fromFile; img.setTemplateImage(true); }
  } catch (_) { /* fall back to a text title */ }
  tray = new Tray(img);
  if (img.isEmpty()) tray.setTitle('◉');
  tray.setToolTip('Juno');
  rebuildTrayMenu();
}

// ---------- wake word ----------

let wakeProc = null;
let wakeStdoutBuffer = '';

function writeWake(cmd) {
  if (!wakeProc || !wakeProc.stdin || wakeProc.stdin.destroyed) return;
  try {
    wakeProc.stdin.write(`${cmd}\n`);
  } catch (err) {
    console.warn('[juno] wake command failed', err && err.message);
  }
}

function handleWakeLine(line) {
  if (line === 'wake') {
    if (alive(island) && !island.isVisible()) showIsland();
    sendIsland({ type: 'hotkey:talk', source: 'wake' });
  } else if (line.startsWith('error')) {
    console.warn('[juno] wake:', line);
  }
}

function startWakeWord() {
  if (wakeProc || process.env.JUNO_WAKE === '0') return;
  const bin = path.join(ROOT, 'hands', 'bin', 'juno-wake');
  if (!fs.existsSync(bin)) return;
  try {
    wakeProc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    console.warn('[juno] wake helper could not start', err && err.message);
    wakeProc = null;
    return;
  }

  wakeProc.stdout.setEncoding('utf8');
  wakeProc.stdout.on('data', (chunk) => {
    wakeStdoutBuffer += chunk;
    const lines = wakeStdoutBuffer.split(/\r?\n/);
    wakeStdoutBuffer = lines.pop() || '';
    for (const raw of lines) handleWakeLine(raw.trim());
  });
  wakeProc.stderr.setEncoding('utf8');
  wakeProc.stderr.on('data', (chunk) => {
    const text = String(chunk || '').trim();
    if (text) console.warn('[juno] wake stderr:', text.slice(0, 300));
  });
  wakeProc.on('error', (err) => {
    console.warn('[juno] wake helper error', err && err.message);
  });
  wakeProc.on('exit', (code, signal) => {
    wakeProc = null;
    wakeStdoutBuffer = '';
    console.warn(`[juno] wake helper exited (${signal || code})`);
  });
}

function stopWakeWord() {
  if (!wakeProc) return;
  try { wakeProc.kill('SIGTERM'); } catch (_) { /* already gone */ }
  wakeProc = null;
}

// ---------- tool running ----------

const running = new Set(); // AbortControllers of in-flight tools
let escRegistered = false;
const OPERATE_TOOLS = new Set(['operate_computer']);

function updateEscape() {
  if (running.size > 0 && !escRegistered) {
    escRegistered = globalShortcut.register('Escape', abortCurrent);
    if (!escRegistered) console.warn('[juno] could not register Escape');
  } else if (running.size === 0 && escRegistered) {
    globalShortcut.unregister('Escape');
    escRegistered = false;
  }
  rebuildTrayMenu();
}

// Every tool call and both sides of the conversation go to ~/.juno/trace.jsonl for debugging.
function trace(rec) {
  try {
    const line = JSON.stringify({ t: new Date().toISOString(), ...rec }) + '\n';
    require('fs').appendFileSync(require('path').join(config.junoDir, 'trace.jsonl'), line);
    console.log('[juno trace]', line.trim().slice(0, 400));
  } catch (_) { /* never break a tool over logging */ }
}

// LoopGuard: stop the model from repeating the same no-change or failing call on stage.
const loopState = { key: '', out: '', repeats: 0, fails: new Map() };
function loopGuard(name, args, res) {
  if (!res || /^(set_plan|update_plan|show_card|remember|recall)$/.test(name)) return res;
  const key = name + ':' + JSON.stringify(args);
  const out = String(res.output || '').slice(0, 400);
  if (key === loopState.key && out === loopState.out) loopState.repeats += 1; else { loopState.key = key; loopState.out = out; loopState.repeats = 1; }
  const f = res.ok ? 0 : (loopState.fails.get(name) || 0) + 1;
  loopState.fails.set(name, f);
  let note = '';
  if (loopState.repeats >= 3) note = '\n[guard] Nothing changed after 3 identical tries. Stop repeating: look_at_screen once, then try a different approach or tell the user briefly what is blocking it.';
  else if (f >= 3) note = '\n[guard] This tool failed 3 times in a row. Stop retrying blindly: switch method (read_ui, look_at_screen, operate_computer, web_search) or tell the user what is blocking it.';
  return note ? { ...res, output: String(res.output || '') + note } : res;
}

let syntheticEscUntil = 0;
function abortCurrent() {
  if (running.size === 0) return;
  // Juno's own Esc keypresses (Computer Use closing a popover) reach this global hotkey too; ignore them.
  if (Date.now() < syntheticEscUntil) return;
  for (const ac of running) {
    try { ac.abort(new Error('Stopped by user')); } catch (_) { /* ignore */ }
  }
  sendIsland({ type: 'tool:aborted' });
  sendOverlay({ type: 'cards:clear' });
  sendOverlay({ type: 'operate', on: false });
  setHudOpacity(1);
}

function setHudOpacity(v) {
  if (alive(island)) island.setOpacity(v);
  if (alive(overlay)) overlay.setOpacity(v);
}

// Juno's windows are content-protected (left out of screenshots), so they never need to blink out while
// Computer Use captures the screen. JUNO_HIDE_HUD=1 restores the old hide-during-capture behaviour.
async function hideHud(hidden) {
  if (process.env.JUNO_HIDE_HUD !== '1') return;
  setHudOpacity(hidden ? 0 : 1);
  await sleep(60);
}

function getTools() {
  return require('./tools');
}

async function handleRunTool(name, args) {
  const ac = new AbortController();
  running.add(ac);
  updateEscape();
  const isOperate = OPERATE_TOOLS.has(name);
  const building = false;
  if (isOperate) {
    sendOverlay({ type: 'operate', on: true, mode: building ? 'build' : 'drive', label: building ? 'JUNO IS BUILDING' : 'JUNO IS DRIVING' });
  }

  const ctx = {
    signal: ac.signal,
    emit: (evt) => {
      sendIsland({ type: 'tool:progress', tool: name, ...(evt || {}) });
      if (evt && typeof evt.text === 'string' && evt.text.trim()) sendOverlay({ type: 'caption', text: evt.text });
    },
    overlay: (evt) => { if (evt && typeof evt === 'object') sendOverlay(evt); },
    hideHud,
    suppressEsc: (ms = 600) => {
      syntheticEscUntil = Date.now() + ms;
      // Let Juno's own Esc reach the target app: drop the global hotkey briefly, then restore it.
      if (escRegistered) { globalShortcut.unregister('Escape'); escRegistered = false; }
      setTimeout(updateEscape, ms);
    },
    apiKey: config.getApiKey(),
    config,
  };

  try {
    const tools = getTools();
    if (!tools || typeof tools.runTool !== 'function') throw new Error('tools module missing runTool');
    const res = await tools.runTool(name, args || {}, ctx);
    if (ac.signal.aborted) {
      const partial = res && res.output ? `\nPartial: ${res.output}` : '';
      return { ok: false, output: clip(`Stopped by the user (Esc).${partial}`) };
    }
    if (res == null) return { ok: true, output: '(no output)' };
    if (typeof res === 'string') return { ok: true, output: clip(res) };
    const out = { ok: res.ok !== false, output: clip(typeof res.output === 'string' ? res.output : JSON.stringify(res.output ?? '')) };
    if (typeof res.image === 'string') out.image = res.image;
    return out;
  } catch (err) {
    if (ac.signal.aborted) return { ok: false, output: 'Stopped by the user (Esc).' };
    return { ok: false, output: clip(`Tool ${name} failed: ${(err && err.message) || String(err)}`) };
  } finally {
    running.delete(ac);
    updateEscape();
    setHudOpacity(1);
    if (isOperate && ![...running].length) sendOverlay({ type: 'operate', on: false });
  }
}

// ---------- realtime session ----------

async function handleGetSession() {
  const apiKey = config.getApiKey();
  if (!apiKey) {
    return {
      ok: false,
      error: 'No OpenAI API key. Set OPENAI_API_KEY in your environment, ~/.juno/.env, or the repo .env, then restart Juno.',
    };
  }
  let sessionCfg;
  try {
    sessionCfg = require('./session').buildSessionConfig();
  } catch (err) {
    return { ok: false, error: `Session config failed: ${(err && err.message) || err}` };
  }
  const model = (sessionCfg && sessionCfg.model) || config.realtimeModel;
  try {
    const resp = await fetch(`${config.apiBase}/realtime/client_secrets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expires_after: { anchor: 'created_at', seconds: 600 }, session: sessionCfg }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch (_) { /* not json */ }
    if (!resp.ok) {
      const msg = (data && data.error && data.error.message) || text.slice(0, 300) || resp.statusText;
      return { ok: false, error: `OpenAI ${resp.status}: ${msg}` };
    }
    const value = (data && (data.value || (data.client_secret && data.client_secret.value))) || '';
    if (!value) return { ok: false, error: 'OpenAI returned no client secret.' };
    return { ok: true, value, model };
  } catch (err) {
    const msg = err && err.name === 'TimeoutError' ? 'timed out' : ((err && err.message) || String(err));
    return { ok: false, error: `Could not reach OpenAI: ${msg}` };
  }
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle('juno:getSession', () => handleGetSession());
  ipcMain.on('juno:trace', (_e, rec) => trace(rec && typeof rec === 'object' ? rec : { note: String(rec) }));
  ipcMain.handle('juno:runTool', async (_e, name, args) => {
    try {
      const t0 = Date.now();
      const safeArgs = args && typeof args === 'object' ? args : {};
      let res = await handleRunTool(String(name || ''), safeArgs);
      res = loopGuard(String(name || ''), safeArgs, res);
      trace({ kind: 'tool', tool: String(name || ''), args: safeArgs, ok: !!(res && res.ok), ms: Date.now() - t0, output: String((res && res.output) || '').slice(0, 2000) });
      return res;
    } catch (err) {
      return { ok: false, output: `Tool error: ${(err && err.message) || err}` };
    }
  });
  ipcMain.on('juno:resize', (_e, size) => animateIslandTo(size || COLLAPSED));
  ipcMain.on('juno:openExternal', (_e, url) => {
    if (typeof url === 'string' && /^(https?|mailto):/i.test(url)) shell.openExternal(url);
  });
  ipcMain.on('juno:quit', () => app.quit());
  ipcMain.on('juno:hide', () => hideIsland());
  ipcMain.on('juno:recordMode', (e) => { e.returnValue = process.env.JUNO_HIDE_HUD === '1'; });
  ipcMain.on('juno:audioChunk', (_e, msg) => {
    try {
      const dir = path.join(config.junoDir, 'recordings');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, `juno-${Number(msg.start)}.webm`), Buffer.from(msg.buf));
    } catch (err) { console.warn('[juno] audio chunk', err && err.message); }
  });
  ipcMain.on('juno:show', () => { if (alive(island) && !island.isVisible()) showIsland(); });
  ipcMain.on('juno:abort', () => abortCurrent());
  ipcMain.on('juno:micState', (_e, on) => writeWake(on ? 'pause' : 'resume'));
}

// ---------- shortcuts ----------

function registerShortcuts() {
  const talk = globalShortcut.register('Alt+Space', () => {
    if (alive(island) && !island.isVisible()) showIsland();
    sendIsland({ type: 'hotkey:talk' });
  });
  if (!talk) console.warn('[juno] could not register Alt+Space');
  const toggle = globalShortcut.register('Alt+Shift+Space', toggleIsland);
  if (!toggle) console.warn('[juno] could not register Alt+Shift+Space');
}

// ---------- permissions ----------

function setupPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
  });
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');

  if (process.platform === 'darwin') {
    try {
      const status = systemPreferences.getMediaAccessStatus('microphone');
      if (status !== 'granted') {
        systemPreferences.askForMediaAccess('microphone')
          .then((ok) => console.log(`[juno] microphone access: ${ok ? 'granted' : 'denied'}`))
          .catch((e) => console.warn('[juno] mic access request failed', e && e.message));
      }
    } catch (e) {
      console.warn('[juno] mic status check failed', e && e.message);
    }
    try {
      const trusted = systemPreferences.isTrustedAccessibilityClient(true);
      console.log(`[juno] accessibility trusted: ${trusted}`);
    } catch (e) {
      console.warn('[juno] accessibility check failed', e && e.message);
    }
  }
}

// First launch only: touch every app Juno scripts so macOS asks for Automation and Screen Recording
// permission now (for Juno itself), not in the middle of a live task.
function warmPermissions() {
  if (process.platform !== 'darwin') return;
  const fs = require('fs');
  const flag = require('path').join(config.junoDir || require('os').homedir() + '/.juno', '.warmed');
  if (fs.existsSync(flag) && process.env.JUNO_WARMUP !== '1') return;
  const { execFile } = require('child_process');
  const osa = (script) => new Promise((res) => execFile('osascript', ['-e', script], { timeout: 60000 }, (err) => res(!err)));
  setTimeout(async () => {
    let allOk = true;
    try {
      const { desktopCapturer } = require('electron');
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } });
    } catch (e) { allOk = false; console.warn('[juno] screen recording warmup', e && e.message); }
    for (const app of ['System Events', 'Finder', 'Microsoft Outlook', 'Music']) {
      const ok = await osa(`tell application "${app}" to get name`);
      console.log(`[juno] automation ${app}: ${ok ? 'ok' : 'denied or missing'}`);
      if (!ok && app !== 'Music') allOk = false;
    }
    if (!(await osa('tell application "System Events" to get dark mode of appearance preferences'))) allOk = false;
    if (allOk) { try { fs.mkdirSync(require('path').dirname(flag), { recursive: true }); fs.writeFileSync(flag, new Date().toISOString()); } catch (_) { /* ignore */ } }
  }, 2500);
}

// ---------- lifecycle ----------

app.setName('Juno');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showIsland());

  app.whenReady().then(() => {
    if (process.platform === 'darwin' && app.dock) app.dock.hide();
    setupPermissions();
    registerIpc();
    createOverlay();
    createIsland();
    createTray();
    registerShortcuts();
    startWakeWord();
    warmPermissions();
    screen.on('display-metrics-changed', relayout);
    screen.on('display-added', relayout);
    screen.on('display-removed', relayout);
    if (!config.getApiKey()) console.warn('[juno] OPENAI_API_KEY not found (env, ~/.juno/.env, repo .env)');
  });

  app.on('will-quit', () => {
    for (const ac of running) { try { ac.abort(); } catch (_) { /* ignore */ } }
    stopWakeWord();
    globalShortcut.unregisterAll();
  });

  // Keep running as a menu-bar app even with no windows.
  app.on('window-all-closed', () => {});
}
