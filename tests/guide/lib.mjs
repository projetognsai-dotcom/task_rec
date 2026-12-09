// Helpers for the guide node's Playwright tests (plain Chromium, demo mode). Owner: guide.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, serveDir } from '../harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.resolve(HERE, '..', '..');
export const OUT = process.env.TR_GUIDE_OUT || '/tmp/tr-guide';
export const SHOTS = path.join(OUT, 'shots');
export const MOCK = path.join(APP, 'tests', 'mocks', 'sample-mock.js');

export function build() {
  fs.mkdirSync(OUT, { recursive: true });
  const out = path.join(OUT, 'task-rec.html');
  execFileSync('python3', [path.join(APP, 'build.py'), '--out', out], { stdio: 'pipe' });
  return out;
}

let n = 0;
export async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  const p = path.join(SHOTS, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: p });
  return p;
}

/** Plain Chromium (no window.claude) → local store + demo desk. Served over http so reloads keep localStorage. */
export async function openApp({ mock = true, viewport = { width: 1280, height: 800 }, query = '?demo', server = null } = {}) {
  const { chromium } = loadPlaywright();
  const srv = server || (await serveDir(OUT));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'pt-BR' });
  const errors = [];
  const logs = [];
  if (mock) await ctx.addInitScript({ path: MOCK });
  await ctx.addInitScript(() => { window.__TR_DESK_OPTS__ = { demo: true, demoSpeed: 0.35 }; window.__TR_MOCK_DELAY__ = 60; });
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

/** First run: company setup → areas. Creates an area and returns its id. */
export async function setup(page, areaName = 'Contábil') {
  await page.waitForFunction(() => window.TR?.ui?.current?.name === 'setup' || window.TR?.ui?.current?.name === 'areas' || window.TR?.ui?.current?.name === 'login', null, { timeout: 15000 });
  const cur = await page.evaluate(() => TR.ui.current.name);
  if (cur === 'setup') {
    await page.locator('#su-company').fill('Horizonte Contabilidade');
    await page.locator('#su-name').fill('Rebeca Souza');
    await page.locator('#su-login').fill('rebeca');
    await page.locator('#su-dept').fill('Contábil');
    await page.locator('#su-pw').fill('senha-forte-123');
    await page.locator('#su-pw2').fill('senha-forte-123');
    await page.getByRole('button', { name: /Criar e entrar/ }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
  } else if (cur === 'login') {
    await page.locator('#li-login').fill('rebeca');
    await page.locator('#li-pw').fill('senha-forte-123');
    await page.getByRole('button', { name: /Entrar/ }).click();
    await page.waitForFunction(() => TR.ui.current?.name === 'areas', null, { timeout: 15000 });
  }
  return page.evaluate(async (name) => {
    const list = await TR.data.areas.list();
    const a = list.find((x) => x.name === name) || (await TR.data.areas.create({ name, icon: 'calc', color: '#E5121B' }));
    return a.id;
  }, areaName);
}

/** Waits until an active choice button with this label exists and clicks it. */
export async function choose(page, label, { timeout = 20000 } = {}) {
  const rx = label instanceof RegExp ? label : new RegExp('^\\s*' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$');
  const loc = page.locator('.gd-col button:not([disabled])', { hasText: rx }).last();
  await loc.waitFor({ state: 'visible', timeout });
  await loc.click();
}
export async function send(page, text) {
  const ta = page.locator('.gd-composer textarea');
  await ta.fill(text);
  // Enter sends (the same as the arrow button; the setup toast can sit over the button for a few seconds)
  await ta.press('Enter');
}
export async function waitStage(page, stage, timeout = 30000) {
  await page.waitForFunction((s) => window.TR?.guide?.state?.()?.stage === s, stage, { timeout });
}
export async function waitText(page, rx, timeout = 30000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.gd-col')?.innerText || ''), rx.source, { timeout });
}

let failPage = null;
/** The page to screenshot and describe when a check fails. */
export function watchFailures(page) { failPage = page; }

export function makeChecks() {
  const results = [];
  const step = async (name, fn) => {
    const t0 = Date.now();
    try { await fn(); results.push({ name, ok: true }); console.log(`  ok  ${name} (${Date.now() - t0} ms)`); }
    catch (e) {
      results.push({ name, ok: false, err: e });
      console.log(`  FAIL ${name}\n       ${String(e && (e.stack || e.message) || e).split('\n').slice(0, 4).join('\n       ')}`);
      if (failPage) {
        try {
          const p = await shot(failPage, 'FAIL');
          const st = await failPage.evaluate(() => { const s = window.TR?.guide?.state?.(); return s ? { stage: s.stage, proc: s.proc, mode: s.mode } : null; });
          const tail = await failPage.evaluate(() => (document.querySelector('.gd-col')?.innerText || '').slice(-600));
          console.log(`       state ${JSON.stringify(st)}  shot ${p}\n       last text: ${tail.replace(/\n+/g, ' | ')}`);
        } catch { /* page gone */ }
      }
    }
  };
  return { results, step };
}
