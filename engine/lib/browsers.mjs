// Task REC engine — Playwright resolution and browser choice.
// Playwright: import('playwright-core') (installed next to the engine), else require('playwright') /
// require('playwright-core') through createRequire (honours NODE_PATH), else the global npm root.
// Browser: env TR_BROWSER_PATH → requested channel → Microsoft Edge → Google Chrome → bundled Chromium.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { err, log } from './proto.mjs';

let pwCache = null;
export async function loadPlaywright() {
  if (pwCache) return pwCache;
  const attempts = [];
  const tryMod = (name, mod, from) => {
    const m = mod && (mod.chromium ? mod : mod.default);
    if (m && m.chromium) { pwCache = { pw: m, name, from }; return true; }
    return false;
  };
  if (process.env.TR_PLAYWRIGHT_PATH) {
    try { if (tryMod('custom', await import(pathToFileURL(process.env.TR_PLAYWRIGHT_PATH).href), process.env.TR_PLAYWRIGHT_PATH)) return pwCache; } catch (e) { attempts.push(e.message); }
  }
  try { if (tryMod('playwright-core', await import('playwright-core'), 'import')) return pwCache; } catch (e) { attempts.push('import playwright-core: ' + e.code); }
  const req = createRequire(import.meta.url);
  for (const name of ['playwright-core', 'playwright']) {
    try { if (tryMod(name, req(name), 'require')) return pwCache; } catch (e) { attempts.push(`require ${name}: ${e.code}`); }
  }
  for (const root of globalRoots()) {
    for (const name of ['playwright-core', 'playwright']) {
      const dir = path.join(root, name);
      if (!fs.existsSync(dir)) continue;
      try { if (tryMod(name, createRequire(path.join(root, 'noop.js'))(name), root)) return pwCache; } catch (e) { attempts.push(`${root}/${name}: ${e.code}`); }
    }
  }
  // Last resort: ask npm where the global modules are (`npm root -g`, run as `node npm-cli.js`).
  const npmRoot = npmRootGlobal();
  if (npmRoot && !globalRoots().includes(npmRoot)) {
    for (const name of ['playwright-core', 'playwright']) {
      if (!fs.existsSync(path.join(npmRoot, name))) continue;
      try { if (tryMod(name, createRequire(path.join(npmRoot, 'noop.js'))(name), npmRoot)) return pwCache; } catch (e) { attempts.push(`${npmRoot}/${name}: ${e.code}`); }
    }
  }
  log('warn', 'playwright not found:', attempts.join(' | '));
  return null;
}

let npmRootCache;
/** `npm root -g`, without spawning npm.cmd (Windows): node <npm-cli.js> root -g. */
export function npmRootGlobal() {
  if (npmRootCache !== undefined) return npmRootCache;
  npmRootCache = null;
  const execDir = path.dirname(process.execPath);
  const cli = [path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find((p) => fs.existsSync(p));
  if (!cli) return null;
  try {
    const r = spawnSync(process.execPath, [cli, 'root', '-g'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    const out = String(r.stdout || '').trim().split(/\r?\n/).pop();
    if (r.status === 0 && out && fs.existsSync(out)) npmRootCache = out;
  } catch { /* npm not usable */ }
  return npmRootCache;
}

export function playwrightVersion() {
  if (!pwCache) return null;
  try {
    const req = createRequire(pwCache.from && path.isAbsolute(pwCache.from) ? path.join(pwCache.from, 'noop.js') : import.meta.url);
    return req(`${pwCache.name === 'custom' ? 'playwright-core' : pwCache.name}/package.json`).version;
  } catch { return null; }
}

/** Candidate folders that hold globally installed node modules. */
export function globalRoots() {
  const roots = [];
  for (const p of String(process.env.NODE_PATH || '').split(path.delimiter)) if (p) roots.push(p);
  const home = process.env.TR_HOME || path.join(os.homedir(), 'TaskREC');
  roots.push(path.join(home, 'node_modules'), path.join(home, 'engine', 'node_modules'));
  const execDir = path.dirname(process.execPath);
  if (process.platform === 'win32') {
    roots.push(path.join(execDir, 'node_modules'));
    if (process.env.APPDATA) roots.push(path.join(process.env.APPDATA, 'npm', 'node_modules'));
  } else {
    roots.push(path.join(execDir, '..', 'lib', 'node_modules'), '/usr/local/lib/node_modules', '/usr/lib/node_modules');
  }
  if (process.env.npm_config_prefix) roots.push(path.join(process.env.npm_config_prefix, process.platform === 'win32' ? '' : 'lib', 'node_modules'));
  return [...new Set(roots)];
}

/** Known install paths of the system browsers, per platform. */
function channelPaths(channel) {
  const p = process.platform;
  if (p === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    if (channel === 'msedge') return [path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe')];
    if (channel === 'chrome') return [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')];
  } else if (p === 'darwin') {
    if (channel === 'msedge') return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', path.join(os.homedir(), 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')];
    if (channel === 'chrome') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')];
  } else {
    if (channel === 'msedge') return ['/opt/microsoft/msedge/msedge'];
    if (channel === 'chrome') return ['/opt/google/chrome/chrome'];
  }
  return [];
}
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };

/** Which browsers can be used on this computer, in preference order. */
export async function detectBrowsers() {
  const list = [];
  if (exists(process.env.TR_BROWSER_PATH)) list.push('custom');
  for (const ch of ['msedge', 'chrome']) if (channelPaths(ch).some(exists)) list.push(ch);
  const pw = await loadPlaywright();
  try { if (pw && exists(pw.pw.chromium.executablePath())) list.push('chromium'); } catch { /* not bundled */ }
  return list;
}

const BASE_ARGS = ['--no-first-run', '--no-default-browser-check', '--disable-features=Translate,MediaRouter', '--disable-search-engine-choice-screen'];

/**
 * Launches a Chromium-family browser. Returns {browser, kind}.
 * @param {{mode?:'headless'|'headed', channel?:string}} o
 */
export async function launchBrowser(o = {}) {
  const pw = await loadPlaywright();
  if (!pw) throw err('PLAYWRIGHT_MISSING', 'O componente que controla o navegador (Playwright) não está instalado neste computador. Abra "Preparando este computador" de novo.');
  const headless = o.mode !== 'headed';
  const base = { headless, args: BASE_ARGS };
  const tries = [];
  if (process.env.TR_BROWSER_PATH) tries.push({ kind: 'custom', opts: { executablePath: process.env.TR_BROWSER_PATH } });
  if (o.channel === 'chromium') tries.push({ kind: 'chromium', opts: {} });
  const order = [];
  if (o.channel && o.channel !== 'chromium') order.push(o.channel);
  for (const ch of ['msedge', 'chrome']) if (!order.includes(ch)) order.push(ch);
  for (const ch of order) {
    tries.push({ kind: ch, opts: { channel: ch } });
    const found = channelPaths(ch).find(exists);
    if (found) tries.push({ kind: ch, opts: { executablePath: found } });
  }
  tries.push({ kind: 'chromium', opts: {} });
  const errors = [];
  for (const t of tries) {
    try {
      const browser = await pw.pw.chromium.launch({ ...base, ...t.opts });
      log('info', `browser launched: ${t.kind} (${headless ? 'headless' : 'headed'})`);
      return { browser, kind: t.kind };
    } catch (e) {
      errors.push(`${t.kind}: ${String(e.message).split('\n')[0]}`);
    }
  }
  log('warn', 'no browser could be launched:', errors.join(' | '));
  throw err('NO_BROWSER', 'Não encontrei o Microsoft Edge nem o Google Chrome neste computador. Instale um deles e tente de novo.');
}
