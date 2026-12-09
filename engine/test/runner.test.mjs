// Runner: replays Scripts with {{vars}}, target fallbacks, human checks (run.need → run.continue),
// help when a target is gone (run.help → run.resolve), downloads with the file-name pattern, outputs
// (download / pdf / screenshot) and success checks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startEngine, startSite, center, find, sleep, tmpDir } from './helpers.mjs';

const TYPED_SECRET = 'Prefeitura#2026';
let eng, site, sid, dl, base;
before(async () => {
  site = await startSite();
  base = site.url;
  eng = startEngine();
  dl = tmpDir('tr-rundl-');
  const r = await eng.call('browser.open', { mode: 'headless', downloadsDir: tmpDir('tr-sessdl-') });
  sid = r.sessionId;
});
after(async () => { await eng?.close(); await site?.close(); });

const today = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`; };

/** Starts a run and answers its events with `handlers` ({'run.need': async (data) => …}); resolves with run.done. */
async function runScript(script, vars = {}, options = {}, handlers = {}) {
  const m = eng.mark();
  const offs = [];
  let runId = null;
  const queue = [];
  for (const [name, fn] of Object.entries(handlers)) {
    offs.push(eng.on(name, (d) => { if (d.sessionId === sid) queue.push(Promise.resolve().then(() => fn(d)).catch((e) => { console.error('handler failed', e); })); }));
  }
  try {
    const r = await eng.call('run.start', { sessionId: sid, script, vars, options: { stepTimeout: 4000, downloadsDir: dl, ...options } });
    runId = r.runId;
    assert.equal(r.started, true);
    assert.equal(r.steps, script.steps.length);
    const done = await eng.waitEvent('run.done', (d) => d.runId === runId, 120000, m);
    await Promise.all(queue);
    return { done, events: eng.events.slice(m).filter((e) => e.data && e.data.runId === runId) };
  } finally { offs.forEach((f) => f()); }
}

/** What the person does when the run asks for the captcha: tick "Não sou um robô" in the live view, then "Já resolvi". */
async function tickCaptcha() {
  const snap = await eng.call('page.snapshot', { sessionId: sid });
  const box = find(snap, (e) => e.role === 'checkbox' && /robô/.test(e.name), 'captcha');
  await eng.call('input.click', { sessionId: sid, ...center(box) });
  await sleep(700); // the fake captcha "verifies" for 400 ms
  const c = await eng.call('run.continue', { sessionId: sid });
  assert.equal(c.ok, true);
}

/** The Certidão negativa script as the recorder produces it (see recorder.test.mjs). */
function cndScript({ humanStep = false } = {}) {
  const steps = [
    { id: 's1', action: 'goto', url: base + '/index.html', desc: 'Abra o portal da prefeitura' },
    { id: 's2', action: 'click', target: { role: 'link', name: 'Certidões Negativa de débitos, cadastral e outras', text: 'Certidões Negativa de débitos, cadastral e outras', css: 'a.card[href="/certidoes.html"]', nth: 0 } },
    { id: 's3', action: 'click', target: { role: 'link', name: 'Certidão negativa de débitos CND · pessoa jurídica', css: 'a[href="/certidao-negativa.html"]', nth: 0 } },
    { id: 's4', action: 'fill', target: { role: 'textbox', name: 'CNPJ', label: 'CNPJ', css: '#cnpj', nth: 0 }, value: '{{cnpj}}' },
    { id: 's5', action: 'select', target: { role: 'combobox', name: 'Finalidade', label: 'Finalidade', css: '#finalidade', nth: 0 }, value: { label: 'Licitação', value: 'licitacao' } },
  ];
  if (humanStep) steps.push({ id: 'sh', action: 'human', target: { role: 'checkbox', name: 'Não sou um robô', css: '#naorobo' }, human: { kind: 'captcha', message: 'Marque “Não sou um robô”.' } });
  steps.push(
    { id: 's6', action: 'click', target: { role: 'button', name: 'Emitir certidão', text: 'Emitir certidão', css: 'button.btn', nth: 0 } },
    { id: 's7', action: 'download', target: { role: 'link', name: 'Baixar certidão', text: 'Baixar certidão', css: '#baixar', nth: 0 } },
  );
  return { version: 1, startUrl: base + '/index.html', vars: [{ name: 'cnpj', label: 'CNPJ', kind: 'cnpj' }], steps, output: { kind: 'download', fileName: 'Certidão {{cnpj}} {{data}}.pdf' }, success: { text: 'NADA CONSTA' } };
}

test('full run: vars, captcha need detected → person ticks → run.continue → download named by pattern', async () => {
  const script = cndScript();
  const needs = [];
  const { done, events } = await runScript(script, { cnpj: '12.345.678/0001-90' }, {}, {
    'run.need': async (d) => { needs.push(d); await tickCaptcha(); },
  });
  assert.equal(done.status, 'ok', done.error);
  assert.equal(needs.length, 1);
  assert.equal(needs[0].kind, 'captcha');
  assert.equal(needs[0].index, 5, 'asked before clicking “Emitir certidão”');
  assert.match(needs[0].message, /robô|verificação|desafio/i);
  assert.ok(needs[0].box && needs[0].box.w > 50, 'box of the captcha for the live view highlight');
  // Every step: running → ok, in order.
  const st = events.filter((e) => e.event === 'run.step').map((e) => e.data);
  for (let i = 0; i < script.steps.length; i++) {
    assert.ok(st.some((x) => x.index === i && x.status === 'running'), 'running ' + i);
    assert.ok(st.some((x) => x.index === i && x.status === 'ok'), 'ok ' + i);
  }
  assert.equal(st.find((x) => x.index === 3 && x.status === 'running').message, 'Digite “12.345.678/0001-90” no campo “CNPJ”');
  // Output: the downloaded PDF, saved with the Windows-safe name from the pattern.
  assert.equal(done.outputs.length, 1);
  const out = done.outputs[0];
  assert.equal(out.name, `Certidão 12.345.678-0001-90 ${today()}.pdf`);
  assert.equal(path.dirname(out.path), dl);
  assert.equal(fs.readFileSync(out.path).subarray(0, 5).toString(), '%PDF-');
  assert.equal(done.extracted.successText, 'NADA CONSTA');
  assert.match(done.extracted.url, /resultado\.html\?cnpj=12\.345\.678/);
  assert.deepEqual(done.fixes, []);
  assert.equal(done.error, null);
  assert.ok(done.durationMs > 0);
  // Same pattern again: never overwrites.
  const again = await runScript(cndScript({ humanStep: true }), { cnpj: '12.345.678/0001-90' }, {}, { 'run.need': tickCaptcha });
  assert.equal(again.done.status, 'ok', again.done.error);
  assert.equal(again.done.outputs[0].name, `Certidão 12.345.678-0001-90 ${today()} (2).pdf`);
});

test('human step: run.need waits; run.status shows it; second run.start is BUSY; run.abort ends the run', async () => {
  const script = { version: 1, steps: [
    { action: 'goto', url: base + '/certidao-negativa.html' },
    { action: 'human', human: { kind: 'captcha', message: 'Resolva a verificação “Não sou um robô”.' } },
    { action: 'click', target: { role: 'button', name: 'Emitir certidão' } },
  ] };
  const p = runScript(script, {}, {}, {
    'run.need': async (d) => {
      assert.equal(d.index, 1);
      assert.equal(d.message, 'Resolva a verificação “Não sou um robô”.');
      const st = await eng.call('run.status', { sessionId: sid });
      assert.equal(st.running, true);
      assert.deepEqual(st.waiting, { kind: 'need', index: 1 });
      await assert.rejects(eng.call('run.start', { sessionId: sid, script }), (e) => e.code === 'BUSY');
      await assert.rejects(eng.call('rec.start', { sessionId: sid }), (e) => e.code === 'BUSY');
      const a = await eng.call('run.abort', { sessionId: sid });
      assert.equal(a.ok, true);
    },
  });
  const { done } = await p;
  assert.equal(done.status, 'aborted');
  assert.equal(done.errorCode, 'ABORTED');
  assert.equal(done.error, 'Execução parada.');
  const st = await eng.call('run.status', { sessionId: sid });
  assert.equal(st.running, false);
  assert.deepEqual(await eng.call('run.continue', { sessionId: sid }), { ok: false });
});

test('help: target gone → run.help with snapshot → run.resolve {ref} → continues; fixes reported', async () => {
  const script = { version: 1, steps: [
    { action: 'goto', url: base + '/certidao-negativa-v2.html' },
    { action: 'fill', target: { label: 'CNPJ', css: '#cnpj' }, value: '{{cnpj}}' },
    { action: 'human', human: { kind: 'captcha' } },
    { action: 'click', target: { role: 'button', name: 'Emitir certidão', text: 'Emitir certidão', css: '#emitir' } },
  ], success: { url: '*/resultado.html*' } };
  const helps = [];
  const { done, events } = await runScript(script, { cnpj: '11222333000181' }, { stepTimeout: 2500 }, {
    'run.need': tickCaptcha,
    'run.help': async (d) => {
      helps.push(d);
      assert.equal(d.index, 3);
      assert.equal(d.reason, 'not_found');
      assert.match(d.message, /^Não achei/);
      assert.equal(d.step.target.name, 'Emitir certidão');
      assert.ok(!('shot' in d.step), 'help step travels without the screenshot');
      assert.match(d.snapshot.url, /certidao-negativa-v2/);
      // What Claude would answer: the new button.
      const btn = find(d.snapshot, (e) => e.role === 'button' && e.name === 'Gerar documento');
      assert.deepEqual(await eng.call('run.resolve', { sessionId: sid, index: 99, fix: { ref: btn.ref } }), { ok: false }, 'wrong index is ignored');
      assert.deepEqual(await eng.call('run.resolve', { sessionId: sid, index: 3, fix: { ref: btn.ref } }), { ok: true });
    },
  });
  assert.equal(done.status, 'ok', done.error);
  assert.equal(helps.length, 1);
  assert.equal(done.fixes.length, 1);
  assert.equal(done.fixes[0].index, 3);
  assert.equal(done.fixes[0].newTarget.role, 'button');
  assert.equal(done.fixes[0].newTarget.name, 'Gerar documento');
  assert.ok(events.some((e) => e.event === 'run.step' && e.data.index === 3 && e.data.status === 'retry'));
  assert.ok(events.some((e) => e.event === 'run.step' && e.data.index === 3 && e.data.status === 'ok' && e.data.via === 'help-ref'));
});

test('fallbacks: renamed button still found by its recorded css (weak strategy, after a delay)', async () => {
  const script = { version: 1, steps: [
    { action: 'goto', url: base + '/certidao-negativa-v2.html' },
    { action: 'fill', target: { role: 'textbox', name: 'CNPJ (antigo)', label: 'CNPJ da empresa', css: '#cnpj' }, value: '11.222.333/0001-81' },
    { action: 'human', human: { kind: 'captcha' } },
    { action: 'click', target: { role: 'button', name: 'Emitir certidão', css: 'button.btn' } },
  ], success: { url: '*/resultado.html*' } };
  const { done, events } = await runScript(script, {}, { stepTimeout: 3000 }, { 'run.need': tickCaptcha, 'run.help': () => assert.fail('help not expected') });
  assert.equal(done.status, 'ok', done.error);
  const ok = (i) => events.find((e) => e.event === 'run.step' && e.data.index === i && e.data.status === 'ok').data;
  assert.equal(ok(1).via, 'css');
  assert.equal(ok(3).via, 'css-path');
});

test('target by {target} fix, skip by run.resolve, optional step, checkpoint and screenshot output', async () => {
  const script = { version: 1, startUrl: base + '/resultado.html?cnpj={{cnpj}}&finalidade=outros', steps: [
    { action: 'click', optional: true, target: { role: 'button', name: 'Fechar aviso' } },
    { action: 'click', target: { role: 'button', name: 'Imprimir' } },
    { action: 'checkpoint', target: { css: '#situacao-xyz' } },
    { action: 'checkpoint', value: 'NADA CONSTA' },
  ], output: { kind: 'screenshot', fileName: 'Tela {{cnpj}}' } };
  const { done, events } = await runScript(script, { cnpj: '12345678000190' }, { stepTimeout: 2000 }, {
    'run.help': async (d) => {
      if (d.index === 1) await eng.call('run.resolve', { sessionId: sid, index: 1, fix: { action: 'skip' } });
      else await eng.call('run.resolve', { sessionId: sid, index: d.index, fix: { target: { text: 'NADA CONSTA' } } });
    },
  });
  assert.equal(done.status, 'ok', done.error);
  assert.ok(events.some((e) => e.event === 'run.step' && e.data.index === 0 && e.data.skipped), 'optional step skipped');
  assert.deepEqual(done.fixes, [{ index: 2, newTarget: { text: 'NADA CONSTA' } }]);
  assert.equal(done.extracted.passo3, 'NADA CONSTA');
  assert.equal(done.outputs.length, 1);
  assert.equal(done.outputs[0].kind, 'screenshot');
  assert.equal(done.outputs[0].name, 'Tela 12345678000190.png');
  assert.equal(fs.readFileSync(done.outputs[0].path).subarray(1, 4).toString(), 'PNG');
});

test('pdf output of the final page; failed success check; missing vars', async () => {
  const pdf = await runScript({ version: 1, steps: [{ action: 'goto', url: base + '/resultado.html?cnpj={{cnpj}}' }], output: { kind: 'pdf', fileName: 'Comprovante {{cnpj}} {{competencia}}' } }, { cnpj: '12.345.678/0001-90' });
  assert.equal(pdf.done.status, 'ok', pdf.done.error);
  const out = pdf.done.outputs[0];
  assert.equal(out.kind, 'pdf');
  assert.match(out.name, /^Comprovante 12\.345\.678-0001-90 \d\d-\d{4}\.pdf$/);
  const bytes = fs.readFileSync(out.path);
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.ok(bytes.length > 2000);

  const fail = await runScript({ version: 1, steps: [{ action: 'goto', url: base + '/resultado.html' }], success: { text: 'Débitos encontrados' } }, {}, { stepTimeout: 1500 });
  assert.equal(fail.done.status, 'failed');
  assert.equal(fail.done.errorCode, 'CHECK_FAILED');
  assert.match(fail.done.error, /não apareceu o resultado esperado: “Débitos encontrados”/);

  const miss = await runScript({ version: 1, steps: [{ action: 'goto', url: base + '/x?c={{cnpj}}&m={{competencia}}' }, { action: 'fill', target: { label: 'CNPJ' }, value: '{{inscrição}}' }] }, {});
  assert.equal(miss.done.status, 'failed');
  assert.equal(miss.done.errorCode, 'MISSING_VARS');
  assert.equal(miss.done.error, 'Falta o valor de: “cnpj”, “inscrição”.');
  assert.equal(miss.done.failedIndex, null);
});

test('a failing step is retried, then reported with its index', async () => {
  const { done, events } = await runScript({ version: 1, steps: [
    { action: 'goto', url: base + '/index.html' },
    { action: 'wait', value: 'Texto que nunca aparece' },
  ] }, {}, { stepTimeout: 1000, retries: 1 });
  assert.equal(done.status, 'failed');
  assert.equal(done.failedIndex, 1);
  assert.ok(events.some((e) => e.event === 'run.step' && e.data.index === 1 && e.data.status === 'retry'));
  assert.ok(events.some((e) => e.event === 'run.step' && e.data.index === 1 && e.data.status === 'failed'));
  assert.equal(done.errorCode, 'TIMEOUT');
  assert.ok(done.error && !/Timeout \d+ms|locator\(|waitFor/.test(done.error), 'friendly message, no Playwright internals: ' + done.error);
});

test('verification-code page detected when the next target is missing (run.need code)', async () => {
  const script = { version: 1, steps: [
    { action: 'goto', url: base + '/codigo.html' },
    { action: 'click', target: { role: 'link', name: 'Ver certidões' } },
  ], success: { url: '*/certidoes.html' } };
  const needs = [];
  const { done } = await runScript(script, {}, { stepTimeout: 1500 }, {
    'run.need': async (d) => {
      needs.push(d);
      const snap = await eng.call('page.snapshot', { sessionId: sid });
      await eng.call('input.click', { sessionId: sid, ...center(find(snap, (e) => e.label === 'Código de verificação')) });
      await eng.call('input.type', { sessionId: sid, text: '123456' });
      await eng.call('input.click', { sessionId: sid, ...center(find(snap, (e) => e.role === 'button' && e.name === 'Confirmar')) });
      await sleep(300);
      await eng.call('run.continue', { sessionId: sid });
    },
    'run.help': () => assert.fail('help not expected'),
  });
  assert.equal(done.status, 'ok', done.error);
  assert.equal(needs.length, 1);
  assert.equal(needs[0].kind, 'code');
  assert.equal(needs[0].index, 1);
  assert.match(needs[0].message, /código/i);
});

test('recorded password without a vault item: run.need login, the person types it, never logged', async () => {
  const script = { version: 1, steps: [
    { action: 'goto', url: base + '/login.html' },
    { action: 'fill', target: { label: 'Usuário (CPF ou e-mail)', css: '#usuario' }, value: 'contador' },
    { action: 'fillSecret', target: { label: 'Senha', css: '#senha' }, value: null, secret: true },
    { action: 'press', target: { label: 'Senha', css: '#senha' }, value: 'Enter' },
  ], success: { text: 'Bem-vindo ao Portal do Contribuinte.' } };
  const needs = [];
  const { done } = await runScript(script, {}, {}, {
    'run.need': async (d) => {
      needs.push(d);
      // The runner focused the password field: the person just types in the live view.
      await eng.call('input.type', { sessionId: sid, text: TYPED_SECRET });
      await eng.call('run.continue', { sessionId: sid });
    },
  });
  assert.equal(done.status, 'ok', done.error);
  assert.equal(needs[0].kind, 'login');
  assert.ok(needs[0].box && needs[0].box.w > 50);
  const st = JSON.parse(await (await fetch(base + '/__state')).text());
  assert.equal(st.logins.at(-1).ok, true);
  assert.ok(!eng.allOutput().includes(TYPED_SECRET));
});

test('goto to a file address saves it as the download output', async () => {
  const { done } = await runScript({ version: 1, steps: [{ action: 'goto', url: base + '/baixar/certidao.pdf?cnpj=1' }], output: { kind: 'download', fileName: 'Arquivo {{data}}' } });
  assert.equal(done.status, 'ok', done.error);
  assert.equal(done.outputs[0].name, `Arquivo ${today()}.pdf`);
});

test('run.start validation', async () => {
  await assert.rejects(eng.call('run.start', { sessionId: sid, script: { steps: 'x' } }), (e) => e.code === 'BAD_ARGS');
  await assert.rejects(eng.call('run.start', { sessionId: 'nope', script: { steps: [] } }), (e) => e.code === 'NO_SESSION');
  const { done } = await runScript({ version: 1, steps: [{ action: 'click' }] });
  assert.equal(done.status, 'failed');
  assert.equal(done.errorCode, 'BAD_STEP');
});
