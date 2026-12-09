// Quick smoke: load the build in local mode, screenshot the first screen. node tests/data/smoke.js [html]
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const html = process.argv[2] || '/tmp/tr-data/task-rec.html';
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  await page.goto('file://' + html);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(__dirname, 'shots', 'smoke.png') });
  console.log('view:', await page.evaluate(() => TR.ui && TR.ui.current && TR.ui.current.name), 'mode:', await page.evaluate(() => TR.store.mode));
  console.log(errs.join('\n') || 'no console errors');
  await browser.close();
})();
