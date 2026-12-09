// media node — desktop path with the REAL engine (tests/harness.mjs launchApp: window.claude mock + cp.spawn).
// Run: node tests/media/desktop.test.mjs
// Checks: POP → engine 'pdf.render' writes "POP - <título>.pdf" in the task's destination folder (real file, A4,
// page count, images), the HTML temp file is removed, the asset upload; Tutorial animado → bytes written with
// desk.fs.writeBytes to "Tutorial animado - <título>.<ext>"; "Mostrar na pasta" goes to the engine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchApp, serveDir } from '../harness.mjs';
import { loadPlaywright, build, step, summary, makeShots, makeTask, SAMPLE_MOCK, OUT, SHOTS, APP } from './lib.mjs';

const html = build(path.join(OUT, 'task-rec-desk.html'));
const site = await serveDir(path.join(APP, 'tests', 'fixtures', 'site'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-media-home-'));
const app = await launchApp({ html, home, fixtures: false, viewport: { width: 1440, height: 900 } });
const { page } = app;
const { chromium } = loadPlaywright();
const shotBrowser = await chromium.launch();
const shots = await makeShots(shotBrowser, site.url);
await shotBrowser.close();

await page.waitForFunction(() => window.TR && TR.pop && TR.video && TR.desk && TR.store, null, { timeout: 20000 });
const desk = await page.evaluate(async () => { const r = await TR.desk.ready; return { available: !!r?.available, demo: !!r?.demo, platform: r?.platform }; });
console.log('        desk:', JSON.stringify(desk));
await page.evaluate(SAMPLE_MOCK);
const task = await makeTask(page, shots, { id: 'tdesk1' });
const short = await makeTask(page, shots, { id: 'tdesk2', subset: ['cnpj', 'emitir'] });
await page.evaluate(async ([t, s]) => {
  await TR.store.ready;
  await TR.store.set('areas/amedia1', { name: 'Fiscal', icon: 'calc', color: '#E5121B', order: 1, createdAt: Date.now() });
  await TR.store.set('tasks/' + t.id, t);
  await TR.store.set('tasks/' + s.id, s);
}, [task, short]);

await step('engine is available (not demo)', async () => {
  assert.equal(desk.available, true); assert.equal(desk.demo, false);
});

let pdfFile = null;
await step('POP → real PDF in ~/Documents/Certidões via engine pdf.render', async () => {
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tdesk1');
    const res = await TR.pop.create(t, { loader: true });
    return { pdfPath: res.pdfPath, code: res.code, ai: res.ai, warnings: res.warnings, htmlAssetId: res.htmlAssetId, assetId: res.assetId, note: res.note };
  });
  console.log('        pop:', JSON.stringify(r));
  assert.equal(r.code, 'POP-FIS-001');
  assert.deepEqual(r.warnings, []);
  assert.ok(r.htmlAssetId && r.assetId, 'html + pdf uploaded');
  pdfFile = path.join(home, 'Documents', 'Certidões', 'POP - Emitir certidão negativa na prefeitura.pdf');
  assert.equal(path.resolve(r.pdfPath), pdfFile);
  const buf = fs.readFileSync(pdfFile);
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  const info = execFileSync('pdfinfo', [pdfFile]).toString();
  const pages = Number(/Pages:\s+(\d+)/.exec(info)[1]);
  assert.match(info, /A4/); assert.ok(pages >= 3 && pages <= 8, 'pages ' + pages);
  const imgs = execFileSync('pdfimages', ['-list', pdfFile]).toString().trim().split('\n').length - 2;
  assert.ok(imgs >= 8, 'screenshots embedded: ' + imgs);
  const tmpDir = path.join(home, 'TaskREC', 'tmp');
  const leftovers = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir).filter((f) => /pop\.html$/i.test(f)) : [];
  assert.deepEqual(leftovers, [], 'temp HTML removed');
  execFileSync('pdftoppm', ['-r', '70', '-f', '1', '-l', '2', '-png', pdfFile, path.join(SHOTS, 'desk-pdf')]);
});

await step('"Mostrar na pasta" in the POP viewer reaches the desktop bridge', async () => {
  await page.evaluate(() => TR.pop.open('tdesk1'));
  await page.waitForSelector('.trp-doc .pd-step img');
  const before = app.calls.length;
  await page.click('.trp-tools .btn:has-text("Mostrar na pasta")');
  await page.waitForTimeout(600);
  const calls = app.calls.slice(before).map((c) => c.what + ' ' + JSON.stringify(c.args).slice(0, 160));
  assert.ok(calls.some((c) => c.startsWith('shell.showItemInFolder') && c.includes('POP - Emitir')), calls.join(' | '));
  await page.screenshot({ path: path.join(SHOTS, 'desk-pop-viewer.png') });
  await page.keyboard.press('Escape');
});

await step('"Imprimir" in the POP viewer uses the desktop window print (window.print is refused in the app)', async () => {
  await page.evaluate(() => TR.pop.open('tdesk1'));
  await page.waitForSelector('.trp-doc .pd-step img');
  const before = app.calls.length;
  const nativePrint = await page.evaluate(() => { window.__nativePrint = 0; window.print = () => { window.__nativePrint++; }; return true; });
  assert.ok(nativePrint);
  await page.click('.trp-tools .btn:has-text("Imprimir")');
  await page.waitForFunction(() => !document.querySelector('.trp-print-host'), null, { timeout: 5000 });
  const calls = app.calls.slice(before).map((c) => c.what);
  assert.ok(calls.includes('window.print'), calls.join(' | '));
  assert.equal(await page.evaluate(() => window.__nativePrint), 0, 'window.print() not used');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('trp-printing')), false, 'print layout cleaned up');
  await page.keyboard.press('Escape');
});

await step('per-client subfolder: POP and tutorial go to the base folder, never to a literal "{{cnpj}}" folder', async () => {
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tdesk2');
    t.id = 'tdesk3';
    t.destFolder = TR.panel.dest({ path: '~/Documents/Por cliente', label: 'Por cliente', kind: 'local' }, '{{cnpj}}');
    await TR.store.set('tasks/tdesk3', t);
    const dir = await TR.media.destDir(t);
    const res = await TR.pop.create(t, { loader: false });
    return { dir, path: t.destFolder.path, pdfPath: res.pdfPath };
  });
  assert.match(r.path, /\{\{cnpj\}\}$/, 'the task keeps its per-client subfolder for the runs');
  assert.equal(r.dir, '~/Documents/Por cliente');
  assert.equal(path.resolve(r.pdfPath), path.join(home, 'Documents', 'Por cliente', 'POP - Emitir certidão negativa na prefeitura.pdf'));
  assert.deepEqual(fs.readdirSync(path.join(home, 'Documents', 'Por cliente')).filter((f) => /\{\{/.test(f)), [], 'no "{{cnpj}}" folder');
});

await step('POP with defer (re-recording): nothing written until commit(); commit writes the PDF and the task', async () => {
  const dir = path.join(home, 'Documents', 'Adiado');
  const r1 = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tdesk2');
    t.id = 'tdesk4'; t.title = 'Tarefa regravada'; t.destFolder = { path: '~/Documents/Adiado', label: 'Adiado', kind: 'local' };
    t.pop = { status: 'ready', version: 1, code: 'POP-OLD-001', pdfPath: '', assetId: null, htmlAssetId: null };
    await TR.store.set('tasks/tdesk4', t);
    const res = await TR.pop.create(t, { loader: false, save: false, defer: true });
    window.__popCommit = res.commit;
    const stored = await TR.store.get('tasks/tdesk4');
    return { pdfPath: res.pdfPath, hasCommit: typeof res.commit === 'function', storedPop: stored.pop };
  });
  assert.equal(r1.pdfPath, null);
  assert.ok(r1.hasCommit);
  assert.equal(r1.storedPop.code, 'POP-OLD-001', 'the stored POP is untouched before commit');
  assert.ok(!fs.existsSync(path.join(dir, 'POP - Tarefa regravada.pdf')), 'no PDF before commit');
  const r2 = await page.evaluate(async () => { const res = await window.__popCommit(); const stored = await TR.store.get('tasks/tdesk4'); return { pdfPath: res.pdfPath, stored: stored.pop }; });
  assert.equal(path.resolve(r2.pdfPath), path.join(dir, 'POP - Tarefa regravada.pdf'));
  assert.equal(fs.readFileSync(path.join(dir, 'POP - Tarefa regravada.pdf')).subarray(0, 5).toString(), '%PDF-');
  assert.equal(r2.stored.version, 2);
  assert.equal(path.resolve(r2.stored.pdfPath), path.join(dir, 'POP - Tarefa regravada.pdf'));
});

await step('Tutorial animado → file written in the destination folder', async () => {
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tdesk2');
    const res = await TR.video.create(t, { targetSeconds: 6, loader: true, music: 'leve' });
    return { path: res.path, ext: res.ext, size: res.size, warnings: res.warnings, assetId: res.assetId };
  });
  console.log('        video:', JSON.stringify(r));
  const file = path.join(home, 'Documents', 'Certidões', `Tutorial animado - Emitir certidão negativa na prefeitura.${r.ext}`);
  assert.equal(path.resolve(r.path), file);
  const buf = fs.readFileSync(file);
  assert.equal(buf.length, r.size);
  if (r.ext === 'mp4') assert.equal(buf.subarray(4, 8).toString(), 'ftyp'); else assert.equal(buf.readUInt32BE(0), 0x1a45dfa3);
  assert.deepEqual(r.warnings.filter((w) => w !== 'audio'), []);
});

await step('no console errors', async () => {
  const real = app.consoleErrors.filter((e) => !/favicon|fonts\.googleapis|fonts\.gstatic|net::ERR/.test(e));
  assert.deepEqual(real, []);
});

await app.close();
await site.close();
fs.rmSync(home, { recursive: true, force: true });
process.exit(summary());
