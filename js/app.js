/**
 * Точка входа стартовой страницы (speed-dial дизайн по макету Stitch).
 *
 * Единая плоская сетка ячеек: белые плитки сайтов + полупрозрачные
 * glass-карточки групп с мини-чипами. Модель данных: state.sites (плитки
 * вне групп) и state.groups (панели). Всё в chrome.storage.sync — без сервера.
 */

import * as store from './store.js';
import {
  bindPanels, COLS, ROWS, GAP, CELL_H, pitchX, cellFromPoint,
  firstFreePos, occupantAt, dropOnGrid,
} from './grid.js';
import { applyBackground, PRESETS, saveLocalImage } from './background.js';
import { getThumb, domainHue, safeHost } from './thumbs.js';
import { siteDialog, formDialog, confirmDialog, insertChooser } from './dialog.js';
import { toast } from './toast.js';
import { createWidgetItem, renderInto, widgetOptions } from './widgets.js';
import { el, normalizeUrl, isValidUrl, titleFromUrl, uid, download } from './util.js';

const DND_TYPE = 'application/x-startmenu';

const ui = {
  panels: document.getElementById('panels'),
  editBtn: document.getElementById('btn-edit'),
  settingsBtn: document.getElementById('btn-settings'),
  drawer: document.getElementById('drawer'),
  drawerClose: document.getElementById('drawer-close'),
  syncChip: document.getElementById('sync-chip'),
  status: document.getElementById('statusbar'),
  empty: document.getElementById('empty-state'),
};

let editMode = false;
const liveCleanups = new Map();
let overlayGroupId = null;       // id открытой панели-подменю (или null)
let lastBgSignature = null;
let lastDeleted = null;
let dragging = null; // { kind: 'item' | 'group', ... } — кто сейчас тащится (.getData в dragover недоступен)

// Долгое наведение панели на другую панель — автослияние через STACK_HOLD_MS
const STACK_HOLD_MS = 800;
let hoverStack = null; // { timer, sourceId, targetId }
function clearHoverStack() {
  if (hoverStack) { clearTimeout(hoverStack.timer); hoverStack = null; }
}

/* --------------------------------------------------------- отладка */

const dbg = (...args) => { if (window.__SM_DEBUG) console.log('[start-menu]', ...args); };

// Ручные тест-хуки для DevTools (на странице newtab.html):
//   __SM_DEBUG = true              — включить логи drag/merge
//   __sm.stackGroups(idA, idB)     — проверить слияние панелей напрямую
//   __sm.splitMerged(groupObj)     — проверить разделение
//   __sm.dragging / __sm.hoverStack / __sm.state()
window.__sm = {
  store,
  stackGroups,
  splitMerged,
  openGroupOverlay,
  closeGroupOverlay,
  get dragging() { return dragging; },
  get hoverStack() { return hoverStack; },
  get overlayGroupId() { return overlayGroupId; },
  state: () => store.getState(),
};

/* -------------------------------------------------------------- утилиты */

const S = () => store.getState().settings;

function runCleanups() {
  for (const stop of liveCleanups.values()) { try { stop(); } catch { /* noop */ } }
  liveCleanups.clear();
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function findItem(itemId) {
  const state = store.getState();
  const pi = state.sites.findIndex((it) => it.id === itemId);
  if (pi >= 0) return { collection: state.sites, index: pi, item: state.sites[pi], group: null };
  for (const g of state.groups) {
    const i = g.items.findIndex((it) => it.id === itemId);
    if (i >= 0) return { collection: g.items, index: i, item: g.items[i], group: g };
  }
  return null;
}

function collectionOf(target) {
  return target === 'pool' ? store.getState().sites : target.items;
}

/* --------------------------------------------------------- ячейка сайта */

function siteCell(item) {
  const cell = el('a', {
    class: 'tile',
    href: item.url,
    title: `${item.title || ''} — ${item.url}`,
    dataset: { itemId: item.id, groupId: '' },
    draggable: 'true',
    style: item.pos ? `grid-column:${item.pos.x + 1}; grid-row:${item.pos.y + 1};` : '',
  });

  const logo = el('span', { class: 'logo-wrap' });
  // <img> переиспользуется между рендерами — иконки не моргают при перетаскивании
  const img = getThumb(item.id, item.url, S().thumbs);
  const fallback = el('span', { class: 'logo-fallback', style: `--hue:${domainHue(item.url)}` },
    safeHost(item.url).slice(0, 1).toUpperCase());
  logo.append(img, fallback);

  cell.append(
    logo,
    el('span', { class: 'label' },
      el('span', { class: 'label-title' }, item.title || safeHost(item.url)),
    ),
    el('span', { class: 'tile-tools' },
      el('button', { class: 'tool', title: 'Править', onClick: (e) => { e.preventDefault(); editSite(item); } }, '✎'),
      el('button', { class: 'tool danger', title: 'Удалить', onClick: (e) => { e.preventDefault(); removeItem(null, item); } }, '✕'),
    ),
  );

  cell.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    dragging = { kind: 'item', groupId: null, itemId: item.id };
    e.dataTransfer.setData(DND_TYPE, JSON.stringify(dragging));
    e.dataTransfer.effectAllowed = 'move';
    cell.classList.add('dragging');
  });
  cell.addEventListener('dragend', () => { dragging = null; cell.classList.remove('dragging'); });
  cell.addEventListener('click', (e) => { if (editMode) e.preventDefault(); });
  return cell;
}

/* ------------------------------------------------------- ячейка группы */

// Мини-логотип для превью на карточке панели (переиспользуется из кэша — не моргает)
function miniLogo(item) {
  const wrap = el('span', { class: 'logo-wrap mini' });
  const img = getThumb(item.id, item.url, S().thumbs);
  const fallback = el('span', { class: 'logo-fallback', style: `--hue:${domainHue(item.url)}` },
    safeHost(item.url).slice(0, 1).toUpperCase());
  wrap.append(img, fallback);
  return wrap;
}

/**
 * Панель-группа на главной матрице — компактная карточка (одна ячейка).
 * Клик открывает подменю (группу как «папку» с сеткой её элементов).
 * Перетаскивание двигает панель; долгое наведение на другую панель — слияние.
 */
function groupCell(group) {
  const card = el('div', {
    class: 'group-cell group-compact',
    dataset: { groupId: group.id },
    draggable: 'true',
    style: group.pos
      ? `grid-column:${group.pos.x + 1}; grid-row:${group.pos.y + 1};`
      : '',
    title: `${group.name} — ${group.items.length} элемент(ов). Клик — открыть панель.`,
  });

  card.append(el('span', { class: 'g-accent', style: `background:${group.accent || '#7c5cff'}` }));

  const preview = el('div', { class: 'g-preview' });
  if (!group.items.length) {
    preview.append(el('span', { class: 'g-preview-empty' }, 'пусто'));
  }
  for (const it of group.items.slice(0, 4)) {
    if (it.type === 'site') preview.append(miniLogo(it));
    else preview.append(el('span', { class: 'g-preview-widget' }, '🧩'));
  }
  card.append(preview);
  card.append(el('div', { class: 'g-name-row' }, el('h2', { class: 'g-name' }, group.name)));
  card.append(el('span', { class: 'g-count' }, String(group.items.length)));

  card.addEventListener('dragstart', (e) => {
    dragging = { kind: 'group', groupId: group.id };
    dbg('dragstart: тащится панель', group.name, group.id);
    e.dataTransfer.setData(DND_TYPE, JSON.stringify(dragging));
    e.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });
  card.addEventListener('dragend', () => { dragging = null; clearHoverStack(); card.classList.remove('dragging'); });
  card.addEventListener('click', () => openGroupOverlay(group.id));

  // дроп на карточку: плитка/ссылка -> в панель; панель -> слияние (долгое наведение или отпускание)
  card.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    if (!types.includes(DND_TYPE) && !types.includes('text/uri-list')) return;
    const stack = dragging?.kind === 'group' && dragging.groupId !== group.id;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    ui.panels.querySelectorAll('.cell-hint').forEach((n) => n.remove());
    card.classList.toggle('drop-stack', stack);
    card.classList.toggle('drop-before', !stack);
    if (stack) {
      // долгое наведение панели на панель — автослияние через STACK_HOLD_MS
      if (!hoverStack || hoverStack.sourceId !== dragging.groupId || hoverStack.targetId !== group.id) {
        clearHoverStack();
        dbg('hover-stack: таймер заведён', STACK_HOLD_MS, 'мс', dragging.groupId, '->', group.id);
        hoverStack = {
          sourceId: dragging.groupId,
          targetId: group.id,
          timer: setTimeout(() => {
            hoverStack = null;
            dbg('hover-stack: таймер сработал');
            if (dragging?.kind === 'group') {
              const { groupId } = dragging;
              dragging = null;
              dbg('hover-stack: слияние', groupId, '->', group.id);
              stackGroups(groupId, group.id);
            } else {
              dbg('hover-stack: отменено, dragging не панель:', dragging);
            }
          }, STACK_HOLD_MS),
        };
      }
    } else {
      clearHoverStack();
    }
  });
  card.addEventListener('dragleave', (e) => {
    if (!card.contains(e.relatedTarget)) {
      clearHoverStack();
      card.classList.remove('drop-before', 'drop-stack');
    }
  });
  card.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    card.classList.remove('drop-before', 'drop-stack');
    dragging = null;
    clearHoverStack();
    const internal = e.dataTransfer.getData(DND_TYPE);
    if (internal) {
      const payload = JSON.parse(internal);
      if (payload.kind === 'item') moveItem(payload, group, group.items.length);
      else if (payload.kind === 'group') stackGroups(payload.groupId, group.id);
      return;
    }
    const url = e.dataTransfer.getData('text/uri-list')?.split('\n')[0] || e.dataTransfer.getData('text/plain');
    if (url && isValidUrl(url)) {
      const site = { type: 'site', id: uid(), url: normalizeUrl(url), title: titleFromUrl(url) };
      store.mutate(() => group.items.push(site));
      toast(`Добавлено в «${group.name}»`);
    }
  });

  return card;
}

/* ------------------------------------------- подменю открытой панели */

function openGroupOverlay(groupId) {
  overlayGroupId = groupId;
  renderOverlay();
}

function closeGroupOverlay() {
  overlayGroupId = null;
  renderOverlay();
}

/** Плитка сайта внутри подменю панели. */
function overlayTile(item, group) {
  if (item.type === 'widget') return overlayWidgetTile(item, group);
  const tile = el('a', {
    class: 'tile go-tile',
    href: item.url,
    title: `${item.title || ''} — ${item.url}`,
    dataset: { itemId: item.id },
  });
  const logo = el('span', { class: 'logo-wrap' });
  const img = getThumb(item.id, item.url, S().thumbs);
  const fallback = el('span', { class: 'logo-fallback', style: `--hue:${domainHue(item.url)}` },
    safeHost(item.url).slice(0, 1).toUpperCase());
  logo.append(img, fallback);
  tile.append(
    logo,
    el('span', { class: 'label' }, el('span', { class: 'label-title' }, item.title || safeHost(item.url))),
    el('span', { class: 'tile-tools' },
      el('button', { class: 'tool', title: 'Править', onClick: (e) => { e.preventDefault(); editSite(item); } }, '✎'),
      el('button', { class: 'tool danger', title: 'Убрать с панели (на сетку)', onClick: (e) => { e.preventDefault(); removeFromPanel(group, item); } }, '⤴'),
    ),
  );
  tile.addEventListener('click', (e) => { if (editMode) e.preventDefault(); });
  return tile;
}

/** Виджет внутри подменю панели. */
function overlayWidgetTile(item, group) {
  const tile = el('div', { class: 'tile go-tile go-tile-widget', dataset: { itemId: item.id } });
  const body = el('div', { class: 'widget-body' });
  tile.append(
    body,
    el('span', { class: 'tile-tools' },
      el('button', {
        class: 'tool', title: 'Настройки виджета',
        onClick: async (e) => {
          e.preventDefault();
          const next = await widgetOptions(item.kind, item.options);
          if (next !== item.options) store.mutate(() => { item.options = next; });
        },
      }, '⚙'),
      el('button', { class: 'tool danger', title: 'Убрать с панели (на сетку)', onClick: (e) => { e.preventDefault(); removeFromPanel(group, item); } }, '⤴'),
    ),
  );
  const stop = renderInto(body, item) || (() => {});
  liveCleanups.set(item.id, stop);
  return tile;
}

/** Убрать элемент с панели — он возвращается на главную сетку (из «папки» на рабочий стол). */
function removeFromPanel(group, item) {
  const label = item.type === 'site' ? (item.title || safeHost(item.url)) : `виджет «${item.kind}»`;
  store.mutate(() => {
    const i = group.items.indexOf(item);
    if (i >= 0) group.items.splice(i, 1);
    item.pos = firstFreePos();
    store.getState().sites.push(item);
  });
  toast(`«${label}» — перенесено на сетку`, {
    action: {
      label: 'Вернуть в панель',
      onClick: () => store.mutate(() => {
        const s = store.getState();
        const i = s.sites.indexOf(item);
        if (i >= 0) s.sites.splice(i, 1);
        group.items.push(item);
      }),
    },
  });
}

/** Перерисовка открытой панели-подменю (вызывается из render()). */
function renderOverlay() {
  const host = document.getElementById('group-overlay-host');
  if (!host) return;
  host.textContent = '';
  if (!overlayGroupId) return;
  const group = store.getState().groups.find((g) => g.id === overlayGroupId);
  if (!group) { overlayGroupId = null; return; }

  const overlay = el('div', { class: 'group-overlay' });
  const backdrop = el('div', { class: 'go-backdrop', onClick: closeGroupOverlay });
  const panel = el('div', { class: 'go-panel' });

  const head = el('header', { class: 'go-head' });
  head.append(
    el('span', { class: 'go-accent', style: `background:${group.accent || '#7c5cff'}` }),
    el('h2', { class: 'go-name' }, group.name),
    el('span', { class: 'go-count' }, `${group.items.length} ${plural(group.items.length, 'элемент', 'элемента', 'элементов')}`),
  );
  const actions = el('div', { class: 'go-actions' });
  actions.append(
    el('button', { class: 'btn ghost', title: 'Добавить сайт или виджет', onClick: () => addToGroup(group) }, '＋ Добавить'),
    el('button', { class: 'btn ghost', title: 'Название и цвет панели', onClick: () => editGroup(group) }, '⋮ Править'),
  );
  const lastMerge = group.merged?.[group.merged.length - 1];
  if (lastMerge) {
    actions.append(el('button', { class: 'btn ghost', title: `Вытащить «${lastMerge.name}» из панели`, onClick: () => splitMerged(group) }, '⤴ Разделить'));
  }
  actions.append(el('button', { class: 'btn ghost danger-text', title: 'Удалить панель', onClick: () => deleteGroup(group) }, '✕ Удалить'));
  actions.append(el('button', { class: 'btn ghost', title: 'Закрыть (Esc)', onClick: closeGroupOverlay }, '✕'));
  head.append(actions);
  panel.append(head);

  const body = el('div', { class: 'go-body' });
  if (!group.items.length) {
    body.append(el('div', { class: 'go-empty' }, 'Панель пуста — добавьте сайт или виджет.'));
  }
  for (const item of group.items) body.append(overlayTile(item, group));
  panel.append(body);

  // приём ссылки с панели браузера в открытую группу
  panel.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    if (!types.includes('text/uri-list') && !types.includes('text/plain')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    panel.classList.add('go-drop');
  });
  panel.addEventListener('dragleave', () => panel.classList.remove('go-drop'));
  panel.addEventListener('drop', (e) => {
    panel.classList.remove('go-drop');
    const url = e.dataTransfer.getData('text/uri-list')?.split('\n')[0] || e.dataTransfer.getData('text/plain');
    if (url && isValidUrl(url)) {
      const site = { type: 'site', id: uid(), url: normalizeUrl(url), title: titleFromUrl(url) };
      store.mutate(() => group.items.push(site));
      toast(`Добавлено в «${group.name}»`);
    }
  });

  overlay.append(backdrop, panel);
  host.append(overlay);
}

/* ------------------------------------ свободная сетка: координаты ячеек */

// Геометрия сетки и расстановка ячеек вынесены в js/grid.js (импортировано выше),
// чтобы правки drag & drop не задевали рендер и состояние.

function wireGrid() {
  let hint = null;
  const showHint = (cell) => {
    if (!hint) hint = el('div', { class: 'cell-hint', 'aria-hidden': 'true' });
    // Абсолютное позиционирование: подсветка не добавляет ряд в сетку, иначе
    // центрированная матрица «прыгает» вверх при перетаскивании в нижние ряды.
    const px = pitchX();
    hint.style.left = `${cell.x * px}px`;
    hint.style.top = `${cell.y * (CELL_H + GAP)}px`;
    hint.style.width = `${Math.max(0, px - GAP)}px`;
    hint.style.height = `${CELL_H}px`;
    ui.panels.append(hint);
  };
  const hideHint = () => hint?.remove();

  ui.panels.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    if (!types.includes(DND_TYPE) && !types.includes('text/uri-list') && !types.includes('Files')) return;
    if (e.target.closest('.group-cell')) return; // группа обрабатывает свои дропы
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    showHint(cellFromPoint(e));
  });

  ui.panels.addEventListener('dragleave', (e) => {
    if (!ui.panels.contains(e.relatedTarget)) hideHint();
  });

  ui.panels.addEventListener('drop', async (e) => {
    hideHint();
    if (e.target.closest('.group-cell')) return;
    const internal = e.dataTransfer.getData(DND_TYPE);

    if (internal) {
      e.preventDefault();
      dragging = null;
      dropOnGrid(JSON.parse(internal), cellFromPoint(e));
      return;
    }

    const file = [...(e.dataTransfer.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); await setLocalBackground(file); return; }

    const url = e.dataTransfer.getData('text/uri-list')?.split('\n')[0] || e.dataTransfer.getData('text/plain');
    if (url && isValidUrl(url)) {
      e.preventDefault();
      const cell = cellFromPoint(e);
      const site = { type: 'site', id: uid(), url: normalizeUrl(url), title: titleFromUrl(url) };
      store.mutate((s) => {
        site.pos = occupantAt(cell, site) ? firstFreePos() : cell;
        s.sites.push(site);
      });
      toast('Добавлено в сетку');
    }
  });
}

/* ------------------------------------------------------------- действия */

async function addToGroup(group, preset) {
  const choice = preset || await insertChooser(group);
  if (!choice) return;
  if (choice.type === 'widget') {
    store.mutate(() => group.items.push(createWidgetItem(choice.kind)));
    return;
  }
  const result = await siteDialog();
  if (!result) return;
  store.mutate(() => group.items.push({ type: 'site', id: uid(), ...result }));
}

async function editSite(item) {
  const result = await siteDialog(item);
  if (result) store.mutate(() => Object.assign(item, result));
}

function removeItem(group, item) {
  const collection = collectionOf(group === null || group === undefined ? 'pool' : group);
  const index = collection.indexOf(item);
  if (index < 0) return;
  store.mutate(() => collection.splice(index, 1));
  toast('Плитка удалена', {
    action: { label: 'Вернуть', onClick: () => store.mutate(() => collection.splice(index, 0, item)) },
  });
}

function moveItem(payload, target, index) {
  const found = findItem(payload.itemId);
  if (!found) return;
  const dest = collectionOf(target);
  store.mutate(() => {
    found.collection.splice(found.index, 1);
    let to = index;
    if (found.collection === dest && found.index < index) to -= 1;
    if (to < 0 || to > dest.length) to = dest.length;
    dest.splice(to, 0, found.item);
  });
}

/** Две панели наложены друг на друга — сливаем их в одну (с отменой). */
function stackGroups(sourceId, targetId) {
  if (!sourceId || !targetId || sourceId === targetId) { dbg('stackGroups: пропуск (нет id или равны)', sourceId, targetId); return; }
  const state = store.getState();
  const target = state.groups.find((g) => g.id === targetId);
  const source = state.groups.find((g) => g.id === sourceId);
  if (!target || !source) { dbg('stackGroups: группа не найдена', { sourceId, targetId, foundSource: !!source, foundTarget: !!target }); return; }
  dbg('stackGroups: склейка', source.name, '->', target.name, `(чипов: ${source.items.length})`);

  const sourceIndex = state.groups.indexOf(source);
  const sourcePos = source.pos ? { ...source.pos } : null;
  const items = [...source.items];
  const oldAccent = target.accent;

  const record = {
    id: source.id,
    name: source.name,
    accent: source.accent ?? null,
    pos: sourcePos,
    itemIds: items.map((it) => it.id),
  };

  store.mutate(() => {
    target.items.push(...items);
    if (!target.accent && source.accent) target.accent = source.accent;
    state.groups.splice(sourceIndex, 1);
    target.merged = [...(target.merged || []), record];
  });

  toast(`«${source.name}» + «${target.name}» — одна панель`, {
    action: {
      label: 'Разъединить',
      onClick: () => store.mutate((s) => {
        const ids = new Set(items.map((it) => it.id));
        target.items = target.items.filter((it) => !ids.has(it.id));
        target.accent = oldAccent;
        target.merged = (target.merged || []).filter((m) => m !== record);
        source.pos = sourcePos;
        s.groups.splice(Math.min(sourceIndex, s.groups.length), 0, source);
      }),
    },
  });
}

/** Вытащить последнюю слитую панель обратно из группы (обратная операция склейки). */
function splitMerged(group) {
  const merged = group.merged;
  if (!merged?.length) return;
  const rec = merged[merged.length - 1];
  const ids = new Set(rec.itemIds);
  const items = group.items.filter((it) => ids.has(it.id));
  if (!items.length) {
    // панель уже разобрана — просто убираем запись слияния
    store.mutate(() => { group.merged = merged.slice(0, -1); });
    return;
  }
  const pos = rec.pos && !occupantAt(rec.pos) ? rec.pos : firstFreePos();
  const restored = { id: rec.id, name: rec.name, accent: rec.accent, pos, items };
  store.mutate((s) => {
    group.items = group.items.filter((it) => !ids.has(it.id));
    group.merged = merged.slice(0, -1);
    s.groups.push(restored);
  });
  toast(`Панель «${rec.name}» вытащена из «${group.name}»`, {
    action: {
      label: 'Вернуть обратно',
      onClick: () => store.mutate((s) => {
        const i = s.groups.indexOf(restored);
        if (i >= 0) s.groups.splice(i, 1);
        group.items.push(...items);
        group.merged = [...(group.merged || []), rec];
      }),
    },
  });
}

async function addPoolSite() {
  const result = await siteDialog();
  if (!result) return;
  store.mutate((s) => s.sites.push({ type: 'site', id: uid(), pos: firstFreePos(), ...result }));
}

async function addGroup() {
  const values = await formDialog({
    title: 'Новая панель',
    okLabel: 'Создать',
    fields: [
      { name: 'name', label: 'Название группы', required: true, placeholder: 'Работа, Игры, Новости…' },
      { name: 'accent', label: 'Цвет-метка', type: 'color', value: '#7c5cff' },
    ],
  });
  if (!values) return;
  const group = { id: uid(), name: values.name.trim(), accent: values.accent, items: [], pos: firstFreePos() };
  store.mutate((s) => s.groups.push(group));
  toast(`Панель «${group.name}» создана — перетащите в неё плитки`);
}

async function editGroup(group) {
  const values = await formDialog({
    title: 'Правка панели',
    okLabel: 'Сохранить',
    fields: [
      { name: 'name', label: 'Название', value: group.name, required: true },
      { name: 'accent', label: 'Цвет-метка', type: 'color', value: group.accent || '#7c5cff' },
    ],
  });
  if (values) {
    store.mutate(() => { group.name = values.name.trim() || 'Без названия'; group.accent = values.accent; });
  }
}

async function deleteGroup(group) {
  const n = group.items.length;
  const ok = await confirmDialog('Удалить панель?', n
    ? `Группа «${group.name}» исчезнет, а ${n} сайт(ов) переедут в сетку.`
    : `Пустая панель «${group.name}» будет удалена.`);
  if (!ok) return;
  const state = store.getState();
  const index = state.groups.indexOf(group);
  const spilled = group.items.filter((it) => it.type === 'site');
  const widgets = group.items.filter((it) => it.type === 'widget');
  lastDeleted = { group, index, spilled };
  store.mutate((s) => {
    s.groups.splice(index, 1);
    s.sites.push(...spilled);
    for (const it of spilled) it.pos = firstFreePos();
  });
  toast(`Панель «${group.name}» удалена${widgets.length ? ` (виджет(ов) убрано: ${widgets.length})` : ', сайты — в сетку'}`, {
    action: {
      label: 'Отменить',
      onClick: () => store.mutate((s) => {
        s.sites = s.sites.filter((it) => !spilled.includes(it));
        s.groups.splice(index, 0, group);
      }),
    },
  });
}

async function setLocalBackground(file) {
  const id = await saveLocalImage(file);
  store.mutate((s) => {
    s.settings.background.kind = 'local';
    s.settings.background.localId = id;
  });
  toast('Фон обновлён (только на этом устройстве — картинки не синхронизируются)');
}

/* ------------------------------------------- одна вкладка (дедупликация) */

const FLAGS_KEY = 'sm:flags';

function publishFlags() {
  try {
    chrome.storage.sync.set({
      [FLAGS_KEY]: { singleTab: Boolean(store.getState().settings.singleTab) },
    });
  } catch { /* не критично */ }
}

async function enforceSingleTab() {
  try {
    if (!store.getState().settings.singleTab) return;
    if (!chrome.tabs?.getCurrent || !chrome.runtime?.getURL) return;
    const mine = await chrome.tabs.getCurrent();
    if (!mine) return;
    const older = (await chrome.tabs.query({ url: chrome.runtime.getURL('newtab.html') }))
      .filter((t) => t.id !== mine.id && t.id < mine.id);
    if (!older.length) return;
    const sameWindow = older.filter((t) => t.windowId === mine.windowId);
    const target = (sameWindow.length ? sameWindow : older).sort((a, b) => a.id - b.id)[0];
    await chrome.tabs.update(target.id, { active: true });
    await chrome.tabs.remove(mine.id);
  } catch (err) {
    console.warn('[start-menu] дедупликация вкладок не удалась', err);
  }
}

/* ------------------------- добавление текущей страницы из контекстного меню */

const PENDING_KEY = ['sm:pending', 'add'].join('-');

async function processPendingAdd() {
  if (!chrome.storage?.local?.get) return;
  const stored = await chrome.storage.local.get(PENDING_KEY);
  const pending = stored[PENDING_KEY];
  if (!pending?.url) return;
  if (Date.now() - (pending.ts || 0) > 5 * 60_000) {
    chrome.storage.local.remove(PENDING_KEY);
    return;
  }
  await chrome.storage.local.remove(PENDING_KEY);
  await addSiteToChosenPanel(pending);
}

async function addSiteToChosenPanel({ url, title }) {
  const groups = store.getState().groups;
  const options = groups.map((g) => ({ value: g.id, label: g.name }));
  options.push({ value: 'pool', label: 'Сетка (без группы)' });
  options.push({ value: '__new__', label: '＋ Новая панель…' });
  const values = await formDialog({
    title: 'Добавить сайт',
    okLabel: 'Добавить',
    fields: [
      { name: 'groupId', label: 'Куда', type: 'select', value: options[0].value, options },
      { name: 'title', label: 'Название плитки', value: title || titleFromUrl(url) },
    ],
  });
  if (!values) return;

  let group = store.getState().groups.find((g) => g.id === values.groupId);
  if (values.groupId === '__new__') {
    const created = await formDialog({
      title: 'Новая панель',
      okLabel: 'Создать',
      fields: [{ name: 'name', label: 'Название группы', required: true, value: 'Новая панель' }],
    });
    if (!created) return;
    group = { id: uid(), name: created.name.trim() || 'Без названия', accent: null, items: [], pos: firstFreePos() };
    store.mutate((s) => s.groups.push(group));
  }

  const name = values.title || titleFromUrl(url);
  const site = { type: 'site', id: uid(), url, title: name };
  const where = group ? `«${group.name}»` : 'сетку';
  store.mutate((s) => {
    if (group) group.items.push(site);
    else { site.pos = firstFreePos(); s.sites.push(site); }
  });
  toast(`«${name}» добавлен в ${where}`);
}

/* --------------------------------------------------------- режим правки */

function setEditMode(on) {
  editMode = on;
  document.body.dataset.edit = on ? 'on' : 'off';
  ui.editBtn.classList.toggle('active', on);
  ui.editBtn.title = on ? 'Завершить правку' : 'Режим правки (Ctrl+Shift+E)';
  render();
}

/* ---------------------------------------------------------------- рендер */

function render() {
  runCleanups();
  ui.panels.textContent = '';
  const state = store.getState();
  ui.panels.style.gridTemplateColumns = `repeat(${COLS}, minmax(0, 1fr))`;

  for (const item of state.sites) ui.panels.append(siteCell(item));
  for (const group of state.groups) ui.panels.append(groupCell(group));

  if (editMode) {
    // в режиме правки показываем все свободные слоты матрицы пунктиром;
    // кнопка «＋ панель» занимает первый свободный слот
    const taken = new Set();
    for (const it of [...state.sites, ...state.groups]) {
      if (it.pos) taken.add(`${it.pos.x},${it.pos.y}`);
    }
    let firstFree = null;
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (taken.has(`${x},${y}`)) continue;
        const style = `grid-column:${x + 1}; grid-row:${y + 1};`;
        if (!firstFree) {
          firstFree = { x, y };
          ui.panels.append(el('button', {
            class: 'add-cell', title: 'Создать панель-группу', onClick: addGroup,
            style,
          }, el('span', {}, '＋ панель')));
        } else {
          ui.panels.append(el('div', {
            class: 'empty-slot', 'aria-hidden': 'true', style,
          }));
        }
      }
    }
  }

  ui.empty.hidden = state.groups.length > 0 || state.sites.length > 0;
  syncBackground(state.settings.background);
  renderOverlay();
  renderStatus();
}

async function syncBackground(bg) {
  const signature = JSON.stringify(bg);
  if (signature === lastBgSignature) return;
  lastBgSignature = signature;
  document.body.dataset.bgSkipVignette = (bg.kind === 'preset' && (bg.preset === 'paper')) ? '1' : '0';
  await applyBackground(bg, document.body);
}

async function renderStatus() {
  try {
    const { inUse, quota } = await store.usage();
    const pct = Math.round((inUse / quota) * 100);
    const { groups, sites } = store.getState();
    const size = inUse < 10240 ? (inUse / 1024).toFixed(1) + ' КБ' : Math.round(inUse / 1024) + ' КБ';
    const parts = [];
    if (sites.length) parts.push(`${sites.length} ${plural(sites.length, 'сайт', 'сайта', 'сайтов')}`);
    if (groups.length) parts.push(`${groups.length} ${plural(groups.length, 'панель', 'панели', 'панелей')}`);
    ui.status.textContent = `${parts.join(' · ') || 'пусто'} · синхронизация: ${size} из 100 КБ (${pct}%)`;
    const account = await store.syncAccount();
    ui.syncChip.textContent = account ? '☁ ' + account.split('@')[0] : '☁ offline';
    ui.syncChip.classList.toggle('warn', !account);
    ui.syncChip.title = account
      ? `Конфиг синхронизируется через аккаунт ${account}`
      : 'Войдите в Chrome под аккаунтом Google — конфиг начнёт синхронизироваться';
  } catch { /* не критично */ }
}

/* --------------------------------------------------------- настройки */

function buildPresetGrid() {
  const grid = document.getElementById('preset-row');
  grid.textContent = '';
  for (const [key, preset] of Object.entries(PRESETS)) {
    const btn = el('button', {
      class: 'preset', style: `background:${preset.css}`, title: preset.name, 'data-preset': key,
    });
    btn.addEventListener('click', () => {
      store.mutate((s) => { s.settings.background.preset = key; s.settings.background.kind = 'preset'; });
      markDrawerControls();
      render();
    });
    grid.append(btn);
  }
}

function wireDrawer() {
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
    if (e.target.checked) enforceSingleTab();
  });
  document.getElementById('set-thumbs').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.thumbs = e.target.value; });
    render();
  });

  document.getElementById('bg-kind').addEventListener('change', (e) => {
    store.mutate((s) => { s.settings.background.kind = e.target.value; });
    markDrawerControls();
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
    markDrawerControls();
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

  document.getElementById('btn-seed')?.addEventListener('click', async () => {
    const granted = await chrome.permissions.request({ permissions: ['history'] });
    if (!granted) { toast('Нужно разрешение на историю, чтобы подставить частые сайты'); return; }
    const items = await chrome.history.search({ text: '', maxResults: 200, startTime: 0 });
    const ranked = items.filter((i) => i.url.startsWith('http') && i.title)
      .sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0))
      .slice(0, 12);
    if (!ranked.length) { toast('История пуста'); return; }
    store.mutate((s) => {
      for (const i of ranked) {
        if (!s.sites.some((x) => x.url === i.url)) {
          s.sites.push({ type: 'site', id: uid(), url: i.url, title: i.title.slice(0, 30), pos: firstFreePos() });
        }
      }
    });
    toast(`Добавлено ${ranked.length} сайтов в сетку`);
  });
}

function markDrawerControls() {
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

function applyTheme() {
  const theme = store.getState().settings.theme;
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.body.dataset.titles = store.getState().settings.showTitles ? 'on' : 'off';
}

/* --------------------------------------------------------------- boot */

function wireGlobal() {
  ui.editBtn.addEventListener('click', () => setEditMode(!editMode));
  ui.settingsBtn.addEventListener('click', () => {
    markDrawerControls();
    ui.drawer.classList.add('open');
  });
  ui.drawerClose.addEventListener('click', () => ui.drawer.classList.remove('open'));
  ui.drawer.addEventListener('click', (e) => { if (e.target === ui.drawer) ui.drawer.classList.remove('open'); });

  document.getElementById('btn-add-site').addEventListener('click', addPoolSite);
  document.getElementById('btn-empty-add').addEventListener('click', addPoolSite);
  document.getElementById('btn-add-group')?.addEventListener('click', addGroup);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (overlayGroupId) { closeGroupOverlay(); return; }
      ui.drawer.classList.remove('open');
      if (editMode) setEditMode(false);
    }
    if (e.key === 'e' && (e.ctrlKey || e.metaKey) && e.shiftKey) { e.preventDefault(); setEditMode(!editMode); }
  });

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(render, 150);
  });
  wireGrid();
}

export async function boot() {
  await store.init();
  bindPanels(() => ui.panels);
  applyTheme();
  buildPresetGrid();
  wireDrawer();
  wireGlobal();
  render();

  store.subscribe(() => { render(); });
  store.onError((message) => toast(message, { type: 'error', timeout: 9000 }));

  publishFlags();
  enforceSingleTab();
  processPendingAdd();
  chrome.storage?.local?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes[PENDING_KEY]?.newValue) processPendingAdd();
  });

  renderStatus();
  setInterval(renderStatus, 30_000);
}

boot().catch((err) => {
  console.error('[start-menu] boot failed', err);
  toast('Ошибка запуска: ' + err.message, { type: 'error', timeout: 0 });
});
