/**
 * Service worker.
 *
 * 1) Контекстное меню «Добавить в Start Menu»: правый клик на странице/ссылке
 *    кладёт заявку в chrome.storage.local (sm:pending-add) и фокусирует
 *    стартовую вкладку — там app.js покажет выбор панели.
 *
 * 2) Режим «одна вкладка» (флаг sm:flags.singleTab): старейшая стартовая
 *    вкладка — хранитель; все новые дубликаты закрываются, фокус переводится
 *    на хранителя. Контроль в worker'е надёжнее page-script'а: он ловит и
 *    мгновенные серии Ctrl+T, и пререндеренные вкладки, и случаи, когда
 *    скрипт страницы ещё не работал.
 */

const PENDING_KEY = 'sm:pending-add';
const FLAGS_KEY = 'sm:flags'; // должно совпадать с js/singletab.js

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
    await notifyTab(target.id);
  } else {
    const created = await chrome.tabs.create({ url: newtabUrl() });
    // страница прочитает заявку при загрузке сама; сообщение — страховка
    await notifyTab(created.id);
  }
});

/**
 * Явное уведомление вкладки «есть заявка на добавление» — сверх storage-события,
 * которое иногда не доходит. Повторяем: страница могла ещё не подписаться
 * (свежая загрузка) — «Receiving end does not exist» не фатально.
 */
async function notifyTab(tabId) {
  for (let i = 0; i < 6; i++) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'sm-pending-add' });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 350));
    }
  }
}

/* ------------------------------------------- режим «одна вкладка» */

/* Стартовая вкладка: при срабатывании chrome_url_overrides Chrome в части
 * версий оставляет tab.url равным 'chrome://newtab/', хотя отображается
 * страница расширения — поэтому считаем стартовой и страницу расширения,
 * и internal-URL. Из-за этого url-фильтр tabs.query не годится: берём все
 * вкладки и фильтруем вручную. */
const NEWTAB_INTERNAL = 'chrome://newtab/';

function isStartTab(t) {
  return Boolean(t) && t.id >= 0
    && (t.url === newtabUrl() || t.url === NEWTAB_INTERNAL || t.url === NEWTAB_INTERNAL.slice(0, -1));
}

async function listStartTabs() {
  const all = await chrome.tabs.query({});
  return all.filter(isStartTab);
}

/* Флаг публикует страница (publishFlags в js/singletab.js) в local (мгновенно)
 * и sync (резерв). Кэш обновляется через storage.onChanged сразу при переключении
 * настройки; TTL — страховка от перезапуска worker'а между записями. */
let flagCache = null;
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
  flagCache = value;
  flagCacheAt = Date.now();
  return value;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[FLAGS_KEY]) {
    flagCache = Boolean(changes[FLAGS_KEY].newValue?.singleTab);
    flagCacheAt = Date.now();
  }
});

/* ----------------------------------------------- дедупликация вкладок */

const busy = new Set(); // не обрабатывать одну и ту же вкладку дважды

/**
 * Вызывается для каждой новой/загруженной стартовой вкладки. Хранителем
 * становится старейшая (самая маленькая по id) стартовая вкладка; остальные
 * закрываются, фокус переводится на хранителя (и на его окно).
 */
async function enforceSingleTab(tabId) {
  if (tabId === undefined || tabId < 0 || busy.has(tabId)) return;
  busy.add(tabId);
  try {
    if (!(await isSingleTabMode())) return;

    const open = await listStartTabs();
    const keeper = open
      .filter((t) => t.id < tabId)
      .sort((a, b) => a.id - b.id)[0];
    if (!keeper) return; // эта вкладка — самая старая, она и есть хранитель

    try {
      await chrome.tabs.update(keeper.id, { active: true });
      await chrome.windows.update(keeper.windowId, { focused: true });
    } catch { /* окно могло закрыться */ }
    await chrome.tabs.remove(tabId).catch(() => {});
  } catch (err) {
    console.warn('[start-menu sw] single-tab failed', err);
  } finally {
    busy.delete(tabId);
  }
}

// 1) В момент СОЗДАНИЯ — ловим Ctrl+T / «новая вкладка» до отрисования.
//    У Ctrl+T pendingUrl пустой или chrome://newtab/; пропускаем только
//    реальные ссылки («открыть в новой вкладке»).
chrome.tabs.onCreated.addListener((tab) => {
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
  if (!isStartTab(tab)) return;
  if (changeInfo.status === 'loading' || changeInfo.status === 'complete') {
    enforceSingleTab(tabId);
  }
});
