/**
 * Реестр виджетов.
 *
 * Сейчас зарегистрирован только один демонстрационный виджет (часы),
 * но механизм рассчитан на расширение: чтобы добавить новый виджет,
 * вызовите defineWidget({...}) в любом месте (этот файл — удобная точка);
 * добавить экземпляр в панель можно через createWidgetItem(kind) + store.mutate().
 *
 * Виджет хранится в панели как обычный элемент:
 *   { type: 'widget', id, kind, options: {...} }
 * options сериализуемы — они, как и всё остальное, уезжают в sync.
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

/* --------------------------------------------------------------- часовщик */

const pad = (n) => String(n).padStart(2, '0');

defineWidget({
  kind: 'clock',
  name: 'Часы',
  icon: '🕒',
  options: () => ({ seconds: false }),
  render(el, item) {
    const time = document.createElement('div');
    time.className = 'widget-clock-time';
    const date = document.createElement('div');
    date.className = 'widget-clock-date';
    el.append(time, date);

    const draw = () => {
      const now = new Date();
      const h = now.getHours();
      const m = pad(now.getMinutes());
      const s = pad(now.getSeconds());
      time.textContent = item.options?.seconds ? `${h}:${m}:${s}` : `${h}:${m}`;
      date.textContent = now.toLocaleDateString('ru-RU', {
        weekday: 'short', day: 'numeric', month: 'long',
      });
    };
    draw();
    const period = item.options?.seconds ? 1000 : 15000;
    const timer = setInterval(draw, period);
    return () => clearInterval(timer);
  },
});

/* ------------------------------------------------------- шаблон для новых */

// Пример, как описывать новый виджет — раскомментируйте и допишите render:
//
// defineWidget({
//   kind: 'weather',
//   name: 'Погода',
//   icon: '⛅',
//   options: () => ({ city: 'Москва' }),
//   async edit(options) {
//     const city = await promptDialog('Город', options.city);
//     return city === null ? options : { ...options, city };
//   },
//   render(el, item) { /* ...fetch + DOM... */ },
// });
