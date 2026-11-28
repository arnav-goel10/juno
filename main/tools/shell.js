'use strict';
// run_shell, run_applescript, open_target, get_context

const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { isDangerous } = require('./danger');

const MAX_OUT = 6000;
const EXTRA_PATH = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

function augmentedEnv(extra) {
  const parts = (process.env.PATH || '').split(':').filter(Boolean);
  for (const p of EXTRA_PATH) if (!parts.includes(p)) parts.push(p);
  return Object.assign({}, process.env, { PATH: parts.join(':') }, extra || {});
}

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

// Keep head and tail of long output so errors at the end are not lost.
function clip(s, max = MAX_OUT) {
  s = String(s || '');
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.35);
  const tail = max - head - 40;
  return s.slice(0, head) + `\n...[${s.length - head - tail} chars clipped]...\n` + s.slice(-tail);
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch (_) { try { child.kill('SIGTERM'); } catch (__) { /* gone */ } }
  setTimeout(() => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { /* gone */ }
  }, 1500).unref();
}

// Run a process, collect output. Never rejects.
function exec(file, args, opts = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let child;
    try {
      child = spawn(file, args, {
        cwd: opts.cwd || os.homedir(),
        env: augmentedEnv(opts.env),
        detached: true,
        stdio: [opts.input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e.message || e), timedOut, aborted });
      return;
    }
    const cap = 400000;
    child.stdout.on('data', (d) => { if (stdout.length < cap) stdout += d; if (opts.onData) opts.onData(String(d)); });
    child.stderr.on('data', (d) => { if (stderr.length < cap) stderr += d; if (opts.onData) opts.onData(String(d)); });
    if (opts.input != null) {
      child.stdin.on('error', () => {});
      child.stdin.end(opts.input);
    }
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; killTree(child); }, opts.timeoutMs) : null;
    const onAbort = () => { aborted = true; killTree(child); };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    let done = false;
    const finish = (code, err) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      if (err) stderr += (stderr ? '\n' : '') + String(err.message || err);
      resolve({ code: code == null ? -1 : code, stdout, stderr, timedOut, aborted });
    };
    child.on('error', (e) => finish(-1, e));
    child.on('close', (code) => finish(code));
  });
}

async function run_shell(args, ctx) {
  const command = String((args && args.command) || '').trim();
  if (!command) return { ok: false, output: 'No command given.' };
  const reason = isDangerous(command);
  if (reason && !(args.confirmed === true || args.confirmed === 'true')) {
    return { ok: false, output: `NEEDS_CONFIRMATION: ${reason}. Ask the user out loud, then call again with confirmed:true.` };
  }
  let cwd = expandHome(args.cwd ? String(args.cwd) : '~');
  if (!fs.existsSync(cwd)) cwd = os.homedir();
  const sec = Math.min(600, Math.max(1, Number(args.timeout_sec) || 60));
  const r = await exec('/bin/zsh', ['-lc', command], { cwd, timeoutMs: sec * 1000, signal: ctx && ctx.signal });
  let out = `exit ${r.code}`;
  if (r.timedOut) out += ` (timed out after ${sec}s)`;
  if (r.aborted) out += ' (aborted by user)';
  const so = r.stdout.trimEnd();
  const se = r.stderr.trimEnd();
  if (so) out += `\n${so}`;
  if (se) out += `\n[stderr]\n${se}`;
  if (!so && !se) out += '\n(no output)';
  return { ok: r.code === 0 && !r.timedOut && !r.aborted, output: clip(out) };
}

async function run_applescript(args, ctx) {
  const script = String((args && args.script) || '');
  if (!script.trim()) return { ok: false, output: 'No script given.' };
  const r = await exec('/usr/bin/osascript', ['-'], { input: script, timeoutMs: 60000, signal: ctx && ctx.signal });
  const so = r.stdout.trim();
  const se = r.stderr.trim();
  if (r.code === 0) return { ok: true, output: clip(so || '(done, no output)') };
  let out = `AppleScript failed (exit ${r.code})`;
  if (r.timedOut) out += ' after 60s timeout';
  if (r.aborted) out += ' (aborted)';
  if (se) out += `: ${se}`;
  if (so) out += `\n${so}`;
  return { ok: false, output: clip(out) };
}

async function open_target(args, ctx) {
  const raw = String((args && args.target) || '').trim();
  const app = args && args.app ? String(args.app).trim() : '';
  if (!raw && !app) return { ok: false, output: 'No target given.' };
  let target = expandHome(raw);
  let argv;
  let desc;
  if (app) {
    argv = target ? ['-a', app, target] : ['-a', app];
    desc = target ? `${target} in ${app}` : app;
  } else if (!/[/:]/.test(target)) {
    // Looks like an app name, or a bare domain.
    if (/^[\w-]+(\.[\w-]+)+$/.test(target) && !/\.app$/i.test(target)) {
      target = 'https://' + target;
      argv = [target];
    } else {
      argv = ['-a', target];
    }
    desc = target;
  } else {
    argv = [target];
    desc = target;
  }
  let r = await exec('/usr/bin/open', argv, { timeoutMs: 20000, signal: ctx && ctx.signal });
  if (r.code !== 0 && !app && argv[0] === '-a') {
    // Fall back to letting `open` resolve it, then to a bundle id search.
    const r2 = await exec('/usr/bin/open', [target], { timeoutMs: 20000, signal: ctx && ctx.signal });
    if (r2.code === 0) r = r2;
  }
  if (r.code !== 0 && (argv[0] === '-a' || app)) {
    // Fuzzy app match: "T3" -> "T3 Code (Beta).app", "teams" -> "Microsoft Teams.app".
    const want = (app || raw).toLowerCase().replace(/\.app$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const fs = require('fs');
    const dirs = ['/Applications', '/System/Applications', '/System/Applications/Utilities', '/Applications/Utilities', require('os').homedir() + '/Applications'];
    const apps = [];
    for (const d of dirs) { try { for (const f of fs.readdirSync(d)) if (f.endsWith('.app')) apps.push({ name: f.slice(0, -4), path: d + '/' + f }); } catch (_) { /* skip */ } }
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const score = (n) => { const x = norm(n); if (x === want) return 4; if (x.startsWith(want + ' ') || x.startsWith(want)) return 3; if (x.split(' ').includes(want)) return 2; if (x.includes(want)) return 1; return 0; };
    const best = apps.map((a) => ({ ...a, s: score(a.name) })).filter((a) => a.s > 0).sort((a, b) => b.s - a.s || a.name.length - b.name.length)[0];
    if (best && want) {
      const argv2 = app && target ? ['-a', best.path, target] : [best.path];
      const r3 = await exec('/usr/bin/open', argv2, { timeoutMs: 20000, signal: ctx && ctx.signal });
      if (r3.code === 0) return { ok: true, output: `Opened ${best.name}.` };
    }
  }
  if (r.code === 0) return { ok: true, output: `Opened ${desc}.` };
  return { ok: false, output: clip(`Could not open ${desc}: ${(r.stderr || r.stdout).trim() || 'exit ' + r.code}`) };
}

const FRONT_SCRIPT = `
tell application "System Events"
  set p to first application process whose frontmost is true
  set appName to name of p
  set winTitle to ""
  try
    set winTitle to name of front window of p
  end try
end tell
return appName & "\\n" & winTitle`;

async function get_context(_args, ctx) {
  const t = { timeoutMs: 4000, signal: ctx && ctx.signal };
  const [front, clipR, batt, wifi1, wifi2] = await Promise.all([
    exec('/usr/bin/osascript', ['-'], Object.assign({ input: FRONT_SCRIPT }, t)),
    exec('/usr/bin/pbpaste', [], t),
    exec('/usr/bin/pmset', ['-g', 'batt'], t),
    exec('/usr/sbin/networksetup', ['-getairportnetwork', 'en0'], t),
    exec('/usr/sbin/ipconfig', ['getsummary', 'en0'], t),
  ]);
  const lines = [];
  if (front.code === 0) {
    const [appName, title] = front.stdout.trim().split('\n');
    lines.push(`Frontmost app: ${appName || 'unknown'}`);
    lines.push(`Window title: ${title || '(none)'}`);
  } else {
    lines.push(`Frontmost app: unknown (${(front.stderr || '').trim().slice(0, 120) || 'no access'})`);
  }
  const now = new Date();
  lines.push(`Local time: ${now.toLocaleString('en-SG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  const bm = batt.stdout.match(/(\d+)%;\s*([^;]+);/);
  const src = (batt.stdout.match(/'([^']+)'/) || [])[1];
  if (bm) lines.push(`Battery: ${bm[1]}% ${bm[2].trim()}${src ? ' on ' + src : ''}`);
  else if (src) lines.push(`Power: ${src}`);
  let ssid = '';
  const w1 = wifi1.stdout.match(/Current Wi-Fi Network:\s*(.+)/);
  if (w1) ssid = w1[1].trim();
  if (!ssid) {
    const w2 = wifi2.stdout.match(/^\s*SSID\s*:\s*(.+)$/m);
    if (w2 && !/redacted/i.test(w2[1])) ssid = w2[1].trim();
  }
  lines.push(`Wi-Fi: ${ssid || 'unknown or not connected'}`);
  const clipText = clipR.stdout;
  if (clipText.trim()) {
    lines.push(`Clipboard (${clipText.length} chars): ${clipText.length > 1000 ? clipText.slice(0, 1000) + '…' : clipText}`);
  } else {
    lines.push('Clipboard: (empty or not text)');
  }
  return { ok: true, output: clip(lines.join('\n')) };
}

module.exports = { run_shell, run_applescript, open_target, get_context, exec, clip, expandHome, killTree, augmentedEnv };
