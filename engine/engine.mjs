#!/usr/bin/env node
// Task REC engine — entry point. Protocol (docs/CONTRACTS.md §7): JSON Lines.
//   stdin  ← {"id":"r1","cmd":"page.goto","args":{…}}
//   stdout → {"id":"r1","ok":true,"result":{…}} | {"id":"r1","ok":false,"error":{"code","message"}}
//   stdout → {"event":"frame","data":{…}}  (events)
//   stderr → debug log (never secrets; never command arguments)
import fs from 'node:fs';
import os from 'node:os';
import { createInterface } from 'node:readline';
import { send, emit, log, toProtoError, err, redactionStats } from './lib/proto.mjs';
import { loadPlaywright, playwrightVersion, detectBrowsers } from './lib/browsers.mjs';
import { sessions, makeSessionCommands } from './lib/session.mjs';
import { makeDomCommands } from './lib/dom.mjs';
import { makeRecCommands } from './lib/recorder.mjs';
import { makeRunCommands } from './lib/runner.mjs';
import { makePdfCommands, closePdfBrowser } from './lib/pdf.mjs';
import { makeVaultCommands, vaultApi, vaultInstalled, shutdownVault } from './lib/vault.mjs';

let VERSION = '1.0.0';
try { VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || VERSION; } catch { /* embedded copy without package.json */ }

const commands = {
  async hello() {
    await loadPlaywright();
    return {
      version: VERSION,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      playwright: playwrightVersion(),
      browsers: await detectBrowsers(),
      bw: vaultInstalled(),
      pid: process.pid,
      home: os.homedir(),
    };
  },
  async ping() { return { pong: true, at: Date.now() }; },
  async 'engine.stats'() { return { ...redactionStats(), sessions: sessions.size, uptimeMs: Math.round(process.uptime() * 1000), rssMb: Math.round(process.memoryUsage().rss / 1048576) }; },
  async 'engine.sessions'() { return [...sessions.values()].map((s) => ({ sessionId: s.id, mode: s.mode, browser: s.kind, url: s.page ? s.page.url() : null, recording: !!s.rec, running: !!(s.run && !s.run.finished) })); },
  async shutdown() { setTimeout(() => shutdown(0), 20); return { bye: true }; },
  ...makeSessionCommands({ vault: vaultApi }),
  ...makeDomCommands(),
  ...makeRecCommands(),
  ...makeRunCommands({ vault: vaultApi }),
  ...makePdfCommands(),
  ...makeVaultCommands(),
};

// Live-view input for one session runs strictly in arrival order (a click, then the typing that
// follows it), even when the app does not wait for each answer. Other commands run concurrently.
const inputQueues = new Map();
function inOrder(key, fn) {
  const prev = inputQueues.get(key) || Promise.resolve();
  const p = prev.then(fn, fn);
  const tail = p.catch(() => {});
  inputQueues.set(key, tail);
  tail.then(() => { if (inputQueues.get(key) === tail) inputQueues.delete(key); });
  return p;
}

async function handle(msg) {
  const id = msg && msg.id !== undefined ? msg.id : null;
  const cmd = msg && typeof msg.cmd === 'string' ? msg.cmd : '';
  const fn = Object.prototype.hasOwnProperty.call(commands, cmd) ? commands[cmd] : null;
  if (!fn) { send({ id, ok: false, error: { code: 'UNKNOWN_CMD', message: `Comando desconhecido: ${cmd.slice(0, 60)}` } }); return; }
  const t0 = Date.now();
  try {
    const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
    const result = await (cmd.startsWith('input.') && args.sessionId ? inOrder(String(args.sessionId), () => fn(args)) : fn(args));
    send({ id, ok: true, result: result === undefined ? null : result });
    log('debug', `${cmd} ok ${Date.now() - t0}ms`);
  } catch (e) {
    const error = toProtoError(e);
    send({ id, ok: false, error });
    log(error.code === 'INTERNAL' ? 'error' : 'info', `${cmd} failed: ${error.code}${error.detail ? ' — ' + error.detail : ''}`);
    if (error.code === 'INTERNAL' && e && e.stack) log('debug', e.stack);
  }
}

let closing = false;
async function shutdown(code) {
  if (closing) return;
  closing = true;
  const all = [...sessions.values()];
  await Promise.race([
    Promise.allSettled([...all.map((s) => s.close()), closePdfBrowser(), shutdownVault()]),
    new Promise((r) => setTimeout(r, 5000)),
  ]);
  process.exit(code);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { send({ id: null, ok: false, error: { code: 'BAD_REQUEST', message: 'Linha inválida (não é JSON).' } }); return; }
  handle(msg);
});
rl.on('close', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('unhandledRejection', (e) => log('error', 'unhandled rejection', e));
process.on('uncaughtException', (e) => log('error', 'uncaught exception', e));
process.stdout.on('error', () => shutdown(0));

emit('ready', { version: VERSION, pid: process.pid });
log('info', `Task REC engine ${VERSION} ready (node ${process.version}, ${process.platform})`);
export { commands, err };
