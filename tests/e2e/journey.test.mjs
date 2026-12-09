// Task REC — end-to-end journey: the whole product the way a real accounting office uses it. Owner: e2e.
//
//   node tests/e2e/journey.test.mjs [A|B]      (from the app folder; no argument = both parts)
//
// Output folder: $TR_E2E_OUT (default /tmp/tr-e2e) → task-rec.html (build), shots/*.png (one per milestone,
// deviceScaleFactor 1), files/ (spreadsheets used in the runs). Exit code 0 only when every step passed.
//
// A) DEMO MODE, plain Chromium (no window.claude → local store + demo desk; Claude answers from
//    tests/mocks/sample-mock.js, as in tests/guide/demo.test.mjs):
//    first-run setup (Horizonte Contabilidade, admin Rebeca) → Áreas → new area "Fiscal" → open it → sort menu →
//    Nova tarefa → Opção 1 recording (demo browser) → clean steps → destination folder → test with one client →
//    execution model in the right panel (exact notice) → POP → task ready → card with "Executar" on hover →
//    Executar for one client → Executar for 3 clients from a CSV → run history → rename (confirmation
//    "Tem certeza…") → Histórico "Rebeca … alterou…" → Versões: back to the original → Equipe: add Marcos (membro) →
//    Sair → Marcos signs in with the provisional password and creates his own → sees the task, does not see
//    Configurar cofre / Equipe / Configurações → Sair → Rebeca → Configurar cofre (demo) opens the conversation.
// B) REAL ENGINE via tests/harness.mjs (fixtures "Prefeitura" site, sample mock, headed recording under Xvfb):
//    Opção 1 recorded by driving the recorded browser through the engine's input path (like a person), destination
//    ~/Documents/Certidões with "CND {cnpj} {data}.pdf", test run with the captcha → "Já resolvi", task ready;
//    then Executar for one client and for a 2-row CSV batch, each with "Não sou um robô" solved on the live view;
//    the PDFs land in the destination folder with the file-name pattern.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serveDir, launchApp, buildApp } from '../harness.mjs';
import { openApp, setup as signIn, choose, send, waitStage, waitText } from '../guide/lib.mjs';
import { makeRunner, routeXlsx, waitDone, writeTmp } from '../run/lib.mjs';
import { modal, modalGone, until, choose as vaultChoose, waitText as vaultWaitText } from '../vault/lib.mjs';

const SELF = fileURLToPath(import.meta.url);
// The Opção 1 recording opens a headed browser (SPEC §5.4): re-run under Xvfb when there is no display.
if (!process.env.DISPLAY && !process.env.TR_NO_XVFB) {
  const has = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim();
  if (has) {
    const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', process.execPath, SELF, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, TR_NO_XVFB: '1' } });
    process.exit(r.status ?? 1);
  }
}

const OUT = path.resolve(process.env.TR_E2E_OUT || '/tmp/tr-e2e');
const SHOTS = path.join(OUT, 'shots');
const FILES = path.join(OUT, 'files');
const HTML = path.join(OUT, 'task-rec.html');
const ONLY = (process.argv[2] || '').toUpperCase();
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(SHOTS, { recursive: true, force: true }); // only our own screenshots folder
fs.mkdirSync(SHOTS, { recursive: true });

/* ------------------------------------------------------------------ step runner (pass/fail per step) */
const R = makeRunner(SHOTS);
let blockedBy = null; // inside a part, a failed step blocks the steps that depend on it
let failPage = null;
const fails = [];
function part(name, page) { blockedBy = null; failPage = page; console.log(`\n${name}`); }
/** Runs one journey step. `soft` steps (independent checks) do not block the next ones. */
async function step(name, fn, { soft = false } = {}) {
  if (blockedBy) {
    R.results.push(['SKIP', name, `not run: "${blockedBy}" failed before`]);
    console.log('  skip', name, `(blocked by “${blockedBy}”)`);
    return false;
  }
  const n = R.results.length;
  await R.step(name, fn);
  const r = R.results[n];
  if (r[0] === 'ok') return true;
  fails.push(`${name}: ${r[2]}`);
  if (failPage && !failPage.isClosed()) {
    try {
      const p = await R.shot(failPage, `FAIL-${String(n + 1).padStart(2, '0')}`, { wait: 100 });
      const where = await failPage.evaluate(() => ({ view: window.TR?.ui?.current?.name, stage: window.TR?.guide?.state?.()?.stage || null,
        text: (document.querySelector('.modal')?.innerText || document.querySelector('.gd-col')?.innerText || document.querySelector('#tr-view')?.innerText || '').slice(-400) }));
      console.log(`        view=${where.view} stage=${where.stage} shot=${p}\n        screen: ${where.text.replace(/\s*\n+\s*/g, ' | ')}`);
    } catch { /* page gone */ }
  }
  if (!soft) blockedBy = name;
  return false;
}
let shotN = 0;
const leaks = []; // programmer words that leaked into the screen ("null", "undefined", "NaN", "[object Object]")
/** Screenshot of a milestone (numbered) + a look at the visible text for leaked programmer words. */
async function shot(page, name, opts) {
  const file = `${String(++shotN).padStart(2, '0')}-${name}`;
  const p = await R.shot(page, file, opts);
  try {
    const bad = await page.evaluate(() => {
      // no word boundaries: a leaked null is often glued to the text before it ("3 clientes marcadosnull")
      const rx = /null|undefined|NaN|\[object Object\]/g;
      return [...new Set((document.body.innerText.match(rx) || []))].map((w) => {
        const t = document.body.innerText; const i = t.indexOf(w);
        return `${w} in “${t.slice(Math.max(0, i - 40), i + w.length + 10).replace(/\s+/g, ' ')}”`;
      });
    });
    for (const b of bad) leaks.push(`${file}.png: ${b}`);
  } catch { /* page navigating */ }
  return p;
}
function check(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const ignoreErr = (e) => /fonts\.(googleapis|gstatic)|ERR_FAILED|net::|cdnjs/.test(e);

/* ------------------------------------------------------------------ shared UI helpers */
const view = (page) => page.evaluate(() => window.TR?.ui?.current?.name || null);
const waitView = (page, name, timeout = 15000) => page.waitForFunction((n) => window.TR?.ui?.current?.name === n, name, { timeout });
const getTask = (page, id) => page.evaluate((x) => TR.data.tasks.get(x), id);
/** Clicks the button of the open modal (the last one) whose text matches. */
async function modalButton(page, rx) {
  const m = page.locator('.modal').last();
  await m.waitFor({ state: 'visible', timeout: 10000 });
  await m.locator('button', { hasText: rx }).last().click();
}
/** Opens the user menu in the header and returns the labels of its items. */
async function userMenu(page) {
  await page.locator('#tr-header .tr-user').click();
  const menu = page.locator('.menu').last();
  await menu.waitFor({ state: 'visible', timeout: 5000 });
  return (await menu.locator('.menu-item .lbl').allInnerTexts()).map(flat);
}
async function userMenuGo(page, label) {
  const labels = await userMenu(page);
  check(labels.includes(label), `user menu has “${label}” (items: ${labels.join(', ')})`);
  await page.locator('.menu .menu-item', { hasText: new RegExp(`^\\s*${label}\\s*$`) }).first().click();
}
/** The card of a task in Tarefas gravadas. */
const card = (page, title) => page.locator('.tk', { has: page.locator('h4', { hasText: title }) }).first();
async function logout(page) {
  await userMenuGo(page, 'Sair');
  await waitView(page, 'login');
}
async function login(page, user, pw) {
  await page.locator('#li-login').fill(user);
  await page.locator('#li-pw').fill(pw);
  await page.getByRole('button', { name: /^Entrar$/ }).click();
}

/* ======================================================================================================== A */
async function partA() {
  const html = buildApp(HTML);
  const server = await serveDir(OUT);
  const app = await openApp({ query: '', server });
  const { page, ctx } = app;
  await routeXlsx(ctx);
  part('A) Demo mode (plain Chromium, local store + demo desk)', page);
  const PW = 'senha-forte-123';
  const TITLE = 'Emitir CND municipal da prefeitura';
  const RENAMED = 'Emitir certidão negativa municipal';
  let areaId, taskId, today, marcosPw;

  await step('A1 first run: "Vamos começar" → Horizonte Contabilidade, admin Rebeca', async () => {
    await waitView(page, 'setup', 20000);
    check((await page.locator('.dt-auth-title').innerText()) === 'Vamos começar', 'setup title');
    await page.locator('#su-company').fill('Horizonte Contabilidade');
    await page.locator('#su-name').fill('Rebeca Souza');
    await page.locator('#su-login').fill('rebeca');
    await page.locator('#su-dept').fill('Contábil');
    await page.locator('#su-pw').fill(PW);
    await page.locator('#su-pw2').fill(PW);
    await shot(page, 'A-setup');
    await page.getByRole('button', { name: /Criar e entrar/ }).click();
    await waitView(page, 'areas');
    const me = await page.evaluate(() => TR.auth.current());
    eq(me.role, 'admin', 'first person is admin');
    eq(await page.evaluate(() => TR.desk.demo), true, 'demo desk (no desktop app)');
  });

  await step('A2 Áreas: header (company, Task REC logo, Rebeca), demo banner, Configurar cofre, empty grid', async () => {
    await page.waitForSelector('.areas .ar.add');
    const head = flat(await page.locator('#tr-header').innerText());
    check(/Horizonte Contabilidade/.test(head), 'company name in the header: ' + head);
    check(/Rebeca Souza/.test(head), 'user in the header');
    check(await page.locator('#tr-header .tr-brand svg').count() >= 1, 'Task REC logo');
    await page.waitForSelector('.ar-banner .banner', { timeout: 8000 });
    check(/Para gravar e executar tarefas, abra o Task REC instalado no computador/.test(await page.locator('.ar-banner').innerText()), 'demo banner text');
    check(await page.locator('.vault-slot button', { hasText: 'Configurar cofre' }).count() === 1, 'admin sees Configurar cofre');
    await shot(page, 'A-areas-empty');
  });

  await step('A3 Nova área "Fiscal" → square with icon, colour and task count', async () => {
    await page.locator('.page-head button[data-act=new]').click();
    const m = await modal(page, /Nova área/);
    await m.locator('input.input').first().fill('Fiscal');
    await shot(page, 'A-new-area');
    await m.locator('button', { hasText: 'Criar área' }).click();
    await modalGone(page);
    const sq = page.locator('.areas .ar[data-id]', { hasText: 'Fiscal' });
    await sq.waitFor({ timeout: 8000 });
    check(/Nenhuma tarefa ainda/.test(await sq.innerText()), 'task count line');
    check(await sq.locator('.aic').count() === 1, 'icon tile');
    areaId = await sq.getAttribute('data-id');
    await shot(page, 'A-area-created');
  });

  await step('A4 open "Fiscal" → Tarefas gravadas (crumb, tabs, empty state)', async () => {
    await page.locator('.areas .ar[data-id] button.open[aria-label="Abrir a área Fiscal"]').click();
    await waitView(page, 'tasks');
    await page.waitForSelector('.tk-list .empty, .tk-list [class*="empty"]', { timeout: 8000 });
    const txt = flat(await page.locator('#tr-view').innerText());
    check(/Áreas \/ Fiscal/.test(txt), 'crumb "Áreas / Fiscal": ' + txt.slice(0, 120));
    check(/Tarefas gravadas/.test(txt) && /Minhas tarefas/.test(txt) && /Arquivadas/.test(txt), 'title + tabs');
    check(/Nenhuma tarefa gravada nesta área ainda/.test(txt), 'empty state');
  });

  await step('A5 sort menu = Última atualização ✓ / Recém-criados / Alfabética / separator / Agrupar por tipo', async () => {
    await page.locator('.toolbar button[aria-label="Ordenar"]').click();
    const menu = page.locator('.menu').last();
    await menu.waitFor({ state: 'visible' });
    const kids = await menu.evaluate((m) => [...m.children].map((c) => (c.tagName === 'HR' ? '—' : `${c.querySelector('.lbl')?.textContent || ''}${c.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`)));
    eq(JSON.stringify(kids), JSON.stringify(['Última atualização ✓', 'Recém-criados', 'Alfabética', '—', 'Agrupar por tipo']), 'menu entries');
    await shot(page, 'A-sort-menu');
    await page.keyboard.press('Escape');
  });

  await step('A6 + Nova tarefa → guided recording page (no "+" in the composer, "Gravação: Opus 5.5 · médio")', async () => {
    await page.locator('.toolbar button', { hasText: 'Nova tarefa' }).click();
    await waitView(page, 'task');
    await page.waitForSelector('.gd-hero .gd-big');
    check(/Iniciar gravação de tarefa/.test(await page.locator('.gd-big').innerText()), 'big button text');
    eq(await page.locator('.composer .plus, .gd-composer .plus').count(), 0, '"+" in the composer');
    check(/Gravação: Opus 5\.5 · médio/.test(await page.locator('.gd-recnote').innerText()), 'recording model note');
    check(/Arquivos modelo[\s\S]*Pasta de destino[\s\S]*POP[\s\S]*Tutorial animado[\s\S]*Modelo de execução/.test(await page.locator('.pn').innerText()), 'right panel sections in order');
    const w = await page.locator('.pn').evaluate((e) => e.getBoundingClientRect().width);
    check(w >= 236 && w <= 244, 'right panel 240px wide: ' + w);
    await shot(page, 'A-new-task');
  });

  await step('A7 title (rule with acronyms) + objective restated with the site', async () => {
    await page.locator('.gd-big').click();
    await waitStage(page, 'title');
    await send(page, 'EMITIR CND MUNICIPAL DA PREFEITURA');
    await page.waitForSelector('.gd-namecard');
    eq(await page.locator('.gd-namecard .serif').last().textContent(), TITLE, 'normalised title');
    await choose(page, 'Sim, está certo');
    await waitStage(page, 'objective');
    taskId = await page.evaluate(() => TR.guide.state().taskId);
    check(taskId, 'draft created');
    await send(page, 'serve para emitir a certidão negativa de débitos de cada cliente no site portal.prefeitura.exemplo.gov.br');
    await waitStage(page, 'objective.ok');
    await waitText(page, /Deixa eu ver se entendi/);
    await shot(page, 'A-objective');
    await choose(page, 'Isso mesmo');
    await waitStage(page, 'method');
    await page.waitForSelector('.gd-opts');
    await shot(page, 'A-two-options');
  });

  await step('A8 Opção 1 "Gravar tarefa": demo browser, steps appear live, recording ends', async () => {
    await choose(page, /^\s*Gravar tarefa\s*$/);
    await page.waitForSelector('.gd-live .dk-live');
    await page.waitForFunction(() => !!TR.guide.state()?.session, null, { timeout: 15000 });
    const sid = await page.evaluate(() => TR.guide.state().session);
    await page.evaluate((id) => TR.desk.sim.autoplay(id), sid); // the demo "person" does the task once
    await page.waitForFunction(() => document.querySelectorAll('.gd-rl-list li').length >= 1 || TR.guide.state().stage === 'steps', null, { timeout: 30000, polling: 50 });
    const live = await page.evaluate(() => ({ stage: TR.guide.state().stage, n: document.querySelectorAll('.gd-rl-list li').length }));
    await shot(page, 'A-recording-live', { wait: 0 }); // the demo person is fast: shoot at once
    check(live.stage !== 'steps', 'steps should appear live while recording (the recording ended before any step was shown)');
    await waitStage(page, 'steps', 45000);
  });

  await step('A9 clean steps: numbered, CNPJ is "data that changes", captcha is a step for the person → Sim, está correto', async () => {
    await page.waitForSelector('.gd-k-steps .gd-steps li');
    const last = page.locator('.gd-k-steps').last();
    check(await last.locator('.gd-steps li').count() >= 5, 'at least 5 steps');
    check(await last.locator('.gd-tag.var').count() >= 1, '"dado que muda" chip');
    const t = await getTask(page, taskId);
    eq(t.vars?.[0]?.name, 'cnpj', 'variable');
    await shot(page, 'A-clean-steps');
    await choose(page, 'Sim, está correto');
  });

  await step('A10 destination folder: Sim → folder picker (Documentos) → file name pattern', async () => {
    await waitStage(page, 'dest');
    await choose(page, 'Sim');
    await page.waitForSelector('.gd-dest');
    await page.locator('.gd-dest button', { hasText: 'Escolher pasta' }).click();
    const m = await modal(page, /Onde salvar o resultado/);
    await m.locator('.dk-pk-place', { hasText: 'Documentos' }).first().click().catch(() => {});
    await page.waitForTimeout(400);
    await shot(page, 'A-folder-picker');
    await m.locator('button', { hasText: 'Escolher esta pasta' }).click();
    await page.waitForSelector('.gd-dpath:not(.gd-none)');
    await page.locator('.gd-dname input').fill('CND {cnpj} {data}.pdf');
    await shot(page, 'A-destination');
    await page.locator('.gd-dest .btn-primary').click();
    await waitStage(page, 'templates');
    const t = await getTask(page, taskId);
    check(t.destFolder?.path, 'destFolder saved');
    eq(t.fileNamePattern, 'CND {{cnpj}} {{data}}.pdf', 'file name pattern');
    check(/Documentos|Documents/.test(await page.locator('.pn [data-section="dest"]').innerText()), 'panel shows the folder');
  });

  await step('A11 no template file → summary "Deixa eu ver se entendi" → test form', async () => {
    await choose(page, 'Não usa');
    await waitStage(page, 'summary');
    await choose(page, 'Isso mesmo');
    await waitStage(page, 'test');
    await page.waitForSelector('.gd-testform input');
    await shot(page, 'A-test-form');
  });

  await step('A12 test with one client: live view, "Sua vez" captcha → Já resolvi → file named by the pattern', async () => {
    await page.locator('.gd-testform input').first().fill('11.222.333/0001-81');
    await page.locator('.gd-gotest').click();
    await page.waitForSelector('.gd-live .dk-live');
    await page.waitForSelector('.gd-k-need', { timeout: 40000 });
    await page.waitForTimeout(400);
    await shot(page, 'A-test-need');
    await choose(page, 'Já resolvi, pode continuar');
    await waitStage(page, 'result', 45000);
    await page.waitForSelector('.gd-result.ok');
    today = await page.evaluate(() => TR.exec.builtins().data);
    const outs = await page.locator('.gd-outs li').allInnerTexts();
    check(outs.some((o) => o.includes(`CND 11.222.333-0001-81 ${today}.pdf`)), 'output named by the pattern: ' + outs.join(' | '));
    await shot(page, 'A-test-result');
  });

  await step('A13 Está certo → execution model recommended, shown at the bottom of the panel with the exact notice', async () => {
    await choose(page, 'Está certo');
    await page.waitForFunction(() => document.querySelector('.pn-exec .notebox'), null, { timeout: 40000 });
    const note = flat(await page.locator('.pn-exec .notebox').innerText());
    eq(note, 'Escolhido pela IA para rodar esta tarefa com confiança, rapidez e economia. Não diminua. Só aumente se a tarefa falhar.', 'notice text');
    check(/^Escolhido pela IA$/.test(await page.locator('.pn-exec .notebox b').innerText()), '"Escolhido pela IA" in bold');
    const t = await getTask(page, taskId);
    check(t.exec && t.exec.model && t.exec.reason, 'exec saved: ' + JSON.stringify(t.exec));
    const sel = await page.locator('.pn-exec select').evaluateAll((ss) => ss.map((s) => s.value));
    eq(JSON.stringify(sel), JSON.stringify([t.exec.model, t.exec.effort]), 'panel selects show the recommendation');
    const order = await page.locator('.pn .pn-card').evaluateAll((cs) => cs.map((c) => c.dataset.section));
    eq(order[order.length - 1], 'exec', '"Modelo de execução" is the last box of the panel');
    await page.locator('.pn-exec').scrollIntoViewIfNeeded();
    await shot(page, 'A-exec-model', { wait: 300 });
  });

  await step('A13b the whole "Modelo de execução" box (with the notice) can be scrolled into view at 1280×800', async () => {
    const r = await page.evaluate(() => {
      const box = document.querySelector('.pn-exec');
      box.scrollIntoView({ block: 'end' });
      const b = box.getBoundingClientRect(); const n = box.querySelector('.notebox').getBoundingClientRect();
      return { boxBottom: Math.round(b.bottom), noteBottom: Math.round(n.bottom), vh: innerHeight };
    });
    await page.waitForTimeout(150);
    await shot(page, 'A-exec-model-end', { wait: 0 });
    check(r.noteBottom <= r.vh && r.boxBottom <= r.vh,
      `the box ends at y=${r.boxBottom} (notice at y=${r.noteBottom}) but the window is ${r.vh} px high: the end of the panel cannot be scrolled into view`);
  }, { soft: true });

  await step('A14 POP created ("Criando POP" → "POP criado") and the task is ready ("Pronto!")', async () => {
    await waitText(page, /Pronto! A tarefa/, 60000);
    const t = await getTask(page, taskId);
    eq(t.status, 'ready', 'task status');
    eq(t.version, 1, 'version 1 = original');
    eq(t.pop?.status, 'ready', 'POP status');
    await waitText(page, /POP criado/);
    check(/POP/.test(await page.locator('.pn [data-section="pop"]').innerText()), 'POP in the panel');
    check(t.desc2 && t.category, 'card description and category');
    await shot(page, 'A-task-ready');
  });

  await step('A15 back to the list: the card shows; "Executar" appears on hover', async () => {
    await choose(page, 'Voltar para as tarefas');
    await waitView(page, 'tasks');
    const c = card(page, TITLE);
    await c.waitFor({ timeout: 10000 });
    check(!(await c.locator('button.run').isVisible()), '"Executar" hidden before hover');
    check(/Atualizada/.test(await c.innerText()), '"Atualizada há…" line');
    await c.hover();
    await c.locator('button.run', { hasText: 'Executar' }).waitFor({ state: 'visible', timeout: 3000 });
    await shot(page, 'A-card-hover');
  });

  await step('A16 Executar → "Para um cliente" → captcha → Já resolvi → summary with the PDF', async () => {
    const c = card(page, TITLE);
    await c.hover();
    await c.locator('button.run').click();
    const dlg = page.locator('.rn-modal');
    await dlg.waitFor({ state: 'visible', timeout: 8000 });
    check(/Para um cliente/.test(await dlg.innerText()) && /Para vários clientes/.test(await dlg.innerText()), 'two modes');
    check(/Salvar em/.test(await dlg.innerText()), 'destination shown');
    const inp = dlg.locator('input[data-var="cnpj"]');
    await inp.fill('11222333000181');
    await inp.press('Tab');
    eq(await inp.inputValue(), '11.222.333/0001-81', 'CNPJ reformatted');
    await shot(page, 'A-execute-one');
    await dlg.locator('button', { hasText: 'Executar agora' }).click();
    await page.waitForSelector('.rn-view.rn-single', { timeout: 8000 });
    const ok = page.locator('.rn-lv:not([hidden]) .dk-lv-ok');
    await ok.waitFor({ state: 'visible', timeout: 30000 });
    // the header state follows the live view's "Sua vez" a moment later
    await page.waitForFunction(() => /Precisa de você/.test(document.querySelector('.rn-state')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
    check(/Precisa de você/.test(await page.locator('.rn-state').innerText()), 'state "Precisa de você"');
    await shot(page, 'A-run-one-need');
    await ok.click();
    await waitDone(page);
    const sum = await page.locator('.rn-sum').innerText();
    check(/Pronto! A tarefa foi executada/.test(sum), 'summary: ' + flat(sum).slice(0, 200));
    check(sum.includes(`CND 11.222.333-0001-81 ${today}`), 'file named by the pattern in the summary');
    await shot(page, 'A-run-one-done');
  });

  const csv = 'Razão social;CNPJ\r\nPadaria Pão Quente Ltda;11.222.333/0001-81\r\nMercado Bom Preço;11444777000161\r\n"Farmácia Saúde; Filial";45.723.174/0001-10\r\n';
  const csvPath = writeTmp(FILES, 'clientes-fiscal.csv', '﻿' + csv);
  await step('A17 Nova execução → "Para vários clientes" from a CSV (3 clients) → all concluded', async () => {
    await page.locator('.rn-sum button', { hasText: 'Nova execução' }).click();
    const dlg = page.locator('.rn-modal');
    await dlg.waitFor({ state: 'visible' });
    await dlg.locator('.rn-mode[data-mode="batch"]').click();
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), dlg.locator('.rn-drop button').click()]);
    await fc.setFiles(csvPath);
    await page.waitForSelector('.rn-table tbody tr');
    const txt = await dlg.innerText();
    check(/3 clientes marcados/.test(txt), '3 clients checked: ' + flat(txt).slice(-200));
    check(/achei sozinho/.test(txt), 'CNPJ column matched automatically');
    await shot(page, 'A-execute-batch');
    await dlg.locator('button', { hasText: 'Executar agora' }).click();
    await page.waitForSelector('.rn-view.rn-batchv', { timeout: 8000 });
    let shotNeed = false;
    for (let guard = 0; guard < 40; guard++) {
      const st = await page.evaluate(() => { const b = TR.run.current(); return b ? { state: b.state, need: b.rows.filter((r) => r.status === 'need').length } : { state: 'gone' }; });
      if (st.state !== 'running') break;
      if (!st.need) { await page.waitForTimeout(400); continue; }
      if (!shotNeed) { await shot(page, 'A-batch-running'); shotNeed = true; }
      const resolve = page.locator('.rn-resolve').first();
      // the app may focus that client by itself in the meantime (and then the button goes away): do not insist
      if (await resolve.isVisible().catch(() => false)) { await resolve.click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(300); }
      const ok = page.locator('.rn-lv:not([hidden]) .dk-lv-ok');
      if (await ok.isVisible().catch(() => false)) await ok.click();
      await page.waitForTimeout(400);
    }
    await waitDone(page, 60000);
    const sum = await page.locator('.rn-sum').innerText();
    check(/Os 3 clientes foram concluídos/.test(sum), 'summary: ' + flat(sum).slice(0, 200));
    const r = await page.evaluate(async () => { const b = TR.run.current(); return Promise.all(b.rows.map((x) => TR.desk.fs.exists(x.outputs[0]?.path || '-'))); });
    check(r.length === 3 && r.every(Boolean), 'three files in the (demo) folder');
    await shot(page, 'A-batch-done');
  });

  await step('A18 run history: "Execuções anteriores" lists the single run and the batch', async () => {
    await page.locator('.rn-sum button', { hasText: 'Execuções anteriores' }).click();
    const h = page.locator('.rn-hist-modal');
    await h.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelectorAll('.rn-hist-modal .rn-hhead').length >= 2, null, { timeout: 8000 });
    eq(await h.locator('.rn-hhead').count(), 2, 'two runs');
    await h.locator('.rn-hhead').first().click();
    await page.waitForTimeout(300);
    check(/Rebeca/.test(await h.innerText()), 'who ran it');
    await shot(page, 'A-run-history');
    const histText = await h.innerText();
    await h.locator('button', { hasText: 'Fechar' }).click();
    const runs = await page.evaluate((id) => TR.data.runs.list(id), taskId);
    // this journey runs in demo mode: a simulation stays in this window (marked "Simulação") and never goes to the
    // office's shared history; older builds stored it like a real run
    const sims = await page.evaluate((id) => (TR.run.demoRuns ? TR.run.demoRuns(id).length : null), taskId);
    if (sims === null) eq(runs.length, 2, 'runs stored');
    else {
      eq(sims, 2, 'two simulations kept in this window');
      eq(runs.length, 0, 'simulations not stored in the shared history');
      check(/Simulação/.test(histText), 'marked as "Simulação"');
    }
  });

  await step('A19 change the task (⋯ → Renomear) → "Tem certeza que quer alterar esta tarefa?" → new version', async () => {
    await page.evaluate((a) => TR.ui.go('tasks', { areaId: a }), areaId);
    await waitView(page, 'tasks');
    const c = card(page, TITLE);
    await c.waitFor();
    await c.hover();
    await c.locator('.morebtn').click();
    await page.locator('.menu .menu-item', { hasText: 'Renomear' }).click();
    const p = await modal(page, /Renomear tarefa/);
    await p.locator('input').fill('emitir certidão negativa municipal');
    await p.locator('button', { hasText: 'Salvar nome' }).click();
    const conf = await modal(page, /Tem certeza que quer alterar esta tarefa\?/);
    check(/Renomeou|renomear|nome/i.test(await conf.innerText()), 'one-line summary of the change: ' + flat(await conf.innerText()));
    await shot(page, 'A-confirm-change');
    await conf.locator('.btn-primary').click();
    await card(page, RENAMED).waitFor({ timeout: 8000 });
    const t = await getTask(page, taskId);
    eq(t.title, RENAMED, 'title');
    eq(t.version, 2, 'version 2');
    await shot(page, 'A-renamed');
  });

  await step('A20 Histórico (user menu) shows "Rebeca … alterou a tarefa …"', async () => {
    await userMenuGo(page, 'Histórico');
    await waitView(page, 'history');
    await page.waitForSelector('.dt-hline');
    const txt = flat(await page.locator('#tr-view').innerText());
    await shot(page, 'A-history');
    const line = flat(await page.locator('.dt-hline', { hasText: 'alterou a tarefa' }).first().innerText());
    check(/Rebeca( Souza)? alterou a tarefa .*Renomeou .*“Emitir certidão negativa municipal”/.test(line), 'history line: ' + line);
    check(/Rebeca( Souza)? criou a tarefa/.test(txt), '"criou a tarefa" line');
  }, { soft: true });

  await step('A21 Versões → "Voltar à versão original" (confirmation) → original title back, as a new version', async () => {
    const line = page.locator('.dt-hline', { hasText: 'alterou a tarefa' }).first();
    await line.locator('button', { hasText: 'Versões' }).click();
    const m = await modal(page, /Versões de/);
    await page.waitForSelector('.dt-vrow');
    await shot(page, 'A-versions');
    await m.locator('button.dt-orig', { hasText: 'Voltar à versão original' }).click();
    const conf = await modal(page, /Tem certeza que quer alterar esta tarefa\?/);
    check(/versão original/.test(await conf.innerText()), 'confirmation names the original');
    await conf.locator('button', { hasText: 'Sim, voltar à original' }).click();
    await until(page, (id) => TR.data.tasks.get(id).then((t) => t.version === 3), taskId, { what: 'version 3' });
    const t = await getTask(page, taskId);
    eq(t.title, TITLE, 'title back to the original');
    await page.waitForFunction(() => document.querySelectorAll('.dt-vrow').length === 3, null, { timeout: 5000 });
    await shot(page, 'A-versions-reverted');
    await page.locator('.modal').last().locator('button', { hasText: 'Fechar' }).click();
    await modalGone(page);
  });

  await step('A22 Equipe → Adicionar pessoa "Marcos" (Membro) → provisional password shown once', async () => {
    await userMenuGo(page, 'Equipe');
    await waitView(page, 'team');
    await page.locator('.page-head button', { hasText: 'Adicionar pessoa' }).click();
    const m = await modal(page, /Adicionar pessoa/);
    await m.locator('input[placeholder="Ex.: Paulo Lima"]').fill('Marcos Oliveira');
    eq(await m.locator('input[placeholder="Ex.: paulo"]').inputValue(), 'marcos', 'login suggested from the name');
    await m.locator('input[placeholder="Ex.: Fiscal"]').fill('Fiscal');
    check(await m.locator('input[name="dt-role"][value="member"]').isChecked(), 'Membro is the default role');
    await shot(page, 'A-team-add');
    await m.locator('button', { hasText: /^\s*Adicionar\s*$/ }).click();
    const cred = await modal(page, /já pode entrar/);
    const vals = await cred.locator('.dt-cred b.mono').allInnerTexts();
    eq(vals[0], 'marcos', 'user');
    marcosPw = vals[1];
    check(marcosPw && marcosPw.length >= 8, 'provisional password');
    await shot(page, 'A-team-credentials');
    await cred.locator('button', { hasText: 'Pronto' }).click();
    await modalGone(page);
    await page.locator('.dt-member', { hasText: 'Marcos Oliveira' }).waitFor();
    check(/Membro/.test(await page.locator('.dt-member', { hasText: 'Marcos Oliveira' }).innerText()), 'role chip Membro');
    eq(await page.locator('input').evaluateAll((is, pw) => is.filter((i) => i.value === pw).length, marcosPw), 0, 'provisional password not left in any input');
    await shot(page, 'A-team');
  });

  await step('A23 Sair → login screen', async () => {
    await logout(page);
    await page.waitForSelector('#li-login');
    await shot(page, 'A-login');
  });

  await step('A24 Marcos signs in with the provisional password → creates his own password → Áreas', async () => {
    await login(page, 'marcos', marcosPw);
    await page.waitForSelector('#fa-pw');
    check(/Olá, Marcos!/.test(await page.locator('.dt-auth-title').innerText()), 'greeting');
    await page.locator('#fa-pw').fill('marcos-senha-2026');
    await page.locator('#fa-pw2').fill('marcos-senha-2026');
    await shot(page, 'A-first-access');
    await page.getByRole('button', { name: /Salvar e entrar/ }).click();
    await waitView(page, 'areas');
    eq((await page.evaluate(() => TR.auth.current())).login, 'marcos', 'signed in as Marcos');
  });

  await step('A25 Marcos sees the task, and does NOT see Configurar cofre / Equipe / Configurações', async () => {
    await page.waitForSelector('.areas .ar[data-id]');
    await page.waitForTimeout(500);
    eq(await page.locator('.vault-slot button', { hasText: 'Configurar cofre' }).count(), 0, '"Configurar cofre" on the home screen');
    const items = await userMenu(page);
    for (const no of ['Equipe', 'Configurar cofre', 'Configurações']) check(!items.includes(no), `user menu must not have “${no}” (items: ${items.join(', ')})`);
    check(items.includes('Histórico') && items.includes('Sair'), 'Histórico and Sair: ' + items.join(', '));
    await shot(page, 'A-marcos-menu');
    await page.keyboard.press('Escape');
    await page.locator('.areas .ar[data-id] button.open[aria-label="Abrir a área Fiscal"]').click();
    await waitView(page, 'tasks');
    const c = card(page, TITLE);
    await c.waitFor({ timeout: 8000 });
    await c.hover();
    await c.locator('button.run').waitFor({ state: 'visible' });
    await shot(page, 'A-marcos-tasks');
  });

  await step('A26 Sair → Rebeca again → "Configurar cofre" (demo) opens the guided conversation', async () => {
    await logout(page);
    await signIn(page, 'Fiscal'); // tests/guide/lib.mjs: logs in as rebeca / senha-forte-123
    eq((await page.evaluate(() => TR.auth.current())).login, 'rebeca', 'signed in as Rebeca');
    const b = page.locator('.vault-slot button', { hasText: 'Configurar cofre' });
    await b.waitFor({ timeout: 8000 });
    await b.click();
    await waitView(page, 'vault');
    await page.waitForSelector('.vt-hero', { timeout: 10000 });
    check(/Demonstração: nada é enviado ao Bitwarden/.test(await page.locator('.vt-col').innerText()), 'demo line');
    await shot(page, 'A-vault-intro');
    await vaultChoose(page, 'Começar');
    await vaultWaitText(page, /Por que é seguro/);
    const t = await page.locator('.vt-col').innerText();
    check(/AES-256/.test(t) && /nunca vê/i.test(t), 'explains why it is safe (AES-256, the AI never sees the passwords)');
    await shot(page, 'A-vault-conversation');
  });

  await step('A27 no "null" / "undefined" / "NaN" / "[object Object]" on any screen', async () => {
    const mine = leaks.filter((l) => /^\d+-A-/.test(l));
    check(!mine.length, 'leaked words on screen:\n          ' + mine.join('\n          '));
  }, { soft: true });

  await step('A28 no console errors, no native dialogs', async () => {
    const errs = app.errors.filter((e) => !ignoreErr(e));
    check(!errs.length, errs.slice(0, 5).join('\n'));
  }, { soft: true });

  await app.close();
  await server.close();
}

/* ======================================================================================================== B */
async function partB() {
  const html = buildApp(path.join(OUT, 'task-rec-engine.html'));
  const engineLog = [];
  const app = await launchApp({ html, engineLog: (d) => engineLog.push(String(d)) });
  const { page, home } = app;
  const base = app.fixturesUrl;
  const errors = app.consoleErrors;
  page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  await routeXlsx(page);
  part('B) Real engine (tests/harness.mjs, fixtures Prefeitura site)', page);
  const PW = 'senha-de-teste-123';
  const DEST = path.join(home, 'Documents', 'Certidões');
  let areaId, taskId, title, today;

  const engCall = (cmd, args) => page.evaluate(([c, a]) => TR.desk.engine.call(c, a), [cmd, args]);
  /** Clicks an element of a browser session through the engine's input path (what a person's click does). */
  async function personClick(sessionId, pred, what) {
    const pt = await page.evaluate(async ([sid, src]) => {
      const fn = new Function('e', 'return (' + src + ')(e)');
      for (let i = 0; i < 30; i++) {
        const snap = await TR.desk.engine.call('page.snapshot', { sessionId: sid });
        const e = snap.elements.find((x) => fn(x));
        if (e) return { x: Math.round(e.x + e.w / 2), y: Math.round(e.y + e.h / 2) };
        await new Promise((r) => setTimeout(r, 200));
      }
      return null;
    }, [sessionId, pred.toString()]);
    check(pt, 'on the page: ' + what);
    await engCall('input.click', { sessionId, ...pt });
    await page.waitForTimeout(450);
  }
  async function waitUrl(sessionId, re, timeout = 15000) {
    const end = Date.now() + timeout; let last = '';
    while (Date.now() < end) { last = (await engCall('page.snapshot', { sessionId })).url; if (re.test(last)) return last; await page.waitForTimeout(150); }
    throw new Error(`url ${last} does not match ${re}`);
  }
  /** Run view: clicks a page point (page coords of the 1280×800 session) on the live view canvas. */
  async function clickLive(pt) {
    const canvas = page.locator('.rn-lv:not([hidden]) canvas.dk-lv-canvas');
    const r = await canvas.boundingBox();
    const ratio = 1280 / 800;
    let dw = r.width, dh = r.height, ox = 0, oy = 0;
    if (r.width / r.height > ratio) { dw = r.height * ratio; ox = (r.width - dw) / 2; } else { dh = r.width / ratio; oy = (r.height - dh) / 2; }
    await page.mouse.click(r.x + ox + (pt.x / 1280) * dw, r.y + oy + (pt.y / 800) * dh);
  }
  async function boxOfFocused(pred) {
    return page.evaluate(async (src) => {
      const b = TR.run.current();
      const r = b.focused || b.rows.find((x) => x.job && !x.job.finished);
      const snap = await TR.desk.engine.call('page.snapshot', { sessionId: r.job.sessionId });
      const fn = new Function('e', 'return (' + src + ')(e)');
      const e = snap.elements.find((x) => fn(x));
      return e ? { x: Math.round(e.x + e.w / 2), y: Math.round(e.y + e.h / 2) } : null;
    }, pred.toString());
  }
  /** The person ticks "Não sou um robô" on the live view and presses "Já resolvi". */
  async function solveCaptchaOnLiveView(shotName) {
    const ok = page.locator('.rn-lv:not([hidden]) .dk-lv-ok');
    await ok.waitFor({ state: 'visible', timeout: 60000 });
    await page.locator('.rn-lv:not([hidden]) .dk-has-frame, .rn-lv:not([hidden]).dk-has-frame').first().waitFor({ timeout: 15000 }).catch(() => {});
    if (shotName) await shot(page, shotName, { wait: 600 });
    const pt = await boxOfFocused((e) => e.role === 'checkbox' && /robô/.test(e.name));
    check(pt, '"Não sou um robô" on the page');
    await clickLive(pt);
    await page.waitForTimeout(900);
    await ok.click();
  }

  await step('B1 real desk (not demo): first run, admin, area Fiscal, Nova tarefa', async () => {
    await page.waitForFunction(() => window.TR && TR.guide && TR.auth && TR.desk && TR.run, null, { timeout: 20000 });
    const ready = await page.evaluate(() => TR.desk.ready);
    eq(ready.available, true, 'desktop available'); eq(ready.demo, false, 'not demo');
    await waitView(page, 'setup', 20000);
    await page.locator('#su-company').fill('Horizonte Contabilidade');
    await page.locator('#su-name').fill('Rebeca Souza');
    await page.locator('#su-login').fill('rebeca');
    await page.locator('#su-dept').fill('Fiscal');
    await page.locator('#su-pw').fill(PW);
    await page.locator('#su-pw2').fill(PW);
    await page.getByRole('button', { name: /Criar e entrar/ }).click();
    await waitView(page, 'areas');
    areaId = await page.evaluate(async () => (await TR.data.areas.create({ name: 'Fiscal', icon: 'receipt', color: '#86b9ea' })).id);
    await page.evaluate((a) => TR.ui.go('tasks', { areaId: a }), areaId);
    await waitView(page, 'tasks');
    await page.locator('.toolbar button', { hasText: 'Nova tarefa' }).click();
    await page.waitForSelector('.gd-hero');
  });

  await step('B2 title + objective with the Prefeitura site address', async () => {
    await send(page, 'emitir CND da prefeitura');
    await choose(page, 'Sim, está certo');
    await waitStage(page, 'objective');
    taskId = await page.evaluate(() => TR.guide.state().taskId);
    await send(page, `Emitir a certidão negativa de débitos de cada cliente no site ${base}/index.html`);
    await waitStage(page, 'objective.ok');
    await choose(page, 'Isso mesmo');
    await waitStage(page, 'method');
    eq((await getTask(page, taskId)).startUrl, `${base}/index.html`, 'start URL');
  });

  let recSession = null;
  await step('B3 Opção 1: a real browser opens; the person does the task once; steps appear live', async () => {
    await choose(page, /^\s*Gravar tarefa\s*$/);
    await page.waitForFunction(() => TR.guide.state()?.proc === 'record' && !!TR.guide.state().session, null, { timeout: 40000 });
    recSession = await page.evaluate(() => TR.guide.state().session);
    await page.waitForSelector('.gd-k-rec-live');
    await waitUrl(recSession, /index\.html/);
    await page.waitForTimeout(800);
    await personClick(recSession, (e) => e.role === 'link' && /^Certidões/.test(e.name), 'Certidões');
    await waitUrl(recSession, /certidoes\.html/);
    await personClick(recSession, (e) => e.role === 'link' && /^Certidão negativa/.test(e.name), 'Certidão negativa');
    await waitUrl(recSession, /certidao-negativa\.html/);
    await personClick(recSession, (e) => e.label === 'CNPJ', 'CNPJ');
    await engCall('input.type', { sessionId: recSession, text: '11222333000181' });
    await personClick(recSession, (e) => e.label === 'Finalidade', 'Finalidade');
    await engCall('input.key', { sessionId: recSession, key: 'ArrowDown' });
    await engCall('input.key', { sessionId: recSession, key: 'Enter' });
    await personClick(recSession, (e) => e.type === 'checkbox', 'Não sou um robô');
    await page.waitForTimeout(700);
    await personClick(recSession, (e) => e.role === 'button' && e.name === 'Emitir certidão', 'Emitir certidão');
    await waitUrl(recSession, /resultado\.html/);
    await personClick(recSession, (e) => /Baixar certidão/.test(e.name), 'Baixar certidão');
    await page.waitForFunction(() => document.querySelectorAll('.gd-rl-list li').length >= 5, null, { timeout: 20000 });
    await shot(page, 'B-recording');
  });

  await step('B4 Concluir gravação → clean steps (CNPJ variable, captcha for the person, download)', async () => {
    await page.locator('.gd-col button', { hasText: 'Concluir gravação' }).last().click();
    await waitStage(page, 'steps', 60000);
    const t = await getTask(page, taskId);
    check(t.steps.some((s) => s.action === 'fill' && s.value === '{{cnpj}}'), 'fill with {{cnpj}}');
    check(t.steps.some((s) => s.action === 'human'), 'captcha → step for the person');
    check(t.steps.some((s) => s.action === 'download'), 'download step');
    eq(await page.evaluate(() => TR.guide.state().session), null, 'recording browser closed');
    await shot(page, 'B-clean-steps');
    await choose(page, 'Sim, está correto');
  });

  await step('B5 destination: picker on the real disk → Documentos › Certidões, name "CND {cnpj} {data}.pdf"', async () => {
    fs.mkdirSync(DEST, { recursive: true }); // the office's existing folder
    await waitStage(page, 'dest');
    await choose(page, 'Sim');
    await page.waitForSelector('.gd-dest');
    await page.locator('.gd-dest button', { hasText: 'Escolher pasta' }).click();
    const m = await modal(page, /Onde salvar o resultado/);
    const row = m.locator('.dk-pk-row.dir', { hasText: 'Certidões' });
    await row.waitFor({ timeout: 10000 });
    await row.click();
    await m.locator('.dk-pk-crumb.on', { hasText: 'Certidões' }).waitFor({ timeout: 5000 });
    await shot(page, 'B-folder-picker');
    await m.locator('button', { hasText: 'Escolher esta pasta' }).click();
    await page.waitForSelector('.gd-dpath:not(.gd-none)');
    await page.locator('.gd-dname input').fill('CND {cnpj} {data}.pdf');
    await page.locator('.gd-dest .btn-primary').click();
    await waitStage(page, 'templates');
    const t = await getTask(page, taskId);
    eq(t.destFolder?.path, DEST, 'destination folder');
    eq(t.fileNamePattern, 'CND {{cnpj}} {{data}}.pdf', 'file name pattern');
    await choose(page, 'Não usa');
    await waitStage(page, 'summary');
    await choose(page, 'Isso mesmo');
    await waitStage(page, 'test');
  });

  await step('B6 test on the real engine: "Não sou um robô" → Já resolvi → PDF in Documentos › Certidões', async () => {
    today = await page.evaluate(() => TR.exec.builtins().data);
    await page.locator('.gd-testform input').first().fill('11.222.333/0001-81');
    await page.locator('.gd-gotest').click();
    await page.waitForSelector('.gd-k-need', { timeout: 60000 });
    await page.waitForSelector('.gd-live .dk-live.dk-need-on', { timeout: 10000 });
    await shot(page, 'B-test-need', { wait: 600 });
    const sid = await page.evaluate(() => [...(TR.exec.active || [])][0]?.sessionId || null);
    check(sid, 'running job session');
    await personClick(sid, (e) => e.role === 'checkbox' && /robô/.test(e.name), 'Não sou um robô');
    await page.waitForTimeout(900);
    await choose(page, 'Já resolvi, pode continuar');
    await waitStage(page, 'result', 90000);
    await page.waitForSelector('.gd-result.ok', { timeout: 5000 });
    const f = path.join(DEST, `CND 11.222.333-0001-81 ${today}.pdf`);
    check(fs.existsSync(f), `PDF ${f} (folder has: ${fs.readdirSync(DEST).join(', ')})`);
    eq(fs.readFileSync(f).subarray(0, 5).toString(), '%PDF-', 'a real PDF');
    await shot(page, 'B-test-result');
  });

  await step('B7 Está certo → execution model + notice, POP (also saved as PDF), task ready', async () => {
    await choose(page, 'Está certo');
    await waitText(page, /Pronto! A tarefa/, 120000);
    const t = await getTask(page, taskId);
    title = t.title;
    eq(t.status, 'ready', 'status');
    check(t.exec?.model && t.exec?.reason, 'exec model');
    eq(flat(await page.locator('.pn-exec .notebox').innerText()), 'Escolhido pela IA para rodar esta tarefa com confiança, rapidez e economia. Não diminua. Só aumente se a tarefa falhar.', 'notice');
    eq(t.pop?.status, 'ready', 'POP ready');
    const pops = fs.readdirSync(DEST).filter((n) => /^POP - .*\.pdf$/.test(n));
    check(pops.length === 1, 'POP PDF in the destination folder (SPEC §9 "POP - <título>.pdf"): ' + fs.readdirSync(DEST).join(', '));
    await shot(page, 'B-task-ready');
  }, { soft: false });

  await step('B8 Executar for one client from the card → captcha on the live view → PDF named by the pattern', async () => {
    await choose(page, 'Voltar para as tarefas');
    await waitView(page, 'tasks');
    const c = card(page, title);
    await c.waitFor({ timeout: 10000 });
    await c.hover();
    await c.locator('button.run').click();
    const dlg = page.locator('.rn-modal');
    await dlg.waitFor({ state: 'visible' });
    check(/Certidões/.test(await dlg.innerText()), 'dialog shows the destination folder');
    await dlg.locator('input[data-var="cnpj"]').fill('33000167000101');
    await dlg.locator('button', { hasText: 'Executar agora' }).click();
    await page.waitForSelector('.rn-view.rn-single');
    await solveCaptchaOnLiveView('B-run-one-need');
    await waitDone(page, 90000);
    await shot(page, 'B-run-one-done');
    check(/Pronto! A tarefa foi executada/.test(await page.locator('.rn-sum').innerText()), 'summary');
    const f = path.join(DEST, `CND 33.000.167-0001-01 ${today}.pdf`);
    check(fs.existsSync(f), `PDF ${f} (folder has: ${fs.readdirSync(DEST).join(', ')})`);
    eq(fs.readFileSync(f).subarray(0, 5).toString(), '%PDF-', 'a real PDF');
  });

  const csvPath = writeTmp(FILES, 'clientes-engine.csv', 'Razão social,CNPJ\nMercado Bom Preço,11.444.777/0001-61\nFarmácia Saúde,45.723.174/0001-10\n');
  await step('B9 Executar for 2 clients from a CSV → both captchas solved → 2 PDFs + result sheet in the folder', async () => {
    await page.locator('.rn-sum button', { hasText: 'Nova execução' }).click();
    const dlg = page.locator('.rn-modal');
    await dlg.waitFor({ state: 'visible' });
    await dlg.locator('.rn-mode[data-mode="batch"]').click();
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), dlg.locator('.rn-drop button').click()]);
    await fc.setFiles(csvPath);
    await page.waitForSelector('.rn-table tbody tr');
    check(/2 clientes marcados/.test(await dlg.innerText()), '2 clients checked');
    await shot(page, 'B-execute-batch');
    await dlg.locator('button', { hasText: 'Executar agora' }).click();
    await page.waitForSelector('.rn-view.rn-batchv');
    let solved = 0, shotTaken = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 150000) {
      const st = await page.evaluate(() => { const b = TR.run.current(); return { state: b?.state, need: b?.rows.filter((r) => r.status === 'need').map((r) => r.id) || [], focusNeed: b?.focused?.status === 'need' }; });
      if (st.state !== 'running') break;
      if (!st.need.length) { await page.waitForTimeout(500); continue; }
      if (!st.focusNeed) {
        const resolve = page.locator('.rn-resolve').first();
        // when the running client ends, the app focuses the waiting one by itself and the button goes away
        const clicked = await resolve.isVisible().catch(() => false) && await resolve.click({ timeout: 3000 }).then(() => true, () => false);
        await page.waitForTimeout(400);
        if (!clicked) continue; // look at the state again
      }
      await solveCaptchaOnLiveView(shotTaken ? null : 'B-batch-need');
      shotTaken = true;
      solved++;
      await page.waitForTimeout(500);
    }
    await waitDone(page, 90000);
    await shot(page, 'B-batch-done');
    eq(solved, 2, 'one captcha per client');
    check(/Os 2 clientes foram concluídos/.test(await page.locator('.rn-sum').innerText()), 'summary');
    for (const cnpj of ['11.444.777-0001-61', '45.723.174-0001-10']) {
      const f = path.join(DEST, `CND ${cnpj} ${today}.pdf`);
      check(fs.existsSync(f), `PDF ${f} (folder has: ${fs.readdirSync(DEST).join(', ')})`);
    }
    check(fs.readdirSync(DEST).some((n) => /^clientes-engine - resultado .*\.csv$/.test(n)), 'result sheet');
    const runs = await page.evaluate((id) => TR.data.runs.list(id), taskId);
    eq(runs.length, 2, 'two runs stored');
  });

  await step('B10 no running job left, no console errors, no password in the engine log', async () => {
    eq(await page.evaluate(() => TR.exec.active.size), 0, 'active jobs');
    const errs = errors.filter((e) => !ignoreErr(e));
    check(!errs.length, errs.slice(0, 5).join('\n'));
    check(!engineLog.join('\n').includes(PW), 'admin password in the engine log');
  }, { soft: true });

  await step('B11 no "null" / "undefined" / "NaN" / "[object Object]" on any screen', async () => {
    const mine = leaks.filter((l) => /^\d+-B-/.test(l));
    check(!mine.length, 'leaked words on screen:\n          ' + mine.join('\n          '));
  }, { soft: true });

  await app.close();
  if (fails.length) console.log('engine log (tail):\n' + engineLog.join('').split('\n').slice(-20).join('\n'));
}

/* ======================================================================================================== main */
const t0 = Date.now();
try {
  if (!ONLY || ONLY === 'A') await partA();
} catch (e) { R.results.push(['FAIL', 'part A crashed', e.message]); console.log('  FAIL part A crashed:', e.stack || e.message); }
try {
  if (!ONLY || ONLY === 'B') await partB();
} catch (e) { R.results.push(['FAIL', 'part B crashed', e.message]); console.log('  FAIL part B crashed:', e.stack || e.message); }
console.log(`\nScreenshots: ${SHOTS}  (${Math.round((Date.now() - t0) / 1000)} s)`);
const code = R.finish();
if (code) for (const r of R.results.filter((x) => x[0] !== 'ok')) console.log(`  ${r[0]} ${r[1]}: ${r[2]}`);
process.exit(code);
