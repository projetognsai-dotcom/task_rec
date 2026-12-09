// Helpers for the vault node's Playwright tests. Owner: vault.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, serveDir } from '../harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.resolve(HERE, '..', '..');
export const OUT = process.env.TR_VAULT_OUT || '/tmp/tr-vault';
export const SHOTS = path.join(OUT, 'shots');
export const MOCK = path.join(APP, 'tests', 'mocks', 'sample-mock.js');
export const HTML = path.join(OUT, 'task-rec.html');

export function build() {
  fs.mkdirSync(OUT, { recursive: true });
  execFileSync('python3', [path.join(APP, 'build.py'), '--out', HTML], { stdio: 'pipe' });
  return HTML;
}

let n = 0;
export async function shot(page, name, opts = {}) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(opts.wait ?? 350);
  const p = path.join(SHOTS, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: p, fullPage: !!opts.full });
  return p;
}

/** Plain Chromium (no window.claude) → local store + demo desk, served over http so reloads keep localStorage. */
export async function openApp({ mock = true, viewport = { width: 1280, height: 800 }, query = '?demo', server = null, ctxOpts = {} } = {}) {
  const { chromium } = loadPlaywright();
  const srv = server || (await serveDir(OUT));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'pt-BR', ...ctxOpts });
  const errors = [];
  const logs = [];
  if (mock) await ctx.addInitScript({ path: MOCK });
  await ctx.addInitScript(() => { window.__TR_DESK_OPTS__ = { demo: true, demoSpeed: 0.35 }; window.__TR_MOCK_DELAY__ = 40; });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + (e.stack || e.message)));
  page.on('console', (m) => {
    const t = m.text();
    logs.push(`[${m.type()}] ${t}`);
    if (m.type() !== 'error') return;
    if (/fonts\.(googleapis|gstatic)\.com|ERR_FAILED|net::/.test(t + (m.location()?.url || ''))) return;
    errors.push('console: ' + t);
  });
  page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  await page.goto(`${srv.url}/task-rec.html${query}`);
  return { browser, ctx, page, errors, logs, server: srv, close: async () => { await browser.close(); if (!server) await srv.close(); } };
}

/** First run: company setup (admin) + two more people on the team. */
export async function setupTeam(page) {
  await page.waitForFunction(() => ['setup', 'areas', 'login'].includes(window.TR?.ui?.current?.name), null, { timeout: 15000 });
  const cur = await page.evaluate(() => TR.ui.current.name);
  if (cur === 'setup') {
    await page.locator('#su-company').fill('Contabilidade Exemplo');
    await page.locator('#su-name').fill('Ana Souza');
    await page.locator('#su-login').fill('ana');
    await page.locator('#su-dept').fill('Fiscal');
    await page.locator('#su-pw').fill('senha-de-teste-123');
    await page.locator('#su-pw2').fill('senha-de-teste-123');
    await page.getByRole('button', { name: /Criar e entrar/ }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
  } else if (cur === 'login') {
    await page.locator('#li-login').fill('ana');
    await page.locator('#li-pw').fill('senha-de-teste-123');
    await page.getByRole('button', { name: /Entrar/ }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
  }
  await page.evaluate(async () => {
    const have = (await TR.auth.team.list()).map((m) => m.login);
    if (!have.includes('bruno')) await TR.auth.team.add({ name: 'Bruno Lima', login: 'bruno', dept: 'Pessoal', role: 'member', password: 'senha-do-bruno-1' });
    if (!have.includes('carla')) await TR.auth.team.add({ name: 'Carla Dias', login: 'carla', dept: 'Contábil', role: 'member', password: 'senha-da-carla-1' });
  });
}

/** Waits until an active choice button with this label exists in the conversation and clicks it. */
export async function choose(page, label, { timeout = 20000 } = {}) {
  const rx = label instanceof RegExp ? label : new RegExp('^\\s*' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*✓?\\s*$');
  const loc = page.locator('.vt-col .vt-acts:not(.off) button:not([disabled])', { hasText: rx }).last();
  await loc.waitFor({ state: 'visible', timeout });
  await loc.click();
}
export async function waitText(page, rx, timeout = 20000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.vt-col')?.innerText || ''), rx.source, { timeout });
}
export async function modal(page, rx, timeout = 15000) {
  const m = page.locator('.modal', { hasText: rx }).last();
  await m.waitFor({ state: 'visible', timeout });
  return m;
}
export async function modalGone(page, timeout = 15000) {
  await page.waitForFunction(() => !document.querySelector('.modal'), null, { timeout });
}

let failPage = null;
export function watchFailures(page) { failPage = page; }
export function makeChecks() {
  const results = [];
  const step = async (name, fn) => {
    const t0 = Date.now();
    try { await fn(); results.push({ name, ok: true }); console.log(`  ok  ${name} (${Date.now() - t0} ms)`); }
    catch (e) {
      results.push({ name, ok: false, err: e });
      console.log(`  FAIL ${name}\n       ${String(e && (e.stack || e.message) || e).split('\n').slice(0, 5).join('\n       ')}`);
      if (failPage) {
        try {
          const p = await shot(failPage, 'FAIL');
          const tail = await failPage.evaluate(() => (document.querySelector('.vt-col')?.innerText || document.body.innerText || '').slice(-500));
          console.log(`       shot ${p}\n       last text: ${tail.replace(/\n+/g, ' | ')}`);
        } catch { /* page gone */ }
      }
    }
  };
  const summary = () => {
    const bad = results.filter((r) => !r.ok);
    console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
    return bad.length;
  };
  return { step, summary, results };
}
export function assert(c, msg) { if (!c) throw new Error('assert: ' + msg); }

/** Everything that persists or is visible: localStorage, IndexedDB-free local store dump, DOM, console. */
export async function leakScan(page, secrets, logs) {
  const found = [];
  const dump = await page.evaluate(async () => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls[k] = localStorage.getItem(k); }
    const ss = {};
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); ss[k] = sessionStorage.getItem(k); }
    let audit = '';
    try { audit = JSON.stringify(await TR.audit.list?.({ limit: 1000 }) ?? ''); } catch (e) { audit = 'ERR ' + e.message; }
    let items = '', cfg = '';
    try { items = JSON.stringify(await TR.data.vaultItems.list()); cfg = JSON.stringify(await TR.data.vault.getCfg()); } catch (e) { items = 'ERR ' + e.message; }
    // the demo keeps its own config + list in this browser (TR.vault._data); scan those too
    try { if (TR.vault?._data) { items += JSON.stringify(await TR.vault._data.list()); cfg += JSON.stringify(await TR.vault._data.getCfg()); } } catch (e) { items += 'ERR ' + e.message; }
    const inputs = [...document.querySelectorAll('input, textarea')].map((i) => i.value).join('\n');
    return { ls: JSON.stringify(ls), ss: JSON.stringify(ss), audit, items, cfg, dom: document.documentElement.outerHTML, text: document.body.innerText, inputs };
  });
  for (const s of secrets) {
    for (const [where, txt] of Object.entries(dump)) if (txt && txt.includes(s)) found.push(`${where} contains "${s.slice(0, 3)}…"`);
    if (logs.some((l) => l.includes(s))) found.push(`console contains "${s.slice(0, 3)}…"`);
  }
  return { found, dump };
}

/** Polls an async page function until it returns something truthy (page.waitForFunction does not await promises). */
export async function until(page, fn, arg, { timeout = 10000, every = 100, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await page.evaluate(fn, arg);
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error('timeout waiting for ' + what);
    await page.waitForTimeout(every);
  }
}
