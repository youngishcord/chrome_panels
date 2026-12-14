/**
 * Хранилище конфига Start Menu.
 *
 * Синхронизация через Google Drive (appDataFolder) — работает без публикации
 * в Chrome Web Store. Конфиг лежит одним JSON-файлом 'start-menu.json' в
 * скрытой папке Drive, доступной только этому расширению (не видна пользователю,
 * не занимает место в его Диске).
 *
 * Схема:
 *   - локальный кэш: chrome.storage.local['sm:config'] — всегда актуальный
 *     конфиг, страница работает даже офлайн;
 *   - Drive: { schema, meta: { rev, updatedAt, writer, hash }, state } —
 *     версия для синхронизации между устройствами;
 *   - конфликты: last-write-wins по meta.updatedAt (как было на storage.sync);
 *   - авторизация: chrome.identity + oauth2 в манифесте (свой OAuth-клиент,
 *     тип «Расширение Chrome», ID приложения = стабильный ID расширения).
 *
 * Лимитов 100 КБ больше нет: чанки и MAX_ITEMS убраны, файл один.
 */

const SCHEMA = 1;
const CONFIG_KEY = 'sm:config'; // локальный кэш конфига
const DRIVE_FILE_NAME = 'start-menu.json';
const DRIVE_FILE_ID_KEY = 'sm:drive-file-id';
const DRIVE_ETAG_KEY = 'sm:drive-etag';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const POLL_INTERVAL_MS = 2 * 60_000; // опрос удалённой версии
const CLIENT_ID_PLACEHOLDER = 'REPLACE_ME.apps.googleusercontent.com';
const SAVE_DEBOUNCE = 600;

const encoder = new TextEncoder();
const byteLength = (str) => encoder.encode(str).length;

let state = null;
let deviceId = null;
let remoteStamp = 0; // updatedAt последней увиденной удалённой версии (в т.ч. нашей)
let lastPushedHash = null; // хэш последней отправленной версии — для подавления эха
let saveTimer = null;
let writeChain = Promise.resolve();
let pollTimer = null;
let pollInFlight = false;
let syncAvailable = null; // кэш доступности синка между опросами
let syncWarned = false; // не спамить тостами об ошибках
const listeners = new Set();
const errorListeners = new Set();

/* ------------------------------------------------------------ utils */

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function deviceIdOrNull() {
  const stored = await chrome.storage.local.get('sm:device-id');
  if (stored['sm:device-id']) return stored['sm:device-id'];
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ 'sm:device-id': id });
  return id;
}

/* ------------------------------------------------------------ state model */

export function defaultState() {
  const group = (name, urls) => ({
    id: crypto.randomUUID(),
    name,
    accent: null,
    items: urls.map(([title, url]) => ({
      type: 'site',
      id: crypto.randomUUID(),
      url,
      title,
    })),
  });
  return {
    schema: SCHEMA,
    settings: {
      theme: 'auto', // auto | light | dark
      showTitles: true,
      singleTab: false, // true: дубликаты старовой вкладки закрываются
      thumbs: 'favicon', // favicon (логотип) | none (без внешних запросов)
      background: {
        kind: 'preset', // preset | color | images
        preset: 'lilac',
        color: '#101418',
        images: [], // [{ id, kind: 'url', url } | { id, kind: 'local', localId }]
        current: 0, // индекс показываемой картинки
        auto: false, // автосмена в случайном порядке
        random: true, // true: случайная картинка; false: по очереди (следующая в списке)
        everyMin: 10, // интервал автосмены (минуты)
        dim: 0.45, // затемнение поверх картинки
      },
    },
    sites: [], // плоская сетка сайтов «без группы»
    groups: [],
  };
}

/**
 * Перевод старой модели фона (одиночные url/local) на список картинок.
 * Заодно чистит мусор в images и держит current в границах.
 */
function migrateBackground(bg) {
  if (bg.kind === 'url' && bg.url) {
    bg.images = [{ id: crypto.randomUUID(), kind: 'url', url: bg.url }];
    bg.kind = 'images';
  } else if (bg.kind === 'local' && bg.localId) {
    bg.images = [{ id: crypto.randomUUID(), kind: 'local', localId: bg.localId }];
    bg.kind = 'images';
  }
  if (bg.kind !== 'images') return;
  delete bg.url; delete bg.localId; // старые одиночные поля больше не нужны
  bg.images = (Array.isArray(bg.images) ? bg.images : [])
    .filter((im) => im && (im.localId || im.url))
    .map((im) => ({
      id: im.id || crypto.randomUUID(),
      kind: im.localId ? 'local' : 'url',
      url: im.localId ? '' : String(im.url || ''),
      localId: im.localId || null,
    }));
  bg.current = Math.min(Math.max(0, Number(bg.current) || 0), Math.max(0, bg.images.length - 1));
  bg.random = bg.random !== false; // по умолчанию — случайный порядок
}

/** Починка данных из старой/поврежденной версии: гарантируем все поля. */
function normalize(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const s = { ...base, ...raw, settings: { ...base.settings, ...raw.settings } };
  s.settings.background = { ...base.settings.background, ...(raw.settings?.background || {}) };
  migrateBackground(s.settings.background);
  if (s.settings.thumbs === 'auto') s.settings.thumbs = 'favicon'; // скриншоты упразднены
  const fixItem = (it) => ({
    ...it,
    id: it.id || crypto.randomUUID(),
    type: it.type === 'widget' ? 'widget' : 'site',
  });
  s.sites = (Array.isArray(raw.sites) ? raw.sites : []).map(fixItem);
  s.groups = (Array.isArray(raw.groups) ? raw.groups : []).map((g) => ({
    id: g.id || crypto.randomUUID(),
    name: typeof g.name === 'string' ? g.name : 'Без названия',
    accent: g.accent || null,
    pos: fixPos(g.pos),
    items: (Array.isArray(g.items) ? g.items : []).filter(Boolean).map(fixItem),
    merged: fixMerged(g.merged),
  }));
  // расстановка по ячейкам: у кого pos нет — докидываем в свободные ячейки
  // (матрица 6×5; константы должны совпадать с COLS/ROWS в grid.js)
  const taken = [];
  for (const it of [...s.sites, ...s.groups]) {
    it.pos = fixPos(it.pos);
    if (!it.pos) {
      let y = 0, x = 0;
      while (taken.some((t) => t.x === x && t.y === y)) { x += 1; if (x === 6) { x = 0; y += 1; } }
      it.pos = { x, y };
    }
    taken.push(it.pos);
  }
  s.schema = SCHEMA;
  return s;
}

function fixMerged(raw) {
  if (!Array.isArray(raw)) return undefined;
  const out = raw
    .filter((m) => m && typeof m === 'object')
    .map((m) => ({
      id: m.id || crypto.randomUUID(),
      name: m.name || 'Панель',
      accent: m.accent ?? null,
      pos: fixPos(m.pos),
      itemIds: Array.isArray(m.itemIds) ? m.itemIds.filter((x) => typeof x === 'string') : [],
    }));
  return out.length ? out : undefined;
}

function fixPos(pos) {
  if (!pos || !Number.isInteger(pos.x) || !Number.isInteger(pos.y)
    || pos.x < 0 || pos.y < 0 || pos.x >= 6 || pos.y >= 5) return null;
  return { x: pos.x, y: pos.y };
}

/* ------------------------------------------------------- auth (identity) */

function oauthConfigured() {
  try {
    const m = chrome.runtime.getManifest();
    const id = m.oauth2?.client_id;
    return Boolean(id) && id !== CLIENT_ID_PLACEHOLDER;
  } catch {
    return false;
  }
}

async function driveToken(interactive) {
  return new Promise((resolve, reject) => {
    try {
      chrome.identity.getAuthToken({ interactive }, (token) => {
        if (chrome.runtime.lastError || !token) {
          reject(new Error(chrome.runtime.lastError?.message || 'нет токена'));
        } else {
          resolve(token);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

/** Диагностика: какие scope реально выданы токену (видно в консоли F12). */
async function logTokenScopes() {
  try {
    const t = await driveToken(false);
    const info = await fetch(`https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${t}`).then((r) => r.json());
    console.log('[start-menu] scope токена:', info.scope || '(нет поля scope)');
  } catch (err) {
    console.warn('[start-menu] не удалось проверить scope токена', err);
  }
}

async function driveFetch(url, opts = {}, interactive = false) {
  const token = await driveToken(interactive);
  const res = await fetch(url, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    // протухший токен — сбросить кэш, дальше попробуем интерактивно
    await new Promise((resolve) => {
      try { chrome.identity.removeCachedAuthToken({ token }, () => resolve()); }
      catch { resolve(); }
    });
    throw new Error('auth-expired');
  }
  if (res.status === 304) return res; // не ошибка — pullDriveFile её обрабатывает
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 250); } catch { /* тело может быть недоступно */ }
    const err = new Error(`HTTP ${res.status}${detail ? ': ' + detail : ''}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

/* --------------------------------------------------------- Drive backend */

async function findDriveFile() {
  const cached = await chrome.storage.local.get(DRIVE_FILE_ID_KEY);
  if (cached[DRIVE_FILE_ID_KEY]) return cached[DRIVE_FILE_ID_KEY];
  const q = encodeURIComponent(`name = '${DRIVE_FILE_NAME}' and trashed = false`);
  const res = await driveFetch(`${DRIVE_API}/files?spaces=appDataFolder&q=${q}&fields=files(id)&pageSize=1`);
  if (!res.ok) throw new Error(`Drive list: HTTP ${res.status}`);
  const { files = [] } = await res.json();
  const id = files[0]?.id || null;
  if (id) await chrome.storage.local.set({ [DRIVE_FILE_ID_KEY]: id });
  return id;
}

async function createDriveFile() {
  // parents — массив строк (формат files.create); объект {id:...} Drive
  // не понимает и кладёт файл в корень, где у drive.appdata нет прав → 403
  const meta = { name: DRIVE_FILE_NAME, parents: ['appDataFolder'] };
  const res = await driveFetch(`${DRIVE_API}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(meta),
  }, true);
  if (!res.ok) throw new Error(`Drive create: HTTP ${res.status}`);
  const { id } = await res.json();
  await chrome.storage.local.set({ [DRIVE_FILE_ID_KEY]: id });
  return id;
}

async function pushDriveFile(fileId, json) {
  const url = `${DRIVE_UPLOAD}/files/${fileId}?uploadType=media`;
  const res = await driveFetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: json,
  }, true);
  if (!res.ok) throw new Error(`Drive push: HTTP ${res.status}`);
  const etag = res.headers.get('etag');
  if (etag) await chrome.storage.local.set({ [DRIVE_ETAG_KEY]: etag });
}

/**
 * Забрать удалённую версию. Возвращает { meta, state } | null (нет файла)
 * | 'not-modified' (304 по etag — экономим трафик).
 */
async function pullDriveFile(fileId) {
  const cached = await chrome.storage.local.get(DRIVE_ETAG_KEY);
  const headers = {};
  if (cached[DRIVE_ETAG_KEY]) headers['If-None-Match'] = cached[DRIVE_ETAG_KEY];
  const res = await driveFetch(`${DRIVE_API}/files/${fileId}?alt=media`, { headers });
  if (res.status === 304) return 'not-modified';
  if (!res.ok) throw new Error(`Drive pull: HTTP ${res.status}`);
  const doc = await res.json();
  const etag = res.headers.get('etag');
  if (etag) await chrome.storage.local.set({ [DRIVE_ETAG_KEY]: etag });
  // LEGACY-формат (до фикса обёртки): файл содержит голый state без
  // { meta, state }. Читаем его как state с пустой метой — иначе старый
  // файл выглядит «пустым» и затирается дефолтами нового устройства.
  if (doc && !doc.state && Array.isArray(doc.sites)) {
    return { meta: {}, state: doc, legacy: true };
  }
  return { meta: doc?.meta || {}, state: doc?.state };
}

/** Есть ли в state хоть что-то (плитки/панели) — для защиты от затирания. */
function stateHasContent(s) {
  return Boolean(s && ((s.sites || []).length || (s.groups || []).length));
}

/* ------------------------------------------------------ local cache I/O */

async function saveLocalCache(meta) {
  const json = JSON.stringify(state);
  await chrome.storage.local.set({
    [CONFIG_KEY]: { json, hash: meta.hash, updatedAt: meta.updatedAt, writer: meta.writer, rev: meta.rev },
  });
}

async function loadLocalCache() {
  const stored = await chrome.storage.local.get(CONFIG_KEY);
  const c = stored[CONFIG_KEY];
  if (!c || typeof c.json !== 'string') return null;
  try {
    return { state: normalize(JSON.parse(c.json)), meta: c, hash: c.hash };
  } catch (err) {
    console.error('[start-menu] повреждён локальный кэш конфига', err);
    return null;
  }
}

/* --------------------------------------------------------------- writes */

function buildMeta() {
  return {
    schema: SCHEMA,
    rev: (remoteStampMeta?.rev || 0) + 1,
    updatedAt: Date.now(),
    writer: deviceId,
  };
}

let remoteStampMeta = null; // meta последней известной удалённой версии

/**
 * Содержимое файла синхронизации: { schema, meta, state } — именно этот
 * вид ожидает pullDriveFile. Голый state пушить нельзя: другое устройство
 * не найдёт в файле ни meta, ни state и никогда не примет обновление.
 */
function docJson(meta) {
  return JSON.stringify({ schema: SCHEMA, meta, state });
}

/**
 * Отправить текущее локальное состояние на устройство-файл (наша версия
 * «новее»). Обновляет мету, локальный кэш и хэш подавления эха.
 */
async function pushCurrent(fileId) {
  const stateJson = JSON.stringify(state);
  const hash = await sha256(stateJson);
  const meta = buildMeta();
  meta.hash = hash;
  remoteStamp = Math.max(remoteStamp, meta.updatedAt);
  remoteStampMeta = meta;
  await pushDriveFile(fileId, docJson(meta));
  await saveLocalCache(meta);
  lastPushedHash = hash;
}

async function writeNow() {
  const json = JSON.stringify(state);
  const hash = await sha256(json);
  if (hash === lastPushedHash) return; // ничего не изменилось

  const nextMeta = buildMeta();
  nextMeta.hash = hash;
  remoteStamp = Math.max(remoteStamp, nextMeta.updatedAt);
  remoteStampMeta = nextMeta;

  // 1) локальный кэш — всегда, даже без синка
  await saveLocalCache(nextMeta);
  lastPushedHash = hash;

  // 2) Drive — best effort
  if (!oauthConfigured()) return;
  if (!syncAvailable) { syncAvailable = await tryEnableSync(); if (!syncAvailable) return; }
  try {
    let fileId = await findDriveFile();
    if (!fileId) fileId = await createDriveFile();
    await pushDriveFile(fileId, docJson(nextMeta));
    syncWarned = false;
  } catch (err) {
    if (err?.status === 403) await resetDriveCache();
    handleSyncError(err);
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // записи ставим в очередь, чтобы не перемешивать версии конфига
    writeChain = writeChain.then(writeNow).catch((err) => console.error('[start-menu] save', err));
  }, SAVE_DEBOUNCE);
}

/* ---------------------------------------------------------- sync polling */

function handleSyncError(err) {
  const msg = String(err?.message || err);
  console.error('[start-menu] sync error:', err);
  if (syncWarned) return;
  syncWarned = true;
  if (/auth-expired/.test(msg)) {
    emitError('Синхронизация: нужна повторная авторизация Google — нажмите на чип синхронизации.');
  } else if (/HTTP 403/.test(msg) && /not been used|disabled/i.test(msg)) {
    emitError('Google Drive API не включён в проекте OAuth-клиента. Включите его в Google Cloud Console.');
  } else if (/sufficient permissions/i.test(msg)) {
    emitError('Drive отклонил доступ (scope drive.appdata не выдан). Кликните по чипу ещё раз — откроется окно согласия с запросом scopes.');
  } else if (/HTTP 403/.test(msg)) {
    emitError('Drive отказал (403): ' + msg);
  } else {
    emitError('Синхронизация недоступна: ' + msg);
  }
}

/** Попробовать включить синк: silent-токен + начальная сверка с Drive. */
async function tryEnableSync() {
  if (!oauthConfigured()) { syncAvailable = false; return false; }
  try {
    await driveToken(false); // silent — без окна входа
  } catch {
    syncAvailable = false;
    return false;
  }
  syncAvailable = true;
  try {
    await bootstrapSync();
  } catch (err) {
    if (err?.status === 403) await resetDriveCache();
    handleSyncError(err);
  }
  return true;
}

/**
 * Начальная сверка: что новее — локальный кэш или Drive. Новее побеждает;
 * при ничьей/пустом Drive отправляем локальную версию.
 */
async function bootstrapSync() {
  let fileId = await findDriveFile();
  if (!fileId) {
    fileId = await createDriveFile();
    await pushCurrent(fileId);
    return;
  }
  const remote = await pullDriveFile(fileId);
  if (remote === 'not-modified') return; // удалённая версия та же, что мы уже видели

  const remoteMeta = remote?.meta || {};
  const remoteStampVal = remoteMeta.updatedAt || 0;
  // защита от затирания: если локальный конфиг пуст, а удалённый непустой —
  // принимаем удалённый (например, после переустановки расширения
  // chrome.storage.local чистый, а данные остались в Drive)
  const adopt = Boolean(remote.state) && (!stateHasContent(state)
    || (stateHasContent(remote.state) && remoteStampVal > remoteStamp));
  if (adopt) {
    // удалённая версия новее — принимаем её; хэш уже известен, чтобы
    // следующее writeNow не отправляло ту же версию обратно (эхо)
    state = normalize(remote.state);
    remoteStamp = remoteStampVal;
    remoteStampMeta = remoteMeta;
    lastPushedHash = remoteMeta.hash || null;
    await saveLocalCache(remoteMeta);
    notify();
  } else {
    // наша версия новее (или Drive пуст) — отправляем
    await pushCurrent(fileId);
  }
}

async function pollOnce() {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    if (!syncAvailable) {
      await tryEnableSync();
      return;
    }
    const fileId = await findDriveFile();
    if (!fileId) return;
    const remote = await pullDriveFile(fileId);
    if (remote === 'not-modified') return;
    const remoteMeta = remote?.meta || {};
    const remoteStampVal = remoteMeta.updatedAt || 0;
    // last-write-wins: берём удалённую, если она новее последней увиденной версии;
    // плюс защита от затирания непустого удалённого конфига пустым локальным
    const adopt = Boolean(remote.state) && (!stateHasContent(state)
      || (stateHasContent(remote.state) && remoteStampVal > remoteStamp));
    if (adopt) {
      state = normalize(remote.state);
      remoteStamp = remoteStampVal;
      remoteStampMeta = remoteMeta;
      lastPushedHash = remoteMeta.hash || null;
      await saveLocalCache(remoteMeta);
      notify();
    }
    syncWarned = false;
  } catch (err) {
    if (err?.status === 403) await resetDriveCache();
    handleSyncError(err);
  } finally {
    pollInFlight = false;
  }
}

/** При 403 на файле: удалить его из Drive и сбросить кэш — следующий цикл
 *  пересоздаст файл начисто (иногда помогает от «протухшего» файла). */
async function resetDriveCache() {
  const stored = await chrome.storage.local.get(DRIVE_FILE_ID_KEY);
  const fileId = stored[DRIVE_FILE_ID_KEY];
  if (fileId) {
    try { await driveFetch(`${DRIVE_API}/files/${fileId}`, { method: 'DELETE' }, false, 'Drive delete'); }
    catch { /* файла мог не быть */ }
  }
  await chrome.storage.local.remove([DRIVE_FILE_ID_KEY, DRIVE_ETAG_KEY]);
}

function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(pollOnce, POLL_INTERVAL_MS);
  // свежие данные при возврате на вкладку
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pollOnce();
  });
}

/* --------------------------------------------------------------- events */

function emitError(message) {
  console.warn('[start-menu]', message);
  for (const cb of errorListeners) cb(message);
}

export function onError(cb) {
  errorListeners.add(cb);
  return () => errorListeners.delete(cb);
}

function notify() {
  for (const cb of listeners) {
    try { cb(state); } catch (err) { console.error('[start-menu] listener', err); }
  }
}

export function subscribe(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/* ------------------------------------------------------------------ API */

export async function init() {
  deviceId = await deviceIdOrNull();
  const cached = await loadLocalCache();
  if (cached) {
    state = cached.state;
    remoteStamp = cached.meta?.updatedAt || 0;
    remoteStampMeta = cached.meta || null;
    lastPushedHash = cached.hash || null;
  } else {
    state = defaultState();
    remoteStamp = 0;
    remoteStampMeta = null;
    lastPushedHash = null;
  }
  startPolling();
  // синк включаем в фоне, чтобы init() не блокировал отрисовку
  tryEnableSync().catch((err) => console.warn('[start-menu] sync init', err));
  return state;
}

export function getState() {
  if (!state) throw new Error('store.init() не вызван');
  return state;
}

/** Единственный способ менять данные: мутация + подписка + автосейв. */
export function mutate(fn) {
  fn(state);
  state.schema = SCHEMA;
  notify();
  scheduleSave();
}

/** Полная замена state (импорт конфига). */
export async function replaceAll(next) {
  state = normalize(next);
  remoteStamp = 0; // импорт всегда «свежее» — выталким на другие устройства
  remoteStampMeta = null;
  lastPushedHash = null;
  notify();
  await writeNow();
}

/** Размер конфига в байтах (лимитов больше нет — просто для статуса). */
export async function usage() {
  return { bytes: byteLength(JSON.stringify(state)) };
}

/**
 * Принудительная синхронизация (кнопка в настройках): проверяет токен
 * (при необходимости открывает окно входа Google — клик по кнопке и есть
 * пользовательский жест), сверяется с Drive и пушит локальную версию,
 * если она новее. Возвращает true при успехе; ошибки уходят в onError.
 */
export async function forceSync() {
  if (!oauthConfigured()) {
    emitError('Синхронизация не настроена: впишите client_id OAuth-клиента в manifest.json (поле oauth2).');
    return false;
  }
  try {
    await driveToken(false); // silent — без окна входа
  } catch {
    try {
      await driveToken(true); // интерактивно — пользователь кликнул по кнопке
    } catch (err) {
      emitError('Не удалось войти в Google: ' + (err.message || err));
      return false;
    }
  }
  syncAvailable = true;
  syncWarned = false;
  try {
    let fileId = await findDriveFile();
    if (!fileId) {
      // файла в Drive нет — создаём и кладём локальную версию
      fileId = await createDriveFile();
      await pushCurrent(fileId);
      return true;
    }
    const remote = await pullDriveFile(fileId);
    if (remote === 'not-modified') return true; // удалённая версия та же — делать нечего
    const remoteMeta = remote?.meta || {};
    if (remote.state && (remoteMeta.updatedAt || 0) > remoteStamp) {
      // удалённая версия новее — принимаем её, ничего не пушим обратно
      state = normalize(remote.state);
      remoteStamp = remoteMeta.updatedAt || 0;
      remoteStampMeta = remoteMeta;
      lastPushedHash = remoteMeta.hash || null;
      await saveLocalCache(remoteMeta);
      notify();
      return true;
    }
    // наша версия новее — пушим
    await pushCurrent(fileId);
    return true;
  } catch (err) {
    if (err?.status === 403) await resetDriveCache();
    handleSyncError(err);
    return false;
  }
}

/**
 * Восстановление данных из резервных копий Drive (revisions). Drive хранит
 * историю версий файла — можно откатиться к последней версии с непустым
 * конфигом, если текущая была затёрта (например, дефолтами после
 * переустановки расширения). Вызывается из консоли:
 *   __sm.store.restoreFromRevision()
 * Возвращает true, если нашли и применили более старую версию.
 */
export async function restoreFromRevision() {
  const fileId = await findDriveFile();
  if (!fileId) { emitError('Восстановление: файла синхронизации нет в Drive'); return false; }
  const res = await driveFetch(`${DRIVE_API}/files/${fileId}/revisions?pageSize=100`);
  const { revisions = [] } = await res.json();
  for (const rev of revisions) {
    let doc = null;
    try {
      const r = await driveFetch(`${DRIVE_API}/files/${fileId}/revisions/${rev.id}?alt=media`);
      if (r.ok) doc = await r.json();
    } catch { /* ревизия может быть недоступна — пропускаем */ }
    if (!doc) continue;
    // и текущий формат ({meta, state}), и legacy (голый state)
    const st = doc.state || (Array.isArray(doc.sites) ? doc : null);
    if (!stateHasContent(st)) continue; // пустая ревизия — пропускаем
    state = normalize(st);
    const meta = doc.meta || {};
    remoteStamp = meta.updatedAt || 0;
    remoteStampMeta = meta;
    lastPushedHash = null; // чтобы writeNow отправил восстановленную версию обратно
    notify();
    scheduleSave();
    return true;
  }
  emitError('Восстановление: в резервных копиях Drive нет версии с данными');
  return false;
}

/**
 * Статус синхронизации: { email, available, configured }.
 * available — есть ли активный Google-токен (синк реально работает);
 * configured — заполнен ли client_id в манифесте (иначе синк не включить).
 */
export async function syncAccount() {
  const configured = oauthConfigured();
  let email = '';
  let available = false;
  try {
    const info = await new Promise((resolve) => {
      try { chrome.identity.getProfileUserInfo({}, resolve); } catch { resolve(null); }
    });
    email = info?.email || '';
  } catch { /* identity недоступен */ }
  if (configured) {
    try {
      await driveToken(false);
      available = true;
    } catch { available = false; }
  }
  return { email, available, configured };
}

/**
 * Интерактивный вход в Google (по клику на чипе синхронизации).
 * После успеха — начальная сверка с Drive.
 */
export async function signIn() {
  if (!oauthConfigured()) {
    emitError('Синхронизация не настроена: впишите client_id OAuth-клиента в manifest.json (поле oauth2).');
    return false;
  }
  // Сбрасываем кэшированный токен, чтобы consent-экран спросил заново
  // (иначе Chrome отдаст старый токен без новых scopes).
  try {
    const old = await driveToken(false);
    await new Promise((resolve) => {
      try { chrome.identity.removeCachedAuthToken({ token: old }, () => resolve()); }
      catch { resolve(); }
    });
  } catch { /* токена не было — не страшно */ }
  try {
    await driveToken(true);
  } catch (err) {
    emitError('Не удалось войти в Google: ' + (err.message || err));
    return false;
  }
  logTokenScopes();
  syncAvailable = true;
  syncWarned = false;
  try {
    await bootstrapSync();
  } catch (err) {
    handleSyncError(err);
  }
  return true;
}