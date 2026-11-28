'use strict';
// operate_computer: OpenAI Computer Use loop driving the real Mac through the hands helper.

const {
  captureScreen,
  hands,
  responsesCall,
  outputText,
  cuModel,
  delay,
  containsJpegImageUrl,
  isJpegRejectionMessage,
  noteJpegRejected,
  replaceJpegImageUrls,
} = require('./screen');
const { exec } = require('./shell');

const KEY_ALIASES = {
  cmd: 'cmd', command: 'cmd', meta: 'cmd', super: 'cmd', win: 'cmd', windows: 'cmd', os: 'cmd',
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt', opt: 'alt',
  shift: 'shift', fn: 'fn',
  enter: 'enter', return: 'enter', kp_enter: 'enter',
  esc: 'esc', escape: 'esc',
  tab: 'tab', space: 'space', spacebar: 'space', ' ': 'space',
  backspace: 'backspace', back_space: 'backspace',
  delete: 'backspace', del: 'backspace', forwarddelete: 'forwarddelete', forward_delete: 'forwarddelete',
  arrowleft: 'left', left: 'left', arrowright: 'right', right: 'right',
  arrowup: 'up', up: 'up', arrowdown: 'down', down: 'down',
  home: 'home', end: 'end',
  pageup: 'pageup', page_up: 'pageup', pgup: 'pageup', prior: 'pageup',
  pagedown: 'pagedown', page_down: 'pagedown', pgdn: 'pagedown', next: 'pagedown',
  capslock: 'capslock', caps_lock: 'capslock',
  '+': 'plus', plus: 'plus', minus: 'minus', '-': '-', equal: '=', equals: '=',
  comma: ',', period: '.', slash: '/', backslash: '\\', semicolon: ';', quote: "'", apostrophe: "'",
  grave: '`', backtick: '`', bracketleft: '[', bracketright: ']',
};

function normKey(k) {
  const raw = String(k == null ? '' : k);
  if (raw === ' ') return 'space';
  if (raw === '+') return 'plus';
  const t = raw.trim().toLowerCase();
  const s = t.length > 1 ? t.replace(/[\s-]+/g, '_') : t;
  if (KEY_ALIASES[s] !== undefined) return KEY_ALIASES[s];
  const compact = s.replace(/_/g, '');
  if (KEY_ALIASES[compact] !== undefined) return KEY_ALIASES[compact];
  if (/^f([1-9]|1[0-2])$/.test(compact)) return compact;
  if (/^key[a-z]$/.test(compact)) return compact.slice(3);
  if (/^digit[0-9]$/.test(compact)) return compact.slice(5);
  return s.length === 1 ? s : compact;
}

const MODS = new Set(['cmd', 'ctrl', 'alt', 'shift', 'fn']);
const PRETTY = { cmd: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧', fn: 'fn', enter: 'Return', esc: 'Esc', space: 'Space', backspace: 'Delete', tab: 'Tab' };

// keys array like ['CMD','SHIFT','T'] -> 'cmd+shift+t'; single keys pass through.
function comboFromKeys(keys) {
  const list = (Array.isArray(keys) ? keys : [keys]).flatMap((k) => {
    const s = String(k);
    return s.length > 1 && s.includes('+') ? s.split('+').filter(Boolean) : [s];
  });
  const norm = list.map(normKey).filter(Boolean);
  const mods = norm.filter((k) => MODS.has(k));
  const rest = norm.filter((k) => !MODS.has(k));
  return [...new Set(mods)].concat(rest).join('+');
}

function prettyCombo(combo) {
  return combo.split('+').map((k) => PRETTY[k] || (k.length === 1 ? k.toUpperCase() : k)).join('');
}

function pt(v) { return Math.round(Number(v) || 0); }

function normPath(p) {
  return (Array.isArray(p) ? p : []).map((q) => (Array.isArray(q) ? [pt(q[0]), pt(q[1])] : [pt(q.x), pt(q.y)]));
}

function describe(a) {
  const t = a.type;
  if (t === 'click') return a.button === 'right' ? 'Right-clicking' : 'Clicking';
  if (t === 'double_click') return 'Double-clicking';
  if (t === 'drag') return 'Dragging';
  if (t === 'move') return 'Moving';
  if (t === 'scroll') return 'Scrolling';
  if (t === 'keypress') return `Pressing ${prettyCombo(comboFromKeys(a.keys || []))}`;
  if (t === 'type') { const s = String(a.text || ''); const shown = s.length > 28 ? s.slice(0, 28) + '…' : s; return `Typing "${shown.replace(/"/g, '\\"')}"`; }
  if (t === 'wait') return 'Waiting';
  if (t === 'screenshot') return 'Looking';
  return `Doing ${t}`;
}

function abortError() {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

function checkAbort(signal) {
  if (signal && signal.aborted) throw abortError();
}

function hostLabel(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
    const host = new URL(withScheme).hostname.replace(/^www\./i, '');
    return host || raw;
  } catch (_) {
    return raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0] || raw;
  }
}

async function openBeforeDriving(app, url, ctx, emitCaption, ov) {
  const appName = String(app || '').trim();
  const targetUrl = String(url || '').trim();
  if (!appName && !targetUrl) return;
  const caption = `Opening ${appName || hostLabel(targetUrl)}`;
  emitCaption(caption, 0);
  ov({ type: 'operate', on: true, label: caption });
  const argv = targetUrl
    ? (appName ? ['-a', appName, targetUrl] : [targetUrl])
    : ['-a', appName];
  await exec('/usr/bin/open', argv, { timeoutMs: 10000, signal: ctx && ctx.signal }).catch(() => {});
  checkAbort(ctx && ctx.signal);
  await delay(800);
}

function developerPrompt(shot) {
  return `You are operating the user's real macOS desktop (${shot.width}x${shot.height} points). Be fast and decisive. Return SEVERAL actions in one computer_call whenever you can predict the result without looking (e.g. keypress cmd+space, type "Outlook", keypress enter). End a batch at any click or key that opens or changes a window. Prefer keyboard shortcuts and Spotlight over hunting with the mouse. Never ask the user questions; act. Before each computer_call write a 2-6 word present-tense caption of what you are about to do (e.g. "Opening the newest email"). When done, stop calling the computer and reply with a short plain-English result including any information the user asked for (e.g. the email senders, subjects and gists).`;
}

function captionFromText(text) {
  const line = String(text || '')
    .split('\n')
    .map((s) => s.trim())
    .find(Boolean);
  return line ? line.replace(/^[-*•\s]+/, '').replace(/^\d+[.)]\s+/, '').replace(/^"|"$/g, '').trim().slice(0, 90) : '';
}

function batchActions(calls) {
  const out = [];
  for (const call of calls || []) {
    const actions = Array.isArray(call.actions) && call.actions.length ? call.actions : call.action ? [call.action] : [];
    out.push(...actions);
  }
  return out;
}

function fallbackCaption(actions) {
  const list = actions || [];
  const first = list.find((a) => a && !['screenshot', 'move', 'wait'].includes(a.type)) || list.find((a) => a && a.type !== 'screenshot') || list[0];
  return first ? describe(first) : 'Working';
}

function actionSettleMs(a) {
  switch (a && a.type) {
    case 'type': return 60;
    case 'scroll': return 150;
    case 'click':
    case 'double_click':
    case 'drag': return 250;
    case 'keypress': return 400;
    case 'move': return 30;
    case 'wait': return 0;
    case 'screenshot': return 0;
    default: return 100;
  }
}

function settleMsForBatch(actions) {
  return (actions || []).reduce((ms, a) => Math.max(ms, actionSettleMs(a)), 0);
}

function elapsedMs(start) {
  return Math.max(0, Math.round(Date.now() - start));
}

// Execute one action. Emits overlay event first so the ripple lands with the click.
async function perform(a, ctx) {
  const ov = (e) => { try { if (ctx && ctx.overlay) ctx.overlay(e); } catch (_) { /* ignore */ } };
  switch (a.type) {
    case 'click': {
      const x = pt(a.x), y = pt(a.y);
      const button = ['right', 'middle', 'wheel'].includes(a.button) ? (a.button === 'wheel' ? 'middle' : a.button) : 'left';
      if (a.button === 'back' || a.button === 'forward') {
        ov({ type: 'key', keys: [a.button === 'back' ? 'cmd+[' : 'cmd+]'] });
        await hands(['key', a.button === 'back' ? 'cmd+[' : 'cmd+]'], ctx);
        return;
      }
      ov({ type: 'click', x, y, button });
      const argv = ['click', x, y, button, 1];
      if (Array.isArray(a.keys) && a.keys.length) argv.push(comboFromKeys(a.keys));
      await hands(argv, ctx);
      return;
    }
    case 'double_click': {
      const x = pt(a.x), y = pt(a.y);
      ov({ type: 'click', x, y, button: 'left' });
      await hands(['click', x, y, 'left', 2], ctx);
      return;
    }
    case 'drag': {
      const path = normPath(a.path);
      if (path.length < 2) return;
      ov({ type: 'drag', path: path.map(([x, y]) => ({ x, y })) });
      await hands(['drag', ...path.flat()], ctx);
      return;
    }
    case 'move': {
      const x = pt(a.x), y = pt(a.y);
      ov({ type: 'move', x, y });
      await hands(['move', x, y], ctx);
      return;
    }
    case 'scroll': {
      const x = pt(a.x), y = pt(a.y);
      ov({ type: 'scroll', x, y });
      await hands(['scroll', x, y, pt(a.scroll_x), pt(a.scroll_y)], ctx);
      return;
    }
    case 'keypress': {
      const combo = comboFromKeys(a.keys || []);
      if (!combo) return;
      ov({ type: 'key', keys: combo.split('+') });
      if (/(^|\+)esc(ape)?$/i.test(combo) && ctx && typeof ctx.suppressEsc === 'function') ctx.suppressEsc();
      await hands(['key', combo], ctx);
      return;
    }
    case 'type': {
      const text = String(a.text || '');
      if (!text) return;
      ov({ type: 'type', text });
      await hands(['type', text], ctx);
      return;
    }
    case 'wait':
      await delay(Math.min(5000, Number(a.ms) || 600));
      return;
    case 'screenshot':
      return;
    default:
      throw new Error(`unsupported action ${a.type}`);
  }
}

async function performBatch(actions, ctx, signal) {
  const actStart = Date.now();
  for (let i = 0; i < actions.length; i++) {
    checkAbort(signal);
    await perform(actions[i], ctx);
    if (i < actions.length - 1) await delay(30);
  }
  const act = elapsedMs(actStart);
  const settleTarget = settleMsForBatch(actions);
  const settleStart = Date.now();
  if (settleTarget > 0) await delay(settleTarget);
  return { act, settle: elapsedMs(settleStart) };
}

function computerOutputItem(call, shot) {
  const item = {
    type: 'computer_call_output',
    call_id: call.call_id,
    output: { type: 'computer_screenshot', image_url: shot.dataUrl, detail: 'original' },
  };
  if (Array.isArray(call.pending_safety_checks) && call.pending_safety_checks.length) {
    item.acknowledged_safety_checks = call.pending_safety_checks.map((c) => ({ id: c.id, code: c.code, message: c.message }));
  }
  return item;
}

async function operate_computer(args, ctx) {
  ctx = ctx || {};
  const task = String((args && args.task) || '').trim();
  if (!task) return { ok: false, output: 'No task given.' };
  const maxSteps = Math.max(1, Math.min(100, Number(args.max_steps) || 20));
  const signal = ctx.signal;
  const deadline = Date.now() + 90000;
  const emitEvent = (evt) => { try { if (ctx.emit) ctx.emit(evt); } catch (_) { /* ignore */ } };
  const emit = (text, step) => emitEvent({ tool: 'operate_computer', text, step });
  const emitCaption = (text, step) => emitEvent({ text, step });
  const ov = (e) => { try { if (ctx.overlay) ctx.overlay(e); } catch (_) { /* ignore */ } };
  const log = [];
  let step = 0;
  let finalText = '';

  ov({ type: 'operate', on: true, label: task.slice(0, 60) });
  try {
    await openBeforeDriving(args && args.app, args && args.url, ctx, emitCaption, ov);
    emit('Taking a look', 0);
    let shotStart = Date.now();
    let shot = await captureScreen(ctx);
    let shotMs = elapsedMs(shotStart);
    const base = { model: cuModel(ctx), tools: [{ type: 'computer' }], truncation: 'auto' };
    const callModel = async (body) => {
      try {
        return await responsesCall(body, ctx);
      } catch (e) {
        if (!containsJpegImageUrl(body) || !isJpegRejectionMessage(e)) throw e;
        noteJpegRejected();
        const pngShot = await captureScreen(ctx);
        return responsesCall(replaceJpegImageUrls(body, pngShot.dataUrl), ctx);
      }
    };
    let modelStart = Date.now();
    let resp = await callModel(Object.assign({}, base, {
      input: [
        { role: 'developer', content: developerPrompt(shot) },
        { role: 'user', content: [
          { type: 'input_text', text: task },
          { type: 'input_image', image_url: shot.dataUrl, detail: 'original' },
        ] },
      ],
    }));
    let modelMs = elapsedMs(modelStart);

    for (;;) {
      checkAbort(signal);
      const text = outputText(resp);
      const calls = (resp.output || []).filter((o) => o.type === 'computer_call');
      if (!calls.length) {
        if (text) finalText = text;
        break;
      }
      if (step >= maxSteps || Date.now() > deadline) {
        finalText = `Stopped after ${step} steps to keep things quick. ${text || finalText}`.trim();
        break;
      }
      step++;
      const stepShotMs = shotMs;
      const stepModelMs = modelMs;
      const actions = batchActions(calls);
      const caption = captionFromText(text) || fallbackCaption(actions);
      emitCaption(caption, step);
      ov({ type: 'operate', on: true, label: caption });
      for (const a of actions) log.push(describe(a));

      const timings = await performBatch(actions, ctx, signal);
      console.log('[juno cu] step', step, { shot: stepShotMs, model: stepModelMs, act: timings.act, settle: timings.settle }, 'ms');

      checkAbort(signal);
      shotStart = Date.now();
      shot = await captureScreen(ctx);
      shotMs = elapsedMs(shotStart);
      const input = calls.map((call) => computerOutputItem(call, shot));
      modelStart = Date.now();
      resp = await callModel(Object.assign({}, base, { previous_response_id: resp.id, input }));
      modelMs = elapsedMs(modelStart);
    }
    emit(`Done in ${step} step${step === 1 ? '' : 's'}`, step);
    const recent = log.slice(-8).join('; ');
    return {
      ok: true,
      output: `Finished in ${step} step${step === 1 ? '' : 's'}.${recent ? ' Last actions: ' + recent + '.' : ''}\n${finalText || '(no final message from the model)'}`.slice(0, 6000),
    };
  } catch (e) {
    if ((e && e.name === 'AbortError') || (signal && signal.aborted)) {
      return { ok: false, output: `Aborted by user after ${step} step${step === 1 ? '' : 's'}.` };
    }
    const msg = String((e && e.message) || e);
    if (msg.startsWith('SCREEN_RECORDING_PERMISSION:')) return { ok: false, output: msg };
    return { ok: false, output: `operate_computer failed at step ${step}: ${msg}${log.length ? '\nActions so far: ' + log.slice(-8).join('; ') : ''}` };
  } finally {
    ov({ type: 'operate', on: false });
  }
}

module.exports = {
  operate_computer,
  normKey,
  comboFromKeys,
  describe,
  actionSettleMs,
  settleMsForBatch,
  captionFromText,
  fallbackCaption,
};
