// Protocol, sessions, live view, input forwarding, snapshot, screenshot and `act`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startEngine, startSite, center, find, clickLike, waitUrl, sleep, tmpDir, jpegSize } from './helpers.mjs';

let eng, site, sid, dl;
before(async () => {
  site = await startSite();
  eng = startEngine();
  dl = tmpDir('tr-dl-');
});
after(async () => { await eng?.close(); await site?.close(); });

test('hello / ping / errors', async () => {
  const h = await eng.call('hello');
  assert.equal(h.version, '1.0.0');
  assert.equal(h.platform, process.platform);
  assert.ok(Array.isArray(h.browsers) && h.browsers.length > 0, 'at least one browser');
  assert.equal(h.bw, true, 'fake bw detected via TR_BW_BIN');
  assert.ok(h.playwright);
  assert.deepEqual(Object.keys(await eng.call('ping')).sort(), ['at', 'pong']);
  await assert.rejects(eng.call('nao.existe'), (e) => e.code === 'UNKNOWN_CMD');
  const m = eng.mark();
  eng.raw('isto não é json\n');
  const bad = await eng.waitEvent('__error', () => true, 5000, m);
  assert.equal(bad.error.code, 'BAD_REQUEST');
  await assert.rejects(eng.call('page.goto', { sessionId: 'nope', url: site.url }), (e) => e.code === 'NO_SESSION');
});

test('browser.open + page.goto + engine.sessions', async () => {
  const r = await eng.call('browser.open', { mode: 'headless', viewport: { width: 1280, height: 800 }, downloadsDir: dl });
  sid = r.sessionId;
  assert.match(sid, /^s\d+-[0-9a-f]{6}$/);
  assert.deepEqual(r.viewport, { width: 1280, height: 800 });
  const g = await eng.call('page.goto', { sessionId: sid, url: site.url + '/index.html' });
  assert.match(g.title, /Prefeitura Municipal de Exemplo/);
  await assert.rejects(eng.call('page.goto', { sessionId: sid, url: 'javascript:alert(1)' }), (e) => e.code === 'BAD_ARGS');
  // never a local file, an inline document or a browser page, by page.goto or act goto (SEC-3)
  for (const url of ['file:///etc/passwd', 'FILE:///C:/Windows/win.ini', 'data:text/html,<b>x</b>', 'chrome://settings', 'about:config', 'view-source:' + site.url]) {
    await assert.rejects(eng.call('page.goto', { sessionId: sid, url }), (e) => e.code === 'BAD_ARGS', 'page.goto ' + url);
    await assert.rejects(eng.call('act', { sessionId: sid, action: { type: 'goto', url } }), (e) => e.code === 'BAD_ARGS', 'act goto ' + url);
  }
  assert.match((await eng.call('page.goto', { sessionId: sid, url: 'about:blank' })).url, /^about:blank$/);
  assert.match((await eng.call('page.goto', { sessionId: sid, url: site.url + '/index.html' })).title, /Prefeitura Municipal de Exemplo/);
  const list = await eng.call('engine.sessions');
  assert.ok(list.some((x) => x.sessionId === sid));
});

test('view.start emits throttled jpeg frames with viewport size', async () => {
  const m = eng.mark();
  await eng.call('view.start', { sessionId: sid, maxWidth: 1280, quality: 60 });
  const f = await eng.waitEvent('frame', (d) => d.sessionId === sid, 10000, m);
  assert.equal(f.width, 1280);
  assert.equal(f.height, 800);
  assert.match(f.url, /index\.html/);
  assert.equal(f.title, 'Início — Prefeitura Municipal de Exemplo');
  const jpg = Buffer.from(f.jpeg, 'base64');
  assert.ok(jpg.subarray(0, 2).equals(Buffer.from([0xff, 0xd8])), 'jpeg');
  assert.deepEqual(jpegSize(jpg), { width: 1280, height: 800 });
  if (process.env.TR_SHOTS_DIR) fs.writeFileSync(path.join(process.env.TR_SHOTS_DIR, 'live-frame.jpg'), jpg);
  // Idempotent: the same live view asked again keeps one stream (and gets a fresh frame).
  const again = await eng.call('view.start', { sessionId: sid, maxWidth: 1280, quality: 60 });
  assert.equal(again.already, true);
  // Continuous paints for ~2 s (hover moving between cards): at most 8 frames per second.
  const snap = await eng.call('page.snapshot', { sessionId: sid });
  const cards = snap.elements.filter((e) => e.role === 'link' && e.w > 200 && e.h > 50).slice(0, 4);
  assert.ok(cards.length >= 2);
  const m2 = eng.mark();
  const t0 = Date.now();
  let i = 0;
  while (Date.now() - t0 < 2000) { await eng.call('input.move', { sessionId: sid, ...center(cards[i++ % cards.length]) }); await sleep(20); }
  await sleep(300);
  const frames = eng.events.slice(m2).filter((e) => e.event === 'frame');
  assert.ok(frames.length >= 4, `frames during scroll (${frames.length})`);
  const span = (frames.at(-1).at - frames[0].at) / 1000;
  assert.ok((frames.length - 1) / span <= 9, `≤ 8 fps (${frames.length} frames in ${span.toFixed(2)} s)`);
  // view.frame pushes one frame right away (e.g. when the live view is shown again).
  const m3 = eng.mark();
  assert.deepEqual(await eng.call('view.frame', { sessionId: sid }), { ok: true });
  await eng.waitEvent('frame', (d) => d.sessionId === sid, 3000, m3);
  await eng.call('view.stop', { sessionId: sid });
  // Smaller live view: the image is scaled, width/height stay in viewport CSS px (input coordinates).
  const m4 = eng.mark();
  await eng.call('view.start', { sessionId: sid, maxWidth: 640, quality: 50 });
  const small = await eng.waitEvent('frame', (d) => d.sessionId === sid, 10000, m4);
  assert.equal(small.width, 1280);
  assert.deepEqual(jpegSize(Buffer.from(small.jpeg, 'base64')), { width: 640, height: 400 });
  await eng.call('view.stop', { sessionId: sid });
  await sleep(400);
  const m5 = eng.mark();
  for (const c of cards) { await eng.call('input.move', { sessionId: sid, ...center(c) }); await sleep(60); }
  await sleep(400);
  assert.equal(eng.events.slice(m5).filter((e) => e.event === 'frame').length, 0, 'no frames after view.stop');
  await eng.call('input.move', { sessionId: sid, x: 5, y: 790 });
});

test('input.move hovers (menus that open on hover)', async () => {
  const s = await eng.call('page.snapshot', { sessionId: sid });
  const card = find(s, (e) => e.role === 'link' && /^IPTU/.test(e.name));
  assert.deepEqual(await eng.call('input.move', { sessionId: sid, ...center(card) }), { ok: true });
  const shot = await eng.call('page.screenshot', { sessionId: sid, ref: card.ref });
  assert.ok(shot.box && shot.box.w > 100);
});

test('snapshot: refs, roles, names, boxes, text', async () => {
  const s = await eng.call('page.snapshot', { sessionId: sid });
  assert.match(s.text, /Serviços mais procurados/);
  assert.equal(s.captcha, false);
  const card = find(s, (e) => e.role === 'link' && /^Certidões/.test(e.name), 'card Certidões');
  assert.match(card.ref, /^e\d+$/);
  assert.equal(card.name, 'Certidões Negativa de débitos, cadastral e outras');
  assert.ok(card.w > 100 && card.h > 30 && card.visible);
  assert.ok(s.elements.some((e) => e.role === 'heading' && e.name === 'Serviços mais procurados'));
});

test('page.screenshot: viewport, element box, crop, full page', async () => {
  const s = await eng.call('page.snapshot', { sessionId: sid });
  const card = find(s, (e) => e.role === 'link' && /^Certidões/.test(e.name));
  const a = await eng.call('page.screenshot', { sessionId: sid });
  assert.equal(a.width, 1280); assert.equal(a.height, 800);
  const b = await eng.call('page.screenshot', { sessionId: sid, ref: card.ref });
  assert.ok(b.box && Math.abs(b.box.x - card.x) <= 1 && Math.abs(b.box.w - card.w) <= 1, 'box of ref');
  const c = await eng.call('page.screenshot', { sessionId: sid, ref: card.ref, crop: true });
  assert.ok(c.width > 100 && c.width < 600);
  const d = await eng.call('page.screenshot', { sessionId: sid, fullPage: true });
  assert.ok(d.height >= 800);
});

test('input.click / input.key / input.type through the live-view path', async () => {
  await clickLike(eng, sid, (e) => e.role === 'link' && /^Certidões/.test(e.name), 'Certidões');
  await waitUrl(eng, sid, /certidoes\.html/);
  await clickLike(eng, sid, (e) => e.role === 'link' && /^Certidão negativa/.test(e.name));
  await waitUrl(eng, sid, /certidao-negativa\.html/);
  await clickLike(eng, sid, (e) => e.label === 'CNPJ');
  await eng.call('input.type', { sessionId: sid, text: '12345678000190' });
  let s = await eng.call('page.snapshot', { sessionId: sid });
  assert.equal(find(s, (e) => e.label === 'CNPJ').value, '12.345.678/0001-90', 'site mask applied to typed text');
  await eng.call('input.key', { sessionId: sid, key: 'Control+a' });
  await eng.call('input.key', { sessionId: sid, key: 'Backspace' });
  s = await eng.call('page.snapshot', { sessionId: sid });
  assert.equal(find(s, (e) => e.label === 'CNPJ').value, '');
  // Fire-and-forget like a live view: input commands are applied in arrival order.
  const fin = find(s, (e) => e.label === 'Finalidade');
  const cnpjBox = find(s, (e) => e.label === 'CNPJ');
  await Promise.all([
    eng.call('input.click', { sessionId: sid, ...center(fin) }),
    eng.call('input.key', { sessionId: sid, key: 'Escape' }),
    eng.call('input.click', { sessionId: sid, ...center(cnpjBox) }),
    eng.call('input.type', { sessionId: sid, text: '98765432000110' }),
    eng.call('input.key', { sessionId: sid, key: 'Tab' }),
  ]);
  s = await eng.call('page.snapshot', { sessionId: sid });
  assert.equal(find(s, (e) => e.label === 'CNPJ').value, '98.765.432/0001-10');
  await eng.call('input.click', { sessionId: sid, ...center(cnpjBox) });
  await eng.call('input.key', { sessionId: sid, key: 'Control+a' });
  await eng.call('input.key', { sessionId: sid, key: 'Backspace' });
  s = await eng.call('page.snapshot', { sessionId: sid });
  assert.equal(s.captcha, true, 'captcha widget detected');
  const need = await eng.call('page.need', { sessionId: sid });
  assert.equal(need.need.kind, 'captcha');
});

test('act: fill/select/press/click return Steps with robust targets, boxes and shots', async () => {
  const s = await eng.call('page.snapshot', { sessionId: sid });
  const cnpj = find(s, (e) => e.label === 'CNPJ');
  const f = await eng.call('act', { sessionId: sid, action: { type: 'fill', ref: cnpj.ref, value: '11222333000181' } });
  assert.equal(f.ok, true);
  assert.equal(f.step.action, 'fill');
  assert.equal(f.step.value, '11222333000181');
  assert.equal(f.step.target.role, 'textbox');
  assert.equal(f.step.target.name, 'CNPJ');
  assert.equal(f.step.target.label, 'CNPJ');
  assert.equal(f.step.target.placeholder, '00.000.000/0000-00');
  assert.equal(f.step.target.css, '#cnpj');
  assert.ok(f.step.box.w > 100 && f.step.box.vw === 1280);
  assert.equal(f.step.shot.mime, 'image/jpeg');
  assert.match(f.step.desc, /CNPJ/);
  const s2 = await eng.call('page.snapshot', { sessionId: sid });
  assert.equal(find(s2, (e) => e.label === 'CNPJ').value, '11.222.333/0001-81');
  const sel = await eng.call('act', { sessionId: sid, action: { type: 'select', target: { label: 'Finalidade' }, value: { label: 'Licitação' } } });
  assert.equal(sel.step.target.role, 'combobox');
  assert.match(sel.step.desc, /Licitação/);
  // The engine never ticks a captcha by itself.
  const cap = find(s2, (e) => e.type === 'checkbox');
  await assert.rejects(eng.call('act', { sessionId: sid, action: { type: 'check', ref: cap.ref } }), (e) => e.code === 'HUMAN_NEEDED' && e.error.step.action === 'human');
  // A person ticks it in the live view, then the click on the button navigates.
  await eng.call('input.click', { sessionId: sid, ...center(cap) });
  await sleep(500);
  const click = await eng.call('act', { sessionId: sid, action: { type: 'click', target: { role: 'button', name: 'Emitir certidão' } } });
  assert.equal(click.step.target.role, 'button');
  assert.equal(click.step.target.name, 'Emitir certidão');
  assert.match(click.url, /resultado\.html\?cnpj=11\.222\.333/);
  const w = await eng.call('act', { sessionId: sid, action: { type: 'wait', value: 'NADA CONSTA' } });
  assert.equal(w.ok, true);
  const sc = await eng.call('act', { sessionId: sid, action: { type: 'scroll', value: { dy: 200 } } });
  assert.equal(sc.ok, true);
  const nf = eng.call('act', { sessionId: sid, action: { type: 'click', target: { role: 'button', name: 'Não existe' }, timeout: 1500 } });
  await assert.rejects(nf, (e) => e.code === 'NOT_FOUND');
});

test('downloads (attachment and blob) are saved in downloadsDir', async () => {
  const m = eng.mark();
  const r = await eng.call('act', { sessionId: sid, action: { type: 'click', target: { role: 'link', name: 'Baixar certidão' } } });
  assert.equal(r.ok, true);
  const d = await eng.waitEvent('download', (x) => x.sessionId === sid, 15000, m);
  assert.equal(d.name, 'certidao-negativa.pdf');
  assert.equal(path.dirname(d.path), dl);
  assert.equal(fs.readFileSync(d.path).subarray(0, 5).toString(), '%PDF-');
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/erp/index.html' });
  const m2 = eng.mark();
  await eng.call('act', { sessionId: sid, action: { type: 'click', target: { role: 'button', name: 'Exportar relatório' } } });
  const d2 = await eng.waitEvent('download', (x) => x.sessionId === sid, 15000, m2);
  assert.equal(d2.name, 'notas-lancadas.csv');
  assert.match(fs.readFileSync(d2.path, 'utf8'), /Padaria Pão Quente/);
});

test('ERP: radio/checkbox/date/textarea, press Enter, dialogs', async () => {
  const s = await eng.call('page.snapshot', { sessionId: sid });
  const num = find(s, (e) => e.label === 'Número da NF');
  await eng.call('act', { sessionId: sid, action: { type: 'fill', ref: num.ref, value: '2001' } });
  await eng.call('act', { sessionId: sid, action: { type: 'fill', target: { label: 'Data de emissão' }, value: '2026-12-04' } });
  await eng.call('act', { sessionId: sid, action: { type: 'fill', target: { label: 'Valor (R$)' }, value: '99,90' } });
  await eng.call('act', { sessionId: sid, action: { type: 'select', target: { label: 'Cliente' }, value: 'Mercado Bom Preço ME' } });
  const radio = await eng.call('act', { sessionId: sid, action: { type: 'check', target: { role: 'radio', name: 'Serviço' } } });
  assert.equal(radio.step.value, true);
  const cb = await eng.call('act', { sessionId: sid, action: { type: 'check', target: { label: 'Enviar por e-mail ao cliente' } } });
  assert.match(cb.step.desc, /^Marque/);
  await eng.call('act', { sessionId: sid, action: { type: 'fill', target: { label: 'Descrição' }, value: 'Honorários contábeis de novembro' } });
  const p = await eng.call('act', { sessionId: sid, action: { type: 'press', target: { label: 'Valor (R$)' }, key: 'Enter' } });
  assert.equal(p.step.action, 'press');
  assert.equal(p.step.value, 'Enter');
  const s2 = await eng.call('page.snapshot', { sessionId: sid });
  assert.match(s2.text, /2001\s+1\s+04\/12\/2026\s+Mercado Bom Preço ME\s+Serviço\s+99,90/);
  const m = eng.mark();
  const del = s2.elements.filter((e) => e.role === 'button' && e.name === 'Excluir')[0];
  await eng.call('input.click', { sessionId: sid, ...center(del) });
  const dg = await eng.waitEvent('dialog', () => true, 5000, m);
  assert.equal(dg.type, 'confirm');
  assert.equal(dg.message, 'Excluir esta nota?');
  const s3 = await eng.call('page.snapshot', { sessionId: sid });
  assert.equal(s3.dialogs.length, 1);
  assert.ok(!/\b1021\b/.test(s3.text), 'row deleted after accepting the dialog');
});

test('page.need detects verification-code pages', async () => {
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/codigo.html' });
  const n = await eng.call('page.need', { sessionId: sid });
  assert.equal(n.need.kind, 'code');
  assert.match(n.need.message, /código/);
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/index.html' });
  assert.equal((await eng.call('page.need', { sessionId: sid })).need, null);
});

test('browser.close', async () => {
  const m = eng.mark();
  await eng.call('browser.close', { sessionId: sid });
  const c = await eng.waitEvent('session.closed', (d) => d.sessionId === sid, 5000, m);
  assert.equal(c.reason, 'close');
  await assert.rejects(eng.call('page.snapshot', { sessionId: sid }), (e) => e.code === 'NO_SESSION');
  // Every stdout line is pure ASCII (non-ASCII escaped as \uXXXX) and valid JSON.
  assert.ok(eng.stdoutRaw.length > 50);
  for (const l of eng.stdoutRaw) { assert.ok(/^[\x00-\x7e]*$/.test(l), 'non-ASCII on stdout: ' + l.slice(0, 80)); JSON.parse(l); }
  assert.ok(eng.stdoutRaw.some((l) => l.includes('\\u00e3')), 'accents travel escaped');
});
