// Leak test — ABSOLUTE RULE: no secret value ever appears in a response, event, log line or error message.
// One engine (debug log on) goes through every path that touches a secret: master password (wrong and
// right), two-step code, unlock, personal API key, organization API key and its access token, item
// passwords (create/update/fill), a recording where the person types a password, runs that fill from the
// vault or wait for the person to type it, and error paths. Then every byte of stdout/stderr and the
// argv of every `bw` call is searched for each secret. The engine's own counter must also show that the
// masking safety net was never needed (nothing even tried to emit a secret).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startEngine, startSite, center, find, sleep } from './helpers.mjs';
import { start as startApi, ORG_KEY } from '../../tests/fixtures/fake-bw-api.mjs';
import { addSecret, scrubStr, send, _setWriter, redactionStats } from '../lib/proto.mjs';

const EMAIL = 'admin@contabilidade.exemplo';
const S = {
  master: 'Mestra-de-teste-123',
  wrongMaster: 'Mestra-errada-456',
  itemPw: 'Prefeitura#2026',
  newItemPw: 'Novo&Segredo 99/ç',
  updatedPw: 'Atualizado-Segredo-77',
  personalSecret: 'cs-pessoal-xyz',
  orgSecret: ORG_KEY.clientSecret,
  typed: 'Digitada-Pela-Pessoa-55',
  totpSeed: 'JBSWY3DPEHPK3PXP',
};
let eng, site, api, fakeFile;
const sessionKeys = new Set();
const fake = () => JSON.parse(fs.readFileSync(fakeFile, 'utf8'));
const grabKey = () => { const k = fake().sessionKey; if (k) sessionKeys.add(k); };

before(async () => {
  site = await startSite();
  api = await startApi();
  eng = startEngine({ env: { TR_ENGINE_DEBUG: '1' } });
  fakeFile = path.join(eng.home, 'bw', 'fake-bw.json');
});
after(async () => { await eng?.close(); await site?.close(); await api?.close(); });

test('every secret path, then search all output', async () => {
  // Master password: wrong (the fake bw echoes it on stderr), then right with a two-step code.
  await eng.call('vault.status');
  await assert.rejects(eng.call('vault.login', { email: EMAIL, password: S.wrongMaster }), (e) => e.code === 'VAULT_AUTH');
  const st = fake(); st.account.twoFactor = { code: '904172' }; fs.writeFileSync(fakeFile, JSON.stringify(st));
  await assert.rejects(eng.call('vault.login', { email: EMAIL, password: S.master }), (e) => e.code === 'NEED_2FA');
  await eng.call('vault.code', { code: '904172' });
  grabKey();
  // Unlock wrong/right, lock.
  await eng.call('vault.lock');
  await assert.rejects(eng.call('vault.unlock', { password: S.wrongMaster }), (e) => e.code === 'VAULT_AUTH');
  await eng.call('vault.unlock', { password: S.master });
  grabKey();
  // Items with secrets.
  const { id } = await eng.call('vault.createItem', { orgId: 'org-1', collectionIds: ['col-1'], name: 'Sistema X', username: 'ana', password: S.newItemPw, totp: S.totpSeed, uri: site.url });
  await eng.call('vault.updateItem', { id, password: S.updatedPw });
  await eng.call('vault.items', {});
  await eng.call('vault.items', { search: 'Sistema' });

  // Fill into the page, snapshot it, act on it, screenshot it.
  const { sessionId: sid } = await eng.call('browser.open', { mode: 'headless' });
  await eng.call('view.start', { sessionId: sid, fps: 4 });
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/login.html' });
  await eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', field: 'username', target: { label: 'Usuário (CPF ou e-mail)' } });
  await eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', field: 'password', target: { label: 'Senha' } });
  const snap = await eng.call('page.snapshot', { sessionId: sid });
  await eng.call('act', { sessionId: sid, action: { type: 'click', ref: find(snap, (e) => e.label === 'Senha').ref } });
  await eng.call('page.screenshot', { sessionId: sid });
  // Error path: filling a secret into something that is not a field.
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/index.html' });
  await assert.rejects(eng.call('vault.fill', { sessionId: sid, itemId: id, field: 'password', target: { role: 'link', name: 'Serviços' }, timeout: 2000 }), (e) => /VAULT_FIELD|FILL_FAILED|NOT_FOUND/.test(e.code));

  // A recording where the person types a password in the live view.
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/login.html' });
  await eng.call('rec.start', { sessionId: sid });
  let s2 = await eng.call('page.snapshot', { sessionId: sid });
  await eng.call('input.click', { sessionId: sid, ...center(find(s2, (e) => e.label === 'Usuário (CPF ou e-mail)')) });
  await eng.call('input.type', { sessionId: sid, text: 'contador' });
  await eng.call('input.click', { sessionId: sid, ...center(find(s2, (e) => e.label === 'Senha')) });
  await eng.call('input.type', { sessionId: sid, text: S.typed });
  await eng.call('page.snapshot', { sessionId: sid });
  await eng.call('input.key', { sessionId: sid, key: 'Tab' });
  await sleep(500);
  const rec = await eng.call('rec.stop', { sessionId: sid });
  const pwStep = rec.steps.find((x) => x.action === 'fillSecret');
  assert.ok(pwStep && pwStep.value === null && pwStep.secret === true, 'password recorded as fillSecret');

  // Runs: vault password, then a password the person types when asked.
  const steps = [
    { action: 'goto', url: site.url + '/login.html' },
    { action: 'fill', target: { label: 'Usuário (CPF ou e-mail)' }, value: 'contador' },
    { action: 'fillSecret', target: { label: 'Senha' }, value: null, secret: { itemId: 'item-1', field: 'password' } },
    { action: 'press', target: { label: 'Senha' }, value: 'Enter' },
  ];
  let m = eng.mark();
  let r = await eng.call('run.start', { sessionId: sid, script: { version: 1, steps, success: { text: 'Bem-vindo' } } });
  let done = await eng.waitEvent('run.done', (d) => d.runId === r.runId, 60000, m);
  assert.equal(done.status, 'ok', done.error);
  m = eng.mark();
  r = await eng.call('run.start', { sessionId: sid, script: { version: 1, steps: steps.map((x) => (x.action === 'fillSecret' ? { ...x, secret: true } : x)) } });
  await eng.waitEvent('run.need', (d) => d.runId === r.runId && d.kind === 'login', 30000, m);
  await eng.call('input.type', { sessionId: sid, text: S.typed });
  await eng.call('run.continue', { sessionId: sid });
  done = await eng.waitEvent('run.done', (d) => d.runId === r.runId, 60000, m);
  assert.equal(done.status, 'ok', done.error);
  // A run whose vault item is gone (error path).
  m = eng.mark();
  await eng.call('vault.deleteItem', { id });
  r = await eng.call('run.start', { sessionId: sid, script: { version: 1, steps: steps.map((x) => (x.action === 'fillSecret' ? { ...x, secret: { itemId: id } } : x)) }, options: { retries: 0 } });
  done = await eng.waitEvent('run.done', (d) => d.runId === r.runId, 60000, m);
  assert.equal(done.status, 'failed');
  await eng.call('browser.close', { sessionId: sid });

  // Personal API key login, organization API key (+ its access token).
  await eng.call('vault.logout');
  await assert.rejects(eng.call('vault.login', { method: 'apikey', clientId: 'user.client-1', clientSecret: 'cs-errado-000', password: S.master }));
  await eng.call('vault.login', { method: 'apikey', clientId: 'user.client-1', clientSecret: S.personalSecret, password: S.master });
  grabKey();
  // bw on this computer is logged in to the API test server (vault.api.connect only sends the key to bw's own server)
  { const s = fake(); s.serverUrl = api.url; fs.writeFileSync(fakeFile, JSON.stringify(s)); }
  await assert.rejects(eng.call('vault.api.connect', { clientId: ORG_KEY.clientId, clientSecret: 'org-errada-000', serverUrl: api.url }), (e) => e.code !== 'API_SERVER_MISMATCH');
  await eng.call('vault.api.connect', { clientId: ORG_KEY.clientId, clientSecret: S.orgSecret, serverUrl: api.url });
  await eng.call('vault.api.members');
  await eng.call('vault.api.invite', { email: 'novo@contabilidade.exemplo', collectionIds: ['col-1'] });
  await eng.call('vault.status');
  const stats = await eng.call('engine.stats');
  await eng.call('shutdown');
  await eng.close();

  // ---- the search ----
  const secrets = [...Object.values(S), 'cs-errado-000', 'org-errada-000', ...sessionKeys, ...api.state.tokens];
  assert.ok(sessionKeys.size >= 2 && api.state.tokens.size >= 1);
  // stdout is ASCII-escaped JSON: search both the raw lines and their decoded content.
  const stdout = eng.stdoutRaw.join('\n') + '\n' + eng.stdoutRaw.map((l) => { try { return JSON.stringify(JSON.parse(l), null, 0).normalize(); } catch { return ''; } }).join('\n');
  const stderr = eng.stderr;
  const argv = JSON.stringify(fake().calls);
  for (const sec of secrets) {
    const json = JSON.stringify(sec).slice(1, -1);
    const ascii = json.replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const forms = [...new Set([sec, encodeURIComponent(sec), json, ascii])];
    for (const f of forms) {
      assert.ok(!stdout.includes(f), `secret found in stdout: ${sec.slice(0, 3)}…`);
      assert.ok(!stderr.includes(f), `secret found in stderr: ${sec.slice(0, 3)}…`);
    }
    if (sec !== S.typed) assert.ok(!argv.includes(sec), `secret passed to bw on the command line: ${sec.slice(0, 3)}…`);
  }
  assert.ok(stdout.length > 10000 && stderr.length > 1000, 'the engine did talk (debug log on)');
  // The safety net was never needed: nothing even tried to print a secret.
  assert.ok(stats.secrets >= 8, 'secrets registered for masking: ' + stats.secrets);
  assert.equal(stats.outputMasked, 0, 'something tried to emit a secret on stdout');
  assert.equal(stats.logMasked, 0, 'something tried to log a secret');
});

test('masking statistics: the safety net was never needed', async () => {
  const e2 = startEngine({ env: { TR_ENGINE_DEBUG: '1' } });
  try {
    const st0 = await e2.call('engine.stats');
    assert.equal(st0.outputMasked, 0);
    await assert.rejects(e2.call('vault.login', { email: EMAIL, password: S.wrongMaster }));
    await e2.call('vault.login', { email: EMAIL, password: S.master });
    const { sessionId } = await e2.call('browser.open', { mode: 'headless' });
    await e2.call('page.goto', { sessionId, url: site.url + '/login.html' });
    await e2.call('vault.fill', { sessionId, itemId: 'item-1', field: 'password', target: { label: 'Senha' } });
    await e2.call('page.snapshot', { sessionId });
    await e2.call('vault.items', {});
    const st = await e2.call('engine.stats');
    assert.ok(st.secrets >= 3, 'secrets registered for masking: ' + st.secrets);
    assert.equal(st.outputMasked, 0, 'something tried to emit a secret on stdout');
    assert.equal(st.logMasked, 0, 'something tried to log a secret');
  } finally { await e2.close(); }
});

test('the safety net itself masks registered secrets and their encodings', () => {
  const lines = [];
  _setWriter((l) => lines.push(l));
  try {
    addSecret('Segredo De Teste/1');
    addSecret('abc'); // too short: ignored (would mangle normal text)
    send({ id: 'x', ok: true, result: { a: 'antes Segredo De Teste/1 depois', b: ['Segredo%20De%20Teste%2F1'], c: 'Segredo+De+Teste%2F1', d: 'abc' } });
    const out = lines.join('');
    assert.ok(!out.includes('Segredo De Teste/1') && !out.includes('Segredo%20De%20Teste%2F1') && !out.includes('Segredo+De+Teste%2F1'));
    const r = JSON.parse(out).result;
    assert.equal(r.a, 'antes •••• depois');
    assert.deepEqual(r.b, ['••••']);
    assert.equal(r.c, '••••');
    assert.equal(r.d, 'abc');
    assert.equal(scrubStr('x Segredo De Teste/1 y'), 'x •••• y');
    assert.ok(redactionStats().outputMasked >= 3);
    // Documented exemption: base64 image/PDF fields are not scanned (a secret cannot appear there as text).
    lines.length = 0;
    send({ event: 'frame', data: { jpeg: 'Segredo De Teste/1' } });
    assert.match(lines.join(''), /"jpeg":"Segredo De Teste\/1"/);
  } finally { _setWriter((l) => process.stdout.write(l)); }
});
