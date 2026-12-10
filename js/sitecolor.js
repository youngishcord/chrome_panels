/**
 * Цвет плитки сайта — из реальной фавиконки.
 *
 * Скачиваем иконку (host_permissions в манифесте снимают CORS, canvas не
 * «tainted»), читаем пиксели и находим доминирующий цвет:
 *  - значок тёмный (GitHub, X)      -> плитка белая;
 *  - значок светлый                 -> плитка тёмная;
 *  - значок цветной (YouTube — красный) -> плитка в том же оттенке,
 *    но с контрастной светлотой (яркая плитка под тёмным значком и наоборот).
 *
 * Результат детерминирован для домена и кэшируется в localStorage
 * (sm:sitecolors) — повторных сетевых запросов нет. Если цвет не удалось
 * извлечь, плитка остаётся на градиенте оттенка домена (domainHue).
 */

import { safeHost } from './thumbs.js';

const LS_KEY = 'sm:sitecolors';

const cache = loadCache();          // host -> accent | null (persist)
const mem = new Map(Object.entries(cache)); // то же в памяти
const pending = new Map();          // host -> колбэки ожидания

function loadCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function persist(host, accent) {
  cache[host] = accent;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(cache));
  } catch { /* квота/приватный режим — не критично */ }
}

/** Already-known accent for url: accent object, null (не нашли/failed) or undefined (ещё не считали). */
export function accentFor(url) {
  return mem.get(safeHost(url));
}

/**
 * Ручной цвет плитки (#rrggbb из input[type=color]): фон — сам цвет,
 * текст — по яркости фона (тёмный фон -> белый текст и наоборот).
 */
export function manualAccent(color) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color || ''));
  if (!m) return null;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return { bg: m[0].toLowerCase(), ink: l > 0.55 ? '#111827' : '#ffffff' };
}

/**
 * Гарантированно отдаёт accent для url (если цвет удалось извлечь) и
 * вызывает cb(accent | null) — сразу из кэша или после анализа.
 */
export function ensureAccent(url, cb) {
  const host = safeHost(url);
  if (mem.has(host)) {
    const accent = mem.get(host);
    if (accent) cb(accent);
    return;
  }
  const list = pending.get(host) || [];
  list.push(cb);
  pending.set(host, list);
  if (list.length > 1) return; // уже считаем
  analyzeHost(host).then((accent) => {
    mem.set(host, accent);
    persist(host, accent);
    for (const fn of pending.get(host) || []) fn(accent);
    pending.delete(host);
  });
}

const CHAIN = [
  (host) => `https://icons.duckduckgo.com/ip3/${host}.ico`,
  (host) => `https://s2.google.com/s2/favicons?sz=128&domain=${host}`,
];

async function analyzeHost(host) {
  for (const makeUrl of CHAIN) {
    try {
      const res = await fetch(makeUrl(host));
      if (!res.ok) continue;
      const accent = await analyzeBlob(await res.blob());
      if (accent) return accent;
    } catch { /* пробуем следующий источник */ }
  }
  return null;
}

async function analyzeBlob(blob) {
  const bmp = await createImageBitmap(blob);
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, size, size);
  bmp.close?.();
  const { data } = ctx.getImageData(0, 0, size, size);

  let chromaCount = 0;
  let achromaCount = 0;
  let hX = 0; // круговое среднее оттенка, взвешенное по насыщенности
  let hY = 0;
  let chromaL = 0;
  let chromaS = 0;
  let achromaL = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue; // прозрачные — пропускаем
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s >= 0.25) {
      chromaCount += 1;
      const rad = (h * Math.PI) / 180;
      hX += Math.cos(rad) * s;
      hY += Math.sin(rad) * s;
      chromaL += l;
      chromaS += s;
    } else {
      achromaCount += 1;
      achromaL += l;
    }
  }

  const total = chromaCount + achromaCount;
  if (!total) return null; // пустая иконка

  if (chromaCount / total < 0.2) {
    // Почти чёрно-белая иконка (GitHub, X, …): фон — контраст к значку.
    const l = achromaL / achromaCount;
    return l < 0.5
      ? { bg: '#ffffff', ink: '#111827' }  // тёмный значок -> белая плитка
      : { bg: '#1f2937', ink: '#ffffff' }; // светлый значок -> тёмная плитка
  }

  // Цветная иконка: тот же оттенок, но светлота — в контраст к среднему цвету.
  const hue = Math.round((((Math.atan2(hY, hX) * 180) / Math.PI) + 360) % 360);
  const l = chromaL / chromaCount;
  const s = Math.round(Math.min(65, Math.max(45, (chromaS / chromaCount) * 100 + 10)));
  return l > 0.55
    ? { bg: `hsl(${hue} ${s}% 30%)`, ink: '#ffffff' } // светлый значок -> тёмная плитка
    : { bg: `hsl(${hue} ${s}% 82%)`, ink: '#111827' }; // тёмный/средний значок -> светлая плитка
}

/** sRGB (0..255) -> [h (0..360), s (0..1), l (0..1)]. */
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}