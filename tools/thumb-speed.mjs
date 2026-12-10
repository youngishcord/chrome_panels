// Замер: как быстро появляются иконки при открытии (DDG первым).
import { chromium } from 'playwright';

const browser = await chromium.launch({
  executablePath: 'C:/Users/kulik/OneDrive/Desktop/chrome-win/chrome.exe',
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

const t0 = Date.now();
await page.goto('http://127.0.0.1:8124/test/dnd-repro.html');
await page.waitForFunction(() => window.__test, null, { timeout: 10000 });

// ждём, пока все плитки перейдут в состояние 'icon'
await page.waitForFunction(() => {
  const tiles = window.__test.tiles();
  return tiles.length > 0 && tiles.every((t) => t.imgState === 'icon');
}, null, { timeout: 15000 });

const elapsed = Date.now() - t0;
console.log(`иконки появились через ~${elapsed} мс`);
console.log(JSON.stringify(await page.evaluate(() => window.__test.tiles())));

await browser.close();
