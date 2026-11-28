#!/usr/bin/env node
'use strict';
// Generates Juno's app icon and menu-bar template icons with no dependencies.
// Usage: node scripts/make-icons.js   (writes into assets/)

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'assets');
fs.mkdirSync(OUT, { recursive: true });

// ---------- PNG encoder ----------
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w * 4; x++) raw[y * (w * 4 + 1) + 1 + x] = rgba[y * w * 4 + x];
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

// ---------- voice bars glyph (shared) ----------
// Five rounded vertical bars, centred. Returns coverage 0..1 at (x, y) in a unit box [-1, 1].
const BARS = [0.34, 0.62, 1.0, 0.62, 0.34];
function barsCoverage(ux, uy, barW, gap, maxH) {
  const n = BARS.length;
  const total = n * barW + (n - 1) * gap;
  let best = 1e9;
  for (let k = 0; k < n; k++) {
    const cx = -total / 2 + barW / 2 + k * (barW + gap);
    const hh = (BARS[k] * maxH) / 2 - barW / 2; // half-length of the straight part
    // capsule SDF
    const dx = Math.abs(ux - cx);
    const dy = Math.max(Math.abs(uy) - Math.max(hh, 0), 0);
    const d = Math.hypot(dx, dy) - barW / 2;
    if (d < best) best = d;
  }
  return best;
}

// ---------- app icon: flat graphite squircle + white voice bars ----------
function appIcon(S) {
  const buf = new Uint8Array(S * S * 4);
  const c = S / 2;
  const half = S * 0.41; // macOS icon grid margin
  const n = 5;
  const BODY = [44, 44, 46]; // #2C2C2E graphite
  const SS = 3; // supersampling per axis
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let accIn = 0, accBar = 0, accRim = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
        const nx = (px - c) / half, ny = (py - c) / half;
        const e = Math.pow(Math.pow(Math.abs(nx), n) + Math.pow(Math.abs(ny), n), 1 / n);
        if (e <= 1) {
          accIn++;
          if (e > 1 - 2.2 / half * (S / 1024) - 1 / half) accRim++;
          const d = barsCoverage(nx, ny, 0.13, 0.09, 0.86);
          if (d <= 0) accBar++;
        }
      }
      const N = SS * SS;
      const inside = accIn / N, bar = accBar / N, rim = accRim / N;
      // soft contact shadow below the tile
      const sx2 = (x + 0.5 - c) / half, sy2 = (y + 0.5 - c - S * 0.012) / half;
      const sd = Math.pow(Math.pow(Math.abs(sx2), n) + Math.pow(Math.abs(sy2), n), 1 / n);
      const shadow = (1 - smooth(0.94, 1.08, sd)) * 0.35;
      let r = BODY[0], g = BODY[1], b = BODY[2];
      // inner hairline (macOS tiles have a faint light rim)
      const rimA = inside > 0 ? (rim / Math.max(inside, 1e-6)) * 0.10 : 0;
      r += (255 - r) * rimA; g += (255 - g) * rimA; b += (255 - b) * rimA;
      const barA = inside > 0 ? bar / inside : 0;
      r += (245 - r) * barA; g += (245 - g) * barA; b += (247 - b) * barA;
      const a = inside + (1 - inside) * shadow;
      const i = (y * S + x) * 4;
      if (a > 0) {
        const k = inside / a;
        buf[i] = Math.round(r * k); buf[i + 1] = Math.round(g * k); buf[i + 2] = Math.round(b * k);
      }
      buf[i + 3] = Math.round(a * 255);
    }
  }
  return png(S, S, buf);
}

// ---------- tray template (black + alpha): the same voice bars ----------
function trayIcon(S) {
  const buf = new Uint8Array(S * S * 4);
  const c = S / 2;
  const SS = 4;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let acc = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const ux = (x + (sx + 0.5) / SS - c) / (S / 2);
        const uy = (y + (sy + 0.5) / SS - c) / (S / 2);
        if (barsCoverage(ux, uy, 0.17, 0.12, 1.6) <= 0) acc++;
      }
      const i = (y * S + x) * 4;
      buf[i + 3] = Math.round((acc / (SS * SS)) * 255);
    }
  }
  return png(S, S, buf);
}

const files = {
  'icon.png': appIcon(1024),
  'icon-256.png': appIcon(256),
  'trayTemplate.png': trayIcon(18),
  'trayTemplate@2x.png': trayIcon(36),
};
for (const [name, data] of Object.entries(files)) {
  fs.writeFileSync(path.join(OUT, name), data);
  console.log(`wrote assets/${name} (${data.length} bytes)`);
}
