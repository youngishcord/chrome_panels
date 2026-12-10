/**
 * Ящик настроек: фон, вид, иконки сайтов, резервные копии.
 *
 * Всё меняется через store.mutate() (автосейв + подписка) и рендер страницы —
 * render() приходит из app.js, чтобы модуль не знал про DOM сетки.
 */

import * as store from './store.js';
import { PRESETS, saveLocalImage } from './background.js';
import { toast } from './toast.js';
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

/** Локальная картинка фоном (Blob в IndexedDB, в sync уезжает только id). */
export async function setLocalBackground(file) {
  const id = await saveLocalImage(file);
  store.mutate((s) => {
    s.settings.background.kind = 'local';
    s.settings.background.localId = id;
  });
  toast('Фон обновлён (только на этом устройстве — картинки не синхронизируются)');
}

/** Актуализировать состояние контролов ящика по текущим настройкам. */
export function refreshControls() {
  const st = store.getState().settings;
  document.getElementById('set-theme').value = st.theme;
  document.getElementById('set-titles').checked = st.showTitles;
  document.getElementById('set-single-tab').checked = Boolean(st.singleTab);
  document.getElementById('set-thumbs').value = st.thumbs;
  document.getElementById('bg-kind').value = st.background.kind;
  document.getElementById('bg-color').value = st.background.color;
  document.getElementById('bg-url').value = st.background.url;
  document.getElementById('bg-dim').value = Math.round((st.background.dim ?? 0.45) * 100);
  document.getElementById('bg-dim-value').textContent = Math.round((st.background.dim ?? 0.45) * 100) + '%';
  document.getElementById('url-row').hidden = st.background.kind !== 'url';
  document.getElementById('color-row').hidden = st.background.kind !== 'color';
  document.getElementById('preset-row').hidden = st.background.kind !== 'preset';
  document.getElementById('local-row').hidden = st.background.kind !== 'local';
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
export function wireDrawer(render) {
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
  document.getElementById('bg-url').addEventListener('change', (e) => {
    const url = normalizeUrl(e.target.value);
    store.mutate((s) => {
      s.settings.background.url = url;
      if (url) s.settings.background.kind = 'url';
    });
    refreshControls();
    render();
  });
  document.getElementById('bg-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await setLocalBackground(file);
    e.target.value = '';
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
