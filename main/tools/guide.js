'use strict';
// guide_me: computer-use guided teaching mode. Juno points, the human does the clicking.

const { captureScreen, responsesCall, outputText, cuModel, ensureHands, hands, delay } = require('./screen');
const { exec } = require('./shell');

const GUIDE_DEVELOPER = 'You are guiding a human through a task on their macOS screen. Goal: %GOAL%. Propose ONLY the single next action the human should take. Also output one short plain-English instruction (max 8 words) as text, e.g. "Click the Apple menu".';

function abortError() {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

function checkAbort(signal) {
  if (signal && signal.aborted) throw abortError();
}

function firstComputerCall(resp) {
  return ((resp && resp.output) || []).find((o) => o && o.type === 'computer_call') || null;
}

function firstAction(call) {
  if (!call) return null;
  if (Array.isArray(call.actions) && call.actions.length) return call.actions[0];
  return call.action || null;
}

function fallbackInstruction(action) {
  const type = action && action.type;
  if (type === 'double_click') return 'Double-click the highlighted item';
  if (type === 'click') return 'Click the highlighted item';
  if (type === 'keypress') return 'Press the shown keys';
  if (type === 'type') return 'Type the shown text';
  if (type === 'scroll') return 'Scroll at the highlighted place';
  if (type === 'drag') return 'Drag along the highlighted path';
  return 'Follow the highlighted step';
}

function cleanInstruction(text, action) {
  let s = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || '';
  s = s.replace(/^[-*•\s]+/, '').replace(/^\d+[.)]\s+/, '').replace(/^"|"$/g, '').trim();
  s = s.split(/[.!?]\s+/)[0].trim().replace(/[.!?]+$/, '');
  if (!s || s.length > 90) s = fallbackInstruction(action);
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length > 8) s = words.slice(0, 8).join(' ');
  return s || fallbackInstruction(action);
}

function pt(v) { return Math.round(Number(v) || 0); }

function actionPoint(action) {
  if (!action || typeof action !== 'object') return null;
  if (Number.isFinite(Number(action.x)) && Number.isFinite(Number(action.y))) return { x: pt(action.x), y: pt(action.y) };
  if (action.type === 'drag') {
    const path = Array.isArray(action.path) ? action.path : [];
    const first = path[0];
    if (Array.isArray(first)) return { x: pt(first[0]), y: pt(first[1]) };
    if (first && typeof first === 'object') return { x: pt(first.x), y: pt(first.y) };
  }
  return null;
}

function actionKeys(action) {
  if (!action || typeof action !== 'object') return [];
  if (action.type === 'type') return [String(action.text || '')].filter(Boolean);
  const keys = Array.isArray(action.keys) ? action.keys : action.keys ? [action.keys] : [];
  return keys.map((k) => String(k)).filter(Boolean);
}

async function mouseReleasePosition(timeoutMs, ctx) {
  const bin = ensureHands(ctx);
  const ms = Math.max(100, Math.round(timeoutMs));
  const r = await exec(bin, ['mousedown-wait', String(ms)], {
    timeoutMs: ms + 2500,
    signal: ctx && ctx.signal,
  });
  if ((ctx && ctx.signal && ctx.signal.aborted) || r.aborted) throw abortError();
  if (r.code !== 0) throw new Error(`hands mousedown-wait failed: ${(r.stderr || r.stdout).trim() || 'exit ' + r.code}`);
  const parts = String(r.stdout || '').trim().split(/\s+/).filter(Boolean);
  if (parts[0] === 'timeout') return null;
  let x = Number(parts[0]);
  let y = Number(parts[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    try {
      const pos = await hands(['pos'], ctx);
      const p = String(pos || '').trim().split(/\s+/).map(Number);
      if (Number.isFinite(p[0]) && Number.isFinite(p[1])) { x = p[0]; y = p[1]; }
    } catch (_) { /* ignore position fallback failure */ }
  }
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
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

async function guide_me(args, ctx) {
  ctx = ctx || {};
  const goal = String((args && args.goal) || '').trim();
  const maxSteps = Math.max(1, Math.min(8, Number(args.max_steps) || 8));
  const signal = ctx.signal;
  const emit = (text) => { try { if (ctx.emit) ctx.emit({ text }); } catch (_) { /* ignore */ } };
  const ov = (evt) => { try { if (ctx.overlay) ctx.overlay(evt); } catch (_) { /* ignore */ } };
  const steps = [];
  let finalText = '';
  let stoppedEarly = '';

  ov({ type: 'guide', off: true });
  try {
    if (!goal) return { ok: false, output: 'No goal given.' };
    emit('Looking at the screen');
    let shot = await captureScreen(ctx);
    const base = { model: cuModel(ctx), tools: [{ type: 'computer' }], truncation: 'auto' };
    let resp = await responsesCall(Object.assign({}, base, {
      input: [
        { role: 'developer', content: GUIDE_DEVELOPER.replace('%GOAL%', () => goal) },
        { role: 'user', content: [
          { type: 'input_text', text: goal },
          { type: 'input_image', image_url: shot.dataUrl, detail: 'original' },
        ] },
      ],
    }), ctx);

    for (;;) {
      checkAbort(signal);
      const text = outputText(resp);
      const call = firstComputerCall(resp);
      if (!call) {
        finalText = text;
        break;
      }
      const action = firstAction(call);
      if (!action) break;
      if (steps.length >= maxSteps) {
        stoppedEarly = `Stopped after reaching the ${maxSteps}-step limit.`;
        break;
      }

      const stepNumber = steps.length + 1;
      const instruction = cleanInstruction(text, action);
      emit(`Step ${stepNumber} · ${instruction}`);

      if (action.type === 'click' || action.type === 'double_click') {
        const point = actionPoint(action);
        if (!point) throw new Error(`Guide action ${action.type} did not include screen coordinates.`);
        ov({ type: 'guide', x: point.x, y: point.y, label: instruction });
        const click = await mouseReleasePosition(45000, ctx);
        checkAbort(signal);
        if (!click) {
          stoppedEarly = `Stopped at step ${stepNumber}: no click after 45 seconds.`;
          break;
        }
        if (action.type === 'double_click') {
          try { await mouseReleasePosition(700, ctx); } catch (_) {}
          checkAbort(signal);
        }
        const dist = Math.hypot(click.x - point.x, click.y - point.y);
        steps.push(instruction + (dist <= 60 ? '' : ' (clicked off target)'));
        if (dist > 60) emit(`Step ${stepNumber} · close enough, continuing`);
      } else if (action.type === 'keypress' || action.type === 'type') {
        const keyEvent = { type: 'guide-key', label: instruction, keys: actionKeys(action) };
        if (action.type === 'type') keyEvent.text = String(action.text || '');
        ov(keyEvent);
        await mouseReleasePosition(6000, ctx);
        checkAbort(signal);
        steps.push(instruction);
      } else {
        const point = actionPoint(action);
        if (point) ov({ type: 'guide', x: point.x, y: point.y, label: instruction });
        else ov({ type: 'guide-key', label: instruction, keys: actionKeys(action) });
        await mouseReleasePosition(action.type === 'scroll' ? 5000 : 6000, ctx);
        checkAbort(signal);
        steps.push(instruction);
      }

      await delay(250);
      checkAbort(signal);
      shot = await captureScreen(ctx);
      resp = await responsesCall(Object.assign({}, base, {
        previous_response_id: resp.id,
        input: [computerOutputItem(call, shot)],
      }), ctx);
    }

    const count = steps.length;
    const summary = `Guided ${count} step${count === 1 ? '' : 's'}${steps.length ? ': ' + steps.join('; ') : ''}`;
    const suffix = finalText && finalText !== steps[steps.length - 1] ? `\n${finalText}` : '';
    return { ok: !stoppedEarly, output: `${stoppedEarly ? stoppedEarly + '\n' : ''}${summary}.${suffix}`.slice(0, 6000) };
  } catch (e) {
    if ((e && e.name === 'AbortError') || (signal && signal.aborted)) {
      return { ok: false, output: `Aborted by user after ${steps.length} guided step${steps.length === 1 ? '' : 's'}.` };
    }
    const msg = String((e && e.message) || e);
    if (msg.startsWith('SCREEN_RECORDING_PERMISSION:')) return { ok: false, output: msg };
    return { ok: false, output: `guide_me failed at step ${steps.length + 1}: ${msg}${steps.length ? '\nSteps so far: ' + steps.join('; ') : ''}` };
  } finally {
    ov({ type: 'guide', off: true });
  }
}

module.exports = { guide_me, cleanInstruction };
