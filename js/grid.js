/**
 * Grid geometry and cell placement for the Start Menu matrix.
 *
 * Фиксированная матрица 6×5. Pure logic, decoupled from DOM and rendering:
 * fixes to drag & drop placement happen here and cannot break rendering/state.
 * The only DOM touchpoint is the panels element, injected via bindPanels().
 */
import * as store from './store.js';

export const COLS = 6;
export const ROWS = 5;
export const GAP = 14;
export const CELL_H = 96;

let getPanels = () => null;

/** app.js injects a getter for the grid container element. */
export function bindPanels(getter) {
  getPanels = getter;
}

export const pitchX = () => (getPanels().clientWidth - GAP * (COLS - 1)) / COLS + GAP;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

/** Screen point -> cell coordinates (clamped to the 6×5 matrix). */
export function cellFromPoint(e) {
  const rect = getPanels().getBoundingClientRect();
  const x = Math.floor((e.clientX - rect.left) / pitchX());
  const y = Math.floor((e.clientY - rect.top) / (CELL_H + GAP));
  return { x: clamp(x, 0, COLS - 1), y: clamp(y, 0, ROWS - 1) };
}

/** Look up a placed item by id across the pool and all groups. */
export function allPlaced() {
  const s = store.getState();
  return [...s.sites, ...s.groups];
}

export function occupantAt(cell, except) {
  return allPlaced().find((o) => o !== except && o.pos
    && o.pos.x === cell.x && o.pos.y === cell.y);
}

export function firstFreePos() {
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (!occupantAt({ x, y })) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

/** Move an object to a cell; swap with the occupant (works for pos-less objects too). */
export function placeAt(obj, cell) {
  const occupant = occupantAt(cell, obj);
  const from = obj.pos ? { ...obj.pos } : null;
  const displaced = occupant && !from ? firstFreePos() : null;
  store.mutate(() => {
    obj.pos = { ...cell };
    if (occupant && from) occupant.pos = { ...from };
    else if (occupant && displaced) occupant.pos = { ...displaced };
  });
}

/** Handle a drop onto the grid for either kind of payload. */
export function dropOnGrid(payload, cell) {
  const state = store.getState();
  if (payload.kind === 'group') {
    // группа ведёт себя как обычная панель: переезд/своп, без вставок со сдвигом
    const g = state.groups.find((x) => x.id === payload.groupId);
    if (g) placeAt(g, cell);
    return;
  }
  // плитка из пула — просто переезд
  const pool = state.sites.find((x) => x.id === payload.itemId);
  if (pool) { placeAt(pool, cell); return; }
  // плитка внутри панели — разгруппировываем и ставим на сетку
  for (const g of state.groups) {
    const inGroup = g.items.find((x) => x.id === payload.itemId);
    if (inGroup) {
      store.mutate(() => {
        const i = g.items.indexOf(inGroup);
        if (i >= 0) g.items.splice(i, 1);
        inGroup.pos = null;
        state.sites.push(inGroup);
      });
      placeAt(inGroup, cell);
      return;
    }
  }
}