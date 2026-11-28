'use strict';
// Plain-node self test: node main/tools/selftest.js (no API key needed).

const assert = require('assert');
const { isDangerous } = require('./danger');
const { runTool, TOOLS: dispatcher } = require('./index');
const { TOOLS: schemas } = require('../session');
const { comboFromKeys } = require('./computer');

const dangerous = [
  'rm -rf /', 'rm -rf ~', 'rm -rf ~/', 'rm -rf $HOME', 'rm -fr "$HOME"', 'rm -rf *', 'cd x && rm -Rf /*',
  'rm -r -f ~', 'sudo ls', 'diskutil eraseDisk APFS X disk2', 'mkfs.ext4 /dev/sda', 'dd if=x of=/dev/disk2',
  'shutdown -h now', 'sudo reboot', 'halt', 'killall Finder', 'killall -9 Dock', 'git push --force origin main',
  'git push -f', 'launchctl unload /System/Library/LaunchDaemons/x.plist', 'chmod -R 777 /',
];
const safe = [
  'echo hi', 'rm -rf ./build', 'rm -rf /tmp/foo', 'rm -rf ~/Downloads/old', 'rm file.txt', 'ls -la ~',
  'git push origin main', 'killall Safari', 'chmod 755 script.sh', 'echo shutdown later', 'open -a Music',
];

let fails = 0;
for (const c of dangerous) if (!isDangerous(c)) { fails++; console.log('MISSED dangerous:', c); }
for (const c of safe) { const r = isDangerous(c); if (r) { fails++; console.log('FALSE positive:', c, '->', r); } }
console.log(`danger: ${dangerous.length + safe.length - fails}/${dangerous.length + safe.length} ok`);

assert.strictEqual(comboFromKeys(['CMD', 'SPACE']), 'cmd+space');
assert.strictEqual(comboFromKeys(['ctrl', 'ArrowLeft']), 'ctrl+left');
assert.strictEqual(comboFromKeys(['ENTER']), 'enter');
assert.strictEqual(comboFromKeys(['SHIFT', 'CMD', 'T']), 'shift+cmd+t');

for (const name of ['set_plan', 'update_plan', 'guide_me']) {
  assert.ok(schemas.some((t) => t.name === name), `${name} missing from realtime TOOLS schema`);
  assert.strictEqual(typeof dispatcher[name], 'function', `${name} missing from dispatcher`);
}
const setPlanSchema = schemas.find((t) => t.name === 'set_plan');
assert.deepStrictEqual(setPlanSchema.parameters.required, ['title', 'steps']);
assert.strictEqual(setPlanSchema.parameters.properties.steps.minItems, 2);
assert.strictEqual(setPlanSchema.parameters.properties.steps.maxItems, 6);
const updatePlanSchema = schemas.find((t) => t.name === 'update_plan');
assert.deepStrictEqual(updatePlanSchema.parameters.required, ['index', 'status']);
assert.deepStrictEqual(updatePlanSchema.parameters.properties.status.enum, ['active', 'done', 'failed']);
const guideSchema = schemas.find((t) => t.name === 'guide_me');
assert.deepStrictEqual(guideSchema.parameters.required, ['goal']);
assert.ok(guideSchema.description.includes('show me how'));

(async () => {
  const ctx = { signal: new AbortController().signal, emit: () => {}, overlay: () => {}, hideHud: () => {} };
  const planEvents = [];
  const planCtx = Object.assign({}, ctx, { emit: (evt) => planEvents.push(evt) });
  const p1 = await runTool('set_plan', { title: 'Demo mission', steps: ['Open Music', 'Play lo-fi'] }, planCtx);
  assert.ok(p1.ok);
  assert.strictEqual(p1.output, 'Plan shown.');
  assert.deepStrictEqual(planEvents[0], { kind: 'plan', title: 'Demo mission', steps: ['Open Music', 'Play lo-fi'] });
  const p2 = await runTool('update_plan', { index: 0, status: 'active' }, planCtx);
  assert.ok(p2.ok);
  assert.strictEqual(p2.output, 'ok');
  assert.deepStrictEqual(planEvents[1], { kind: 'plan:update', index: 0, status: 'active', note: undefined });
  const p3 = await runTool('update_plan', { index: 0, status: 'done', note: 'music started' }, planCtx);
  assert.ok(p3.ok);
  assert.deepStrictEqual(planEvents[2], { kind: 'plan:update', index: 0, status: 'done', note: 'music started' });
  console.log('plan tools: schema, dispatcher, and events ok');
  const r1 = await runTool('run_shell', { command: 'echo hi' }, ctx);
  console.log('run_shell:', JSON.stringify(r1));
  assert.ok(r1.ok && /hi/.test(r1.output));
  const r2 = await runTool('run_shell', { command: 'sudo rm -rf /' }, ctx);
  assert.ok(!r2.ok && r2.output.startsWith('NEEDS_CONFIRMATION'));
  const r3 = await runTool('get_context', {}, ctx);
  const clipboardAt = r3.output.indexOf('\nClipboard');
  const printableContext = clipboardAt >= 0 ? r3.output.slice(0, clipboardAt) + '\nClipboard: [redacted in selftest]' : r3.output;
  console.log('get_context:\n' + printableContext);
  assert.ok(r3.ok);
  const r4 = await runTool('nope', {}, ctx);
  assert.ok(!r4.ok);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const t0 = Date.now();
  const r5 = await runTool('run_shell', { command: 'sleep 20' }, Object.assign({}, ctx, { signal: ac.signal }));
  assert.ok(!r5.ok && Date.now() - t0 < 3000, 'abort should kill sleep');
  console.log('abort:', r5.output.split('\n')[0]);
  if (fails) { console.log(`FAIL (${fails} danger mismatches)`); process.exit(1); }
  console.log('ALL OK');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
