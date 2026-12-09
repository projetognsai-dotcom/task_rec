// Test helpers for the Task REC engine: spawn the engine, speak JSON Lines, serve the fixture site.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ENGINE_DIR = path.resolve(HERE, '..');
export const APP_DIR = path.resolve(ENGINE_DIR, '..');
export const FIXTURES = path.join(APP_DIR, 'tests', 'fixtures');
export const FAKE_BW = path.join(FIXTURES, 'fake-bw.mjs');
export { start as startSite } from '../../tests/fixtures/serve.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const tmpDir = (prefix = 'tr-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** Spawns `node engine.mjs` with a temporary TR_HOME and the fake Bitwarden CLI. */
export function startEngine({ env = {}, home } = {}) {
  const trHome = home || tmpDir('tr-home-');
  const proc = spawn(process.execPath, [path.join(ENGINE_DIR, 'engine.mjs')], {
    env: { ...process.env, TR_HOME: trHome, TR_BW_BIN: FAKE_BW, BITWARDENCLI_APPDATA_DIR: path.join(trHome, 'bw'), TR_ENGINE_DEBUG: '1', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdoutRaw = [];
  let stderrRaw = '';
  const pending = new Map();
  const events = [];
  const listeners = new Set();
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      stdoutRaw.push(line);
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.event) { Object.defineProperty(m, 'at', { value: Date.now() }); events.push(m); for (const l of [...listeners]) l(m); } else if (pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.ok) p.resolve(m.result); else p.reject(Object.assign(new Error(`${m.error && m.error.code}: ${m.error && m.error.message}`), { code: m.error && m.error.code, error: m.error }));
      } else if (m.id === null) { const ev = { event: '__error', data: m }; events.push(ev); for (const l of [...listeners]) l(ev); }
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => { stderrRaw += d; if (process.env.SHOW_ENGINE_LOG) process.stderr.write(d); });
  let n = 0;
  const api = {
    proc, home: trHome, events, stdoutRaw,
    get stderr() { return stderrRaw; },
    allOutput() { return stdoutRaw.join('\n') + '\n' + stderrRaw; },
    call(cmd, args = {}, { timeout = 60000 } = {}) {
      const id = 'r' + (++n);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { pending.delete(id); reject(new Error('timeout waiting for ' + cmd)); }, timeout);
        pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
        proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
      });
    },
    raw(line) { proc.stdin.write(line); },
    mark() { return events.length; },
    /** Resolves with the data of the first event `name` (from index `from`, default: from now) matching pred. */
    waitEvent(name, pred = () => true, timeout = 30000, from = events.length) {
      for (let i = from; i < events.length; i++) if (events[i].event === name && pred(events[i].data)) return Promise.resolve(events[i].data);
      return new Promise((resolve, reject) => {
        const l = (m) => { if (m.event === name && pred(m.data)) { clearTimeout(t); listeners.delete(l); resolve(m.data); } };
        const t = setTimeout(() => { listeners.delete(l); reject(new Error('timeout waiting for event ' + name)); }, timeout);
        listeners.add(l);
      });
    },
    on(name, fn) { const l = (m) => { if (m.event === name) fn(m.data); }; listeners.add(l); return () => listeners.delete(l); },
    async close() {
      try { proc.stdin.end(); } catch { /* closed */ }
      await new Promise((r) => { const t = setTimeout(() => { proc.kill('SIGKILL'); r(); }, 10000); proc.on('exit', () => { clearTimeout(t); r(); }); if (proc.exitCode !== null) { clearTimeout(t); r(); } });
    },
  };
  return api;
}

export const center = (e) => ({ x: Math.round(e.x + e.w / 2), y: Math.round(e.y + e.h / 2) });
export function find(snap, pred, what = 'element') {
  const e = snap.elements.find(pred);
  if (!e) throw new Error(`not found in snapshot: ${what}\n` + snap.elements.map((x) => `${x.ref} ${x.role} "${x.name}" ${x.label || ''}`).join('\n'));
  return e;
}
/** Clicks an element of a fresh snapshot through the live-view input path (like a person would). */
export async function clickLike(eng, sessionId, pred, what) {
  const snap = await eng.call('page.snapshot', { sessionId });
  const el = find(snap, pred, what);
  await eng.call('input.click', { sessionId, ...center(el) });
  return el;
}
export async function waitUrl(eng, sessionId, re, timeout = 10000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = (await eng.call('page.snapshot', { sessionId })).url;
    if (re.test(last)) return last;
    await sleep(150);
  }
  throw new Error(`url did not match ${re}: ${last}`);
}
/** Width/height of a JPEG (from its SOF marker). */
export function jpegSize(buf) {
  for (let i = 2; i < buf.length - 9;) {
    if (buf[i] !== 0xff) { i++; continue; }
    const mk = buf[i + 1];
    if (mk >= 0xc0 && mk <= 0xc3) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}
export function saveShot(step, file) {
  if (step && step.shot && step.shot.data) fs.writeFileSync(file, Buffer.from(step.shot.data, 'base64'));
}
