/**
 * Слияние и разделение панелей — чистые операции над состоянием.
 *
 * «Панели, наложенные друг на друга»: перетаскивание одной панели на другую
 * (дроп или долгое наведение) сливает их в одну. Слияние обратимо: запись
 * о нём кладётся в group.merged, из него же splitMerged вытаскивает панель.
 */

import * as store from './store.js';
import { toast } from './toast.js';
import { dbg, uid } from './util.js';
import { safeHost } from './thumbs.js';
import { occupantAt, firstFreePos } from './grid.js';

const labelOf = (item) => item.title || safeHost(item.url);

/**
 * Плитки на сетке, наведённые одна на другую ( долгое наведение при перетаскивании),
 * — объединяются в новую панель с плитками обеих сторон (с отменой).
 * Панель встаёт на место наведённой (целевой) плитки и получает нейтральное имя,
 * которое можно поменять через «Править».
 */
export const NEW_GROUP_NAME = 'Новая группа';

export function groupTilesById(sourceId, targetId) {
  if (!sourceId || !targetId || sourceId === targetId) return;
  const state = store.getState();
  const source = state.sites.find((it) => it.id === sourceId);
  const target = state.sites.find((it) => it.id === targetId);
  if (!source || !target) {
    dbg('groupTiles: плитка не найдена', { sourceId, targetId, foundSource: !!source, foundTarget: !!target });
    return;
  }

  const name = NEW_GROUP_NAME;
  const pos = target.pos ? { ...target.pos } : (source.pos ? { ...source.pos } : firstFreePos());
  const sourcePos = source.pos ? { ...source.pos } : null;
  const targetPos = target.pos ? { ...target.pos } : null;
  const group = { id: uid(), name, accent: null, pos, items: [source, target] };

  store.mutate(() => {
    state.sites = state.sites.filter((it) => it.id !== sourceId && it.id !== targetId);
    source.pos = null;
    target.pos = null;
    state.groups.push(group);
  });

  toast(`«${labelOf(source)}» + «${labelOf(target)}» — панель «${name}»`, {
    action: {
      label: 'Разделить',
      onClick: () => store.mutate((s) => {
        const i = s.groups.indexOf(group);
        if (i >= 0) s.groups.splice(i, 1);
        source.pos = sourcePos;
        target.pos = targetPos;
        s.sites.push(source, target);
      }),
    },
  });
}

/** Две панели наложены друг на друга — сливаем их в одну (с отменой). */
export function stackGroups(sourceId, targetId) {
  if (!sourceId || !targetId || sourceId === targetId) {
    dbg('stackGroups: пропуск (нет id или равны)', sourceId, targetId);
    return;
  }
  const state = store.getState();
  const target = state.groups.find((g) => g.id === targetId);
  const source = state.groups.find((g) => g.id === sourceId);
  if (!target || !source) {
    dbg('stackGroups: группа не найдена', { sourceId, targetId, foundSource: !!source, foundTarget: !!target });
    return;
  }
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
export function splitMerged(group) {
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
