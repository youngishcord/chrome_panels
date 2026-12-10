// Проверка «перетаскивания по матрице»: плитка -> пустая ячейка (переезд) и плитка -> плитка (обмен).
import { chromium } from 'playwright';

const browser = await chromium.launch({
  executablePath: 'C:/Users/kulik/OneDrive/Desktop/chrome-win/chrome.exe',
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:8124/test/dnd-repro.html');
await page.waitForFunction(() => window.__test, null, { timeout: 10000 });
await page.waitForTimeout(1200);

const pos = () => page.evaluate(() => {
  const s = window.__test.state();
  const p = {};
  for (const it of s.sites) p[it.id] = it.pos;
  for (const g of s.groups) p[g.id] = g.pos;
  return p;
});

console.log('до:      ', JSON.stringify(await pos()));

// геометрия сетки от реальных rect'ов
const geo = await page.evaluate(() => {
  const panels = document.getElementById('panels');
  const pr = panels.getBoundingClientRect();
  const r = document.querySelector('.tile[data-item-id="s1"]').getBoundingClientRect();
  return { left: pr.left, top: pr.top, colW: r.width, rowH: r.height };
});
const GAP = 14;
const pitch = geo.colW + GAP;

// 1) переезд s1 в пустую колонку 3, ряд 0
const xEmpty = geo.left + 3 * pitch + geo.colW / 2;
const yRow0 = geo.top + geo.rowH / 2;
await page.evaluate((q) => window.__test.drag('.tile[data-item-id="s1"]', q.x, q.y), { x: xEmpty, y: yRow0 });
await page.waitForTimeout(200);
console.log('после переезда в пустую ячейку (ожид. s1 -> {x:3,y:0}):', JSON.stringify(await pos()));

// 2) обмен: тащим s1 на центр s2
const s2 = await page.evaluate(() => {
  const r = document.querySelector('.tile[data-item-id="s2"]').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await page.evaluate((q) => window.__test.drag('.tile[data-item-id="s1"]', q.x, q.y), s2);
await page.waitForTimeout(200);
console.log('после обмена с s2 (ожид. s1<->s2 меняются местами):', JSON.stringify(await pos()));

await browser.close();
