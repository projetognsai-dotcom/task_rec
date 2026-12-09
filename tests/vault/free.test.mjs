// Plano Grátis: the whole team shares one Bitwarden account and one collection ("Task REC · Equipe").
import { build, openApp, setupTeam, shot, choose, waitText, modal, modalGone, makeChecks, assert } from './lib.mjs';

build();
const app = await openApp();
const { page } = app;
const { step, summary } = makeChecks();
let ids = {};

await step('setup + tutorial defaults to the free plan', async () => {
  await setupTeam(page);
  ids = await page.evaluate(async () => Object.fromEntries((await TR.auth.team.list()).map((m) => [m.login, m.id])));
  await page.evaluate(() => TR.ui.openVault());
  await page.waitForSelector('.vt-hero', { timeout: 10000 });
  await choose(page, 'Começar');
  await choose(page, 'Entendi, vamos continuar');
  await choose(page, 'Não, ainda não');
  await page.waitForSelector('.vt-plans');
  const t = await page.locator('.vt-col').innerText();
  assert(/escolha o Grátis/.test(t) && /plano Grátis/.test(t), 'free plan steps');
  assert(/troque a senha mestra/.test(t) && /Teams \(pago, por pessoa\)/.test(t), 'comparison with Teams and the master-password warning');
  await shot(page, 'free-create');
});

await step('connect + choose the free plan + one team collection', async () => {
  await choose(page, 'Pronto, já criei');
  await choose(page, 'Abrir o formulário seguro');
  const m = await modal(page, /Conectar o cofre/);
  await m.getByLabel('E-mail da conta do Bitwarden').fill('admin@contabilidade.exemplo');
  await m.getByLabel('Senha mestra').fill('Cofre-da-Empresa-2026!');
  await m.getByRole('button', { name: 'Conectar' }).click();
  await m.getByLabel(/Código/).fill('123456');
  await m.getByRole('button', { name: 'Confirmar código' }).click();
  await modalGone(page);
  await choose(page, 'Sim, é essa');
  await waitText(page, /como a equipe vai entrar no cofre/);
  await shot(page, 'free-plan-question');
  await choose(page, 'Todos com a mesma conta (Grátis)');
  await waitText(page, /gaveta só/);
  await choose(page, 'Criar a gaveta');
  await waitText(page, /Criei a gaveta Task REC · Equipe/);
  await waitText(page, /não precisa convidar ninguém/);
  const cfg = await page.evaluate(() => TR.vault._data.getCfg());
  assert(cfg.plan === 'free' && cfg.configured === true && cfg.teamCollectionId, 'cfg ' + JSON.stringify(cfg));
  const cols = new Set(Object.values(cfg.memberCollections || {}));
  assert(cols.size === 1 && [...cols][0] === cfg.teamCollectionId && Object.keys(cfg.memberCollections).length === 3, 'one collection for the 3 people');
  const t = await page.locator('.vt-side, .panel').first().innerText().catch(() => '');
  assert(!t || /Gaveta da equipe/.test(t), 'panel label for the free plan');
  await shot(page, 'free-share');
});

await step('a new password: no "who" choice, the whole team can use it', async () => {
  await choose(page, 'Nova senha');
  const m = await modal(page, /Nova senha/);
  assert((await m.locator('.vt-whorow').count()) === 0, 'no per-person boxes');
  assert(/Toda a equipe/.test(await m.innerText()), 'says the whole team');
  await m.getByLabel(/Nome da senha/).fill('Portal da Prefeitura');
  await m.getByLabel('Endereço do site').fill('portal.prefeitura.exemplo.gov.br');
  await m.getByLabel(/Usuário/).fill('contab.exemplo');
  await m.getByLabel('Senha do site').fill('Senha-Do-Portal-123');
  await m.getByRole('button', { name: 'Guardar no cofre' }).click();
  await modalGone(page);
  await waitText(page, /Toda a equipe pode usar/);
  const r = await page.evaluate(async (bruno) => {
    const it = (await TR.vault._data.list()).find((x) => x.label === 'Portal da Prefeitura');
    const bw = TR.vault._demo.st.items.get(it.id);
    return { members: it.members.length, cols: bw.collectionIds.length, can: TR.vault.canUse(it.id, bruno), later: TR.vault.canUse(it.id, 'someone-added-later') };
  }, ids.bruno);
  assert(r.members === 3 && r.cols === 1 && r.can && r.later, 'team-wide access ' + JSON.stringify(r));
  assert((await page.locator('.vt-mx input[type=checkbox]').count()) === 0, 'matrix has no per-person checkboxes');
  await shot(page, 'free-items');
});

await step('no console errors', async () => {
  assert(!app.errors.length, app.errors.join('\n'));
});
await app.close();
process.exit(summary() ? 1 : 0);
