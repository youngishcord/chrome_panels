/**
 * Grid geometry and cell placement for the Start Menu matrix.
 *
 * Pure logic, decoupled from DOM and rendering: fixes to drag & drop
 * placement happen here and cannot break rendering/state code.
 * The only DOM touchpoint is the panels element, injected via bindPanels().
 */
import * as store from './store.js';

export const GAP = 14;
export const CELL_H = 96;

let cols = 8;
let getPanels = () => null;

/** app.js injects a getter for the grid container element. */
export function bindPanels(getter) {
  getPanels = getter;
}

export const getCols = () => cols;

export const pitchX = () => (getPanels().clientWidth - GAP * (cols - 1)) / cols + GAP;

/** Screen point -> cell coordinates (clamped to the grid). */
export function cellFromPoint(e) {
  const rect = getPanels().getBoundingClientRect();
  const x = Math.floor((e.clientX - rect.left) / pitchX());
  const y = Math.floor((e.clientY - rect.top) / (CELL_H + GAP));
  return {
    x: Math.max(0, Math.min(cols - 1, Number.isFinite(x) ? x : 0)),
    y: Math.max(0, Number.isFinite(y) ? y : 0),
  };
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
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < cols; x++) {
      if (!occupantAt({ x, y })) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

/** Move an object to a cell; swap with the occupant, or push it out if empty. */
export function placeAt(obj, cell) {
  if (!obj.pos && occupantAt(cell, obj)) {
    store.mutate(() => { obj.pos = { ...firstFreePos() }; });
    return;
  }
  const occupant = occupantAt(cell, obj);
  const from = obj.pos ? { ...obj.pos } : null;
  store.mutate(() => {
    if (occupant && from) occupant.pos = { ...from };
    obj.pos = { ...cell };
  });
}

export const posKey = (p) => p.y * 1000 + p.x;

export function nextCell(cell) {
  return cell.x + 1 < cols
    ? { x: cell.x + 1, y: cell.y }
    : { x: 0, y: cell.y + 1 };
}

export function nextFreeCell(start, occupied) {
  let c = { ...start };
  for (let guard = 0; guard < cols * 200; guard++) {
    if (!occupied.has(`${c.x},${c.y}`)) return c;
    c = nextCell(c);
  }
  return c;
}

export function hasPanelsNear(cell) {
  return store.getState().groups.some((g) => g.pos
    && Math.abs(g.pos.y - cell.y) <= 1 && Math.abs(g.pos.x - cell.x) <= 1);
}

/** Insert a panel at a cell, shifting everything after it like text insertion. */
export function insertGroupAt(group, cell) {
  const others = allPlaced()
    .filter((o) => o !== group && o.pos)
    .sort((a, b) => posKey(a.pos) - posKey(b.pos));
  const key = posKey(cell);
  const moving = others.filter((o) => posKey(o.pos) >= key);
  const occupied = new Set(others
    .filter((o) => posKey(o.pos) < key)
    .map((o) => `${o.pos.x},${o.pos.y}`));

  store.mutate(() => {
    group.pos = { ...cell };
    occupied.add(`${cell.x},${cell.y}`);
    let cursor = nextCell(cell);
    for (const obj of moving) {
      const dest = nextFreeCell(cursor, occupied);
      obj.pos = dest;
      occupied.add(`${dest.x},${dest.y}`);
      cursor = nextCell(dest);
    }
  });
}

/** Handle a drop onto the grid for either kind of payload. */
export function dropOnGrid(payload, cell) {
  const state = store.getState();
  if (payload.kind === 'group') {
    const g = state.groups.find((x) => x.id === payload.groupId);
    if (g) {
      if (hasPanelsNear(cell)) insertGroupAt(g, cell);
      else placeAt(g, cell); // пустое место вдали от панелей — просто переезд
    }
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

/** Refit the column count for the current width and reflow everything. */
export function fitColumns() {
  const w = getPanels().clientWidth;
  const target = Math.max(4, Math.min(8, Math.floor((w + GAP) / (150 + GAP))));
  if (target === cols || w === 0) return;
  cols = target;
  const items = allPlaced().filter((o) => o.pos)
    .sort((a, b) => a.pos.y - b.pos.y || a.pos.x - b.pos.x);
  store.mutate(() => {
    items.forEach((o, i) => { o.pos = { x: i % cols, y: Math.floor(i / cols) }; });
  });
}