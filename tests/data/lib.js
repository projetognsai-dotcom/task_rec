/* Shared helpers for the data-node browser tests. */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..', '..');
const HTML = process.env.TR_HTML || '/tmp/tr-data/task-rec.html';
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond, extra });
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  → ' + JSON.stringify(extra)));
  return !!cond;
}
function summary() {
  const fail = results.filter((r) => !r.ok);
  console.log(`\n${results.length - fail.length}/${results.length} passed`);
  if (fail.length) { console.log('FAILED:\n' + fail.map((f) => ' - ' + f.name).join('\n')); }
  return fail.length;
}

/* Chromium drops file:// sessionStorage (and sometimes localStorage) across reloads, so suites
 * that reload serve the build over http://127.0.0.1 instead (opts.serve). */
let server = null;
async function serveUrl() {
  if (!server) {
    const http = require('http');
    server = http.createServer((req, res) => {
      if (req.url.split('?')[0] !== '/task-rec.html') { res.statusCode = 404; return res.end(); }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(HTML));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    server.unref();
  }
  return `http://127.0.0.1:${server.address().port}/task-rec.html`;
}
/** mode: 'local' | 'mock'. Mock data persists across reloads (sessionStorage 'trmock'). */
async function launch(mode, opts = {}) {
  const browser = opts.browser || (await chromium.launch());
  const context = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 820 }, deviceScaleFactor: 1 });
  if (mode === 'mock') {
    await context.addInitScript({ content: `window.__TR_DB_MOCK_OPTS__ = ${JSON.stringify({ persistKey: 'trmock', ...(opts.mockOpts || {}) })};` });
    await context.addInitScript({ path: path.join(ROOT, 'tests', 'mocks', 'db-mock.js') });
    if (opts.assets !== false) await context.addInitScript({ path: path.join(__dirname, 'assets-mock.js') });
  }
  if (opts.init) await context.addInitScript({ content: opts.init });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error') errors.push(t);
    if (process.env.TR_VERBOSE) console.log('   [console.' + m.type() + '] ' + t);
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(opts.serve ? await serveUrl() : 'file://' + HTML);
  await page.waitForFunction(() => window.TR && TR.store && TR.store.mode);
  return { browser, context, page, errors, close: async () => { await context.close(); if (!opts.browser) await browser.close(); } };
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + '.png') });
/** Start an async call in the page that will open a confirm; returns a handle to await. */
async function startAsync(page, fnSrc, ...args) {
  const key = '__p' + Math.random().toString(36).slice(2);
  await page.evaluate(({ key, fnSrc, args }) => { window[key] = (0, eval)('(' + fnSrc + ')')(...args).then((v) => ({ v }), (e) => ({ e: e && (e.code || e.message || String(e)), msg: e && e.message })); }, { key, fnSrc, args });
  return { wait: () => page.evaluate((key) => window[key], key) };
}
async function modalButton(page, label) {
  const btn = page.locator('.modal-back:last-child .modal-foot button', { hasText: label }).last();
  await btn.waitFor({ state: 'visible', timeout: 5000 });
  return btn;
}
async function waitView(page, name, timeout = 8000) {
  try {
    await page.waitForFunction((n) => window.TR && TR.ui && TR.ui.current && TR.ui.current.name === n, name, { timeout });
  } catch (e) {
    const cur = await page.evaluate(() => window.TR && TR.ui && TR.ui.current && TR.ui.current.name).catch(() => '?');
    throw new Error(`waitView(${name}) timed out; current view: ${cur}`);
  }
  await page.waitForTimeout(150);
}
module.exports = { check, summary, launch, shot, startAsync, modalButton, waitView, HTML, ROOT, SHOTS, chromium };
