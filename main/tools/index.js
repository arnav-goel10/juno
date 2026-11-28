'use strict';
// runTool(name, args, ctx) -> {ok, output}. Never throws.

const shell = require('./shell');
const screen = require('./screen');
const computer = require('./computer');
const guide = require('./guide');
const memory = require('./memory');
const ui = require('./ui');

const DRAW_STYLE = `You are Juno's illustrator. Return ONE complete, self-contained SVG and nothing else (no markdown fences, no prose).
Canvas: viewBox="0 0 760 440", transparent background (it sits on a dark graphite card #1E1E20). Do NOT draw a big title: the card already shows it; at most a short kicker line.
Style: Apple keynote quality. Clean geometry, generous spacing, consistent alignment on a grid, simple line icons inside shapes, numbered steps where useful, arrows with small arrowheads, short labels (11-16px), secondary text in #A1A1A6, primary #F5F5F7.
Palette: #0A84FF (blue), #64D2FF (cyan), #5E5CE6 (indigo), sparing #30D158 / #FFD60A accents; fills like rgba(10,132,255,.12) or rgba(255,255,255,.05); stroke-width 1.5-2.5; rounded caps/joins; rx 10-14 on boxes.
Only path, line, polyline, polygon, circle, ellipse, rect, g, text, defs, marker, linearGradient. No image, foreignObject, script, style, filters, external fonts or links. Text font-family -apple-system. Never let text overlap shapes or other text; keep everything inside the canvas.
Order elements in drawing order (background shapes first, then main elements left-to-right/top-to-bottom, then connectors, then labels) because they appear live as you write them.`;

async function drawStream(args, ctx) {
  const prompt = String((args && args.prompt) || '').trim();
  const title = String((args && args.title) || '').trim() || 'Sketch';
  if (!prompt) return { ok: false, output: 'draw needs a prompt.' };
  const ov = (e) => { try { if (ctx && typeof ctx.overlay === 'function') ctx.overlay(e); } catch (_) { /* ignore */ } };
  if (ctx && typeof ctx.emit === 'function') ctx.emit({ text: 'Sketching ' + title });
  const id = 'sk' + Date.now().toString(36);
  ov({ type: 'sketch', id, title, caption: args.caption ? String(args.caption) : undefined, svg: '' });
  const key = screen.apiKey(ctx);
  const base = ((ctx && ctx.config && ctx.config.apiBase) || 'https://api.openai.com/v1').replace(/\/+$/, '');
  let text = '';
  try {
    const signal = ctx && ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000);
    const res = await fetch(base + '/responses', {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.JUNO_DRAW_MODEL || 'gpt-5.4-mini', instructions: DRAW_STYLE, input: `Draw: ${prompt}`, reasoning: { effort: 'low' }, stream: true }),
    });
    if (!res.ok || !res.body) throw new Error(`OpenAI API error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const dec = new TextDecoder(); let buf = ''; let last = 0;
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue;
        let ev; try { ev = JSON.parse(data); } catch (_) { continue; }
        if (ev.type === 'response.output_text.delta' && ev.delta) text += ev.delta;
        else if (ev.type === 'error' || ev.type === 'response.failed') throw new Error((ev.error && ev.error.message) || 'drawing failed');
      }
      const now = Date.now();
      if (now - last > 140 && text.includes('<svg')) { last = now; ov({ type: 'sketch', id, title, svg: text }); }
    }
    const i = text.indexOf('<svg'); const j = text.lastIndexOf('</svg>');
    if (i < 0 || j < 0) throw new Error('no SVG returned');
    ov({ type: 'sketch', id, title, svg: text.slice(i, j + 6), done: true });
    return { ok: true, output: 'Drawing finished on screen.' };
  } catch (e) {
    if (text.includes('<svg')) ov({ type: 'sketch', id, title, svg: text, done: true });
    return { ok: false, output: 'Drawing failed: ' + ((e && e.message) || e) + '. Use show_card with a diagram instead.' };
  }
}

// Fire and forget: the drawing streams onto the screen while Juno keeps talking.
function draw(args, ctx) {
  const title = String((args && args.title) || '').trim() || 'Sketch';
  if (!String((args && args.prompt) || '').trim()) return { ok: false, output: 'draw needs a prompt.' };
  const bg = { ...ctx, signal: undefined };
  drawStream(args, bg).catch(() => {});
  return { ok: true, output: `The drawing "${title}" is now appearing live on screen. Explain it in two short sentences while it draws.` };
}

async function web_search(args, ctx) {
  const query = String((args && args.query) || '').trim();
  if (!query) return { ok: false, output: 'web_search needs a query.' };
  if (ctx && typeof ctx.emit === 'function') ctx.emit({ text: 'Searching the web' });
  try {
    const when = new Date().toLocaleString('en-SG', { dateStyle: 'full', timeStyle: 'short' });
    const resp = await screen.responsesCall({ model: process.env.JUNO_SEARCH_MODEL || 'gpt-5.4-mini', tools: [{ type: 'web_search' }], instructions: `Today is ${when}; the user is in Singapore. Answer with the key facts, numbers, names, dates and prices only, max 120 words, no fluff. Mention the source site names briefly.`, input: query }, ctx);
    const text = (screen.outputText(resp) || '').replace(/\(\[([^\]]+)\]\([^)]+\)\)/g, '($1)').trim();
    return text ? { ok: true, output: text } : { ok: false, output: 'No results. Try operate_computer in the browser.' };
  } catch (e) {
    return { ok: false, output: 'Search failed: ' + ((e && e.message) || e) + '. Try operate_computer in the browser.' };
  }
}

function set_plan(args, ctx) {
  const title = String((args && args.title) || '').trim();
  const steps = Array.isArray(args && args.steps)
    ? args.steps.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  if (!title || steps.length < 2 || steps.length > 6) {
    return { ok: false, output: 'set_plan needs a title and 2 to 6 steps.' };
  }
  if (ctx && typeof ctx.emit === 'function') ctx.emit({ kind: 'plan', title, steps });
  return { ok: true, output: 'Plan shown.' };
}

function show_card(args, ctx) {
  const title = String((args && args.title) || '').trim();
  if (!title) return { ok: false, output: 'show_card needs a title.' };
  const bullets = Array.isArray(args && args.bullets)
    ? args.bullets.map((b) => String(b || '').trim()).filter(Boolean).slice(0, 6)
    : [];
  const place = args && args.place === 'center' ? 'center' : 'right';
  const a = args || {};
  if (ctx && typeof ctx.overlay === 'function') ctx.overlay({ type: 'card', title, bullets, place: a.diagram ? (a.place || 'center') : place, subtitle: a.subtitle, stats: a.stats, chart: a.chart, table: a.table, diagram: a.diagram });
  return { ok: true, output: 'Card shown.' };
}

function update_plan(args, ctx) {
  const index = Number(args && args.index);
  const status = String((args && args.status) || '');
  const note = args && args.note == null ? undefined : String(args.note);
  if (!Number.isInteger(index) || index < 0 || !['active', 'done', 'failed'].includes(status)) {
    return { ok: false, output: 'update_plan needs a zero-based integer index and status active, done, or failed.' };
  }
  if (ctx && typeof ctx.emit === 'function') ctx.emit({ kind: 'plan:update', index, status, note });
  return { ok: true, output: 'ok' };
}

const TOOLS = {
  set_plan,
  update_plan,
  show_card,
  draw,
  web_search,
  run_shell: shell.run_shell,
  run_applescript: shell.run_applescript,
  open_target: shell.open_target,
  get_context: shell.get_context,
  look_at_screen: screen.look_at_screen,
  read_ui: ui.read_ui,
  click_ui: ui.click_ui,
  fill_ui: ui.fill_ui,
  menu_ui: ui.menu_ui,
  operate_computer: computer.operate_computer,
  guide_me: guide.guide_me,
  remember: memory.remember,
  recall: memory.recall,
};

const MAX = 6000;

async function runTool(name, args, ctx) {
  try {
    const fn = TOOLS[name];
    if (!fn) return { ok: false, output: `Unknown tool: ${name}. Available: ${Object.keys(TOOLS).join(', ')}` };
    let a = args;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch (_) { a = {}; } }
    if (!a || typeof a !== 'object') a = {};
    const res = await fn(a, ctx || {});
    const ok = !!(res && res.ok);
    let output = res && res.output != null ? String(res.output) : '';
    if (output.length > MAX) output = output.slice(0, MAX - 20) + '\n...[truncated]';
    const result = { ok, output };
    if (res && res.image) result.image = res.image;
    return result;
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, output: 'Aborted by user.' };
    return { ok: false, output: `${name} failed: ${(e && e.message) || e}` };
  }
}

module.exports = { runTool, TOOLS };
