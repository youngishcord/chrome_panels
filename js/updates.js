/**
 * Проверка обновлений через GitHub Releases API.
 *
 * Расширение сравнивает свою версию с последним релизом репозитория.
 * Обновление запускается кнопкой в настройках («Обновить до X.Y.Z»): она
 * открывает startmenu-update://update — зарегистрированный обработчик
 * (install-update-handler.ps1) запускает git-скрипт update.ps1 (checkout
 * тега последнего релиза). Ручной способ тоже есть: zip из релиза.
 *
 * АВТОМАТИЧЕСКАЯ УСТАНОВКА ВНУТРИ РАСШИРЕНИЯ (бывш. js/updater.js) УБРАНА
 * ИЗ СБОРКИ: Windows Defender детектит её как Trojan:Win32/Fauppod.A!cl и
 * карантинит файлы. Код сохранён в ветке git «auto-updater» (коммит 5c27a83).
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

export function installedVersion() {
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

/** Последний релиз репозитория (сырой ответ GitHub API) или null при ошибке. */
export async function latestRelease() {
  try {
    const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    return await res.json();
  } catch (err) {
    console.debug('[start-menu] releases/latest недоступны', err);
    return null;
  }
}

/** zip-архивы релиза: [{ name, url }] — для автоматической установки. */
function zipAssets(release) {
  return (Array.isArray(release?.assets) ? release.assets : [])
    .filter((a) => a && a.name && a.browser_download_url && a.name.toLowerCase().endsWith('.zip'))
    .map((a) => ({ name: a.name, url: a.browser_download_url }));
}

/**
 * Проверить обновления. Возвращает { available, version, url, assets } | null.
 * force: true — игнорировать кэш (кнопка «Проверить обновления»/отладка).
 * silent: true — не показывать тост (вызывающий сам отрисует результат).
 * Ошибки сети/GitHub — тихие (console.debug), тостов об ошибках нет.
 */
export async function checkForUpdate({ force = false, silent = false } = {}) {
  const current = installedVersion();

  let available = false;
  let version = null;
  let url = '';
  let assets = [];
  let useCache = false;

  if (!force) {
    const cached = await readCache();
    if (cached && Date.now() - cached.ts < CHECK_TTL_MS) {
      version = cached.version || null;
      url = cached.url || '';
      assets = Array.isArray(cached.assets) ? cached.assets : [];
      // свежий кэш — GitHub не дёргаем; актуальность перепроверяем по текущей
      // версии (кэш мог остаться от времени до обновления расширения)
      available = Boolean(version && url && isNewer(version, current));
      useCache = true;
    }
  }

  if (!useCache) {
    try {
      const release = await latestRelease();
      if (!release) return null; // сетевая ошибка не кэшируется
      version = parseTag(release.tag_name);
      url = release.html_url || '';
      assets = zipAssets(release);
      available = Boolean(version && url && isNewer(version, current));
      await writeCache(available ? { version, url, assets } : { version: null, url: '', assets: [] });
    } catch (err) {
      console.debug('[start-menu] проверка обновлений не удалась', err);
      return null; // сетевая ошибка не кэшируется — повтор при следующем открытии
    }
  }

  if (available && !shownThisSession && !silent) {
    shownThisSession = true;
    toast(
      `Доступна версия ${version} — скачайте её из релизов`,
      {
        timeout: 12000,
        action: {
          label: 'Релизы',
          onClick: () => window.open(url || REPO_URL + '/releases', '_blank'),
        },
      },
    );
  }

  return available ? { available, version, url, assets } : null;
}