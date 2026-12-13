/**
 * Страница диагностики синхронизации (debug.html).
 * Прогоняет всю цепочку: манифест → токен → scope → создание файла
 * в appDataFolder → список → удаление тестового файла.
 * Результат печатается на странице — удобно скопировать и прислать.
 */

const out = document.getElementById('out');
const lines = [];
const log = (...args) => {
  lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a, null, 2))).join(' '));
  out.textContent = lines.join('\n');
};

function getToken(interactive) {
  return new Promise((resolve) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      resolve({ token: token || null, error: chrome.runtime.lastError?.message || null });
    });
  });
}

document.getElementById('run').addEventListener('click', async () => {
  lines.length = 0;
  try {
    // 1. Манифест
    const m = chrome.runtime.getManifest();
    log('1) ID расширения:', m.external_operator_id || chrome.runtime.id);
    log('   oauth2 из манифеста:', JSON.stringify(m.oauth2));

    // 2. Токен (интерактивно — с окном входа при необходимости)
    const { token, error } = await getToken(true);
    log('2) Токен:', token ? token.slice(0, 12) + '…' : String(token), error ? `(${error})` : '');
    if (!token) { log('   НА ЭТОМ ВСЁ: токен не получен.'); return; }

    // 3. Что реально выдал Google
    const info = await fetch('https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=' + encodeURIComponent(token)).then((r) => r.json());
    log('3) SCOPE токена:', info.scope);
    log('   audience:', info.audience);
    log('   email:', info.email);

    // 4. Создание файла в appDataFolder
    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'sm-diag-test.json', parents: ['appDataFolder'] }),
    });
    const createBody = await createRes.text();
    log('4) CREATE:', createRes.status, createBody.slice(0, 300));
    if (!createRes.ok) return;

    // 5. Список appDataFolder
    const listRes = await fetch(
      'https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=' +
      encodeURIComponent("name = 'sm-diag-test.json' and trashed = false") + '&fields=files(id)',
      { headers: { Authorization: 'Bearer ' + token } },
    );
    log('5) LIST:', listRes.status, (await listRes.text()).slice(0, 200));

    // 6. Уборка тестового файла
    const id = JSON.parse(createBody).id;
    const delRes = await fetch('https://www.googleapis.com/drive/v3/files/' + id, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + token },
    });
    log('6) DELETE (тестовый файл удалён):', delRes.status);
  } catch (err) {
    log('ОШИБКА ДИАГНОСТИКИ:', err?.message || err);
  }
});