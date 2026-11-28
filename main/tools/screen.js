'use strict';
// captureScreen(), look_at_screen, plus shared helpers for the hands binary and the Responses API.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { exec } = require('./shell');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_CU_MODEL = 'gpt-6.2-sol';

function cfg(ctx) { return (ctx && ctx.config) || {}; }

function handsBin(ctx) {
  return cfg(ctx).handsBin || path.join(ROOT, 'hands', 'bin', 'hands');
}

let handsChecked = false;
function ensureHands(ctx) {
  const bin = handsBin(ctx);
  if (handsChecked && fs.existsSync(bin)) return bin;
  try {
    execFileSync('/bin/bash', [path.join(ROOT, 'hands', 'build.sh')], { stdio: 'ignore', timeout: 180000 });
  } catch (_) { /* reported below if the binary is still missing */ }
  if (!fs.existsSync(bin)) throw new Error('hands helper missing and could not be built (need Xcode command line tools: xcode-select --install)');
  handsChecked = true;
  return bin;
}

// Run a hands command. Resolves stdout; throws on failure.
async function hands(argv, ctx) {
  const bin = ensureHands(ctx);
  const r = await exec(bin, argv.map(String), { timeoutMs: 20000 });
  if (r.code !== 0) throw new Error(`hands ${argv[0]} failed: ${(r.stderr || r.stdout).trim() || 'exit ' + r.code}`);
  return r.stdout.trim();
}

let screenCache = null;
async function screenSize(ctx) {
  if (screenCache && Date.now() - (screenCache.at || 0) < 5000) return screenCache;
  try {
    const out = await hands(['screen'], ctx);
    const [w, h, s] = out.split(/\s+/).map(Number);
    if (w > 0 && h > 0) {
      screenCache = { width: Math.round(w), height: Math.round(h), scale: s || 1, at: Date.now() };
      return screenCache;
    }
  } catch (_) { /* fall through */ }
  try {
    const { screen } = require('electron');
    const d = screen.getPrimaryDisplay();
    screenCache = { width: d.bounds.width, height: d.bounds.height, scale: d.scaleFactor || 1, at: Date.now() };
    return screenCache;
  } catch (_) { /* not in electron */ }
  return { width: 1440, height: 900, scale: 2 };
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function screenPermissionMessage() {
  return 'SCREEN_RECORDING_PERMISSION: Tell the user: Juno cannot see the screen because Screen Recording permission is off. Open System Settings > Privacy & Security > Screen Recording, enable Electron/Juno, then restart Juno.';
}

function isScreenPermissionFailure(text) {
  return /could not create image|screen recording|not authorized|permission denied|tcc/i.test(String(text || ''));
}

function jpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let pos = 2;
  while (pos + 1 < buf.length) {
    if (buf[pos] !== 0xff) { pos++; continue; }
    while (pos < buf.length && buf[pos] === 0xff) pos++;
    if (pos >= buf.length) return null;
    const marker = buf[pos++];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
    if (pos + 2 > buf.length) return null;
    const len = buf.readUInt16BE(pos);
    if (len < 2 || pos + len > buf.length) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (len < 7) return null;
      return { height: buf.readUInt16BE(pos + 3), width: buf.readUInt16BE(pos + 5) };
    }
    pos += len;
  }
  return null;
}

function pngDimensions(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!buf || buf.length < 24 || sig.some((b, i) => buf[i] !== b)) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

let jpegRejected = false;
function noteJpegRejected() { jpegRejected = true; }

function preferredShotFormat() {
  if (String(process.env.JUNO_SHOT_FORMAT || '').toLowerCase() === 'png') return 'png';
  return jpegRejected ? 'png' : 'jpeg';
}

let shotSeq = 0;
// Capture the main display, downscaled to logical points so model coords == screen points.
async function captureScreen(ctx) {
  const size = await screenSize(ctx);
  const format = preferredShotFormat();
  const usePng = format === 'png';
  const file = path.join(os.tmpdir(), `juno-shot-${process.pid}-${++shotSeq % 4}.${usePng ? 'png' : 'jpg'}`);
  const hide = ctx && typeof ctx.hideHud === 'function' ? ctx.hideHud : null;
  let r;
  try {
    if (hide) { await hide(true); await delay(70); }
    r = await exec('/usr/sbin/screencapture', ['-x', '-m', '-C', '-t', usePng ? 'png' : 'jpg', file], { timeoutMs: 15000 });
  } finally {
    if (hide) { try { await hide(false); } catch (_) { /* ignore */ } }
  }
  if (!r || r.code !== 0 || !fs.existsSync(file)) {
    const detail = r ? `${r.stderr || ''}\n${r.stdout || ''}`.trim() : 'screencapture did not run';
    if (isScreenPermissionFailure(detail)) throw new Error(screenPermissionMessage());
    throw new Error(`Screen capture failed${detail ? ': ' + detail : ''}. If this says the image could not be created, grant Screen Recording permission to Juno/Electron in System Settings > Privacy & Security.`);
  }
  const resizeArgs = usePng
    ? ['-z', String(size.height), String(size.width), file]
    : ['-z', String(size.height), String(size.width), '-s', 'format', 'jpeg', '-s', 'formatOptions', '70', file];
  const rz = await exec('/usr/bin/sips', resizeArgs, { timeoutMs: 15000 });
  if (rz.code !== 0) throw new Error(`Screen capture resize failed: ${(rz.stderr || rz.stdout).trim() || 'sips exit ' + rz.code}`);
  const buf = fs.readFileSync(file);
  const dims = usePng ? pngDimensions(buf) : jpegDimensions(buf);
  if (!dims) throw new Error(`Screen capture verification failed: could not read ${usePng ? 'PNG IHDR' : 'JPEG SOF'} dimensions.`);
  if (dims.width !== size.width || dims.height !== size.height) {
    throw new Error(`Screen capture resize mismatch: got ${dims.width}x${dims.height} pixels, expected ${size.width}x${size.height} points.`);
  }
  const base64 = buf.toString('base64');
  return {
    path: file,
    base64,
    dataUrl: `data:image/${usePng ? 'png' : 'jpeg'};base64,` + base64,
    width: size.width,
    height: size.height,
    scale: size.scale,
    format: usePng ? 'png' : 'jpeg',
  };
}

function apiKey(ctx) {
  const c = cfg(ctx);
  if (ctx && ctx.apiKey) return ctx.apiKey;
  if (typeof c.getApiKey === 'function') return c.getApiKey();
  return process.env.OPENAI_API_KEY || '';
}

function cuModel(ctx) {
  return cfg(ctx).cuModel || process.env.JUNO_CU_MODEL || DEFAULT_CU_MODEL;
}

function containsJpegImageUrl(value, seen) {
  if (typeof value === 'string') return /^data:image\/jpe?g[;,]/i.test(value);
  if (!value || typeof value !== 'object') return false;
  seen = seen || new Set();
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some((v) => containsJpegImageUrl(v, seen));
  return Object.keys(value).some((k) => containsJpegImageUrl(value[k], seen));
}

function replaceJpegImageUrls(value, replacement) {
  if (Array.isArray(value)) return value.map((v) => replaceJpegImageUrls(v, replacement));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = k === 'image_url' && typeof v === 'string' && /^data:image\/jpe?g[;,]/i.test(v)
      ? replacement
      : replaceJpegImageUrls(v, replacement);
  }
  return out;
}

function isJpegRejectionMessage(message) {
  const m = String(message || '').toLowerCase();
  const mentionsImage = /image|jpeg|jpg|mime|media|data url/.test(m);
  const rejected = /unsupported|not supported|invalid|cannot|can't|could not|rejected|format/.test(m);
  return mentionsImage && rejected;
}

let reasoningEffortUnsupported = false;
function isReasoningRejectionError(e) {
  const msg = String((e && e.message) || e);
  return /OpenAI API error 400/i.test(msg) && /reasoning|effort/i.test(msg);
}

// POST /v1/responses. Returns parsed JSON; throws Error with a readable message.
async function rawResponsesCall(body, ctx) {
  const key = apiKey(ctx);
  if (!key) throw new Error('No OpenAI API key configured (set OPENAI_API_KEY or ~/.juno/.env).');
  const base = (cfg(ctx).apiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
  let res;
  try {
    res = await fetch(base + '/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctx && ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
    });
  } catch (e) {
    if (e && e.name === 'TimeoutError') throw new Error('OpenAI request timed out after 60s');
    if (e && e.name === 'AbortError' && !(ctx && ctx.signal && ctx.signal.aborted)) throw new Error('OpenAI request timed out after 60s');
    if (e && e.name === 'AbortError') throw e;
    throw new Error(`Network error calling OpenAI: ${e.message || e}`);
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (_) { json = null; }
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || json.error.code)) || text.slice(0, 300) || res.statusText;
    if (res.status === 400 && containsJpegImageUrl(body) && isJpegRejectionMessage(msg)) noteJpegRejected();
    throw new Error(`OpenAI API error ${res.status}: ${msg}`);
  }
  if (!json) throw new Error('OpenAI API returned non-JSON response.');
  if (json.status === 'failed' && json.error) throw new Error(`OpenAI response failed: ${json.error.message || json.error.code}`);
  return json;
}

async function responsesCall(body, ctx) {
  const canReason = !reasoningEffortUnsupported && body && typeof body === 'object' && !Array.isArray(body);
  const requestBody = canReason
    ? Object.assign({}, body, { reasoning: body.reasoning || { effort: 'low' } })
    : body;
  try {
    return await rawResponsesCall(requestBody, ctx);
  } catch (e) {
    if (!canReason || !requestBody.reasoning || !isReasoningRejectionError(e)) throw e;
    reasoningEffortUnsupported = true;
    const retryBody = Object.assign({}, body);
    delete retryBody.reasoning;
    return rawResponsesCall(retryBody, ctx);
  }
}

async function responsesCallWithImageFallback(body, ctx, captureFn) {
  try {
    return await responsesCall(body, ctx);
  } catch (e) {
    if (!containsJpegImageUrl(body) || !isJpegRejectionMessage(e)) throw e;
    noteJpegRejected();
    const exportedCapture = module.exports && module.exports.captureScreen;
    const capture = typeof captureFn === 'function' ? captureFn : (typeof exportedCapture === 'function' ? exportedCapture : captureScreen);
    const pngShot = await capture(ctx);
    return responsesCall(replaceJpegImageUrls(body, pngShot.dataUrl), ctx);
  }
}

// Collect assistant text from a Responses API result.
function outputText(resp) {
  if (!resp) return '';
  if (typeof resp.output_text === 'string' && resp.output_text) return resp.output_text;
  const parts = [];
  for (const item of resp.output || []) {
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const c of item.content) {
        if ((c.type === 'output_text' || c.type === 'text') && c.text) parts.push(c.text);
        else if (c.type === 'refusal' && c.refusal) parts.push(c.refusal);
      }
    }
  }
  return parts.join('\n').trim();
}

async function look_at_screen(args, ctx) {
  const question = String((args && args.question) || 'Describe what is on the screen.').trim();
  try {
    if (ctx && ctx.emit) ctx.emit({ tool: 'look_at_screen', text: 'Looking at the screen' });
    const shot = await captureScreen(ctx);
    const resp = await responsesCallWithImageFallback({
      model: cuModel(ctx),
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: `This is a screenshot of the user's macOS screen (${shot.width}x${shot.height} points). Answer concisely, like you are telling them out loud.\n\nQuestion: ${question}` },
            { type: 'input_image', image_url: shot.dataUrl, detail: 'original' },
          ],
        },
      ],
    }, ctx);
    const text = outputText(resp);
    return { ok: true, output: text || '(no answer from vision model)' };
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, output: 'Aborted by user.' };
    const msg = String((e && e.message) || e);
    if (msg.startsWith('SCREEN_RECORDING_PERMISSION:')) return { ok: false, output: msg };
    return { ok: false, output: `look_at_screen failed: ${msg}` };
  }
}

module.exports = {
  captureScreen,
  look_at_screen,
  hands,
  ensureHands,
  screenSize,
  responsesCall,
  responsesCallWithImageFallback,
  outputText,
  cuModel,
  apiKey,
  delay,
  screenPermissionMessage,
  isScreenPermissionFailure,
  jpegDimensions,
  pngDimensions,
  containsJpegImageUrl,
  replaceJpegImageUrls,
  isJpegRejectionMessage,
  preferredShotFormat,
  noteJpegRejected,
};
