#!/usr/bin/env node
/**
 * Renders the install guide (assets/guia.html, already filled by empacotar.py) to an A4 PDF.
 *
 *   node guia-pdf.mjs --in <guia.html> --out "<COMO INSTALAR.pdf>" [--png <folder>]
 *
 * --png also saves one PNG per page (pagina-01.png …) so a person or Claude can look at the result.
 * Needs Node 18+ and Playwright (`npm i playwright` + `npx playwright install chromium`); if the bundled
 * Chromium is missing it tries the installed Microsoft Edge, then Google Chrome.
 * Exit codes: 0 ok · 2 Playwright or browser not available · 1 any other error.
 */
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

function arg(name, def = null) {
  const i = process.argv.indexOf(name);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}

function loadPlaywright() {
  const names = ['playwright', 'playwright-core', '@playwright/test'];
  for (const n of names) { try { return require(n); } catch { /* next */ } }
  let roots = [];
  try { roots.push(execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()); } catch { /* no npm */ }
  for (const r of (process.env.NODE_PATH || '').split(path.delimiter)) if (r) roots.push(r);
  for (const root of roots) for (const n of names) {
    try { return require(path.join(root, n)); } catch { /* next */ }
  }
  return null;
}

async function launch(chromium) {
  const tries = [{}, { channel: 'msedge' }, { channel: 'chrome' }];
  let last;
  for (const o of tries) {
    try { return await chromium.launch(o); } catch (e) { last = e; }
  }
  throw Object.assign(new Error('Nenhum navegador disponível para o Playwright: ' + (last?.message || '').split('\n')[0]), { code: 2 });
}

async function main() {
  const inp = arg('--in');
  const out = arg('--out');
  const pngDir = arg('--png');
  if (!inp || !out) {
    console.error('Uso: node guia-pdf.mjs --in guia.html --out "COMO INSTALAR.pdf" [--png pasta]');
    process.exit(1);
  }
  if (!existsSync(inp)) { console.error('Arquivo não encontrado: ' + inp); process.exit(1); }

  const pw = loadPlaywright();
  if (!pw || !pw.chromium) {
    console.error('Playwright não encontrado. Instale com: npm i playwright && npx playwright install chromium');
    process.exit(2);
  }
  let browser;
  try { browser = await launch(pw.chromium); } catch (e) { console.error(e.message); process.exit(e.code || 1); }
  try {
    const page = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 1 });
    const problems = [];
    page.on('pageerror', (e) => problems.push('erro na página: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text())) problems.push('console: ' + m.text()); });
    await page.goto(pathToFileURL(path.resolve(inp)).href, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.__GUIA_PRONTO__ === true, null, { timeout: 20000 });
    await page.emulateMedia({ media: 'print' });
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    await page.pdf({ path: out, format: 'A4', printBackground: true, preferCSSPageSize: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
    const pages = await page.$$eval('.page', (els) => els.length);
    if (pngDir) {
      mkdirSync(pngDir, { recursive: true });
      await page.emulateMedia({ media: 'screen' });
      const els = await page.$$('.page');
      for (let i = 0; i < els.length; i++) {
        await els[i].screenshot({ path: path.join(pngDir, `pagina-${String(i + 1).padStart(2, '0')}.png`) });
      }
    }
    const size = statSync(out).size;
    for (const p of problems) console.error('aviso: ' + p);
    console.log(JSON.stringify({ ok: true, pdf: path.resolve(out), pages, bytes: size, png: pngDir ? path.resolve(pngDir) : null }));
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error(e && e.stack ? e.stack : String(e)); process.exit(1); });
