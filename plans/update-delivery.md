# План: доставка обновлений через GitHub Releases (in-app нотификатор)

## Context

Распакованное расширение Chrome не может обновляться автоматически: MV3 не
поддерживает self-hosted `update_url` для пользовательских установок, а Web Store
исключён (решение пользователя). Пайплайн `.github/workflows/build.yml` уже
публикует теги `v<version>` и Releases с архивом `start-menu-<version>.zip`.

Выбранный вариант (b): расширение само проверяет GitHub Releases API и сообщает
о новой версии плашкой с кнопкой; обновление устанавливается вручную (скачать
zip → распаковать поверх папки → перезагрузить расширение в chrome://extensions).

## Approach

Новый модуль `js/updates.js`:

1. **Проверка** — `GET https://api.github.com/repos/youngishcord/chrome_panels/releases/latest`
   (без токена; лимит 60/час на IP, проверка раз в сутки — с запасом).
   Repo/owner — константы в модуле.
2. **Сравнение версий** — тег релиза `v0.3.0` → `0.3.0`; semver-сравнение
   (числовое по частям) с `chrome.runtime.getManifest().version`. Плашка только
   если релиз строго новее установленного.
3. **Кэш** — результат в `chrome.storage.local` (`sm:update-check`:
   `{ ts, version, url }`), TTL 24 часа; кэшируется и «нет обновления» тоже.
   Сетевые ошибки не кэшируются надолго (повтор при следующем открытии).
4. **UI** — готовый `toast()` из `js/toast.js` (поддерживает `action`-кнопку):
   «Доступна версия X.Y.Z» + кнопка «Обновить» → открывает страницу релиза
   (`chrome.tabs.create({ url })`). Текст тоста содержит краткую инструкцию
   для распакованной установки. Timeout 0 (не исчезать), одна плашка за сессию.
5. **Точка подключения** — `boot()` в `js/app.js` вызывает `checkForUpdate()`
   не блокируя отрисовку (fire-and-forget с `.catch`). Экспозиция для отладки:
   `window.__sm.updates.check({ force: true })`.

Файл на GitHub хостинг не нужен — Releases API отдаёт всё, что надо
(`tag_name`, `html_url`, `assets[].browser_download_url`).

## Files to modify

- `js/updates.js` — новый модуль (проверка, кэш, плашка)
- `js/app.js` — импорт + вызов в `boot()`; добавить `updates` в `window.__sm`

## Reuse

- `toast(message, { action, timeout, type })` — `js/toast.js` (кнопка уже есть, стили `.toast-action` в `css/app.css`)
- `el()` из `js/util.js` — если понадобится кастомный DOM
- `chrome.runtime.getManifest().version` — установленная версия
- Паттерн fire-and-forget из `store.init()` / `tryEnableSync()` (`js/store.js`)

## Steps

- [x] 1. Создать `js/updates.js`: константы `REPO`, `CHECK_TTL_MS`, ключ кэша;
      функции `parseTag(tag)` (`v1.2.3` → `1.2.3`), `isNewer(a, b)` (semver),
      `checkForUpdate({ force } = {})` — кэш → fetch → сравнение → плашка.
      Плашка: `toast('Доступна версия X.Y.Z — скачайте архив из релиза и распакуйте поверх папки расширения', { action: { label: 'Обновить', onClick: () => chrome.tabs.create({ url }) }, timeout: 0 })`.
- [x] 2. В `js/app.js`: `import * as updates from './updates.js'`, в `boot()`
      после `renderStatus()`: `updates.checkForUpdate().catch(() => {})`;
      добавить `updates` в объект `window.__sm`.
- [x] 3. Ошибки сети/GitHub — тихие (console.debug), никаких тостов об ошибках:
      недоступность GitHub не должна мешать стартовой странице.

## Verification

- Локально: `node --input-type=module` прогон `updates.js` с заглушкой `fetch`
  (как `sm_test` для store.js): релиз новее → плашка; релиз older/равен → тихо;
  кэш 24ч не даёт повторный fetch.
- В браузере: в консоли новой вкладки `__sm.updates.check({ force: true })` —
  при актуальной версии тихо; для теста временно понизить `version` в
  `manifest.json` (например, `0.1.0`) и перезагрузить расширение → должна
  появиться плашка с кнопкой, ведущей на последний релиз.
- Проверить, что плашка не появляется повторно в течение суток (кэш).