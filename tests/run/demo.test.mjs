// run node — Executar dialog, view 'run' and history in plain Chromium (no window.claude → local + demo mode).
// Run: node tests/run/demo.test.mjs   (screenshots in /tmp/tr-run/shots, deviceScaleFactor 1)
// Covers: dialog for one client (CNPJ check + reformat), the run view with the captcha need + "Já resolvi",
// summary + output file + runs.add; a CSV batch (4 rows, 1 invalid → unchecked) with parked needs solved via
// "Resolver", the result spreadsheet; an .xlsx with two sheets (SheetJS from the cdnjs URL, routed to a vendored
// copy), Parar → "Executar os que faltaram"; leaving the view while running; the history modal; console errors.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadPlaywright, buildApp } from '../harness.mjs';
import { makeRunner, routeXlsx, seed, waitDone, writeTmp, XLSX_FILE } from './lib.mjs';

const OUT = process.env.TR_RUN_OUT || '/tmp/tr-run';
const SHOTS = path.join(OUT, 'shots');
const TMP = path.join(OUT, 'files');
const { step, shot, finish } = makeRunner(SHOTS);
const require = createRequire(import.meta.url);
const XLSX = require(XLSX_FILE);

const { chromium } = loadPlaywright();
const html = buildApp(path.join(OUT, 'task-rec.html'));
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'pt-BR' });
await routeXlsx(context);
await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + (e.stack || e.message)));
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.location()?.url || '')) errors.push('console: ' + m.text()); });
await page.goto('file://' + html + '?demo&demoSpeed=0.25');
await page.waitForFunction(() => window.TR && TR.run && TR.exec && TR.auth, null, { timeout: 15000 });

let ids;
const today = await page.evaluate(() => TR.exec.builtins().data);
const dlg = () => page.locator('.modal.rn-modal, .rn-modal').first();
const execBtn = () => page.locator('.rn-modal button', { hasText: 'Executar agora' }).first();

await step('seed: admin, area, ready task with a cnpj variable', async () => {
  ids = await seed(page);
  assert.ok(ids.taskId);
  await page.evaluate((a) => TR.ui.go('tasks', { areaId: a }), ids.areaId);
  await page.waitForTimeout(600);
  await shot(page, '00-tasks');
});

await step('helpers: validate, parseCSV, matchColumns, fileName', async () => {
  const r = await page.evaluate(() => ({
    cnpjOk: TR.run.validate('cnpj', '11222333000181'),
    cnpjZero: TR.run.validate('cnpj', '1222333000110'),
    cnpjBad: TR.run.validate('cnpj', '123'),
    cnpjWarn: TR.run.validate('cnpj', '11.222.333/0001-82'),
    cnpjAlnum: TR.run.validate('cnpj', '12ABC34501DE35'),
    cpf: TR.run.validate('cpf', '529.982.247-25'),
    cpfWarn: TR.run.validate('cpf', '52998224726'),
    date: TR.run.validate('date', '5/1/27'),
    dateBad: TR.run.validate('date', '31/02/2027'),
    dateXl: TR.run.validate('date', '46388'),
    num: TR.run.validate('number', 'R$ 1.250,00'),
    csvSemi: TR.run.parseCSV('Cliente;CNPJ\r\n"Padaria; Pão";11222333000181\r\n'),
    csvComma: TR.run.parseCSV('Cliente,CNPJ\nA,"1,2"\n'),
    match: TR.run.matchColumns([{ name: 'cnpj', label: 'CNPJ do cliente', kind: 'cnpj' }, { name: 'competencia', label: 'Competência', kind: 'text' }],
      ['Razão social', 'Documento', 'Competência'], [['Padaria', '11222333000181', '01/2027']]),
    name: TR.exec.fileName('Certidão {{cnpj}} {{data}}.pdf', { cnpj: '11.222.333/0001-81' }),
    reserved: TR.exec.fileName('CON', {}, '.pdf'),
  }));
  assert.equal(r.cnpjOk.value, '11.222.333/0001-81'); assert.ok(!r.cnpjOk.warn);
  assert.equal(r.cnpjZero.value, '01.222.333/0001-10');
  assert.ok(r.cnpjBad.error); assert.ok(r.cnpjWarn.ok && r.cnpjWarn.warn);
  assert.ok(r.cnpjAlnum.ok && !r.cnpjAlnum.warn, JSON.stringify(r.cnpjAlnum)); // alphanumeric CNPJ (2026)
  assert.equal(r.cpf.value, '529.982.247-25'); assert.ok(!r.cpf.warn); assert.ok(r.cpfWarn.warn);
  assert.equal(r.date.value, '05/01/2027'); assert.ok(r.dateBad.error); assert.match(r.dateXl.value, /^\d\d\/\d\d\/20\d\d$/);
  assert.equal(r.num.value, '1.250,00');
  assert.equal(r.csvSemi.delimiter, ';'); assert.deepEqual(r.csvSemi.rows[1], ['Padaria; Pão', '11222333000181']);
  assert.equal(r.csvComma.delimiter, ','); assert.deepEqual(r.csvComma.rows[1], ['A', '1,2']);
  assert.equal(r.match.map.cnpj, 1); assert.equal(r.match.map.competencia, 2); assert.equal(r.match.labelCol, 0);
  assert.equal(r.name, `Certidão 11.222.333-0001-81 ${today}.pdf`);
  assert.notEqual(r.reserved.toLowerCase(), 'con.pdf');
});

await step('recovery of a vault step: Claude may only point to a field of the same kind (never a text box)', async () => {
  const r = await page.evaluate(() => {
    const { readAnswer, recoverPrompt } = TR.exec._internals;
    const snap = { elements: [
      { ref: 'e1', role: 'textbox', name: 'Observações', tag: 'input', type: 'text' },
      { ref: 'e2', role: 'textbox', name: 'Senha', tag: 'input', type: 'password' },
      { ref: 'e3', role: 'textbox', name: 'Comentário', tag: 'textarea' },
      { ref: 'e4', role: 'textbox', name: 'E-mail', tag: 'input', type: 'email' },
    ] };
    const pw = { id: 's2', action: 'fillSecret', secret: { itemId: 'item-1', field: 'password' }, target: { role: 'textbox', name: 'Senha' } };
    const user = { id: 's1', action: 'fillSecret', secret: { itemId: 'item-1', field: 'username' }, target: { role: 'textbox', name: 'Usuário' } };
    const plain = { id: 's3', action: 'fill', value: '{{cnpj}}', target: { role: 'textbox', name: 'CNPJ' } };
    return {
      pwText: readAnswer({ ref: 'e1', reason: 'a página pediu' }, snap, pw),
      pwArea: readAnswer({ ref: 'e3' }, snap, pw),
      pwTarget: readAnswer({ target: { role: 'textbox', name: 'Observações' } }, snap, pw),
      pwOk: readAnswer({ ref: 'e2' }, snap, pw),
      userEmail: readAnswer({ ref: 'e4' }, snap, user),
      userPw: readAnswer({ ref: 'e2' }, snap, user),
      plainText: readAnswer({ ref: 'e1' }, snap, plain),
      human: readAnswer({ action: 'human', message: 'Digite a senha você mesmo.' }, snap, pw),
      typeof: typeof recoverPrompt,
    };
  });
  assert.equal(r.pwText, null, 'password never goes to a text field');
  assert.equal(r.pwArea, null, 'nor to a textarea');
  assert.equal(r.pwTarget, null, 'free targets are refused for vault steps');
  assert.deepEqual(r.pwOk.fix, { ref: 'e2' });
  assert.deepEqual(r.userEmail.fix, { ref: 'e4' });
  assert.equal(r.userPw, null);
  assert.deepEqual(r.plainText.fix, { ref: 'e1' }, 'ordinary steps unchanged');
  assert.equal(r.human.via, 'person');
});

await step('dialog for one client: invalid CNPJ blocks, valid one is reformatted', async () => {
  await page.locator('button.open[aria-label*="Certidão negativa"]').first().hover(); // the card shows "Executar" on hover
  await page.locator('button.run', { hasText: 'Executar' }).first().click();
  await dlg().waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(300);
  assert.match(await dlg().innerText(), /Para um cliente/);
  assert.match(await dlg().innerText(), /Salvar em/);
  await shot(page, '01-dialog-one');
  const inp = page.locator('.rn-modal input[data-var="cnpj"]');
  await inp.fill('123');
  await inp.press('Tab');
  await execBtn().click();
  await page.waitForTimeout(250);
  assert.ok(await page.locator('.rn-modal .field.invalid .err').isVisible());
  assert.match(await page.locator('.rn-modal .field.invalid .err').innerText(), /14 caracteres/);
  await shot(page, '02-dialog-invalid');
  await inp.fill('11222333000181');
  await inp.press('Tab');
  assert.equal(await inp.inputValue(), '11.222.333/0001-81');
});

await step('run view (one client): live view, captcha need, "Já resolvi", summary', async () => {
  await execBtn().click();
  await page.waitForSelector('.rn-view.rn-single', { timeout: 5000 });
  await page.waitForTimeout(900);
  await shot(page, '03-run-one-running');
  const ok = page.locator('.rn-lv:not([hidden]) .dk-lv-ok');
  await ok.waitFor({ state: 'visible', timeout: 30000 });
  assert.match(await page.locator('.rn-state').innerText(), /Precisa de você/);
  await shot(page, '04-run-one-need');
  await ok.click();
  await waitDone(page);
  await shot(page, '05-run-one-done');
  const sum = await page.locator('.rn-sum').innerText();
  assert.match(sum, /Pronto! A tarefa foi executada/);
  assert.match(sum, new RegExp(`Certidão 11\\.222\\.333-0001-81 ${today}\\.pdf`));
  assert.match(sum, /Abrir pasta/);
  const r = await page.evaluate(async (taskId) => {
    const b = TR.run.current();
    const out = b.rows[0].outputs[0];
    const log = await TR.store.list('logs');
    return { out, exists: await TR.desk.fs.exists(out.path), runs: TR.run.demoRuns(taskId), stored: await TR.data.runs.list(taskId), task: await TR.data.tasks.get(taskId),
      runLog: log.flatMap((d) => d.entries || []).filter((e) => e.action === 'task.run').length };
  }, ids.taskId);
  assert.ok(r.exists, 'output file exists');
  assert.match(r.out.path, /Documents\\Task REC\\Certidão negativa de débitos\\/);
  assert.equal(r.runs.length, 1); assert.equal(r.runs[0].ok, 1); assert.equal(r.runs[0].rows[0].status, 'ok'); assert.equal(r.runs[0].demo, true);
  // a simulation is never saved as a real execution: no stored run, no audit line, no runCount (PLAT-7)
  assert.equal(r.stored.length, 0, 'demo run not stored'); assert.equal(r.runLog, 0, 'demo run not in the audit log');
  assert.ok(!r.task.runCount, 'runCount untouched');
});

await step('back to the run view token does not run again; history shows the run', async () => {
  const before = await page.evaluate((t) => TR.run.demoRuns(t).length, ids.taskId);
  await page.locator('.rn-sum button', { hasText: 'Execuções anteriores' }).click();
  await page.locator('.rn-hist-modal').waitFor({ state: 'visible' });
  await page.locator('.rn-hhead').first().click();
  await shot(page, '06-history');
  assert.match(await page.locator('.rn-hist-modal').innerText(), /11\.222\.333\/0001-81/);
  assert.match(await page.locator('.rn-hist-modal .rn-hhead').first().innerText(), /Simulação/);
  await page.locator('.rn-hist-modal button', { hasText: 'Fechar' }).click();
  await page.evaluate(() => TR.ui.go('areas'));
  await page.waitForTimeout(300);
  await page.evaluate(() => TR.ui.back());
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => TR.ui.current.name), 'run');
  assert.match(await page.locator('.rn-sum').innerText(), /Pronto! A tarefa foi executada/);
  const after = await page.evaluate((t) => TR.run.demoRuns(t).length, ids.taskId);
  assert.equal(after, before, 'no new run');
});

const csv = 'Razão social;CNPJ\r\nPadaria Pão Quente Ltda;11.222.333/0001-81\r\nMercado Bom Preço;11444777000161\r\nOficina sem CNPJ;123\r\n"Farmácia Saúde; Filial";45.723.174/0001-10\r\n';
const csvPath = writeTmp(TMP, 'clientes.csv', '﻿' + csv);

await step('dialog for many clients: CSV upload, automatic matching, invalid row unchecked', async () => {
  await page.evaluate((t) => TR.run.openExecute(t), ids.taskId);
  await dlg().waitFor({ state: 'visible' });
  await page.locator('.rn-mode[data-mode="batch"]').click();
  await shot(page, '07-dialog-batch-empty');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.rn-drop button').click()]);
  await fc.setFiles(csvPath);
  await page.waitForSelector('.rn-table tbody tr');
  const txt = await dlg().innerText();
  assert.match(txt, /clientes\.csv/); assert.match(txt, /4 linhas/);
  assert.match(txt, /achei sozinho/);
  assert.match(txt, /3 clientes marcados/);
  assert.doesNotMatch(await page.locator('.rn-modal .rn-count-line').innerText(), /null|undefined/, 'no "null" glued to the count line');
  assert.equal(await page.locator('.rn-table tbody tr.bad').count(), 1);
  assert.equal(await page.locator('.rn-table tbody tr.bad input[type=checkbox]').isChecked(), false);
  assert.equal(await page.locator('.rn-table tbody tr').nth(3).locator('.rn-c-label').innerText(), 'Farmácia Saúde; Filial');
  await shot(page, '08-dialog-batch-csv');
});

await step('batch: needs are parked while the next client starts; "Resolver" + "Já resolvi"; summary + result sheet', async () => {
  await execBtn().click();
  await page.waitForSelector('.rn-view.rn-batchv', { timeout: 5000 });
  // first client asks for the captcha; the batch goes on with the next one
  await page.waitForFunction(() => TR.run.current()?.rows.filter((r) => r.status === 'need').length >= 1 && TR.run.current().rows.some((r) => r.status === 'run' && r.id > 0), null, { timeout: 30000 });
  await page.waitForTimeout(500);
  await shot(page, '09-batch-parked');
  assert.match(await page.locator('.rn-msg').innerText(), /precisa de você/);
  assert.match(await page.locator('.rn-count').innerText(), /de 3/);
  for (let guard = 0; guard < 12; guard++) {
    const st = await page.evaluate(() => { const b = TR.run.current(); return b ? { state: b.state, need: b.rows.filter((r) => r.status === 'need').length } : { state: 'gone' }; });
    if (st.state !== 'running') break;
    if (!st.need) { await page.waitForTimeout(400); continue; }
    const resolve = page.locator('.rn-resolve').first();
    if (await resolve.isVisible().catch(() => false)) {
      await resolve.click();
      await page.waitForTimeout(300);
      if (guard === 0) await shot(page, '10-batch-resolver');
    }
    const ok = page.locator('.rn-lv:not([hidden]) .dk-lv-ok');
    if (await ok.isVisible().catch(() => false)) await ok.click();
    await page.waitForTimeout(400);
  }
  await waitDone(page, 60000);
  await shot(page, '11-batch-done');
  const sum = await page.locator('.rn-sum').innerText();
  assert.match(sum, /Os 3 clientes foram concluídos/);
  assert.match(sum, /planilha com o resultado/);
  const r = await page.evaluate(async () => {
    const b = TR.run.current();
    const sheet = await TR.desk.fs.readText(b.sheetOut);
    const outs = b.rows.map((x) => x.outputs[0]?.name);
    return { sheet, outs, sheetName: b.sheetOut, all: await Promise.all(b.rows.map((x) => TR.desk.fs.exists(x.outputs[0].path))) };
  });
  assert.deepEqual(r.all, [true, true, true]);
  assert.match(r.sheetName, /clientes - resultado \d\d-\d\d-\d{4} \d\d-\d\d\.csv$/);
  assert.match(r.sheet, /Resultado Task REC;Arquivo;Observação/);
  assert.match(r.sheet, /Oficina sem CNPJ;123;Não selecionado/);
  assert.match(r.sheet, /"Farmácia Saúde; Filial";45\.723\.174\/0001-10;Concluída;Certidão 45\.723\.174-0001-10/);
  assert.equal(new Set(r.outs).size, 3);
});

const xlsxPath = path.join(TMP, 'clientes.xlsx');
await step('xlsx with two sheets: SheetJS loads lazily, numbers without leading zero, sheet selector', async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Lista de clientes — dezembro'], [], ['Cliente', 'CNPJ do cliente', 'Vencimento'],
    ['Alfa Comércio', 1222333000110, new Date(2027, 0, 31)], ['Beta Serviços', '11.222.333/0001-81', new Date(2027, 1, 28)], ['Gama Indústria', '11444777000161', '']]), 'Dezembro');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Nome', 'CNPJ'], ['Delta', '11222333000181']]), 'Novembro');
  fs.writeFileSync(xlsxPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  assert.equal(await page.evaluate(() => typeof window.XLSX), 'undefined');
  await page.evaluate((t) => TR.ui.go('tasks', { areaId: t }), ids.areaId);
  await page.waitForTimeout(300);
  await page.evaluate((t) => TR.run.openExecute(t, { mode: 'batch' }), ids.taskId);
  await dlg().waitFor({ state: 'visible' });
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.rn-drop button').click()]);
  await fc.setFiles(xlsxPath);
  await page.waitForSelector('.rn-table tbody tr');
  const txt = await dlg().innerText();
  assert.match(txt, /clientes\.xlsx/); assert.match(txt, /3 linhas/);
  assert.match(txt, /01\.222\.333\/0001-10/, 'leading zero restored');
  assert.equal(await page.locator('.rn-sheetsel').count(), 1);
  assert.equal(await page.locator('.rn-table tbody tr').first().locator('.rn-c-label').innerText(), 'Alfa Comércio');
  await shot(page, '12-dialog-xlsx');
  await page.locator('.rn-sheetsel').selectOption('1');
  await page.waitForTimeout(200);
  assert.match(await dlg().innerText(), /1 cliente marcado/);
  await page.locator('.rn-sheetsel').selectOption('0');
  await page.waitForTimeout(200);
  // SheetJS comes pinned by its integrity hash
  const tag = await page.evaluate(() => { const sc = [...document.scripts].find((x) => /\/xlsx\//.test(x.src)); return sc && { integrity: sc.integrity, cors: sc.crossOrigin }; });
  assert.ok(tag && /^sha512-/.test(tag.integrity) && tag.cors === 'anonymous', 'SheetJS loaded with SRI: ' + JSON.stringify(tag));
  // a spreadsheet that tries to pollute Object.prototype while it is read is refused, and the change is undone
  const polluted = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const orig = window.XLSX.read;
    window.XLSX.read = (...a) => { Object.prototype.trPolluted = 'sim'; Array.prototype.map2 = () => 1; return orig(...a); };
    let err = null;
    try { await TR.run.readSheet(new File([bytes], 'maliciosa.xlsx')); } catch (e) { err = e?.code || String(e); } finally { window.XLSX.read = orig; }
    return { err, obj: ({}).trPolluted ?? null, arr: typeof [].map2 };
  }, fs.readFileSync(xlsxPath).toString('base64'));
  assert.deepEqual(polluted, { err: 'READ', obj: null, arr: 'undefined' });
});

await step('Parar in the middle → "Execução parada." → "Executar os que faltaram"', async () => {
  await execBtn().click();
  await page.waitForSelector('.rn-view.rn-batchv');
  await page.waitForFunction(() => TR.run.current()?.rows[0].status === 'run' && TR.run.current().rows[0].step, null, { timeout: 15000 });
  await page.locator('.rn-stop').click();
  await page.locator('.modal button', { hasText: /^Parar$/ }).click();
  await waitDone(page, 20000);
  await shot(page, '13-batch-stopped');
  const sum = await page.locator('.rn-sum').innerText();
  assert.match(sum, /Execução parada/);
  assert.match(sum, /Executar os que faltaram \(3\)/); // the interrupted client counts as not run
  const rec = await page.evaluate((t) => TR.run.demoRuns(t)[0], ids.taskId);
  assert.equal(rec.total, 3); assert.equal(rec.ok, 0);
  assert.deepEqual(rec.rows.map((x) => x.status), ['stopped', 'stopped', 'stopped']);
  // the result sheet keeps the original columns as xlsx
  const name = await page.evaluate(() => TR.run.current().sheetOut);
  assert.match(name, /clientes - resultado .*\.xlsx$/);
  await page.locator('.rn-sum button', { hasText: 'Executar os que faltaram' }).click();
  await page.waitForFunction(() => TR.run.current()?.rows.length === 3 && TR.run.current().state === 'running', null, { timeout: 5000 });
  await page.waitForTimeout(600);
  await shot(page, '14-batch-rest');
});

await step('leaving the view while it runs asks first, then stops', async () => {
  await page.locator('.rn-back').click();
  const m = page.locator('.modal', { hasText: 'Sair da tela de execução?' });
  await m.waitFor({ state: 'visible' });
  await shot(page, '15-leave-confirm');
  await m.locator('button', { hasText: 'Ficar aqui' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => TR.run.current()?.state), 'running');
  await page.locator('.rn-back').click();
  await page.locator('.modal button', { hasText: 'Parar e sair' }).click();
  await page.waitForFunction(() => !document.querySelector('.rn-view'), null, { timeout: 10000 });
  await page.waitForTimeout(7000); // aborted jobs finish
  const runs = await page.evaluate(async (t) => ({ demo: TR.run.demoRuns(t).length, stored: (await TR.data.runs.list(t)).length }), ids.taskId);
  assert.deepEqual(runs, { demo: 4, stored: 0 });
});

await step('history: several runs, chips, empty state for a task never run', async () => {
  await page.evaluate((t) => TR.run.history(t), ids.taskId);
  await page.locator('.rn-hist-modal .rn-hitem').first().waitFor();
  assert.equal(await page.locator('.rn-hist-modal .rn-hitem').count(), 4);
  await page.locator('.rn-hhead').nth(1).click();
  await shot(page, '16-history-many');
  assert.match(await page.locator('.rn-hist-modal').innerText(), /não executados/);
  await page.locator('.rn-hist-modal button', { hasText: 'Fechar' }).click();
  const other = await seed(page, { title: 'Guia do Simples Nacional' });
  await page.evaluate((t) => TR.run.history(t), other.taskId);
  await page.locator('.rn-hist-modal .empty, .rn-hist-modal', { hasText: 'Ainda não houve execuções' }).first().waitFor();
  await shot(page, '17-history-empty');
  await page.locator('.rn-hist-modal button', { hasText: 'Fechar' }).click();
});

await step('Pausar: the client that started finishes, the next one waits until "Continuar"', async () => {
  const task = await page.evaluate((t) => TR.data.tasks.get(t), ids.taskId);
  await page.evaluate((task) => TR.run.start({ task, mode: 'batch', rows: [{ label: 'Cliente A', values: { cnpj: '11.222.333/0001-81' } }, { label: 'Cliente B', values: { cnpj: '11.444.777/0001-61' } }] }), task);
  await page.waitForSelector('.rn-view.rn-batchv');
  await page.locator('.rn-pause').click();
  await page.waitForFunction(() => TR.run.current()?.rows[0].status === 'need', null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => TR.run.current().rows[1].status), 'wait', 'paused: B does not start');
  assert.match(await page.locator('.rn-pause').innerText(), /Continuar/);
  await shot(page, '20-paused');
  await page.locator('.rn-pause').click();
  await page.waitForFunction(() => TR.run.current()?.rows[1].status !== 'wait', null, { timeout: 5000 });
  await page.locator('.rn-stop').click();
  await page.locator('.modal button', { hasText: /^Parar$/ }).click();
  await waitDone(page, 20000);
});

await step('vault: TR.vault.ensureUnlocked() is asked once; refused → nothing runs, plain warning', async () => {
  const t2 = await seed(page, { title: 'Nota fiscal (com senha)' });
  const r = await page.evaluate(async (id) => {
    await TR.data.tasks.change(id, { access: { kind: 'login', vaultItemId: 'v_demo' } }, { confirm: false });
    let asked = 0;
    TR.vault = { ensureUnlocked: async () => { asked++; return false; } };
    const task = await TR.data.tasks.get(id);
    const old = TR.run.current();
    await TR.run.start({ task, mode: 'one', rows: [{ label: 'X', values: { cnpj: '11.222.333/0001-81' } }] });
    for (let i = 0; i < 50 && (TR.run.current() === old || TR.run.current()?.state !== 'done'); i++) await new Promise((res) => setTimeout(res, 100));
    const b = TR.run.current();
    delete TR.vault;
    await new Promise((res) => setTimeout(res, 300));
    return { asked, state: b.state, status: b.rows[0].status, warn: document.querySelector('.rn-warns')?.innerText || '' };
  }, t2.taskId);
  await page.locator('.modal button', { hasText: /Sim|Salvar|Confirmar/ }).first().click({ timeout: 1500 }).catch(() => {});
  await shot(page, '21-vault-refused');
  assert.equal(r.asked, 1); assert.equal(r.state, 'done'); assert.equal(r.status, 'stop');
  assert.match(r.warn, /cofre/);
});

await step('narrow window: dialog and run view still fit', async () => {
  await page.setViewportSize({ width: 860, height: 700 });
  await page.evaluate((t) => TR.run.openExecute(t, { mode: 'batch' }), ids.taskId);
  await dlg().waitFor({ state: 'visible' });
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.rn-drop button').click()]);
  await fc.setFiles(csvPath);
  await page.waitForSelector('.rn-table tbody tr');
  await shot(page, '18-narrow-dialog');
  await execBtn().click();
  await page.waitForSelector('.rn-view.rn-batchv');
  await page.waitForTimeout(1500);
  await shot(page, '19-narrow-run');
  await page.locator('.rn-stop').click();
  await page.locator('.modal button', { hasText: /^Parar$/ }).click();
  await waitDone(page, 20000);
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(w <= 860, 'no horizontal scroll: ' + w);
  await page.setViewportSize({ width: 1280, height: 800 });
});

await browser.close();
process.exit(finish(errors));
