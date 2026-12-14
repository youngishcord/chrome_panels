/**
 * Автоматическая установка обновления: скачать zip релиза → распаковать
 * в папку расширения → перезагрузить расширение.
 *
 * Chrome не даёт расширению писать в свою папку, поэтому используется
 * File System Access API: пользователь ОДИН раз выбирает папку расширения
 * через showDirectoryPicker(), handle сохраняется в IndexedDB и дальше
 * запись идёт без диалогов. Проверка папки: в ней должен лежать наш
 * manifest.json с тем же name — защита от выбора чужого каталога.
 *
 * После перезагрузки результат показывается тостом «Обновлено до X.Y.Z»:
 * флаг sm:update-applied кладётся в storage.local до reload(), а страница
 * читает его при старте (js/app.js).
 */

import { toast } from './toast.js';
import { latestRelease, isNewer, installedVersion } from './updates.js';

const DB_NAME = 'sm-fs';
const STORE = 'handles';
const DIR_KEY = 'ext-dir';
const APPLIED_KEY = 'sm:update-applied';
export { APPLIED_KEY };

let running = false; // не запускать два конвейера одновременно

/* ------------------------------------------------------------ progress UI */

let progressToast = null;

function progress(message) {
  if (progressToast?.node?.firstChild) {
    progressToast.node.firstChild.textContent = message;
    return;
  }
  progressToast = toast(message, { timeout: 0 });
}

function stopProgress() {
  progressToast?.dismiss();
  progressToast = null;
}

/* --------------------------------------------------------------- IndexedDB */

function openDb() {
  return new Promise((resolve, reject) => {
    const rq = indexedDB.open(DB_NAME, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    rq.onsuccess = () => resolve(rq.result ?? null);
    rq.onerror = () => reject(rq.error);
  });
}

async function idbSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const rq = db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
    rq.onsuccess = () => resolve();
    rq.onerror = () => reject(rq.error);
  });
}

/* ------------------------------------------------------ папка расширения */

/** Проверка: в каталоге лежит manifest.json нашего расширения. */
async function verifyExtensionDir(dir) {
  try {
    const file = await (await dir.getFileHandle('manifest.json')).getFile();
    const mf = JSON.parse(await file.text());
    return mf && mf.name === chrome.runtime.getManifest().name;
  } catch {
    return false;
  }
}

/**
 * Сохранённая папка с активным разрешением на запись; null, если её нет
 * или пользователь отказал. Диалог выбора — только при первом запуске.
 */
async function getExtensionDir() {
  let dir = null;
  try { dir = await idbGet(DIR_KEY); } catch { /* IndexedDB может быть недоступна */ }
  if (dir) {
    const q = await dir.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
    if (q === 'granted') return dir;
    const r = await dir.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
    if (r === 'granted' && await verifyExtensionDir(dir)) return dir;
  }
  // первый раз (или разрешения протухли): просим выбрать папку
  const chosen = await window.showDirectoryPicker({ mode: 'readwrite' });
  if (!(await verifyExtensionDir(chosen))) {
    throw new Error('Это не папка Start Menu — выбери каталог, куда распаковано расширение (в нём лежит manifest.json)');
  }
  await idbSet(DIR_KEY, chosen);
  return chosen;
}

/* ------------------------------------------------------------- zip parser */

/**
 * Минимальный распаковщик zip: central directory + stored/deflate-raw.
 * Наш CI-архив (zip -r) содержит только эти методы; вложенных архивов нет.
 * @param {ArrayBuffer} buf
 * @returns {Promise<{name:string, bytes:Uint8Array}[]>}
 */
export async function unzip(buf) {
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const dec = new TextDecoder();

  // End of Central Directory: ищем с конца (комментарий может быть до 65535 байт)
  let eocd = -1;
  const min = Math.max(0, buf.byteLength - 22 - 65535);
  for (let i = buf.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: не найден конец архива');
  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);

  const entries = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(off, true) !== 0x02014b50) throw new Error('zip: повреждён central directory');
    const method = view.getUint16(off + 10, true);
    const compSize = view.getUint32(off + 20, true);
    const nameLen = view.getUint16(off + 28, true);
    const extraLen = view.getUint16(off + 30, true);
    const commentLen = view.getUint16(off + 32, true);
    const localOff = view.getUint32(off + 42, true);
    const name = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    // каталоги и мусор архиваторов пропускаем; пути только относительные
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || name.includes('\\')
      || name.startsWith('/') || name.split('/').includes('..')) continue;
    if (view.getUint32(localOff, true) !== 0x04034b50) throw new Error('zip: повреждён local header');
    const lNameLen = view.getUint16(localOff + 26, true);
    const lExtraLen = view.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    entries.push({ name, method, data: u8.subarray(start, start + compSize) });
  }

  const files = [];
  for (const e of entries) {
    if (e.method === 0) {
      files.push({ name: e.name, bytes: e.data });
    } else if (e.method === 8) {
      const stream = new Blob([e.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      files.push({ name: e.name, bytes: new Uint8Array(await new Response(stream).arrayBuffer()) });
    } else {
      throw new Error(`zip: метод сжатия ${e.method} не поддерживается`);
    }
  }
  return files;
}

/* ---------------------------------------------------------- запись файлов */

async function writeEntry(dir, name, bytes) {
  const parts = name.split('/');
  let cur = dir;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = await cur.getDirectoryHandle(parts[i], { create: true });
  }
  const fh = await cur.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
}

/* --------------------------------------------------------------- конвейер */

/**
 * Установить обновление. info — результат checkForUpdate() ({version, url,
 * assets}); при вызове из консоли без аргументов проверяет релиз сам.
 * Бросает ошибки — вызывающий показывает тост.
 */
export async function run(info = {}) {
  if (running) return;
  running = true;
  try {
    let { version, url, assets } = info;
    if (!version) {
      progress('Проверяю обновления…');
      const release = await latestRelease();
      if (!release) throw new Error('GitHub недоступен');
      version = release.tag_name?.startsWith('v') ? release.tag_name.slice(1) : null;
      url = release.html_url || '';
      assets = (release.assets || [])
        .filter((a) => a && a.name?.toLowerCase().endsWith('.zip') && a.browser_download_url)
        .map((a) => ({ name: a.name, url: a.browser_download_url }));
    }
    if (!version || !isNewer(version, installedVersion())) {
      stopProgress();
      toast('Установлена последняя версия');
      return;
    }

    const dir = await getExtensionDir();

    const asset = assets?.[0];
    if (!asset) throw new Error('В релизе нет zip-архива — обнови вручную со страницы релиза');

    progress(`Скачиваю ${asset.name}…`);
    const res = await fetch(asset.url);
    if (!res.ok) throw new Error(`Скачивание: HTTP ${res.status}`);
    const buf = await res.arrayBuffer();

    progress('Распаковываю…');
    const files = await unzip(buf);
    if (!files.length) throw new Error('Архив пуст');

    progress('Устанавливаю…');
    const failed = [];
    for (const f of files) {
      try {
        await writeEntry(dir, f.name, f.bytes);
      } catch (err) {
        failed.push(`${f.name}: ${err?.message || err}`);
      }
    }
    if (failed.length) {
      stopProgress();
      throw new Error('Не все файлы записаны (' + failed.join('; ') + ') — распакуй архив вручную со страницы релиза');
    }

    // результат покажем после перезагрузки: страница умрёт до показа тоста
    await chrome.storage.local.set({ [APPLIED_KEY]: version });
    progress('Перезапускаю расширение…');
    chrome.runtime.reload();
  } catch (err) {
    stopProgress();
    if (err?.name === 'AbortError') return; // пользователь отменил выбор папки
    throw err;
  } finally {
    running = false;
  }
}