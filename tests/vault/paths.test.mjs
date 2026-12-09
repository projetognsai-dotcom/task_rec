// Other paths of the vault view in demo mode: "Não sei" about the account, the manual (Admin Console)
// way for people, a person who joined later (missing collection), "Usar outra organização", the empty
// pickItem, the guide's check (status/pickItem without a configured vault) and a narrow window.
// Run: node tests/vault/paths.test.mjs   (screenshots in /tmp/tr-vault/shots/p-*)
import { build, openApp, setupTeam, shot, choose, waitText, modal, modalGone, makeChecks, watchFailures, assert, leakScan } from './lib.mjs';

const MASTER = 'Outra-Mestra-2026!z';
build();
const app = await openApp();
const { page } = app;
watchFailures(page);
const { step, summary } = makeChecks();
let ids = {};

await step('setup', async () => {
  await setupTeam(page);
  ids = await page.evaluate(async () => Object.fromEntries((await TR.auth.team.list()).map((m) => [m.login, m.id])));
});

await step('chat guard: what counts as a secret', async () => {
  const yes = ['senha: Abc#12345', 'minha senha é batata123', 'a senha do gov.br é Brasil@2024', 'Xyz#Segredo123', 'o código é 482913',
    'minha senha mestra é Cachorro2024', 'client_secret=abcDEF123456', 'Esqueci a senha mestra, e agora? minha senha é batata123'];
  const no = ['Qual a diferença entre o plano Teams e o gratuito?', 'o site é https://www.nfse.gov.br/emissor?x=1', 'meu e-mail é ana@empresa.com.br',
    'Esqueci a senha mestra, e agora?', 'quanto custa por pessoa? R$ 4,00', 'CPF 123.456.789-09', 'A senha é guardada onde?', 'O código chegou no e-mail, e agora?',
    'Qual senha eu uso aqui?', 'a chave da organização fica onde?'];
  const r = await page.evaluate(([y, n]) => ({ y: y.filter((t) => !TR.vault._looksSecret(t)), n: n.filter((t) => TR.vault._looksSecret(t)) }), [yes, no]);
  assert(!r.y.length, 'missed: ' + JSON.stringify(r.y));
  assert(!r.n.length, 'false alarm: ' + JSON.stringify(r.n));
});

await step('"Não sei" → how to find out → connect', async () => {
  await page.evaluate(() => TR.ui.openVault());
  await choose(page, 'Começar');
  await choose(page, 'Entendi, vamos continuar');
  await choose(page, 'Não sei');
  await waitText(page, /jeito fácil de descobrir/);
  await shot(page, 'p-unsure');
  await choose(page, 'Tem sim');
  await choose(page, 'Abrir o formulário seguro');
  const m = await modal(page, /Conectar o cofre/);
  await m.getByLabel('E-mail da conta do Bitwarden').fill('dono@contabilidade.exemplo');
  await m.getByLabel('Senha mestra').fill(MASTER);
  await m.getByRole('button', { name: 'Conectar' }).click();
  await m.getByLabel(/Código/).fill('12');
  await m.getByRole('button', { name: 'Confirmar código' }).click();
  await m.locator('.vt-err', { hasText: /código/i }).waitFor();
  // a refused code starts over: e-mail and senha mestra again, then a new code
  await m.getByLabel('Senha mestra').fill(MASTER);
  await m.getByRole('button', { name: 'Conectar' }).click();
  await m.getByLabel(/Código/).fill('112233');
  await m.getByRole('button', { name: 'Confirmar código' }).click();
  await modalGone(page);
  await choose(page, 'Sim, é essa');
  await choose(page, 'Cada um com a sua conta (Teams)');
  await choose(page, 'Criar as gavetas');
});

await step('manual way: illustrated Admin Console steps + "feito" per person', async () => {
  await choose(page, 'Ver o passo a passo');
  await waitText(page, /uma vez para cada pessoa/);
  await page.waitForSelector('.vt-col label.vt-prow');
  const hrefs = await page.locator('.vt-col a.vt-link').evaluateAll((as) => as.map((a) => a.href));
  assert(hrefs.some((h) => /#\/organizations\/org-demo\/members$/.test(h)), 'Admin Console link ' + JSON.stringify(hrefs));
  await page.locator('.vt-col label.vt-prow', { hasText: 'Bruno' }).locator('input').check();
  await page.waitForTimeout(400);
  const cfg = await page.evaluate(() => TR.vault._data.getCfg());
  assert(cfg.memberLinks?.[ids.bruno]?.manual === true && cfg.peopleMode === 'manual', 'manual tick saved ' + JSON.stringify(cfg.memberLinks));
  await shot(page, 'p-manual');
  await choose(page, 'Pronto, continuar');
  await choose(page, 'Fazer isso depois');
  await waitText(page, /O cofre está configurado/);
});

await step('the guide sees a configured vault; empty pickItem offers "Guardar uma nova"', async () => {
  const st = await page.evaluate(() => TR.vault.status());
  assert(st.configured === true && st.items === 0, 'status ' + JSON.stringify(st));
  const pr = page.evaluate(() => TR.vault.pickItem({ kind: 'cert-a1' }));
  const m = await modal(page, /Qual senha do cofre/);
  assert(/Ainda não há Certificado digital A1/.test(await m.innerText()), 'empty state');
  await shot(page, 'p-pick-empty');
  await m.getByRole('button', { name: 'Guardar uma nova' }).click();
  const f = await modal(page, /Nova senha/);
  assert(await f.locator('.vt-segb.on', { hasText: 'Certificado' }).count() === 1, 'kind preselected');
  await f.getByLabel(/Nome da senha/).fill('Certificado A1 da empresa');
  await f.getByLabel(/Senha do certificado/).fill('Pfx-Senha-123!');
  await f.locator('.vt-whorow', { hasText: 'Ana' }).locator('input').check();
  await f.getByRole('button', { name: 'Guardar no cofre' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.modal').length === 1);
  const pm = page.locator('.modal').last();
  await pm.locator('.vt-pickrow', { hasText: 'Certificado A1 da empresa' }).waitFor();
  assert(await pm.locator('.vt-pickrow input:checked').count() === 1, 'the new one is selected');
  await pm.getByRole('button', { name: 'Usar esta senha' }).click();
  const r = await pr;
  assert(r && r.kind === 'cert-a1' && r.label === 'Certificado A1 da empresa', 'picked ' + JSON.stringify(r));
});

await step('someone joins later → "Pessoas no cofre" creates the missing collection', async () => {
  await page.evaluate(() => TR.auth.team.add({ name: 'Dani Rocha', login: 'dani', dept: 'Fiscal', role: 'member', password: 'senha-da-dani-1' }));
  await page.evaluate(() => TR.ui.go('areas'));
  await page.waitForFunction(() => TR.ui.current?.name === 'areas');
  await page.evaluate(() => TR.ui.openVault());
  await choose(page, 'Pessoas no cofre');
  await waitText(page, /Dani ainda não tem gaveta/);
  await shot(page, 'p-people-status');
  await choose(page, 'Criar 1 gaveta que falta');
  await waitText(page, /Criei 1 gaveta/);
  const cfg = await page.evaluate(() => TR.vault._data.getCfg());
  assert(Object.keys(cfg.memberCollections).length === 4, 'four collections');
  await choose(page, 'Voltar');
});

await step('"Usar outra organização" asks first', async () => {
  await choose(page, 'Usar outra organização');
  const c = await modal(page, /Ligar o cofre a outra organização/);
  await c.getByRole('button', { name: 'Cancelar' }).click();
  await modalGone(page);
  await waitText(page, /O que você quer fazer\?/);
  const cfg = await page.evaluate(() => TR.vault._data.getCfg());
  assert(cfg.orgId === 'org-demo', 'unchanged');
});

await step('narrow window: panel hides, matrix scrolls sideways', async () => {
  await page.setViewportSize({ width: 820, height: 760 });
  await page.waitForTimeout(300);
  assert(!(await page.locator('.vt-panel').isVisible()), 'panel hidden');
  await shot(page, 'p-narrow');
  await page.setViewportSize({ width: 1280, height: 800 });
});

await step('nothing secret left behind', async () => {
  const { found } = await leakScan(page, [MASTER, 'Pfx-Senha-123!'], app.logs);
  assert(!found.length, found.join('; '));
  assert(!app.errors.length, app.errors.join('\n'));
});

await app.close();
process.exit(summary() ? 1 : 0);
