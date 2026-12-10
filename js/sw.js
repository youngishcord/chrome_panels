/**
 * Service worker.
 *
 * 1) Контекстное меню «Добавить в Start Menu»: правый клик на странице/ссылке
 *    кладёт заявку в chrome.storage.local (sm:pending-add) и фокусирует
 *    стартовую вкладку — там app.js покажет выбор панели.
 *
 * 2) Режим «одна вкладка» (sm:flags.singleTab): как только Chrome начинает
 *    загружать ещё одну стартовую страницу, а такая уже открыта —
 *    переключаемся на существующую и закрываем дубликат. Контроль в worker'е
 *    надёжнее page-script'а: он ловит и мгновенные серии Ctrl+T, и
 *    пререндеренные вкладки, и случаи, когда скрипт страницы ещё не работал.
 */

const PENDING_KEY = 'sm:pending-add';
const FLAGS_KEY = 'sm:flags';

// Временная диагностика режима «одна вкладка»: видна в консоли service worker
// (chrome://extensions → «Service worker»). Удалим, когда найдём причину.
const swLog = (...args) => console.log('[sm-sw]', ...args);

const newtabUrl = () => chrome.runtime.getURL('newtab.html');

/* ------------------------------------------------- контекстное меню */

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'sm-add',
      title: 'Добавить в Start Menu',
      contexts: ['page', 'link'],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = info.linkUrl || info.pageUrl || tab?.url;
  if (!url || !/^https?:/i.test(url)) return; // chrome:// и прочие не добавляем

  await chrome.storage.local.set({
    [PENDING_KEY]: {
      url,
      title: info.linkUrl ? undefined : (tab?.title || '').slice(0, 40) || undefined,
      ts: Date.now(),
    },
  });

  const open = await listStartTabs();
  const target = open.find((t) => tab && t.windowId === tab.windowId) || open[0];
  if (target) {
    if (tab && target.windowId !== tab.windowId) {
      chrome.windows.update(target.windowId, { focused: true }).catch(() => {});
    }
    await chrome.tabs.update(target.id, { active: true });
  } else {
    await chrome.tabs.create({ url: newtabUrl() });
  }
});

/* ------------------------------------------- режим «одна вкладка» */

// Флаг публикует страница (publishFlags в js/singletab.js); значение FLAGS_KEY
// (вверху файла) должно совпадать — worker не может импортировать модули страницы.

let flagCache = null; // последнее известное значение флага
let flagCacheAt = 0;
const FLAG_CACHE_TTL_MS = 2000;

async function readSingleTabFlag() {
  try {
    const local = await chrome.storage.local.get(FLAGS_KEY);
    if (local[FLAGS_KEY] !== undefined) return Boolean(local[FLAGS_KEY].singleTab);
    const sync = await chrome.storage.sync.get(FLAGS_KEY);
    return Boolean(sync[FLAGS_KEY]?.singleTab);
  } catch {
    return false;
  }
}

async function isSingleTabMode() {
  if (flagCache !== null && Date.now() - flagCacheAt < FLAG_CACHE_TTL_MS) return flagCache;
  const value = await readSingleTabFlag();
  swLog('флаг singleTab прочитан из storage:', value);
  flagCache = value;
  flagCacheAt = Date.now();
  return value;
}

// Кэш обновляется сразу при изменении флага — включение настройки
// вступает в силу мгновенно, без ожидания TTL.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[FLAGS_KEY]) {
    flagCache = Boolean(changes[FLAGS_KEY].newValue?.singleTab);
    flagCacheAt = Date.now();
    swLog('флаг изменён:', flagCache);
  }
});

const busy = new Set(); // не обрабатывать одну и ту же вкладку дважды

/**
 * Стартовая вкладка Start Menu. ВАЖНО: при срабатывании chrome_url_overrides
 * Chrome в некоторых версиях оставляет tab.url равным 'chrome://newtab/',
 * хотя отображается страница расширения. Поэтому считаем стартовой вкладку
 * и по URL расширения, и по chrome://newtab.
 */
const NEWTAB_INTERNAL = 'chrome://newtab/';

function isStartTab(t) {
  return t && t.id >= 0
    && (t.url === newtabUrl() || t.url === NEWTAB_INTERNAL || t.url === NEWTAB_INTERNAL.slice(0, -1));
}

async function listStartTabs() {
  const all = await chrome.tabs.query({});
  return all.filter(isStartTab);
}

/**
 * Хранителем становится старейшая (самая маленькая по id) стартовая вкладка;
 * все остальные закрываются, фокус переводится на хранителя.
 * Вызывается для КАЖДОЙ новой/загруженной стартовой вкладки.
 */
async function enforceSingleTab(tabId) {
  if (tabId === undefined || tabId < 0 || busy.has(tabId)) return;
  busy.add(tabId);
  try {
    if (!(await isSingleTabMode())) { swLog('режим выключен — пропускаю', tabId); return; }

    const open = await listStartTabs();
    swLog('enforceSingleTab', tabId, ': открыто стартовых вкладок =', open.length,
      'id:', open.map((t) => t.id).join(','));
    const keeper = open
      .filter((t) => t.id < tabId)
      .sort((a, b) => a.id - b.id)[0];
    if (!keeper) { swLog('хранителя нет — эта вкладка старейшая'); return; } // эта вкладка — самая старая, она и есть хранитель

    try {
      await chrome.tabs.update(keeper.id, { active: true });
      await chrome.windows.update(keeper.windowId, { focused: true });
    } catch { /* окно могло закрыться */ }
    swLog('закрываю дубликат', tabId, '→ хранитель', keeper.id);
    await chrome.tabs.remove(tabId).catch(() => {});
  } catch (err) {
    console.warn('[sm-sw] single-tab failed', err);
  } finally {
    busy.delete(tabId);
  }
}

// 1) В момент СОЗДАНИЯ — ловим Ctrl+T / «новая вкладка» до отрисования.
//    У Ctrl+T pendingUrl — пустой или chrome://newtab/ (внутренняя страница,
//    на которую extension override подменяет наш newtab.html). Пропускаем
//    только реальные ссылки («открыть в новой вкладке»).
chrome.tabs.onCreated.addListener((tab) => {
  swLog('onCreated', tab?.id, 'pendingUrl:', tab?.pendingUrl || '(пусто)');
  if (!tab || tab.id === undefined || tab.id < 0) return; // виртуальные/пререндер
  const pending = tab.pendingUrl || '';
  const isNewTabPage = !pending
    || pending === newtabUrl()
    || /^chrome:\/\/newtab\/?$/.test(pending);
  if (!isNewTabPage) return;
  enforceSingleTab(tab.id);
});

// 2) При загрузке — запасной путь: восстановление сессии при старте,
//    пререндер, вкладки, у которых url стал известен позже создания.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  swLog('onUpdated', tabId, changeInfo.status, tab.url);
  if (!isStartTab(tab)) return;
  if (changeInfo.status === 'loading' || changeInfo.status === 'complete') {
    enforceSingleTab(tabId);
  }
});

swLog('worker активен, слушатели зарегистрированы');
