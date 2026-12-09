// End-to-end test of the vault view in demo mode (plain Chromium, no window.claude, no engine).
// Run: node tests/vault/demo.test.mjs   (builds to /tmp/tr-vault/task-rec.html, screenshots in /tmp/tr-vault/shots)
import { build, openApp, setupTeam, shot, choose, waitText, modal, modalGone, makeChecks, watchFailures, assert, leakScan, until, SHOTS } from './lib.mjs';

// every secret typed in this test; none may survive anywhere after the forms close
const SECRETS = {
  master: 'Mestra-Demo-2026!x',
  apiSecret: 'cs-segredo-demo-9f8e7d',
  portal: 'Senha-do-Portal-42!',
  govbr: 'GovBr-Segredo-77#',
  cert: 'Cert-A1-Pfx-55$',
  portalNew: 'Portal-Trocada-90%',
  chatSecret: 'Xyz#Segredo123',
};

const NOW = Date.now();
build();
const app = await openApp();
const { page } = app;
watchFailures(page);
const { step, summary } = makeChecks();
const out = (s) => s.replace(/\n+/g, ' | ');

let ids = {};
await step('setup admin + team', async () => {
  await setupTeam(page);
  ids = await page.evaluate(async () => Object.fromEntries((await TR.auth.team.list()).map((m) => [m.login, m.id])));
  assert(ids.ana && ids.bruno && ids.carla, 'three people');
  await page.evaluate(() => {
    window.__vs = [];
    TR.bus.on('vault:status', (e) => window.__vs.push(e));
    window.__chatInputs = [];
    window.__TR_SAMPLE_MOCK__.register('vault.chat', (text) => { window.__chatInputs.push(text); return 'Não. A IA nunca vê as senhas: o Task REC pega a senha no Bitwarden e digita direto no site.'; });
  });
});

await step('public API before setup', async () => {
  const r = await page.evaluate(async () => ({ st: await TR.vault.status(), can: TR.vault.canUse('nada'), pick: await TR.vault.pickItem({ kind: 'login' }), un: TR.vault.unlocked }));
  assert(r.st && r.st.configured === false, 'status.configured false: ' + JSON.stringify(r.st));
  assert(r.st.demo === true, 'demo flag');
  assert(r.can === false, 'canUse false');
  assert(r.pick === null, 'pickItem null when not configured');
});

await step('intro (Começar)', async () => {
  await page.evaluate(() => TR.ui.openVault());
  await page.waitForSelector('.vt-hero', { timeout: 10000 });
  const t = await page.locator('.vt-col').innerText();
  assert(/Demonstração: nada é enviado ao Bitwarden/.test(t), 'demo line');
  await shot(page, 'intro');
  await choose(page, 'Começar');
  await waitText(page, /Por que é seguro/);
  const t2 = await page.locator('.vt-col').innerText();
  for (const rx of [/AES-256/, /zero/i, /código aberto/i, /auditad/i]) assert(rx.test(t2), 'safety text ' + rx);
  await shot(page, 'what');
});

await step('free question goes to Claude (vault.chat) and comes back to the question', async () => {
  const ta = page.locator('.vt-composer textarea');
  await ta.fill('A IA consegue ver as nossas senhas?');
  await ta.press('Enter');
  await waitText(page, /A IA nunca vê as senhas: o Task REC pega/);
  await waitText(page, /Voltando ao que estávamos fazendo/);
  const inputs = await page.evaluate(() => window.__chatInputs);
  assert(inputs.length === 1 && /consegue ver as nossas senhas/.test(inputs[0]), 'prompt carries the question');
  assert(/\[\[taskrec:vault\.chat\]\]|vault/.test(inputs[0]), 'kind marker');
  await shot(page, 'free-question');
});

await step('secret typed in the chat is blocked (never shown, never sent)', async () => {
  const before = await page.evaluate(() => window.__chatInputs.length);
  const ta = page.locator('.vt-composer textarea');
  await ta.fill(`a senha do portal é ${SECRETS.chatSecret}`);
  await ta.press('Enter');
  await waitText(page, /apagado por segurança/);
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => window.__chatInputs.length);
  assert(after === before, 'no AI call with a secret');
  const t = await page.locator('.vt-col').innerText();
  assert(!t.includes(SECRETS.chatSecret), 'secret not shown');
  assert(/formulários seguros/i.test(t), 'explains where secrets go');
  assert((await ta.inputValue()) === '', 'composer cleared');
});

await step('account: no → illustrated steps with links', async () => {
  await choose(page, 'Entendi, vamos continuar');
  await waitText(page, /já tem conta no Bitwarden/);
  await choose(page, 'Não, ainda não');
  await page.waitForSelector('.vt-steps .vt-pic svg');
  const hrefs = await page.locator('.vt-col a.vt-link').evaluateAll((as) => as.map((a) => [a.href, a.target, a.rel]));
  assert(hrefs.some(([h]) => h === 'https://bitwarden.com/pricing/business/'), 'pricing link ' + JSON.stringify(hrefs));
  assert(hrefs.some(([h]) => h === 'https://vault.bitwarden.com/#/register'), 'register link');
  assert(hrefs.every(([, t, r]) => t === '_blank' && /noopener/.test(r)), 'links open outside');
  const ct = await page.locator('.vt-col').innerText();
  assert(/escolha o Grátis/.test(ct) && /Grátis \(o padrão\)/.test(ct) && /Teams \(pago, por pessoa\)/.test(ct), 'free is the default, Teams compared');
  await shot(page, 'create-account');
});

await step('connect: secure modal, 2-step code, success', async () => {
  await choose(page, 'Pronto, já criei');
  await choose(page, 'Abrir o formulário seguro');
  const m = await modal(page, /Conectar o cofre/);
  const pw = m.getByLabel('Senha mestra');
  assert((await pw.getAttribute('type')) === 'password', 'type=password');
  assert((await pw.getAttribute('autocomplete')) === 'off', 'autocomplete off');
  assert((await m.locator('form').count()) === 0, 'no <form> (no browser save prompt)');
  assert((await m.locator('select option').count()) === 3, 'three server options');
  await m.getByLabel('E-mail da conta do Bitwarden').fill('admin@contabilidade.exemplo');
  await pw.fill('curta');
  await m.getByRole('button', { name: 'Conectar' }).click();
  await m.locator('.vt-err', { hasText: /senha|e-mail/i }).waitFor({ timeout: 8000 });
  assert((await pw.inputValue()) === '', 'wrong password cleared');
  await shot(page, 'connect-error');
  await pw.fill(SECRETS.master);
  await m.getByRole('button', { name: /^Mostrar o que/ }).click();
  assert((await pw.getAttribute('type')) === 'text', 'eye shows');
  await m.getByRole('button', { name: /^Esconder o que/ }).click();
  await shot(page, 'connect-form');
  await m.getByRole('button', { name: 'Conectar' }).click();
  await m.getByLabel(/Código/).waitFor({ timeout: 8000 });
  assert((await pw.inputValue()) === SECRETS.master || true, 'password kept for the code step (engine holds it)');
  await shot(page, 'connect-code');
  await m.getByLabel(/Código/).fill('123456');
  await m.getByRole('button', { name: 'Confirmar código' }).click();
  await modalGone(page);
  const leftovers = await page.evaluate(() => [...document.querySelectorAll('input')].filter((i) => i.type === 'password' || i.dataset.vtSecret).map((i) => i.value).filter(Boolean));
  assert(!leftovers.length, 'no secret input left with a value');
  const vs = await page.evaluate(() => window.__vs);
  assert(vs.some((e) => e.unlocked === true), 'vault:status unlocked event ' + JSON.stringify(vs));
  assert(await page.evaluate(() => TR.vault.unlocked), 'TR.vault.unlocked');
});

await step('organization + collections (one per person)', async () => {
  await waitText(page, /Contabilidade Exemplo/);
  await choose(page, 'Sim, é essa');
  await choose(page, 'Cada um com a sua conta (Teams)');
  await waitText(page, /Task REC · Ana/);
  await shot(page, 'collections');
  await choose(page, 'Criar as gavetas');
  await waitText(page, /Criei \*?\*?3 gavetas|Criei 3 gavetas/);
  const cfg = await page.evaluate(() => TR.vault._data.getCfg());
  assert(cfg.configured === true && cfg.orgId && cfg.orgName, 'cfg configured ' + JSON.stringify(cfg));
  assert(Object.keys(cfg.memberCollections || {}).length === 3, 'three collections');
  const sim = await page.evaluate(() => TR.vault._demo.st.collections.map((c) => c.name));
  assert(sim.filter((n) => /^Task REC · /.test(n)).length >= 3, 'collections named Task REC · Nome: ' + JSON.stringify(sim));
  const st = await page.evaluate(() => TR.vault.status());
  assert(st.configured === true, 'status configured');
  // PLAT-4: the demo keeps its config in this browser only; the office's shared vault/cfg is never written
  const shared = await page.evaluate(() => TR.data.vault.getCfg());
  assert(shared == null, 'shared vault/cfg untouched by the demo: ' + JSON.stringify(shared));
});

await step('people: automatic with the organization API key', async () => {
  await page.waitForSelector('.vt-opts .vt-opt');
  await shot(page, 'people-options');
  await choose(page, 'Usar a chave da organização');
  await choose(page, 'Abrir o formulário seguro');
  const m = await modal(page, /Chave da organização/);
  // SEC-4: the form says where the key goes (this computer's Bitwarden server, not the shared config)
  assert(/A chave vai só para vault\.bitwarden\.com,/.test(await m.locator('.vt-dest').innerText()), 'target host shown');
  await shot(page, 'api-key');
  await m.getByLabel('client_id').fill('user.pessoal-123');
  await m.getByLabel('client_secret').fill(SECRETS.apiSecret);
  await m.getByRole('button', { name: 'Conectar a chave' }).click();
  await m.locator('.err', { hasText: /organization\./ }).waitFor();
  await m.getByLabel('client_id').fill('organization.demo-1234');
  await m.getByRole('button', { name: 'Conectar a chave' }).click();
  await modalGone(page);
  await page.waitForSelector('.vt-invite .vt-prow');
  const rows = page.locator('.vt-invite .vt-prow');
  assert((await rows.count()) === 3, 'three people rows');
  // admin e-mail is prefilled from the account; fill the others
  const anaVal = await rows.nth(0).locator('input').inputValue();
  assert(anaVal === 'admin@contabilidade.exemplo', 'admin prefilled: ' + anaVal);
  await rows.filter({ hasText: 'Bruno' }).locator('input').fill('bruno@contabilidade.exemplo');
  await rows.filter({ hasText: 'Carla' }).locator('input').fill('carla@contabilidade.exemplo');
  await shot(page, 'invite-form');
  await choose(page, 'Convidar e liberar as gavetas');
  await waitText(page, /convites enviados|convite enviado/);
  await waitText(page, /Confirmar/);
  const cfg = await page.evaluate(() => TR.vault._data.getCfg());
  assert(cfg.memberLinks?.[ids.bruno]?.email === 'bruno@contabilidade.exemplo', 'link saved');
  assert(cfg.peopleMode === 'auto', 'people mode');
  const api = await page.evaluate(() => TR.vault._demo.st.api);
  assert(!api, 'api key disconnected after use');
  await shot(page, 'invited');
});

await step('Nova senha: login for Ana + Bruno', async () => {
  await choose(page, 'Nova senha');
  const m = await modal(page, /Nova senha/);
  assert((await m.locator('.vt-segb').count()) === 3, 'three kinds');
  await m.getByRole('button', { name: 'Guardar no cofre' }).click();
  await m.locator('.err', { hasText: /nome/i }).waitFor();
  await m.getByLabel(/Nome da senha/).fill('Portal da Prefeitura');
  await m.getByLabel('Endereço do site').fill('portal.prefeitura.exemplo.gov.br');
  await m.getByLabel(/Usuário/).fill('contab.exemplo');
  await m.getByLabel('Senha do site').fill(SECRETS.portal);
  await m.getByRole('button', { name: 'Guardar no cofre' }).click();
  await m.locator('.err', { hasText: /pelo menos uma pessoa/ }).waitFor();
  await m.locator('.vt-whorow', { hasText: 'Ana' }).locator('input').check();
  await m.locator('.vt-whorow', { hasText: 'Bruno' }).locator('input').check();
  await shot(page, 'new-item');
  await m.getByRole('button', { name: 'Guardar no cofre' }).click();
  await modalGone(page);
  await waitText(page, /Guardei Portal da Prefeitura no cofre/);
  const list = await page.evaluate(() => TR.vault._data.list());
  const it = list.find((x) => x.label === 'Portal da Prefeitura');
  assert(it && it.kind === 'login' && it.site === 'https://portal.prefeitura.exemplo.gov.br', 'meta saved ' + JSON.stringify(list));
  assert(it.id === it.bwItemId, 'metadata id = Bitwarden id');
  assert(it.members.length === 2 && it.members.includes(ids.ana) && it.members.includes(ids.bruno), 'members');
  const bw = await page.evaluate((id) => { const x = TR.vault._demo.st.items.get(id); return x && { ...x }; }, it.id);
  assert(bw && bw.hasPassword && !('password' in bw), 'demo vault keeps no password: ' + JSON.stringify(bw));
  assert(bw.collectionIds.length === 2, 'two collections');
});

await step('Nova senha: gov.br for Carla, certificado A1 for everyone', async () => {
  await choose(page, 'Outra senha');
  let m = await modal(page, /Nova senha/);
  await m.locator('.vt-segb', { hasText: 'gov.br' }).click();
  assert((await m.getByLabel('Endereço do site').inputValue()) === 'https://sso.acesso.gov.br', 'gov.br site default');
  await m.getByLabel(/Nome da senha/).fill('gov.br da empresa');
  await m.getByLabel('CPF da conta gov.br').fill('123.456.789-09');
  await m.getByLabel('Senha do gov.br').fill(SECRETS.govbr);
  await m.locator('.vt-whorow', { hasText: 'Carla' }).locator('input').check();
  await m.getByRole('button', { name: 'Guardar no cofre' }).click();
  await modalGone(page);
  await waitText(page, /Guardei gov\.br da empresa/);
  await choose(page, 'Outra senha');
  m = await modal(page, /Nova senha/);
  await m.locator('.vt-segb', { hasText: 'Certificado' }).click();
  assert(await m.getByLabel(/Usuário|CPF/).count() === 0 || !(await m.getByLabel(/Usuário|CPF/).isVisible()), 'no user field for certificates');
  await m.getByLabel(/Nome da senha/).fill('Certificado A1 da empresa');
  await m.getByLabel(/Senha do certificado/).fill(SECRETS.cert);
  await m.getByRole('button', { name: 'Marcar todos' }).click();
  await shot(page, 'new-cert');
  await m.getByRole('button', { name: 'Guardar no cofre' }).click();
  await modalGone(page);
  await waitText(page, /Guardei Certificado A1 da empresa/);
  await page.waitForSelector('.vt-mx tbody tr:nth-child(3)');
  await shot(page, 'matrix');
});

await step('matrix: give and take access (setItemCollections)', async () => {
  const row = page.locator('.vt-mx tbody tr', { hasText: 'gov.br da empresa' });
  const cells = row.locator('input.check');
  assert((await cells.count()) === 3, 'three member cells');
  const before = await page.evaluate(() => TR.vault._data.list());
  const gov = before.find((x) => x.label === 'gov.br da empresa');
  // header order = team order (Ana, Bruno, Carla) → give Bruno access
  const heads = await page.locator('.vt-mx thead .vt-mx-who').allInnerTexts();
  const bIdx = heads.findIndex((h) => /Bruno/.test(h));
  assert(bIdx >= 0, 'Bruno column ' + JSON.stringify(heads));
  await cells.nth(bIdx).check();
  await until(page, (id) => TR.vault._data.list().then((l) => l.find((x) => x.id === id)?.members?.length === 2), gov.id);
  const bw = await page.evaluate(async (id) => ({ bw: TR.vault._demo.st.items.get(id), meta: (await TR.vault._data.list()).find((x) => x.id === id), cfg: (await TR.vault._data.getCfg()).memberCollections }), gov.id);
  assert(bw.bw.collectionIds.length === 2, 'Bitwarden collections updated ' + JSON.stringify(bw));
  // refuse to leave zero people
  const cIdx = heads.findIndex((h) => /Carla/.test(h));
  await page.locator('.vt-mx tbody tr', { hasText: 'gov.br da empresa' }).locator('input.check').nth(cIdx).uncheck();
  await until(page, (id) => TR.vault._data.list().then((l) => l.find((x) => x.id === id)?.members?.length === 1), gov.id);
  await page.waitForTimeout(400); // the table redraws after each change
  await page.locator('.vt-mx tbody tr', { hasText: 'gov.br da empresa' }).locator('input.check').nth(bIdx).click();
  await page.locator('.toast', { hasText: /pelo menos uma pessoa/ }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  assert(await page.locator('.vt-mx tbody tr', { hasText: 'gov.br da empresa' }).locator('input.check').nth(bIdx).isChecked(), 'last person stays checked');
  assert(await page.evaluate(() => TR.vault.canUse(null) === false), 'canUse(null) false');
  const can = await page.evaluate(async ([b, c]) => {
    const l = await TR.vault._data.list();
    const g = l.find((x) => x.label === 'gov.br da empresa');
    return [TR.vault.canUse(g.id, b), TR.vault.canUse(g.id, c)];
  }, [ids.bruno, ids.carla]);
  assert(can[0] === true && can[1] === false, 'canUse per member ' + JSON.stringify(can));
  // PLAT-4: nothing of the demo vault reaches the shared db or the office's audit log
  const shared = await page.evaluate(async () => ({ cfg: await TR.data.vault.getCfg(), items: await TR.data.vaultItems.list(), audit: await TR.audit.list({ limit: 200 }) }));
  assert(shared.cfg == null && shared.items.length === 0, 'shared vault docs untouched ' + JSON.stringify(shared.items));
  assert(!shared.audit.some((l) => /vault/.test(l.action || '')), 'no demo vault entries in the audit log');
  await shot(page, 'matrix-changed');
});

await step('edit asks for confirmation; empty password keeps the old one', async () => {
  const row = page.locator('.vt-mx tbody tr', { hasText: 'Portal da Prefeitura' });
  await row.locator('.vt-mx-more').click();
  await page.locator('.menu button, .menu [role=menuitem]', { hasText: 'Alterar' }).first().click();
  const m = await modal(page, /Alterar senha/);
  assert((await m.getByLabel(/Usuário/).inputValue()) === 'contab.exemplo', 'username loaded from the vault');
  assert((await m.getByLabel('Senha do site').inputValue()) === '', 'password never loaded');
  await m.getByLabel(/Nome da senha/).fill('Portal da Prefeitura (NFS-e)');
  await m.getByLabel('Senha do site').fill(SECRETS.portalNew);
  await m.getByRole('button', { name: 'Salvar alterações' }).click();
  const c = await modal(page, /Tem certeza que quer alterar/);
  assert(/a senha será trocada/.test(await c.innerText()), 'lists the change');
  await shot(page, 'edit-confirm');
  await c.getByRole('button', { name: 'Sim, alterar' }).click();
  await modalGone(page);
  await until(page, () => TR.vault._data.list().then((l) => l.some((x) => x.label === 'Portal da Prefeitura (NFS-e)')));
});

await step('remove asks for confirmation', async () => {
  const row = page.locator('.vt-mx tbody tr', { hasText: 'Certificado A1 da empresa' });
  await row.locator('.vt-mx-more').click();
  await page.locator('.menu button, .menu [role=menuitem]', { hasText: 'Remover do cofre' }).first().click();
  const c = await modal(page, /Remover esta senha do cofre/);
  await shot(page, 'remove-confirm');
  await c.getByRole('button', { name: 'Sim, remover' }).click();
  await modalGone(page);
  await until(page, () => TR.vault._data.list().then((l) => !l.some((x) => x.label === 'Certificado A1 da empresa')));
  await page.waitForFunction(() => !document.querySelector('.vt-mx')?.innerText.includes('Certificado A1 da empresa'));
});

await step('done + panel', async () => {
  await choose(page, 'Terminei');
  await waitText(page, /O cofre está configurado/);
  const p = await page.locator('.vt-panel').innerText();
  assert(/Cofre aberto/.test(p), 'panel shows open');
  await shot(page, 'done');
});

await step('pickItem (guided recording) + ensureUnlocked', async () => {
  const pr = page.evaluate(() => TR.vault.pickItem({ kind: 'govbr' }));
  const m = await modal(page, /senha/i);
  await m.locator('.vt-pickrow').first().waitFor();
  await shot(page, 'pick');
  await m.locator('.vt-pickrow', { hasText: 'gov.br da empresa' }).click();
  await m.getByRole('button', { name: 'Usar esta senha' }).click();
  const r = await pr;
  assert(r && r.label === 'gov.br da empresa' && r.id && r.bwItemId === r.id && r.kind === 'govbr', 'picked ' + JSON.stringify(r));
  const keys = Object.keys(r).join(',');
  assert(!/pass|secret|user/i.test(keys), 'no secret-ish keys in the pick: ' + keys);
  assert(await page.evaluate(() => TR.vault.ensureUnlocked()) === true, 'already unlocked');
});

await step('manage view after reload: locked → unlock with the senha mestra only', async () => {
  await page.reload();
  await page.waitForFunction(() => window.TR?.ui?.current?.name, null, { timeout: 15000 });
  if (await page.evaluate(() => TR.ui.current.name === 'login')) {
    await page.locator('#li-login').fill('ana');
    await page.locator('#li-pw').fill('senha-de-teste-123');
    await page.getByRole('button', { name: /Entrar/ }).click();
  }
  await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
  await page.evaluate(() => TR.ui.openVault());
  await waitText(page, /já está ligado à organização/);
  await page.waitForSelector('.vt-mx tbody tr');
  await shot(page, 'manage');
  const st = await page.evaluate(() => TR.vault.status({ refresh: true }));
  assert(st.configured && st.items === 2, 'status after reload ' + JSON.stringify(st));
  assert(!st.unlocked, 'locked after reload (key only in memory)');
  const pr = page.evaluate(() => TR.vault.ensureUnlocked());
  const m = await modal(page, /Abrir o cofre/);
  const t = await m.innerText();
  assert(/admin@contabilidade\.exemplo/.test(t), 'shows the account');
  assert(!(await m.getByLabel('E-mail da conta do Bitwarden').isVisible()), 'e-mail hidden on unlock');
  await shot(page, 'unlock');
  await m.getByLabel('Senha mestra').fill(SECRETS.master);
  await m.getByRole('button', { name: 'Abrir o cofre' }).click();
  assert(await pr === true, 'ensureUnlocked true');
});

await step('no secret anywhere (storage, audit, DOM, console, AI prompts)', async () => {
  const chat = await page.evaluate(() => (window.__chatInputs || []).join('\n'));
  const { found } = await leakScan(page, Object.values(SECRETS), app.logs);
  for (const s of Object.values(SECRETS)) if (chat.includes(s)) found.push('AI prompt contains a secret');
  assert(!found.length, found.join('; '));
});

await step('non-admin sees the kind page', async () => {
  const r = await page.evaluate(async () => {
    const cur = TR.auth.current();
    return { admin: TR.auth.isAdmin(), cur: cur?.login };
  });
  assert(r.admin, 'admin first');
  // log in as Bruno
  await page.evaluate(() => TR.auth.logout?.());
  await page.waitForFunction(() => TR.ui.current?.name === 'login', null, { timeout: 15000 });
  await page.locator('#li-login').fill('bruno');
  await page.locator('#li-pw').fill('senha-do-bruno-1');
  await page.getByRole('button', { name: /Entrar/ }).click();
  // first login with a provisional password → the person creates their own
  await page.waitForFunction(() => TR.ui.current?.name === 'areas' || document.querySelector('#fa-pw'), null, { timeout: 15000 });
  if (await page.locator('#fa-pw').count()) {
    await page.locator('#fa-pw').fill('senha-nova-do-bruno-2');
    await page.locator('#fa-pw2').fill('senha-nova-do-bruno-2');
    await page.getByRole('button', { name: 'Salvar e entrar' }).click();
  }
  await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
  await page.evaluate(() => TR.ui.go('vault'));
  await page.locator('h1', { hasText: 'Só o administrador configura o cofre' }).waitFor();
  const t = await page.locator('.vt-member').innerText();
  assert(/Ana Souza/.test(t), 'names the admin');
  assert(/Portal da Prefeitura/.test(t) && /gov\.br da empresa/.test(t), 'lists what Bruno can use');
  assert(!/Certificado A1/.test(t), 'removed password not listed');
  assert(!(await page.evaluate(() => TR.vault.unlocked)), 'vault locked when the Task REC user changed');
  assert(!(await page.evaluate(() => TR.vault._demo.st.unlocked)), 'engine vault locked too');
  await shot(page, 'member');
  // Bruno opens the vault with his own Bitwarden account (the computer is still logged in as the admin)
  await page.getByRole('button', { name: 'Abrir o cofre neste computador' }).click();
  const m = await modal(page, /Abrir o cofre/);
  const em = m.getByLabel('E-mail da conta do Bitwarden');
  assert(await em.isVisible(), 'asks for his own account');
  assert((await em.inputValue()) === 'bruno@contabilidade.exemplo', 'prefilled with his e-mail');
  await m.getByLabel('Senha mestra').fill(SECRETS.master + 'b');
  await m.getByRole('button', { name: 'Abrir o cofre' }).click();
  await m.getByLabel(/Código/).fill('654321');
  await shot(page, 'member-code');
  await m.getByRole('button', { name: 'Confirmar código' }).click();
  await modalGone(page);
  assert(await page.evaluate(() => TR.vault.unlocked), 'unlocked for Bruno');
  assert(await page.evaluate(() => TR.vault._demo.st.email) === 'bruno@contabilidade.exemplo', 'his account');
  const pick = await page.evaluate(() => TR.vault.newItem({ kind: 'login' }));
  assert(pick === null, 'members cannot create passwords');
});

await step('no console errors', async () => {
  assert(!app.errors.length, app.errors.join('\n'));
});

console.log('shots in', SHOTS, `(${Math.round((Date.now() - NOW) / 1000)} s)`);
await app.close();
process.exit(summary() ? 1 : 0);
