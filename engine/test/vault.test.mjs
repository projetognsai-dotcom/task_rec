// Vault (Bitwarden) through the fake `bw` CLI (tests/fixtures/fake-bw.mjs) and a fake Public API server
// (tests/fixtures/fake-bw-api.mjs): login (password, two-step code, new-device code, API key, server
// region), unlock/lock, orgs/collections/members/items, item CRUD and collections, vault.fill into a
// page, a run with a vault password, and the organization Public API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startEngine, startSite, center, find, sleep, tmpDir, saveShot } from './helpers.mjs';
import { start as startApi, ORG_KEY } from '../../tests/fixtures/fake-bw-api.mjs';
import { apiHosts } from '../lib/vault.mjs';

const EMAIL = 'admin@contabilidade.exemplo';
const MASTER = 'Mestra-de-teste-123';
const ITEM_PW = 'Prefeitura#2026';
const NEW_PW = 'Erp-Segredo-77';
const NEW_PW2 = 'Erp-Segredo-88';

let eng, site, api, fakeFile, sid;
before(async () => {
  site = await startSite();
  api = await startApi();
  eng = startEngine();
  fakeFile = path.join(eng.home, 'bw', 'fake-bw.json');
  sid = (await eng.call('browser.open', { mode: 'headless' })).sessionId;
});
after(async () => { await eng?.close(); await site?.close(); await api?.close(); });

const fake = () => JSON.parse(fs.readFileSync(fakeFile, 'utf8'));
function editFake(fn) { const s = fake(); fn(s); fs.writeFileSync(fakeFile, JSON.stringify(s)); }
const login = (extra = {}) => eng.call('vault.login', { email: EMAIL, password: MASTER, ...extra });

test('status before connecting; locked commands are refused', async () => {
  const st = await eng.call('vault.status');
  assert.equal(st.installed, true);
  assert.equal(st.loggedIn, false);
  assert.equal(st.unlocked, false);
  assert.equal(st.serverUrl, 'https://vault.bitwarden.com');
  await assert.rejects(eng.call('vault.orgs'), (e) => e.code === 'VAULT_LOCKED' && /cofre está fechado/.test(e.message));
  await assert.rejects(eng.call('vault.login', { email: EMAIL }), (e) => e.code === 'BAD_ARGS');
  await assert.rejects(eng.call('vault.code', { code: '123' }), (e) => e.code === 'NO_PENDING');
});

test('login: wrong password → friendly VAULT_AUTH (bw stderr never forwarded); EU server; right password', async () => {
  await assert.rejects(eng.call('vault.login', { email: EMAIL, password: 'senha-errada-1' }), (e) => e.code === 'VAULT_AUTH' && e.error.message === 'E-mail ou senha mestra incorretos. Confira e tente de novo com calma.');
  const r = await login({ serverUrl: 'https://vault.bitwarden.eu/' });
  assert.deepEqual(r, { loggedIn: true, unlocked: true, email: EMAIL });
  assert.equal(fake().serverUrl, 'https://vault.bitwarden.eu');
  const st = await eng.call('vault.status');
  assert.equal(st.unlocked, true);
  assert.equal(st.email, EMAIL);
  assert.equal(st.serverUrl, 'https://vault.bitwarden.eu');
  assert.ok(!eng.allOutput().includes('senha-errada-1'));
});

test('orgs, collections, members, items (metadata only)', async () => {
  assert.deepEqual(await eng.call('vault.orgs'), [{ id: 'org-1', name: 'Contabilidade Exemplo' }]);
  assert.deepEqual(await eng.call('vault.collections', { orgId: 'org-1' }), [{ id: 'col-1', name: 'Task REC · Ana', organizationId: 'org-1' }]);
  const c = await eng.call('vault.createCollection', { orgId: 'org-1', name: 'Task REC · Bruno', memberIds: ['mem-2'] });
  assert.equal(c.name, 'Task REC · Bruno');
  assert.equal(fake().collections.find((x) => x.id === c.id).users[0].id, 'mem-2');
  assert.equal((await eng.call('vault.collections', { orgId: 'org-1' })).length, 2);
  const mem = await eng.call('vault.members', { orgId: 'org-1' });
  assert.deepEqual(mem.map((m) => m.email), ['admin@contabilidade.exemplo', 'ana@contabilidade.exemplo']);
  const items = await eng.call('vault.items', { orgId: 'org-1' });
  assert.equal(items.length, 1);
  assert.deepEqual(Object.keys(items[0]).sort(), ['collectionIds', 'hasPassword', 'hasTotp', 'id', 'name', 'organizationId', 'revisionDate', 'type', 'uri', 'username']);
  assert.equal(items[0].username, 'contador');
  assert.equal(items[0].hasPassword, true);
  assert.ok(!JSON.stringify(items).includes(ITEM_PW));
  assert.equal((await eng.call('vault.items', { search: 'prefeitura' })).length, 1);
  assert.equal((await eng.call('vault.items', { collectionId: 'col-9' })).length, 0);
  await assert.rejects(eng.call('vault.collections', {}), (e) => e.code === 'BAD_ARGS');
});

test('create / update / share / delete items; secrets go to bw through stdin, never argv', async () => {
  await assert.rejects(eng.call('vault.createItem', { orgId: 'org-1', name: 'Sem dono', password: 'x-y-z-1' }), (e) => e.code === 'BAD_ARGS');
  const { id } = await eng.call('vault.createItem', { orgId: 'org-1', collectionIds: ['col-1'], name: 'ERP Web', uri: site.url + '/erp/', username: 'ana', password: NEW_PW, notes: 'Acesso do financeiro' });
  assert.ok(id);
  let it = fake().items.find((x) => x.id === id);
  assert.equal(it.login.password, NEW_PW);
  assert.equal(it.organizationId, 'org-1');
  assert.deepEqual(it.collectionIds, ['col-1']);
  await eng.call('vault.updateItem', { id, name: 'ERP Web (novo)', password: NEW_PW2 });
  it = fake().items.find((x) => x.id === id);
  assert.equal(it.name, 'ERP Web (novo)');
  assert.equal(it.login.password, NEW_PW2);
  assert.equal(it.login.username, 'ana', 'untouched fields kept');
  await eng.call('vault.updateItem', { id, password: '' });
  assert.equal(fake().items.find((x) => x.id === id).login.password, NEW_PW2, 'empty password keeps the old one');
  const colB = (await eng.call('vault.collections', { orgId: 'org-1' })).find((c) => c.name.endsWith('Bruno')).id;
  const sh = await eng.call('vault.setItemCollections', { id, orgId: 'org-1', collectionIds: ['col-1', colB] });
  assert.deepEqual(sh.collectionIds, ['col-1', colB]);
  assert.deepEqual(fake().items.find((x) => x.id === id).collectionIds, ['col-1', colB]);
  assert.deepEqual(await eng.call('vault.deleteItem', { id }), { deleted: true });
  assert.ok(!fake().items.some((x) => x.id === id));
  await assert.rejects(eng.call('vault.deleteItem', { id }), (e) => e.code === 'NOT_FOUND');
  const sync = await eng.call('vault.sync');
  assert.equal(sync.synced, true);
  assert.ok(fake().lastSync);
  const argv = JSON.stringify(fake().calls);
  for (const s of [MASTER, NEW_PW, NEW_PW2, ITEM_PW, 'senha-errada-1']) assert.ok(!argv.includes(s), 'secret in bw argv: ' + s);
  assert.ok(!eng.allOutput().includes(NEW_PW) && !eng.allOutput().includes(NEW_PW2));
});

test('vault.fill types username/password into the page (masked) — the value never comes back', async () => {
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/login.html' });
  let snap = await eng.call('page.snapshot', { sessionId: sid });
  const r1 = await eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', field: 'username', target: { label: 'Usuário (CPF ou e-mail)' } });
  assert.deepEqual(r1, { filled: true, field: 'username' });
  const pw = find(snap, (e) => e.label === 'Senha');
  const r2 = await eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', field: 'password', ref: pw.ref });
  assert.deepEqual(r2, { filled: true, field: 'password' });
  snap = await eng.call('page.snapshot', { sessionId: sid });
  assert.equal(find(snap, (e) => e.label === 'Usuário (CPF ou e-mail)').value, 'contador');
  assert.equal(find(snap, (e) => e.label === 'Senha').value, '••••');
  if (process.env.TR_SHOTS_DIR) {
    const shot = await eng.call('page.screenshot', { sessionId: sid });
    fs.writeFileSync(path.join(process.env.TR_SHOTS_DIR, 'vault-fill.png'), Buffer.from(shot.png, 'base64'));
  }
  await eng.call('input.click', { sessionId: sid, ...center(find(snap, (e) => e.role === 'button' && e.name === 'Entrar')) });
  await sleep(800);
  const st = JSON.parse(await (await fetch(site.url + '/__state')).text());
  assert.equal(st.logins.at(-1).ok, true);
  assert.equal(st.logins.at(-1).user, 'contador');
  await assert.rejects(eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', ref: 'e999' }), (e) => e.code === 'NOT_FOUND');
  await assert.rejects(eng.call('vault.fill', { sessionId: sid, ref: 'e1' }), (e) => e.code === 'BAD_ARGS');
});

const loginScript = () => ({ version: 1, steps: [
  { action: 'goto', url: site.url + '/login.html' },
  { action: 'fill', target: { label: 'Usuário (CPF ou e-mail)' }, value: 'contador' },
  { action: 'fillSecret', target: { label: 'Senha', css: '#senha' }, value: null, secret: { itemId: 'item-1', field: 'password' } },
  { action: 'click', target: { role: 'button', name: 'Entrar' } },
], success: { text: 'Bem-vindo ao Portal do Contribuinte.' } });

test('run with a vault password; locked vault → run.need vault → vault.unlock → run.continue', async () => {
  let m = eng.mark();
  let r = await eng.call('run.start', { sessionId: sid, script: loginScript(), vars: {} });
  let done = await eng.waitEvent('run.done', (d) => d.runId === r.runId, 60000, m);
  assert.equal(done.status, 'ok', done.error);

  assert.deepEqual(await eng.call('vault.lock'), { unlocked: false });
  assert.equal((await eng.call('vault.status')).unlocked, false);
  await assert.rejects(eng.call('vault.unlock', { password: 'nao-e-essa' }), (e) => e.code === 'VAULT_AUTH' && /senha mestra não confere/.test(e.message));
  m = eng.mark();
  r = await eng.call('run.start', { sessionId: sid, script: loginScript(), vars: {} });
  const need = await eng.waitEvent('run.need', (d) => d.runId === r.runId, 30000, m);
  assert.equal(need.kind, 'vault');
  assert.equal(need.index, 2);
  assert.deepEqual(await eng.call('vault.unlock', { password: MASTER }), { unlocked: true });
  await eng.call('run.continue', { sessionId: sid });
  done = await eng.waitEvent('run.done', (d) => d.runId === r.runId, 60000, m);
  assert.equal(done.status, 'ok', done.error);
  assert.ok(!eng.allOutput().includes(ITEM_PW));
});

test('a vault secret goes only to its own site and into the right kind of field; a refused fix is never reported', async () => {
  const other = site.url.replace('127.0.0.1', 'localhost'); // same server, another site for the browser
  const value = async (label) => find(await eng.call('page.snapshot', { sessionId: sid }), (e) => e.label === label).value;
  // another site: item-1 belongs to http://127.0.0.1
  await eng.call('page.goto', { sessionId: sid, url: other + '/login.html' });
  await assert.rejects(eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', field: 'password', target: { label: 'Senha' } }),
    (e) => e.code === 'VAULT_ORIGIN' && /localhost/.test(e.message) && /127\.0\.0\.1/.test(e.message));
  assert.equal(await value('Senha'), '');
  // right site, wrong kind of field (both ways)
  await eng.call('page.goto', { sessionId: sid, url: site.url + '/login.html' });
  await assert.rejects(eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', field: 'password', target: { label: 'Usuário (CPF ou e-mail)' } }), (e) => e.code === 'VAULT_FIELD' && /campo de senha/.test(e.message));
  await assert.rejects(eng.call('vault.fill', { sessionId: sid, itemId: 'item-1', field: 'username', target: { label: 'Senha' } }), (e) => e.code === 'VAULT_FIELD');
  assert.equal(await value('Usuário (CPF ou e-mail)'), '');
  // an item without a site address is never typed anywhere
  editFake((st) => { st.items.push({ ...st.items[0], id: 'item-nouri', name: 'Sem site', login: { ...st.items[0].login, uris: [] } }); });
  await assert.rejects(eng.call('vault.fill', { sessionId: sid, itemId: 'item-nouri', field: 'password', target: { label: 'Senha' } }), (e) => e.code === 'VAULT_ORIGIN' && /endereço do site/.test(e.message));
  // a run: the password field is gone and the help answer points at a text box → refused at once, no fix reported
  let m = eng.mark();
  let r = await eng.call('run.start', { sessionId: sid, vars: {}, options: { stepTimeout: 1500 }, script: { version: 1, steps: [
    { action: 'goto', url: site.url + '/login.html' },
    { action: 'fillSecret', target: { label: 'Senha antiga', css: '#senha-antiga' }, value: null, secret: { itemId: 'item-1', field: 'password' } },
  ] } });
  const help = await eng.waitEvent('run.help', (d) => d.runId === r.runId, 30000, m);
  await eng.call('run.resolve', { sessionId: sid, index: 1, fix: { ref: find(help.snapshot, (e) => e.label === 'Usuário (CPF ou e-mail)').ref } });
  let done = await eng.waitEvent('run.done', (d) => d.runId === r.runId, 30000, m);
  assert.equal(done.status, 'failed'); assert.equal(done.errorCode, 'VAULT_FIELD'); assert.equal(done.failedIndex, 1);
  assert.deepEqual(done.fixes, []);
  assert.equal(await value('Usuário (CPF ou e-mail)'), '');
  // a run whose start address was changed to another site
  m = eng.mark();
  r = await eng.call('run.start', { sessionId: sid, vars: {}, script: { version: 1, steps: [
    { action: 'goto', url: other + '/login.html' },
    { action: 'fillSecret', target: { label: 'Senha', css: '#senha' }, value: null, secret: { itemId: 'item-1', field: 'password' } },
  ] } });
  done = await eng.waitEvent('run.done', (d) => d.runId === r.runId, 30000, m);
  assert.equal(done.status, 'failed'); assert.equal(done.errorCode, 'VAULT_ORIGIN');
  assert.equal(await value('Senha'), '');
  assert.ok(!eng.allOutput().includes(ITEM_PW));
});

test('two-step login: NEED_2FA → wrong code → CODE_INVALID → right code', async () => {
  await eng.call('vault.logout');
  assert.equal((await eng.call('vault.status')).loggedIn, false);
  editFake((s) => { s.account.twoFactor = { code: '481516' }; });
  await assert.rejects(login(), (e) => e.code === 'NEED_2FA' && e.error.stage === '2fa' && /código/.test(e.message));
  assert.equal((await eng.call('vault.status')).pending, '2fa');
  await assert.rejects(eng.call('vault.code', { code: '000000' }), (e) => e.code === 'CODE_INVALID');
  await assert.rejects(login(), (e) => e.code === 'NEED_2FA');
  assert.deepEqual(await eng.call('vault.code', { code: '481516' }), { loggedIn: true, unlocked: true, email: EMAIL });
  await eng.call('vault.logout');
  // Code given up front.
  assert.equal((await login({ code: '481516' })).unlocked, true);
  await eng.call('vault.logout');
});

test('new-device verification code (e-mail OTP)', async () => {
  editFake((s) => { s.account.twoFactor = null; s.account.newDevice = { code: '778899' }; s.knownDevice = false; });
  await assert.rejects(login(), (e) => e.code === 'NEED_DEVICE_CODE' && /e-mail/.test(e.message));
  assert.equal((await eng.call('vault.login', { code: '778899' })).unlocked, true, 'vault.login {code} also answers a pending login');
  await eng.call('vault.logout');
  assert.equal((await login()).unlocked, true, 'known device: no code the second time');
});

test('personal API key login (method apikey)', async () => {
  await eng.call('vault.logout');
  await assert.rejects(eng.call('vault.login', { method: 'apikey', clientId: 'user.client-1', clientSecret: 'errado', password: MASTER }), (e) => e.code === 'VAULT_ERROR' || e.code === 'VAULT_AUTH');
  const r = await eng.call('vault.login', { method: 'apikey', clientId: 'user.client-1', clientSecret: 'cs-pessoal-xyz', password: MASTER });
  assert.equal(r.unlocked, true);
  assert.equal(r.email, EMAIL);
  assert.equal((await eng.call('vault.orgs')).length, 1);
  assert.ok(!JSON.stringify(fake().calls).includes('cs-pessoal-xyz'));
});

test('organization Public API: connect, members, invite, member collections', async () => {
  await assert.rejects(eng.call('vault.api.members'), (e) => e.code === 'API_NOT_CONNECTED');
  // the key only goes to the server this computer's bw is connected to: another serverUrl, or identity/api overrides, are refused
  const before = fake().serverUrl;
  editFake((s) => { s.serverUrl = api.url; });
  const reqs0 = api.state.requests.length;
  await assert.rejects(eng.call('vault.api.connect', { clientId: ORG_KEY.clientId, clientSecret: ORG_KEY.clientSecret, serverUrl: 'https://outro-servidor.exemplo' }), (e) => e.code === 'API_SERVER_MISMATCH' && /mesmo/.test(e.message));
  await assert.rejects(eng.call('vault.api.connect', { clientId: ORG_KEY.clientId, clientSecret: ORG_KEY.clientSecret, identityUrl: 'http://127.0.0.1:9/identity', apiUrl: 'http://127.0.0.1:9/api' }), (e) => e.code === 'API_SERVER_MISMATCH');
  assert.equal(api.state.requests.length, reqs0, 'no request was sent for a refused server');
  await assert.rejects(eng.call('vault.api.connect', { clientId: ORG_KEY.clientId, clientSecret: 'errada', serverUrl: api.url }), (e) => e.code === 'API_AUTH');
  const c = await eng.call('vault.api.connect', { clientId: ORG_KEY.clientId, clientSecret: ORG_KEY.clientSecret, serverUrl: api.url });
  assert.deepEqual(c, { connected: true, apiHost: api.url + '/api' });
  assert.deepEqual(await eng.call('vault.api.status'), { connected: true, apiHost: api.url + '/api' });
  const members = await eng.call('vault.api.members');
  assert.equal(members.length, 2);
  assert.deepEqual(members[1], { id: 'mem-2', userId: 'user-2', name: 'Ana', email: 'ana@contabilidade.exemplo', type: 2, status: 2, collections: ['col-1'] });
  const inv = await eng.call('vault.api.invite', { email: 'bruno@contabilidade.exemplo', collectionIds: ['col-2'] });
  assert.equal(inv.email, 'bruno@contabilidade.exemplo');
  assert.equal(inv.status, 0);
  assert.deepEqual(inv.collections, ['col-2']);
  const post = api.state.requests.find((x) => x.method === 'POST' && x.path === '/api/public/members');
  assert.deepEqual(post.body, { type: 2, email: 'bruno@contabilidade.exemplo', externalId: null, collections: [{ id: 'col-2', readOnly: false, hidePasswords: false, manage: false }] });
  await assert.rejects(eng.call('vault.api.invite', { email: 'bruno@contabilidade.exemplo' }), (e) => e.code === 'API_ERROR' && /already been invited/.test(e.message));
  await assert.rejects(eng.call('vault.api.invite', { email: 'sem-arroba' }), (e) => e.code === 'BAD_ARGS');
  const upd = await eng.call('vault.api.setMemberCollections', { memberId: 'mem-2', collectionIds: ['col-1', 'col-3'] });
  assert.deepEqual(upd.collections, ['col-1', 'col-3']);
  assert.equal(api.state.members[1].type, 2, 'type kept');
  await assert.rejects(eng.call('vault.api.setMemberCollections', { memberId: 'mem-x', collectionIds: [] }), (e) => e.code === 'NOT_FOUND');
  assert.ok(api.state.requests.filter((x) => x.path.startsWith('/api/')).every((x) => x.authed));
  assert.deepEqual(await eng.call('vault.api.disconnect'), { connected: false });
  await assert.rejects(eng.call('vault.api.members'), (e) => e.code === 'API_NOT_CONNECTED');
  editFake((s) => { s.serverUrl = before; });
});

test('server regions map to the right Public API hosts', () => {
  assert.deepEqual(apiHosts(undefined), { identity: 'https://identity.bitwarden.com', api: 'https://api.bitwarden.com' });
  assert.deepEqual(apiHosts('https://vault.bitwarden.com'), { identity: 'https://identity.bitwarden.com', api: 'https://api.bitwarden.com' });
  assert.deepEqual(apiHosts('https://vault.bitwarden.eu/'), { identity: 'https://identity.bitwarden.eu', api: 'https://api.bitwarden.eu' });
  assert.deepEqual(apiHosts('https://cofre.escritorio.com.br'), { identity: 'https://cofre.escritorio.com.br/identity', api: 'https://cofre.escritorio.com.br/api' });
});

test('bw not installed → friendly VAULT_NOT_INSTALLED', async () => {
  const e2 = startEngine({ env: { TR_BW_BIN: '/nao/existe/bw' } });
  try {
    const st = await e2.call('vault.status');
    assert.equal(st.installed, false);
    assert.equal((await e2.call('hello')).bw, false);
    await assert.rejects(e2.call('vault.login', { email: EMAIL, password: MASTER }), (e) => e.code === 'VAULT_NOT_INSTALLED' && /Bitwarden/.test(e.message));
  } finally { await e2.close(); }
});
