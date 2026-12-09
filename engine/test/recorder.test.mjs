// Recorder ("Eu mostro como faz") driven programmatically through the live-view input path, exactly as a
// person using the live view would: input.click / input.type / input.key at viewport coordinates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startEngine, startSite, center, find, clickLike, waitUrl, sleep, tmpDir, saveShot } from './helpers.mjs';

const TYPED_SECRET = 'Prefeitura#2026';
let eng, site, sid, dl, shotsDir;
const steps = new Map();
before(async () => {
  site = await startSite();
  eng = startEngine();
  dl = tmpDir('tr-recdl-');
  shotsDir = process.env.TR_SHOTS_DIR || tmpDir('tr-recshots-');
  eng.on('rec.step', (d) => steps.set(d.step.id, d));
  const r = await eng.call('browser.open', { mode: process.env.TR_HEADED ? 'headed' : 'headless', downloadsDir: dl });
  sid = r.sessionId;
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/index.html' });
});
after(async () => { await eng?.close(); await site?.close(); });

const ordered = () => [...steps.values()].sort((a, b) => a.index - b.index).map((d) => d.step);
async function waitSteps(n, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (steps.size >= n) return ordered(); await sleep(100); }
  throw new Error(`expected ${n} steps, got ${steps.size}: ` + ordered().map((s) => s.action).join(','));
}

test('rec.start records the current page as the first step and shows the bar', async () => {
  const r = await eng.call('rec.start', { sessionId: sid });
  assert.equal(r.started, true);
  const s = await waitSteps(1);
  assert.equal(s[0].action, 'goto');
  assert.match(s[0].url, /index\.html$/);
  assert.equal(s[0].shot.mime, 'image/jpeg');
  await sleep(300);
  const st = await eng.call('rec.status', { sessionId: sid });
  assert.equal(st.active, true);
  assert.ok(st.doneButton && st.doneButton.w > 60, 'Concluir gravação button visible');
  // The bar is shown on the page (screenshot for the visual check).
  const shot = await eng.call('page.screenshot', { sessionId: sid });
  fs.writeFileSync(path.join(shotsDir, 'rec-bar.png'), Buffer.from(shot.png, 'base64'));
  // The bar is not part of the page snapshot.
  const snap = await eng.call('page.snapshot', { sessionId: sid });
  assert.ok(!snap.elements.some((e) => /Concluir gravação/.test(e.name)));
  assert.ok(!/Gravando/.test(snap.text));
});

test('clicks, typing, select, captcha, submit and download become Steps', async () => {
  await clickLike(eng, sid, (e) => e.role === 'link' && /^Certidões/.test(e.name), 'Certidões');
  await waitUrl(eng, sid, /certidoes\.html/);
  let s = await waitSteps(2);
  assert.equal(s[1].action, 'click');
  assert.equal(s[1].target.role, 'link');
  assert.equal(s[1].target.name, 'Certidões Negativa de débitos, cadastral e outras');
  assert.equal(s[1].target.css, 'a.card[href="/certidoes.html"]');
  assert.equal(s[1].target.short, 'Certidões', 'card link: short label for the step text');
  assert.equal(s[1].desc, 'Clique em “Certidões”', 'the step reads the card title, not title + description');
  assert.ok(s[1].box.w > 100 && s[1].box.vw === 1280);
  assert.match(s[1].url, /index\.html/, 'url of the page where the click happened');
  saveShot(s[1], path.join(shotsDir, 'rec-step-click.jpg'));

  await clickLike(eng, sid, (e) => e.role === 'link' && /^Certidão negativa/.test(e.name));
  await waitUrl(eng, sid, /certidao-negativa\.html/);
  await clickLike(eng, sid, (e) => e.label === 'CNPJ');
  await eng.call('input.type', { sessionId: sid, text: '12345678000190' });
  // Choosing in the select with the keyboard (as on a real live view).
  await clickLike(eng, sid, (e) => e.label === 'Finalidade');
  await eng.call('input.key', { sessionId: sid, key: 'ArrowDown' });
  await eng.call('input.key', { sessionId: sid, key: 'Enter' });
  await clickLike(eng, sid, (e) => e.type === 'checkbox', 'captcha');
  await sleep(600);
  await clickLike(eng, sid, (e) => e.role === 'button' && e.name === 'Emitir certidão');
  await waitUrl(eng, sid, /resultado\.html/);
  await sleep(300);
  s = ordered();
  const acts = s.map((x) => x.action);
  assert.deepEqual(acts.slice(0, 3), ['goto', 'click', 'click']);
  const fill = s.find((x) => x.action === 'fill');
  assert.ok(fill, 'fill step: ' + acts.join(','));
  assert.equal(fill.value, '12.345.678/0001-90');
  assert.equal(fill.target.label, 'CNPJ');
  assert.equal(fill.target.css, '#cnpj');
  const sel = s.find((x) => x.action === 'select');
  assert.ok(sel, 'select step: ' + acts.join(','));
  assert.equal(sel.value.label, 'Licitação');
  assert.equal(sel.target.label, 'Finalidade');
  const human = s.find((x) => x.action === 'human');
  assert.ok(human, 'captcha recorded as a human step');
  assert.equal(human.human.kind, 'captcha');
  assert.ok(!s.some((x) => x.action === 'check'), 'the captcha tick is never a normal step');
  const submit = s.find((x) => x.action === 'click' && x.target && x.target.name === 'Emitir certidão');
  assert.ok(submit, 'submit click');
  assert.ok(s.indexOf(fill) < s.indexOf(submit) && s.indexOf(human) < s.indexOf(submit), 'order kept');
  saveShot(submit, path.join(shotsDir, 'rec-step-submit.jpg'));

  const m = eng.mark();
  await clickLike(eng, sid, (e) => e.role === 'link' && e.name === 'Baixar certidão');
  await eng.waitEvent('download', () => true, 10000, m);
  const up = await eng.waitEvent('rec.step', (d) => d.updated && d.step.action === 'download', 10000, m);
  assert.equal(up.step.target.name, 'Baixar certidão');
  assert.equal(up.step.download.suggested, 'certidao-negativa.pdf');
  assert.match(up.step.desc, /baixar o arquivo/);
});

test('login: username recorded, password never captured (fillSecret, value null)', async () => {
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/login.html' });
  const g = ordered().at(-1);
  assert.equal(g.action, 'goto');
  assert.match(g.url, /login\.html/);
  await clickLike(eng, sid, (e) => e.label === 'Usuário (CPF ou e-mail)');
  await eng.call('input.type', { sessionId: sid, text: 'contador' });
  await clickLike(eng, sid, (e) => e.label === 'Senha');
  await eng.call('input.type', { sessionId: sid, text: TYPED_SECRET });
  await eng.call('input.key', { sessionId: sid, key: 'Enter' });
  await waitUrl(eng, sid, /painel\.html/);
  await sleep(400);
  const s = ordered();
  const user = s.find((x) => x.action === 'fill' && x.target.label === 'Usuário (CPF ou e-mail)');
  assert.equal(user.value, 'contador');
  const pw = s.find((x) => x.action === 'fillSecret');
  assert.ok(pw, 'password step');
  assert.equal(pw.secret, true);
  assert.equal(pw.value, null);
  assert.equal(pw.target.label, 'Senha');
  assert.match(pw.desc, /senha/);
  const press = s.find((x) => x.action === 'press');
  assert.equal(press.value, 'Enter');
  assert.ok(s.indexOf(pw) < s.indexOf(press));
  assert.ok(!s.some((x) => x.action === 'click' && x.target && x.target.name === 'Entrar' && s.indexOf(x) > s.indexOf(press)), 'Enter does not also record a click');
  const st = JSON.parse(await (await fetch(site.url + '/__state')).text());
  assert.equal(st.logins.at(-1).ok, true);
  assert.ok(!eng.allOutput().includes(TYPED_SECRET), 'typed password never in stdout/stderr');
});

test('typed URL navigation becomes a goto step', async () => {
  // page.goto from the app (person typed an address in the live view) is recorded once.
  const before = steps.size;
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/erp/index.html' });
  await sleep(300);
  const s = ordered();
  assert.equal(steps.size, before + 1);
  assert.equal(s.at(-1).action, 'goto');
  assert.match(s.at(-1).url, /erp\/index\.html$/);
  // ERP: checkbox and radio become "check" steps.
  await clickLike(eng, sid, (e) => e.role === 'radio' && e.name === 'Serviço');
  await clickLike(eng, sid, (e) => e.role === 'checkbox');
  await sleep(300);
  const checks = ordered().filter((x) => x.action === 'check');
  assert.equal(checks.length, 2);
  assert.equal(checks[0].target.name, 'Serviço');
  assert.equal(checks[1].target.name, 'Enviar por e-mail ao cliente');
  assert.equal(checks[1].value, true);
});

test('clicking “Concluir gravação” emits rec.done and removes the bar', async () => {
  const st = await eng.call('rec.status', { sessionId: sid });
  const m = eng.mark();
  await eng.call('input.click', { sessionId: sid, ...center(st.doneButton) });
  const done = await eng.waitEvent('rec.done', (d) => d.sessionId === sid, 10000, m);
  assert.equal(done.reason, 'done');
  assert.equal(done.steps.length, steps.size);
  assert.ok(done.steps.every((x) => x.id && x.action && x.desc));
  const st2 = await eng.call('rec.status', { sessionId: sid });
  assert.equal(st2.active, false);
  const snap = await eng.call('page.snapshot', { sessionId: sid });
  assert.ok(snap.elements.length > 5);
  // Clicks after the end are not recorded.
  const n = steps.size;
  await clickLike(eng, sid, (e) => e.role === 'radio' && e.name === 'Produto');
  await sleep(300);
  assert.equal(steps.size, n);
  fs.writeFileSync(path.join(shotsDir, 'rec-steps.json'), JSON.stringify(done.steps.map(({ shot, ...x }) => x), null, 1));
});

test('rec.stop returns the steps (and works without shots)', async () => {
  await eng.call('rec.start', { sessionId: sid, shots: false });
  await clickLike(eng, sid, (e) => e.role === 'button' && e.name === 'Limpar');
  await sleep(300);
  const r = await eng.call('rec.stop', { sessionId: sid, withShots: false });
  assert.ok(r.steps.length >= 2);
  assert.ok(r.steps.every((x) => !x.shot));
  assert.equal(r.steps.at(-1).target.name, 'Limpar');
});
