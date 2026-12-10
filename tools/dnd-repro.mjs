import { chromium } from 'playwright';

const browser = await chromium.launch({
  executablePath: 'C:/Users/kulik/OneDrive/Desktop/chrome-win/chrome.exe',
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('console', (m) => console.log('[page]', m.type(), m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto('http://127.0.0.1:8124/test/dnd-repro.html');
await page.waitForSelector('.tile');
await page.waitForTimeout(1500);

const snap = async (label) => {
  const t = await page.evaluate(() => window.__test.tiles());
  const c = await page.evaluate(() => window.__test.chips());
  const st = await page.evaluate(() => {
    const s = window.__test.state();
    return { sites: s.sites?.map((x) => ({ id: x.id, pos: x.pos })), groups: s.groups?.map((g) => ({ id: g.id, items: g.items.map((i) => i.id), pos: g.pos })) };
  });
  console.log(`\n=== ${label} ===`);
  console.log('tiles:', JSON.stringify(t));
  console.log('chips:', JSON.stringify(c));
  console.log('state:', JSON.stringify(st));
};

await snap('initial');

// 1) тянем чип из панели в пустую ячейку сетки (5,0)
const pt = await page.evaluate(() => {
  const panels = document.getElementById('panels');
  const r = panels.getBoundingClientRect();
  const GAP = 14, cols = 8;
  const pitchX = (r.width - GAP * (cols - 1)) / cols + GAP;
  return { x: r.left + 5 * pitchX + pitchX / 2 - GAP / 2, y: r.top + 48 };
});
console.log('\ndrag chip i1 -> cell (5,0) at', JSON.stringify(pt));
console.log(await page.evaluate((p) => window.__test.drag('.chip-mini[data-item-id="i1"]', p.x, p.y), pt));
await page.waitForTimeout(800);
await snap('after drag chip->grid');

// 2) ресайз окна
await page.setViewportSize({ width: 900, height: 700 });
await page.waitForTimeout(600);
await snap('after resize 900px');

await page.setViewportSize({ width: 1400, height: 900 });
await page.waitForTimeout(600);
await snap('after resize 1400px');

// 3) тянем плитку из сетки в другую ячейку
const pt2 = await page.evaluate(() => {
  const panels = document.getElementById('panels');
  const r = panels.getBoundingClientRect();
  const GAP = 14, cols = 8;
  const pitchX = (r.width - GAP * (cols - 1)) / cols + GAP;
  return { x: r.left + 0 * pitchX + pitchX / 2 - GAP / 2, y: r.top + 48 };
});
console.log('\ndrag tile s1 -> cell (0,1)');
console.log(await page.evaluate((p) => window.__test.drag('.tile[data-item-id="s1"]', p.x, p.y + 110), pt2));
await page.waitForTimeout(800);
await snap('after drag tile grid->grid');

await browser.close();
