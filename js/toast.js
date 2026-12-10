/** Тосты с необязательной кнопкой «Отменить». */

import { el } from './util.js';

const host = () => document.getElementById('toast-host');

export function toast(message, { action, timeout = 4500, type = 'info' } = {}) {
  if (!host()) return;
  const node = el('div', { class: 'toast ' + type },
    el('span', {}, message),
    action ? el('button', {
      class: 'toast-action',
      onClick: () => { dismiss(); action.onClick?.(); },
    }, action.label) : null,
    el('button', { class: 'toast-close', 'aria-label': 'Закрыть', onClick: () => dismiss() }, '×'),
  );
  host().append(node);
  requestAnimationFrame(() => node.classList.add('show'));

  let timer = setTimeout(dismiss, timeout);
  function dismiss() {
    clearTimeout(timer);
    node.classList.remove('show');
    node.addEventListener('transitionend', () => node.remove(), { once: true });
    setTimeout(() => node.remove(), 600); // страховка
  }
  return { dismiss, node };
}
