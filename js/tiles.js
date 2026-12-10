/**
 * Построение DOM плиток сайта.
 *
 * Плитка на главной сетке и плитка внутри подменю панели собираются одинаково
 * (логотип + подпись + кнопки действий) — чтобы два места не разъезжались.
 */

import * as store from './store.js';
import { el, uid, normalizeUrl, titleFromUrl } from './util.js';
import { getThumb, domainHue, safeHost } from './thumbs.js';
import { accentFor, ensureAccent, manualAccent } from './sitecolor.js';

/**
 * Окрашивает плитку: ручной цвет (item.color) приоритетнее; иначе — цвет
 * из фавиконки (сразу из кэша или после анализа); до результата действует
 * градиент оттенка домена (--hue).
 */
function bindTileAccent(tile, item) {
  const apply = (accent) => {
    tile.style.setProperty('--tile-bg', accent.bg);
    tile.style.setProperty('--tile-ink', accent.ink);
  };
  if (item.color) {
    const accent = manualAccent(item.color);
    if (accent) apply(accent);
    return;
  }
  tile.style.setProperty('--hue', domainHue(item.url));
  const accent = accentFor(item.url);
  if (accent) apply(accent);
  else ensureAccent(item.url, (a) => { if (a) apply(a); });
}

/**
 * Логотип плитки: <img> из кэша иконок + цветная буква-подложка.
 * @param {object} item плитка сайта
 * @param {boolean} [mini] компактный вариант для превью на карточке панели
 */
export function logoNode(item, mini = false) {
  const wrap = el('span', { class: mini ? 'logo-wrap mini' : 'logo-wrap' });
  // <img> переиспользуется между рендерами — иконки не моргают при перетаскивании
  const img = getThumb(item.id, item.url, store.getState().settings.thumbs);
  const fallback = el('span', {
    class: 'logo-fallback',
    style: `--hue:${domainHue(item.url)}`,
  }, safeHost(item.url).slice(0, 1).toUpperCase());
  wrap.append(img, fallback);
  return wrap;
}

/**
 * Плитка сайта: <a> с логотипом, подписью и кнопками действий.
 * @param {object} item
 * @param {HTMLElement[]} tools кнопки внутри .tile-tools
 * @param {object} [opts] — { className, dataset, style }
 */
export function siteTile(item, tools = [], opts = {}) {
  const tile = el('a', {
    class: opts.className ?? 'tile',
    href: item.url,
    title: `${item.title || ''} — ${item.url}`,
    dataset: opts.dataset ?? { itemId: item.id },
    style: opts.style ?? '',
  },
    logoNode(item),
    el('span', { class: 'label' },
      el('span', { class: 'label-title' }, item.title || safeHost(item.url))),
    el('span', { class: 'tile-tools' }, ...tools),
  );
  bindTileAccent(tile, item);
  return tile;
}

/** Первая ссылка из drag-события браузера (uri-list или plain text). */
export function urlFromTransfer(e) {
  return e.dataTransfer.getData('text/uri-list')?.split('\n')[0]
    || e.dataTransfer.getData('text/plain')
    || '';
}

/** Произвольная ссылка -> плитка сайта в формате state. */
export function createSiteFromUrl(url) {
  return { type: 'site', id: uid(), url: normalizeUrl(url), title: titleFromUrl(url) };
}
