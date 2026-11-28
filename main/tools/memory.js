'use strict';
// remember / recall: a tiny JSON fact store at ~/.juno/memory.json

const fs = require('fs');
const os = require('os');
const path = require('path');

function memFile(ctx) {
  return (ctx && ctx.config && ctx.config.memoryFile) || path.join(os.homedir(), '.juno', 'memory.json');
}

function load(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.facts)) return data.facts;
  } catch (_) { /* missing or corrupt: start fresh */ }
  return [];
}

function save(file, facts) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(facts, null, 2));
  fs.renameSync(tmp, file);
}

async function remember(args, ctx) {
  const fact = String((args && args.fact) || '').trim();
  if (!fact) return { ok: false, output: 'No fact given.' };
  const file = memFile(ctx);
  const facts = load(file);
  if (facts.some((f) => String(f.fact).toLowerCase() === fact.toLowerCase())) {
    return { ok: true, output: `Already remembered: ${fact}` };
  }
  facts.push({ fact, at: new Date().toISOString() });
  save(file, facts);
  return { ok: true, output: `Remembered: ${fact} (${facts.length} facts stored)` };
}

async function recall(args, ctx) {
  const facts = load(memFile(ctx));
  if (!facts.length) return { ok: true, output: 'No memories stored yet.' };
  const q = String((args && args.query) || '').trim().toLowerCase();
  let list = facts;
  if (q) {
    const words = q.split(/\W+/).filter((w) => w.length > 2);
    const scored = facts
      .map((f) => {
        const t = String(f.fact).toLowerCase();
        let s = t.includes(q) ? 10 : 0;
        for (const w of words) if (t.includes(w)) s += 1;
        return { f, s };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s);
    list = scored.map((x) => x.f);
    if (!list.length) {
      return { ok: true, output: `Nothing matching "${q}". All facts:\n` + facts.map((f) => `- ${f.fact}`).join('\n') };
    }
  }
  return { ok: true, output: list.map((f) => `- ${f.fact}`).join('\n') };
}

module.exports = { remember, recall };
