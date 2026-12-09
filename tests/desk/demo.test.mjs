// desk node — TR.desk in plain Chromium (no window.claude → local + demo mode).
// Run: node tests/desk/demo.test.mjs   (screenshots in /tmp/tr-desk/shots, deviceScaleFactor 1)
// Covers: detection, path helpers, the JSON-lines parser, demo fs, live view frames + click/typing
// forwarding on the simulated "Prefeitura Exemplo", recording (rec.step / rec.done), a run with one captcha
// need answered with "Já resolvi", folder picker (tabs, rede validation, Nova pasta), file picker, wizard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadPlaywright, buildApp } from '../harness.mjs';

const OUT = process.env.TR_DESK_OUT || '/tmp/tr-desk';
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name, `(${Date.now() - t0} ms)`); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', String(e.stack || e.message).split('\n').slice(0, 3).join('\n        ')); }
}
const shot = async (page, name) => { await page.waitForTimeout(250); const p = path.join(SHOTS, name + '.png'); await page.screenshot({ path: p }); return p; };

const { chromium } = loadPlaywright();
const html = buildApp(path.join(OUT, 'task-rec.html'));
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'pt-BR' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + (e.stack || e.message)));
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.location()?.url || '')) errors.push('console: ' + m.text()); });
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
await page.goto('file://' + html + '?demo');

/* host for the live view: a page-like area above the app (modals still go above it) */
const mountHost = () => page.evaluate(() => {
  document.getElementById('dk-host')?.remove();
  const h = document.createElement('div');
  h.id = 'dk-host';
  h.style.cssText = 'position:fixed;inset:0;z-index:50;background:var(--bg,#1a1a1a);overflow:auto;padding:24px 40px';
  h.innerHTML = '<h2 style="margin:0 0 14px;font:600 20px var(--sans,system-ui);color:#eee">Gravar tarefa — Certidão negativa (teste)</h2><div id="dk-lv"></div><p style="color:#999;height:600px">conteúdo abaixo da tela ao vivo…</p>';
  document.body.append(h);
});

await step('ready: no desktop → demo, imitates Windows', async () => {
  const r = await page.evaluate(() => TR.desk.ready);
  assert.deepEqual(r, { available: false, platform: 'win32', demo: true });
  assert.equal(await page.evaluate(() => TR.desk.status().engineRunning), true);
});

await step('path helpers (win32 + posix rules)', async () => {
  const r = await page.evaluate(() => {
    const P = TR.desk.path;
    return {
      join: P.join('C:\\Users\\voce', 'Documents', '..', 'Clientes', 'a.pdf'),
      joinSlash: P.join('C:/Users/voce/', 'Docs/x'),
      unc: P.isUnc('\\\\servidor\\contabil\\CND'), notUnc: P.isUnc('C:\\x'),
      uncDir: P.dirname('\\\\servidor\\contabil\\CND'), uncRootDir: P.dirname('\\\\servidor\\contabil'),
      base: P.basename('C:\\a\\b\\Certidão.pdf'), ext: P.extname('x.tar.PFX'),
      inside: P.inside('c:\\users\\VOCE\\docs', 'C:\\Users\\voce'), notInside: P.inside('C:\\Users\\vocex', 'C:\\Users\\voce'),
      safe: P.safeName('Certidão 12.345.678/0001-90 <a>?.pdf'), drive: P.dirname('D:\\'),
    };
  });
  assert.equal(r.join, 'C:\\Users\\voce\\Clientes\\a.pdf');
  assert.equal(r.joinSlash, 'C:\\Users\\voce\\Docs\\x');
  assert.equal(r.unc, true); assert.equal(r.notUnc, false);
  assert.equal(r.uncDir, '\\\\servidor\\contabil\\'); // a UNC share root keeps its slash, like C:\\
  assert.equal(r.uncRootDir, '\\\\servidor\\contabil\\');
  assert.equal(r.base, 'Certidão.pdf'); assert.equal(r.ext, '.PFX');
  assert.equal(r.inside, true); assert.equal(r.notInside, false);
  assert.ok(!/[<>:"/\\|?*]/.test(r.safe), r.safe);
  assert.equal(r.drive, 'D:\\');
});

await step('JSON-lines parser: split chunks, CRLF, UTF-8 split across byte chunks, garbage', async () => {
  const r = await page.evaluate(() => {
    const got = [];
    const off = TR.desk.engine.on('test.evt', (d) => got.push(d));
    const feed = TR.desk.engine._feed;
    feed('{"event":"test.evt","data":{"a":1}}\n{"ev');
    feed('ent":"test.evt","data":{"b":"certid\u00e3o"}}\r\n\n');
    feed('isto não é JSON\n');
    const bytes = new TextEncoder().encode('{"event":"test.evt","data":{"c":"ação"}}\n');
    const cut = bytes.indexOf(0xc3) + 1; // in the middle of "ç"
    feed(bytes.slice(0, cut)); feed(bytes.slice(cut));
    feed('{"event":"test.evt","data":{"d":true}}'); // no newline yet: must wait
    const before = got.length;
    feed('\n');
    off();
    return { got, before, tail: TR.desk.engine.logTail() };
  });
  assert.deepEqual(r.got, [{ a: 1 }, { b: 'certidão' }, { c: 'ação' }, { d: true }]);
  assert.equal(r.before, 3);
  assert.ok(r.tail.some((l) => l.includes('isto não é JSON')), 'garbage goes to the log tail');
});

await step('demo fs: home, write/read text and bytes, list, uniquePath, tmpFile', async () => {
  const r = await page.evaluate(async () => {
    const f = TR.desk.fs;
    const home = await f.home();
    const p = await f.writeText('~/Documents/Clientes/teste ção.txt', 'olá mundo');
    const txt = await f.readText(p);
    const bp = await f.writeBytes('~/Downloads/bin.dat', new Blob([new Uint8Array([0, 1, 2, 250, 255])]));
    const bytes = Array.from(await f.readBytes(bp));
    const list = (await f.list('~/Documents/Clientes')).map((e) => e.name);
    const uniq = await f.uniquePath(f.dirname(p), 'teste ção.txt');
    const tmp = await f.tmpFile('x.html');
    return { home, p, txt, bytes, list, uniq, tmp, exists: await f.exists(p), sep: f.sep };
  });
  assert.equal(r.home, 'C:\\Users\\voce');
  assert.equal(r.p, 'C:\\Users\\voce\\Documents\\Clientes\\teste ção.txt');
  assert.equal(r.txt, 'olá mundo');
  assert.deepEqual(r.bytes, [0, 1, 2, 250, 255]);
  assert.ok(r.list.includes('teste ção.txt'));
  assert.match(r.uniq, /teste ção \(2\)\.txt$/);
  assert.match(r.tmp, /^C:\\Users\\voce\\TaskREC\\tmp\\.*x\.html$/);
  assert.equal(r.exists, true); assert.equal(r.sep, '\\');
});

await step('known folders: Windows answer (OneDrive - <Empresa>\\Documentos) wins; PowerShell missing → usual folders', async () => {
  const r = await page.evaluate(async () => {
    const f = TR.desk.fs;
    const docs = 'C:\\Users\\voce\\OneDrive - Contabil Exemplo\\Documentos';
    const desk = 'C:\\Users\\voce\\OneDrive - Contabil Exemplo\\Área de Trabalho';
    await f.ensureDir(docs); await f.ensureDir(desk);
    const orig = TR.desk.runProc;
    const calls = [];
    const b64 = (s) => { let o = ''; for (const c of new TextEncoder().encode(s)) o += String.fromCharCode(c); return btoa(o); };
    TR.desk.runProc = async (cmd, args) => { calls.push([cmd, args.join(' ')]); return { code: 0, stdout: b64(desk + '\n' + docs) + '\r\n', stderr: '' }; };
    let kfm, dest, fallback;
    try {
      kfm = await TR.desk.knownFolders({ refresh: true });
      dest = await TR.exec.destDir({ title: 'Certidão negativa' });
      TR.desk.runProc = async () => { throw Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' }); };
      fallback = await TR.desk.knownFolders({ refresh: true });
    } finally { TR.desk.runProc = orig; await TR.desk.knownFolders({ refresh: true }); }
    return { kfm, dest, fallback, calls };
  });
  assert.equal(r.calls.length, 1); assert.equal(r.calls[0][0], 'powershell.exe'); assert.match(r.calls[0][1], /GetFolderPath\('MyDocuments'\)/);
  assert.equal(r.kfm.documents, 'C:\\Users\\voce\\OneDrive - Contabil Exemplo\\Documentos');
  assert.equal(r.kfm.desktop, 'C:\\Users\\voce\\OneDrive - Contabil Exemplo\\Área de Trabalho');
  assert.equal(r.dest, 'C:\\Users\\voce\\OneDrive - Contabil Exemplo\\Documentos\\Task REC\\Certidão negativa', 'outputs go where Explorer shows Documentos');
  assert.equal(r.fallback.documents, 'C:\\Users\\voce\\Documents');
  assert.equal(r.fallback.desktop, 'C:\\Users\\voce\\Desktop');
});

let sid;
await step('live view: demo browser frames appear (pinned, 16:10)', async () => {
  await mountHost();
  sid = await page.evaluate(async () => {
    const { sessionId } = await TR.desk.engine.call('browser.open', { mode: 'headless', viewport: { width: 1280, height: 800 } });
    window.__lv = TR.desk.liveView(document.getElementById('dk-lv'), { sessionId, pinned: true, onPause: () => {}, onStop: () => {} });
    await TR.desk.engine.call('page.goto', { sessionId, url: 'https://portal.prefeitura.exemplo.gov.br/' });
    window.__lv.setState('recording');
    window.__lv.setStatus({ text: 'Abra o portal da prefeitura', step: 1, total: 7 });
    return sessionId;
  });
  await page.waitForSelector('#dk-lv .dk-live.dk-has-frame', { timeout: 10000 });
  await page.waitForFunction(() => /prefeitura/.test(document.querySelector('.dk-lv-url').textContent));
  await shot(page, 'demo-01-liveview');
  const box = await page.locator('.dk-lv-screen').boundingBox();
  assert.ok(Math.abs(box.width / box.height - 1.6) < 0.02, 'screen 16:10: ' + JSON.stringify(box));
  assert.ok(box.width >= 900, 'large live view: ' + box.width);
});

/** Clicks the live view canvas on an element found by name in page.snapshot (viewport px → screen px). */
async function clickByName(name) {
  const elx = await page.evaluate(async ([s, n]) => (await TR.desk.engine.call('page.snapshot', { sessionId: s })).elements.find((e) => e.name === n), [sid, name]);
  assert.ok(elx, 'element ' + name);
  const b = await page.locator('.dk-lv-canvas').boundingBox();
  // the frame is drawn with object-fit: contain → account for letterboxing
  const ratio = 1280 / 800;
  let dw = b.width, dh = b.height, ox = 0, oy = 0;
  if (b.width / b.height > ratio) { dw = b.height * ratio; ox = (b.width - dw) / 2; } else { dh = b.width / ratio; oy = (b.height - dh) / 2; }
  const sx = b.x + ox + ((elx.x + elx.w / 2) / 1280) * dw, sy = b.y + oy + ((elx.y + elx.h / 2) / 800) * dh;
  await page.mouse.click(sx, sy);
  return elx;
}

await step('click forwarding: clicking "Certidões" on the canvas opens the page', async () => {
  await clickByName('Certidões');
  await page.waitForFunction(async (s) => (await TR.desk.engine.call('page.snapshot', { sessionId: s })).url.includes('/certidoes'), sid, { timeout: 8000 });
  await page.waitForFunction(() => /certidoes/.test(document.querySelector('.dk-lv-url').textContent));
});

await step('typing forwarding: click CNPJ, type with the keyboard, Backspace', async () => {
  await clickByName('CNPJ do contribuinte');
  await page.waitForFunction(() => document.activeElement?.classList.contains('dk-lv-kb'));
  await page.keyboard.type('12.345.678/0001-909');
  await page.keyboard.press('Backspace');
  await page.waitForFunction(async (s) => {
    const sn = await TR.desk.engine.call('page.snapshot', { sessionId: s });
    return sn.elements.find((e) => e.name === 'CNPJ do contribuinte')?.value === '12.345.678/0001-90';
  }, sid, { timeout: 8000 });
  await shot(page, 'demo-02-typed');
});

await step('scroll is forwarded (input.scroll) and fullscreen toggles', async () => {
  await page.evaluate(() => {
    window.__sent = [];
    const orig = TR.desk.engine.call;
    window.__origCall = orig;
    TR.desk.engine.call = function (cmd, args, o) { window.__sent.push([cmd, args]); return orig.call(this, cmd, args, o); };
  });
  const b = await page.locator('.dk-lv-canvas').boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, 300);
  await page.waitForFunction(() => window.__sent.some(([c]) => c === 'input.scroll'));
  const sc = await page.evaluate(() => window.__sent.find(([c]) => c === 'input.scroll')[1]);
  assert.equal(sc.dy, 300);
  await page.getByRole('button', { name: 'Tela cheia' }).click();
  assert.equal(await page.locator('.dk-live.dk-full').count(), 1);
  await shot(page, 'demo-03-fullscreen');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.dk-live.dk-full').count(), 0);
  await page.evaluate(() => { TR.desk.engine.call = window.__origCall; });
});

await step('recording: autoplay emits rec.step with screenshots, then rec.done', async () => {
  const r = await page.evaluate(async (s) => {
    const steps = [];
    let done = null;
    const off1 = TR.desk.engine.on('rec.step', (d) => { if (d.sessionId === s) steps.push(d.step); });
    const off2 = TR.desk.engine.on('rec.done', (d) => { if (d.sessionId === s) done = d; });
    await TR.desk.engine.call('page.goto', { sessionId: s, url: 'https://portal.prefeitura.exemplo.gov.br/' });
    await TR.desk.engine.call('rec.start', { sessionId: s });
    window.__lv.setState('recording');
    await TR.desk.sim.autoplay(s);
    const t0 = Date.now();
    while (!done && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 100));
    off1(); off2();
    return { steps: steps.map((x) => ({ action: x.action, desc: x.desc, shot: !!x.shot?.data, w: x.shot?.width, box: !!x.box, value: x.value })), done: done && done.steps.length };
  }, sid);
  assert.ok(r.steps.length >= 4, JSON.stringify(r.steps));
  assert.ok(r.steps.every((x) => x.shot && x.w > 0 && x.desc), 'steps have screenshot + desc');
  assert.ok(r.steps.some((x) => x.action === 'fill' && /\d/.test(x.value || '')), 'fill step with value');
  assert.ok(r.done >= 4, 'rec.done steps');
  await shot(page, 'demo-04-after-recording');
});

await step('run: demo script → run.step, one captcha run.need → "Já resolvi" → run.done with renamed output', async () => {
  // a fresh browser for the run, like the run module does
  sid = await page.evaluate(async (old) => {
    window.__run = { steps: [], needs: [], done: null };
    await TR.desk.engine.call('browser.close', { sessionId: old }).catch(() => {});
    const { sessionId } = await TR.desk.engine.call('browser.open', { mode: 'headless' });
    window.__lv.setSession(sessionId);
    window.__lv.setState('running');
    return sessionId;
  }, sid);
  await page.evaluate(async (s) => {
    const lv = window.__lv;
    const offs = [
      TR.desk.engine.on('run.step', (d) => { if (d.sessionId !== s) return; window.__run.steps.push(d); lv.setStatus({ text: d.message, step: d.index + 1, total: d.total, state: 'running' }); }),
      TR.desk.engine.on('run.need', async (d) => {
        if (d.sessionId !== s) return;
        window.__run.needs.push(d);
        window.__run.needAnswer = await lv.needUser({ kind: d.kind, message: d.message });
        await TR.desk.engine.call('run.continue', { sessionId: s });
      }),
      TR.desk.engine.on('run.done', (d) => { if (d.sessionId === s) { window.__run.done = d; lv.setState(d.status === 'ok' ? 'done' : 'error'); offs.forEach((f) => f()); } }),
    ];
    await TR.desk.engine.call('run.start', { sessionId: s, script: TR.desk.demoScript(), vars: { cnpj: '12.345.678/0001-90' }, options: { downloadsDir: '~/Downloads/TaskREC', fileName: 'Certidão {{cnpj}} {{data}}.pdf' } });
  }, sid);
  await page.waitForSelector('.dk-lv-need:not([hidden]) .dk-lv-ok', { timeout: 20000 });
  assert.equal(await page.locator('.dk-live[data-state="waiting"]').count(), 1);
  await page.waitForTimeout(400);
  await shot(page, 'demo-05-need-captcha');
  // the person solves the captcha on the live view, then presses "Já resolvi"
  await clickByName('Não sou um robô').catch(() => {});
  await page.locator('.dk-lv-ok').click();
  await page.waitForFunction(() => window.__run.done, null, { timeout: 30000 });
  const r = await page.evaluate(async () => {
    const o = window.__run.done.outputs[0];
    const bytes = o ? await TR.desk.fs.readBytes(o.path) : null;
    return { done: window.__run.done, needs: window.__run.needs.length, answer: window.__run.needAnswer, steps: window.__run.steps.length, head: bytes && String.fromCharCode(...bytes.slice(0, 5)) };
  });
  assert.equal(r.done.status, 'ok', JSON.stringify(r.done));
  assert.equal(r.needs, 1, 'exactly one need');
  assert.equal(r.answer, 'done');
  assert.ok(r.steps >= 14, 'running + ok for every step: ' + r.steps);
  assert.match(r.done.outputs[0].name, /^Certidão 12\.345\.678.0001-90 \d\d-\d\d-\d{4}\.pdf$/);
  assert.match(r.done.outputs[0].path, /^C:\\Users\\voce\\Downloads\\TaskREC\\/);
  assert.equal(r.head, '%PDF-');
  await shot(page, 'demo-06-run-done');
});

await step('needUser resolves "cleared" on clearNeed; destroy removes the view and stops frames', async () => {
  const r = await page.evaluate(async () => {
    const p = window.__lv.needUser({ kind: 'code', message: 'Digite o código que chegou no celular.' });
    await new Promise((r) => setTimeout(r, 50));
    window.__lv.clearNeed();
    const a = await p;
    window.__lv.destroy();
    return { a, gone: !document.querySelector('#dk-lv .dk-live') };
  });
  assert.deepEqual(r, { a: 'cleared', gone: true });
  await page.evaluate(() => document.getElementById('dk-host')?.remove());
});

await step('folder picker: Este computador → Documentos → Clientes, Nova pasta, choose', async () => {
  await page.evaluate(() => { window.__pick = TR.desk.pickFolder({ title: 'Onde salvar as certidões' }); });
  await page.waitForSelector('.dk-pk .dk-pk-row');
  await page.locator('.dk-pk-place', { hasText: 'Documentos' }).click();
  await page.locator('.dk-pk-row.dir', { hasText: 'Clientes' }).click();
  await page.waitForFunction(() => document.querySelector('.dk-pk-crumb.on')?.textContent === 'Clientes');
  await shot(page, 'demo-07-picker-local');
  await page.locator('.dk-pk-new').click();
  const input = page.locator('.modal input').last();
  await input.fill('Certidões: 2026');
  await page.getByRole('button', { name: 'Criar pasta' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.modal .hint')].some((h) => /não pode ter estes sinais/.test(h.textContent)));
  await shot(page, 'demo-07b-newfolder-invalid');
  assert.equal(await page.locator('.dk-pk-crumb.on').textContent(), 'Clientes', 'invalid name rejected');
  await input.fill('Certidões 2026');
  await page.getByRole('button', { name: 'Criar pasta' }).click();
  await page.waitForFunction(() => document.querySelector('.dk-pk-crumb.on')?.textContent === 'Certidões 2026');
  await page.getByRole('button', { name: 'Escolher esta pasta' }).click();
  const r = await page.evaluate(() => window.__pick);
  assert.deepEqual(r, { path: 'C:\\Users\\voce\\Documents\\Clientes\\Certidões 2026', label: 'Certidões 2026', kind: 'local' });
});

await step('folder picker: Pasta da rede validation + \\\\servidor\\contabil, Nuvem tab', async () => {
  await page.evaluate(() => { window.__pick = TR.desk.pickFolder({ title: 'Pasta da rede' }); });
  await page.waitForFunction(() => document.querySelector('.dk-pk-crumb.on')?.textContent === 'Certidões 2026', null, { timeout: 8000 }); // reopens the last folder
  await page.locator('.dk-pk-tab', { hasText: 'Pasta da rede' }).click();
  await page.locator('.dk-pk-netin').fill('servidor/contabil');
  await page.locator('.dk-pk-netrow .btn').click();
  await page.waitForSelector('.dk-pk-netmsg.err');
  assert.match(await page.locator('.dk-pk-netmsg').textContent(), /duas barras invertidas/);
  await page.locator('.dk-pk-netin').fill('\\\\servidor\\naoexiste');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /Não consegui abrir/.test(document.querySelector('.dk-pk-netmsg')?.textContent || ''));
  await page.locator('.dk-pk-netin').fill('\\\\servidor\\contabil');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.dk-pk-row.dir >> text=CND');
  await shot(page, 'demo-08-picker-rede');
  await page.locator('.dk-pk-tab', { hasText: 'Nuvem sincronizada' }).click();
  await page.waitForSelector('.dk-pk-place >> text=OneDrive');
  const cloud = await page.locator('.dk-pk-place').allTextContents();
  assert.ok(cloud.some((t) => /OneDrive/.test(t)) && cloud.some((t) => /Dropbox/.test(t)) && cloud.some((t) => /Google Drive/.test(t)), cloud.join('|'));
  await shot(page, 'demo-09-picker-nuvem');
  await page.locator('.dk-pk-tab', { hasText: 'Pasta da rede' }).click();
  await page.locator('.dk-pk-place', { hasText: 'servidor' }).click();
  await page.waitForSelector('.dk-pk-row.dir >> text=Fiscal');
  await page.locator('.dk-pk-row.dir', { hasText: 'Fiscal' }).click();
  await page.waitForFunction(() => document.querySelector('.dk-pk-crumb.on')?.textContent === 'Fiscal');
  await page.getByRole('button', { name: 'Escolher esta pasta' }).click();
  const r = await page.evaluate(() => window.__pick);
  assert.deepEqual(r, { path: '\\\\servidor\\contabil\\Fiscal', label: 'Fiscal', kind: 'rede' });
});

await step('file picker: only .pfx shown, choose a certificate', async () => {
  await page.evaluate(() => { window.__pick = TR.desk.pickFile({ title: 'Escolha o certificado digital', exts: ['.pfx', '.p12'] }); });
  await page.waitForSelector('.dk-pk');
  await page.locator('.dk-pk-tab', { hasText: 'Este computador' }).click();
  await page.locator('.dk-pk-place', { hasText: 'Documentos' }).click();
  await page.locator('.dk-pk-row.dir', { hasText: 'Certificados' }).click();
  await page.waitForSelector('.dk-pk-row.file');
  const names = await page.locator('.dk-pk-row.file').allTextContents();
  assert.ok(names.length && names.every((n) => /\.(pfx|p12)$/i.test(n.trim())), names.join('|'));
  await page.locator('.dk-pk-row.file').first().click();
  await shot(page, 'demo-10-picker-file');
  await page.getByRole('button', { name: 'Escolher este arquivo' }).click();
  const r = await page.evaluate(() => window.__pick);
  assert.match(r.path, /^C:\\Users\\voce\\Documents\\Certificados\\.+\.pfx$/i);
  assert.equal(r.name, r.path.split('\\').pop());
});

await step('setup wizard (demo): one button, friendly progress, Concluir', async () => {
  await page.evaluate(() => { window.__wz = TR.desk.setup.open(); });
  await page.waitForSelector('.dk-wz');
  await shot(page, 'demo-11-wizard-start');
  await page.getByRole('button', { name: 'Preparar este computador' }).click();
  await page.waitForTimeout(900);
  await shot(page, 'demo-12-wizard-running');
  await page.getByRole('button', { name: 'Concluir' }).waitFor({ timeout: 20000 });
  await shot(page, 'demo-13-wizard-done');
  await page.getByRole('button', { name: 'Concluir' }).click();
  const r = await page.evaluate(() => window.__wz);
  assert.ok(r === true || r?.ready === true, JSON.stringify(r));
});

await step('install button without the desktop app: friendly note', async () => {
  const r = await page.evaluate(async () => {
    const box = document.createElement('div');
    document.body.append(box);
    const st = await TR.desk.installButton(box);
    const t = box.textContent; box.remove();
    return { st, t };
  });
  assert.equal(r.st, 'unavailable');
  assert.match(r.t, /aplicativo do Claude/);
});

await step('ensureAccess in demo → true; engine.call unknown command → friendly DEMO error', async () => {
  const r = await page.evaluate(async () => {
    const a = await TR.desk.ensureAccess();
    let err = null;
    try { await TR.desk.engine.call('nao.existe', {}); } catch (e) { err = { code: e.code, msg: TR.desk.friendlyError(e) }; }
    return { a, err };
  });
  assert.equal(r.a, true);
  assert.equal(r.err.code, 'DEMO');
});

await step('no console errors', async () => { assert.deepEqual(errors, []); });

await browser.close();
const failed = results.filter((r) => r[0] !== 'ok');
console.log(`\n${results.length - failed.length}/${results.length} passed` + (failed.length ? ` — FAILED: ${failed.map((f) => f[1]).join('; ')}` : ''));
process.exit(failed.length ? 1 : 0);
