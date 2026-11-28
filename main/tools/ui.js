'use strict';
// Instant native-app UI control through the macOS Accessibility helper (hands/bin/juno-ax).

const fs = require('fs');
const path = require('path');
const { exec } = require('./shell');

const ROOT = path.resolve(__dirname, '..', '..');
const AX_BIN = path.join(ROOT, 'hands', 'bin', 'juno-ax');
const BUILD_AX = path.join(ROOT, 'hands', 'build-ax.sh');
const CACHE_MS = 1800;
const treeCache = new Map();

let buildChecked = false;
async function ensureAx(ctx) {
  if (buildChecked && fs.existsSync(AX_BIN)) return AX_BIN;
  await exec('/bin/bash', [BUILD_AX], { timeoutMs: 30000, signal: ctx && ctx.signal });
  buildChecked = true;
  if (!fs.existsSync(AX_BIN)) throw new Error('juno-ax helper missing and could not be built');
  return AX_BIN;
}

function parseJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch (_) { /* fall through */ }
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  try { return JSON.parse(text.slice(start)); } catch (_) { return null; }
}

async function ax(argv, ctx, timeoutMs = 4200) {
  const bin = await ensureAx(ctx);
  const r = await exec(bin, argv.map(String), { timeoutMs, signal: ctx && ctx.signal });
  const parsed = parseJson(r.stdout);
  if (parsed) return { data: parsed, raw: r };
  const detail = String(r.stderr || r.stdout || '').trim();
  return {
    data: { ok: false, error: detail || `juno-ax exited ${r.code}`, candidates: [] },
    raw: r,
  };
}

function cacheKey(app) {
  return String(app || '').trim().toLowerCase() || '<frontmost>';
}

function cacheTree(app, items) {
  const entry = { at: Date.now(), items: Array.isArray(items) ? items : [] };
  treeCache.set(cacheKey(app), entry);
  if (String(app || '').trim()) treeCache.set('<frontmost>', entry);
}

function cachedTree(app) {
  const hit = treeCache.get(cacheKey(app));
  if (!hit || Date.now() - hit.at > CACHE_MS) return null;
  return hit.items;
}

function norm(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function roleMatches(actual, hint) {
  const h = norm(hint).replace(/[^a-z0-9]/g, '').replace(/^ax/, '');
  if (!h) return 0;
  const a = norm(actual).replace(/[^a-z0-9]/g, '').replace(/^ax/, '');
  return a === h || a.includes(h) ? 1 : 0;
}

function matchRank(query, label) {
  const q = norm(query);
  const l = norm(label);
  if (!q || !l) return 0;
  if (l === q) return String(label) === String(query) ? 5 : 4;
  if (l.startsWith(q)) return 3;
  if (l.includes(q)) return 2;
  return 0;
}

function plausibleVisible(hit) {
  return Number(hit.w) > 0 && Number(hit.h) > 0 && Number(hit.x) > -10000 && Number(hit.y) > -10000;
}

function bestCachedMatch(query, items, role) {
  let best = null;
  for (const hit of items || []) {
    const rank = matchRank(query, hit.label);
    if (!rank) continue;
    const cand = { hit, rank, visible: plausibleVisible(hit) ? 1 : 0, role: roleMatches(hit.role, role), len: String(hit.label || '').length };
    if (!best ||
      cand.rank > best.rank ||
      (cand.rank === best.rank && cand.visible > best.visible) ||
      (cand.rank === best.rank && cand.visible === best.visible && cand.role > best.role) ||
      (cand.rank === best.rank && cand.visible === best.visible && cand.role === best.role && cand.len < best.len)) {
      best = cand;
    }
  }
  return best && best.hit;
}

function centerOf(hit) {
  return {
    x: Math.round((Number(hit.x) + Number(hit.w || 0) / 2) * 10) / 10,
    y: Math.round((Number(hit.y) + Number(hit.h || 0) / 2) * 10) / 10,
  };
}

function emitOverlay(ctx, evt) {
  try { if (ctx && typeof ctx.overlay === 'function') ctx.overlay(evt); } catch (_) { /* ignore */ }
}

function emitText(ctx, text) {
  try { if (ctx && typeof ctx.emit === 'function') ctx.emit({ text }); } catch (_) { /* ignore */ }
}

function beginDrivingVisual(ctx, hit, spoken, clickLabel, typedText) {
  const c = hit ? centerOf(hit) : null;
  emitText(ctx, spoken);
  emitOverlay(ctx, { type: 'operate', on: true, label: spoken });
  if (c && Number.isFinite(c.x) && Number.isFinite(c.y)) {
    emitOverlay(ctx, { type: 'move', x: c.x, y: c.y });
    emitOverlay(ctx, { type: 'click', x: c.x, y: c.y, button: 'left', label: clickLabel });
    if (typedText != null) emitOverlay(ctx, { type: 'type', text: String(typedText) });
  }
  let finished = false;
  return (delayMs = 0) => {
    if (finished) return;
    finished = true;
    const off = () => emitOverlay(ctx, { type: 'operate', on: false });
    if (delayMs > 0) {
      const timer = setTimeout(off, delayMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    } else {
      off();
    }
  };
}

function candidateText(candidates) {
  const list = (Array.isArray(candidates) ? candidates : []).map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8);
  return list.length ? ` Closest labels: ${list.map((s) => `'${s}'`).join(', ')}.` : ' No close labels were found.';
}

function failureText(verb, label, data) {
  const err = data && data.error ? ` (${data.error})` : '';
  return `Could not ${verb} '${label}' in the native UI${err}.${candidateText(data && data.candidates)} Try one of those exact labels, or use operate_computer if this was already retried.`;
}

async function readUiTree(app, ctx) {
  const argv = ['tree'];
  if (app) argv.push(app);
  const { data } = await ax(argv, ctx, 3200);
  return data;
}

async function read_ui(args, ctx) {
  const app = String((args && args.app) || '').trim();
  const data = await readUiTree(app, ctx);
  if (!Array.isArray(data)) {
    return { ok: false, output: `Could not read the native UI${data && data.error ? `: ${data.error}` : '.'}` };
  }
  cacheTree(app, data);
  const shown = data.length > 120 ? data.slice(0, 119) : data.slice(0, 120);
  const lines = shown.map((it) => `${it.i}. ${it.role} '${String(it.label || '').replace(/'/g, '’')}'`);
  if (!lines.length) return { ok: true, output: 'No actionable native UI elements found.' };
  if (data.length > 120) lines.push(`...[${data.length - 119} more elements omitted]`);
  return { ok: true, output: lines.join('\n') };
}

async function visualHitFor(label, app, role, ctx) {
  let items = cachedTree(app);
  if (!items) {
    const data = await readUiTree(app, ctx);
    if (Array.isArray(data)) {
      cacheTree(app, data);
      items = data;
    }
  }
  return items ? bestCachedMatch(label, items, role) : null;
}

async function click_ui(args, ctx) {
  const label = String((args && args.label) || '').trim();
  if (!label) return { ok: false, output: 'click_ui needs a label.' };
  const app = String((args && args.app) || '').trim();
  const role = String((args && args.role) || '').trim();
  const hit = await visualHitFor(label, app, role, ctx);
  const finish = beginDrivingVisual(ctx, hit, `Clicking “${label}”`, label);
  const argv = ['press', label];
  if (app || role) argv.push(app);
  if (role) argv.push(role);
  const { data } = await ax(argv, ctx, 3600);
  if (data && data.ok === true) {
    finish(600);
    return { ok: true, output: `Clicked '${data.label || label}' (${data.role || 'native element'}).` };
  }
  finish(0);
  return { ok: false, output: failureText('click', label, data) };
}

async function fill_ui(args, ctx) {
  const label = String((args && args.label) || '').trim();
  const text = args && args.text != null ? String(args.text) : '';
  if (!label) return { ok: false, output: 'fill_ui needs a label.' };
  const app = String((args && args.app) || '').trim();
  const hit = await visualHitFor(label, app, 'text', ctx);
  const finish = beginDrivingVisual(ctx, hit, `Filling “${label}”`, label, text);
  const argv = ['set', label, text];
  if (app) argv.push(app);
  const { data } = await ax(argv, ctx, 3600);
  if (data && data.ok === true) {
    finish(600);
    return { ok: true, output: `Filled '${data.label || label}'.` };
  }
  finish(0);
  return { ok: false, output: failureText('fill', label, data) };
}

async function menu_ui(args, ctx) {
  const menuPath = String((args && args.path) || '').trim();
  if (!menuPath) return { ok: false, output: 'menu_ui needs a menu path like "File > New Event".' };
  const app = String((args && args.app) || '').trim();
  const first = menuPath.split('>').map((s) => s.trim()).filter(Boolean)[0] || menuPath;
  const hit = await visualHitFor(first, app, 'menu', ctx);
  const leaf = menuPath.split('>').map((s) => s.trim()).filter(Boolean).pop() || menuPath;
  const finish = beginDrivingVisual(ctx, hit, `Clicking “${leaf}”`, leaf);
  const argv = ['menu', menuPath];
  if (app) argv.push(app);
  const { data } = await ax(argv, ctx, 4200);
  if (data && data.ok === true) {
    finish(600);
    return { ok: true, output: `Clicked menu '${menuPath}'.` };
  }
  finish(0);
  return { ok: false, output: failureText('open menu item', menuPath, data) };
}

module.exports = { read_ui, click_ui, fill_ui, menu_ui };
