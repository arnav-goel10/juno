let audioCtx = null;

function ctx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

function tone({ freq, endFreq = 0, dur = 0.08, gain = 0.045, type = 'sine', delay = 0, attack = 0.008 }) {
  const ac = ctx();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq && endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + dur);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(Math.min(0.07, gain), t0 + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp);
  amp.connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
  osc.onended = () => {
    try { osc.disconnect(); amp.disconnect(); } catch { }
  };
}

export function listenOn() {
  tone({ freq: 660, endFreq: 990, dur: 0.09, gain: 0.048, attack: 0.01 });
}

export function listenOff() {
  tone({ freq: 990, endFreq: 660, dur: 0.09, gain: 0.042, attack: 0.007 });
}

export function toolStart() {
  tone({ freq: 520, dur: 0.06, gain: 0.038, attack: 0.006 });
}

export function done() {
  const notes = [523.25, 659.25, 783.99];
  notes.forEach((freq, i) => {
    tone({ freq, dur: 0.4 - i * 0.035, gain: 0.022, delay: i * 0.045, attack: 0.014 });
  });
}

export function error() {
  tone({ freq: 220, dur: 0.12, gain: 0.052, attack: 0.006 });
}
