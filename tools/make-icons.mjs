/**
 * Генератор PNG-иконок расширения без внешних зависимостей.
 * Запуск: node tools/make-icons.mjs
 */

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');

/* ------------------------------------------------------------ PNG writer */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------- drawing */

// палитра — как в CSS-прежете «dusk» + акцент
const CORNER = 0.22;

function roundedAlpha(x, y, x0, y0, w, h, r) {
  if (x < x0 || y < y0 || x > x0 + w || y > y0 + h) return 0;
  const dx = Math.max(x0 + r - x, x - (x0 + w - r), 0);
  const dy = Math.max(y0 + r - y, y - (y0 + h - r), 0);
  const d = Math.hypot(dx, dy);
  if (d <= r - 1) return 1;
  if (d >= r + 1) return 0;
  return r + 1 - d; // сглаживание края
}

function lerp(a, b, t) { return a + (b - a) * t; }

function mix(c1, c2, t) {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const top = [43, 58, 103];     // #2b3a67
  const mid = [15, 23, 42];      // #0f172a
  const bot = [6, 10, 20];       // #060a14
  const accent = [124, 92, 255]; // #7c5cff

  const pad = Math.round(size * 0.18);
  const tile = Math.round((size - pad * 3) / 2);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const rad = size * CORNER;
      const a = roundedAlpha(x, y, 0, 0, size, size, rad);
      if (a <= 0) continue;

      const t = y / size;
      let [r, g, b] = t < 0.55
        ? mix(top, mid, t / 0.55)
        : mix(mid, bot, (t - 0.55) / 0.45);

      // мягкое свечение в левом верхнем углу
      const glow = Math.max(0, 1 - Math.hypot(x - size * 0.2, y) / (size * 0.7));
      r += glow * 26; g += glow * 30; b += glow * 46;

      // сетка 2x2 — «панели»
      const cell = roundedAlpha(x, y,
        x < size / 2 ? pad : pad * 2 + tile,
        y < size / 2 ? pad : pad * 2 + tile,
        tile, tile, Math.max(2, tile * 0.18));
      if (cell > 0) {
        const [ar, ag, ab] = accent;
        const k = cell * 0.92;
        r = lerp(r, ar, k); g = lerp(g, ag, k); b = lerp(b, ab, k);
        buf[i + 3] = Math.round(255 * a);
      } else {
        buf[i + 3] = Math.round(255 * a);
      }

      buf[i] = Math.min(255, Math.round(r));
      buf[i + 1] = Math.min(255, Math.round(g));
      buf[i + 2] = Math.min(255, Math.round(b));
    }
  }
  return encodePng(size, buf);
}

mkdirSync(OUT, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const file = join(OUT, `icon${size}.png`);
  writeFileSync(file, drawIcon(size));
  console.log('→', file);
}
