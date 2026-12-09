// Task REC engine — vault (Bitwarden). Uses the official Bitwarden CLI (`bw`) for the person's vault and
// the organization's Public API (fetch) for members/invites.
// ABSOLUTE RULE: secret values (master password, item passwords, TOTP, API secrets, session key) arrive
// via stdin JSON, go to `bw` only through environment variables or the child's stdin (never argv), are
// registered with addSecret() for output scrubbing, and are never put in a response, event or log line.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { err, log, addSecret } from './proto.mjs';
import { globalRoots } from './browsers.mjs';
import { trHome, ensureDir, findInPath, sleep } from './util.mjs';
import { getSession } from './session.mjs';
import { resolveTarget, refLocator, fillSmart } from './dom.mjs';

const DEFAULT_SERVER = 'https://vault.bitwarden.com';
const state = { session: null, pending: null, api: null };

/* ---------------- locating and running bw ---------------- */
export function bwCommand() {
  const envBin = process.env.TR_BW_BIN;
  if (envBin) {
    if (!fs.existsSync(envBin)) return null; // explicitly configured but missing: report "not installed"
    return /\.(m?js|cjs)$/i.test(envBin) ? { cmd: process.execPath, pre: [envBin] } : { cmd: envBin, pre: [] };
  }
  const req = createRequire(import.meta.url);
  try {
    const pkg = req.resolve('@bitwarden/cli/package.json');
    const p = path.join(path.dirname(pkg), 'build', 'bw.js');
    if (fs.existsSync(p)) return { cmd: process.execPath, pre: [p] };
  } catch { /* not next to the engine */ }
  for (const root of globalRoots()) {
    const p = path.join(root, '@bitwarden', 'cli', 'build', 'bw.js');
    if (fs.existsSync(p)) return { cmd: process.execPath, pre: [p] };
  }
  const exe = findInPath(process.platform === 'win32' ? ['bw.exe'] : ['bw']);
  return exe ? { cmd: exe, pre: [] } : null;
}
const dataDir = () => ensureDir(process.env.BITWARDENCLI_APPDATA_DIR || path.join(trHome(), 'bw'));

function bwEnv(extra, { session = true, interactive = false } = {}) {
  const e = { ...process.env, BITWARDENCLI_APPDATA_DIR: dataDir(), NODE_NO_WARNINGS: '1', ...extra };
  for (const k of ['BW_SESSION', 'BW_PASSWORD', 'BW_CLIENTID', 'BW_CLIENTSECRET']) if (!(extra && k in extra)) delete e[k];
  if (session && state.session) e.BW_SESSION = state.session;
  if (interactive) delete e.BW_NOINTERACTION; else e.BW_NOINTERACTION = 'true';
  return e;
}
function spawnBw(args, opts = {}) {
  const c = bwCommand();
  if (!c) throw err('VAULT_NOT_INSTALLED', 'O programa do cofre (Bitwarden) ainda não está instalado neste computador. Abra "Preparando este computador" de novo.');
  const full = [...c.pre, ...args, ...(opts.interactive ? [] : ['--nointeraction'])];
  log('debug', `bw ${args[0]} ${args[1] && !String(args[1]).includes('@') ? args[1] : ''}`);
  return spawn(c.cmd, full, { env: bwEnv(opts.env, opts), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}
function runBw(args, opts = {}) {
  const proc = spawnBw(args, opts);
  return new Promise((resolve) => {
    let out = ''; let e = '';
    const t = setTimeout(() => { proc.kill(); resolve({ code: -2, out, err: e + '\ntimeout' }); }, opts.timeout || 90000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { e += d; });
    proc.on('error', (x) => { clearTimeout(t); resolve({ code: -1, out, err: String(x.message) }); });
    proc.on('close', (code) => { clearTimeout(t); resolve({ code, out, err: e }); });
    proc.stdin.on('error', () => {});
    proc.stdin.end(opts.input != null ? String(opts.input) : undefined);
  });
}

const MSG = {
  locked: 'O cofre está fechado. Abra o cofre com a senha mestra.',
  notLogged: 'O cofre ainda não foi conectado neste computador.',
  auth: 'E-mail ou senha mestra incorretos. Confira e tente de novo com calma.',
  badMaster: 'A senha mestra não confere. Tente de novo com calma.',
  twoFa: 'O Bitwarden pediu o código de verificação em duas etapas. Abra o aplicativo autenticador (ou o e-mail) e digite o código.',
  device: 'O Bitwarden mandou um código para o e-mail da conta, porque é a primeira vez neste computador. Digite o código que chegou.',
  method: 'Sua conta tem mais de um jeito de verificação em duas etapas. Diga qual vai usar: aplicativo autenticador ou e-mail.',
  badCode: 'Esse código não foi aceito. Ele pode ter expirado. Vamos tentar de novo.',
  offline: 'Não consegui falar com o Bitwarden. Confira a internet e tente de novo.',
  generic: 'O Bitwarden não conseguiu fazer isso agora. Tente de novo em instantes.',
  serverMismatch: 'O servidor desta chave não é o mesmo em que o Bitwarden deste computador está conectado. Conecte o cofre de novo e tente outra vez.',
};
function classify(text) {
  const t = String(text || '');
  if (/not logged in/i.test(t)) return err('VAULT_NOT_LOGGED', MSG.notLogged);
  if (/vault is locked|is locked/i.test(t)) { state.session = null; return err('VAULT_LOCKED', MSG.locked); }
  if (/invalid master password/i.test(t)) return err('VAULT_AUTH', MSG.badMaster);
  if (/username or password is incorrect|invalid_grant|incorrect password|invalid credentials/i.test(t)) return err('VAULT_AUTH', MSG.auth);
  if (/new device|device verification/i.test(t)) return err('NEED_DEVICE_CODE', MSG.device);
  if (/two-step|code is required|no provider selected/i.test(t)) return err('NEED_2FA', MSG.twoFa);
  if (/invalid.*(code|token)|code.*invalid/i.test(t)) return err('CODE_INVALID', MSG.badCode);
  if (/\bnot found\b/i.test(t)) return err('NOT_FOUND', 'Não encontrei esse item no cofre. Ele pode ter sido apagado.');
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|getaddrinfo|network error/i.test(t)) return err('VAULT_OFFLINE', MSG.offline);
  if (/\ntimeout$/.test(t)) return err('TIMEOUT', 'O Bitwarden demorou demais para responder.');
  if (/maximum number of collections|collection limit|max(imum)? collections/i.test(t)) return err('VAULT_LIMIT', 'A organização grátis do Bitwarden aceita no máximo 2 gavetas (pastas compartilhadas). Apague no site do Bitwarden uma gaveta que vocês não usam e tente de novo.');
  if (/can manage permission|manage permission/i.test(t)) return err('VAULT_ERROR', 'O Bitwarden pediu que alguém possa gerenciar a gaveta. Conecte o cofre com a conta dona da organização e tente de novo.');
  return err('VAULT_ERROR', MSG.generic);
}
function parseJson(out) {
  const s = String(out || '').trim();
  try { return JSON.parse(s); } catch { /* look for the JSON line */ }
  const line = s.split(/\r?\n/).reverse().find((l) => /^[[{]/.test(l.trim()));
  if (line) { try { return JSON.parse(line); } catch { /* fall through */ } }
  throw err('VAULT_ERROR', MSG.generic);
}
async function bwOk(args, opts) {
  const r = await runBw(args, opts);
  if (r.code !== 0) throw classify(r.err + '\n' + r.out);
  return r.out;
}
const bwJson = async (args, opts) => parseJson(await bwOk(args, opts));
const enc = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
function requireUnlocked() { if (!state.session) throw err('VAULT_LOCKED', MSG.locked); }
const normServer = (u) => String(u || DEFAULT_SERVER).trim().replace(/\/+$/, '').toLowerCase();

async function rawStatus() {
  const r = await runBw(['status'], { timeout: 30000 });
  try { return parseJson(r.out); } catch { return { status: 'unauthenticated', serverUrl: null }; }
}

/* ---------------- interactive login (two-step and new-device codes) ---------------- */
const PROMPTS = [
  { re: /two-step login method/i, stage: 'method' },
  { re: /two-step login code/i, stage: '2fa' },
  { re: /new device verification required|enter otp/i, stage: 'device' },
  { re: /master password/i, stage: 'password' },
  { re: /email address/i, stage: 'email' },
];
class LoginProc {
  constructor(proc, email) {
    this.proc = proc; this.email = email; this.out = ''; this.err = ''; this.pos = 0; this.exited = null; this.waiters = []; this.stage = null;
    proc.stdout.on('data', (d) => { this.out += d; this.poke(); });
    proc.stderr.on('data', (d) => { this.err += d; this.poke(); });
    proc.on('close', (code) => { this.exited = { code }; this.poke(); });
    proc.on('error', () => { this.exited = { code: -1 }; this.poke(); });
    proc.stdin.on('error', () => {});
    this.expiry = setTimeout(() => this.kill(), 10 * 60000);
  }
  poke() { for (const w of this.waiters.splice(0)) w(); }
  async next(timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      const chunk = this.err.slice(this.pos);
      const p = PROMPTS.find((x) => x.re.test(chunk));
      if (p) { this.pos = this.err.length; return { prompt: p.stage }; }
      if (this.exited) return { exit: this.exited.code };
      if (Date.now() >= end) return { timeout: true };
      await new Promise((r) => { const t = setTimeout(r, end - Date.now()); this.waiters.push(() => { clearTimeout(t); r(); }); });
    }
  }
  write(s) { try { this.proc.stdin.write(String(s) + '\n'); } catch { /* closed */ } }
  kill() { clearTimeout(this.expiry); try { this.proc.kill(); } catch { /* gone */ } if (state.pending === this) state.pending = null; }
}
async function drive(lp, code) {
  // Resuming a login that is waiting at a prompt: answer it right away.
  if (lp.awaiting && code) { addSecret(code); lp.awaiting = false; lp.write(code); code = null; }
  for (;;) {
    const ev = await lp.next(120000);
    if (ev.prompt) {
      if (ev.prompt === 'method') { lp.kill(); throw err('NEED_2FA_METHOD', MSG.method, { methods: [{ id: 0, label: 'Aplicativo autenticador' }, { id: 1, label: 'E-mail' }, { id: 3, label: 'Chave de segurança (YubiKey)' }] }); }
      if (ev.prompt === 'password' || ev.prompt === 'email') { lp.kill(); throw err('VAULT_AUTH', MSG.auth); }
      lp.stage = ev.prompt;
      if (code) { addSecret(code); lp.write(code); code = null; continue; }
      lp.awaiting = true;
      state.pending = lp;
      throw err(ev.prompt === 'device' ? 'NEED_DEVICE_CODE' : 'NEED_2FA', ev.prompt === 'device' ? MSG.device : MSG.twoFa, { stage: ev.prompt });
    }
    if (ev.timeout) { lp.kill(); throw err('TIMEOUT', 'O Bitwarden demorou demais para responder.'); }
    clearTimeout(lp.expiry);
    if (state.pending === lp) state.pending = null;
    if (ev.exit === 0) {
      const key = String(lp.out).trim().split(/\r?\n/).pop().trim();
      if (!key) throw err('VAULT_ERROR', MSG.generic);
      addSecret(key);
      state.session = key;
      return { loggedIn: true, unlocked: true, email: lp.email };
    }
    const e = classify(lp.err + '\n' + lp.out);
    if (lp.stage && (e.code === 'VAULT_ERROR' || e.code === 'VAULT_AUTH' || e.code === 'NEED_2FA')) throw err('CODE_INVALID', MSG.badCode);
    throw e;
  }
}

/* ---------------- public API (organization key) ---------------- */
function apiHosts(serverUrl) {
  const u = normServer(serverUrl);
  let host = '';
  try { host = new URL(u).host; } catch { /* default */ }
  if (!host || /(^|\.)bitwarden\.com$/.test(host)) return { identity: 'https://identity.bitwarden.com', api: 'https://api.bitwarden.com' };
  if (/(^|\.)bitwarden\.eu$/.test(host)) return { identity: 'https://identity.bitwarden.eu', api: 'https://api.bitwarden.eu' };
  return { identity: u + '/identity', api: u + '/api' };
}
async function apiToken(a) {
  const body = new URLSearchParams({ grant_type: 'client_credentials', scope: 'api.organization', client_id: a.clientId, client_secret: a.clientSecret });
  let res;
  try {
    res = await fetch(a.hosts.identity + '/connect/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body, signal: AbortSignal.timeout(30000) });
  } catch { throw err('VAULT_OFFLINE', MSG.offline); }
  if (!res.ok) throw err('API_AUTH', 'A chave de API da organização não foi aceita. Confira o client_id e o client_secret no Admin Console.');
  const j = await res.json().catch(() => ({}));
  if (!j.access_token) throw err('API_AUTH', 'A chave de API da organização não foi aceita.');
  addSecret(j.access_token);
  return { token: j.access_token, exp: Date.now() + Math.max(60, (+j.expires_in || 3600) - 60) * 1000 };
}
async function apiFetch(method, p, body) {
  const a = state.api;
  if (!a) throw err('API_NOT_CONNECTED', 'Conecte a chave de API da organização primeiro (Admin Console → Configurações → Informações da organização → Chave de API).');
  if (Date.now() > a.exp) Object.assign(a, await apiToken(a));
  let res;
  try {
    res = await fetch(a.hosts.api + p, { method, headers: { Authorization: 'Bearer ' + a.token, 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  } catch { throw err('VAULT_OFFLINE', MSG.offline); }
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw err('API_AUTH', 'A chave de API da organização não tem permissão para isso.');
  if (res.status === 404) throw err('NOT_FOUND', 'Não encontrei esse membro na organização.');
  if (!res.ok) {
    let detail = '';
    try { const j = JSON.parse(text); detail = String(j.message || j.Message || '').slice(0, 200); } catch { /* none */ }
    throw err('API_ERROR', 'O Bitwarden recusou o pedido.' + (detail ? ' (' + detail + ')' : ''), { status: res.status });
  }
  return text ? JSON.parse(text) : {};
}
const memberOut = (m) => ({ id: m.id, userId: m.userId || null, name: m.name || null, email: m.email || null, type: m.type, status: m.status, collections: (m.collections || []).map((c) => c.id) });
const collRefs = (ids) => (Array.isArray(ids) ? ids : []).map((id) => ({ id: String(id), readOnly: false, hidePasswords: false, manage: false }));

/* ---------------- item metadata (never secrets) ---------------- */
const itemMeta = (it) => ({
  id: it.id, name: it.name, uri: (it.login && it.login.uris && it.login.uris[0] && it.login.uris[0].uri) || null,
  username: (it.login && it.login.username) || null, collectionIds: it.collectionIds || [], organizationId: it.organizationId || null,
  type: it.type, hasPassword: !!(it.login && it.login.password), hasTotp: !!(it.login && it.login.totp), revisionDate: it.revisionDate || null,
});

/* ---------------- secrets for the page ---------------- */
const FIELD_CMD = { password: 'password', username: 'username', totp: 'totp' };
/** Internal only: reads one field of an item. The value never leaves the engine except into the page. */
export async function secretFor(itemId, field = 'password') {
  requireUnlocked();
  const f = FIELD_CMD[field];
  if (!f) throw err('BAD_ARGS', 'Campo do cofre inválido.');
  const r = await runBw(['get', f, String(itemId), '--raw']);
  if (r.code !== 0) throw classify(r.err + '\n' + r.out);
  const v = String(r.out).replace(/\r?\n$/, '');
  if (field !== 'username') addSecret(v);
  return v;
}
/* ---------------- where a secret may be typed ---------------- */
// A secret goes only (1) to a page of the item's own site and (2) into a field of the right kind. Recovery answers
// from Claude, text on a page and task steps edited by anyone with write access can all point a step at another
// element or another site: neither may ever receive a password.
const CC_SLD = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'gouv', 'mil']);
const UF = new Set('ac al ap am ba ce df es go ma mt ms mg pa pb pr pe pi rj rn rs ro rr sc sp se to'.split(' '));
/** Registrable domain ("base domain", Bitwarden's default match), approximated without the public-suffix list:
 *  nfse.prefeitura.sp.gov.br → prefeitura.sp.gov.br ; sso.acesso.gov.br → acesso.gov.br ; app.erp.com.br → erp.com.br. */
export function baseDomain(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h.includes('.') || /^\[|^\d+(\.\d+){3}$/.test(h)) return h; // localhost, IP address
  const p = h.split('.');
  const tld = p[p.length - 1], sld = p[p.length - 2];
  let n = 2;
  if (tld === 'br') n = ['gov', 'leg', 'jus', 'mp'].includes(sld) && UF.has(p[p.length - 3]) ? 4 : 3;
  else if (tld.length === 2 && CC_SLD.has(sld)) n = 3;
  return p.slice(-n).join('.');
}
const isLocalHost = (h) => h === 'localhost' || /^127\./.test(h) || h === '[::1]';
function uriUrl(u) {
  const s = String(u || '').trim();
  if (!s) return null;
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
}
/** Does the page address match one of the item's login URIs? Bitwarden rules: match null/0 = base domain,
 *  1 = host, 2 = starts with, 3 = exact, 4 = regular expression, 5 = never. Never from https down to http. */
export function uriMatches(pageUrl, uris) {
  let page;
  try { page = new URL(pageUrl); } catch { return false; }
  if (!/^https?:$/.test(page.protocol)) return false;
  for (const x of uris || []) {
    const raw = String((x && typeof x === 'object' ? x.uri : x) || '');
    const match = x && typeof x === 'object' && x.match != null ? Number(x.match) : 0;
    if (!raw || match === 5) continue;
    if (match === 4) { try { if (new RegExp(raw, 'i').test(page.href)) return true; } catch { /* bad pattern */ } continue; }
    if (match === 2) { if (page.href.startsWith(raw)) return true; continue; }
    if (match === 3) { if (page.href === raw) return true; continue; }
    const u = uriUrl(raw);
    if (!u || !/^https?:$/.test(u.protocol)) continue;
    if (u.protocol === 'https:' && page.protocol === 'http:' && !isLocalHost(page.hostname)) continue;
    if (match === 1 ? u.host === page.host : baseDomain(u.hostname) === baseDomain(page.hostname)) return true;
  }
  return false;
}
const FIELD_OK = {
  password: (d) => d.tag === 'input' && (d.type === 'password' || /^(current|new)-password$/.test(d.ac)),
  username: (d) => d.tag === 'input' && ['text', 'email', 'tel', 'number', 'search'].includes(d.type),
  totp: (d) => d.tag === 'input' && ['text', 'tel', 'number', 'password'].includes(d.type),
};
const FIELD_WORD = { password: 'um campo de senha', username: 'um campo de usuário', totp: 'um campo de código' };
/** Login URIs of an item (metadata). Its secrets in the same answer are registered for masking and dropped. */
async function itemUris(itemId) {
  requireUnlocked();
  const it = parseJson(await bwOk(['get', 'item', String(itemId)]));
  if (it.login) { addSecret(it.login.password); addSecret(it.login.totp); }
  return ((it.login && it.login.uris) || []).filter((x) => x && x.uri);
}
/** Address of the document that holds the element, as the browser knows it (pages cannot fake it). */
async function frameUrlOf(handle) {
  let f = await handle.ownerFrame().catch(() => null);
  let url = '';
  while (f) { url = f.url(); if (/^https?:/i.test(url)) break; f = f.parentFrame(); }
  return url;
}
const hostOf = (u) => { try { return new URL(u).host || u; } catch { return String(u || '').slice(0, 80); } };
/** Throws VAULT_ORIGIN / VAULT_FIELD unless the element may receive this field of this item. */
export async function checkFillTarget(loc, itemId, field = 'password') {
  const uris = await itemUris(itemId);
  const h = await loc.elementHandle({ timeout: 5000 }).catch(() => null);
  if (!h) throw err('NOT_FOUND', 'Não achei o campo para digitar a senha.');
  try {
    const url = await frameUrlOf(h);
    if (!uris.length) throw err('VAULT_ORIGIN', 'Por segurança, não digitei a senha do cofre: ela não tem o endereço do site cadastrado. Peça para quem administra o cofre colocar o endereço do site nessa senha.');
    if (!uriMatches(url, uris)) {
      const sites = [...new Set(uris.map((x) => hostOf(uriUrl(x.uri) ? uriUrl(x.uri).href : x.uri)))].slice(0, 3).join(', ');
      throw err('VAULT_ORIGIN', `Por segurança, não digitei a senha do cofre: esta página (${hostOf(url) || 'sem endereço'}) não é o site cadastrado para ela (${sites}). Se o site mudou de endereço, quem administra o cofre atualiza o endereço dessa senha.`, { pageHost: hostOf(url) });
    }
    const d = await h.evaluate((el) => ({ tag: el.localName, type: String(el.type || '').toLowerCase(), ac: String(el.getAttribute('autocomplete') || '').trim().toLowerCase() }));
    if (!(FIELD_OK[field] || FIELD_OK.password)(d)) throw err('VAULT_FIELD', `Por segurança, não digitei a senha do cofre: o campo escolhido não é ${FIELD_WORD[field] || FIELD_WORD.password}.`);
  } finally { await h.dispose().catch(() => {}); }
}
/** Types an item field into the element of a locator, masked on screen, and forgets the value. */
export async function fillLocator(loc, itemId, field = 'password') {
  await checkFillTarget(loc, itemId, field);
  let v = await secretFor(itemId, field);
  try {
    const mask = field !== 'username';
    await loc.evaluate((el, o) => {
      el.setAttribute('data-tr-vault-item', o.itemId);
      el.setAttribute('data-tr-vault-field', o.field);
      if (o.mask) {
        el.setAttribute('data-tr-secret', '1');
        if (!(el.tagName === 'INPUT' && String(el.type).toLowerCase() === 'password')) el.style.setProperty('-webkit-text-security', 'disc', 'important');
      }
    }, { itemId: String(itemId), field, mask });
    await fillSmart(loc, v);
  } catch (e) {
    if (e && e.code) throw e;
    throw err('FILL_FAILED', 'Não consegui digitar a senha nesse campo.');
  } finally {
    v = null;
  }
  return true;
}

export const vaultApi = { secretFor, fillLocator };

/* ---------------- commands ---------------- */
export function makeVaultCommands() {
  return {
    async 'vault.status'() {
      if (!bwCommand()) return { installed: false, loggedIn: false, unlocked: false, email: null, serverUrl: null, apiConnected: !!state.api, pending: null };
      const st = await rawStatus();
      const s = st.status || 'unauthenticated';
      if (state.session && s !== 'unlocked') state.session = null;
      return {
        installed: true, loggedIn: s !== 'unauthenticated', unlocked: s === 'unlocked' && !!state.session,
        email: st.userEmail || null, serverUrl: st.serverUrl || DEFAULT_SERVER, lastSync: st.lastSync || null,
        apiConnected: !!state.api, pending: state.pending ? state.pending.stage : null,
      };
    },

    async 'vault.login'(a) {
      if (a.code && state.pending) return drive(state.pending, String(a.code).trim());
      const email = String(a.email || '').trim();
      const password = typeof a.password === 'string' ? a.password : '';
      addSecret(password);
      if (a.method === 'apikey') {
        if (!a.clientId || !a.clientSecret || !password) throw err('BAD_ARGS', 'Para entrar com a chave de API, informe client_id, client_secret e a senha mestra.');
        addSecret(a.clientSecret);
        const st0 = await rawStatus();
        if (st0.status === 'unauthenticated') await bwOk(['login', '--apikey'], { env: { BW_CLIENTID: String(a.clientId), BW_CLIENTSECRET: String(a.clientSecret) }, session: false });
        const key = String(await bwOk(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { env: { BW_PASSWORD: password }, session: false })).trim();
        addSecret(key); state.session = key;
        return { loggedIn: true, unlocked: true, email: (await rawStatus()).userEmail || null };
      }
      if (!email || !password) throw err('BAD_ARGS', 'Informe o e-mail e a senha mestra do Bitwarden.');
      if (state.pending) state.pending.kill();
      let st = await rawStatus();
      if (a.serverUrl && normServer(st.serverUrl) !== normServer(a.serverUrl)) {
        if (st.status !== 'unauthenticated') await runBw(['logout']);
        await bwOk(['config', 'server', normServer(a.serverUrl)], { session: false });
        st = await rawStatus();
      }
      if (st.status !== 'unauthenticated') {
        if (st.userEmail && st.userEmail.toLowerCase() === email.toLowerCase()) {
          const key = String(await bwOk(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { env: { BW_PASSWORD: password }, session: false })).trim();
          addSecret(key); state.session = key;
          return { loggedIn: true, unlocked: true, email };
        }
        await runBw(['logout']);
        state.session = null;
      }
      const args = ['login', email, '--passwordenv', 'BW_PASSWORD', '--raw'];
      if (a.method !== undefined && a.method !== null && a.method !== '') args.push('--method', String(parseInt(a.method, 10) || 0));
      const proc = spawnBw(args, { env: { BW_PASSWORD: password }, session: false, interactive: true });
      return drive(new LoginProc(proc, email), a.code ? String(a.code).trim() : null);
    },

    async 'vault.code'(a) {
      if (!state.pending) throw err('NO_PENDING', 'Não há um login esperando código. Comece a conexão de novo.');
      const code = String(a.code || '').trim();
      if (!code) throw err('BAD_ARGS', 'Digite o código que chegou.');
      return drive(state.pending, code);
    },

    async 'vault.unlock'(a) {
      const password = typeof a.password === 'string' ? a.password : '';
      if (!password) throw err('BAD_ARGS', 'Digite a senha mestra.');
      addSecret(password);
      const key = String(await bwOk(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { env: { BW_PASSWORD: password }, session: false })).trim();
      if (!key) throw err('VAULT_ERROR', MSG.generic);
      addSecret(key);
      state.session = key;
      return { unlocked: true };
    },

    async 'vault.lock'() {
      if (state.session) await runBw(['lock']).catch(() => {});
      state.session = null;
      return { unlocked: false };
    },

    async 'vault.logout'() {
      if (state.pending) state.pending.kill();
      await runBw(['logout']);
      state.session = null;
      return { loggedIn: false };
    },

    async 'vault.sync'() {
      requireUnlocked();
      await bwOk(['sync'], { timeout: 120000 });
      return { synced: true, at: Date.now() };
    },

    async 'vault.orgs'() {
      requireUnlocked();
      return (await bwJson(['list', 'organizations'])).map((o) => ({ id: o.id, name: o.name }));
    },

    async 'vault.collections'(a) {
      requireUnlocked();
      if (!a.orgId) throw err('BAD_ARGS', 'Escolha a organização.');
      let list;
      try { list = await bwJson(['list', 'org-collections', '--organizationid', String(a.orgId)]); } catch (e) {
        if (e.code === 'VAULT_LOCKED') throw e;
        list = await bwJson(['list', 'collections', '--organizationid', String(a.orgId)]);
      }
      return list.map((c) => ({ id: c.id, name: c.name, organizationId: c.organizationId }));
    },

    async 'vault.createCollection'(a) {
      requireUnlocked();
      if (!a.orgId || !a.name) throw err('BAD_ARGS', 'Informe a organização e o nome da coleção.');
      const users = collRefs(a.memberIds);
      // Newer organizations refuse a collection that nobody can manage: the account creating it manages it (as the website does).
      try {
        const me = String((await rawStatus()).userEmail || '').toLowerCase();
        const om = me ? (await bwJson(['list', 'org-members', '--organizationid', String(a.orgId)])).find((m) => String(m.email || '').toLowerCase() === me) : null;
        if (om) {
          const u = users.find((x) => x.id === String(om.id));
          if (u) u.manage = true; else users.push({ id: String(om.id), readOnly: false, hidePasswords: false, manage: true });
        }
      } catch { /* best effort: the create below reports the real problem */ }
      const body = { organizationId: String(a.orgId), name: String(a.name), externalId: null, groups: [], users };
      const c = parseJson(await bwOk(['create', 'org-collection', '--organizationid', String(a.orgId)], { input: enc(body) }));
      return { id: c.id, name: c.name, organizationId: c.organizationId };
    },

    async 'vault.members'(a) {
      requireUnlocked();
      if (!a.orgId) throw err('BAD_ARGS', 'Escolha a organização.');
      return (await bwJson(['list', 'org-members', '--organizationid', String(a.orgId)])).map((m) => ({ id: m.id, email: m.email || null, name: m.name || null, status: m.status, type: m.type }));
    },

    async 'vault.items'(a = {}) {
      requireUnlocked();
      const args = ['list', 'items'];
      if (a.orgId) args.push('--organizationid', String(a.orgId));
      if (a.collectionId) args.push('--collectionid', String(a.collectionId));
      if (a.search) args.push('--search', String(a.search));
      return (await bwJson(args)).map(itemMeta);
    },

    async 'vault.createItem'(a) {
      requireUnlocked();
      if (!a.name) throw err('BAD_ARGS', 'Dê um nome para a senha (ex.: “Portal da Prefeitura”).');
      addSecret(a.password); addSecret(a.totp);
      const item = {
        organizationId: a.orgId || null, collectionIds: a.orgId ? (a.collectionIds || []).map(String) : null, folderId: null, type: 1,
        name: String(a.name), notes: a.notes ? String(a.notes) : null, favorite: false, fields: [],
        login: { uris: a.uri ? [{ match: null, uri: String(a.uri) }] : [], username: a.username ? String(a.username) : null, password: a.password ? String(a.password) : null, totp: a.totp ? String(a.totp) : null },
        secureNote: null, card: null, identity: null, reprompt: 0,
      };
      if (a.orgId && !item.collectionIds.length) throw err('BAD_ARGS', 'Escolha pelo menos uma pessoa que pode usar esta senha.');
      const created = parseJson(await bwOk(['create', 'item'], { input: enc(item) }));
      return { id: created.id };
    },

    async 'vault.updateItem'(a) {
      requireUnlocked();
      if (!a.id) throw err('BAD_ARGS', 'Faltou o item.');
      addSecret(a.password); addSecret(a.totp);
      const it = parseJson(await bwOk(['get', 'item', String(a.id)]));
      if (a.name != null) it.name = String(a.name);
      if (a.notes !== undefined) it.notes = a.notes ? String(a.notes) : null;
      it.login = it.login || { uris: [], username: null, password: null, totp: null };
      if (a.uri !== undefined) it.login.uris = a.uri ? [{ match: null, uri: String(a.uri) }] : [];
      if (a.username !== undefined) it.login.username = a.username ? String(a.username) : null;
      if (a.password !== undefined && a.password !== null && a.password !== '') it.login.password = String(a.password);
      if (a.totp !== undefined) it.login.totp = a.totp ? String(a.totp) : null;
      const out = parseJson(await bwOk(['edit', 'item', String(a.id)], { input: enc(it) }));
      return { id: out.id || a.id };
    },

    async 'vault.deleteItem'(a) {
      requireUnlocked();
      if (!a.id) throw err('BAD_ARGS', 'Faltou o item.');
      await bwOk(['delete', 'item', String(a.id)]);
      return { deleted: true };
    },

    async 'vault.setItemCollections'(a) {
      requireUnlocked();
      if (!a.id || !a.orgId) throw err('BAD_ARGS', 'Faltou o item ou a organização.');
      const ids = (a.collectionIds || []).map(String);
      const out = parseJson(await bwOk(['edit', 'item-collections', String(a.id), '--organizationid', String(a.orgId)], { input: enc(ids) }));
      return { id: a.id, collectionIds: out.collectionIds || ids };
    },

    async 'vault.fill'(a) {
      const s = getSession(a.sessionId);
      if (!a.itemId) throw err('BAD_ARGS', 'Escolha qual senha do cofre usar.');
      let loc;
      if (a.ref) {
        ({ loc } = refLocator(s, a.ref));
        if (!(await loc.count())) throw err('NOT_FOUND', 'O campo não está mais na página. Tire uma nova foto da página e tente de novo.');
      } else if (a.target) {
        const r = await resolveTarget(s, a.target, { timeout: +a.timeout || 10000 });
        if (!r) throw err('NOT_FOUND', 'Não achei o campo para digitar a senha.');
        loc = r.loc;
      } else throw err('BAD_ARGS', 'Diga em qual campo digitar (ref ou target).');
      const field = ['username', 'password', 'totp'].includes(a.field) ? a.field : 'password';
      await fillLocator(loc, a.itemId, field);
      return { filled: true, field };
    },

    /* organization Public API */
    async 'vault.api.connect'(a) {
      if (!a.clientId || !a.clientSecret) throw err('BAD_ARGS', 'Informe o client_id e o client_secret da chave de API da organização.');
      addSecret(a.clientSecret);
      // The organization client_secret only ever goes to the server this computer's bw is connected to (bw's own
      // config). A caller's serverUrl must be that same server, and no caller may point identity/api elsewhere.
      let serverUrl = a.serverUrl;
      if (bwCommand()) {
        const bwServer = (await rawStatus()).serverUrl;
        if (serverUrl && normServer(serverUrl) !== normServer(bwServer)) throw err('API_SERVER_MISMATCH', MSG.serverMismatch);
        serverUrl = bwServer || serverUrl;
      }
      let hosts = apiHosts(serverUrl);
      if (a.identityUrl || a.apiUrl) {
        const same = (x, y) => String(x || '').trim().replace(/\/+$/, '').toLowerCase() === y.toLowerCase();
        if (!same(a.identityUrl, hosts.identity) || !same(a.apiUrl, hosts.api)) throw err('API_SERVER_MISMATCH', MSG.serverMismatch);
      }
      const base = { clientId: String(a.clientId), clientSecret: String(a.clientSecret), hosts };
      const tok = await apiToken(base);
      state.api = { ...base, ...tok };
      return { connected: true, apiHost: hosts.api };
    },
    async 'vault.api.disconnect'() { state.api = null; return { connected: false }; },
    async 'vault.api.status'() { return { connected: !!state.api, apiHost: state.api ? state.api.hosts.api : null }; },
    async 'vault.api.members'() {
      const j = await apiFetch('GET', '/public/members');
      return (j.data || []).map(memberOut);
    },
    async 'vault.api.invite'(a) {
      const email = String(a.email || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err('BAD_ARGS', 'Esse e-mail não parece válido.');
      const m = await apiFetch('POST', '/public/members', { type: Number.isInteger(a.type) ? a.type : 2, email, externalId: null, collections: collRefs(a.collectionIds) });
      return memberOut(m);
    },
    async 'vault.api.setMemberCollections'(a) {
      if (!a.memberId) throw err('BAD_ARGS', 'Faltou o membro.');
      const id = encodeURIComponent(String(a.memberId));
      const m = await apiFetch('GET', `/public/members/${id}`);
      const body = { type: m.type, externalId: m.externalId ?? null, collections: collRefs(a.collectionIds) };
      if (m.permissions) body.permissions = m.permissions;
      const out = await apiFetch('PUT', `/public/members/${id}`, body);
      return memberOut(out && out.id ? out : { ...m, collections: body.collections });
    },
  };
}

export function vaultInstalled() { return !!bwCommand(); }
export { apiHosts };
export async function shutdownVault() {
  if (state.pending) state.pending.kill();
  state.session = null; state.api = null;
  await sleep(0);
}
