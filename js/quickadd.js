/**
 * Добавление текущей страницы/ссылки через контекстное меню.
 *
 * sw.js кладёт заявку в chrome.storage.local (PENDING_KEY) и фокусирует
 * стартовую вкладку; здесь страница спрашивает, в какую панель положить сайт.
 */

import * as store from './store.js';
import { formDialog } from './dialog.js';
import { toast } from './toast.js';
import { uid, titleFromUrl, dbg } from './util.js';
import { firstFreePos } from './grid.js';

export const PENDING_KEY = ['sm:pending', 'add'].join('-');

const PENDING_TTL_MS = 5 * 60_000;

/** Если есть свежая заявка из контекстного меню — показать диалог выбора панели. */
export async function processPendingAdd() {
  if (!chrome.storage?.local?.get) return;
  const stored = await chrome.storage.local.get(PENDING_KEY);
  const pending = stored[PENDING_KEY];
  if (!pending?.url) return;
  if (Date.now() - (pending.ts || 0) > PENDING_TTL_MS) {
    chrome.storage.local.remove(PENDING_KEY);
    return;
  }
  await chrome.storage.local.remove(PENDING_KEY);
  try {
    await addSiteToChosenPanel(pending);
  } catch (err) {
    // не молчим: иначе диалог «пропадает» без следа
    dbg('pending-add failed', err);
    toast('Не удалось открыть окно добавления: ' + (err?.message || err), { type: 'error', timeout: 9000 });
  }
}

async function addSiteToChosenPanel({ url, title }) {
  const groups = store.getState().groups;
  // сетка — вариант по умолчанию (первый в списке), группы — ниже
  const options = [{ value: 'pool', label: 'Сетка (без группы)' }];
  options.push(...groups.map((g) => ({ value: g.id, label: g.name })));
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
