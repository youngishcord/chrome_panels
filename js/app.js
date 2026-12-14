/**
 * Точка входа стартовой страницы (speed-dial дизайн по макету Stitch).
 *
 * Единая плоская сетка ячеек: белые плитки сайтов + полупрозрачные
 * glass-карточки групп с мини-чипами. Модель данных: state.sites (плитки
 * вне групп) и state.groups (панели). Синк — через Google Drive (appDataFolder), без своего сервера.
 *
 * Код разнесён по зонам ответственности, чтобы правки одной не задевали другие:
 *   grid.js      — геометрия матрицы и расстановка ячеек
 *   tiles.js     — сборка DOM плиток сайта
 *   merge.js     — слияние и разделение панелей (операции над состоянием)
 *   drawer.js    — ящик настроек
 *   quickadd.js  — добавление из контекстного меню (sw.js -> storage.local)
 *   singletab.js — режим «одна вкладка» (помещенный рядом со sw.js контроль)
 */

import * as store from './store.js';
import * as updates from './updates.js';
import {
  bindPanels, COLS, ROWS, GAP, CELL_H, pitchX, cellFromPoint,
  firstFreePos, occupantAt, dropOnGrid, placeAt,
} from './grid.js';
import { applyBackground } from './background.js';
import { siteTile, logoNode, urlFromTransfer, createSiteFromUrl } from './tiles.js';
import { stackGroups, splitMerged, groupTilesById } from './merge.js';
import { applyTheme, wireDrawer, refreshControls, buildPresetGrid, addBackgroundFile, syncImageList, syncImageHighlight } from './drawer.js';
import { publishFlags } from './singletab.js';
import { processPendingAdd, PENDING_KEY } from './quickadd.js';
import { siteDialog, formDialog, confirmDialog, insertChooser } from './dialog.js';
import { safeHost } from './thumbs.js';
import { iconNode, hydrateStaticIcons } from './icons.js';
import { toast } from './toast.js';
import { createWidgetItem, renderInto, widgetOptions } from './widgets.js';
import { el, isValidUrl, uid, dbg } from './util.js';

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
const liveCleanups = new Map(); // stop()-функции живых виджетов
let overlayGroupId = null;      // id открытой панели-подменю (или null)
let lastBgSignature = null;     // не перенаваживать фон без изменения настроек
let slideTimer = null;          // таймер автосмены слайд-шоу
let dragging = null; // { kind: 'item' | 'group', ... } — кто сейчас тащится (.getData в dragover недоступен)

// Удержание плитки/панели друг на друге STACK_HOLD_MS «взводит» слияние,
// которое подтверждается отпусканием; быстрое перетаскивание — обычный переезд.
const STACK_HOLD_MS = 800;
let hoverStack = null; // { sourceId, targetId, armed, timer } — панель на панели
let hoverTiles = null; // { sourceId, targetId, armed, timer } — плитка на плитке
function clearHoverStack() {
  if (hoverStack) { clearTimeout(hoverStack.timer); hoverStack = null; }
}
function clearHoverTiles() {
  if (hoverTiles) { clearTimeout(hoverTiles.timer); hoverTiles = null; }
}

/* --------------------------------------------------------- отладка */

// Ручные тест-хуки для DevTools (на странице newtab.html):
//   __SM_DEBUG = true              — включить логи drag/merge
//   __sm.stackGroups(idA, idB)     — проверить слияние панелей напрямую
//   __sm.groupTiles(idA, idB)      — проверить слияние плиток в панель
//   __sm.splitMerged(groupObj)     — проверить разделение
//   __sm.dragging / __sm.hoverStack / __sm.hoverTiles / __sm.state()
window.__sm = {
  store,
  updates, // отладка: __sm.updates.checkForUpdate({ force: true })
  stackGroups,
  splitMerged,
  groupTiles: groupTilesById,
  openGroupOverlay,
  closeGroupOverlay,
  get dragging() { return dragging; },
  get hoverStack() { return hoverStack; },
  get hoverTiles() { return hoverTiles; },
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

/** В режиме правки клик по плитке не открывает сайт, а выделяет/перетаскивает. */
function blockClickInEditMode(tile) {
  tile.addEventListener('click', (e) => { if (editMode) e.preventDefault(); });
  return tile;
}

/* --------------------------------------------------------- ячейка сайта */

function siteCell(item) {
  const cell = siteTile(item, [
    // удаления на сетке нет (мисклик) — кнопка «Удалить» живёт в диалоге «Править»
    el('button', { class: 'tool', title: 'Править', onClick: (e) => { e.preventDefault(); editSite(item, () => removeItem(null, item)); } },
      iconNode('pencil', 12)),
  ], {
    dataset: { itemId: item.id, groupId: '' },
    style: item.pos ? `grid-column:${item.pos.x + 1}; grid-row:${item.pos.y + 1};` : '',
  });
  cell.draggable = true;
  blockClickInEditMode(cell);

  cell.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    dragging = { kind: 'item', groupId: null, itemId: item.id };
    e.dataTransfer.setData(DND_TYPE, JSON.stringify(dragging));
    e.dataTransfer.effectAllowed = 'move';
    cell.classList.add('dragging');
  });
  cell.addEventListener('dragend', () => {
    dragging = null;
    clearHoverTiles();
    cell.classList.remove('dragging');
  });

  // плитка на плитку — удержание STACK_HOLD_MS взводит слияние, подтверждение — отпускание
  cell.addEventListener('dragover', (e) => {
    if (dragging?.kind !== 'item' || dragging.itemId === item.id) return;
    if (![...e.dataTransfer.types].includes(DND_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (hoverTiles && hoverTiles.sourceId === dragging.itemId && hoverTiles.targetId === item.id) {
      cell.classList.toggle('drop-stack', hoverTiles.armed);
      return;
    }
    clearHoverTiles();
    hoverTiles = {
      sourceId: dragging.itemId,
      targetId: item.id,
      armed: false,
      timer: setTimeout(() => {
        if (!hoverTiles) return;
        hoverTiles.armed = true;
        cell.classList.add('drop-stack');
      }, STACK_HOLD_MS),
    };
  });
  cell.addEventListener('dragleave', (e) => {
    cell.classList.remove('drop-stack');
    if (!cell.contains(e.relatedTarget)) clearHoverTiles();
  });
  return cell;
}

/* ------------------------------------------------------- ячейка группы */

/**
 * Панель-группа на главной матрице — компактная карточка (одна ячейка).
 * Клик открывает подменю (группу как «папку» с сеткой её элементов).
 * Перетаскивание двигает панель; удержание на другой панели + отпускание — слияние.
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
    if (it.type === 'site') preview.append(logoNode(it, true));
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

  // дроп на карточку: плитка/ссылка -> в панель; панель -> слияние (после удержания + отпускание)
  card.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    if (!types.includes(DND_TYPE) && !types.includes('text/uri-list')) return;
    const stack = dragging?.kind === 'group' && dragging.groupId !== group.id;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    ui.panels.querySelectorAll('.cell-hint').forEach((n) => n.remove());
    card.classList.toggle('drop-before', !stack);
    if (stack) {
      if (hoverStack && hoverStack.sourceId === dragging.groupId && hoverStack.targetId === group.id) {
        card.classList.toggle('drop-stack', hoverStack.armed);
      } else {
        clearHoverStack();
        hoverStack = {
          sourceId: dragging.groupId,
          targetId: group.id,
          armed: false,
          timer: setTimeout(() => {
            if (!hoverStack) return;
            hoverStack.armed = true;
            card.classList.add('drop-stack');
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
    // слияние только если слияние «взведено» удержанием и отпускаем на этой же карточке
    const armedStack = Boolean(hoverStack?.armed)
      && dragging?.kind === 'group'
      && hoverStack.sourceId === dragging.groupId
      && hoverStack.targetId === group.id;
    dragging = null;
    clearHoverStack();
    clearHoverTiles();
    const internal = e.dataTransfer.getData(DND_TYPE);
    if (internal) {
      const payload = JSON.parse(internal);
      if (payload.kind === 'item') moveItem(payload, group, group.items.length);
      else if (payload.kind === 'group' && armedStack) stackGroups(payload.groupId, group.id);
      else if (payload.kind === 'group') {
        // быстрое перетаскивание — переезд/свап местами, без слияния
        const g = store.getState().groups.find((x) => x.id === payload.groupId);
        if (g && group.pos) placeAt(g, { ...group.pos });
      }
      return;
    }
    const url = urlFromTransfer(e);
    if (url && isValidUrl(url)) {
      const site = createSiteFromUrl(url);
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
  const tile = siteTile(item, [
    el('button', { class: 'tool', title: 'Править', onClick: (e) => { e.preventDefault(); editSite(item, () => removeItem(group, item)); } },
      iconNode('pencil', 12)),
    el('button', { class: 'tool danger', title: 'Убрать с панели (на сетку)', onClick: (e) => { e.preventDefault(); removeFromPanel(group, item); } },
      iconNode('ungroup', 12)),
  ]);
  return blockClickInEditMode(tile);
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
      }, iconNode('gear', 12)),
      el('button', { class: 'tool danger', title: 'Убрать с панели (на сетку)', onClick: (e) => { e.preventDefault(); removeFromPanel(group, item); } },
        iconNode('ungroup', 12)),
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
    el('button', { class: 'btn ghost', title: 'Добавить сайт или виджет', onClick: () => addToGroup(group) },
      iconNode('plus', 13), ' Добавить'),
    el('button', { class: 'btn ghost', title: 'Название и цвет панели', onClick: () => editGroup(group) },
      iconNode('dots', 13), ' Править'),
  );
  const lastMerge = group.merged?.[group.merged.length - 1];
  if (lastMerge) {
    actions.append(el('button', { class: 'btn ghost', title: `Вытащить «${lastMerge.name}» из панели`, onClick: () => splitMerged(group) },
      iconNode('ungroup', 13), ' Разделить'));
  }
  actions.append(el('button', { class: 'btn ghost danger-text', title: 'Удалить панель', onClick: () => deleteGroup(group) },
    iconNode('trash', 13), ' Удалить'));
  actions.append(el('button', { class: 'btn ghost', title: 'Закрыть (Esc)', onClick: closeGroupOverlay },
    iconNode('close', 13)));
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
    const url = urlFromTransfer(e);
    if (url && isValidUrl(url)) {
      const site = createSiteFromUrl(url);
      store.mutate(() => group.items.push(site));
      toast(`Добавлено в «${group.name}»`);
    }
  });

  overlay.append(backdrop, panel);
  host.append(overlay);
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

async function editSite(item, onDelete) {
  const result = await siteDialog(item, { onDelete });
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
    ],
  });
  if (!values) return;
  // accent = null — цвет-метка по умолчанию; задать вручную можно через «Править»
  const group = { id: uid(), name: values.name.trim(), accent: null, items: [], pos: firstFreePos() };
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
    // удаление спрятано здесь: подальше от основных кнопок + своё подтверждение
    extra: { label: 'Удалить панель', icon: 'trash', onClick: () => deleteGroup(group) },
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
          }, iconNode('plus', 12), ' панель'));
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
  scheduleSlide(bg);
  syncImageList(bg); // список в ящике настроек живёт сам по себе
  const signature = JSON.stringify(bg);
  if (signature === lastBgSignature) return;
  lastBgSignature = signature;
  document.body.dataset.bgSkipVignette = (bg.kind === 'preset' && (bg.preset === 'paper')) ? '1' : '0';
  await applyBackground(bg, document.body);
  syncImageHighlight(bg);
}

/**
 * Авто-смена слайд-шоу каждые N минут. Порядок: случайная картинка (не
 * текущая) — по умолчанию; при bg.random === false — следующая по списку.
 */
function scheduleSlide(bg) {
  clearInterval(slideTimer);
  slideTimer = null;
  if (bg.kind !== 'images' || !bg.auto || (bg.images || []).length < 2) return;
  slideTimer = setInterval(() => {
    store.mutate((s) => {
      const b = s.settings.background;
      if (b.images.length < 2) return;
      if (b.random === false) {
        b.current = ((b.current | 0) + 1) % b.images.length; // по очереди
      } else {
        let i = b.current | 0;
        while (i === (b.current | 0)) i = Math.floor(Math.random() * b.images.length);
        b.current = i;
      }
    });
  }, Math.max(1, bg.everyMin || 10) * 60_000);
}

async function renderStatus() {
  try {
    const { bytes } = await store.usage();
    const { groups, sites } = store.getState();
    const size = bytes < 10240 ? (bytes / 1024).toFixed(1) + ' КБ' : Math.round(bytes / 1024) + ' КБ';
    const parts = [];
    if (sites.length) parts.push(`${sites.length} ${plural(sites.length, 'сайт', 'сайта', 'сайтов')}`);
    if (groups.length) parts.push(`${groups.length} ${plural(groups.length, 'панель', 'панели', 'панелей')}`);
    ui.status.textContent = `${parts.join(' · ') || 'пусто'} · конфиг: ${size}`;
    const sync = await store.syncAccount();
    const email = sync.email || '';
    ui.syncChip.textContent = '';
    ui.syncChip.append(
      iconNode('cloud', 20),
      document.createTextNode(email && sync.available
        ? ` ${email.split('@')[0]}`
        : (sync.available ? ' синхр.' : sync.configured ? 'войти' : 'нет синка')),
    );
    ui.syncChip.classList.toggle('warn', !sync.available);
    ui.syncChip.title = sync.available
      ? (email ? `Конфиг синхронизируется через Google Drive аккаунта ${email}` : 'Вход выполнен — конфиг синхронизируется через Google Drive')
      : sync.configured
        ? 'Нажмите, чтобы войти в Google-аккаунт — конфиг начнёт синхронизироваться через Google Drive'
        : 'Синхронизация не настроена: впишите client_id OAuth-клиента в manifest.json (поле oauth2)';
  } catch { /* не критично */ }
}

/* --------------------------------------------------------- сетка: drop */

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
    const stackTarget = hoverTiles?.armed ? hoverTiles.targetId : null; // отпустили после удержания на плитке — объединяем
    clearHoverTiles();
    if (e.target.closest('.group-cell')) return;
    const internal = e.dataTransfer.getData(DND_TYPE);

    if (internal) {
      e.preventDefault();
      dragging = null;
      const payload = JSON.parse(internal);
      if (payload.kind === 'item' && stackTarget && stackTarget !== payload.itemId) {
        groupTilesById(payload.itemId, stackTarget);
        return;
      }
      dropOnGrid(payload, cellFromPoint(e));
      return;
    }

    const file = [...(e.dataTransfer.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); await addBackgroundFile(file); return; }

    const url = urlFromTransfer(e);
    if (url && isValidUrl(url)) {
      e.preventDefault();
      const cell = cellFromPoint(e);
      const site = createSiteFromUrl(url);
      store.mutate((s) => {
        site.pos = occupantAt(cell, site) ? firstFreePos() : cell;
        s.sites.push(site);
      });
      toast('Добавлено в сетку');
    }
  });
}

/* --------------------------------------------------------- глобальный UI */

function wireGlobal() {
  ui.editBtn.addEventListener('click', () => setEditMode(!editMode));
  // чип синхронизации: клик по «войти» — интерактивный вход в Google
  ui.syncChip.addEventListener('click', async () => {
    if (!ui.syncChip.classList.contains('warn')) return; // синк уже работает
    await store.signIn();
    renderStatus();
  });
  ui.settingsBtn.addEventListener('click', () => {
    refreshControls();
    ui.drawer.classList.add('open');
  });
  ui.drawerClose.addEventListener('click', () => ui.drawer.classList.remove('open'));
  ui.drawer.addEventListener('click', (e) => { if (e.target === ui.drawer) ui.drawer.classList.remove('open'); });

  document.getElementById('btn-add-site').addEventListener('click', addPoolSite);
  document.getElementById('btn-empty-add').addEventListener('click', addPoolSite);
  document.getElementById('btn-add-group')?.addEventListener('click', addGroup);

  // блок «О расширении»: версия, ссылка на релизы, кнопка обновления.
  // Авто-установка внутри расширения убрана (Defender детектит её код как
  // Trojan:Win32/Fauppod.A!cl — код в ветке «auto-updater»). Кнопка вместо
  // этого запускает git-скрипт (update.ps1) через обработчик протокола
  // startmenu-update:// — регистрируется один раз: install-update-handler.ps1.
  try {
    document.getElementById('about-version').textContent = chrome.runtime.getManifest().version;
    document.getElementById('about-releases').href = updates.REPO_URL + '/releases';
  } catch { /* манифест недоступен — блок остаётся пустым */ }
  document.getElementById('btn-check-update').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Проверяю…';
    try {
      const res = await updates.checkForUpdate({ force: true, silent: true });
      if (!res) {
        toast('Установлена последняя версия');
        return;
      }
      // Запуск git-скрипта через custom-protocol handler. Если обработчик
      // не зарегистрирован, Chrome просто не откроет ссылку — останется
      // ручной способ (zip из релиза) и подсказка в настройках.
      window.open('startmenu-update://update');
      toast(`Запускаю обновление до ${res.version} — окно скрипта откроется отдельно`, { timeout: 8000 });
    } catch (err) {
      toast('Не удалось проверить обновления: ' + (err?.message || err), { type: 'error', timeout: 9000 });
    } finally {
      btn.disabled = false;
      btn.textContent = 'Проверить обновления';
    }
  });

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

/* --------------------------------------------------------------- boot */

export async function boot() {
  hydrateStaticIcons(); // data-icon в статической разметке (topbar, кнопки)
  await store.init();
  bindPanels(() => ui.panels);
  applyTheme();
  buildPresetGrid(render);
  wireDrawer(render, renderStatus);
  wireGlobal();
  render();

  store.subscribe(() => { render(); });
  store.onError((message) => toast(message, { type: 'error', timeout: 9000 }));

  publishFlags();
  processPendingAdd();
  // заявка на добавление: событие хранилища ИЛИ явное сообщение от worker'а
  chrome.storage?.local?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes[PENDING_KEY]?.newValue) processPendingAdd();
  });
  chrome.runtime?.onMessage?.addListener((msg) => {
    if (msg?.type === 'sm-pending-add') processPendingAdd();
  });

  renderStatus();
  setInterval(renderStatus, 30_000);

  // проверка обновлений через GitHub Releases — не блокирует отрисовку;
  // при найденном обновлении кнопка становится «Обновить до X.Y.Z»
  updates.checkForUpdate().then((res) => {
    if (res) {
      const btn = document.getElementById('btn-check-update');
      if (btn) btn.textContent = `Обновить до ${res.version}`;
    }
  }).catch(() => {});
}

boot().catch((err) => {
  console.error('[start-menu] boot failed', err);
  toast('Ошибка запуска: ' + err.message, { type: 'error', timeout: 0 });
});
