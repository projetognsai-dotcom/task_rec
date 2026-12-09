// Task REC engine — PDF output: pdf.render (local HTML file → PDF, used for POPs) and page.pdf (current
// page of a session → PDF). Chromium prints to PDF only in headless mode, so a hidden headless browser is
// kept for rendering; headed pages are copied there as an MHTML snapshot first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { err, log } from './proto.mjs';
import { launchBrowser } from './browsers.mjs';
import { getSession } from './session.mjs';
import { ensureDir } from './util.mjs';

let pdfBrowser = null;
async function headless() {
  if (pdfBrowser && pdfBrowser.isConnected()) return pdfBrowser;
  const { browser } = await launchBrowser({ mode: 'headless' });
  pdfBrowser = browser;
  browser.on('disconnected', () => { if (pdfBrowser === browser) pdfBrowser = null; });
  return browser;
}
export async function closePdfBrowser() {
  const b = pdfBrowser; pdfBrowser = null;
  if (b) await b.close().catch(() => {});
}

const PDF_OPTS = { format: 'A4', printBackground: true, preferCSSPageSize: true };

async function renderUrl(url, pdfPath, landscape) {
  const browser = await headless();
  const ctx = await browser.newContext({ deviceScaleFactor: 1, locale: 'pt-BR' });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true)).catch(() => {});
    ensureDir(path.dirname(pdfPath));
    await page.pdf({ ...PDF_OPTS, landscape: !!landscape, path: pdfPath });
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** Saves the current page of a session as PDF. */
export async function savePdf(session, pdfPath, landscape) {
  ensureDir(path.dirname(pdfPath));
  if (session.mode !== 'headed') {
    await session.page.emulateMedia({ media: 'print' }).catch(() => {});
    try { await session.page.pdf({ ...PDF_OPTS, landscape: !!landscape, path: pdfPath }); } finally { await session.page.emulateMedia({ media: null }).catch(() => {}); }
    return pdfPath;
  }
  const c = await session.cdp(session.page);
  const { data } = await c.send('Page.captureSnapshot', { format: 'mhtml' });
  const tmp = path.join(os.tmpdir(), `taskrec-${Date.now().toString(36)}.mhtml`);
  fs.writeFileSync(tmp, data);
  try { await renderUrl(pathToFileURL(tmp).href, pdfPath, landscape); } finally { fs.rmSync(tmp, { force: true }); }
  return pdfPath;
}

export function makePdfCommands() {
  return {
    async 'pdf.render'(a) {
      const htmlPath = String(a.htmlPath || '');
      const pdfPath = String(a.pdfPath || '');
      if (!htmlPath || !pdfPath) throw err('BAD_ARGS', 'Faltou o arquivo de origem (HTML) ou o destino (PDF).');
      if (!fs.existsSync(htmlPath)) throw err('NOT_FOUND', 'Não encontrei o arquivo para transformar em PDF.');
      try {
        await renderUrl(pathToFileURL(htmlPath).href, pdfPath, a.landscape);
      } catch (e) {
        log('warn', 'pdf.render', String(e.message).split('\n')[0]);
        if (e.code) throw e;
        throw err('PDF_ERROR', 'Não consegui criar o PDF. Confira se a pasta de destino existe e se o arquivo não está aberto em outro programa.');
      }
      return { pdfPath, bytes: fs.statSync(pdfPath).size };
    },
    async 'page.pdf'(a) {
      const s = getSession(a.sessionId);
      const pdfPath = String(a.pdfPath || '');
      if (!pdfPath) throw err('BAD_ARGS', 'Faltou dizer onde salvar o PDF.');
      try { await savePdf(s, pdfPath, a.landscape); } catch (e) {
        log('warn', 'page.pdf', String(e.message).split('\n')[0]);
        if (e.code) throw e;
        throw err('PDF_ERROR', 'Não consegui salvar esta página em PDF.');
      }
      return { pdfPath, bytes: fs.statSync(pdfPath).size };
    },
  };
}
