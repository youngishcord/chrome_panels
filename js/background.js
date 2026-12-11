/**
 * Фон стартовой страницы.
 *
 * kind = 'preset' — готовый градиент (значение хранится в sync, копеечное по весу)
 * kind = 'color'  — сплошной цвет
 * kind = 'images' — слайд-шоу: список картинок (по ссылкам или с диска).
 *   Ссылки синхронизируются; файлы с диска лежат Blob'ами в IndexedDB этого
 *   устройства, в sync уезжает только их id — jpeg тяжелее лимита chrome.storage.sync.
 * 'url' и 'local' — устаревшие одиночные режимы, миграция в store.js при чтении.
 */

const DB_NAME = 'start-menu';
const DB_STORE = 'images';

export const PRESETS = {
  lilac: { name: 'Сирень', css: 'radial-gradient(circle at 50% 45%, rgba(15, 7, 24, 0.2) 0%, rgba(10, 4, 16, 0.8) 95%), url("https://images.unsplash.com/photo-1528183429752-a97d0bf99b5a?q=85&w=2600&auto=format&fit=crop"), linear-gradient(160deg, #3b2a52 0%, #17102a 55%, #0a0610 100%)' },
  dusk: { name: 'Сумерки', css: 'radial-gradient(120% 120% at 20% 0%, #2b3a67 0%, #0f172a 55%, #060a14 100%)' },
  forest: { name: 'Лес', css: 'linear-gradient(160deg, #0b3d2e 0%, #123524 45%, #06110c 100%)' },
  ember: { name: 'Угли', css: 'radial-gradient(100% 100% at 80% 10%, #5f2c07 0%, #2a1206 50%, #0a0603 100%)' },
  ocean: { name: 'Океан', css: 'linear-gradient(200deg, #033b5c 0%, #041c33 60%, #01080f 100%)' },
  mono: { name: 'Графит', css: 'linear-gradient(180deg, #23262b 0%, #131518 60%, #0b0c0e 100%)' },
  paper: { name: 'Бумага', css: 'linear-gradient(180deg, #f7f4ee 0%, #e8e3d8 100%)', light: true },
};

/* ---------------------------------------------------------------- IndexedDB */

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) {
        req.result.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(id, blob) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(blob, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveLocalImage(file) {
  const id = crypto.randomUUID();
  await idbPut(id, file);
  return id;
}

export async function localImageUrl(id) {
  const blob = await idbGet(id);
  return blob ? URL.createObjectURL(blob) : null;
}

/** Удалить локальный файл (при удалении картинки из списка). */
export async function deleteLocalImage(id) {
  try { await idbDelete(id); } catch { /* не критично */ }
}

/* -------------------------------------------------------------------- apply */

let lastObjectUrl = null;

/**
 * Навешивает фон на <body> (через CSS-переменные и data-атрибуты).
 * @param {object} background settings.background
 * @param {HTMLElement} host элемент, на который вешаются переменные
 */
export async function applyBackground(background, host = document.body) {
  const layer = host.querySelector('#bg-layer') || createLayer(host);

  if (lastObjectUrl) { URL.revokeObjectURL(lastObjectUrl); lastObjectUrl = null; }

  let image = null;
  if (background.kind === 'images') {
    const list = Array.isArray(background.images) ? background.images : [];
    if (list.length) {
      const img = list[Math.min(Math.max(0, background.current | 0), list.length - 1)];
      if (img.localId) {
        image = await localImageUrl(img.localId);
        if (image) lastObjectUrl = image;
      } else {
        image = (img.url || '').trim() || null;
      }
    }
  } else if (background.kind === 'url' && background.url) {
    image = background.url.trim(); // устаревший режим: на случай прямых старых данных
  } else if (background.kind === 'local' && background.localId) {
    image = await localImageUrl(background.localId);
    if (image) lastObjectUrl = image;
  }

  host.dataset.bg = image ? 'image' : background.kind;
  layer.style.backgroundSize = 'cover';
  layer.style.backgroundPosition = 'center center';
  if (image) {
    layer.style.backgroundImage = `url(${JSON.stringify(image)})`;
  } else if (background.kind === 'color') {
    layer.style.backgroundImage = 'none';
    layer.style.backgroundColor = background.color;
  } else {
    layer.style.backgroundImage = PRESETS[background.preset]?.css || PRESETS.lilac.css;
    layer.style.backgroundColor = 'transparent';
  }

  host.style.setProperty('--bg-dim', String(background.dim ?? 0.45));
  const light = image ? false : Boolean(PRESETS[background.preset]?.light);
  host.dataset.bgLight = light ? '1' : '0';
}

function createLayer(host) {
  const layer = document.createElement('div');
  layer.id = 'bg-layer';
  host.prepend(layer);
  return layer;
}
