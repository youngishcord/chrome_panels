import { chromium } from 'playwright';

const browser = await chromium.launch({
  executablePath: 'C:/Users/kulik/OneDrive/Desktop/chrome-win/chrome.exe',
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:8124/test/dnd-repro.html');
await page.waitForSelector('.tile');

const snap = async (label) => {
  const st = await page.evaluate(() => {
    const s = window.__test.state();
    return {
      sites: s.sites?.map((x) => `${x.id}@${x.pos ? `${x.pos.x},${x.pos.y}` : 'nopos'}`),
      groups: s.groups?.map((g) => `${g.id}[${g.items.map((i) => i.id).join(',')}]@${g.pos ? `${g.pos.x},${g.pos.y}` : 'nopos'}`),
    };
  });
  console.log(`${label}: sites=[${st.sites.join(' ')}] groups=[${st.groups.join(' ')}]`);
};

const cellPoint = (x, y) => page.evaluate(([cx, cy]) => {
  const panels = document.getElementById('panels');
  const r = panels.getBoundingClientRect();
  const GAP = 14, cols = 8;
  const pitchX = (r.width - GAP * (cols - 1)) / cols + GAP;
  return { x: r.left + cx * pitchX + (pitchX - GAP) / 2, y: r.top + cy * (96 + GAP) + 48 };
}, [x, y]);

const groupPoint = () => page.evaluate(() => {
  const g = document.querySelector('.group-cell');
  const r = g.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});

await snap('start');

// A) чип -> карточка той же группы (внутренний перенос)
let p = await cellPoint(3, 0);
console.log('A: drag chip i1 -> group card');
console.log(await page.evaluate(() => window.__test.dragRaw('.chip-mini[data-item-id="i1"]', document.querySelector('.group-cell'), 400, 100)));
await page.waitForTimeout(400);
await snap('  after A');

// B) плитка сетки -> карточка группы
console.log('B: drag tile s2 -> group card');
const gp = await groupPoint();
console.log(await page.evaluate((q) => window.__test.dragRaw('.tile[data-item-id="s2"]', document.querySelector('.group-cell'), q.x, q.y), gp));
await page.waitForTimeout(400);
await snap('  after B');

// C) плитка -> занятая ячейка (обмен местами)
console.log('C: drag tile s1 (0,0) -> occupied (1,0)');
const occ = await cellPoint(1, 0);
console.log(await page.evaluate((q) => window.__test.drag('.tile[data-item-id="s1"]', q.x, q.y), occ));
await page.waitForTimeout(400);
await snap('  after C');

// D) группа -> пустая ячейка вдали
console.log('D: drag group g1 -> empty cell (6,3)');
const far = await cellPoint(6, 3);
console.log(await page.evaluate((q) => window.__test.drag('.group-cell', q.x, q.y), far));
await page.waitForTimeout(400);
await snap('  after D');

// E) группа -> рядом с другой панелью (insert)
console.log('E: drag group g1 -> cell near s2 (2,0)');
const near = await cellPoint(2, 0);
console.log(await page.evaluate((q) => window.__test.drag('.group-cell', q.x, q.y), near));
await page.waitForTimeout(400);
await snap('  after E');

// F) dragend без дропа (просто тащим и отпускаем вне)
console.log('F: drag tile s3 then dragend only');
console.log(await page.evaluate(() => {
  const src = document.querySelector('.tile[data-item-id="s3"]');
  const dt = new DataTransfer();
  const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  fire(src, 'dragstart');
  fire(src, 'dragend');
  return 'ok';
}));
await page.waitForTimeout(400);
await snap('  after F');

// G) ресайз
await page.setViewportSize({ width: 700, height: 600 });
await page.waitForTimeout(500);
await snap('after resize 700px');
await page.setViewportSize({ width: 1500, height: 900 });
await page.waitForTimeout(500);
await snap('after resize 1500px');

await browser.close();
