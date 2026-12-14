/**
 * Проверка обновлений через GitHub Releases API.
 *
 * Распакованное расширение Chrome не обновляется само (MV3 без self-hosted
 * update_url), поэтому расширение сравнивает свою версию с последним релизом
 * репозитория и показывает плашку с кнопкой «Обновить» — переход на страницу
 * релиза, где лежат архивы. Обновление ручной: скачать zip → распаковать
 * поверх папки расширения → перезагрузить расширение.
 *
 * Результат кэшируется на сутки (и «нет обновления», и «есть»): GitHub API
 * без токена лимитирован (60/час на IP), а проверять каждый раз лишнее.
 */

import { toast } from './toast.js';

const REPO = 'youngishcord/chrome_panels';
export const REPO_URL = `https://github.com/${REPO}`;
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const CACHE_KEY = 'sm:update-check';
const CHECK_TTL_MS = 24 * 60 * 60_000; // сутки

/** 'v1.2.3' → '1.2.3'; не-тег вида v* — null. */
export function parseTag(tag) {
  if (typeof tag !== 'string' || !tag.startsWith('v')) return null;
  const v = tag.slice(1).trim();
  return /^\d+(\.\d+)*$/.test(v) ? v : null;
}

/** semver-сравнение по частям: true, если a строго новее b. */
export function isNewer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

function installedVersion() {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return '0.0.0';
  }
}

async function readCache() {
  try {
    const stored = await chrome.storage.local.get(CACHE_KEY);
    return stored[CACHE_KEY] || null;
  } catch {
    return null;
  }
}

async function writeCache(entry) {
  try {
    await chrome.storage.local.set({ [CACHE_KEY]: { ...entry, ts: Date.now() } });
  } catch { /* кэш — не критично */ }
}

let shownThisSession = false; // одна плашка за сессию вкладки

/** Алиас для отладки/консоли: __sm.updates.check({ force: true }). */
export const check = checkForUpdate;

/**
 * Проверить обновления. Возвращает { available, version, url } | null.
 * force: true — игнорировать кэш (кнопка «Проверить обновления»/отладка).
 * silent: true — не показывать тост (вызывающий сам отрисует результат).
 * Ошибки сети/GitHub — тихие (console.debug), тостов об ошибках нет.
 */
export async function checkForUpdate({ force = false, silent = false } = {}) {
  const current = installedVersion();

  let available = false;
  let version = null;
  let url = '';
  let useCache = false;

  if (!force) {
    const cached = await readCache();
    if (cached && Date.now() - cached.ts < CHECK_TTL_MS) {
      version = cached.version || null;
      url = cached.url || '';
      // свежий кэш — GitHub не дёргаем; актуальность перепроверяем по текущей
      // версии (кэш мог остаться от времени до обновления расширения)
      available = Boolean(version && url && isNewer(version, current));
      useCache = true;
    }
  }

  if (!useCache) {
    try {
      const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error(`GitHub ${res.status}`);
      const release = await res.json();
      version = parseTag(release?.tag_name);
      url = release?.html_url || '';
      available = Boolean(version && url && isNewer(version, current));
      await writeCache(available ? { version, url } : { version: null, url: '' });
    } catch (err) {
      console.debug('[start-menu] проверка обновлений не удалась', err);
      return null; // сетевая ошибка не кэшируется — повтор при следующем открытии
    }
  }

  if (available && !shownThisSession && !silent) {
    shownThisSession = true;
    toast(
      `Доступна версия ${version} — скачайте архив из релиза и распакуйте поверх папки расширения`,
      {
        timeout: 0,
        action: {
          label: 'Обновить',
          onClick: () => { try { chrome.tabs.create({ url }); } catch { /* ignore */ } },
        },
      },
    );
  }

  return available ? { available, version, url } : null;
}