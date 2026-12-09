// desk node — TR.desk with the REAL engine through tests/harness.mjs (real fs/child_process via page bindings).
// Run: node tests/desk/engine.test.mjs   (screenshots in /tmp/tr-desk/shots)
// Covers: detection in the app, the setup wizard (system Node, engine files written to ~/TaskREC/engine,
// no network installs), live view frames from the real engine on tests/fixtures/site, click and typing
// forwarding, needUser, real-fs folder picker + Nova pasta, writeBytes(Blob), crash → auto-restart,
// stop(), and the engine being stopped when the window closes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchApp, buildApp } from '../harness.mjs';

const OUT = process.env.TR_DESK_OUT || '/tmp/tr-desk';
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name, `(${Date.now() - t0} ms)`); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', String(e.stack || e.message).split('\n').slice(0, 4).join('\n        ')); }
}
const shot = async (page, name) => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };

const html = buildApp(path.join(OUT, 'task-rec.html'));
const engineLog = [];
const app = await launchApp({ html, engineLog: (d) => engineLog.push(d) });
const { page, home } = app;
fs.mkdirSync(path.join(home, 'Documents', 'Clientes'), { recursive: true });
fs.mkdirSync(path.join(home, 'Desktop'), { recursive: true });
fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true });
fs.mkdirSync(path.join(home, 'OneDrive - Empresa Exemplo', 'Fiscal'), { recursive: true });
const engineProcs = () => [...app.procs.values()].filter((r) => (r.child.spawnargs || []).some((a) => /engine\.mjs$/.test(a)) && r.child.exitCode == null && !r.child.killed);

await step('ready: desktop available (harness), not demo', async () => {
  const r = await page.evaluate(() => TR.desk.ready);
  assert.equal(r.available, true); assert.equal(r.demo, false); assert.equal(r.platform, process.platform === 'win32' ? 'win32' : r.platform);
  const inst = await page.evaluate(async () => { const b = document.createElement('div'); document.body.append(b); const s = await TR.desk.installButton(b); const n = b.childElementCount; b.remove(); return { s, n }; });
  assert.deepEqual(inst, { s: 'running', n: 0 }, 'inside the app: no install button');
  assert.equal(await page.evaluate(() => TR.desk.ensureAccess()), true);
});

await step('full access "unavailable" for a moment: asked again quietly; still unavailable → friendly modal, "Tentar de novo"', async () => {
  // the Claude app is still opening: unavailable twice, then granted → true, no modal
  const quick = await page.evaluate(async () => {
    window.__trPerms['full-access'] = ['unavailable', 'unavailable', 'granted'];
    const ok = await TR.desk.ensureAccess();
    return { ok, modals: document.querySelectorAll('.modal').length };
  });
  assert.deepEqual(quick, { ok: true, modals: 0 });
  // still unavailable after waiting: a modal that says what to try (it does not claim a wrong install)
  await page.evaluate(() => { window.__trPerms['full-access'] = 'unavailable'; window.__trAcc = TR.desk.ensureAccess(); });
  const m = page.locator('.modal', { hasText: 'Ainda não deu para liberar o acesso' });
  await m.waitFor({ state: 'visible', timeout: 15000 });
  assert.match(await m.innerText(), /terminando de abrir/);
  await shot(page, '01b-access-unavailable');
  await m.locator('button', { hasText: 'Tentar de novo' }).click();
  await m.locator('[role=status]', { hasText: 'Ainda não foi liberado' }).waitFor({ state: 'visible', timeout: 10000 });
  await page.evaluate(() => { window.__trPerms['full-access'] = 'granted'; });
  await m.locator('button', { hasText: 'Tentar de novo' }).click();
  await m.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await page.evaluate(() => window.__trAcc), true);
});

await step('fs: ~ maps to HOME, writeBytes(Blob) and UTF-8 text on the real disk', async () => {
  const r = await page.evaluate(async () => {
    const f = TR.desk.fs;
    const p1 = await f.writeText('~/Documents/olá.txt', 'Certidão — ação');
    const p2 = await f.writeBytes('~/Downloads/x.bin', new Blob([new Uint8Array([37, 80, 68, 70, 0, 255, 128])]));
    return { home: await f.home(), p1, p2, list: (await f.list('~/Documents')).map((e) => e.name + (e.isDirectory ? '/' : '')).sort() };
  });
  assert.equal(r.home, home);
  assert.equal(fs.readFileSync(path.join(home, 'Documents', 'olá.txt'), 'utf8'), 'Certidão — ação');
  assert.deepEqual([...fs.readFileSync(path.join(home, 'Downloads', 'x.bin'))], [37, 80, 68, 70, 0, 255, 128]);
  assert.deepEqual(r.list, ['Clientes/', 'olá.txt']);
});

await step('setup wizard: system Node, engine files to ~/TaskREC/engine, test step starts the engine', async () => {
  const before = await page.evaluate(() => TR.desk.setup.check());
  assert.equal(before.node, true, JSON.stringify(before));
  await page.evaluate(() => { window.__wz = TR.desk.setup.open(); });
  await page.waitForSelector('.dk-wz');
  await page.getByRole('button', { name: 'Preparar este computador' }).click();
  await page.waitForTimeout(700);
  await shot(page, 'engine-01-wizard-running');
  await page.waitForFunction(() => [...document.querySelectorAll('.modal button')].some((b) => /Concluir|Tentar de novo/.test(b.textContent)), null, { timeout: 120000 });
  await shot(page, 'engine-02-wizard-done');
  const failed = await page.locator('.dk-wz-err:not([hidden])').count();
  if (failed) throw new Error('wizard failed: ' + (await page.locator('.dk-wz-err').textContent()) + '\n' + engineLog.join('').slice(-1500));
  await page.getByRole('button', { name: 'Concluir' }).click();
  const r = await page.evaluate(async () => ({ wz: await window.__wz, check: await TR.desk.setup.check(), ver: await TR.desk.engineVersion() }));
  assert.ok(r.check.ready && r.check.engine, JSON.stringify(r.check));
  const eng = path.join(home, 'TaskREC', 'engine');
  assert.ok(fs.existsSync(path.join(eng, 'engine.mjs')) && fs.existsSync(path.join(eng, 'lib', 'session.mjs')) && fs.existsSync(path.join(eng, 'package.json')));
  assert.equal(fs.readFileSync(path.join(eng, '.taskrec-version'), 'utf8').trim(), r.ver);
  assert.equal(engineProcs().length, 1, 'engine running after the test step');
});

await step('setup is idempotent: second run does not rewrite engine files', async () => {
  const f = path.join(home, 'TaskREC', 'engine', 'engine.mjs');
  const m0 = fs.statSync(f).mtimeMs;
  await page.evaluate(() => { window.__wz = TR.desk.setup.open(); });
  await page.getByRole('button', { name: 'Preparar este computador' }).click();
  await page.getByRole('button', { name: 'Concluir' }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: 'Concluir' }).click();
  assert.equal(fs.statSync(f).mtimeMs, m0);
  assert.equal(engineProcs().length, 1, 'still one engine');
});

let sid;
await step('engine.call hello + browser.open; live view shows real frames of the fixture site', async () => {
  const hello = await page.evaluate(() => TR.desk.engine.call('hello'));
  assert.ok(Array.isArray(hello.browsers) && hello.browsers.length, JSON.stringify(hello));
  await page.evaluate(() => {
    const h = document.createElement('div');
    h.id = 'dk-host';
    h.style.cssText = 'position:fixed;inset:0;z-index:50;background:var(--bg,#1a1a1a);overflow:auto;padding:24px 40px';
    h.innerHTML = '<h2 style="margin:0 0 14px;font:600 20px system-ui;color:#eee">Motor real — site de teste</h2><div id="dk-lv"></div>';
    document.body.append(h);
  });
  sid = await page.evaluate(async (url) => {
    const { sessionId } = await TR.desk.engine.call('browser.open', { mode: 'headless', viewport: { width: 1280, height: 800 }, downloadsDir: '~/Downloads' });
    window.__lv = TR.desk.liveView(document.getElementById('dk-lv'), { sessionId, pinned: true, onStop: () => {} });
    await TR.desk.engine.call('page.goto', { sessionId, url });
    window.__lv.setState('running');
    window.__lv.setStatus({ text: 'Abrindo o portal de teste', step: 1, total: 3 });
    return sessionId;
  }, app.fixturesUrl + '/index.html');
  await page.waitForSelector('#dk-lv .dk-live.dk-has-frame', { timeout: 30000 });
  await page.waitForFunction(() => /127\.0\.0\.1/.test(document.querySelector('.dk-lv-url').textContent), null, { timeout: 10000 });
  await page.waitForTimeout(600);
  await shot(page, 'engine-03-liveview-real');
});

async function clickByName(name, role) {
  const elx = await page.evaluate(async ([s, n, r]) => (await TR.desk.engine.call('page.snapshot', { sessionId: s })).elements.find((e) => e.name === n && (!r || e.role === r) && e.visible !== false), [sid, name, role]);
  assert.ok(elx, 'element ' + name);
  const b = await page.locator('.dk-lv-canvas').boundingBox();
  const vw = 1280, vh = 800, ratio = vw / vh;
  let dw = b.width, dh = b.height, ox = 0, oy = 0;
  if (b.width / b.height > ratio) { dw = b.height * ratio; ox = (b.width - dw) / 2; } else { dh = b.width / ratio; oy = (b.height - dh) / 2; }
  await page.mouse.click(b.x + ox + ((elx.x + elx.w / 2) / vw) * dw, b.y + oy + ((elx.y + elx.h / 2) / vh) * dh);
  return elx;
}

await step('click forwarding: clicking "Entrar" on the live view navigates the real page', async () => {
  await clickByName('Entrar', 'link');
  await page.waitForFunction(async (s) => /login\.html/.test((await TR.desk.engine.call('page.snapshot', { sessionId: s })).url), sid, { timeout: 15000 });
  await page.waitForFunction(() => /login\.html/.test(document.querySelector('.dk-lv-url').textContent), null, { timeout: 10000 });
});

await step('typing forwarding: click "usuário", type with accents, Backspace, Tab', async () => {
  const snap = await page.evaluate((s) => TR.desk.engine.call('page.snapshot', { sessionId: s }), sid);
  const user = snap.elements.find((e) => e.tag === 'input' && (e.type === 'text' || !e.type) && e.visible !== false);
  assert.ok(user, 'text input on login page: ' + JSON.stringify(snap.elements.map((e) => [e.role, e.name, e.tag, e.type])));
  await clickByName(user.name, user.role);
  await page.waitForFunction(() => document.activeElement?.classList.contains('dk-lv-kb'));
  await page.keyboard.type('joãoo');
  await page.keyboard.press('Backspace');
  await page.waitForFunction(async ([s, n]) => (await TR.desk.engine.call('page.snapshot', { sessionId: s })).elements.find((e) => e.name === n && e.tag === 'input')?.value === 'joão', [sid, user.name], { timeout: 15000 });
  await page.keyboard.press('Tab');
  await page.keyboard.type('segredo123');
  await page.waitForFunction(async (s) => (await TR.desk.engine.call('page.snapshot', { sessionId: s })).elements.some((e) => e.type === 'password' && e.value && e.value !== ''), sid, { timeout: 15000 });
  const pw = await page.evaluate(async (s) => (await TR.desk.engine.call('page.snapshot', { sessionId: s })).elements.find((e) => e.type === 'password').value, sid);
  assert.ok(!pw.includes('segredo'), 'password value is masked in snapshots');
  await page.waitForTimeout(500);
  await shot(page, 'engine-04-typed');
});

await step('needUser on the real view: overlay, "Já resolvi" resolves', async () => {
  await page.evaluate(() => { window.__need = window.__lv.needUser({ kind: 'login', message: 'Entre com o seu usuário e senha na tela ao vivo e depois aperte “Já resolvi”.' }); });
  await page.waitForSelector('.dk-lv-need:not([hidden])');
  await shot(page, 'engine-05-need');
  await page.locator('.dk-lv-ok').click();
  assert.equal(await page.evaluate(() => window.__need), 'done');
});

await step('folder picker on the real disk: Documentos, Nova pasta (created on disk), Nuvem shows OneDrive', async () => {
  await page.evaluate(() => { window.__pick = TR.desk.pickFolder({ title: 'Onde salvar as certidões' }); });
  await page.waitForSelector('.dk-pk-place >> text=Documentos');
  await page.locator('.dk-pk-place', { hasText: 'Documentos' }).click();
  await page.waitForSelector('.dk-pk-row.dir >> text=Clientes');
  await page.locator('.dk-pk-new').click();
  await page.locator('.modal input').last().fill('Certidões 2026');
  await page.getByRole('button', { name: 'Criar pasta' }).click();
  await page.waitForFunction(() => document.querySelector('.dk-pk-crumb.on')?.textContent === 'Certidões 2026');
  assert.ok(fs.statSync(path.join(home, 'Documents', 'Certidões 2026')).isDirectory());
  await page.locator('.dk-pk-tab', { hasText: 'Nuvem sincronizada' }).click();
  await page.waitForSelector('.dk-pk-place >> text=OneDrive');
  await page.waitForSelector('.dk-pk-row.dir >> text=Fiscal');
  await shot(page, 'engine-06-picker-nuvem');
  await page.locator('.dk-pk-row.dir', { hasText: 'Fiscal' }).click();
  await page.waitForFunction(() => document.querySelector('.dk-pk-crumb.on')?.textContent === 'Fiscal');
  await page.getByRole('button', { name: 'Escolher esta pasta' }).click();
  const r = await page.evaluate(() => window.__pick);
  assert.deepEqual(r, { path: path.join(home, 'OneDrive - Empresa Exemplo', 'Fiscal'), label: 'Fiscal', kind: 'nuvem' });
});

await step('engine crash → live view tells the person, engine restarts, calls work again', async () => {
  const pidBefore = engineProcs()[0]?.child.pid;
  assert.ok(pidBefore, 'engine running');
  await page.evaluate(() => { window.__restarted = null; window.__exit = null; TR.desk.engine.on('exit', (d) => { window.__exit = d; }); TR.desk.engine.on('restart', (d) => { window.__restarted = d; }); });
  engineProcs()[0].child.kill('SIGKILL');
  await page.waitForFunction(() => window.__exit, null, { timeout: 10000 });
  assert.equal(await page.evaluate(() => window.__exit.unexpected), true);
  await page.waitForFunction(() => /motor do Task REC parou/.test(document.querySelector('.dk-lv-ph-t')?.textContent || ''), null, { timeout: 5000 });
  await shot(page, 'engine-07-crash');
  await page.waitForFunction(() => window.__restarted, null, { timeout: 30000 });
  const hello = await page.evaluate(() => TR.desk.engine.call('hello'));
  assert.ok(hello.version);
  const procs = engineProcs();
  assert.equal(procs.length, 1);
  assert.notEqual(procs[0].child.pid, pidBefore);
  // the owner opens a new browser and points the live view at it
  const sid2 = await page.evaluate(async (url) => {
    const { sessionId } = await TR.desk.engine.call('browser.open', { mode: 'headless', viewport: { width: 1280, height: 800 } });
    window.__lv.setSession(sessionId);
    await TR.desk.engine.call('page.goto', { sessionId, url });
    return sessionId;
  }, app.fixturesUrl + '/certidoes.html');
  sid = sid2;
  await page.waitForSelector('#dk-lv .dk-live.dk-has-frame', { timeout: 30000 });
});

await step('stop(): engine ends; next call starts it on demand', async () => {
  await page.evaluate(() => { window.__lv.destroy(); return TR.desk.engine.stop(); });
  await page.waitForTimeout(300);
  assert.equal(engineProcs().length, 0, 'stopped');
  assert.equal(await page.evaluate(() => TR.desk.engine.running), false);
  const st = await page.evaluate(() => window.__restarted?.count || 0);
  assert.ok(st <= 1, 'a requested stop is not a crash (no extra restart)');
  const h = await page.evaluate(() => TR.desk.engine.call('hello'));
  assert.ok(h.version);
  assert.equal(engineProcs().length, 1);
});

await step('closing the window stops the engine', async () => {
  await page.close({ runBeforeUnload: true }); // like closing the app window (pagehide)
  const t0 = Date.now();
  while (engineProcs().length && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 100));
  assert.equal(engineProcs().length, 0, 'engine killed on pagehide');
});

await step('no console errors', async () => {
  const errs = app.consoleErrors.filter((e) => !/fonts\.(googleapis|gstatic)|ERR_NAME_NOT_RESOLVED|net::ERR/.test(e));
  assert.deepEqual(errs, []);
});

await app.close();
const failed = results.filter((r) => r[0] !== 'ok');
console.log(`\n${results.length - failed.length}/${results.length} passed` + (failed.length ? ` — FAILED: ${failed.map((f) => f[1]).join('; ')}` : ''));
process.exit(failed.length ? 1 : 0);
