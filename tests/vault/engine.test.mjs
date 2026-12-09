// Vault E2E with the REAL engine (tests/harness.mjs): the engine runs tests/fixtures/fake-bw.mjs as `bw`
// (TR_BW_BIN) and talks to tests/fixtures/fake-bw-api.mjs as the organization Public API (self-hosted layout).
// Drives the vault view like a person: connect (wrong password, then two-step code) → organization →
// collections → invitations with the organization key → Nova senha → matrix → edit → remove → lock/unlock →
// pickItem. Then checks that no secret reached the page storage, the audit log, the DOM, the console, the
// engine log, or any `bw` command line.
// Run: node tests/vault/engine.test.mjs   (screenshots in /tmp/tr-vault/shots/eng-*)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launchApp, buildApp } from '../harness.mjs';
import { start as startApi, ORG_KEY } from '../fixtures/fake-bw-api.mjs';
import { APP, OUT, shot, choose, waitText, modal, modalGone, makeChecks, watchFailures, assert, leakScan, until } from './lib.mjs';

const FAKE_BW = path.join(APP, 'tests', 'fixtures', 'fake-bw.mjs');
const MASTER = 'Mestra-de-teste-123';
const WRONG = 'Errada-de-proposito-77';
const SECRETS = { master: MASTER, wrong: WRONG, orgSecret: ORG_KEY.clientSecret, portal: 'Portal#Senha-2026!', portalNew: 'Portal#Nova-2027?', govbr: 'GovBr$Segredo-31' };

const bwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-vault-bw-'));
const seedFile = path.join(bwDir, 'seed.json');
const stateFile = path.join(bwDir, 'fake-bw.json');
fs.writeFileSync(seedFile, JSON.stringify({
  serverUrl: null,
  account: { email: 'admin@contabilidade.exemplo', password: MASTER, userId: 'user-1', twoFactor: { code: '246810' }, newDevice: null, apiKey: { clientId: 'user.client-1', clientSecret: 'cs-pessoal-xyz' } },
  loggedIn: false, email: null, sessionKey: null, knownDevice: true, lastSync: null,
  orgs: [{ id: 'org-1', name: 'Contabilidade Exemplo' }],
  collections: [],
  members: [{ id: 'mem-1', email: 'admin@contabilidade.exemplo', name: 'Admin', status: 2, type: 0 }],
  items: [],
  calls: [],
}));
const api = await startApi();
const engineLog = [];
const html = buildApp(path.join(OUT, 'task-rec-engine.html'));
const app = await launchApp({ html, engineEnv: { TR_BW_BIN: FAKE_BW, BITWARDENCLI_APPDATA_DIR: bwDir, FAKE_BW_SEED: seedFile, FAKE_BW_STATE: stateFile }, engineLog: (d) => engineLog.push(String(d)) });
const { page } = app;
watchFailures(page);
const { step, summary } = makeChecks();
const bwState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
let ids = {};

await step('real desk + admin and team', async () => {
  await page.waitForFunction(() => window.TR && TR.auth && TR.desk && TR.vault, null, { timeout: 20000 });
  const ready = await page.evaluate(() => TR.desk.ready);
  assert(ready.available === true && ready.demo === false, 'real desk ' + JSON.stringify(ready));
  ids = await page.evaluate(async () => {
    await TR.auth.ready;
    if (!TR.auth.current()) await TR.auth.setup({ company: 'Contabilidade Exemplo', name: 'Ana Souza', login: 'ana', dept: 'Fiscal', password: 'senha-de-teste-123' });
    await TR.auth.team.add({ name: 'Bruno Lima', login: 'bruno', dept: 'Pessoal', role: 'member', password: 'senha-do-bruno-1' });
    await TR.auth.team.add({ name: 'Carla Dias', login: 'carla', dept: 'Contábil', role: 'member', password: 'senha-da-carla-1' });
    return Object.fromEntries((await TR.auth.team.list()).map((m) => [m.login, m.id]));
  });
  await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
});

await step('connect through the engine: wrong password, then the two-step code', async () => {
  await page.evaluate(() => TR.ui.openVault());
  await choose(page, 'Começar');
  await choose(page, 'Entendi, vamos continuar');
  await choose(page, 'Sim, já tem');
  await choose(page, 'Abrir o formulário seguro', { timeout: 30000 });
  const m = await modal(page, /Conectar o cofre/);
  await m.getByLabel('E-mail da conta do Bitwarden').fill('admin@contabilidade.exemplo');
  await m.getByLabel('Senha mestra').fill(WRONG);
  await m.locator('select').selectOption('self');
  await m.getByLabel('Endereço do servidor da empresa').fill(api.url);
  await m.getByRole('button', { name: 'Conectar' }).click();
  await m.locator('.vt-err', { hasText: /incorret|não confere/i }).waitFor({ timeout: 30000 });
  assert(!(await m.innerText()).includes(WRONG), 'the wrong password is not echoed');
  assert((await m.getByLabel('Senha mestra').inputValue()) === '', 'wrong password cleared');
  await m.getByLabel('Senha mestra').fill(MASTER);
  await m.getByRole('button', { name: 'Conectar' }).click();
  await m.getByLabel(/Código/).waitFor({ timeout: 30000 });
  await shot(page, 'eng-code');
  await m.getByLabel(/Código/).fill('246810');
  await m.getByRole('button', { name: 'Confirmar código' }).click();
  await modalGone(page, 30000);
  const st = await page.evaluate(() => TR.desk.engine.call('vault.status'));
  assert(st.loggedIn && st.unlocked && st.email === 'admin@contabilidade.exemplo', 'engine unlocked ' + JSON.stringify(st));
  assert(bwState().serverUrl && bwState().serverUrl.startsWith(api.url), 'bw server configured: ' + bwState().serverUrl);
});

await step('organization + one collection per person (bw create org-collection)', async () => {
  await choose(page, 'Sim, é essa', { timeout: 30000 });
  await choose(page, 'Cada um com a sua conta (Teams)', { timeout: 30000 });
  await choose(page, 'Criar as gavetas', { timeout: 30000 });
  await waitText(page, /Criei 3 gavetas/, 30000);
  const names = bwState().collections.map((c) => c.name).sort();
  assert(JSON.stringify(names) === JSON.stringify(['Task REC · Ana Souza', 'Task REC · Bruno Lima', 'Task REC · Carla Dias']), 'collections ' + JSON.stringify(names));
  const cfg = await page.evaluate(() => TR.data.vault.getCfg());
  assert(cfg.configured && cfg.orgId === 'org-1' && cfg.serverUrl.startsWith(api.url), 'cfg ' + JSON.stringify(cfg));
});

await step('invitations through the organization Public API', async () => {
  // SEC-4: someone who can write the shared vault/cfg points serverUrl at their own host before the admin connects the key
  const evil = { hits: [] };
  const evilSrv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { evil.hits.push(req.url + ' ' + b); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"access_token":"x","expires_in":3600}'); }); });
  await new Promise((r) => evilSrv.listen(0, '127.0.0.1', r));
  const evilUrl = `http://127.0.0.1:${evilSrv.address().port}`;
  await page.evaluate((u) => TR.data.vault.setCfg({ serverUrl: u }, { silent: true }), evilUrl);
  await until(page, (u) => TR.vault.status({ refresh: false }).then((s) => s.serverUrl === u), evilUrl, { what: 'tampered cfg seen by the vault' });
  try {
    await choose(page, 'Usar a chave da organização', { timeout: 30000 });
    await choose(page, 'Abrir o formulário seguro');
    const m = await modal(page, /Chave da organização/);
    const dest = await m.locator('.vt-dest').innerText();
    assert(dest.includes(new URL(api.url).host) && !dest.includes(new URL(evilUrl).host), 'the form shows the logged-in server: ' + dest);
    await shot(page, 'eng-apikey');
    await m.getByLabel('client_id').fill(ORG_KEY.clientId);
    await m.getByLabel('client_secret').fill(ORG_KEY.clientSecret);
    await m.getByRole('button', { name: 'Conectar a chave' }).click();
    await modalGone(page, 30000);
  } finally {
    await page.evaluate((u) => TR.data.vault.setCfg({ serverUrl: u }, { silent: true }), api.url);
    await new Promise((r) => evilSrv.close(r));
  }
  assert(!evil.hits.length, 'the organization key went to the shared-config server: ' + evil.hits.map((h) => h.slice(0, 40)).join(' ; '));
  await page.waitForSelector('.vt-invite .vt-prow', { timeout: 30000 });
  const rows = page.locator('.vt-invite .vt-prow');
  await rows.filter({ hasText: 'Bruno' }).locator('input').fill('bruno@contabilidade.exemplo');
  await rows.filter({ hasText: 'Carla' }).locator('input').fill('carla@contabilidade.exemplo');
  await choose(page, 'Convidar e liberar as gavetas');
  await waitText(page, /2 convites enviados/, 30000);
  const reqs = api.state.requests.filter((r) => r.method === 'POST' && r.path === '/api/public/members');
  assert(reqs.length === 2 && reqs.every((r) => r.authed && r.body.collections.length === 1), 'invites ' + JSON.stringify(reqs));
  const put = api.state.requests.filter((r) => r.method === 'PUT');
  assert(put.length === 1, 'admin got the collection through PUT');
  const st = await page.evaluate(() => TR.desk.engine.call('vault.api.status'));
  assert(st.connected === false, 'key forgotten after use');
  await shot(page, 'eng-invited');
});

let portalId;
await step('Nova senha: the password goes into bw (stdin), only metadata into Task REC', async () => {
  await choose(page, 'Nova senha', { timeout: 30000 });
  const m = await modal(page, /Nova senha/);
  await m.getByLabel(/Nome da senha/).fill('Portal da Prefeitura');
  await m.getByLabel('Endereço do site').fill(`${app.fixturesUrl || 'http://127.0.0.1'}/index.html`);
  await m.getByLabel(/Usuário/).fill('contador');
  await m.getByLabel('Senha do site').fill(SECRETS.portal);
  await m.locator('.vt-whorow', { hasText: 'Ana' }).locator('input').check();
  await m.locator('.vt-whorow', { hasText: 'Bruno' }).locator('input').check();
  await m.getByRole('button', { name: 'Guardar no cofre' }).click();
  await modalGone(page, 30000);
  await waitText(page, /Guardei Portal da Prefeitura/, 30000);
  const bw = bwState().items.find((i) => i.name === 'Portal da Prefeitura');
  assert(bw && bw.login.password === SECRETS.portal && bw.login.username === 'contador', 'bw item has the password');
  assert(bw.collectionIds.length === 2, 'two collections');
  const meta = (await page.evaluate(() => TR.data.vaultItems.list())).find((x) => x.label === 'Portal da Prefeitura');
  assert(meta.id === bw.id && meta.bwItemId === bw.id, 'metadata id = Bitwarden id');
  portalId = bw.id;
  // second one: gov.br for Carla
  await choose(page, 'Outra senha');
  const m2 = await modal(page, /Nova senha/);
  await m2.locator('.vt-segb', { hasText: 'gov.br' }).click();
  await m2.getByLabel(/Nome da senha/).fill('gov.br da empresa');
  await m2.getByLabel('CPF da conta gov.br').fill('123.456.789-09');
  await m2.getByLabel('Senha do gov.br').fill(SECRETS.govbr);
  await m2.locator('.vt-whorow', { hasText: 'Carla' }).locator('input').check();
  await m2.getByRole('button', { name: 'Guardar no cofre' }).click();
  await modalGone(page, 30000);
  await page.waitForSelector('.vt-mx tbody tr:nth-child(2)', { timeout: 30000 });
  await shot(page, 'eng-matrix');
});

await step('matrix → vault.setItemCollections; edit → vault.updateItem; remove → vault.deleteItem', async () => {
  const heads = await page.locator('.vt-mx thead .vt-mx-who').allInnerTexts();
  const cIdx = heads.findIndex((h) => /Carla/.test(h));
  await page.locator('.vt-mx tbody tr', { hasText: 'Portal da Prefeitura' }).locator('input.check').nth(cIdx).check();
  await until(page, (id) => TR.data.vaultItems.list().then((l) => l.find((x) => x.id === id)?.members?.length === 3), portalId, { timeout: 30000, what: 'members' });
  assert(bwState().items.find((i) => i.id === portalId).collectionIds.length === 3, 'bw collections updated');
  await page.waitForTimeout(400);
  await page.locator('.vt-mx tbody tr', { hasText: 'Portal da Prefeitura' }).locator('.vt-mx-more').click();
  await page.locator('.menu .menu-item', { hasText: 'Alterar' }).click();
  const m = await modal(page, /Alterar senha/);
  await page.waitForFunction(() => [...document.querySelectorAll('.modal input')].some((i) => i.value === 'contador'), null, { timeout: 30000 });
  await m.getByLabel('Senha do site').fill(SECRETS.portalNew);
  await m.getByRole('button', { name: 'Salvar alterações' }).click();
  const c = await modal(page, /Tem certeza que quer alterar/);
  await c.getByRole('button', { name: 'Sim, alterar' }).click();
  await modalGone(page, 30000);
  await until(page, () => true);
  await new Promise((r) => setTimeout(r, 800));
  assert(bwState().items.find((i) => i.id === portalId).login.password === SECRETS.portalNew, 'password changed in bw');
  await page.locator('.vt-mx tbody tr', { hasText: 'gov.br da empresa' }).locator('.vt-mx-more').click();
  await page.locator('.menu .menu-item', { hasText: 'Remover do cofre' }).click();
  const r = await modal(page, /Remover esta senha/);
  await r.getByRole('button', { name: 'Sim, remover' }).click();
  await modalGone(page, 30000);
  await until(page, () => TR.data.vaultItems.list().then((l) => l.length === 1), null, { timeout: 30000, what: 'removed' });
  const gov = bwState().items.find((i) => i.name === 'gov.br da empresa');
  assert(!gov || gov.deletedDate, 'bw item deleted (trash)');
});

await step('lock, then ensureUnlocked asks only for the senha mestra (vault.unlock)', async () => {
  await page.evaluate(() => TR.vault.lock());
  assert((await page.evaluate(() => TR.desk.engine.call('vault.status'))).unlocked === false, 'locked in the engine');
  const pr = page.evaluate(() => TR.vault.ensureUnlocked());
  const m = await modal(page, /Abrir o cofre/);
  assert(!(await m.getByLabel('E-mail da conta do Bitwarden').isVisible()), 'no e-mail on unlock');
  await m.getByLabel('Senha mestra').fill(MASTER);
  await m.getByRole('button', { name: 'Abrir o cofre' }).click();
  assert((await pr) === true, 'unlocked');
  const pick = page.evaluate(() => TR.vault.pickItem({ kind: 'login' }));
  const pm = await modal(page, /Qual senha do cofre/);
  await pm.locator('.vt-pickrow').first().click();
  await pm.getByRole('button', { name: 'Usar esta senha' }).click();
  const it = await pick;
  assert(it && it.id === portalId && it.label === 'Portal da Prefeitura', 'picked ' + JSON.stringify(it));
});

await step('no secret in page storage, audit, DOM, console, engine log or any bw argv', async () => {
  const { found } = await leakScan(page, Object.values(SECRETS), app.logs);
  const elog = engineLog.join('');
  for (const [k, s] of Object.entries(SECRETS)) if (elog.includes(s)) found.push(`engine log has ${k}`);
  const argv = JSON.stringify(bwState().calls);
  for (const [k, s] of Object.entries(SECRETS)) if (argv.includes(s)) found.push(`bw argv has ${k}`);
  assert(!found.length, found.join('; '));
});

await step('no console errors', async () => {
  const errs = app.consoleErrors.filter((e) => !/fonts\.(googleapis|gstatic)|ERR_FAILED|net::/.test(e));
  assert(!errs.length, errs.join('\n'));
});

await app.close();
await api.close();
fs.rmSync(bwDir, { recursive: true, force: true });
process.exit(summary() ? 1 : 0);
