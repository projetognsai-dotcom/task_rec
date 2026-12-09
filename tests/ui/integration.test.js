/* ui node — integration with the real TR.store/TR.data/TR.auth (full build, no stubs).
 * Run: node tests/ui/integration.test.js. Skips steps whose module is missing from the build. */
const { chromium } = require('playwright');
const assert = require('assert');
const L = require('./lib');

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', e.message.split('\n')[0]); }
}

(async () => {
  const b = L.build();
  const browser = await chromium.launch();
  const { page, errors, ctx } = await L.open(browser, b.full, { withStub: false });
  const has = await page.evaluate(() => ({ data: !!window.TR?.data, auth: !!window.TR?.auth, store: !!window.TR?.store }));
  console.log('modules:', has);
  if (!has.auth || !has.data) { console.log('data/auth not in the build yet: skipping'); await browser.close(); return; }

  await step('first run: setup view without header', async () => {
    await page.waitForFunction(() => TR.ui.current?.name === 'setup', null, { timeout: 8000 });
    assert.equal(await page.locator('#app.no-header').count(), 1);
  });
  await step('setup → areas with header, company name from setup', async () => {
    await page.locator('#su-company').fill('Horizonte Contabilidade');
    await page.locator('#su-name').fill('Rebeca Souza');
    await page.locator('#su-login').fill('rebeca');
    await page.locator('#su-dept').fill('Contábil');
    await page.locator('#su-pw').fill('senha-forte-123');
    await page.locator('#su-pw2').fill('senha-forte-123');
    await page.getByRole('button', { name: /Criar e entrar/ }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
    await page.waitForSelector('.ar.add');
    assert.equal(await page.locator('#app.no-header').count(), 0);
    assert.match(await page.locator('.tr-header').textContent(), /Horizonte Contabilidade/);
    assert.match(await page.locator('.tr-user .name').textContent(), /Rebeca Souza/);
    await L.shot(page, 'int-01-areas-empty');
  });
  await step('create area + open it (empty tasks)', async () => {
    await page.locator('.ar.add').click();
    await page.locator('.modal input.input').fill('Contábil');
    await page.locator('.modal .btn-primary').click();
    await page.waitForSelector('.ar[data-id]');
    await page.locator('.ar[data-id] .open').first().click();
    await page.waitForSelector('.empty h3');
    assert.match(await page.locator('.empty h3').textContent(), /Nenhuma tarefa gravada/);
    await L.shot(page, 'int-02-tasks-empty');
  });
  await step('tasks: a ready task created through TR.data shows up; rename asks confirmation', async () => {
    const areaId = await page.evaluate(() => TR.ui.current.params.areaId);
    await page.evaluate(async (areaId) => {
      const t = await TR.data.tasks.create(areaId, { title: 'Emitir certidão negativa', desc2: 'Emite a CND de cada cliente e salva o PDF.' });
      await TR.data.tasks.finalize(t.id, { category: 'Certidões', descFull: 'Emite a CND municipal de cada cliente e salva o PDF na pasta.' });
    }, areaId);
    await page.waitForSelector('.tk[data-id]', { timeout: 5000 });
    await page.locator('.tk[data-id]').hover();
    await page.locator('.tk .morebtn').click();
    await page.locator('.menu-item', { hasText: 'Renomear' }).click();
    await page.locator('.modal input').fill('emitir CND do IPTU');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal h2:has-text("Tem certeza")');
    await L.shot(page, 'int-03-confirm');
    await page.locator('.modal .btn-primary').click();
    await page.waitForFunction(() => document.querySelector('.tk h4')?.textContent === 'Emitir CND do IPTU', null, { timeout: 5000 });
  });
  await step('settings: accent saved in cfg and applied after reload', async () => {
    await page.evaluate(() => TR.ui.go('settings'));
    await page.waitForSelector('.set-card');
    await page.locator('.color-row [data-color="#1f9d55"]').click();
    await page.waitForTimeout(400);
    assert.equal((await page.evaluate(() => TR.data.cfg.get())).accent, '#1f9d55');
    await page.reload();
    await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#1f9d55');
  });
  await step('Sair → login view → Entrar → areas', async () => {
    await page.locator('.tr-user').click();
    await page.locator('.menu-item', { hasText: 'Sair' }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'login', null, { timeout: 8000 });
    await L.shot(page, 'int-04-login');
    await page.locator('#li-login').fill('rebeca');
    await page.locator('#li-pw').fill('senha-forte-123');
    await page.getByRole('button', { name: /^Entrar/ }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 10000 });
    await page.waitForSelector('.ar[data-id]');
  });
  await step('user menu: Equipe / Histórico open the real views', async () => {
    await page.locator('.tr-user').click();
    await page.locator('.menu-item', { hasText: 'Equipe' }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'team');
    assert.equal(await page.locator('.tr-header').count(), 1, 'one header only');
    await L.shot(page, 'int-05-team');
    await page.locator('.tr-user').click();
    await page.locator('.menu-item', { hasText: 'Histórico' }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'history');
    await L.shot(page, 'int-06-history');
  });
  const mine = errors.filter((e) => /05-ui|30-home|31-tasks|99-boot/.test(e));
  console.log('console errors:', errors.length, '(from ui files:', mine.length + ')');
  for (const e of errors) console.log('   ', e.slice(0, 400));
  results.push([mine.length ? 'FAIL' : 'ok', 'no errors from ui files']);
  await ctx.close();
  await browser.close();
  const fails = results.filter((r) => r[0] === 'FAIL');
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  if (fails.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
