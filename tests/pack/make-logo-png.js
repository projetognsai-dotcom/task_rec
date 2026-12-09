// Renders fixtures/logo-horizonte.svg to fixtures/logo-horizonte.png (transparent) for the packaging tests.
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 520, height: 160 }, deviceScaleFactor: 1 });
  await p.goto('file://' + path.join(__dirname, 'fixtures', 'logo-horizonte.svg'));
  await p.screenshot({ path: path.join(__dirname, 'fixtures', 'logo-horizonte.png'), omitBackground: true });
  await b.close();
  console.log('ok');
})();
