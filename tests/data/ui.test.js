/* End-to-end UI flows of the data node: setup, login, team, first access, history, versions,
 * deactivate/reactivate, provisional password reset, login lock, session persistence/expiry. Screenshots in tests/data/shots/. node tests/data/ui.test.js */
const { check, summary, launch, shot, startAsync, modalButton, waitView, chromium } = require('./lib');
const settle = (page, ms = 350) => page.waitForTimeout(ms);
async function menuPick(page, label) {
  await page.click('.tr-user');
  await page.locator('.menu .menu-item', { hasText: label }).first().click();
}
async function login(page, user, pw) {
  await waitView(page, 'login');
  await page.fill('#li-login', user);
  await page.fill('#li-pw', pw);
  await page.click('.dt-auth-card button[type=submit]');
}

async function flows(mode, browser) {
  console.log(`\n== UI flows (${mode}) ==`);
  const { page, errors, close } = await launch(mode, { browser, serve: true });
  const S = mode === 'local';
  await waitView(page, 'setup');
  if (S) await shot(page, 'setup');
  // empty submit → friendly field error
  await page.click('.dt-auth-card button[type=submit]');
  await settle(page, 150);
  let errs = await page.locator('.field.invalid .err').allInnerTexts();
  check(`[${mode}] setup: empty form shows a friendly error`, errs.length && /senha|empresa/i.test(errs.join(' ')), errs);
  await page.fill('#su-company', 'Horizonte Contabilidade');
  await page.fill('#su-name', 'Rebeca Souza');
  const sugg = await page.inputValue('#su-login');
  check(`[${mode}] setup: user name suggested from the name`, sugg === 'rebeca', sugg);
  await page.fill('#su-dept', 'Contábil');
  await page.fill('#su-pw', 'cafe com leite');
  await page.fill('#su-pw2', 'cafe com leitx');
  await page.click('.dt-auth-card button[type=submit]');
  await settle(page, 150);
  errs = await page.locator('.field.invalid .err').allInnerTexts();
  check(`[${mode}] setup: mismatched passwords explained`, errs.some((e) => e.includes('não estão iguais')), errs);
  if (S) await shot(page, 'setup-error');
  await page.fill('#su-pw2', 'cafe com leite');
  await page.click('.dt-auth-card button[type=submit]');
  await waitView(page, 'areas', 15000);
  const hdr = await page.locator('.tr-user .name').innerText();
  check(`[${mode}] setup → logged in on Áreas, header shows the admin`, hdr === 'Rebeca Souza', hdr);

  // ---- team ----
  await menuPick(page, 'Equipe');
  await waitView(page, 'team');
  await page.locator('.dt-member').first().waitFor();
  check(`[${mode}] team lists the admin with "Você"`, (await page.locator('.dt-member').first().innerText()).includes('Você'));
  await page.click('.dt-team .page-head .btn-primary');
  await page.locator('.modal input').first().waitFor();
  await settle(page, 200);
  await page.locator('.modal input').nth(0).fill('Paulo Lima');
  await page.locator('.modal input').nth(2).fill('Fiscal');
  const autoLogin = await page.locator('.modal input').nth(1).inputValue();
  check(`[${mode}] add person: login suggested`, autoLogin === 'paulo', autoLogin);
  await settle(page);
  if (S) await shot(page, 'team-add');
  await (await modalButton(page, 'Adicionar')).click();
  await page.locator('.dt-cred').waitFor();
  const provisional = (await page.locator('.dt-cred b').nth(1).innerText()).trim();
  check(`[${mode}] credentials shown once (usuário + senha provisória)`, /^[a-z]+-\d{4}-[a-z]+$/.test(provisional), provisional);
  await settle(page);
  if (S) await shot(page, 'team-credentials');
  await (await modalButton(page, 'Pronto')).click();
  await page.locator('.dt-member', { hasText: 'Paulo Lima' }).waitFor();
  // duplicate login
  await page.click('.dt-team .page-head .btn-primary');
  await page.locator('.modal input').first().waitFor();
  await settle(page, 200);
  await page.locator('.modal input').nth(0).fill('Paulo Santos');
  await page.locator('.modal input').nth(1).fill('paulo');
  await (await modalButton(page, 'Adicionar')).click();
  await page.locator('.modal .field.invalid .err').first().waitFor({ timeout: 5000 }).catch(() => {});
  const dup = await page.locator('.modal .field.invalid .err').allInnerTexts();
  check(`[${mode}] duplicate user name is refused kindly`, dup.some((e) => e.includes('Já existe alguém com o usuário')), dup);
  await (await modalButton(page, 'Cancelar')).click();
  // last admin protection: demote self
  await page.locator('.dt-member', { hasText: 'Rebeca' }).locator('button[aria-label^="Mais opções"]').click();
  await page.locator('.menu .menu-item', { hasText: 'Editar cadastro' }).click();
  await page.locator('.modal .dt-role', { hasText: 'Membro' }).click();
  await (await modalButton(page, 'Salvar')).click();
  await settle(page, 200);
  const la = await page.locator('.modal .dt-alert').innerText().catch(() => '');
  check(`[${mode}] the last active admin cannot be demoted`, la.includes('pelo menos um administrador'), la);
  await (await modalButton(page, 'Cancelar')).click();
  await settle(page);
  if (S) await shot(page, 'team');

  // data for history: area + task by Rebeca
  const ids = await page.evaluate(async () => {
    const a = await TR.data.areas.create({ name: 'Fiscal', icon: 'receipt' });
    const t = await TR.data.tasks.create(a.id, { title: 'Emitir certidão do IPTU' });
    await TR.data.tasks.finalize(t.id, { destFolder: { path: 'C:\\Certidões', label: 'Certidões', kind: 'local' } });
    return { areaId: a.id, taskId: t.id };
  });

  // ---- logout → login as Paulo with provisional password ----
  await menuPick(page, 'Sair');
  await waitView(page, 'login');
  await settle(page);
  if (S) await shot(page, 'login');
  await login(page, 'joao', 'qualquer coisa');
  await settle(page, 300);
  errs = await page.locator('.field.invalid .err').allInnerTexts();
  check(`[${mode}] login: unknown user explained`, errs.some((e) => e.includes('Não encontramos o usuário “joao”')), errs);
  await login(page, 'Paulo', 'errada123');
  await settle(page, 600);
  errs = await page.locator('.field.invalid .err').allInnerTexts();
  check(`[${mode}] login: wrong password explained (case-insensitive user)`, errs.some((e) => e.includes('A senha não confere')), errs);
  if (S) await shot(page, 'login-error');
  await page.click('.dt-forgot');
  await page.locator('.modal', { hasText: 'Esqueci minha senha' }).waitFor();
  const forgot = await page.locator('.modal').last().innerText();
  check(`[${mode}] forgot password names the admin`, forgot.includes('Rebeca Souza'), forgot);
  await (await modalButton(page, 'Entendi')).click();
  await page.fill('#li-pw', provisional);
  await page.click('.dt-auth-card button[type=submit]');
  await page.locator('#fa-pw').waitFor({ timeout: 8000 });
  await settle(page);
  if (S) await shot(page, 'first-access');
  await page.fill('#fa-pw', provisional);
  await page.fill('#fa-pw2', provisional);
  await page.click('.dt-auth-card button[type=submit]');
  await settle(page, 600);
  errs = await page.locator('.field.invalid .err').allInnerTexts();
  check(`[${mode}] first access: must differ from the provisional`, errs.some((e) => e.includes('diferente da provisória')), errs);
  await page.fill('#fa-pw', 'paulo senha nova');
  await page.fill('#fa-pw2', 'paulo senha nova');
  await page.click('.dt-auth-card button[type=submit]');
  await waitView(page, 'areas', 15000);
  check(`[${mode}] first access → logged in as Paulo`, (await page.locator('.tr-user .name').innerText()) === 'Paulo Lima');
  // member cannot manage the team
  await page.evaluate(() => TR.ui.go('team'));
  await waitView(page, 'team');
  check(`[${mode}] member sees the "only admin" note on Equipe`, (await page.locator('.dt-team').innerText()).includes('Só quem é administrador'));
  // Paulo changes the task (confirm)
  const h = await startAsync(page, `(id) => TR.data.tasks.change(id, { destFolder: { path: '\\\\\\\\servidor\\\\fiscal', label: 'Fiscal', kind: 'rede' } })`, ids.taskId);
  await (await modalButton(page, 'Sim, alterar')).click();
  await h.wait();
  await page.evaluate(async (id) => TR.data.tasks.change(id, { title: 'Emitir certidão negativa do IPTU' }, { confirm: false }), ids.taskId);

  // ---- back to Rebeca: history ----
  await menuPick(page, 'Sair');
  await login(page, 'rebeca', 'cafe com leite');
  await waitView(page, 'areas', 15000);
  await menuPick(page, 'Histórico');
  await waitView(page, 'history');
  await page.locator('.dt-hline').first().waitFor();
  const lines = await page.locator('.dt-hline .dt-htext').allInnerTexts();
  check(`[${mode}] history: readable pt-BR line for Paulo's change`, lines.some((l) => l.startsWith('Paulo Lima alterou a tarefa Emitir certidão do IPTU — mudou a pasta de destino para “Fiscal”')), lines);
  check(`[${mode}] history: team and login lines`, lines.some((l) => l.includes('Rebeca Souza adicionou Paulo Lima à equipe')) && lines.some((l) => l.includes('Paulo Lima entrou no Task REC')), lines);
  check(`[${mode}] history: grouped under "Hoje"`, (await page.locator('.dt-day').first().innerText()).toLowerCase() === 'hoje');
  await settle(page);
  if (S) await shot(page, 'history');
  // filter: person = Paulo
  const paulo = await page.evaluate(() => TR.auth.members().find((m) => m.login === 'paulo').id);
  await page.selectOption('.dt-f-person', paulo);
  await settle(page, 150);
  const pl = await page.locator('.dt-hline .dt-htext').allInnerTexts();
  check(`[${mode}] history filter by person`, pl.length >= 3 && pl.every((l) => l.startsWith('Paulo Lima')), pl);
  await page.selectOption('.dt-f-person', '');
  await page.selectOption('.dt-f-target', 't:' + ids.taskId);
  await settle(page, 150);
  const tl = await page.locator('.dt-hline .dt-htext').allInnerTexts();
  check(`[${mode}] history filter by task`, tl.length === 3 && tl.every((l) => l.includes('tarefa')), tl);
  await page.selectOption('.dt-f-target', 'a:' + ids.areaId);
  await settle(page, 150);
  const al = await page.locator('.dt-hline .dt-htext').allInnerTexts();
  check(`[${mode}] history filter by area`, al.length === 4 && al.some((l) => l.includes('criou a área Fiscal')), al);
  await page.selectOption('.dt-f-period', 'today');
  await settle(page, 300);
  check(`[${mode}] history period filter keeps today's lines`, (await page.locator('.dt-hline').count()) === 4);

  // ---- versions modal from history ----
  await page.locator('.dt-hline', { hasText: 'mudou a pasta de destino' }).locator('button', { hasText: 'Versões' }).click();
  await page.locator('.dt-vrow').first().waitFor();
  const rows = await page.locator('.dt-vrow').allInnerTexts();
  check(`[${mode}] versions modal lists 3 versions, newest first, with "Atual" and "Original"`, rows.length === 3 && rows[0].includes('Versão 3') && rows[0].includes('Atual') && rows[2].includes('Original'), rows);
  check(`[${mode}] versions show what changed`, rows[1].includes('O que mudou: pasta de destino') && rows[0].includes('O que mudou: nome'), rows);
  await settle(page);
  if (S) await shot(page, 'versions');
  await page.locator('.dt-vrow[data-n="2"] button', { hasText: 'Voltar para esta versão' }).click();
  await page.locator('.modal', { hasText: 'Tem certeza que quer alterar esta tarefa?' }).waitFor();
  await settle(page);
  if (S) await shot(page, 'versions-confirm');
  await (await modalButton(page, 'Sim, voltar para esta versão')).click();
  await page.locator('.dt-vrow[data-n="4"]').waitFor();
  const t4 = await page.evaluate(async (id) => { const t = await TR.data.tasks.get(id); return { v: t.version, title: t.title, folder: t.destFolder.label }; }, ids.taskId);
  check(`[${mode}] "Voltar para esta versão" → version 4 = content of version 2`, t4.v === 4 && t4.title === 'Emitir certidão do IPTU' && t4.folder === 'Fiscal', t4);
  await page.locator('.modal-foot .dt-orig').click();
  await (await modalButton(page, 'Sim, voltar à original')).click();
  await page.locator('.dt-vrow[data-n="5"]').waitFor();
  const t5 = await page.evaluate(async (id) => { const t = await TR.data.tasks.get(id); return { v: t.version, folder: t.destFolder.label }; }, ids.taskId);
  check(`[${mode}] "Voltar à versão original" → version 5 = original content`, t5.v === 5 && t5.folder === 'Certidões', t5);
  await settle(page, 400);
  if (S) await shot(page, 'versions-after');
  await (await modalButton(page, 'Fechar')).click();

  // ---- deactivate Paulo ----
  await menuPick(page, 'Equipe');
  await waitView(page, 'team');
  await page.locator('.dt-member', { hasText: 'Paulo' }).locator('button[aria-label^="Mais opções"]').click();
  await page.locator('.menu .menu-item', { hasText: 'Desativar acesso' }).click();
  await (await modalButton(page, 'Sim, desativar')).click();
  await page.locator('.dt-member.off', { hasText: 'Paulo' }).waitFor();
  check(`[${mode}] deactivated member marked "Desativado"`, (await page.locator('.dt-member.off').innerText()).includes('Desativado'));
  await menuPick(page, 'Sair');
  await login(page, 'paulo', 'paulo senha nova');
  await settle(page, 600);
  const dl = await page.locator('.dt-alert').innerText();
  check(`[${mode}] deactivated member cannot log in`, dl.includes('Este acesso foi desativado'), dl);

  // ---- session: persists on reload, expires after 12 h idle ----
  await login(page, 'rebeca', 'cafe com leite');
  await waitView(page, 'areas', 15000);
  await page.reload();
  await waitView(page, 'areas', 15000);
  check(`[${mode}] session survives a reload`, (await page.locator('.tr-user .name').innerText()) === 'Rebeca Souza');
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('taskrec.session')); s.at = Date.now() - 13 * 3600 * 1000; localStorage.setItem('taskrec.session', JSON.stringify(s)); });
  await page.reload();
  await waitView(page, 'login', 15000);
  check(`[${mode}] session expires after 12 h without use`, await page.evaluate(() => !TR.auth.current() && !localStorage.getItem('taskrec.session')));
  // the session key holds no secret
  await login(page, 'rebeca', 'cafe com leite');
  await waitView(page, 'areas', 15000);
  const sess = await page.evaluate(() => localStorage.getItem('taskrec.session'));
  check(`[${mode}] session stores only member id and timestamps`, !/cafe|pbkdf2|hash/i.test(sess) && Object.keys(JSON.parse(sess)).sort().join() === 'at,memberId,startedAt', sess);
  // idle expiry while the app is open
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('taskrec.session')); s.at = Date.now() - 13 * 3600 * 1000; localStorage.setItem('taskrec.session', JSON.stringify(s)); document.dispatchEvent(new Event('visibilitychange')); });
  await waitView(page, 'login', 15000);
  check(`[${mode}] open app returns to login when the session goes idle`, await page.evaluate(() => !TR.auth.current()));

  // ---- admin reactivates Paulo and gives him a provisional password ----
  await login(page, 'rebeca', 'cafe com leite');
  await waitView(page, 'areas', 15000);
  await menuPick(page, 'Equipe');
  await waitView(page, 'team');
  const pauloRow = () => page.locator('.dt-member', { hasText: 'Paulo' });
  await pauloRow().locator('button[aria-label^="Mais opções"]').click();
  await page.locator('.menu .menu-item', { hasText: 'Reativar acesso' }).click();
  await (await modalButton(page, 'Sim, reativar')).click();
  await page.locator('.dt-member:not(.off)', { hasText: 'Paulo' }).waitFor();
  check(`[${mode}] reactivated member is "Ativo" again`, (await pauloRow().innerText()).includes('Ativo'));
  await pauloRow().locator('button[aria-label^="Mais opções"]').click();
  await page.locator('.menu .menu-item', { hasText: 'Criar senha provisória' }).click();
  await (await modalButton(page, 'Criar senha')).click();
  await page.locator('.dt-cred').waitFor();
  const prov2 = (await page.locator('.dt-cred b').nth(1).innerText()).trim();
  await (await modalButton(page, 'Pronto')).click();
  await menuPick(page, 'Sair');
  await login(page, 'paulo', 'paulo senha nova');
  await settle(page, 600);
  const oldPw = await page.locator('.field.invalid .err').allInnerTexts();
  check(`[${mode}] after a reset the old password stops working`, oldPw.some((e) => e.includes('A senha não confere')), oldPw);
  await page.fill('#li-pw', prov2);
  await page.click('.dt-auth-card button[type=submit]');
  await page.locator('#fa-pw').waitFor({ timeout: 8000 });
  check(`[${mode}] provisional password leads to "create your own password"`, (await page.locator('.dt-auth-title').innerText()).includes('Paulo'));

  // ---- 5 wrong passwords in a row → short lock with a friendly message ----
  const codes = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 5; i++) { try { await TR.auth.login('rebeca', 'errada ' + i); out.push('ok'); } catch (e) { out.push(e.code); } }
    try { await TR.auth.login('rebeca', 'cafe com leite'); out.push('ok'); } catch (e) { out.push(e.code); }
    return out;
  });
  check(`[${mode}] 5 wrong passwords lock the user for a while (even the right one waits)`, codes.slice(0, 5).every((c) => c === 'field:password') && codes[5] === 'locked', codes);

  check(`[${mode}] no console errors`, errors.length === 0, errors);
  await close();
}

async function guarded(mode, browser) {
  try { await flows(mode, browser); } catch (e) { check(`[${mode}] flow ran to the end`, false, String(e && e.message || e).split('\n')[0]); }
}
(async () => {
  const browser = await chromium.launch();
  const only = process.env.TR_MODE;
  if (!only || only === 'local') await guarded('local', browser);
  if (!only || only === 'mock') await guarded('mock', browser);
  await browser.close();
  process.exit(summary() ? 1 : 0);
})();
