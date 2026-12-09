/* TR.data + TR.audit repositories (both modes): drafts, finalize, change/confirm, versions, revert,
 * archive, pin, chats, runs, logs, vault metadata, secret scrubbing. node tests/data/data.test.js */
const { check, summary, launch, startAsync, modalButton, shot, chromium } = require('./lib');

async function suite(mode, browser) {
  console.log(`\n== TR.data (${mode}) ==`);
  const { page, errors, close } = await launch(mode, { browser });
  await page.evaluate(() => TR.auth.setup({ company: 'Horizonte Contabilidade', name: 'Rebeca Souza', login: 'rebeca', dept: 'Contábil', password: 'cafe com leite' }));
  const me = await page.evaluate(() => TR.auth.current());
  check(`[${mode}] setup logs in the first admin`, me && me.role === 'admin' && me.name === 'Rebeca Souza' && !('pw' in me), me);

  const ids = await page.evaluate(async () => {
    const a = await TR.data.areas.create({ name: 'Fiscal', icon: 'receipt', color: '#4f7cff' });
    const t = await TR.data.tasks.create(a.id, { title: 'Emitir certidão do IPTU', objective: 'Baixar a certidão' });
    return { areaId: a.id, taskId: t.id };
  });
  const d1 = await page.evaluate(async ({ taskId }) => {
    await TR.data.tasks.saveDraft(taskId, { steps: [{ id: 's1', action: 'goto', desc: 'Abra o site' }], version: 7, status: 'ready' });
    const t = await TR.data.tasks.get(taskId);
    const v = await TR.data.tasks.versions(taskId);
    return { status: t.status, version: t.version, steps: t.steps.length, versions: v.length };
  }, ids);
  check(`[${mode}] saveDraft: no version, status stays draft`, d1.status === 'draft' && d1.version === 0 && d1.steps === 1 && d1.versions === 0, d1);

  const fin = await page.evaluate(async ({ taskId }) => {
    const t = await TR.data.tasks.finalize(taskId, { destFolder: { path: 'C:\\Certidoes', label: 'Certidões', kind: 'local' }, desc2: 'Emite a certidão.' });
    const v = await TR.data.tasks.versions(taskId);
    return { status: t.status, version: t.version, versions: v.map((x) => [x.n, x.summary]), snapFolder: v[0].snapshot.destFolder.label, snapHasPinned: 'pinned' in v[0].snapshot };
  }, ids);
  check(`[${mode}] finalize: ready + version 1 (original)`, fin.status === 'ready' && fin.version === 1 && fin.versions.length === 1 && fin.versions[0][0] === 1 && fin.snapFolder === 'Certidões', fin);
  check(`[${mode}] snapshots exclude bookkeeping fields`, fin.snapHasPinned === false, fin);

  // change → confirm dialog → accept
  let h = await startAsync(page, `(id) => TR.data.tasks.change(id, { destFolder: { path: '\\\\\\\\servidor\\\\fiscal', label: 'Fiscal (rede)', kind: 'rede' } })`, ids.taskId);
  const dlg = page.locator('.modal-back .modal').last();
  await dlg.waitFor();
  const dlgText = await dlg.innerText();
  check(`[${mode}] change shows "Tem certeza que quer alterar esta tarefa?" with summary`, dlgText.includes('Tem certeza que quer alterar esta tarefa?') && dlgText.includes('mudar a pasta de destino para “Fiscal (rede)”'), dlgText);
  if (mode === 'local') await shot(page, 'confirm-change');
  await (await modalButton(page, 'Sim, alterar')).click();
  let res = await h.wait();
  check(`[${mode}] change resolves true after confirm`, res.v === true, res);

  // change → cancel
  h = await startAsync(page, `(id) => TR.data.tasks.change(id, { title: 'Outro nome' })`, ids.taskId);
  await (await modalButton(page, 'Cancelar')).click();
  res = await h.wait();
  const afterCancel = await page.evaluate(async ({ taskId }) => { const t = await TR.data.tasks.get(taskId); return { title: t.title, version: t.version }; }, ids);
  check(`[${mode}] change cancelled → false, nothing saved`, res.v === false && afterCancel.title === 'Emitir certidão do IPTU' && afterCancel.version === 2, [res, afterCancel]);

  // change without confirm (opts.confirm:false) for system-driven fixes + explicit summary
  await page.evaluate(async ({ taskId }) => TR.data.tasks.change(taskId, { steps: [{ id: 's1', action: 'goto', desc: 'Abra o site da prefeitura' }] }, { summary: 'corrigiu o passo 1', confirm: false }), ids);
  // revert to original (version 1)
  h = await startAsync(page, `(id) => TR.data.tasks.revert(id, 1)`, ids.taskId);
  const rv = await (await page.locator('.modal-back .modal').last()).innerText();
  check(`[${mode}] revert asks confirmation mentioning the original`, rv.includes('Tem certeza que quer alterar esta tarefa?') && rv.includes('versão original'), rv);
  await (await modalButton(page, 'Sim, voltar à original')).click();
  res = await h.wait();
  const rev = await page.evaluate(async ({ taskId }) => {
    const t = await TR.data.tasks.get(taskId);
    const v = await TR.data.tasks.versions(taskId);
    return { version: t.version, folder: t.destFolder && t.destFolder.label, step: t.steps[0].desc, top: v[0].summary, n: v.map((x) => x.n) };
  }, ids);
  check(`[${mode}] revert to original creates version n+1 with original content`, res.v === true && rev.version === 4 && rev.folder === 'Certidões' && rev.step === 'Abra o site' && rev.top === 'voltou à versão original' && JSON.stringify(rev.n) === '[4,3,2,1]', rev);

  // revert to version 2
  h = await startAsync(page, `(id) => TR.data.tasks.revert(id, 2)`, ids.taskId);
  await (await modalButton(page, 'Sim, voltar para esta versão')).click();
  await h.wait();
  const rev2 = await page.evaluate(async ({ taskId }) => { const t = await TR.data.tasks.get(taskId); return { v: t.version, folder: t.destFolder.label }; }, ids);
  check(`[${mode}] revert to version 2`, rev2.v === 5 && rev2.folder === 'Fiscal (rede)', rev2);

  // pin: no confirm, no version
  const pin = await page.evaluate(async ({ taskId }) => { await TR.data.tasks.pin(taskId, true); const t = await TR.data.tasks.get(taskId); return { pinned: t.pinned, v: t.version, modal: !!document.querySelector('.modal-back') }; }, ids);
  check(`[${mode}] pin: no confirmation, no new version`, pin.pinned === true && pin.v === 5 && !pin.modal, pin);

  // archive with confirm
  h = await startAsync(page, `(id) => TR.data.tasks.archive([id], true)`, ids.taskId);
  const arch = await (await page.locator('.modal-back .modal').last()).innerText();
  await (await modalButton(page, 'Sim, arquivar')).click();
  res = await h.wait();
  const ar = await page.evaluate(async ({ taskId, areaId }) => {
    const t = await TR.data.tasks.get(taskId);
    const snap = (await TR.data.tasks.version(taskId, t.version)).snapshot;
    return { archived: t.archived, archivedAt: typeof t.archivedAt === 'number' && Date.now() - t.archivedAt < 60000, snapClean: !('archivedAt' in snap) && !('archived' in snap), v: t.version, listMain: (await TR.data.tasks.list(areaId, { archived: false })).length, listArch: (await TR.data.tasks.list(areaId, { archived: true })).length };
  }, ids);
  check(`[${mode}] archive: confirm + version + archivedAt + filtered lists`, res.v === true && arch.includes('Arquivadas') && ar.archived && ar.archivedAt && ar.snapClean && ar.v === 6 && ar.listMain === 0 && ar.listArch === 1, [arch, ar]);
  // setMeta: allowed fields only
  const meta = await page.evaluate(async ({ taskId }) => {
    await TR.data.tasks.setMeta(taskId, { pop: { status: 'ready', assetId: 'x' }, title: 'hack' });
    const t = await TR.data.tasks.get(taskId); return { pop: t.pop.status, title: t.title, v: t.version };
  }, ids);
  check(`[${mode}] setMeta writes system fields only, no version`, meta.pop === 'ready' && meta.title === 'Emitir certidão do IPTU' && meta.v === 6, meta);

  // chats: trimming to 200 + secret scrub
  const ch = await page.evaluate(async ({ taskId }) => {
    const msgs = Array.from({ length: 230 }, (_, i) => ({ role: i % 2 ? 'me' : 'ai', text: 'Mensagem ' + i }));
    await TR.data.chats.replace(taskId, msgs);
    await TR.data.chats.append(taskId, { role: 'me', text: 'última', data: { password: 'segredo123', user: 'ana' } });
    const all = await TR.data.chats.get(taskId);
    return { n: all.length, first: all[0].text, last: all[all.length - 1].text, data: all[all.length - 1].data };
  }, ids);
  check(`[${mode}] chats keep the last 200 messages`, ch.n === 200 && ch.last === 'última' && ch.first === 'Mensagem 31', ch);
  check(`[${mode}] secrets are scrubbed before saving`, ch.data && ch.data.user === 'ana' && !('password' in ch.data), ch.data);

  // runs
  const rn = await page.evaluate(async ({ taskId }) => {
    await TR.data.runs.add(taskId, { mode: 'batch', total: 3, ok: 2, fail: 1, durationMs: 4000, rows: [{ label: 'A', status: 'ok' }, { label: 'B', status: 'ok' }, { label: 'C', status: 'erro', error: 'site fora do ar' }] });
    await TR.data.runs.add(taskId, { mode: 'one', total: 1, ok: 1, rows: [{ label: 'D', status: 'ok', outputs: ['C:\\x.pdf'] }] });
    const list = await TR.data.runs.list(taskId);
    const t = await TR.data.tasks.get(taskId);
    return { n: list.length, newest: list[0].mode, runCount: t.runCount, last: !!t.lastRunAt, v: t.version };
  }, ids);
  check(`[${mode}] runs.add aggregates per month and updates runCount/lastRunAt (no version)`, rn.n === 2 && rn.newest === 'one' && rn.runCount === 2 && rn.last && rn.v === 6, rn);

  // vault metadata: whitelist
  const vi = await page.evaluate(async () => {
    const it = await TR.data.vaultItems.save({ label: 'Prefeitura', site: 'https://x.gov.br', kind: 'login', bwItemId: 'bw1', members: ['m1'], password: 'nunca', username: 'joao' });
    const raw = await TR.store.get('vaultitems/' + it.id);
    return Object.keys(raw).sort();
  });
  check(`[${mode}] vault items keep metadata only`, !vi.includes('password') && !vi.includes('username') && vi.includes('bwItemId'), vi);

  // audit log
  const lg = await page.evaluate(async () => {
    const e = await TR.audit.list({});
    return { n: e.length, sentences: e.map((x) => TR.audit.sentence(x)), docs: (await TR.store.list('logs')).map((d) => d.id) };
  });
  const s = lg.sentences;
  check(`[${mode}] logs aggregated in one doc per person/day`, lg.docs.length === 1 && /^\d{4}-\d{2}-\d{2}_m/.test(lg.docs[0]), lg.docs);
  check(`[${mode}] readable change line`, s.includes('Rebeca Souza alterou a tarefa Emitir certidão do IPTU — mudou a pasta de destino para “Fiscal (rede)”'), s);
  check(`[${mode}] readable create/revert/archive/run lines`,
    s.includes('Rebeca Souza criou a tarefa Emitir certidão do IPTU') && s.includes('Rebeca Souza voltou a tarefa Emitir certidão do IPTU à versão original')
    && s.includes('Rebeca Souza arquivou a tarefa Emitir certidão do IPTU') && s.some((x) => x.startsWith('Rebeca Souza executou a tarefa Emitir certidão do IPTU para 3 clientes — 2 concluídas, 1 com erro'))
    && s.includes('Rebeca Souza configurou o Task REC para a empresa Horizonte Contabilidade') && s.includes('Rebeca Souza criou a área Fiscal'), s);
  check(`[${mode}] no secret in any stored document`, await page.evaluate(() => {
    const dump = window.__TR_DB_MOCK__ ? JSON.stringify(window.__TR_DB_MOCK__.__dump()) : JSON.stringify(Object.fromEntries(Object.entries(localStorage)));
    return !/segredo123|nunca|cafe com leite/.test(dump);
  }));
  check(`[${mode}] password stored as PBKDF2 hash`, await page.evaluate(async () => {
    const t = await TR.store.list('team'); const pw = t[0].pw;
    return pw.alg === 'pbkdf2-sha256' && pw.iter === 210000 && atob(pw.salt).length === 16 && atob(pw.hash).length === 32;
  }));
  check(`[${mode}] no console errors`, errors.length === 0, errors);
  await close();
}

(async () => {
  const browser = await chromium.launch();
  await suite('mock', browser);
  await suite('local', browser);
  await browser.close();
  process.exit(summary() ? 1 : 0);
})();
