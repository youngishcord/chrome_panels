/**
 * Диалоги поверх нативного <dialog>.
 *
 * Один «активный» диалог: новый shell() вычищает все висящие элементы из хоста
 * и не полагается на асинхронное событие 'close' — оно приходит слишком поздно,
 * и при последовательном открытии (панель -> сайт) диалоги копились в DOM.
 */

import { el, normalizeUrl, isValidUrl, titleFromUrl } from './util.js';
import { listWidgets } from './widgets.js';
import { iconNode } from './icons.js';

const host = () => document.getElementById('dialog-host');

let active = null; // { dlg, resolve }

function openShell({ title, bodyNode, buttons }) {
  if (active) {
    active.dlg.close();
    active = null;
  }
  host().textContent = ''; // страховка: никаких осевших диалогов
  const form = el('form', { class: 'modal-form', method: 'dialog' });
  form.append(el('h2', { class: 'modal-title' }, title), bodyNode,
    el('div', { class: 'modal-actions' }, ...buttons));
  const dlg = el('dialog', { class: 'modal', 'aria-label': title });
  dlg.append(form);
  host().append(dlg);
  dlg.showModal();
  const focusTarget = dlg.querySelector('input:not([type=color]), button.primary');
  if (focusTarget) setTimeout(() => focusTarget.focus(), 30);
  return dlg;
}

/** Завершить активный диалог со значением (null = отмена). */
function settle(value) {
  const a = active;
  active = null;
  if (a) {
    a.dlg.close();
    a.dlg.remove();
    host().textContent = '';
  }
  a?.resolve?.(value);
}

function promiseShell({ title, bodyNode, cancelLabel = 'Отмена' }) {
  return new Promise((resolve) => {
    const dlg = openShell({ title, bodyNode, buttons: [] });
    active = { dlg, resolve };
    // Esc / клик по backdrop-«Отмена» обрабатываются кнопками ниже
    dlg.addEventListener('cancel', () => settle(null));
  });
}

/** Универсальный диалог форм: fields = [{name,label,type,value,placeholder,required,validate,options}];
 *  extra — необязательная дополнительная кнопка {label, className, onClick} слева от «Отмены». */
export function formDialog({ title, fields, okLabel = 'Сохранить', danger = false, cancelLabel = 'Отмена', extra = null }) {
  const wrap = el('div', { class: 'fields' });
  const inputs = new Map();

  for (const f of fields) {
    const input = f.type === 'select'
      ? el('select', { name: f.name },
        ...f.options.map((o) => el('option', {
          value: o.value, selected: String(o.value) === String(f.value) ? 'selected' : null,
        }, o.label)))
      : f.type === 'checkbox'
        ? el('input', { name: f.name, type: 'checkbox' })
        : el(f.type === 'textarea' ? 'textarea' : 'input', {
            name: f.name,
            type: f.type || 'text',
            value: f.value ?? '',
            placeholder: f.placeholder ?? '',
            rows: f.type === 'textarea' ? 3 : null,
            spellcheck: 'false',
            autocomplete: 'off',
          });
    if (f.type === 'checkbox' && f.value) input.checked = true;
    inputs.set(f.name, input);
    wrap.append(
      el('label', { class: 'field' },
        el('span', { class: 'field-label' }, f.label),
        input,
        f.hint ? el('small', { class: 'field-hint' }, f.hint) : null,
      )
    );
  }

  const promise = promiseShell({ title, bodyNode: wrap, cancelLabel });
  const dlg = active.dlg;

  // кнопки вешаем ПОСЛЕ создания промиса — замыкание на settle/active
  const actions = dlg.querySelector('.modal-actions');
  const submit = el('button', { class: danger ? 'primary danger' : 'primary', type: 'button' }, okLabel);
  submit.addEventListener('click', () => {
    const values = {};
    for (const f of fields) {
      const input = inputs.get(f.name);
      values[f.name] = f.type === 'checkbox' ? input.checked : (input.value.trim?.() ?? input.value);
    }
    for (const f of fields) {
      const node = inputs.get(f.name);
      if (f.required && !values[f.name]) {
        node.focus();
        node.classList.add('invalid');
        setTimeout(() => node.classList.remove('invalid'), 1200);
        return;
      }
      if (f.validate && !f.validate(values[f.name])) {
        node.focus();
        node.classList.add('invalid');
        setTimeout(() => node.classList.remove('invalid'), 1500);
        return;
      }
    }
    settle(values);
  });
  const cancel = el('button', { class: 'ghost', type: 'button' }, cancelLabel);
  cancel.addEventListener('click', () => settle(null));
  actions.append(cancel, submit);

  // редкое действие (например, удаление) — слева, подальше от «Сохранить»
  if (extra) {
    const btn = el('button', { class: extra.className || 'ghost danger-text', type: 'button' },
      ...(extra.icon ? [iconNode(extra.icon, 13)] : []), extra.label);
    btn.addEventListener('click', () => { settle(null); extra.onClick?.(); });
    actions.prepend(btn);
  }

  // Enter в полях = ок (пробел в чекбокс не трогаем)
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') {
      e.preventDefault();
      submit.click();
    }
  });

  return promise;
}

/** onDelete — необязательный колбэк удаления существующей сущности (кнопка «🗑 Удалить» слева). */
export async function siteDialog(site = {}, { onDelete = null } = {}) {
  const values = await formDialog({
    title: site.id ? 'Правка плитки' : 'Новый сайт',
    okLabel: site.id ? 'Сохранить' : 'Добавить',
    fields: [
      {
        name: 'url', label: 'Ссылка', value: site.url || '', placeholder: 'example.com',
        required: true, validate: (v) => isValidUrl(v),
      },
      {
        name: 'title', label: 'Название', value: site.title || '',
        placeholder: 'Оставьте пустым — подставим из домена',
      },
      {
        name: 'autoColor', label: 'Авто-цвет (из фавиконки)', type: 'checkbox', value: !site.color,
        hint: 'Включите, чтобы плитка крашилась автоматически по цвету сайта',
      },
      {
        name: 'color', label: 'Цвет плитки', type: 'color', value: site.color || '#7c5cff',
        hint: 'Действует, когда авто-цвет выключен',
      },
    ],
    // удаление спрятано здесь: подальше от «Добавить/Сохранить», чем была кнопка ✕ на плитке
    extra: site.id && onDelete ? { label: 'Удалить', icon: 'trash', onClick: onDelete } : null,
  });
  if (!values) return null;
  const base = { url: normalizeUrl(values.url), title: values.title || titleFromUrl(values.url) };
  return values.autoColor ? { ...base, color: null } : { ...base, color: values.color };
}

export function confirmDialog(title, message, { danger = false, okLabel = 'Удалить', cancelLabel = 'Отмена' } = {}) {
  const body = el('p', { class: 'modal-text' }, message);
  const promise = promiseShell({ title, bodyNode: body, cancelLabel });
  const actions = active.dlg.querySelector('.modal-actions');
  const ok = el('button', { class: danger ? 'primary danger' : 'primary', type: 'button' }, okLabel);
  ok.addEventListener('click', () => settle(true));
  const cancel = el('button', { class: 'ghost', type: 'button' }, cancelLabel);
  cancel.addEventListener('click', () => settle(false));
  actions.append(cancel, ok);
  setTimeout(() => ok.focus(), 30);
  return promise;
}

/**
 * Меню «что добавить в панель»: обычная плитка или один из зарегистрированных
 * виджетов. resolve → {type:'site'} | {type:'widget', kind} | null.
 */
export function insertChooser(group) {
  const used = new Set(group.items.filter((i) => i.type === 'widget').map((i) => i.kind));
  const list = el('div', { class: 'chooser' });

  const add = (value, icon, label) => {
    const btn = el('button', { class: 'chooser-item', type: 'button' },
      iconNode(icon, 18),
      el('span', {}, label),
    );
    btn.addEventListener('click', () => settle(value));
    list.append(btn);
  };

  add({ type: 'site' }, 'link', 'Сайт');
  for (const k of listWidgets()) {
    if (used.has(k.kind)) continue;
    add({ type: 'widget', kind: k.kind }, k.icon || 'widget', k.name);
  }

  const promise = promiseShell({ title: 'Добавить в «' + group.name + '»', bodyNode: list });
  const actions = active.dlg.querySelector('.modal-actions');
  const closeBtn = el('button', { class: 'ghost', type: 'button' }, 'Закрыть');
  closeBtn.addEventListener('click', () => settle(null));
  actions.append(closeBtn);
  return promise;
}
