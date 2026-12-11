/**
 * UI-иконки из icons/ui/*.svg.
 *
 * Рисуются через CSS mask: форма SVG становится маской, а красится она
 * фоном currentColor — иконка всегда в цвет текста своей кнопки (белый на
 * тёмной подложке, акцент/красный при hover и т. д.), независимо от того,
 * каким цветом сохранён сам SVG-файл.
 */

import { el } from './util.js';

const DIR = 'icons/ui/';

/**
 * @param {string} name имя файла без расширения (pencil, trash, plus, …)
 * @param {number} [size] размер в px
 */
export function iconNode(name, size = 14) {
  const url = `url("${DIR + name}.svg")`;
  const node = el('span', { class: 'ui-icon', 'aria-hidden': 'true' });
  node.style.width = `${size}px`;
  node.style.height = `${size}px`;
  node.style.maskImage = url;
  node.style.webkitMaskImage = url;
  return node;
}

/**
 * Кнопка с иконкой (и необязательной подписью): el('button', attrs, icon, label).
 */
export function iconButton({ icon, label = '', className = 'tool', size = 13, ...attrs }) {
  return el('button', { class: className, type: 'button', ...attrs },
    iconNode(icon, size), label ? ` ${label}` : '');
}

/**
 * Подставляет иконки в статическую разметку: любой элемент с data-icon="name"
 * очищается и получает иконку (data-icon-size — размер, по умолчанию 16).
 * Вызывается один раз при загрузке страницы.
 */
export function hydrateStaticIcons(root = document) {
  for (const node of root.querySelectorAll('[data-icon]')) {
    const size = Number(node.dataset.iconSize || 16);
    node.textContent = '';
    node.prepend(iconNode(node.dataset.icon, size));
  }
}