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

  const open = await chrome.tabs.query({ url: newtabUrl() });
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

/* --------------------------------------- режим «одна вкладка» */

async function isSingleTabMode() {
  const flags = await chrome.storage.sync.get(FLAGS_KEY);
  return Boolean(flags[FLAGS_KEY]?.singleTab);
}

const inFlight = new Set(); // не запускать дедуп одной вкладки дважды

async function dedupe(tabId) {
  if (inFlight.has(tabId)) return;
  inFlight.add(tabId);
  try {
    if (!(await isSingleTabMode())) return;
    const mine = await chrome.tabs.get(tabId).catch(() => null);
    if (!mine || mine.id < 0) return; // <0 — виртуальные (пререндер) вкладки
    // закрываем СЕБЯ, только если есть старее нас — детерминированно,
    // без «оба дубликата закрыли друг друга» при быстрых Ctrl+T
    const older = (await chrome.tabs.query({ url: newtabUrl() }))
      .filter((t) => t.id !== tabId && t.id < tabId);
    if (!older.length) return;
    const sameWindow = older.filter((t) => t.windowId === mine.windowId);
    const target = (sameWindow.length ? sameWindow : older)
      .sort((a, b) => a.id - b.id)[0];
    await chrome.tabs.update(target.id, { active: true });
    await chrome.tabs.remove(tabId).catch(() => {});
  } catch (err) {
    console.warn('[start-menu sw] dedupe failed', err);
  } finally {
    inFlight.delete(tabId);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.url !== newtabUrl()) return;
  // ловим как можно раньше: loading уже значит, что вкладка реальна
  if (changeInfo.status === 'loading' || changeInfo.status === 'complete') {
    dedupe(tabId);
  }
});
