/**
 * Режим «держать ровно одну вкладку Start Menu».
 *
 * Всю дедупликацию делает service worker (sw.js): он ловит создание новых
 * вкладок и закрывает дубликаты на месте, переводя фокус на старейшую
 * стартовую вкладку-хранителя. Страница делает только два дела:
 *   publishFlags()        — публикует флаг для worker'а при загрузке/изменении;
 *   enforceSingleTabNow() — схлопывает уже открытые дубликаты, когда настройка
 *                           только что включена (worker новых событий не ловит).
 */

import * as store from './store.js';

export const FLAGS_KEY = 'sm:flags'; // должно совпадать со sw.js

/** Публикует флаг singleTab для worker'а (local — мгновенно, sync — резерв). */
export function publishFlags() {
  const flags = { singleTab: Boolean(store.getState().settings.singleTab) };
  try { chrome.storage.local.set({ [FLAGS_KEY]: flags }); } catch { /* не критично */ }
  try { chrome.storage.sync.set({ [FLAGS_KEY]: flags }); } catch { /* не критично */ }
}

/**
 * Немедленно схлопнуть дубликаты: хранителем становится старейшая стартовая
 * вкладка, остальные закрываются, фокус — на хранителя.
 */
export async function enforceSingleTabNow() {
  try {
    // при override Chrome может оставлять tab.url = 'chrome://newtab/' —
    // считаем стартовой и страницу расширения, и internal-URL (как в sw.js)
    const all = await chrome.tabs.query({});
    const target = chrome.runtime.getURL('newtab.html');
    const open = all.filter((t) => t.id >= 0
      && (t.url === target || t.url === 'chrome://newtab/' || t.url === 'chrome://newtab'));
    if (open.length < 2) return;
    const keeper = open.sort((a, b) => a.id - b.id)[0];
    await chrome.tabs.update(keeper.id, { active: true });
    for (const t of open) {
      if (t.id !== keeper.id) await chrome.tabs.remove(t.id).catch(() => {});
    }
  } catch { /* не критично */ }
}
