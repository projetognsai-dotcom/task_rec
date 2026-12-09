// run node — TR.exec + view 'run' with the REAL engine (tests/harness.mjs) on tests/fixtures/site.
// Run: node tests/run/engine.test.mjs   (screenshots in /tmp/tr-run/shots/eng-*, deviceScaleFactor 1)
// Covers: one client (dialog → run view → captcha need solved by clicking the live view → "Já resolvi" → PDF on
// the real disk named by the pattern); a 3-row CSV batch with per-client folders ({{cliente}} in the destination),
// parked captcha needs solved via "Resolver", result spreadsheet, desktop notification; the site changed →
// run.help → Claude (exec.recover, task model/effort) → run.resolve → "Salvar a correção na tarefa?" →
// tasks.change (confirm) → next run goes straight; Claude unavailable → the person does the step on the live view.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchApp, buildApp } from '../harness.mjs';
import { makeRunner, routeXlsx, seed, waitDone, writeTmp } from './lib.mjs';

const OUT = process.env.TR_RUN_OUT || '/tmp/tr-run';
const SHOTS = path.join(OUT, 'shots');
const { step, shot, finish } = makeRunner(SHOTS);

/* Claude stand-in (node side): answers exec.recover with the ref of the renamed button */
const sampleCalls = [];
let sampleMode = 'ref';
const sampleMock = async (input, opts) => {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  sampleCalls.push({ kind: opts.kind, model: opts.model, effort: opts.effort, json: opts.json, text });
  if (opts.kind !== 'exec.recover') return '{}';
  if (sampleMode === 'fail') throw { code: 'unavailable', message: 'sem Claude' };
  const m = /^(e\d+) \| button \| Gerar documento/m.exec(text);
  return JSON.stringify(m ? { ref: m[1], reason: 'O botão agora se chama “Gerar documento”.' } : { action: 'human', message: 'Clique no botão de emitir a certidão.' });
};

const html = buildApp(path.join(OUT, 'task-rec-engine.html'));
const engineLog = [];
const app = await launchApp({ html, sampleMock, engineLog: (d) => engineLog.push(String(d)) });
const { page, home, calls } = app;
await routeXlsx(page);
const base = app.fixturesUrl;
assert.ok(base, 'fixtures server');
await page.waitForFunction(() => window.TR && TR.run && TR.exec && TR.auth, null, { timeout: 15000 });
const today = await page.evaluate(() => TR.exec.builtins().data);

function cndScript() {
  return {
    version: 1, startUrl: base + '/index.html',
    steps: [
      { id: 's1', action: 'goto', url: base + '/index.html', desc: 'Abra o portal da prefeitura' },
      { id: 's2', action: 'click', target: { role: 'link', name: 'Certidões Negativa de débitos, cadastral e outras', text: 'Certidões Negativa de débitos, cadastral e outras', css: 'a.card[href="/certidoes.html"]', nth: 0 }, desc: 'Clique em “Certidões”' },
      { id: 's3', action: 'click', target: { role: 'link', name: 'Certidão negativa de débitos CND · pessoa jurídica', css: 'a[href="/certidao-negativa.html"]', nth: 0 }, desc: 'Clique em “Certidão negativa de débitos”' },
      { id: 's4', action: 'fill', target: { role: 'textbox', name: 'CNPJ', label: 'CNPJ', css: '#cnpj', nth: 0 }, value: '{{cnpj}}', desc: 'Preencha o CNPJ do cliente' },
      { id: 's5', action: 'select', target: { role: 'combobox', name: 'Finalidade', label: 'Finalidade', css: '#finalidade', nth: 0 }, value: { label: 'Licitação', value: 'licitacao' }, desc: 'Escolha a finalidade “Licitação”' },
      { id: 's6', action: 'click', target: { role: 'button', name: 'Emitir certidão', text: 'Emitir certidão', css: 'button.btn', nth: 0 }, desc: 'Clique em “Emitir certidão”' },
      { id: 's7', action: 'download', target: { role: 'link', name: 'Baixar certidão', text: 'Baixar certidão', css: '#baixar', nth: 0 }, desc: 'Baixe o PDF da certidão' },
    ],
    output: { kind: 'download', fileName: 'Certidão {{cnpj}} {{data}}.pdf' }, success: { text: 'NADA CONSTA' },
  };
}
function v2Script() {
  return {
    version: 1, startUrl: base + '/certidao-negativa-v2.html',
    steps: [
      { id: 'v1', action: 'goto', url: base + '/certidao-negativa-v2.html', desc: 'Abra a página da certidão' },
      { id: 'v2', action: 'fill', target: { label: 'CNPJ', css: '#cnpj' }, value: '{{cnpj}}', desc: 'Preencha o CNPJ do cliente' },
      { id: 'v3', action: 'human', human: { kind: 'captcha', message: 'Marque “Não sou um robô”.' }, desc: 'Resolva a verificação “Não sou um robô” (você faz)' },
      { id: 'v4', action: 'click', target: { role: 'button', name: 'Emitir certidão', text: 'Emitir certidão' }, desc: 'Clique em “Emitir certidão”' },
    ],
    output: { kind: 'none' }, success: { url: '*/resultado.html*' },
  };
}

/** Clicks the page point (page coords) on the live view canvas, like a person would. */
async function clickLive(pt) {
  const canvas = page.locator('.rn-lv:not([hidden]) canvas.dk-lv-canvas');
  const r = await canvas.boundingBox();
  const ratio = 1280 / 800;
  let dw = r.width, dh = r.height, ox = 0, oy = 0;
  if (r.width / r.height > ratio) { dw = r.height * ratio; ox = (r.width - dw) / 2; } else { dh = r.width / ratio; oy = (r.height - dh) / 2; }
  await page.mouse.click(r.x + ox + (pt.x / 1280) * dw, r.y + oy + (pt.y / 800) * dh);
}
/** The focused row's session: snapshot → element box center (page coords). */
async function boxOf(pred) {
  return page.evaluate(async (src) => {
    const b = TR.run.current();
    const r = b.focused || b.rows.find((x) => x.job && !x.job.finished);
    const snap = await TR.desk.engine.call('page.snapshot', { sessionId: r.job.sessionId });
    const fn = new Function('e', 'return (' + src + ')(e)');
    const e = snap.elements.find((x) => fn(x));
    return e ? { x: Math.round(e.x + e.w / 2), y: Math.round(e.y + e.h / 2) } : null;
  }, pred.toString());
}
async function solveCaptchaOnLiveView() {
  const ok = page.locator('.rn-lv:not([hidden]) .dk-lv-ok');
  await ok.waitFor({ state: 'visible', timeout: 45000 });
  await page.locator('.rn-lv:not([hidden]).dk-has-frame, .rn-lv:not([hidden]) .dk-has-frame').first().waitFor({ timeout: 15000 }).catch(() => {});
  const pt = await boxOf((e) => e.role === 'checkbox' && /robô/.test(e.name));
  assert.ok(pt, 'captcha checkbox in the snapshot');
  await clickLive(pt);
  await page.waitForTimeout(900); // the fake captcha "verifies" for 400 ms
  await ok.click();
}

let A, B, C;
await step('seed: three ready tasks over the fixtures site', async () => {
  A = await seed(page, { title: 'Certidão negativa (portal de teste)', script: cndScript() });
  B = await seed(page, { title: 'Certidões dos clientes', script: cndScript(), destFolder: { path: '~/Documents/Certidões/{{cliente}}', label: 'Certidões', kind: 'local' } });
  C = await seed(page, { title: 'Certidão (site mudou)', script: v2Script(), fileNamePattern: '' });
  const ready = await page.evaluate(() => TR.desk.ready);
  assert.equal(ready.available, true); assert.equal(ready.demo, false);
});

await step('one client on the real engine: captcha need on the live view, PDF named by the pattern', async () => {
  await page.evaluate((t) => TR.run.openExecute(t), A.taskId);
  await page.locator('.rn-modal').waitFor();
  await page.locator('.rn-modal input[data-var="cnpj"]').fill('11222333000181');
  await page.locator('.rn-modal button', { hasText: 'Executar agora' }).click();
  await page.waitForSelector('.rn-view.rn-single');
  await page.locator('.rn-lv:not([hidden]) .dk-lv-ok').waitFor({ state: 'visible', timeout: 60000 });
  await shot(page, 'eng-01-one-need', { wait: 600 });
  assert.match(await page.locator('.rn-state').innerText(), /Precisa de você/);
  assert.equal(await page.locator('.rn-srow[data-status="need"]').count(), 1);
  await solveCaptchaOnLiveView();
  await waitDone(page, 60000);
  await shot(page, 'eng-02-one-done');
  const sum = await page.locator('.rn-sum').innerText();
  assert.match(sum, /Pronto! A tarefa foi executada/);
  const file = path.join(home, 'Documents', 'Task REC', 'Certidão negativa (portal de teste)', `Certidão 11.222.333-0001-81 ${today}.pdf`);
  assert.ok(fs.existsSync(file), 'PDF saved: ' + file);
  assert.equal(fs.readFileSync(file).subarray(0, 5).toString(), '%PDF-');
  const runs = await page.evaluate((t) => TR.data.runs.list(t), A.taskId);
  assert.equal(runs.length, 1); assert.equal(runs[0].ok, 1); assert.equal(runs[0].rows[0].outputs[0], file);
  await page.locator('.rn-sum button', { hasText: 'Abrir pasta' }).click();
  await page.waitForTimeout(200);
  assert.ok(calls.some((c) => c.what === 'shell.openPath' && c.args === path.dirname(file)), 'Abrir pasta opens the folder');
  // the browser session was closed at the end
  const open = await page.evaluate(() => TR.desk.engine.call('browser.list').catch(() => null));
  if (Array.isArray(open?.sessions || open)) assert.equal((open.sessions || open).length, 0);
});

const csvPath = writeTmp(path.join(OUT, 'files'), 'clientes-engine.csv', 'Razão social,CNPJ\nPadaria Pão Quente,11.222.333/0001-81\nMercado Bom Preço,11444777000161\nFarmácia Saúde,45.723.174/0001-10\n');
await step('3-row batch on the real engine: parked captcha needs, per-client folders, result sheet, notification', async () => {
  await page.evaluate((t) => TR.run.openExecute(t, { mode: 'batch' }), B.taskId);
  await page.locator('.rn-modal').waitFor();
  assert.match(await page.locator('.rn-modal').innerText(), /Documents.*Certidões.*<cliente>/s);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.rn-drop button').click()]);
  await fc.setFiles(csvPath);
  await page.waitForSelector('.rn-table tbody tr');
  assert.match(await page.locator('.rn-modal').innerText(), /3 clientes marcados/);
  await page.locator('.rn-modal button', { hasText: 'Executar agora' }).click();
  await page.waitForSelector('.rn-view.rn-batchv');
  let solved = 0, shotTaken = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 150000) {
    const st = await page.evaluate(() => { const b = TR.run.current(); return { state: b?.state, need: b?.rows.filter((r) => r.status === 'need').map((r) => r.id) || [], focusNeed: b?.focused?.status === 'need' }; });
    if (st.state !== 'running') break;
    if (!st.need.length) { await page.waitForTimeout(500); continue; }
    if (!shotTaken && st.need.length >= 1) {
      await page.waitForFunction(() => TR.run.current().rows.some((r) => r.status === 'run' && r.job), null, { timeout: 20000 }).catch(() => {});
      await shot(page, 'eng-03-batch-parked', { wait: 1200 });
      shotTaken = true;
    }
    if (!st.focusNeed) {
      const resolve = page.locator('.rn-resolve').first();
      if (await resolve.isVisible().catch(() => false)) await resolve.click(); else { await page.waitForTimeout(400); continue; }
      await page.waitForTimeout(400);
    }
    await solveCaptchaOnLiveView();
    solved++;
    await page.waitForTimeout(500);
  }
  await waitDone(page, 90000);
  await shot(page, 'eng-04-batch-done');
  assert.equal(solved, 3, 'one captcha per client');
  assert.match(await page.locator('.rn-sum').innerText(), /Os 3 clientes foram concluídos/);
  const names = [['Padaria Pão Quente', '11.222.333-0001-81'], ['Mercado Bom Preço', '11.444.777-0001-61'], ['Farmácia Saúde', '45.723.174-0001-10']];
  for (const [who, cnpj] of names) {
    const f = path.join(home, 'Documents', 'Certidões', who, `Certidão ${cnpj} ${today}.pdf`);
    assert.ok(fs.existsSync(f), 'missing ' + f);
  }
  const sheets = fs.readdirSync(path.join(home, 'Documents', 'Certidões')).filter((n) => /^clientes-engine - resultado .*\.csv$/.test(n));
  assert.equal(sheets.length, 1, 'result sheet');
  const sheet = fs.readFileSync(path.join(home, 'Documents', 'Certidões', sheets[0]), 'utf8');
  assert.equal((sheet.match(/;Concluída;/g) || []).length, 3);
  const note = calls.find((c) => c.what === 'notification.show');
  assert.ok(note, 'desktop notification at the end of the batch');
  assert.match(note.args.body, /3 concluídas/);
  assert.ok(note.args.body.length <= 300);
});

await step('site changed: run.help → Claude (exec.recover) → run.resolve → "Salvar a correção na tarefa?"', async () => {
  const before = sampleCalls.length;
  await page.evaluate((t) => TR.run.openExecute(t), C.taskId);
  await page.locator('.rn-modal').waitFor();
  await page.locator('.rn-modal input[data-var="cnpj"]').fill('11222333000181');
  await page.locator('.rn-modal button', { hasText: 'Executar agora' }).click();
  await page.waitForSelector('.rn-view.rn-single');
  await solveCaptchaOnLiveView();
  await waitDone(page, 90000);
  await shot(page, 'eng-05-help-fixed');
  const rec = sampleCalls.slice(before).filter((c) => c.kind === 'exec.recover');
  assert.equal(rec.length, 1, 'one question to Claude');
  assert.equal(rec[0].model, 'claude-sonnet-5-5'); assert.equal(rec[0].effort, 'low'); assert.equal(rec[0].json, true);
  assert.match(rec[0].text, /^\[\[taskrec:exec\.recover\]\]/);
  assert.match(rec[0].text, /Emitir certidão/);
  assert.ok(!rec[0].text.includes('11.222.333/0001-81') && !rec[0].text.includes('11222333000181'), 'typed values are not sent to Claude');
  const sum = await page.locator('.rn-sum').innerText();
  assert.match(sum, /Pronto! A tarefa foi executada/);
  assert.match(sum, /Salvar a correção na tarefa\?/);
  assert.match(sum, /no passo 4/);
  await page.locator('.rn-fix button', { hasText: 'Salvar a correção' }).click();
  const m = page.locator('.modal', { hasText: 'Tem certeza' });
  await m.waitFor({ state: 'visible', timeout: 5000 });
  await shot(page, 'eng-06-fix-confirm');
  await m.locator('button', { hasText: /Sim, salvar|Salvar|Sim/ }).first().click();
  await page.locator('.rn-fix.saved').waitFor({ timeout: 5000 });
  await shot(page, 'eng-07-fix-saved');
  const t = await page.evaluate((id) => TR.data.tasks.get(id), C.taskId);
  assert.equal(t.script.steps[3].target.name, 'Gerar documento');
  assert.equal(t.version, 2);
});

await step('the saved correction: next run goes straight, without asking Claude', async () => {
  const before = sampleCalls.length;
  await page.locator('.rn-sum button', { hasText: 'Nova execução' }).click();
  await page.locator('.rn-modal').waitFor();
  await page.locator('.rn-modal input[data-var="cnpj"]').fill('11222333000181');
  await page.locator('.rn-modal button', { hasText: 'Executar agora' }).click();
  await page.waitForFunction(() => TR.run.current()?.state === 'running', null, { timeout: 10000 });
  await solveCaptchaOnLiveView();
  await waitDone(page, 60000);
  assert.match(await page.locator('.rn-sum').innerText(), /Pronto!/);
  assert.equal(sampleCalls.length, before, 'no exec.recover this time');
  assert.equal(await page.locator('.rn-fix').count(), 0);
});

await step('Claude unavailable: the person does the step on the live view ("Preciso da sua ajuda neste passo")', async () => {
  sampleMode = 'fail';
  await page.evaluate(async (id) => {
    const t = await TR.data.tasks.get(id);
    const s = JSON.parse(JSON.stringify(t.script)); s.steps[3].target = { role: 'button', name: 'Emitir certidão', text: 'Emitir certidão' };
    const ok = TR.data.tasks.change(id, { script: s }, { summary: 'voltou o passo antigo (teste)' });
    setTimeout(() => document.querySelector('.modal .btn-primary, .modal .btn-danger')?.click(), 300);
    return ok;
  }, C.taskId);
  await page.waitForTimeout(500);
  await page.evaluate((t) => TR.run.openExecute(t), C.taskId);
  await page.locator('.rn-modal').waitFor();
  await page.locator('.rn-modal input[data-var="cnpj"]').fill('11222333000181');
  await page.locator('.rn-modal button', { hasText: 'Executar agora' }).click();
  await page.waitForSelector('.rn-view.rn-single');
  await solveCaptchaOnLiveView();
  const ok = page.locator('.rn-lv:not([hidden]) .dk-lv-ok');
  await ok.waitFor({ state: 'visible', timeout: 60000 });
  await shot(page, 'eng-08-help-person', { wait: 600 });
  assert.match(await page.locator('.rn-lv:not([hidden]) .dk-lv-need').innerText(), /Preciso da sua ajuda neste passo|Faça este passo você mesmo/);
  const pt = await boxOf((e) => e.role === 'button' && e.name === 'Gerar documento');
  await clickLive(pt);
  await page.waitForTimeout(1200);
  await ok.click();
  await waitDone(page, 60000);
  await shot(page, 'eng-09-help-person-done');
  assert.match(await page.locator('.rn-sum').innerText(), /Pronto!/);
  assert.equal(await page.locator('.rn-fix').count(), 0, 'nothing to save when the person did the step');
  sampleMode = 'ref';
});

/* A1 certificate without the vault (CON-3): the password is asked on screen, again when it does not open the
   certificate, and never lands in the DOM, the console, the engine log or the database. */
const CERT_PASS = 'Cert-123-senha-A1';
const hasOpenssl = (() => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
await step('A1 certificate without the vault: password asked on screen, wrong → asked again, right → runs; cancel → friendly stop', async () => {
  if (!hasOpenssl) { console.log('       (openssl missing: skipped)'); return; }
  const cdir = path.join(OUT, 'cert'); fs.mkdirSync(cdir, { recursive: true });
  const ssl = (...a) => execFileSync('openssl', a, { cwd: cdir, stdio: 'ignore' });
  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'cli.key', '-out', 'cli.crt', '-days', '2', '-subj', '/CN=EMPRESA EXEMPLO LTDA:12345678000190');
  ssl('pkcs12', '-export', '-out', 'ecnpj.pfx', '-inkey', 'cli.key', '-in', 'cli.crt', '-passout', 'pass:' + CERT_PASS);
  const pfx = path.join(cdir, 'ecnpj.pfx');
  const D = await seed(page, {
    title: 'NFS-e com certificado A1', vars: [], fileNamePattern: '',
    script: { version: 1, startUrl: base + '/index.html', steps: [{ id: 'c1', action: 'goto', url: base + '/index.html', desc: 'Abra o portal da prefeitura' }], output: { kind: 'none' } },
    access: { kind: 'cert-a1', vaultItemId: null, certPath: pfx, note: 'digitar na hora' },
  });
  const askedFor = async () => {
    const m = page.locator('.modal', { hasText: 'Senha do certificado digital' });
    await m.waitFor({ state: 'visible', timeout: 30000 });
    return m;
  };
  // 1) wrong password → the certificate does not open → asked again; 2) right password → the run goes on
  await page.evaluate((t) => TR.run.openExecute(t), D.taskId);
  await page.locator('.rn-modal').waitFor();
  assert.match(await page.locator('.rn-modal').innerText(), /a senha do certificado é pedida na hora/);
  await page.locator('.rn-modal button', { hasText: 'Executar agora' }).click();
  let m = await askedFor();
  assert.equal(await m.locator('input').getAttribute('type'), 'password');
  assert.equal(await m.locator('input').getAttribute('autocomplete'), 'off');
  await m.locator('input').fill('senha-errada-do-pfx');
  await shot(page, 'eng-10-cert-pass');
  await m.locator('button', { hasText: 'Continuar' }).click();
  await page.locator('.modal', { hasText: 'Essa senha não abriu o certificado' }).waitFor({ state: 'visible', timeout: 30000 });
  m = await askedFor();
  await shot(page, 'eng-11-cert-pass-retry');
  await m.locator('input').fill(CERT_PASS);
  await m.locator('input').press('Enter');
  await waitDone(page, 60000);
  await shot(page, 'eng-12-cert-done');
  assert.match(await page.locator('.rn-sum').innerText(), /Pronto! A tarefa foi executada/);
  // 3) cancel → a friendly stop (not CERT_ERROR)
  await page.locator('.rn-sum button', { hasText: 'Nova execução' }).click();
  await page.locator('.rn-modal').waitFor();
  await page.locator('.rn-modal button', { hasText: 'Executar agora' }).click();
  m = await askedFor();
  await m.locator('button', { hasText: 'Cancelar' }).click();
  await waitDone(page, 30000);
  await shot(page, 'eng-13-cert-cancel');
  assert.match(await page.locator('.rn-view').innerText(), /Sem a senha do certificado digital eu não consigo entrar no site/);
  // the password is nowhere: DOM (incl. input values), console, engine log, database
  const leaks = await page.evaluate(async ({ pw, id }) => {
    const inDom = document.documentElement.outerHTML.includes(pw) || [...document.querySelectorAll('input')].some((i) => i.value.includes(pw));
    const db = JSON.stringify([await TR.data.tasks.get(id), await TR.data.runs.list(id), await TR.store.list('logs').catch(() => [])]);
    return { inDom, inDb: db.includes(pw), modals: document.querySelectorAll('.modal').length };
  }, { pw: CERT_PASS, id: D.taskId });
  assert.deepEqual(leaks, { inDom: false, inDb: false, modals: 0 });
  assert.ok(!app.logs.some((l) => l.includes(CERT_PASS)), 'not in the console');
  assert.ok(!engineLog.join('').includes(CERT_PASS) && !engineLog.join('').includes('senha-errada-do-pfx'), 'not in the engine log');
});

await step('no engine process or browser left behind by finished jobs', async () => {
  const n = await page.evaluate(() => TR.exec.active.size);
  assert.equal(n, 0);
});

const errs = app.consoleErrors.filter((e) => !/fonts\.(googleapis|gstatic)|ERR_FAILED|net::/.test(e));
await app.close();
const code = finish(errs);
if (code) console.log('engine log (tail):\n' + engineLog.join('').split('\n').slice(-30).join('\n'));
process.exit(code);
