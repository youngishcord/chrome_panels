/**
 * Реестр виджетов.
 *
 * Зарегистрированных виджетов сейчас нет, но механизм сохранён: чтобы
 * добавить виджет, вызовите defineWidget({...}) здесь; экземпляр в панель —
 * createWidgetItem(kind) + store.mutate().
 *
 * Виджет хранится в панели как обычный элемент:
 *   { type: 'widget', id, kind, options: {...} }
 * options сериализуемы — они, как и всё остальное, уезжают в sync.
 * icon в def — имя файла иконки из icons/ui/ (без расширения).
 */

const registry = new Map();

/**
 * @param {object} def
 * @param {string} def.kind    уникальный ключ («clock», «weather», ...)
 * @param {string} def.name    название для кнопки «+ виджет»
 * @param {string} [def.icon]  эмодзи/глиф для превью в меню добавления
 * @param {(el: HTMLElement, item: object) => (void | (() => void))} def.render
 *        рисует содержимое; может вернуть функцию очистки (обязательно для
 *        виджетов с подписками/таймерами)
 * @param {() => object} [def.options] дефолтные настройки виджета
 * @param {(options: object) => Promise<object>} [def.edit] кастомный диалог настроек
 */
export function defineWidget(def) {
  if (!def.kind || typeof def.render !== 'function') {
    throw new Error('виджет должен иметь kind и render()');
  }
  registry.set(def.kind, def);
}

export function listWidgets() {
  return [...registry.values()].map(({ kind, name, icon }) => ({ kind, name, icon }));
}

export function createWidgetItem(kind) {
  const def = registry.get(kind);
  if (!def) throw new Error(`неизвестный виджет: ${kind}`);
  return {
    type: 'widget',
    id: crypto.randomUUID(),
    kind,
    options: def.options ? def.options() : {},
  };
}

export async function widgetOptions(kind, options) {
  const def = registry.get(kind);
  if (def?.edit) return def.edit(options);
  return options;
}

/** Рисует виджет в контейнер; возвращает stop()-функцию (или undefined). */
export function renderInto(node, item) {
  const def = registry.get(item.kind);
  if (!def) {
    node.textContent = `виджет «${item.kind}» недоступен`;
    return undefined;
  }
  const stop = def.render(node, item);
  return typeof stop === 'function' ? stop : undefined;
}
