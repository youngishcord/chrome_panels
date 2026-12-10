/**
 * Превью плитки = логотип сайта (фавикон, та же иконка, что во вкладке браузера).
 * Никаких скриншотов страниц.
 *
 * Логотипы берём из двух бесплатных публичных сервисов иконок (своего сервера
 * не нужно): сначала DuckDuckGo (отличное покрытие, отвечает быстро — иконки
 * появляются сразу при открытии вкладки; максимум 32 px), при ошибке/зависании
 * — Google s2 (запрашиваем sz=128 — чётче, но может быть медленным).
 * Если не сработал ни один — остаётся цветная буква-подложка
 * (цвет считается хэшем от домена, офлайн).
 *
 * Важно: при каждом рендере (перетаскивание, ресайз) <img> пересоздаётся. Чтобы
 * иконки не «пропадали» на время повторного запроса, запоминаем рабочий источник
 * для домена (кэш) и ставим таймаут: если источник висит дольше FALLBACK_MS,
 * сразу переключаемся на следующий, а не ждём медленную ошибку.
 *
 * provider: 'favicon' — цепочка выше; 'none' — никаких сетевых запросов,
 * только буква-подложка.
 */

import { normalizeUrl } from './util.js';

const DDG = (host) => `https://icons.duckduckgo.com/ip3/${host}.ico`;
const S2 = (url) => `https://s2.google.com/s2/favicons?sz=128&domain_url=${encodeURIComponent(normalizeUrl(url))}`;

const FALLBACK_MS = 1500; // сколько ждём текущий источник, прежде чем уйти на следующий
const resolved = new Map(); // host -> уже проверенный рабочий URL иконки

export function faviconUrl(url) {
  return S2(url);
}

/** Стабильный «фирменный» оттенок домена для подложки плитки. */
export function domainHue(url) {
  const host = safeHost(url);
  let h = 0;
  for (let i = 0; i < host.length; i++) h = (h * 31 + host.charCodeAt(i)) & 0xffffffff;
  return Math.abs(h) % 360;
}

export function safeHost(url) {
  try {
    return new URL(normalizeUrl(url)).hostname.replace(/^www\./, '');
  } catch {
    return String(url || '').slice(0, 40) || 'site';
  }
}

/**
 * Вешает на <img> логотип сайта. Возвращает отменяющую функцию.
 * @param {HTMLImageElement} img
 * @param {string} url
 * @param {'favicon'|'none'} provider
 */
export function attachThumbnail(img, url, provider) {
  let timer = null;
  const stop = () => { clearTimeout(timer); img.onerror = null; img.onload = null; };

  if (provider === 'none' || !safeHost(url).includes('.')) {
    img.removeAttribute('src');
    img.dataset.state = 'none';
    return stop;
  }

  const host = safeHost(url);
  // если для домена уже есть рабочий источник — берём его сразу (кэш между рендерами)
  // DuckDuckGo первым — быстрый; Google (128px, чётче) — запасной при ошибке/зависании
  const chain = resolved.has(host)
    ? [resolved.get(host)]
    : [DDG(host), S2(url)];
  let i = 0;

  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(useNext, FALLBACK_MS);
  };
  function useNext() {
    i += 1;
    if (i < chain.length) { img.src = chain[i]; arm(); }
    else { stop(); img.removeAttribute('src'); img.dataset.state = 'none'; }
  }

  img.onload = () => {
    clearTimeout(timer);
    resolved.set(host, img.src); // запомнили рабочий источник для будущих рендеров
    img.dataset.state = 'icon';
  };
  img.onerror = useNext;

  img.dataset.state = 'loading';
  img.src = chain[0];
  arm();

  return stop;
}
