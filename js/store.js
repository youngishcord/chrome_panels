/**
 * Хранилище конфига Start Menu.
 *
 * Весь state сериализуется в JSON и раскладывается по ключам chrome.storage.sync,
 * потому что у sync-хранилища жесткие лимиты:
 *   - ~100 КБ на всё расширение (QUOTA_BYTES)
 *   - 8 КБ на один элемент (QUOTA_BYTES_PER_ITEM)
 *   - ~1800 записей в час
 *
 * Поэтому JSON режется на куски <= MAX_ITEM_BYTES и пишется одним set().
 * Мeta-ключ хранит номер ревизии и хэш: это позволяет отличить чужие изменения
 * от собственных (onChanged срабатывает и на наши же записи) и разрешать
 * конфликты по принципу last-write-wins.
 */

const META_KEY = 'sm:meta';
const CHUNK_PREFIX = 'sm:c';
const SCHEMA = 1;
const MAX_ITEM_BYTES = 7000; // 8192 с запасом на служебные байты
const SAVE_DEBOUNCE = 600;

const encoder = new TextEncoder();
const byteLength = (str) => encoder.encode(str).length;

let state = null;
let meta = null; // последний записанный/прочитанный meta
let localHash = null; // хэш последнего записанного JSON
let deviceId = null;
let saveTimer = null;
let writeChain = Promise.resolve();
const listeners = new Set();
const errorListeners = new Set();

/* ------------------------------------------------------------------ utils */

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Разбивает строку на куски, каждый не длиннее maxBytes в UTF-8, не разрывая суррогатные пары. */
function splitToChunks(str, maxBytes) {
  const chunks = [];
  let current = '';
  let size = 0;
  for (const symbol of str) { // итератор строки идет по code point'ам
    const len = byteLength(symbol);
    if (size + len > maxBytes && current) {
      chunks.push(current);
      current = '';
      size = 0;
    }
    current += symbol;
    size += len;
  }
  if (current) chunks.push(current);
  return chunks;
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

/* ------------------------------------------------------------- (de)hydrate */

async function serializeState() {
  const json = JSON.stringify(state);
  return { json, hash: await sha256(json), chunks: splitToChunks(json, MAX_ITEM_BYTES) };
}

async function readStateFromStorage() {
  const all = await chrome.storage.sync.get(null);
  const m = all[META_KEY];
  if (!m || !m.chunks) return { fresh: true };
  let json = '';
  for (let i = 0; i < m.chunks; i++) {
    const part = all[CHUNK_PREFIX + i];
    if (typeof part === 'string') json += part;
  }
  try {
    return { state: normalize(JSON.parse(json)), meta: m, hash: m.hash };
  } catch (err) {
    console.error('[start-menu] не удалось распарсить конфиг из storage', err);
    return { fresh: true };
  }
}

/* ----------------------------------------------------------------- writes */

async function writeNow() {
  const { json, hash, chunks } = await serializeState();
  if (hash === localHash) return;
  if (chunks.length > 512) { // MAX_ITEMS
    emitError('Слишком много групп: конфигурация превышает лимит элементов синхронизации.');
    return;
  }
  const nextMeta = {
    schema: SCHEMA,
    rev: (meta?.rev || 0) + 1,
    chunks: chunks.length,
    hash,
    updatedAt: Date.now(),
    writer: deviceId,
  };
  const payload = {};
  chunks.forEach((chunk, i) => { payload[CHUNK_PREFIX + i] = chunk; });
  payload[META_KEY] = nextMeta;

  try {
    await chrome.storage.sync.set(payload);
    // удаляем «хвосты», если конфиг стал короче
    const stale = [];
    for (let i = chunks.length; i < (meta?.chunks || 0); i++) stale.push(CHUNK_PREFIX + i);
    if (stale.length) await chrome.storage.sync.remove(stale);
    meta = nextMeta;
    localHash = hash;
  } catch (err) {
    const msg = String(err?.message || err);
    if (/QUOTA|BYTES_PER_ITEM/i.test(msg)) {
      emitError('Синхронизация переполнена (~100 КБ). Удалите часть групп или экспортируйте конфиг в файл.');
    } else {
      emitError('Не удалось сохранить конфиг: ' + msg);
    }
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // записи ставим в очередь, чтобы не перемешивать части конфига
    writeChain = writeChain.then(writeNow).catch((err) => console.error('[start-menu] save', err));
  }, SAVE_DEBOUNCE);
}

/* ----------------------------------------------------------------- events */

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

function onStorageChanged(changes) {
  const changedMeta = changes[META_KEY];
  // наше собственное эхо — игнорируем
  if (changedMeta && changedMeta.newValue && changedMeta.newValue.hash === localHash) return;
  const touched = Object.keys(changes).some(
    (k) => k === META_KEY || k.startsWith(CHUNK_PREFIX)
  );
  if (!touched) return;

  (async () => {
    const remote = await readStateFromStorage();
    if (remote.fresh || !remote.state) return;
    // last-write-wins: берем удаленную версию, если она новее нашей
    if ((remote.meta.updatedAt || 0) >= (meta?.updatedAt || 0)) {
      state = remote.state;
      meta = remote.meta;
      localHash = remote.hash;
      notify();
    }
  })();
}

/* ------------------------------------------------------------------- API */

export async function init() {
  deviceId = await deviceIdOrNull();
  const loaded = await readStateFromStorage();
  if (loaded.fresh) {
    state = defaultState();
    meta = null;
    localHash = null;
    await writeNow(); // первое сохранение, чтобы другие устройства увидели конфиг
  } else {
    state = loaded.state;
    meta = loaded.meta;
    localHash = loaded.hash;
  }
  chrome.storage.sync.onChanged.addListener(onStorageChanged);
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
  notify();
  await writeNow();
}

export async function usage() {
  const inUse = await chrome.storage.sync.getBytesInUse(null);
  return { inUse, quota: 102400 };
}

/**
 * Статус синхронизации: { email, available }.
 * email может быть пустым — Chrome не отдаёт адрес без OAuth2 client ID
 * расширения; тогда доступность синхронизации определяется по рабочему
 * chrome.storage.sync (без входа в аккаунт запрос к sync падает с ошибкой).
 */
export async function syncAccount() {
  let email = '';
  try {
    const info = await new Promise((resolve) => {
      try { chrome.identity.getProfileUserInfo({}, resolve); } catch { resolve(null); }
    });
    email = info?.email || '';
  } catch { /* identity недоступен */ }
  let available = Boolean(email);
  if (!available) {
    try {
      await chrome.storage.sync.get(null);
      available = true;
    } catch { available = false; }
  }
  return { email, available };
}
