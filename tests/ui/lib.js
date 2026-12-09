/* Helpers for the ui node's Playwright tests. */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const APP = path.resolve(__dirname, '..', '..');
const OUT = process.env.TR_UI_OUT || '/tmp/tr-ui';
const MINE = new Set(['00-core.js', '05-ui.js', '30-home.js', '31-tasks.js', '99-boot.js']);

/** Builds the app to OUT/task-rec.html and a ui-only variant (other nodes' scripts removed). */
function build() {
  fs.mkdirSync(OUT, { recursive: true });
  const full = path.join(OUT, 'task-rec.html');
  execFileSync('python3', [path.join(APP, 'build.py'), '--out', full], { stdio: 'pipe' });
  const html = fs.readFileSync(full, 'utf8');
  const removed = [];
  const uiOnly = html.replace(/<script>\/\* ([\w.-]+\.js) \*\/\n[\s\S]*?\n<\/script>/g, (m, name) => {
    if (MINE.has(name)) return m;
    removed.push(name); return `<!-- ${name} removed for ui-only test -->`;
  });
  const uiPath = path.join(OUT, 'ui-only.html');
  fs.writeFileSync(uiPath, uiOnly);
  return { full, uiOnly: uiPath, removed };
}

/** Opens a page with the stub injected. Returns {page, errors}. */
async function open(browser, file, { viewport = { width: 1280, height: 800 }, stub = {}, withStub = true } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + (e.stack || e.message)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/fonts\.(googleapis|gstatic)\.com/.test(m.location()?.url || '')) return; // fonts are blocked on purpose
    errors.push('console: ' + m.text());
  });
  if (withStub) {
    await page.addInitScript((o) => { window.__UI_STUB__ = o; }, stub);
    await page.addInitScript({ path: path.join(__dirname, 'stub-data.js') });
  }
  // fonts from Google may be blocked in the sandbox: do not wait for them
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto('file://' + file);
  return { page, ctx, errors };
}

const shotDir = path.join(OUT, 'shots');
async function shot(page, name) {
  fs.mkdirSync(shotDir, { recursive: true });
  const p = path.join(shotDir, name + '.png');
  await page.waitForTimeout(250); // let fade/pop animations finish
  await page.screenshot({ path: p });
  return p;
}

module.exports = { build, open, shot, OUT, APP };
