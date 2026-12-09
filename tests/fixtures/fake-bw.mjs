#!/usr/bin/env node
// Fake Bitwarden CLI for the Task REC engine tests. Implements the subset of `bw` the engine uses, with
// the same flags, exit codes and stdout/stderr split as the real CLI (2026.11):
//   status · config server · login (password / --apikey / two-step / new-device code, interactive prompts
//   on stderr when BW_NOINTERACTION is not "true") · logout · unlock · lock · sync · list · get · create ·
//   edit · delete · encode · --version
// State lives in $FAKE_BW_STATE or $BITWARDENCLI_APPDATA_DIR/fake-bw.json. Every call's argv is logged in
// state.calls so tests can assert that no secret was ever passed on the command line.
// To exercise the engine's redaction, wrong-password errors deliberately echo the password on stderr
// (a badly behaved CLI): the engine must never forward bw's stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    if (['raw', 'nointeraction', 'pretty', 'response', 'apikey', 'quiet', 'version', 'trash'].includes(k)) flags[k] = true;
    else flags[k] = argv[++i];
  } else pos.push(a);
}
const interactive = process.env.BW_NOINTERACTION !== 'true' && !flags.nointeraction;
const dir = process.env.BITWARDENCLI_APPDATA_DIR || path.join(os.tmpdir(), 'fake-bw');
const file = process.env.FAKE_BW_STATE || path.join(dir, 'fake-bw.json');

function seed() {
  if (process.env.FAKE_BW_SEED && fs.existsSync(process.env.FAKE_BW_SEED)) return JSON.parse(fs.readFileSync(process.env.FAKE_BW_SEED, 'utf8'));
  return {
    serverUrl: null,
    account: { email: 'admin@contabilidade.exemplo', password: 'Mestra-de-teste-123', userId: 'user-1', twoFactor: null, newDevice: null, apiKey: { clientId: 'user.client-1', clientSecret: 'cs-pessoal-xyz' } },
    loggedIn: false, email: null, sessionKey: null, knownDevice: false, lastSync: null,
    orgs: [{ id: 'org-1', name: 'Contabilidade Exemplo' }],
    collections: [{ id: 'col-1', organizationId: 'org-1', name: 'Task REC · Ana' }],
    members: [
      { id: 'mem-1', email: 'admin@contabilidade.exemplo', name: 'Admin', status: 2, type: 0 },
      { id: 'mem-2', email: 'ana@contabilidade.exemplo', name: 'Ana', status: 2, type: 2 },
    ],
    items: [{
      id: 'item-1', organizationId: 'org-1', collectionIds: ['col-1'], folderId: null, type: 1, name: 'Portal da Prefeitura', notes: null, favorite: false, fields: [],
      login: { uris: [{ match: null, uri: 'http://127.0.0.1' }], username: 'contador', password: 'Prefeitura#2026', totp: null }, reprompt: 0, revisionDate: '2026-12-01T10:00:00.000Z',
    }],
    calls: [],
  };
}
let state;
try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { state = seed(); }
state.calls = state.calls || [];
state.calls.push(argv);
// Several bw processes run at once (the app asks `status` while `config server` or an interactive `login` runs).
// Saving the whole state read at start would undo another process's change (a lost update: `status` used to put
// serverUrl back to null right after `config server`). So a save takes a lock, re-reads the file and writes back
// only the top-level keys this process changed, plus its own argv in `calls`; the file is replaced atomically.
const seen = Object.fromEntries(Object.entries(state).filter(([k]) => k !== 'calls').map(([k, v]) => [k, JSON.stringify(v)]));
let logged = false;
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withLock(fn) {
  const lock = file + '.lock';
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 3000) { fs.rmdirSync(lock); continue; } } catch { /* gone meanwhile */ }
      if (i > 600) break; // ~6 s: give up waiting and write anyway
      nap(10);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lock); } catch { /* ignore */ } }
}
const save = () => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  withLock(() => {
    let cur = null;
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cur = null; }
    let next = state;
    if (cur) {
      next = cur;
      for (const k of Object.keys(state)) if (k !== 'calls' && JSON.stringify(state[k]) !== seen[k]) next[k] = state[k];
      next.calls = (cur.calls || []).concat(logged ? [] : [argv]);
    }
    logged = true;
    for (const k of Object.keys(state)) if (k !== 'calls') seen[k] = JSON.stringify(state[k]);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 1));
    fs.renameSync(tmp, file);
    state = next;
  });
};

const out = (s) => process.stdout.write(typeof s === 'string' ? s : JSON.stringify(s));
function fail(msg, code = 1) { save(); process.stderr.write(msg + '\n'); process.exit(code); }
function done(s) { save(); if (s !== undefined) out(s); process.exit(0); }
const isUnlocked = () => state.loggedIn && state.sessionKey && process.env.BW_SESSION === state.sessionKey;
function needUnlocked() {
  if (!state.loggedIn) fail('You are not logged in.');
  if (!isUnlocked()) fail('Vault is locked.');
}
const newKey = () => crypto.randomBytes(24).toString('base64');
const uuid = () => crypto.randomUUID();

function readStdin() {
  return new Promise((resolve) => { let b = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (d) => { b += d; }); process.stdin.on('end', () => resolve(b.trim())); });
}
function ask(question) {
  // Like inquirer: prompt on stderr, answer from stdin (one line).
  return new Promise((resolve) => {
    process.stderr.write(`? ${question} `);
    let b = '';
    const onData = (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { process.stdin.off('data', onData); process.stdin.pause(); resolve(b.slice(0, i).trim()); } };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.resume();
    process.stdin.once('end', () => resolve(b.trim()));
  });
}
async function payload(arg) {
  const raw = arg || (await readStdin());
  try { return JSON.parse(Buffer.from(raw, 'base64').toString('utf8')); } catch { fail('Error parsing the encoded request data.'); }
}

async function main() {
  if (flags.version) return done('2026.11.1');
  const [cmd, a1, a2] = pos;
  switch (cmd) {
    case 'status':
      return done({ serverUrl: state.serverUrl, lastSync: state.lastSync, userEmail: state.loggedIn ? state.email : undefined, userId: state.loggedIn ? state.account.userId : undefined, status: !state.loggedIn ? 'unauthenticated' : isUnlocked() ? 'unlocked' : 'locked' });
    case 'config':
      if (a1 !== 'server') fail('Unknown config.');
      if (!a2) return done(state.serverUrl || 'https://vault.bitwarden.com');
      if (state.loggedIn) fail('Logout required before server config update.');
      state.serverUrl = a2 === 'null' ? null : a2;
      return done('Saved setting `config`.');
    case 'login': {
      if (state.loggedIn) fail(`You are already logged in as ${state.email}.`);
      if (flags.apikey) {
        if (process.env.BW_CLIENTID !== state.account.apiKey.clientId || process.env.BW_CLIENTSECRET !== state.account.apiKey.clientSecret) fail('client_id or client_secret is incorrect. Try again.');
        state.loggedIn = true; state.email = state.account.email; state.sessionKey = null;
        return done('You are logged in!');
      }
      const email = a1;
      const pw = flags.passwordenv ? process.env[flags.passwordenv] : a2;
      if (!email || email.toLowerCase() !== state.account.email.toLowerCase() || pw !== state.account.password) {
        fail(`Username or password is incorrect. Try again. (debug: tried "${pw}")`);
      }
      const tf = state.account.twoFactor;
      if (tf) {
        let code = flags.code;
        if (code == null) {
          if (!interactive) fail('Code is required.');
          code = await ask('Two-step login code:');
        }
        if (code !== tf.code) fail('Login failed. Two-step token is invalid. Try again.');
      }
      const nd = state.account.newDevice;
      if (nd && !state.knownDevice) {
        if (!interactive) fail('Code is required.');
        const code = await ask('New device verification required. Enter OTP sent to login email:');
        if (code !== nd.code) fail('Invalid new device OTP. Try again.');
        state.knownDevice = true;
      }
      state.loggedIn = true; state.email = state.account.email; state.sessionKey = newKey();
      return done(flags.raw ? state.sessionKey : `You are logged in!\n\nexport BW_SESSION="${state.sessionKey}"`);
    }
    case 'logout':
      if (!state.loggedIn) fail('You are not logged in.');
      state.loggedIn = false; state.email = null; state.sessionKey = null;
      return done('You have logged out.');
    case 'unlock': {
      if (!state.loggedIn) fail('You are not logged in.');
      const pw = flags.passwordenv ? process.env[flags.passwordenv] : a1;
      if (pw !== state.account.password) fail(`Invalid master password. (debug: "${pw}")`);
      state.sessionKey = newKey();
      return done(flags.raw ? state.sessionKey : `Your vault is now unlocked!\n\nexport BW_SESSION="${state.sessionKey}"`);
    }
    case 'lock':
      state.sessionKey = null;
      return done('Your vault is locked.');
    case 'sync':
      needUnlocked();
      state.lastSync = new Date().toISOString();
      return done('Syncing complete.');
    case 'encode':
      return done(Buffer.from(await readStdin()).toString('base64'));
    case 'list': {
      needUnlocked();
      const org = flags.organizationid;
      if (a1 === 'organizations') return done(state.orgs.map((o) => ({ object: 'organization', ...o, status: 2, type: 0, enabled: true })));
      if (a1 === 'org-collections' || a1 === 'collections') return done(state.collections.filter((c) => !org || c.organizationId === org).map((c) => ({ object: a1 === 'collections' ? 'collection' : 'org-collection', externalId: null, ...c })));
      if (a1 === 'org-members') { if (!org) fail('--organizationid <organizationid> required.'); return done(state.members.map((m) => ({ object: 'org-member', ...m, twoFactorEnabled: false }))); }
      if (a1 === 'items') {
        let list = state.items;
        if (org) list = list.filter((i) => i.organizationId === org);
        if (flags.collectionid) list = list.filter((i) => (i.collectionIds || []).includes(flags.collectionid));
        if (flags.search) list = list.filter((i) => i.name.toLowerCase().includes(String(flags.search).toLowerCase()));
        return done(list.map((i) => ({ object: 'item', ...i })));
      }
      return fail('Unknown object.');
    }
    case 'get': {
      if (a1 === 'template') return done({});
      needUnlocked();
      const it = state.items.find((i) => i.id === a2 || i.name === a2);
      if (!it) fail('Not found.');
      if (a1 === 'item') return done({ object: 'item', ...it });
      if (a1 === 'password') return done(it.login?.password || fail('No password available for this login.'));
      if (a1 === 'username') return done(it.login?.username || fail('No username available for this login.'));
      if (a1 === 'totp') return done(it.login?.totp ? '654321' : fail('No TOTP available for this login.'));
      return fail('Unknown object.');
    }
    case 'create': {
      needUnlocked();
      const data = await payload(a1 === 'item' || a1 === 'org-collection' ? a2 : null);
      if (a1 === 'item') {
        if (data.organizationId && !(data.collectionIds || []).length) fail('Organization items must be assigned to at least one collection.');
        const it = { ...data, id: uuid(), revisionDate: new Date().toISOString() };
        state.items.push(it);
        return done({ object: 'item', ...it });
      }
      if (a1 === 'org-collection') {
        if (!flags.organizationid || flags.organizationid !== data.organizationId) fail('--organizationid <organizationid> does not match request object.');
        // like newer Bitwarden organizations: someone must be able to manage a new collection
        if (!(data.users || []).some((u) => u.manage) && !(data.groups || []).some((g) => g.manage)) fail('At least one member or group must have can manage permission.');
        const c = { id: uuid(), organizationId: data.organizationId, name: data.name, users: data.users || [], groups: data.groups || [] };
        state.collections.push(c);
        return done({ object: 'org-collection', externalId: null, ...c });
      }
      return fail('Unknown object.');
    }
    case 'edit': {
      needUnlocked();
      const data = await payload(pos[3]);
      const it = state.items.find((i) => i.id === a2);
      if (!it) fail('Not found.');
      if (a1 === 'item') { Object.assign(it, data, { id: it.id, revisionDate: new Date().toISOString() }); return done({ object: 'item', ...it }); }
      if (a1 === 'item-collections') {
        if (!flags.organizationid) fail('--organizationid <organizationid> required.');
        it.collectionIds = data; it.organizationId = flags.organizationid;
        return done({ object: 'item', ...it });
      }
      return fail('Unknown object.');
    }
    case 'delete': {
      needUnlocked();
      const n = state.items.length;
      state.items = state.items.filter((i) => i.id !== a2);
      if (n === state.items.length) fail('Not found.');
      return done();
    }
    default:
      return fail('Unknown command.');
  }
}
main().catch((e) => fail(String(e && e.message)));
