/* ui node — end-to-end checks of TR.ui, views 'areas', 'tasks', 'settings' and boot.
 * Run: node tests/ui/ui.test.js   (screenshots in /tmp/tr-ui/shots, deviceScaleFactor 1)
 * Uses a ui-only build (other nodes' scripts removed) + tests/ui/stub-data.js, then a smoke run of the
 * full build without stubs. */
const { chromium } = require('playwright');
const path = require('path');
const assert = require('assert');
const L = require('./lib');

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', e.message.split('\n')[0]); }
}
const LOGO = path.resolve(L.APP, '..', 'telas', '00-logo.png');

(async () => {
  const b = L.build();
  console.log('built', b.full, '| ui-only without:', b.removed.join(', ') || '(nothing)');
  const browser = await chromium.launch();

  for (const vp of [{ width: 1280, height: 800 }, { width: 900, height: 700 }]) {
    const tag = `${vp.width}x${vp.height}`;
    console.log(`\n== admin @ ${tag}`);
    const { page, errors, ctx } = await L.open(browser, b.uiOnly, { viewport: vp, stub: { auth: 'admin', vault: false } });
    await page.waitForSelector('.ar[data-id]');
    await page.waitForTimeout(300);

    await step('areas: 5 active cards + add tile, banner, cofre button', async () => {
      assert.equal(await page.locator('.ar[data-id]').count(), 5);
      assert.equal(await page.locator('.ar.add').count(), 1);
      assert.ok(await page.locator('.banner').isVisible());
      assert.ok(await page.getByRole('button', { name: /Configurar cofre/ }).isVisible());
      assert.equal(await page.title(), 'Task REC');
      await L.shot(page, `${tag}-01-areas`);
    });
    await step('areas: ⋯ menu has Renomear / Mudar ícone e cor / Fixar no topo / Arquivar área', async () => {
      await page.locator('.ar[data-id="a2"] .more').click();
      const labels = await page.locator('.menu .menu-item .lbl').allTextContents();
      assert.deepEqual(labels, ['Renomear', 'Mudar ícone e cor', 'Fixar no topo', 'Arquivar área']);
      await L.shot(page, `${tag}-02-area-menu`);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.menu').count(), 0);
    });
    await step('areas: pin Fiscal moves it first', async () => {
      await page.locator('.ar[data-id="a2"] .more').click();
      await page.locator('.menu-item', { hasText: 'Fixar no topo' }).click();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.ar[data-id]').first().getAttribute('data-id'), 'a2');
      assert.ok(await page.locator('.ar[data-id="a2"] .pinmark').isVisible());
    });
    await step('areas: Nova área modal (icon guess + create)', async () => {
      await page.getByRole('button', { name: 'Nova área' }).first().click();
      await page.waitForSelector('.modal');
      await page.locator('.modal input.input').fill('Rebeca');
      await page.waitForTimeout(100);
      assert.equal(await page.locator('.modal .icon-grid [aria-pressed="true"]').getAttribute('data-icon'), 'initials');
      await L.shot(page, `${tag}-03-new-area`);
      await page.locator('.modal .btn-primary').click();
      await page.waitForTimeout(500);
      assert.equal(await page.locator('.ar[data-id]').count(), 6);
      assert.ok(await page.locator('.toast.ok').first().isVisible());
    });
    await step('areas: duplicate name is refused', async () => {
      await page.getByRole('button', { name: 'Nova área' }).first().click();
      await page.locator('.modal input.input').fill('contábil');
      await page.keyboard.press('Enter');
      assert.match(await page.locator('.modal .err').first().textContent(), /Já existe/);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.modal').count(), 0);
    });
    await step('areas: rename + restyle via menu', async () => {
      await page.locator('.ar[data-id="a3"] .more').click();
      await page.locator('.menu-item', { hasText: 'Renomear' }).click();
      await page.locator('.modal input').fill('Financeiro e Bancos');
      await page.locator('.modal .btn-primary').click();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.ar[data-id="a3"] h4').textContent(), 'Financeiro e Bancos');
      await page.locator('.ar[data-id="a3"] .more').click();
      await page.locator('.menu-item', { hasText: 'Mudar ícone e cor' }).click();
      await page.locator('.modal .icon-grid [data-icon="chart"]').click();
      await page.locator('.modal .color-row [data-color="#5fd0d8"]').click();
      await L.shot(page, `${tag}-04-restyle`);
      await page.locator('.modal .btn-primary').click();
      await page.waitForTimeout(400);
      const call = (await page.evaluate(() => window.__calls)).filter((c) => c.name === 'areas.update').pop();
      assert.deepEqual(call.args.p, { icon: 'chart', color: '#5fd0d8' });
    });
    await step('areas: archive with confirm + archived list toggle', async () => {
      await page.locator('.ar[data-id="a4"] .more').click();
      await page.locator('.menu-item', { hasText: 'Arquivar área' }).click();
      await page.waitForSelector('.modal');
      await L.shot(page, `${tag}-05-archive-confirm`);
      await page.locator('.modal .btn-primary').click();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.ar[data-id="a4"]').count(), 0);
      await page.getByRole('button', { name: /Ver áreas arquivadas \(2\)/ }).click();
      assert.equal(await page.locator('.ar.archived').count(), 2);
      await page.getByRole('button', { name: /Voltar para as áreas/ }).click();
    });
    await step('header: user menu items (admin) + Configurar cofre wiring', async () => {
      await page.locator('.tr-user').click();
      const labels = await page.locator('.menu .menu-item .lbl').allTextContents();
      assert.deepEqual(labels, ['Equipe', 'Histórico', 'Configurar cofre', 'Configurações', 'Sair']);
      await L.shot(page, `${tag}-06-user-menu`);
      await page.locator('.menu-item', { hasText: 'Configurar cofre' }).click();
      assert.ok((await page.evaluate(() => window.__calls)).some((c) => c.name === 'vault.open'));
      await page.getByRole('button', { name: /Configurar cofre/ }).click();
      assert.equal((await page.evaluate(() => window.__calls)).filter((c) => c.name === 'vault.open').length, 2);
    });
    await step('header: logo upload (admin) shows the image', async () => {
      const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button.tr-clogo').click()]);
      await fc.setFiles(LOGO);
      await page.waitForSelector('.tr-clogo.full img');
      await page.waitForTimeout(300);
      const up = (await page.evaluate(() => window.__calls)).find((c) => c.name === 'store.uploadAsset');
      assert.ok(up && up.args.size < 400000, 'logo downscaled');
      assert.ok((await page.evaluate(() => window.__db.cfg.logoAssetId)));
      await L.shot(page, `${tag}-07-logo`);
    });

    /* tasks */
    await step('tasks: open area, cards, pinned first, draft chip', async () => {
      await page.locator('.ar[data-id="a1"] .open').click();
      await page.waitForSelector('.tk[data-id]');
      const ids = await page.locator('.tk[data-id]').evaluateAll((els) => els.map((e) => e.dataset.id));
      assert.deepEqual(ids.slice(0, 2).sort(), ['t1', 't2']);
      assert.equal(ids.length, 7);
      assert.ok(await page.locator('.tk[data-id="t7"] .chip.warn').isVisible());
      assert.match(await page.locator('.crumb').textContent(), /Áreas\s*\/\s*Contábil/);
      await L.shot(page, `${tag}-10-tasks`);
    });
    await step('tasks: hover shows Executar + ⋯ and tooltip with descFull', async () => {
      await page.locator('.tk[data-id="t3"]').hover();
      await page.waitForTimeout(900);
      assert.ok(await page.locator('.tk[data-id="t3"] .run').isVisible());
      assert.ok(await page.locator('.tip').isVisible());
      assert.match(await page.locator('.tip').textContent(), /certificado de cada empresa/);
      assert.match(await page.locator('.tip').textContent(), /por Mariana Souza/);
      await L.shot(page, `${tag}-11-hover-tooltip`);
      await page.locator('.tk[data-id="t3"] .run').click();
      const c = (await page.evaluate(() => window.__calls)).filter((x) => x.name === 'run.openExecute').pop();
      assert.equal(c.args, 't3');
    });
    await step('tasks: sort menu = exactly SPEC §0.7, default checked', async () => {
      await page.mouse.move(5, 5);
      await page.getByRole('button', { name: 'Ordenar' }).click();
      const labels = await page.locator('.menu .menu-item .lbl').allTextContents();
      assert.deepEqual(labels, ['Última atualização', 'Recém-criados', 'Alfabética', 'Agrupar por tipo']);
      assert.equal(await page.locator('.menu .menu-sep').count(), 1);
      assert.equal(await page.locator('.menu .menu-item[aria-checked="true"] .lbl').allTextContents().then((a) => a.join()), 'Última atualização');
      await L.shot(page, `${tag}-12-sort-menu`);
      await page.locator('.menu-item', { hasText: 'Alfabética' }).click();
      const titles = await page.locator('.tk h4').allTextContents();
      assert.equal(titles[2], 'Atualizar estoque no sistema web'); // after the 2 pinned
      assert.equal(await page.evaluate(() => localStorage.getItem('taskrec.tasks.sort')), 'alpha');
    });
    await step('tasks: Agrupar por tipo groups by category (remembered)', async () => {
      await page.getByRole('button', { name: 'Ordenar' }).click();
      await page.locator('.menu-item', { hasText: 'Agrupar por tipo' }).click();
      const heads = await page.locator('.tk-group > h3 > span:first-child').allTextContents();
      assert.deepEqual(heads, ['Certidões', 'Notas fiscais', 'Boletos e guias', 'Impostos', 'Estoque']);
      assert.equal(await page.evaluate(() => localStorage.getItem('taskrec.tasks.group')), '1');
      await L.shot(page, `${tag}-13-grouped`);
      await page.getByRole('button', { name: 'Ordenar' }).click();
      assert.equal(await page.locator('.menu .menu-item[aria-checked="true"]').count(), 2);
      await page.locator('.menu-item', { hasText: 'Agrupar por tipo' }).click();
      await page.getByRole('button', { name: 'Ordenar' }).click();
      await page.locator('.menu-item', { hasText: 'Última atualização' }).click();
    });
    await step('tasks: search filters by title/description (accent-insensitive)', async () => {
      await page.getByRole('button', { name: 'Pesquisar' }).click();
      await page.locator('.search-box input').fill('certidao');
      await page.waitForTimeout(250);
      assert.equal(await page.locator('.tk[data-id]').count(), 1);
      await page.locator('.search-box input').fill('zzzz');
      await page.waitForTimeout(250);
      assert.ok(await page.locator('.empty h3', { hasText: 'Nada encontrado' }).isVisible());
      await L.shot(page, `${tag}-14-search-empty`);
      await page.locator('.search-box input').press('Escape');
      await page.locator('.search-box input').press('Escape');
      await page.waitForTimeout(200);
      assert.equal(await page.locator('.tk[data-id]').count(), 7);
    });
    await step('tasks: ⋯ menu items + Renomear (titleCase + confirm via tasks.change)', async () => {
      await page.locator('.tk[data-id="t4"]').hover();
      await page.locator('.tk[data-id="t4"] .morebtn').click();
      const labels = await page.locator('.menu .menu-item .lbl').allTextContents();
      assert.deepEqual(labels, ['Executar', 'Fixar', 'Renomear', 'Histórico', 'Arquivar']);
      await L.shot(page, `${tag}-15-task-menu`);
      await page.locator('.menu-item', { hasText: 'Renomear' }).click();
      await page.locator('.modal input').fill('lançar notas FISCAIS de entrada no erp');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.modal h2:has-text("Tem certeza")');
      await L.shot(page, `${tag}-16-confirm-change`);
      await page.locator('.modal .btn-primary').click();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.tk[data-id="t4"] h4').textContent(), 'Lançar notas fiscais de entrada no ERP');
      const c = (await page.evaluate(() => window.__calls)).filter((x) => x.name === 'tasks.change').pop();
      assert.match(c.args.summary, /Renomeou/);
    });
    await step('tasks: Fixar/Histórico/Nova tarefa/open card wiring', async () => {
      await page.locator('.tk[data-id="t5"]').hover();
      await page.locator('.tk[data-id="t5"] .morebtn').click();
      await page.locator('.menu-item', { hasText: 'Fixar' }).click();
      await page.waitForTimeout(300);
      assert.ok(await page.locator('.tk[data-id="t5"] .pinb').isVisible());
      await page.locator('.tk[data-id="t5"]').hover();
      await page.locator('.tk[data-id="t5"] .morebtn').click();
      await page.locator('.menu-item', { hasText: 'Histórico' }).click();
      await page.getByRole('button', { name: 'Nova tarefa' }).click();
      await page.locator('.tk[data-id="t6"] .open').click();
      const calls = await page.evaluate(() => window.__calls);
      assert.ok(calls.some((c) => c.name === 'audit.openVersions' && c.args === 't5'));
      assert.ok(calls.some((c) => c.name === 'guide.open' && c.args.id === null && c.args.p.areaId === 'a1'));
      assert.ok(calls.some((c) => c.name === 'guide.open' && c.args.id === 't6'));
    });
    await step('tasks: archive one, Arquivadas tab, select 2, Desarquivar', async () => {
      await page.locator('.tk[data-id="t6"]').hover();
      await page.locator('.tk[data-id="t6"] .morebtn').click();
      await page.locator('.menu-item', { hasText: 'Arquivar' }).click();
      await page.locator('.modal .btn-primary').click();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.tk[data-id="t6"]').count(), 0);
      await page.getByRole('tab', { name: 'Arquivadas' }).click();
      assert.equal(await page.locator('.tk[data-id]').count(), 5);
      assert.ok(await page.locator('.sel-hint').isVisible());
      await page.locator('.tk[data-id="t8"] .chk').check();
      await page.locator('.tk[data-id="t10"] .open').click({ position: { x: 300, y: 40 } });
      assert.match(await page.locator('.selbar b').textContent(), /2 selecionadas/);
      await page.mouse.move(5, 5);
      await L.shot(page, `${tag}-17-archived-selected`);
      await page.locator('.selbar').getByRole('button', { name: 'Selecionar todas' }).click();
      assert.match(await page.locator('.selbar b').textContent(), /5 selecionadas/);
      await page.locator('.selbar').getByRole('button', { name: 'Cancelar' }).click();
      await page.locator('.tk[data-id="t8"] .chk').check();
      await page.locator('.tk[data-id="t10"] .chk').check();
      await page.locator('.selbar').getByRole('button', { name: 'Desarquivar' }).click();
      await page.locator('.modal .btn-primary').click();
      await page.waitForTimeout(500);
      assert.equal(await page.locator('.tk[data-id]').count(), 3);
      await page.getByRole('tab', { name: 'Minhas tarefas' }).click();
      assert.equal(await page.locator('.tk[data-id]').count(), 8);
    });
    await step('tasks: empty area shows empty state', async () => {
      await page.locator('.crumb button').click();
      await page.waitForSelector('.ar[data-id]');
      await page.locator('.ar[data-id="a5"] .open').click();
      await page.waitForSelector('.empty');
      assert.match(await page.locator('.empty h3').textContent(), /Nenhuma tarefa gravada/);
      await L.shot(page, `${tag}-18-tasks-empty`);
      await page.getByRole('tab', { name: 'Arquivadas' }).click();
      assert.match(await page.locator('.empty h3').textContent(), /Nenhuma tarefa arquivada/);
    });

    /* settings */
    await step('settings: name, accent live + saved, folder picker', async () => {
      await page.locator('.tr-user').click();
      await page.locator('.menu-item', { hasText: 'Configurações' }).click();
      await page.waitForSelector('.set-card');
      await L.shot(page, `${tag}-20-settings`);
      await page.locator('.set-card input.input').first().fill('Horizonte Contábil Ltda');
      await page.getByRole('button', { name: 'Salvar nome' }).click();
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => window.__db.cfg.clientName), 'Horizonte Contábil Ltda');
      await page.locator('.color-row [data-color="#2f6fde"]').click();
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#2f6fde');
      assert.equal(await page.evaluate(() => window.__db.cfg.accent), '#2f6fde');
      await page.getByRole('button', { name: /Escolher pasta/ }).click();
      await page.waitForTimeout(300);
      assert.match(await page.locator('.folder-line').textContent(), /SERVIDOR/);
      await L.shot(page, `${tag}-21-settings-after`);
    });
    await step('router: back() returns to previous view; unknown view shows placeholder', async () => {
      await page.evaluate(() => TR.ui.go('team'));
      assert.match(await page.locator('.empty h3').textContent(), /ainda não está pronta/);
      await page.evaluate(() => TR.ui.back());
      await page.waitForSelector('.set-card');
      assert.equal(await page.evaluate(() => TR.ui.current.name), 'settings');
    });
    await step('ui kit: toast kinds, prompt cancel → null, confirm danger, Escape closes', async () => {
      const r = await page.evaluate(async () => {
        document.querySelectorAll('.toast').forEach((t) => t.remove());
        TR.ui.toast('Tudo certo', { kind: 'ok' }); TR.ui.toast('Deu erro', { kind: 'err' }); TR.ui.toast('Só avisando');
        const p = TR.ui.prompt({ title: 'Teste', label: 'Nome' });
        await TR.sleep(50); document.querySelector('.modal .btn:not(.btn-primary)').click();
        const v = await p;
        const c = TR.ui.confirm({ title: 'Apagar?', text: 'Linha 1\nLinha 2', danger: true, ok: 'Apagar' });
        await TR.sleep(50);
        const hasDanger = !!document.querySelector('.modal .btn-danger'); const paras = document.querySelectorAll('.modal-body p').length;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { v, hasDanger, paras, c: await c, toasts: document.querySelectorAll('.toast').length };
      });
      assert.deepEqual(r, { v: null, hasDanger: true, paras: 2, c: false, toasts: 3 });
      await L.shot(page, `${tag}-22-toasts`);
    });
    await step('ui kit: escaping — names with markup render as text', async () => {
      await page.evaluate(async () => { await TR.data.areas.create({ name: '<img src=x onerror=alert(1)>', icon: 'folder', color: '#b8b8b8' }); await TR.ui.go('areas'); });
      await page.waitForSelector('.ar[data-id]');
      assert.equal(await page.locator('.ar img').count(), 0);
      assert.ok(await page.locator('.ar h4', { hasText: '<img src=x' }).count() === 1);
    });
    await step('header: Sair → login → back to areas', async () => {
      await page.locator('.tr-user').click();
      await page.locator('.menu-item', { hasText: 'Sair' }).click();
      await page.waitForSelector('#stub-login');
      assert.ok(await page.locator('#app.no-header').count() === 1, 'header hidden on login');
      await page.locator('#stub-login').click();
      await page.waitForSelector('.ar[data-id]');
      assert.equal(await page.locator('#app.no-header').count(), 0);
    });
    assert.deepEqual(errors, [], 'console errors (admin): ' + errors.join('\n'));
    console.log('  errors:', errors.length);
    await ctx.close();

    /* member */
    console.log(`== member @ ${tag}`);
    {
      const { page, errors, ctx } = await L.open(browser, b.uiOnly, { viewport: vp, stub: { auth: 'member', vault: true } });
      await page.waitForSelector('.ar[data-id]');
      await step('member: no Configurar cofre button, "Cofre configurado" chip, no logo upload slot', async () => {
        assert.equal(await page.getByRole('button', { name: /Configurar cofre/ }).count(), 0);
        assert.ok(await page.locator('.chip', { hasText: 'Cofre configurado' }).isVisible());
        assert.equal(await page.locator('button.tr-clogo').count(), 0);
        await L.shot(page, `${tag}-30-member-areas`);
      });
      await step('member: user menu without admin items; settings refused', async () => {
        await page.locator('.tr-user').click();
        assert.deepEqual(await page.locator('.menu .menu-item .lbl').allTextContents(), ['Histórico', 'Sair']);
        await page.keyboard.press('Escape');
        await page.evaluate(() => TR.ui.go('settings'));
        assert.match(await page.locator('.empty h3').textContent(), /Só administradores/);
      });
      assert.deepEqual(errors, [], 'console errors (member): ' + errors.join('\n'));
      await ctx.close();
    }
  }

  /* no TR.auth, no TR.desk, empty data, accent preset */
  console.log('\n== demo without auth/desk, empty');
  {
    const { page, errors, ctx } = await L.open(browser, b.uiOnly, { stub: { auth: false, desk: false, empty: true, accent: '#1f9d55', clientName: '' } });
    await page.waitForSelector('.ar.add');
    await step('demo: areas render without TR.auth; banner without desk; empty hint; accent from cfg', async () => {
      assert.ok(await page.locator('.banner').isVisible());
      assert.ok(await page.locator('.home-foot p').isVisible());
      assert.equal(await page.locator('.tr-user .name').textContent(), 'Demonstração');
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#1f9d55');
      await L.shot(page, '1280x800-40-demo-empty');
    });
    await step('boot: icon canvas renders a 256px PNG', async () => {
      const u = await page.evaluate(() => TR.boot.iconDataUrl(256));
      assert.match(u, /^data:image\/png;base64,/);
      assert.ok(u.length > 2000);
    });
    await step('boot: unhandled rejection → friendly toast', async () => {
      await page.evaluate(() => { Promise.reject({ code: 'rate_limited' }); });
      await page.waitForTimeout(300);
      assert.match(await page.locator('.toast.err').last().textContent(), /pausa/);
    });
    /* the rejection above is triggered on purpose: Chromium reports it as "pageerror: Object" */
    const left = errors.filter((e) => !/erro não tratado|rate_limited|Uncaught \(in promise\)|^pageerror: Object$/.test(e));
    console.log("  errors:", left.length, left.map((e) => e.slice(0, 160)));
    await ctx.close();
  }

  /* full build, no stubs: smoke (other nodes' real modules, whatever exists now) */
  console.log('\n== full build smoke (no stubs)');
  {
    const { page, errors, ctx } = await L.open(browser, b.full, { withStub: false });
    await page.waitForTimeout(2500);
    await L.shot(page, '1280x800-50-full-build');
    const view = await page.evaluate(() => TR.ui?.current?.name || null);
    console.log('  current view:', view, '| errors:', errors.length);
    for (const e of errors) console.log('   ', e.slice(0, 300));
    results.push([errors.some((e) => /05-ui|30-home|31-tasks|99-boot/.test(e)) ? 'FAIL' : 'ok', 'full build: no errors from ui files']);
    await ctx.close();
  }

  await browser.close();
  const fails = results.filter((r) => r[0] === 'FAIL');
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  if (fails.length) { for (const f of fails) console.log('FAIL', f[1], '-', f[2]); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
