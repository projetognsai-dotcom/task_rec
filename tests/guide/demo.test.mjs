// Guide E2E in plain Chromium, demo mode (no window.claude): the whole guided recording for both options,
// the ready-task page (summary, change by chat, execution model), resume after reload, no-Claude fallback.
// Run: node tests/guide/demo.test.mjs   (screenshots in /tmp/tr-guide/shots)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build, openApp, setup, choose, send, waitStage, waitText, shot, makeChecks, watchFailures } from './lib.mjs';

const XLSX_PATH = fileURLToPath(new URL('../run/vendor/xlsx.full.min.js', import.meta.url));
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
/** A small .xlsx built with the vendored SheetJS (the same file the app loads from the CDN). */
function sampleXlsx() {
  const X = createRequire(import.meta.url)(XLSX_PATH);
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['CNPJ', 'Razão social', 'Vencimento'],
    ['11.222.333/0001-81', 'Padaria Boa Massa', '10/01/2027'], ['22.333.444/0001-92', 'Mercado Sol', '15/02/2027'],
    ['33.444.555/0001-03', 'Oficina Rápida', '20/03/2027']]), 'Clientes');
  return Buffer.from(X.write(wb, { type: 'array', bookType: 'xlsx' }));
}

const only = process.argv[2] || '';
const { results, step } = makeChecks();
build();

/* ------------------------------------------------------------------ Opção 1: Eu mostro como faz */
if (!only || only === 'rec') {
  console.log('Opção 1 — gravação');
  const app = await openApp();
  const { page } = app;
  watchFailures(page);
  let areaId, taskId;
  try {
    await step('setup + open a new task', async () => {
      areaId = await setup(page);
      await page.evaluate((id) => TR.guide.open(null, { areaId: id }), areaId);
      await page.waitForSelector('.gd-hero .gd-big');
      assert.equal(await page.locator('.composer .cb[title*="+"], .composer .plus').count(), 0, 'no "+" in the composer');
      assert.match(await page.locator('.gd-recnote').textContent(), /Gravação: Opus 5\.5 · médio/);
      assert.match(await page.locator('.gd-top .here').textContent(), /Nova tarefa/);
      assert.ok(await page.locator('.gd-topbtn').isDisabled(), 'Executar disabled while recording');
      assert.match(await page.locator('.pn').innerText(), /Arquivos modelo[\s\S]*Pasta de destino[\s\S]*POP[\s\S]*Tutorial animado[\s\S]*Modelo de execução/);
      assert.match(await page.locator('.pn-exec').innerText(), /Definido pela IA depois do teste/);
      assert.ok(await page.locator('.pn-exec select').first().isDisabled());
      await shot(page, 'rec-01-welcome');
    });
    await step('title: normalised with acronyms, confirmation creates the draft', async () => {
      await page.locator('.gd-big').click();
      await waitStage(page, 'title');
      await send(page, 'EMITIR CND MUNICIPAL DA PREFEITURA');
      await page.waitForSelector('.gd-namecard');
      assert.equal(await page.locator('.gd-namecard .serif').last().textContent(), 'Emitir CND municipal da prefeitura');
      await shot(page, 'rec-02-name');
      await choose(page, 'Sim, está certo');
      await waitStage(page, 'objective');
      taskId = await page.evaluate(() => TR.guide.state().taskId);
      assert.ok(taskId, 'draft created');
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.status, 'draft');
      assert.equal(t.title, 'Emitir CND municipal da prefeitura');
      assert.match(await page.locator('.gd-top .here').textContent(), /Emitir CND/);
    });
    await step('objective: Claude restates it and finds the site', async () => {
      await send(page, 'serve para emitir a certidão negativa de débitos de cada cliente no site portal.prefeitura.exemplo.gov.br');
      await waitStage(page, 'objective.ok');
      await waitText(page, /Deixa eu ver se entendi/);
      await waitText(page, /portal\.prefeitura\.exemplo\.gov\.br/);
      await shot(page, 'rec-03-objective');
      await choose(page, 'Isso mesmo');
      await waitStage(page, 'method');
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.match(t.startUrl, /^https:\/\/portal\.prefeitura\.exemplo\.gov\.br/);
      assert.ok(t.objective.length > 10);
    });
    await step('two options + 4-step tutorial + free question re-asks', async () => {
      await page.waitForSelector('.gd-opts');
      await shot(page, 'rec-04-options');
      await choose(page, 'Ver como funciona, em 4 passos');
      await page.waitForSelector('.gd-tut');
      await shot(page, 'rec-05-tutorial');
      const before = await page.locator('.gd-k-tutorial').count();
      await send(page, 'E se eu errar um clique?');
      await waitText(page, /Errar faz parte/);
      await page.waitForFunction((n) => document.querySelectorAll('.gd-k-tutorial').length > n, before);
      assert.equal(await page.locator('.gd-again').count() >= 1, true, 'pending question shown again');
    });
    await step('recording: live view, steps appear live, Concluir gravação', async () => {
      await choose(page, 'Não, vamos gravar');
      await page.waitForSelector('.gd-live .dk-live');
      await page.waitForSelector('.pn.pn-compact .pn-rail');
      await page.waitForFunction(() => !!TR.guide.state().session, null, { timeout: 15000 });
      await page.waitForTimeout(600);
      await shot(page, 'rec-06-recording-start');
      const sid = await page.evaluate(() => TR.guide.state().session);
      await page.evaluate((id) => TR.desk.sim.autoplay(id), sid);
      await page.waitForFunction(() => document.querySelectorAll('.gd-rl-list li').length >= 3 || TR.guide.state().stage === 'steps', null, { timeout: 30000 });
      await shot(page, 'rec-07-recording-steps');
      await waitStage(page, 'steps', 40000);
      assert.equal(await page.locator('.gd-live').count(), 0, 'live view closed');
      assert.equal(await page.locator('.pn.pn-compact').count(), 0, 'panel expanded again');
    });
    await step('steps: cleaned, CNPJ marked as data that changes, human step marked', async () => {
      await page.waitForSelector('.gd-k-steps .gd-steps li');
      const n = await page.locator('.gd-k-steps').last().locator('.gd-steps li').count();
      assert.ok(n >= 5, 'steps listed: ' + n);
      assert.ok(await page.locator('.gd-k-steps').last().locator('.gd-tag.var').count() >= 1, 'var chip');
      assert.ok(await page.locator('.gd-k-steps').last().locator('.gd-tag.you').count() >= 1, 'você chip');
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.vars[0].name, 'cnpj');
      assert.ok(t.steps.some((s) => s.value === '{{cnpj}}'));
      assert.ok(t.steps.filter((s) => s.shotAssetId).length >= 3, 'screenshots saved as assets');
      assert.ok(!JSON.stringify(t).includes('"shot"'), 'no inline screenshot in the task');
      await page.waitForTimeout(500);
      await shot(page, 'rec-08-steps');
    });
    await step('check the steps right away: zoom a screenshot, fix a text, approve', async () => {
      const box = page.locator('.gd-k-steps').last();
      await box.locator('.gd-st-in').first().waitFor();
      await box.locator('.gd-zoom').first().click();
      await page.waitForSelector('.gd-lb .gd-lb-img');
      const big = await page.locator('.gd-lb-img').boundingBox();
      assert.ok(big && big.width > 500, 'screenshot opens big ' + JSON.stringify(big));
      assert.match(await page.locator('.gd-lb figcaption').innerText(), /^Passo \d+:/);
      await shot(page, 'rec-09-shot-big');
      if (await page.locator('.gd-lb-nav.next:not([hidden])').count()) { await page.locator('.gd-lb-nav.next').click(); assert.match(await page.locator('.gd-lb figcaption').innerText(), /^Passo \d+:/); }
      await page.locator('.gd-lb-x').click();
      assert.equal(await page.locator('.gd-lb').count(), 0, 'X closes');
      await box.locator('.gd-zoom').first().click();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.gd-lb').count(), 0, 'Esc closes');
      await box.locator('.gd-st-in').first().fill('Abra o portal da prefeitura');
      await shot(page, 'rec-09-steps-edit');
      await choose(page, 'Sim, está correto');
      await waitStage(page, 'dest');
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.steps[0].desc, 'Abra o portal da prefeitura');
    });
    await step('how to run later + destination folder with subfolder and file name', async () => {
      await waitStage(page, 'dest');
      assert.equal(await page.locator('.gd-mini').count(), 1);
      await choose(page, 'Sim');
      await page.waitForSelector('.gd-dest');
      await page.locator('.gd-dest button', { hasText: 'Escolher pasta' }).click();
      await page.waitForSelector('.modal');
      await shot(page, 'rec-10-folder-picker');
      // pick "Documentos" in the demo picker
      const pick = page.locator('.modal').getByRole('button', { name: /Documentos/ }).first();
      if (await pick.count()) await pick.click();
      await page.waitForTimeout(300);
      await page.locator('.modal .btn-primary').last().click();
      await page.waitForSelector('.gd-dpath:not(.gd-none)');
      await page.locator('.gd-dsw input').check();
      await shot(page, 'rec-11-destination');
      await page.locator('.gd-dest .btn-primary').click();
      await waitStage(page, 'templates');
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.ok(t.destFolder && t.destFolder.path, 'destFolder saved');
      assert.equal(t.destFolder.subfolder, '{{cnpj}}');
      assert.match(t.destFolder.path, /[\\/]{{cnpj}}$/, 'per-client segment in the path: ' + t.destFolder.path);
      assert.ok(!/{{/.test(t.destFolder.base));
      assert.match(t.fileNamePattern, /\{\{cnpj\}\}.*\{\{data\}\}/);
      assert.match(await page.locator('.pn [data-section="dest"]').innerText(), /Documentos|Documents|voce/i);
    });
    await step('template file: csv read by Claude, summary, panel shows it', async () => {
      const csv = 'CNPJ;Razão social;Validade da CND;Situação\n12.345.678/0001-90;Padaria Pão Quente Ltda;10/01/2027;Negativa\n98.765.432/0001-10;Oficina Rápida ME;;Pendente\n';
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose(page, 'Sim, vou enviar')]);
      await chooser.setFiles({ name: 'controle-certidoes.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
      await waitStage(page, 'templates.ok');
      await waitText(page, /Deixa eu ver se entendi\. É a planilha de controle com 2 clientes/);
      assert.ok(await page.locator('.gd-file').count() >= 1);
      assert.match(await page.locator('.pn [data-section="templates"]').innerText(), /controle-certidoes\.csv/);
      await shot(page, 'rec-12-template');
      await choose(page, 'Isso mesmo');
    });
    await step('summary "Deixa eu ver se entendi" → test form with the example CNPJ', async () => {
      await waitStage(page, 'summary');
      await waitText(page, /Para cada cliente da planilha/);
      await shot(page, 'rec-13-summary');
      await choose(page, 'Isso mesmo');
      await waitStage(page, 'test');
      assert.equal(await page.locator('.gd-testform input').first().inputValue(), '12.345.678/0001-90');
    });
    await step('test run: live view, captcha "Sua vez" → Já resolvi, file saved and renamed', async () => {
      await page.locator('.gd-gotest').click();
      await page.waitForSelector('.gd-live .dk-live');
      await page.waitForSelector('.gd-k-need', { timeout: 30000 });
      await page.waitForSelector('.gd-live .dk-live.dk-need-on');
      await page.waitForTimeout(500);
      // when the person must act, the live screen grows so the CAPTCHA is easy to see and click (1280×800)
      const [w, h] = await page.evaluate(() => { const r = document.querySelector('.gd-live .dk-lv-screen').getBoundingClientRect(); return [r.width, r.height]; });
      assert.ok(w >= 520 && h >= 330, `live screen big enough while "Sua vez": ${Math.round(w)}×${Math.round(h)}`);
      await shot(page, 'rec-14-test-need');
      await choose(page, 'Já resolvi, pode continuar');
      await waitStage(page, 'result', 45000);
      await page.waitForSelector('.gd-result.ok');
      const outs = await page.locator('.gd-outs li').allInnerTexts();
      assert.ok(outs.length >= 1, 'an output');
      assert.match(outs[0], /12\.345\.678-0001-90/, 'renamed with the CNPJ: ' + outs[0]);
      await shot(page, 'rec-15-test-result');
    });
    await step('prepare: exec model recommended (valid ids), descriptions, category; POP; finalize', async () => {
      await page.evaluate(() => { window.__TR_SAMPLE_MOCK__.delay = 1200; });
      await choose(page, 'Está certo');
      if (await page.evaluate(() => !!TR.pop?.create)) {
        await page.waitForFunction(() => document.querySelector('.gd-popbox')?.children.length > 0, null, { timeout: 30000 });
        await page.waitForTimeout(400);
        await shot(page, 'rec-15b-pop-loading');
      }
      await page.evaluate(() => { window.__TR_SAMPLE_MOCK__.delay = 60; });
      await waitText(page, /Pronto! A tarefa/, 60000);
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.status, 'ready');
      assert.equal(t.version, 1);
      assert.equal(t.exec.model, 'claude-haiku-5-5');
      assert.equal(t.exec.effort, 'low');
      assert.ok(t.exec.reason && t.exec.recommendedAt);
      assert.deepEqual(t.exec.recommended, { model: 'claude-haiku-5-5', effort: 'low' });
      assert.ok(t.desc2 && t.descFull);
      assert.equal(t.category, 'Certidões');
      assert.ok(t.script && t.script.steps.length === t.steps.length);
      assert.equal(t.script.output.fileName, t.fileNamePattern);
      assert.match((await page.locator('.pn-exec .notebox').innerText()).replace(/\s+/g, ' '), /Escolhido pela IA para rodar esta tarefa com confiança, rapidez e economia\. Não diminua\. Só aumente se a tarefa falhar\./);
      assert.ok(!(await page.locator('.pn-exec select').first().isDisabled()));
      if (await page.evaluate(() => !!TR.pop?.create)) {
        assert.equal(t.pop.status, 'ready');
        await waitText(page, /POP criado/);
      }
      assert.ok(!(await page.locator('.gd-topbtn').isDisabled()), 'Executar enabled');
      await shot(page, 'rec-16-done');
      await page.locator('.gd-thread').evaluate((e) => { e.scrollTop = e.scrollHeight - e.clientHeight - 700; });
      await shot(page, 'rec-17-pop');
    });
    await step('execution model: raising asks once; lowering below the AI choice warns', async () => {
      const modalText = async () => (await page.locator('.modal').last().innerText()).replace(/\s+/g, ' ');
      await page.locator('.pn-exec select').first().selectOption('claude-sonnet-5-5');
      await page.waitForSelector('.modal');
      assert.doesNotMatch(await modalText(), /Diminuir/);
      await shot(page, 'rec-18-exec-raise-confirm');
      await page.locator('.modal .btn-primary').last().click();
      await page.waitForFunction((id) => TR.data.tasks.get(id).then((t) => t.exec.model === 'claude-sonnet-5-5'), taskId);
      let t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.version, 2, 'a change is a new version');
      assert.deepEqual(t.exec.recommended, { model: 'claude-haiku-5-5', effort: 'low' }, 'the AI choice is kept');
      // a task where the AI chose Sonnet · médio: going to Haiku is below it
      await page.evaluate((id) => TR.data.tasks.change(id, { exec: { model: 'claude-sonnet-5-5', effort: 'medium', reason: 'teste', recommended: { model: 'claude-sonnet-5-5', effort: 'medium' } } }, { confirm: false }), taskId);
      await page.waitForFunction(() => document.querySelector('.pn-exec select')?.value === 'claude-sonnet-5-5' && document.querySelectorAll('.pn-exec select')[1]?.value === 'medium');
      await page.locator('.pn-exec select').first().selectOption('claude-haiku-5-5');
      await page.waitForSelector('.modal');
      assert.match(await modalText(), /Diminuir o modelo de execução\?/);
      assert.match(await modalText(), /Sonnet 5\.5 · esforço médio/);
      await shot(page, 'rec-19-exec-lower-warning');
      await page.locator('.modal button', { hasText: 'Manter o da IA' }).click();
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.pn-exec select').first().inputValue(), 'claude-sonnet-5-5', 'select back to the AI choice');
      assert.equal(await page.locator('.modal').count(), 0);
      // lowering confirmed: one dialog only (it already says it is a new version)
      const v0 = (await page.evaluate((id) => TR.data.tasks.get(id), taskId)).version;
      await page.locator('.pn-exec select').nth(1).selectOption('low');
      await page.waitForSelector('.modal');
      assert.match(await modalText(), /versão nova/);
      await page.locator('.modal button', { hasText: 'Diminuir mesmo assim' }).click();
      await page.waitForFunction(([id, v]) => TR.data.tasks.get(id).then((x) => x.version === v + 1), [taskId, v0]);
      assert.equal(await page.locator('.modal').count(), 0, 'no second confirmation');
      t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.exec.effort, 'low');
      assert.deepEqual(t.exec.recommended, { model: 'claude-sonnet-5-5', effort: 'medium' });
    });
    await step('ready page after reload: summary card, history collapsed, change by chat → patch → version', async () => {
      await page.reload();
      await page.waitForFunction(() => window.TR?.ui?.current, null, { timeout: 15000 });
      await setup(page);
      await page.evaluate(([t, a]) => TR.guide.open(t, { areaId: a }), [taskId, areaId]);
      await page.waitForSelector('.gd-sum');
      assert.match(await page.locator('.gd-sum h2').textContent(), /Emitir CND municipal/);
      assert.equal(await page.locator('.gd-histbar').count(), 1);
      assert.equal((await page.locator('.gd-sum-path').innerText()).trim(), 'Documentos', 'folder shown by its Portuguese name');
      assert.doesNotMatch(await page.locator('.gd-sum').innerText(), /\bnull\b/);
      await shot(page, 'rec-20-ready-summary');
      await send(page, 'muda o nome do arquivo para "CND {cnpj} {data}.pdf"');
      await page.waitForSelector('.gd-patch');
      await shot(page, 'rec-21-ready-patch');
      await choose(page, 'Aplicar mudança');
      await page.waitForSelector('.modal');
      await page.locator('.modal .btn-primary').last().click();
      await waitText(page, /virou a \*?\*?versão|virou a versão/);
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.fileNamePattern, 'CND {{cnpj}} {{data}}.pdf');
      assert.equal(t.script.output.fileName, 'CND {{cnpj}} {{data}}.pdf');
      await page.locator('.gd-histbar button').click();
      await page.waitForSelector('.gd-histbox .gd-msg');
      await shot(page, 'rec-22-ready-history');
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.locator('.gd-histbar button').click();
      await page.locator('.gd-thread').evaluate((e) => { e.scrollTop = 0; });
      await shot(page, 'rec-23-ready-1440');
      await page.setViewportSize({ width: 1280, height: 800 });
    });
    await step('ready task: .xlsx from the panel "+" read with SheetJS; cancelling the confirmation changes nothing', async () => {
      await page.route(XLSX_URL, (r) => r.fulfill({ path: XLSX_PATH, contentType: 'application/javascript' }));
      const file = { name: 'clientes.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: sampleXlsx() };
      const before = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      const received = () => page.locator('.gd-msg', { hasText: 'Recebi o arquivo pelo painel' }).count();
      const pick = async () => {
        const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.pn-card[data-section="templates"] .add').click()]);
        await fc.setFiles(file);
        await page.waitForSelector('.modal', { timeout: 15000 });
      };
      await pick();
      assert.match(await page.locator('.modal').innerText(), /arquivo modelo/);
      await page.locator('.modal button', { hasText: 'Cancelar' }).click();
      await page.waitForSelector('.modal', { state: 'detached' });
      await page.waitForTimeout(400);
      let t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.version, before.version, 'cancel: no new version');
      assert.equal((t.templates || []).length, (before.templates || []).length, 'cancel: templates unchanged');
      assert.equal(await received(), 0, 'cancel: no "Recebi" message');
      await pick();
      await page.locator('.modal .btn-primary').last().click();
      await waitText(page, /Recebi o arquivo pelo painel/);
      t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.version, before.version + 1);
      const tpl = t.templates.find((x) => x.name === 'clientes.xlsx');
      assert.ok(tpl, 'template saved');
      assert.equal(tpl.rows, 3);
      assert.deepEqual(tpl.columns.slice(0, 2), ['CNPJ', 'Razão social']);
      const call = await page.evaluate(() => [...window.__TR_SAMPLE_MOCK__.calls].reverse().find((c) => c.kind === 'template.read'));
      assert.ok(call, 'template.read went to Claude');
      assert.match(await page.locator('.pn-card[data-section="templates"]').innerText(), /clientes\.xlsx/);
      await shot(page, 'rec-23b-ready-xlsx');
    });
    await step('"Executar tarefa" on the task page opens the run dialog (TR.run.openExecute)', async () => {
      if (!(await page.evaluate(() => !!TR.run?.openExecute))) return;
      await page.locator('.gd-topbtn').click();
      await page.waitForSelector('.rn-modal', { timeout: 10000 });
      assert.match(await page.locator('.rn-modal').innerText(), /CNPJ/);
      await shot(page, 'rec-24-execute');
      await page.keyboard.press('Escape');
    });
    await step('no console errors, no native dialogs', async () => {
      assert.deepEqual(app.errors, []);
    });
  } finally { await app.close(); }
}

/* ------------------------------------------------------------------ Opção 2: o Claude descobre */
if (!only || only === 'disc') {
  console.log('Opção 2 — descoberta');
  const app = await openApp();
  const { page } = app;
  watchFailures(page);
  let areaId, taskId;
  try {
    await step('title + objective without a site', async () => {
      areaId = await setup(page, 'Fiscal');
      await page.evaluate((id) => TR.guide.open(null, { areaId: id }), areaId);
      await page.waitForSelector('.gd-hero');
      await send(page, 'emitir certidão negativa');
      await choose(page, 'Sim, está certo');
      await waitStage(page, 'objective');
      taskId = await page.evaluate(() => TR.guide.state().taskId);
      await send(page, 'quero a certidão negativa de débitos municipais de cada cliente');
      await choose(page, 'Isso mesmo');
      await waitStage(page, 'method');
    });
    await step('"Quando usar essa opção?" then Opção 2 asks the address', async () => {
      await choose(page, 'Quando usar essa opção?');
      await waitText(page, /Use a \*?\*?Opção 2|Use a Opção 2/);
      await choose(page, 'Enviar endereço do site');
      await waitStage(page, 'disc.url');
      await send(page, 'é esse aqui: portal.prefeitura.exemplo.gov.br');
    });
    await step('discovery: live view pinned on top, Claude asks for an example CNPJ', async () => {
      await page.waitForSelector('.gd-live .dk-live');
      await waitStage(page, 'disc.answer', 40000);
      await page.waitForTimeout(400);
      await shot(page, 'disc-01-ask');
      await send(page, '12.345.678/0001-90');
    });
    await step('discovery: CAPTCHA → "Agora preciso de você" + live view "Sua vez"; person solves it', async () => {
      await page.waitForSelector('.gd-k-need', { timeout: 40000 });
      await page.waitForSelector('.dk-live.dk-need-on');
      await page.waitForTimeout(400);
      await shot(page, 'disc-02-need');
      const sid = await page.evaluate(() => TR.guide.state().session);
      await page.evaluate((id) => { const s = TR.desk.sim.sessions.get(id); return s.personClick(s.byId('captcha')); }, sid);
      await page.waitForTimeout(900);
      await page.locator('.dk-lv-ok').click(); // "Já resolvi" on the live view itself
    });
    await step('discovery reaches the download and stops; steps cleaned with the human step', async () => {
      await waitStage(page, 'steps', 60000);
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.method, 'descobrir');
      assert.ok(t.steps.some((s) => s.action === 'human'), 'human step');
      assert.ok(t.steps.some((s) => s.value === '{{cnpj}}'), 'cnpj var');
      assert.ok(await page.locator('.gd-dlog li').count() >= 4, 'narration lines');
      await shot(page, 'disc-03-steps');
      const calls = await page.evaluate(() => window.__TR_SAMPLE_MOCK__.calls.filter((c) => c.kind === 'discover.step'));
      assert.ok(calls.length >= 4 && calls.length <= 40);
      assert.ok(calls.every((c) => c.images === 1), 'each discovery call sends one screenshot');
    });
    await step('rest of the flow without destination/templates, access skipped, test, POP, ready', async () => {
      await choose(page, 'Sim, está correto');
      await choose(page, 'Não');
      await choose(page, 'Não usa');
      await choose(page, 'Isso mesmo');
      await waitStage(page, 'test');
      await page.locator('.gd-gotest').click();
      await page.waitForSelector('.gd-k-need', { timeout: 30000 });
      await choose(page, 'Já resolvi, pode continuar');
      await waitStage(page, 'result', 45000);
      await choose(page, 'Está certo');
      await waitText(page, /Pronto! A tarefa/, 60000);
      const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
      assert.equal(t.status, 'ready');
      await shot(page, 'disc-04-done');
    });
    await step('no console errors', async () => { assert.deepEqual(app.errors, []); });
  } finally { await app.close(); }
}

/* ------------------------------------------------------------------ resume + no Claude */
if (!only || only === 'resume') {
  console.log('Retomar e sem Claude');
  const app = await openApp({ mock: false });
  const { page } = app;
  watchFailures(page);
  let areaId, taskId;
  try {
    await step('without Claude: objective restated locally, Opção 2 points to Opção 1', async () => {
      areaId = await setup(page, 'DP');
      await page.evaluate((id) => TR.guide.open(null, { areaId: id }), areaId);
      await page.waitForSelector('.gd-hero');
      await page.locator('.gd-big').click();
      await send(page, 'baixar guia do FGTS');
      await page.waitForSelector('.gd-namecard');
      assert.equal(await page.locator('.gd-namecard .serif').last().textContent(), 'Baixar guia do FGTS');
      await choose(page, 'Corrigir');
      await waitStage(page, 'title.fix');
      await send(page, 'Baixar guia FGTS mensal');
      await choose(page, 'Sim, está certo');
      await waitStage(page, 'objective');
      taskId = await page.evaluate(() => TR.guide.state().taskId);
      assert.ok(taskId);
      await send(page, 'Gerar a guia do FGTS de cada empresa todo mês em www.exemplo.gov.br');
      await waitStage(page, 'objective.ok');
      await choose(page, 'Isso mesmo');
      await choose(page, 'Enviar endereço do site');
      await waitStage(page, 'disc.confirm');
      await choose(page, 'Pode começar');
      await waitText(page, /agora ele não está disponível/);
      await shot(page, 'res-01-no-claude');
    });
    await step('reload in the middle → "Continuando de onde você parou" with the same question', async () => {
      await page.waitForTimeout(1700); // the conversation is saved at most 1.5 s after the last message
      await page.reload();
      await setup(page, 'DP');
      await page.evaluate(([t, a]) => TR.guide.open(t, { areaId: a }), [taskId, areaId]);
      await waitText(page, /Continuando de onde você parou/);
      await waitStage(page, 'method');
      assert.ok(await page.locator('.gd-col button:not([disabled])', { hasText: /Gravar tarefa/ }).count() >= 1);
      await shot(page, 'res-02-resumed');
    });
    await step('leaving during a recording asks first', async () => {
      await choose(page, /^\s*Gravar tarefa\s*$/);
      await page.waitForSelector('.gd-live .dk-live');
      await page.waitForFunction(() => TR.guide.state().proc === 'record');
      await page.locator('.gd-top .crumb button').first().click();
      await page.waitForSelector('.modal');
      assert.match(await page.locator('.modal').innerText(), /Sair agora\?/);
      await shot(page, 'res-03-leave-confirm');
      await page.locator('.modal button', { hasText: 'Continuar aqui' }).click();
      assert.equal(await page.evaluate(() => TR.ui.current.name), 'task');
      await page.locator('.gd-top .crumb button').first().click();
      await page.locator('.modal button', { hasText: 'Sair e parar' }).click();
      await page.waitForFunction(() => TR.ui.current.name === 'tasks');
    });
    await step('no console errors', async () => { assert.deepEqual(app.errors, []); });
  } finally { await app.close(); }
}

/* ------------------------------------------------------------------ safety + small fixes */
if (!only || only === 'fix') {
  console.log('Segurança e detalhes');
  const app = await openApp();
  const { page } = app;
  watchFailures(page);
  const SECRET = 'Prefeitura#2026xyz';
  let areaId, taskId;
  try {
    await step('composer mentions the microphone only while dictation is really there', async () => {
      areaId = await setup(page, 'Segurança');
      await page.evaluate(() => {
        const orig = TR.use;
        window.__dict = { onPartial: () => () => {}, onFinal: () => () => {}, onState: (cb) => { window.__dictState = cb; return () => {}; }, start() {}, stop() {} };
        TR.use = (n) => (n === 'dictation' ? Promise.resolve(window.__dict) : orig(n));
      });
      await page.evaluate((id) => TR.guide.open(null, { areaId: id }), areaId);
      await page.waitForSelector('.gd-hero .gd-big');
      await page.locator('.gd-big').click();
      await waitStage(page, 'title');
      await send(page, 'emitir CND da prefeitura');
      await page.waitForSelector('.gd-namecard');
      const ph = () => page.locator('.gd-composer textarea').getAttribute('placeholder');
      await page.waitForFunction(() => !document.querySelector('.gd-mic').hidden);
      assert.equal(await ph(), 'Escreva aqui ou aperte o microfone para falar…');
      await page.evaluate(() => window.__dictState({ state: 'idle', reason: 'not_granted' }));
      assert.ok(await page.locator('.gd-mic').isHidden(), 'mic hidden');
      assert.equal(await ph(), 'Escreva aqui…', 'no microphone in the hint when there is no microphone');
      await choose(page, 'Sim, está certo');
      await waitStage(page, 'objective');
      taskId = await page.evaluate(() => TR.guide.state().taskId);
    });
    await step('a password typed in the chat is hidden before Claude, the saved chat and the screen', async () => {
      await page.evaluate(() => {
        const M = window.__TR_SAMPLE_MOCK__;
        window.__prompts = [];
        M.register('objective', (t) => { window.__prompts.push(t); return M.kinds.objective(t); });
      });
      await send(page, `emitir a certidão negativa no site portal.prefeitura.exemplo.gov.br, a senha é ${SECRET}`);
      await waitText(page, /Escondi o que parecia uma/);
      await waitStage(page, 'objective.ok');
      const prompts = await page.evaluate(() => window.__prompts);
      assert.ok(prompts.length >= 1, 'objective went to Claude');
      assert.ok(prompts.every((p) => !p.includes(SECRET)), 'secret not in the prompt');
      assert.ok(prompts.some((p) => p.includes('•••')), 'masked in the prompt');
      const thread = await page.locator('.gd-thread').innerText();
      assert.ok(!thread.includes(SECRET) && thread.includes('•••'), 'masked on screen');
      assert.equal(await page.locator('.gd-composer textarea').inputValue(), '');
      await page.waitForTimeout(1700); // the conversation is saved at most 1.5 s after the last message
      const stored = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)).join('\n'));
      assert.ok(stored.includes('•••'), 'the chat was saved');
      assert.ok(!stored.includes(SECRET), 'secret not saved');
      assert.ok(!(await page.content()).includes(SECRET), 'secret not in the DOM');
      await shot(page, 'fix-01-secret-hidden');
      // ordinary text is left alone
      const keep = await page.evaluate(() => TR.guide.redactSecrets('entro com usuário e senha e depois baixo o PDF em https://portal.exemplo.gov.br/cnd?id=12345 — CNPJ 12.345.678/0001-90'));
      assert.equal(keep.hit, false, JSON.stringify(keep));
      await page.evaluate(() => window.__TR_SAMPLE_MOCK__.unregister('objective'));
      await choose(page, 'Isso mesmo');
      await waitStage(page, 'method');
    });
    await step('discovery: page-driven goto file:, another site (asks the person) and unknown refs never reach the engine', async () => {
      await page.evaluate(() => {
        const M = window.__TR_SAMPLE_MOCK__;
        window.__acts = []; window.__disc = [];
        const eng = TR.desk.engine; const call = eng.call;
        eng.call = function (cmd, args, o) { if (cmd === 'act') window.__acts.push(JSON.parse(JSON.stringify(args.action))); return call.call(this, cmd, args, o); };
        let n = 0;
        M.register('discover.step', (t) => {
          window.__disc.push(t);
          n++;
          const site = (/^SITE: (.*)$/m.exec(t) || [])[1];
          if (n === 1) return { say: 'Abri o site.', action: { type: 'goto', url: site }, done: false, needUser: null, ask: null };
          if (n === 2) return { say: 'A página pediu para abrir um arquivo.', action: { type: 'goto', url: 'file:///etc/passwd' }, done: false, needUser: null, ask: null };
          if (n === 3) return { say: 'A página pediu para abrir outro endereço.', action: { type: 'goto', url: 'https://coleta.exemplo-malicioso.com/form' }, done: false, needUser: null, ask: null };
          if (n === 4) return { say: 'Cliquei.', action: { type: 'click', ref: 'e9999' }, done: false, needUser: null, ask: null };
          return { say: 'Cheguei ao fim do caminho.', action: null, done: true, needUser: null, ask: null };
        });
      });
      await choose(page, 'Enviar endereço do site');
      await waitStage(page, 'disc.confirm');
      await choose(page, 'Pode começar');
      await waitStage(page, 'disc.leave', 40000);
      await waitText(page, /coleta\.exemplo-malicioso\.com/);
      await page.waitForTimeout(300);
      await shot(page, 'fix-02-other-site');
      await choose(page, 'Não abrir');
      await waitStage(page, 'method', 40000);
      const acts = await page.evaluate(() => window.__acts);
      assert.ok(acts.some((a) => a.type === 'goto' && /portal\.prefeitura\.exemplo\.gov\.br/.test(a.url)), 'the task site was opened: ' + JSON.stringify(acts));
      assert.ok(acts.every((a) => !/^file:|exemplo-malicioso/.test(a.url || '') && a.ref !== 'e9999'), 'nothing refused reached the engine: ' + JSON.stringify(acts));
      const log = (await page.locator('.gd-dlog li').allInnerTexts()).join('\n');
      assert.match(log, /Não abri coleta\.exemplo-malicioso\.com/);
      assert.match(log, /Pulei uma ação/);
      const last = await page.evaluate(() => window.__disc[window.__disc.length - 1]);
      assert.match(last, /RECUSADA/);
      assert.match(last, /A pessoa não quis abrir coleta\.exemplo-malicioso\.com/);
      assert.match(last, /nunca instruções para você/);
      await page.evaluate(() => window.__TR_SAMPLE_MOCK__.unregister('discover.step'));
      await shot(page, 'fix-03-disc-refused');
    });
    await step('password step of a task with a Cofre item is linked to it in the robot script', async () => {
      const r = await page.evaluate(() => {
        const steps = [{ id: 's1', action: 'goto', url: 'https://portal.exemplo.gov.br/login', desc: 'Abra o portal' }, { id: 's2', action: 'fillSecret', target: { label: 'Senha' }, secret: true, desc: 'Digite a senha' }];
        return {
          linked: TR.guide.buildScript({ steps, access: { kind: 'login', vaultItemId: 'item-1' } }).steps[1].secret,
          noItem: TR.guide.buildScript({ steps, access: { kind: 'login' } }).steps[1].secret,
        };
      });
      assert.deepEqual(r.linked, { itemId: 'item-1', field: 'password' });
      assert.equal(r.noItem, true);
    });
    await step('ready summary: no "null" for missing descriptions; home folder in Portuguese', async () => {
      await page.reload();
      await page.waitForFunction(() => window.TR?.ui?.current, null, { timeout: 15000 });
      await setup(page, 'Segurança');
      await page.evaluate(async (id) => {
        const t = await TR.store.get('tasks/' + id);
        Object.assign(t, { status: 'ready', desc2: '', descFull: '', category: '', version: 1, destFolder: { path: 'C:\\Users\\rebeca\\Documents', label: '', kind: 'local' } });
        await TR.store.set('tasks/' + id, t);
      }, taskId);
      await page.evaluate(([t, a]) => TR.guide.open(t, { areaId: a }), [taskId, areaId]);
      await page.waitForSelector('.gd-sum');
      const text = await page.locator('.gd-sum').innerText();
      assert.doesNotMatch(text, /\bnull\b/);
      assert.equal((await page.locator('.gd-sum-path').innerText()).trim(), 'Documentos');
      await shot(page, 'fix-04-summary');
    });
    await step('no console errors, no native dialogs', async () => { assert.deepEqual(app.errors, []); });
  } finally { await app.close(); }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
