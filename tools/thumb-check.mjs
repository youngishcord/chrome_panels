// Проверка: иконки не пропадают после перерисовки (drag / resize) — работают кэш + таймаут.
import { chromium } from 'playwright';

const browser = await chromium.launch({
  executablePath: 'C:/Users/kulik/OneDrive/Desktop/chrome-win/chrome.exe',
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:8124/test/dnd-repro.html');
await page.waitForFunction(() => window.__test, null, { timeout: 10000 });

const snap = () => page.evaluate(() => window.__test.tiles());

// 1) первичный рендер: ждём, пока иконки прогрузятся (Google недоступен -> таймаут 1.5s -> DDG)
await page.waitForTimeout(5000);
console.log('после загрузки:', JSON.stringify(await snap()));

// 2) перетаскивание чипа в сетку -> полная перерисовка
// координаты считаем в странице (cols зависит от ширины)
const pt = await page.evaluate(() => {
  const r = document.getElementById('panels').getBoundingClientRect();
  return { x: r.left + r.width - 60, y: r.top + 40 };
});
await page.evaluate((q) => window.__test.drag('.chip-mini', q.x, q.y), pt);
await page.waitForTimeout(4000); // i1 грузится впервые: таймаут Google 1.5s + DDG
console.log('после drag (через 4s):', JSON.stringify(await snap()));

// 3) ресайз -> перерисовка
await page.setViewportSize({ width: 900, height: 700 });
await page.waitForTimeout(300);
console.log('после resize (через 0.3s):', JSON.stringify(await snap()));

await page.setViewportSize({ width: 1400, height: 800 });
await page.waitForTimeout(300);
console.log('после resize (через 0.3s):', JSON.stringify(await snap()));

const states = (await snap()).map((t) => t.imgState);
const allIcon = states.every((s) => s === 'icon');
console.log(allIcon ? 'OK: все иконки видны после перерисовок' : 'FAIL:some states=' + states.join(','));

await browser.close();
