'use strict';
// Juno configuration: paths, model names, and API key loading.
// The API key is never logged.

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JUNO_DIR = path.join(os.homedir(), '.juno');

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* ignore */ }
  return dir;
}

// Minimal KEY=VALUE parser. Supports comments, `export ` prefix and quotes.
function parseEnvFile(file) {
  const out = {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return out; }
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else {
      const hash = val.indexOf(' #');
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}

const fileEnv = Object.assign(
  {},
  parseEnvFile(path.join(ROOT, '.env')),
  parseEnvFile(path.join(JUNO_DIR, '.env'))
);

// Lookup order: process env, then ~/.juno/.env, then <repo>/.env.
function env(name, fallback) {
  const v = process.env[name];
  if (v !== undefined && v !== '') return v;
  if (fileEnv[name] !== undefined && fileEnv[name] !== '') return fileEnv[name];
  return fallback;
}

function getApiKey() {
  const k = env('OPENAI_API_KEY', '');
  return k ? String(k).trim() : '';
}

const config = {
  root: ROOT,
  junoDir: JUNO_DIR,
  memoryFile: path.join(JUNO_DIR, 'memory.json'),
  buildsDir: path.join(os.homedir(), 'Desktop', 'juno-builds'),
  handsBin: path.join(ROOT, 'hands', 'bin', 'hands'),
  shotPath: '/tmp/juno-shot.png',
  realtimeModel: env('JUNO_REALTIME_MODEL', 'gpt-realtime-2.1'),
  voice: env('JUNO_VOICE', 'marin'),
  cuModel: env('JUNO_CU_MODEL', 'gpt-6.2-sol'),
  apiBase: env('OPENAI_BASE_URL', 'https://api.openai.com/v1').replace(/\/+$/, ''),
  env,
  getApiKey,
  ensureDir,
};

ensureDir(JUNO_DIR);

module.exports = config;
