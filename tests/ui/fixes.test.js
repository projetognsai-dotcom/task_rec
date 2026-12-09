/* ui node — review fixes (round 2): toasts on chat pages (UX-1) and across screens (E2E-5), header right
 * block without the divider rule (UX-5 / E2E-2), one clear (×) in the task search (UX-6), read-only
 * screens for Viewers (PLAT-2), Claude "not_granted" copy and no re-asking (PLAT-10).
 * Run: node tests/ui/fixes.test.js   (screenshots in $TR_UI_OUT/shots, deviceScaleFactor 1) */
const { chromium } = require('playwright');
const assert = require('assert');
const L = require('./lib');

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', e.message.split('\n')[0]); }
}
const overlap = (a, b) => !!a && !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

(async () => {
  const b = L.build();
  const browser = await chromium.launch();

  console.log('\n== header, search, toasts across screens (ui-only build, admin stub)');
  {
    const { page, errors, ctx } = await L.open(browser, b.uiOnly, { stub: { auth: 'admin', vault: false } });
    await page.waitForSelector('.ar[data-id]');
    await step('UX-5/E2E-2: header right block has no divider line and no vertical margin', async () => {
      const r = await page.evaluate(() => {
        const right = document.querySelector('.tr-header').lastElementChild;
        const cs = getComputedStyle(right);
        return { cls: right.className, border: cs.borderTopWidth, mt: cs.marginTop, mb: cs.marginBottom, stray: document.querySelectorAll('.tr-header .hr').length };
      });
      assert.deepEqual(r, { cls: 'tr-hr', border: '0px', mt: '0px', mb: '0px', stray: 0 });
      await page.screenshot({ path: require('path').join(L.OUT, 'shots', 'fix-header.png'), clip: { x: 760, y: 0, width: 520, height: 80 } });
    });
    await step('E2E-5: a stale toast does not follow to the next screen; a fresh one follows once', async () => {
      await page.evaluate(() => TR.ui.toast('Aviso antigo da tela de áreas', { kind: 'ok', ms: 20000 }));
      await page.waitForTimeout(1100);
      await page.evaluate(() => TR.ui.toast('Aviso feito agora', { kind: 'ok', ms: 20000 }));
      await page.evaluate(() => TR.ui.toast('Enviando…', { ms: 0 }));
      await page.locator('.ar[data-id="a1"] .open').click();
      await page.waitForSelector('.tk-list');
      let texts = await page.locator('.toast .tx').allTextContents();
      assert.deepEqual(texts, ['Aviso feito agora', 'Enviando…']);
      await page.evaluate(() => TR.ui.go('areas'));
      await page.waitForSelector('.ar[data-id]');
      texts = await page.locator('.toast .tx').allTextContents();
      assert.deepEqual(texts, ['Enviando…'], 'carried only once; sticky (ms:0) stays');
    });
    await step('E2E-5: Sair clears every toast, so the next person never reads them', async () => {
      await page.evaluate(() => TR.ui.toast('Pronto! A tarefa voltou à versão original.', { kind: 'ok', ms: 20000 }));
      await page.click('.tr-user');
      await page.locator('.menu-item', { hasText: 'Sair' }).click();
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.toast').count(), 0);
    });
    await ctx.close();
  }
  {
    const { page, ctx } = await L.open(browser, b.uiOnly, { stub: { auth: 'admin', vault: false } });
    await page.waitForSelector('.ar[data-id]');
    await page.locator('.ar[data-id="a1"] .open').click();
    await page.waitForSelector('.tk-list .tk');
    await step('UX-6: the task search shows only the app\'s own clear button', async () => {
      await page.getByRole('button', { name: 'Pesquisar' }).click();
      await page.locator('.search-box input').fill('nota');
      await page.waitForTimeout(200);
      const r = await page.evaluate(() => {
        const inp = document.querySelector('.search-box input');
        // the native button lives in the input's UA shadow tree (not queryable): check the rule, then LOOK
        const rule = [...document.styleSheets].some((sh) => { try { return [...sh.cssRules].some((x) => /search-cancel-button/.test(x.selectorText || '') && /none/.test(x.style.appearance || x.style.webkitAppearance || '')); } catch { return false; } });
        return { type: inp.type, rule, own: document.querySelectorAll('.search-box .x').length };
      });
      assert.equal(r.rule, true, 'stylesheet hides the native cancel button');
      assert.equal(r.own, 1);
      await page.screenshot({ path: require('path').join(L.OUT, 'shots', 'fix-search.png'), clip: { x: 640, y: 120, width: 640, height: 120 } });
    });
    await ctx.close();
  }

  console.log('\n== read-only Viewer (ui-only build, readOnly stub)');
  {
    const { page, errors, ctx } = await L.open(browser, b.uiOnly, { stub: { auth: 'admin', vault: false, readOnly: true } });
    await page.waitForSelector('.ar[data-id]');
    await step('PLAT-2: banner on top, "Nova área" disabled, no add tile, area menu writes off', async () => {
      assert.ok(await page.locator('#tr-ro').isVisible());
      assert.match(await page.locator('#tr-ro').innerText(), /só tem acesso para ver/);
      assert.ok(await page.locator('[data-act=new]').isDisabled());
      assert.equal(await page.locator('.ar.add').count(), 0);
      await page.locator('.ar[data-id="a2"] .more').click();
      const dis = await page.locator('.menu .menu-item').evaluateAll((bs) => bs.map((x) => x.disabled));
      assert.ok(dis.length && dis.every(Boolean), JSON.stringify(dis));
      await L.shot(page, 'fix-ro-areas');
      await page.keyboard.press('Escape');
    });
    await step('PLAT-2: tasks: "Nova tarefa" disabled; menu keeps Executar/Histórico, turns off the rest', async () => {
      await page.locator('.ar[data-id="a1"] .open').click();
      await page.waitForSelector('.tk-list .tk');
      assert.ok(await page.getByRole('button', { name: 'Nova tarefa' }).first().isDisabled());
      await page.locator('.tk').first().hover();
      await page.locator('.tk').first().locator('button[aria-haspopup="menu"]').click();
      const items = await page.locator('.menu .menu-item').evaluateAll((bs) => bs.map((x) => [x.textContent.trim(), x.disabled]));
      const m = Object.fromEntries(items);
      assert.equal(m.Executar, false); assert.equal(m['Histórico'], false);
      assert.equal(m.Renomear, true); assert.equal(m.Arquivar, true);
      await L.shot(page, 'fix-ro-tasks');
      await page.keyboard.press('Escape');
      const pinb = page.locator('.tk.pinned .pinb').first();
      if (await pinb.count()) {
        await page.locator('.tk.pinned').first().hover();
        await pinb.click();
        await page.waitForTimeout(200);
        assert.match(await page.locator('.toast .tx').last().textContent(), /só tem acesso para ver/, 'quick unpin explains read-only');
        assert.equal(await page.locator('.tk.pinned').count() > 0, true, 'still pinned');
      }
      const before = await page.evaluate(() => TR.ui.current.name);
      await page.evaluate(() => TR.tasksList.newTask('a1'));
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => TR.ui.current.name), before, 'newTask() does not open the recorder');
      assert.match(await page.locator('.toast .tx').last().textContent(), /só tem acesso para ver/);
    });
    assert.equal(errors.length, 0, errors.join('\n'));
    await ctx.close();
  }

  console.log('\n== Claude not_granted (PLAT-10)');
  {
    const { page, ctx } = await L.open(browser, b.uiOnly, { stub: { auth: 'admin', vault: false } });
    await page.waitForSelector('.ar[data-id]');
    await step('PLAT-10: copy explains how to restore; no second prompt after a refusal', async () => {
      const r = await page.evaluate(async () => {
        let calls = 0, events = 0;
        TR.bus.on('ai:blocked', () => { events++; });
        window.__TR_SAMPLE_MOCK__ = async () => { calls++; throw { code: 'not_granted', message: 'declined' }; };
        const avail0 = await TR.ai.available();
        const codes = [];
        for (let i = 0; i < 2; i++) { try { await TR.ai.ask({ kind: 'chat', input: 'oi' }); } catch (e) { codes.push(e.code); } }
        return { text: TR.ai.errorText('not_granted'), calls, events, codes, avail0, avail1: await TR.ai.available(), blocked: TR.ai.blocked };
      });
      assert.ok(!/Clique de novo/.test(r.text), r.text);
      assert.match(r.text, /feche e abra o Task REC/);
      assert.deepEqual(r.codes, ['not_granted', 'not_granted']);
      assert.equal(r.calls, 1, 'Claude asked only once');
      assert.equal(r.events, 1);
      assert.equal(r.avail0, true); assert.equal(r.avail1, false); assert.equal(r.blocked, 'not_granted');
      // a refusal nobody caught still gets the explanation, not "Algo deu errado"
      await page.evaluate(() => { document.querySelectorAll('.toast').forEach((t) => t.remove()); Promise.reject({ code: 'capability_disabled', message: 'x' }); });
      await page.waitForTimeout(300);
      const t = await page.locator('.toast .tx').allTextContents();
      assert.ok(t.length && !/Algo deu errado/.test(t.join(' ')), JSON.stringify(t));
    });
    await ctx.close();
  }

  console.log('\n== toasts on the chat page (full build, real modules)');
  {
    const { page, errors, ctx } = await L.open(browser, b.full, { withStub: false });
    const has = await page.evaluate(() => !!(window.TR?.auth && TR.data && TR.guide?.open));
    if (!has) console.log('  (auth/data/guide not in the build: skipped)');
    else {
      await page.waitForFunction(() => TR.ui.current?.name === 'setup', null, { timeout: 10000 });
      await page.evaluate(() => TR.auth.setup({ company: 'Horizonte Contabilidade', name: 'Rebeca Souza', login: 'rebeca', password: 'senha-forte-123' }));
      await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
      const areaId = await page.evaluate(async () => (await TR.data.areas.create({ name: 'Contábil', icon: 'calc', color: '#f2a65a', order: 1 })).id);
      await page.waitForTimeout(1100); // "Pronto, Rebeca!" is now older than a screen change
      await page.evaluate((id) => TR.guide.open(null, { areaId: id }), areaId);
      await page.waitForSelector('.layout-chat .composer');
      await page.waitForTimeout(800);
      await step('E2E-5: the setup toast did not follow into the new task page', async () => {
        const t = await page.locator('.toast .tx').allTextContents();
        assert.ok(!t.some((x) => /configurado/.test(x)), JSON.stringify(t));
      });
      await step('UX-1: on the chat page toasts sit at the top of the conversation, one at a time', async () => {
        await page.evaluate(() => { TR.ui.toast('Primeiro aviso', { kind: 'info', ms: 20000 }); TR.ui.toast('Segundo aviso', { kind: 'info', ms: 20000 }); TR.ui.toast('Pronto, Rebeca! O Task REC está configurado.', { kind: 'ok', ms: 20000 }); });
        await page.waitForTimeout(300);
        assert.equal(await page.locator('.toast').count(), 1, 'one toast at a time on chat pages');
        const g = await page.evaluate(() => {
          const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
          const thread = document.querySelector('.layout-chat .thread');
          const btns = [...thread.querySelectorAll('button')].filter((x) => x.offsetParent && x.getBoundingClientRect().bottom > thread.getBoundingClientRect().top + 80).map(rect);
          return { toast: rect(document.querySelector('.toast')), top: rect(document.querySelector('.layout-chat .chat-top')), thread: rect(thread), composer: rect(document.querySelector('.layout-chat .composer')), btns };
        });
        assert.ok(g.toast.y >= g.top.y + g.top.height, 'below the breadcrumb bar');
        assert.ok(g.toast.y < g.thread.y + 40, 'at the top of the conversation');
        assert.ok(!overlap(g.toast, g.composer), 'not over the composer');
        assert.ok(!g.btns.some((r) => overlap(g.toast, r)), 'not over the answer buttons');
        await L.shot(page, 'fix-chat-toast');
      });
    }
    assert.equal(errors.length, 0, errors.join('\n'));
    await ctx.close();
  }

  // Release: the guide/panel honour TR.ai.blocked (PLAT-10) and view-only access (PLAT-2)
  console.log('\n== guide + panel: Claude switched off, then view-only (full build, real modules)');
  {
    const { page, errors, ctx } = await L.open(browser, b.full, { withStub: false });
    const has = await page.evaluate(() => !!(window.TR?.auth && TR.data && TR.guide?.open && TR.panel));
    if (!has) console.log('  (auth/data/guide not in the build: skipped)');
    else {
      await page.waitForFunction(() => TR.ui.current?.name === 'setup', null, { timeout: 10000 });
      await page.evaluate(() => TR.auth.setup({ company: 'Horizonte Contabilidade', name: 'Rebeca Souza', login: 'rebeca', password: 'senha-forte-123' }));
      await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
      const ids = await page.evaluate(async () => {
        const a = await TR.data.areas.create({ name: 'Fiscal', icon: 'calc', color: '#f2a65a', order: 1 });
        const steps = [{ id: 's1', action: 'goto', url: 'https://www.prefeitura.exemplo.gov.br', desc: 'Abra o site da prefeitura' }, { id: 's2', action: 'click', target: { role: 'link', name: 'Certidões' }, desc: 'Clique em “Certidões”' }];
        const r = await TR.data.tasks.create(a.id, { title: 'Certidão negativa', objective: 'Emitir a certidão', startUrl: 'https://www.prefeitura.exemplo.gov.br', steps });
        await TR.data.tasks.finalize(r.id, {});
        const d = await TR.data.tasks.create(a.id, { title: 'Guia do ISS', objective: 'Emitir a guia do ISS' });
        await TR.data.chats.replace(d.id, [{ id: 'm1', role: 'ai', kind: 'text', text: 'Como você quer mostrar a tarefa?', data: { stage: 'method', ask: true, choices: [{ id: 'rec', label: 'Gravar tarefa' }, { id: 'disc', label: 'Enviar endereço do site' }] }, at: Date.now() }]);
        return { area: a.id, ready: r.id, draft: d.id };
      });
      await page.evaluate((id) => TR.guide.open(id), ids.ready);
      await page.waitForSelector('.gd-sum');
      await step('PLAT-10: Claude refused for good → composer off, panel note, the reason shown once', async () => {
        await page.evaluate(async () => {
          window.__TR_SAMPLE_MOCK__ = async () => { throw { code: 'not_granted', message: 'declined' }; };
          try { await TR.ai.ask({ kind: 'chat', input: 'oi' }); } catch { /* expected */ }
        });
        await page.waitForTimeout(300);
        const g = await page.evaluate(() => ({
          blocked: TR.ai.blocked,
          dis: document.querySelector('.gd-composer textarea').disabled,
          ph: document.querySelector('.gd-composer textarea').placeholder,
          send: document.querySelector('.gd-composer .send').disabled,
          said: [...document.querySelectorAll('.gd-thread .bubble')].filter((x) => /feche e abra o Task REC/.test(x.textContent)).length,
          aioff: !!document.querySelector('.pn-aioff'),
          foot: document.querySelector('.gd-sum-foot')?.textContent || '',
        }));
        assert.equal(g.blocked, 'not_granted');
        assert.ok(g.dis && g.send, 'composer and send are off');
        assert.match(g.ph, /Claude está desligado/);
        assert.equal(g.said, 1, 'the reason is shown exactly once');
        assert.ok(g.aioff, 'panel says a failed step stops instead of asking Claude');
        assert.match(g.foot, /Gravar de novo/);
        assert.ok(!/é só pedir aqui embaixo/.test(g.foot), 'does not invite to ask Claude');
        await L.shot(page, 'fix-guide-aioff');
      });
      await step('PLAT-2: view-only → composer and "Gravar de novo" off, panel note, Executar still on', async () => {
        await page.evaluate(() => { TR.store.readOnly = true; TR.bus.emit('store:readonly', { readOnly: true, why: 'test' }); });
        await page.waitForTimeout(300);
        const g = await page.evaluate(() => ({
          ph: document.querySelector('.gd-composer textarea').placeholder,
          dis: document.querySelector('.gd-composer textarea').disabled,
          redo: [...document.querySelectorAll('.gd-sum button')].find((x) => /Gravar de novo/.test(x.textContent))?.disabled,
          run: document.querySelector('.gd-run-big')?.disabled,
          ro: document.querySelector('.pn-ro')?.textContent || '',
          popBtn: [...document.querySelectorAll('.panel-card button')].filter((x) => /Criar POP/.test(x.textContent)).every((x) => x.disabled),
        }));
        assert.ok(g.dis); assert.match(g.ph, /só tem acesso para ver/);
        assert.equal(g.redo, true, '"Gravar de novo" is off');
        assert.equal(g.run, false, 'Executar stays on');
        assert.match(g.ro, /só tem acesso para ver/);
        assert.ok(g.popBtn, 'Criar POP is off');
        await L.shot(page, 'fix-guide-ro-ready');
      });
      await step('PLAT-2: a draft opened view-only shows the conversation, nothing to answer, nothing saved', async () => {
        await page.evaluate((id) => TR.guide.open(id), ids.draft);
        await page.waitForSelector('.gd-thread .bubble');
        await page.waitForTimeout(400);
        const g = await page.evaluate(async (id) => ({
          btns: [...document.querySelectorAll('.gd-thread .bubble button')].map((x) => x.disabled),
          continuing: /Continuando de onde você parou/.test(document.querySelector('.gd-thread').textContent),
          ro: /só tem acesso para ver/.test(document.querySelector('.gd-thread').textContent),
          stored: (await TR.data.chats.get(id)).length,
        }), ids.draft);
        assert.ok(g.btns.length && g.btns.every(Boolean), JSON.stringify(g.btns));
        assert.equal(g.continuing, false, 'the recording is not continued');
        assert.ok(g.ro, 'explains view-only access');
        assert.equal(g.stored, 1, 'the stored conversation is unchanged');
        await L.shot(page, 'fix-guide-ro-draft');
      });
    }
    assert.equal(errors.length, 0, errors.join('\n'));
    await ctx.close();
  }

  await browser.close();
  const failed = results.filter((r) => r[0] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
