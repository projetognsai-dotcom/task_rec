// Guide E2E with the REAL engine (tests/harness.mjs) on tests/fixtures/site. Owner: guide.
// Opção 1 recorded in a real (headed) browser — driven through the engine's input path, like a person would —
// then cleaned steps, the test run with TR.exec on the real engine (captcha solved on the live view), the
// execution model, the POP and the finished task. Opção 2 (Claude discovering the path) on the same site.
// Run: node tests/guide/engine.test.mjs   (re-runs itself under xvfb-run when there is no display;
// screenshots in /tmp/tr-guide/shots/eng-*, deviceScaleFactor 1)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchApp, buildApp } from '../harness.mjs';
import { choose, send, waitStage, waitText, shot, makeChecks, watchFailures, OUT } from './lib.mjs';

const SELF = fileURLToPath(import.meta.url);
if (!process.env.DISPLAY && !process.env.TR_NO_XVFB) {
  const has = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim();
  if (has) {
    const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', process.execPath, SELF, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, TR_NO_XVFB: '1' } });
    process.exit(r.status ?? 1);
  }
}
const headedOk = !!process.env.DISPLAY;

const { results, step } = makeChecks();
const html = buildApp(path.join(OUT, 'task-rec-engine.html'));
const engineLog = [];
const app = await launchApp({ html, engineLog: (d) => engineLog.push(String(d)) });
const { page, home } = app;
watchFailures(page);
const base = app.fixturesUrl;
const errors = app.consoleErrors;
page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss().catch(() => {}); });

/** Clicks an element of the page in the session, through the live-view input path (a person's click). */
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
  assert.ok(pt, 'on the page: ' + what);
  await page.evaluate(([sid, p]) => TR.desk.engine.call('input.click', { sessionId: sid, ...p }), [sessionId, pt]);
  await page.waitForTimeout(450);
}
const engCall = (cmd, args) => page.evaluate(([c, a]) => TR.desk.engine.call(c, a), [cmd, args]);
async function waitUrl(sessionId, re, timeout = 15000) {
  const end = Date.now() + timeout; let last = '';
  while (Date.now() < end) { last = (await engCall('page.snapshot', { sessionId })).url; if (re.test(last)) return last; await page.waitForTimeout(150); }
  throw new Error(`url ${last} does not match ${re}`);
}
const today = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`; };

let areaId, taskId;
await step('setup: real desk (not demo), user and area', async () => {
  await page.waitForFunction(() => window.TR && TR.guide && TR.auth && TR.desk, null, { timeout: 20000 });
  const ready = await page.evaluate(() => TR.desk.ready);
  assert.equal(ready.available, true); assert.equal(ready.demo, false);
  areaId = await page.evaluate(async () => {
    await TR.auth.ready;
    if (!TR.auth.current()) await TR.auth.setup({ company: 'Horizonte Contabilidade', name: 'Rebeca Souza', login: 'rebeca', dept: 'Contábil', password: 'senha-de-teste-123' });
    const a = (await TR.data.areas.list()).find((x) => x.name === 'Contábil') || (await TR.data.areas.create({ name: 'Contábil', icon: 'calc', color: '#E5121B' }));
    return a.id;
  });
  await page.evaluate((id) => TR.guide.open(null, { areaId: id }), areaId);
  await page.waitForSelector('.gd-hero');
});

await step('name + objective with the fixtures site address', async () => {
  await send(page, 'emitir CND da prefeitura');
  await choose(page, 'Sim, está certo');
  await waitStage(page, 'objective');
  taskId = await page.evaluate(() => TR.guide.state().taskId);
  await send(page, `Emitir a certidão negativa de débitos de cada cliente no site ${base}/index.html`);
  await waitStage(page, 'objective.ok');
  await choose(page, 'Isso mesmo');
  await waitStage(page, 'method');
  const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
  assert.equal(t.startUrl, `${base}/index.html`);
});

let recSession = null;
await step(`Opção 1: recording in a ${headedOk ? 'headed' : 'headless'} browser, steps appear live in the chat`, async () => {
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
  await personClick(recSession, (e) => e.type === 'checkbox', 'captcha');
  await page.waitForTimeout(700);
  await personClick(recSession, (e) => e.role === 'button' && e.name === 'Emitir certidão', 'Emitir certidão');
  await waitUrl(recSession, /resultado\.html/);
  await personClick(recSession, (e) => /Baixar certidão/.test(e.name), 'Baixar certidão');
  await page.waitForFunction(() => document.querySelectorAll('.gd-rl-list li').length >= 5, null, { timeout: 20000 });
  await shot(page, 'eng-01-recording');
});

await step('Concluir gravação → cleaned steps: CNPJ is data that changes, captcha is a "você" step, screenshots kept', async () => {
  await page.locator('.gd-col button', { hasText: 'Concluir gravação' }).last().click();
  await waitStage(page, 'steps', 60000);
  const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
  const acts = t.steps.map((s) => s.action);
  assert.equal(acts[0], 'goto');
  assert.ok(t.steps.some((s) => s.action === 'fill' && s.value === '{{cnpj}}'), 'fill with {{cnpj}}: ' + JSON.stringify(t.steps.map((s) => [s.action, s.value])));
  assert.ok(t.steps.some((s) => s.action === 'human'), 'captcha → human step');
  assert.ok(t.steps.some((s) => s.action === 'download'), 'download step');
  assert.ok(t.steps.filter((s) => s.shotAssetId).length >= 4, 'screenshots as assets');
  assert.ok(!JSON.stringify(t.steps).includes('"shot"'));
  assert.equal(await page.evaluate(() => TR.guide.state().session), null, 'recording browser closed');
  await shot(page, 'eng-02-steps');
});

await step('destination: default folder; no template; summary', async () => {
  await choose(page, 'Sim, está correto');
  await choose(page, 'Não');
  await choose(page, 'Não usa');
  await waitStage(page, 'summary');
  await choose(page, 'Isso mesmo');
  await waitStage(page, 'test');
});

await step('test on the real engine (TR.exec): captcha → "Agora preciso de você" → solved on the live view → PDF', async () => {
  await page.locator('.gd-testform input').first().fill('11.222.333/0001-81');
  await page.locator('.gd-gotest').click();
  await page.waitForSelector('.gd-k-need', { timeout: 60000 });
  await page.waitForSelector('.gd-live .dk-live.dk-need-on', { timeout: 10000 });
  await shot(page, 'eng-03-test-need', { wait: 600 });
  const sid = await page.evaluate(() => [...(TR.exec.active || [])][0]?.sessionId || null);
  assert.ok(sid, 'running job session');
  await personClick(sid, (e) => e.role === 'checkbox' && /robô/.test(e.name), 'captcha');
  await page.waitForTimeout(900);
  await choose(page, 'Já resolvi, pode continuar');
  await waitStage(page, 'result', 90000);
  await page.waitForSelector('.gd-result.ok', { timeout: 5000 });
  const out = await page.locator('.gd-outs li').first().innerText();
  const title = await page.evaluate((id) => TR.data.tasks.get(id).then((t) => t.title), taskId);
  const dir = path.join(home, 'Documents', 'Task REC', title);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  assert.ok(files.some((f) => f.endsWith('.pdf') && f.includes('11.222.333-0001-81') && f.includes(today())), `PDF in ${dir}: ${files.join(', ')} (${out})`);
  const pdf = files.find((f) => f.endsWith('.pdf'));
  assert.equal(fs.readFileSync(path.join(dir, pdf)).subarray(0, 5).toString(), '%PDF-');
  await shot(page, 'eng-04-test-result');
});

await step('confirm → execution model recommended, POP created, task ready', async () => {
  await choose(page, 'Está certo');
  await waitText(page, /Pronto! A tarefa/, 120000);
  const t = await page.evaluate((id) => TR.data.tasks.get(id), taskId);
  assert.equal(t.status, 'ready');
  const models = await page.evaluate(() => TR.models.map((m) => m.id));
  assert.ok(models.includes(t.exec.model) && t.exec.reason);
  assert.deepEqual(t.exec.recommended, { model: t.exec.model, effort: t.exec.effort });
  assert.equal(t.script.steps.length, t.steps.length);
  if (await page.evaluate(() => !!TR.pop?.create)) assert.equal(t.pop?.status, 'ready', 'POP ready');
  await shot(page, 'eng-05-done');
});

await step('Opção 2 on the real engine: Claude finds the path (asks the CNPJ, captcha with the person), stops at the download', async () => {
  await page.evaluate((id) => TR.guide.open(null, { areaId: id }), areaId);
  await page.waitForSelector('.gd-hero');
  await send(page, 'certidão negativa municipal');
  await choose(page, 'Sim, está certo');
  await waitStage(page, 'objective');
  const id2 = await page.evaluate(() => TR.guide.state().taskId);
  await send(page, 'Quero a certidão negativa de débitos municipais de cada cliente, em PDF');
  await choose(page, 'Isso mesmo');
  await choose(page, 'Enviar endereço do site');
  await waitStage(page, 'disc.url');
  await send(page, `${base}/index.html`);
  await waitStage(page, 'disc.answer', 60000);
  await send(page, '11.222.333/0001-81');
  await page.waitForSelector('.gd-k-need', { timeout: 60000 });
  await shot(page, 'eng-06-disc-need', { wait: 500 });
  const sid = await page.evaluate(() => TR.guide.state().session);
  await personClick(sid, (e) => e.role === 'checkbox' && /robô/.test(e.name), 'captcha');
  await page.waitForTimeout(900);
  await choose(page, 'Já resolvi, pode continuar');
  await waitStage(page, 'steps', 120000);
  const t = await page.evaluate((x) => TR.data.tasks.get(x), id2);
  assert.equal(t.method, 'descobrir');
  assert.ok(t.steps.some((s) => s.action === 'fill' && s.value === '{{cnpj}}'), 'cnpj var');
  assert.ok(t.steps.some((s) => s.action === 'human'), 'human step');
  await shot(page, 'eng-07-disc-steps');
});

await step('no console errors, no native dialogs, no secrets in the engine log', async () => {
  const errs = errors.filter((e) => !/fonts\.(googleapis|gstatic)|ERR_FAILED|net::/.test(e));
  assert.deepEqual(errs, []);
  assert.ok(!engineLog.join('\n').includes('senha-de-teste-123'));
});

await app.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} ok`);
if (failed.length) console.log(engineLog.slice(-25).join('\n'));
process.exit(failed.length ? 1 : 0);
