// Task REC — shared Playwright harness (owner: desk). See docs/CONTRACTS.md §10.
//
//   import { launchApp, buildApp, serveDir } from '../harness.mjs';
//   const app = await launchApp({ html, home, sampleMock, dbMock: true, headless: true });
//   ... app.page ...  app.calls (shell/notification/window calls)  app.consoleErrors
//   await app.close();
//
// window.claude.use('desktop') is backed by REAL Node fs/child_process through page bindings:
//   fs.*, childProcess.spawn (stdout/stderr/exit/close/error events, stdin.write/end, kill), exec, os.*,
//   permissions (all granted), install.state 'installed', window/app/Menu/tray/shortcuts/notification no-ops
//   (recorded in app.calls). '~' and relative paths map to a temporary HOME (or `home`), which is also the
//   HOME/USERPROFILE of spawned programs. use('db') → tests/mocks/db-mock.js (window.__TR_DB_MOCK__),
//   use('sample') → tests/mocks/sample-mock.js (window.__TR_SAMPLE_MOCK__) or `sampleMock`,
//   use('assets') in memory, use('user') stub. tests/fixtures/serve.mjs is started when present
//   (app.fixturesUrl). The engine runs without network installs: window.__TR_DESK_OPTS__.skipInstall=true
//   and the spawned Node finds the globally installed playwright (NODE_PATH / global npm root).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn as cpSpawn, exec as cpExec, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');

export function loadPlaywright() {
  try { return require('playwright'); } catch { /* fall through */ }
  const roots = [process.env.NODE_PATH, '/usr/local/lib/node_modules_global', path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules')]
    .filter(Boolean).flatMap((r) => String(r).split(path.delimiter));
  for (const r of roots) { try { return createRequire(path.join(r, 'noop.js'))('playwright'); } catch { /* next */ } }
  throw new Error('playwright not found');
}

/** Builds the app with build.py to `out` (default /tmp/tr-harness/task-rec.html) and returns the path. */
export function buildApp(out = '/tmp/tr-harness/task-rec.html') {
  execFileSync('python3', [path.join(APP, 'build.py'), '--out', out], { stdio: 'pipe' });
  return out;
}

/** Tiny static server for a folder. Resolves {url, port, close()}. */
export function serveDir(dir, { port = 0 } = {}) {
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8' };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    let p = path.normalize(path.join(dir, decodeURIComponent(u.pathname)));
    if (!p.startsWith(path.resolve(dir))) { res.writeHead(403); res.end(); return; }
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
    if (!fs.existsSync(p)) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
    fs.createReadStream(p).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    const { port: pt } = server.address();
    resolve({ url: `http://127.0.0.1:${pt}`, port: pt, server, close: () => new Promise((r) => server.close(() => r())) });
  }));
}

async function startFixtures() {
  const file = path.join(APP, 'tests', 'fixtures', 'serve.mjs');
  if (!fs.existsSync(file)) return null;
  try {
    const mod = await import(pathToFileURL(file).href);
    const fn = mod.start || mod.serve || mod.startServer || (typeof mod.default === 'function' ? mod.default : null);
    if (fn) {
      const r = await fn({ port: 0 });
      const url = r?.url || (r?.port ? `http://127.0.0.1:${r.port}` : r?.address?.()?.port ? `http://127.0.0.1:${r.address().port}` : null);
      const close = r?.close ? () => r.close() : r?.server?.close ? () => new Promise((res) => r.server.close(() => res())) : async () => {};
      if (url) return { url, close, state: r?.state || null };
    }
  } catch (e) { /* not importable as a module: run it as a program */ void e; }
  return new Promise((resolve) => {
    const cp = cpSpawn(process.execPath, [file, '--port', '0'], { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const onOut = (b) => { const m = /(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)/.exec(String(b)); if (m) finish({ url: m[1], close: async () => { cp.kill(); } }); };
    cp.stdout.on('data', onOut); cp.stderr.on('data', onOut);
    cp.on('exit', () => finish(null));
    setTimeout(() => { if (!done) { cp.kill(); finish(null); } }, 8000);
  });
}

/* ------------------------------------------------------------------ page side (serialized) */
function pageInit(o) {
  /* eslint-disable no-undef */
  const call = async (op, args) => {
    const r = await window.__trDeskCall(op, args || {});
    if (r && r.ok === false) { const e = new Error(r.error); throw e; }
    return r ? r.value : undefined;
  };
  const b64ToBytes = (b64) => { const s = atob(b64 || ''); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const bytesToB64 = (u) => { u = u instanceof Uint8Array ? u : new Uint8Array(u); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const rec = (what, args) => call('record', { what, args: args === undefined ? null : JSON.parse(JSON.stringify(args)) });
  const procs = new Map();
  window.__trDeskEvent = (id, type, payload) => {
    const p = procs.get(id);
    if (!p) return;
    if (type === 'stdout' || type === 'stderr') p.L[type].forEach((f) => f(payload));
    else if (type === 'exit' || type === 'close') { p.L[type].forEach((f) => f(payload.code, payload.signal)); if (type === 'close') procs.delete(id); }
    else if (type === 'error') p.L.error.forEach((f) => f(new Error(payload)));
  };
  let seq = 0;
  function spawn(command, args, options) {
    const id = 'p' + (++seq) + Math.random().toString(36).slice(2, 6);
    const L = { stdout: [], stderr: [], exit: [], close: [], error: [] };
    procs.set(id, { L });
    const started = call('cp.spawn', { id, command, args: args || [], options: options || {} });
    const pid = started.then((r) => r.pid).catch((e) => { setTimeout(() => { L.error.forEach((f) => f(e)); procs.delete(id); }); return null; });
    return {
      pid,
      stdout: { on(ev, fn) { if (ev === 'data') L.stdout.push(fn); } },
      stderr: { on(ev, fn) { if (ev === 'data') L.stderr.push(fn); } },
      stdin: { write: (d) => started.then(() => call('cp.write', { id, data: String(d) })), end: () => started.then(() => call('cp.end', { id })) },
      on(ev, fn) { (L[ev] || (L[ev] = [])).push(fn); },
      kill: (sig) => started.then(() => call('cp.kill', { id, signal: sig || 'SIGTERM' })),
    };
  }
  // Tests may change window.__trPerms: a state, or a list of states read one per call (the last one stays).
  const PERMS = (window.__trPerms = { 'full-access': 'granted', notifications: 'granted', overlay: 'unavailable', shortcuts: 'unavailable', 'menu-bar': 'unavailable' });
  const permOf = (n) => { const v = PERMS[n]; return Array.isArray(v) ? (v.length > 1 ? v.shift() : v[0]) : v || 'unavailable'; };
  const allPerms = () => Object.fromEntries(Object.keys(PERMS).map((k) => [k, permOf(k)]));
  const desktop = o.desktop ? Object.freeze({
    install: Object.freeze({ state: async () => o.installState, request: async () => { await rec('install.request'); return 'installed'; }, open: async () => { await rec('install.open'); return 'opened'; } }),
    permissions: Object.freeze({ state: async (n) => (n ? permOf(n) : allPerms()), request: async (names) => { await rec('permissions.request', names || null); return allPerms(); }, manage: async () => { await rec('permissions.manage'); } }),
    window: Object.freeze({
      setOptions: async (opts) => { await rec('window.setOptions', opts); return { applied: 'now', reloading: false, options: opts }; },
      getOptions: async () => ({ options: {}, applied: {} }), place: async (p) => { await rec('window.place', p); return { width: 1280, height: 800 }; },
      show: async () => rec('window.show'), hide: async () => rec('window.hide'), getBounds: async () => ({ x: 0, y: 0, width: 1280, height: 800 }),
      setBounds: async (b) => rec('window.setBounds', b), print: async () => { await rec('window.print'); return true; },
      setIgnoreMouseEvents: async () => {}, setVisibleOnAllWorkspaces: async () => {},
    }),
    Menu: Object.freeze({ setApplicationMenu: async () => {}, popup: async () => {} }),
    app: Object.freeze({ dock: Object.freeze({ setIcon: async (u) => { await rec('dock.setIcon', String(u).slice(0, 40)); return { written: false }; }, setBadge: async () => false, setProgress: async () => false, setMenu: async () => false }) }),
    fs: Object.freeze({
      readFile: async (p, enc) => { const v = await call('fs.readFile', { path: p, encoding: enc || null }); return enc ? v : b64ToBytes(v.b64); },
      writeFile: (p, d, enc) => call('fs.writeFile', { path: p, data: typeof d === 'string' ? d : { b64: bytesToB64(d) }, encoding: enc || null }),
      appendFile: (p, d, enc) => call('fs.appendFile', { path: p, data: typeof d === 'string' ? d : { b64: bytesToB64(d) }, encoding: enc || null }),
      readdir: (p) => call('fs.readdir', { path: p }), stat: (p) => call('fs.stat', { path: p }), lstat: (p) => call('fs.lstat', { path: p }),
      exists: (p) => call('fs.exists', { path: p }), mkdir: (p, opt) => call('fs.mkdir', { path: p, options: opt || {} }),
      rm: (p, opt) => call('fs.rm', { path: p, options: opt || {} }), rmdir: (p) => call('fs.rmdir', { path: p }),
      rename: (a, b) => call('fs.rename', { from: a, to: b }), copyFile: (a, b) => call('fs.copyFile', { from: a, to: b }), realpath: (p) => call('fs.realpath', { path: p }),
    }),
    childProcess: Object.freeze({ exec: (c, opt) => call('cp.exec', { command: c, options: opt || {} }), spawn }),
    pty: Object.freeze({ spawn() { throw new Error('ENOSYS: pty is not available in the harness'); } }),
    os: Object.freeze({
      platform: async () => o.platform, arch: async () => o.arch, info: () => call('os.info'), release: async () => o.release, hostname: async () => 'harness',
      homedir: async () => o.home, tmpdir: async () => o.tmpdir, username: async () => 'teste', cpus: async () => 4, totalmem: async () => 8e9, uptime: async () => 1000,
    }),
    shell: Object.freeze({ openPath: (p) => rec('shell.openPath', p), showItemInFolder: (p) => rec('shell.showItemInFolder', p), trashItem: (p) => call('fs.trash', { path: p }) }),
    screen: Object.freeze({ getCursorScreenPoint: async () => ({ x: 0, y: 0 }), getAllDisplays: async () => [] }),
    globalShortcut: Object.freeze({ register: async () => false, unregister: async () => {}, unregisterAll: async () => {} }),
    notification: Object.freeze({ show: (x) => rec('notification.show', x) }),
    tray: Object.freeze({ set: async (x) => { await rec('tray.set', { title: x?.title }); return true; }, remove: async () => {} }),
  }) : null;

  const assetItems = new Map();
  const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const assets = Object.freeze({
    async upload(blob, opts = {}) {
      if (!(blob instanceof Blob) || !blob.size) throw { code: 'invalid_request', message: 'empty' };
      const type = opts.type || blob.type;
      const ok = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'video/mp4', 'video/webm', 'application/pdf', 'font/woff2', 'font/woff', 'font/ttf', 'font/otf', 'text/csv', 'text/markdown', 'application/json', 'text/plain', 'text/css', 'text/javascript'];
      if (!ok.includes(type)) throw { code: 'unsupported_type', message: type };
      const id = hex(); const stored = new Blob([await blob.arrayBuffer()], { type }); const url = URL.createObjectURL(stored);
      assetItems.set(id, { id, url, contentType: type, sizeBytes: stored.size, createdAt: new Date().toISOString() });
      return { id, url, sizeBytes: stored.size, contentType: type };
    },
    async list() { const a = [...assetItems.values()]; return { assets: a, usage: { files: a.length, bytes: a.reduce((s, x) => s + x.sizeBytes, 0), maxFiles: 1000, maxBytes: 1e9 } }; },
    async delete(ref) { return { deleted: assetItems.delete(ref) }; },
  });
  const me = { id: 'u_harness', name: 'Pessoa de Teste', avatarUrl: 'data:,', color: '#888888', email: null, isOwner: true, canEdit: true };
  const user = Object.freeze({
    isOwner: async () => true, canEdit: async () => true, can: async () => true, me: async () => ({ ...me }), id: async () => me.id,
    name: async () => me.name, avatarUrl: async () => me.avatarUrl, email: async () => null, search: async () => [],
    profiles: async (ids) => Object.fromEntries([].concat(ids).map((i) => [i, { id: i, name: i === me.id ? me.name : '', avatarUrl: 'data:,', color: '#888888', email: null, isMe: i === me.id, guest: false, roles: null }])),
  });
  if (o.nodeSample) {
    window.__TR_SAMPLE_MOCK__ = (input, opts) => window.__trSampleNode(input, { kind: opts?.kind, json: !!opts?.json, model: opts?.model, effort: opts?.effort });
  }
  const sample = (input, opts) => (typeof window.__TR_SAMPLE_MOCK__ === 'function' ? Promise.resolve(window.__TR_SAMPLE_MOCK__(input, opts || {})) : Promise.reject({ code: 'unavailable', message: 'no sample mock' }));
  sample.json = async (input, opts) => { const r = await sample(input, { ...(opts || {}), json: true }); return typeof r === 'string' ? JSON.parse(r) : r && r.text !== undefined ? JSON.parse(r.text) : r; };
  window.__TR_DESK_OPTS__ = Object.assign({}, window.__TR_DESK_OPTS__ || {}, o.deskOpts || {});
  window.__TR_HARNESS__ = { home: o.home, platform: o.platform };
  window.claude = Object.freeze({
    async use(name) {
      if (name === 'desktop') return desktop;
      if (name === 'db') return window.__TR_DB_MOCK__ || null;
      if (name === 'sample') return typeof window.__TR_SAMPLE_MOCK__ === 'function' ? sample : null;
      if (name === 'assets') return window.__TR_ASSETS_MOCK__ || assets;
      if (name === 'user') return user;
      return null;
    },
  });
}

/* ------------------------------------------------------------------ node side */
function makeHandler(ctx) {
  const { home } = ctx;
  const mapPath = (p) => {
    let s = String(p ?? '');
    if (!s) throw Object.assign(new Error('EINVAL: empty path'), { code: 'EINVAL' });
    if (s === '~') return home;
    if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(home, s.slice(2));
    if (!path.isAbsolute(s)) return path.join(home, s);
    return s;
  };
  const errOut = (e) => ({ ok: false, error: e && e.code && !String(e.message).startsWith(e.code) ? `${e.code}: ${e.message}` : String((e && e.message) || e) });
  const statOut = (s) => ({ size: s.size, mode: s.mode, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, birthtimeMs: s.birthtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink() });
  const dataIn = (d, enc) => (d && typeof d === 'object' && d.b64 != null ? Buffer.from(d.b64, 'base64') : enc === 'base64' ? Buffer.from(String(d), 'base64') : String(d ?? ''));
  const procs = ctx.procs;

  const ops = {
    async 'fs.readFile'({ path: p, encoding }) {
      const st = fs.statSync(mapPath(p));
      if (st.size > 64 * 1048576) throw Object.assign(new Error('EFBIG: file too large'), { code: 'EFBIG' });
      const buf = fs.readFileSync(mapPath(p));
      if (encoding === 'utf8') return buf.toString('utf8');
      if (encoding === 'base64') return buf.toString('base64');
      return { b64: buf.toString('base64') };
    },
    async 'fs.writeFile'({ path: p, data, encoding }) { fs.writeFileSync(mapPath(p), dataIn(data, encoding)); },
    async 'fs.appendFile'({ path: p, data, encoding }) { fs.appendFileSync(mapPath(p), dataIn(data, encoding)); },
    async 'fs.readdir'({ path: p }) { return fs.readdirSync(mapPath(p), { withFileTypes: true }).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory(), isSymbolicLink: d.isSymbolicLink() })); },
    async 'fs.stat'({ path: p }) { return statOut(fs.statSync(mapPath(p))); },
    async 'fs.lstat'({ path: p }) { return statOut(fs.lstatSync(mapPath(p))); },
    async 'fs.exists'({ path: p }) { return fs.existsSync(mapPath(p)); },
    async 'fs.mkdir'({ path: p, options }) { fs.mkdirSync(mapPath(p), { recursive: !!options?.recursive }); },
    async 'fs.rm'({ path: p, options }) { fs.rmSync(mapPath(p), { recursive: !!options?.recursive, force: !!options?.force }); },
    async 'fs.rmdir'({ path: p }) { fs.rmdirSync(mapPath(p)); },
    async 'fs.rename'({ from, to }) { fs.renameSync(mapPath(from), mapPath(to)); },
    async 'fs.copyFile'({ from, to }) { fs.copyFileSync(mapPath(from), mapPath(to)); },
    async 'fs.realpath'({ path: p }) { return fs.realpathSync(mapPath(p)); },
    async 'fs.trash'({ path: p }) { ctx.calls.push({ what: 'shell.trashItem', args: p, at: Date.now() }); const t = path.join(home, '.Trash-harness'); fs.mkdirSync(t, { recursive: true }); fs.renameSync(mapPath(p), path.join(t, path.basename(mapPath(p)) + '-' + Date.now())); },
    async 'os.info'() { return { platform: process.platform, arch: process.arch, release: os.release(), hostname: 'harness', homedir: home, tmpdir: os.tmpdir(), username: 'teste', cpus: os.cpus().length, totalmem: os.totalmem(), uptime: os.uptime() }; },
    async 'cp.exec'({ command, options = {} }) {
      return new Promise((resolve) => {
        const child = cpExec(command, { cwd: options.cwd ? mapPath(options.cwd) : home, env: { ...ctx.env, ...(options.env || {}) }, timeout: options.timeout || 0, maxBuffer: 8 * 1048576 }, (err, stdout, stderr) => {
          resolve({ stdout: String(stdout), stderr: String(stderr), code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, signal: err?.signal || null, truncated: false });
        });
        if (options.input != null) { child.stdin.write(String(options.input)); child.stdin.end(); }
      });
    },
    async 'cp.spawn'({ id, command, args, options = {} }, page) {
      ctx.calls.push({ what: 'spawn', args: { command, args }, at: Date.now() });
      const child = cpSpawn(command, args || [], { cwd: options.cwd ? mapPath(options.cwd) : home, env: { ...ctx.env, ...(options.env || {}) }, shell: !!options.shell, stdio: ['pipe', 'pipe', 'pipe'] });
      const rec = { child, page, out: '', err: '', flushT: null };
      procs.set(id, rec);
      const flush = () => {
        rec.flushT = null;
        if (rec.out) { const d = rec.out; rec.out = ''; ctx.push(page, id, 'stdout', d); }
        if (rec.err) { const d = rec.err; rec.err = ''; ctx.push(page, id, 'stderr', d); }
      };
      const sched = () => { if (!rec.flushT) rec.flushT = setImmediate(flush); };
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdin.on('error', () => { /* EPIPE / write after end: reported to the caller of cp.write */ });
      child.stdout.on('data', (d) => { rec.out += d; sched(); });
      child.stderr.on('data', (d) => { rec.err += d; if (ctx.engineLog) ctx.engineLog(d); sched(); });
      child.on('error', (e) => { flush(); ctx.push(page, id, 'error', `${e.code || 'ERROR'}: ${e.message}`); });
      child.on('exit', (code, signal) => { flush(); ctx.push(page, id, 'exit', { code, signal }); });
      child.on('close', (code, signal) => { flush(); ctx.push(page, id, 'close', { code, signal }); procs.delete(id); });
      return { pid: child.pid ?? null };
    },
    async 'cp.write'({ id, data }) {
      const r = procs.get(id);
      if (!r) throw Object.assign(new Error('ESRCH: process has exited'), { code: 'ESRCH' });
      if (r.child.stdin.writableEnded || r.child.stdin.destroyed) throw Object.assign(new Error('EPIPE: stdin is closed'), { code: 'EPIPE' });
      await new Promise((res, rej) => r.child.stdin.write(String(data), (e) => (e ? rej(e) : res())));
    },
    async 'cp.end'({ id }) { const r = procs.get(id); if (r) r.child.stdin.end(); },
    async 'cp.kill'({ id, signal }) { const r = procs.get(id); if (!r) throw Object.assign(new Error('ESRCH: process has exited'), { code: 'ESRCH' }); r.child.kill(signal || 'SIGTERM'); },
    async record({ what, args }) { ctx.calls.push({ what, args, at: Date.now() }); },
  };
  return async (source, op, args) => {
    const fn = ops[op];
    if (!fn) return { ok: false, error: `ENOSYS: ${op} not in harness` };
    try { return { ok: true, value: await fn(args || {}, source.page) }; } catch (e) { return errOut(e); }
  };
}

/**
 * @param {{html?:string, home?:string, sampleMock?:Function|string, dbMock?:boolean, headless?:boolean, desktop?:boolean,
 *   demo?:boolean, skipInstall?:boolean, deskOpts?:object, viewport?:{width:number,height:number}, installState?:string,
 *   query?:string, engineEnv?:object, fixtures?:boolean, initScripts?:string[], engineLog?:Function, goto?:boolean}} o
 */
export async function launchApp(o = {}) {
  const { chromium } = loadPlaywright();
  const html = o.html || buildApp();
  const home = o.home || fs.mkdtempSync(path.join(os.tmpdir(), 'tr-home-'));
  fs.mkdirSync(home, { recursive: true });
  const calls = [];
  const procs = new Map();
  const queues = new Map();
  const consoleErrors = [];
  const logs = [];
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...(o.engineEnv || {}) };
  const ctx = {
    home, calls, procs, env, engineLog: o.engineLog || null,
    push(page, id, type, payload) {
      const prev = queues.get(page) || Promise.resolve();
      const next = prev.then(() => (page.isClosed() ? null : page.evaluate(([i, t, p]) => window.__trDeskEvent && window.__trDeskEvent(i, t, p), [id, type, payload]))).catch(() => {});
      queues.set(page, next);
    },
  };
  const fixtures = o.fixtures === false ? null : await startFixtures();
  const browser = await chromium.launch({ headless: o.headless !== false });
  const context = await browser.newContext({ viewport: o.viewport || { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'pt-BR' });
  await context.exposeBinding('__trDeskCall', makeHandler(ctx));
  let nodeSample = false;
  if (typeof o.sampleMock === 'function') { await context.exposeFunction('__trSampleNode', o.sampleMock); nodeSample = true; }
  const deskOpts = { skipInstall: o.skipInstall !== false, ...(o.demo ? { demo: true } : {}), ...(o.deskOpts || {}) };
  await context.addInitScript(pageInit, {
    desktop: o.desktop !== false, installState: o.installState || 'installed', platform: process.platform, arch: process.arch, release: os.release(),
    home, tmpdir: os.tmpdir(), deskOpts, nodeSample,
  });
  if (o.dbMock !== false) {
    const dbm = path.join(APP, 'tests', 'mocks', 'db-mock.js');
    if (fs.existsSync(dbm)) await context.addInitScript({ path: dbm });
  }
  if (typeof o.sampleMock === 'string') await context.addInitScript({ path: o.sampleMock });
  else if (!nodeSample && o.sampleMock !== false) {
    const sm = path.join(APP, 'tests', 'mocks', 'sample-mock.js');
    if (fs.existsSync(sm)) await context.addInitScript({ path: sm });
  }
  for (const s of o.initScripts || []) await context.addInitScript({ path: s });
  const page = await context.newPage();
  page.on('console', (m) => { const t = m.text(); logs.push(`[${m.type()}] ${t}`); if (m.type() === 'error') consoleErrors.push(t); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + (e.stack || e.message)));
  const url = pathToFileURL(html).href + (o.query ? (o.query.startsWith('?') ? o.query : '?' + o.query) : o.demo ? '?demo' : '');
  if (o.goto !== false) await page.goto(url);
  const close = async () => {
    for (const [, r] of procs) { try { r.child.kill('SIGKILL'); } catch { /* gone */ } }
    procs.clear();
    await browser.close().catch(() => {});
    if (fixtures) await fixtures.close().catch(() => {});
    if (!o.home && !o.keepHome) fs.rmSync(home, { recursive: true, force: true });
  };
  return { browser, context, page, home, url, html, calls, consoleErrors, logs, fixturesUrl: fixtures?.url || null, fixturesState: fixtures?.state || null, procs, close };
}

export default launchApp;
