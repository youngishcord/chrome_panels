/**
 * Ящик настроек: фон, вид, иконки сайтов, резервные копии.
 *
 * Всё меняется через store.mutate() (автосейв + подписка) и рендер страницы —
 * render() приходит из app.js, чтобы модуль не знал про DOM сетки.
 */

import * as store from './store.js';
import { PRESETS, saveLocalImage, localImageUrl, deleteLocalImage } from './background.js';
import { toast } from './toast.js';
import { iconButton } from './icons.js';
import { confirmDialog } from './dialog.js';
import { publishFlags, enforceSingleTabNow } from './singletab.js';
import { firstFreePos } from './grid.js';
import { el, uid, normalizeUrl, download } from './util.js';

const MAX_SEED_SITES = 12;

/** Светлая/тёмная тема плитки-текстов (учитывает системную настройку). */
export function applyTheme() {
  const theme = store.getState().settings.theme;
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.body.dataset.titles = store.getState().settings.showTitles ? 'on' : 'off';
}

/** Добавить локальный файл в слайд-шоу (Blob в IndexedDB, в sync уезжает только id). */
export async function addBackgroundFile(file) {
  try {
    const id = await saveLocalImage(file);
    store.mutate((s) => {
      const bg = s.settings.background;
      bg.images.push({ id: uid(), kind: 'local', localId: id });
      bg.kind = 'images';
      bg.current = bg.images.length - 1;
    });
    toast('Картинка добавлена в слайд-шоу (файл — только на этом устройстве)');
  } catch {
    toast('Не удалось сохранить картинку', { type: 'error' });
  }
}

/** Добавить картинку по ссылке в слайд-шоу. */
export function addBackgroundUrl(url) {
  store.mutate((s) => {
    const bg = s.settings.background;
    bg.images.push({ id: uid(), kind: 'url', url });
    bg.kind = 'images';
    bg.current = bg.images.length - 1;
  });
}

/** Удалить картинку из слайд-шоу (локальный файл — вместе с IndexedDB). */
export function removeImage(im) {
  store.mutate((s) => {
    const bg = s.settings.background;
    bg.images = bg.images.filter((x) => x.id !== im.id);
    if (bg.current >= bg.images.length) bg.current = 0;
  });
  if (im.localId) deleteLocalImage(im.localId);
}

let lastImagesSig = null; // сигнатура списка картинок — перестраиваем только при изменениях

/** Перестроить список картинок, только если список реально изменился. */
export function syncImageList(bg) {
  const sig = JSON.stringify(bg.images || []);
  if (sig === lastImagesSig) return;
  lastImagesSig = sig;
  document.getElementById('bg-next').disabled = (bg.images || []).length < 2;
  renderImageList(bg);
}

/** Подсветить текущую миниатюру (дёшево, без перестройки списка). */
export function syncImageHighlight(bg) {
  const wrap = document.getElementById('bg-images');
  if (!wrap || !wrap.children.length) return;
  [...wrap.querySelectorAll('.img-row')].forEach((row, i) => row.classList.toggle('on', i === bg.current));
}

/** Список картинок с миниатюрами: клик — показать, ✕ — удалить. */
async function renderImageList(bg) {
  const wrap = document.getElementById('bg-images');
  if (!wrap) return;
  wrap.replaceChildren();
  const list = Array.isArray(bg.images) ? bg.images : [];
  if (!list.length) {
    wrap.append(el('p', { class: 'hint' }, 'Картинк пока нет — добавьте ссылку или файл.'));
    return;
  }
  for (const [i, im] of list.entries()) {
    const row = el('div', { class: 'img-row' + (i === bg.current ? ' on' : '') });
    const img = el('img', { class: 'img-thumb' });
    if (im.localId) {
      const u = await localImageUrl(im.localId);
      if (u) img.src = u;
    } else {
      img.src = im.url;
    }
    const del = iconButton({ icon: 'close', label: '', className: 'img-del tool danger', title: 'Удалить картинку' });
    del.addEventListener('click', (e) => { e.stopPropagation(); removeImage(im); });
    row.addEventListener('click', () => {
      if (i === bg.current) return;
      store.mutate((s) => { s.settings.background.current = i; });
    });
    row.append(img, del);
    wrap.append(row);
  }
}

/** Актуализировать состояние контролов ящика по текущим настройкам. */
export function refreshControls() {
  const st = store.getState().settings;
  document.getElementById('set-theme').value = st.theme;
  document.getElementById('set-titles').checked = st.showTitles;
  document.getElementById('set-single-tab').checked = Boolean(st.singleTab);
  document.getElementById('set-thumbs').value = st.thumbs;
  const bg = st.background;
  document.getElementById('bg-kind').value = bg.kind;
  document.getElementById('bg-color').value = bg.color;
  document.getElementById('bg-dim').value = Math.round((bg.dim ?? 0.45) * 100);
  document.getElementById('bg-dim-value').textContent = Math.round((bg.dim ?? 0.45) * 100) + '%';
  document.getElementById('preset-row').hidden = bg.kind !== 'preset';
  document.getElementById('color-row').hidden = bg.kind !== 'color';
  document.getElementById('images-row').hidden = bg.kind !== 'images';
  document.getElementById('bg-auto').checked = Boolean(bg.auto);
  document.getElementById('bg-random').checked = bg.random !== false;
  document.getElementById('bg-every').value = String(bg.everyMin || 10);
  syncImageList(bg);
  document.querySelectorAll('#preset-row .preset').forEach((b) => {
    b.classList.toggle('active', b.dataset.preset === st.background.preset && st.background.kind === 'preset');
  });
}

/** Сетка готовых фонов в секции «Фон». */
export function buildPresetGrid(render) {
  const grid = document.getElementById('preset-row');
  grid.textContent = '';
  for (const [key, preset] of Object.entries(PRESETS)) {
    const btn = el('button', {
      class: 'preset', style: `background:${preset.css}`, title: preset.name, 'data-preset': key,
    });
    btn.addEventListener('click', () => {
      store.mutate((s) => { s.settings.background.preset = key; s.settings.background.kind = 'preset'; });
      refreshControls();
      render();
    });
    grid.append(btn);
  }
}

/** Повесить обработчики всех контролов ящика настроек. */
export function wireDrawer(render, refreshStatus) {
  document.getElementById('set-theme').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.theme = e.target.value; });
    applyTheme();
  });
  document.getElementById('set-titles').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.showTitles = e.target.checked; });
    applyTheme();
  });
  document.getElementById('set-single-tab').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.singleTab = e.target.checked; });
    publishFlags();
    if (e.target.checked) enforceSingleTabNow();
  });
  document.getElementById('set-thumbs').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.thumbs = e.target.value; });
    render();
  });

  document.getElementById('bg-kind').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.background.kind = e.target.value; });
    refreshControls();
    render();
  });
  document.getElementById('bg-color').addEventListener('input', (e) => {
    store.mutate((s) => { s.settings.background.color = e.target.value; s.settings.background.kind = 'color'; });
  });
  // слайд-шоу: добавление по ссылке
  document.getElementById('bg-img-add').addEventListener('click', () => {
    const input = document.getElementById('bg-img-url');
    const url = normalizeUrl(input.value.trim());
    if (!url) { toast('Введите ссылку на картинку', { type: 'error' }); return; }
    addBackgroundUrl(url);
    input.value = '';
  });
  document.getElementById('bg-img-url').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('bg-img-add').click(); }
  });
  // слайд-шоу: добавление файлов с диска
  document.getElementById('bg-img-file').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    for (const f of files) await addBackgroundFile(f);
    e.target.value = '';
  });
  // вручную: следующая картинка
  document.getElementById('bg-next').addEventListener('click', () => {
    store.mutate((s) => {
      const bg = s.settings.background;
      if (bg.images.length) bg.current = (bg.current + 1) % bg.images.length;
    });
  });
  // авто-смена
  document.getElementById('bg-auto').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.background.auto = e.target.checked; });
  });
  document.getElementById('bg-every').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.background.everyMin = Number(e.target.value) || 10; });
  });
  // порядок смены: случайный или по очереди
  document.getElementById('bg-random').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.background.random = e.target.checked; });
  });
  document.getElementById('bg-dim').addEventListener('input', (e) => {
    store.mutate((s) => { s.settings.background.dim = Number(e.target.value) / 100; });
    document.getElementById('bg-dim-value').textContent = e.target.value + '%';
  });

  document.getElementById('btn-export').addEventListener('click', () => {
    download('start-menu-config.json', JSON.stringify(store.getState(), null, 2));
    toast('Конфиг выгружен в файл');
  });

  const importInput = document.getElementById('btn-import');
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      if (!json.groups) throw new Error('в файле нет панелей');
      const ok = await confirmDialog('Импортировать конфиг?', 'Текущие панели и сетка будут заменены содержимым файла.', { okLabel: 'Заменить' });
      if (ok) { await store.replaceAll(json); publishFlags(); }
    } catch (err) {
      toast('Не удалось прочитать файл: ' + err.message, { type: 'error', timeout: 8000 });
    }
    importInput.value = '';
  });

  document.getElementById('btn-reset').addEventListener('click', async () => {
    const ok = await confirmDialog('Удалить всё?', 'Все сайты и панели на всех устройствах станут пустыми.', { danger: true, okLabel: 'Удалить' });
    if (ok) store.mutate((s) => { s.groups = []; s.sites = []; });
  });

  // принудительная синхронизация: токен (возможно, с окном входа) + сверка с Drive
  document.getElementById('btn-force-sync')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Синхронизация…';
    try {
      const ok = await store.forceSync();
      toast(ok ? 'Синхронизация выполнена' : 'Синхронизация не удалась — см. сообщение об ошибке', { type: ok ? 'info' : 'error', timeout: ok ? 2500 : 9000 });
      refreshStatus?.(); // обновить чип синка
    } finally {
      btn.disabled = false;
      btn.textContent = 'Синхронизировать сейчас';
    }
  });

  // страница диагностики синка (debug.html) в новой вкладке
  document.getElementById('btn-debug-sync')?.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('debug.html') });
  });

  document.getElementById('btn-seed')?.addEventListener('click', seedFromHistory);
}

/** «Собрать из частых сайтов»: топ по частоте обращений из chrome.history. */
async function seedFromHistory() {
  const granted = await chrome.permissions.request({ permissions: ['history'] });
  if (!granted) { toast('Нужно разрешение на историю, чтобы подставить частые сайты'); return; }
  const items = await chrome.history.search({ text: '', maxResults: 200, startTime: 0 });
  const ranked = items
    .filter((i) => i.url.startsWith('http') && i.title)
    .sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0))
    .slice(0, MAX_SEED_SITES);
  if (!ranked.length) { toast('История пуста'); return; }
  store.mutate((s) => {
    for (const i of ranked) {
      if (!s.sites.some((x) => x.url === i.url)) {
        s.sites.push({ type: 'site', id: uid(), url: i.url, title: i.title.slice(0, 30), pos: firstFreePos() });
      }
    }
  });
  toast(`Добавлено ${ranked.length} сайтов в сетку`);
}
