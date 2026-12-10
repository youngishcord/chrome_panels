/**
 * Режим «держать ровно одну вкладку Start Menu».
 *
 * Основной контроль живёт в sw.js (service worker ловит все новые вкладки).
 * Здесь — тот же алгоритм для страницы при загрузке: подстраховка для вкладок,
 * открытых до готовности worker'а.
 */

import * as store from './store.js';

export const FLAGS_KEY = 'sm:flags';

/** Публикует флаг singleTab в sync, чтобы sw.js знал режим. */
export function publishFlags() {
  try {
    chrome.storage.sync.set({
      [FLAGS_KEY]: { singleTab: Boolean(store.getState().settings.singleTab) },
    });
  } catch { /* не критично */ }
}

/** Если открыт дубликат стартовой вкладки — переключаемся на старейший и закрываем себя. */
export async function enforceSingleTab() {
  try {
    if (!store.getState().settings.singleTab) return;
    if (!chrome.tabs?.getCurrent || !chrome.runtime?.getURL) return;
    const mine = await chrome.tabs.getCurrent();
    if (!mine) return;
    const older = (await chrome.tabs.query({ url: chrome.runtime.getURL('newtab.html') }))
      .filter((t) => t.id !== mine.id && t.id < mine.id);
    if (!older.length) return;
    const sameWindow = older.filter((t) => t.windowId === mine.windowId);
    const target = (sameWindow.length ? sameWindow : older).sort((a, b) => a.id - b.id)[0];
    await chrome.tabs.update(target.id, { active: true });
    await chrome.tabs.remove(mine.id);
  } catch (err) {
    console.warn('[start-menu] дедупликация вкладок не удалась', err);
  }
}
