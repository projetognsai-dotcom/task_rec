// run node — shared helpers for tests/run/*.test.mjs (owner: run).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const XLSX_FILE = path.join(HERE, 'vendor', 'xlsx.full.min.js');
export const XLSX_URL_RE = /cdnjs\.cloudflare\.com\/ajax\/libs\/xlsx\//;

export function makeRunner(shotsDir) {
  fs.mkdirSync(shotsDir, { recursive: true });
  const results = [];
  async function step(name, fn) {
    const t0 = Date.now();
    try { await fn(); results.push(['ok', name]); console.log('  ok  ', name, `(${Date.now() - t0} ms)`); }
    catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', String(e.stack || e.message).split('\n').slice(0, 4).join('\n        ')); }
  }
  const shot = async (page, name, opts = {}) => {
    await page.waitForTimeout(opts.wait ?? 300);
    const p = path.join(shotsDir, name + '.png');
    await page.screenshot({ path: p, fullPage: !!opts.fullPage });
    return p;
  };
  const finish = (extra = []) => {
    const failed = results.filter((r) => r[0] !== 'ok');
    const errs = extra.filter(Boolean);
    console.log(`\n${results.length - failed.length}/${results.length} passed` + (errs.length ? `; console errors: ${errs.length}` : ''));
    for (const e of errs) console.log('   console:', String(e).slice(0, 300));
    return failed.length || errs.length ? 1 : 0;
  };
  return { step, shot, results, finish };
}

/** Routes the cdnjs SheetJS URL to the vendored copy (cdnjs is not reachable from the test machine). The copy is
 *  byte-identical to the CDN file, so the page's integrity hash still matches; CORS header as cdnjs sends it. */
export async function routeXlsx(pageOrContext) {
  await pageOrContext.route(XLSX_URL_RE, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(XLSX_FILE) }));
}

/** Seeds an admin, an area and a ready task. Runs in the page. */
export async function seed(page, { title = 'Certidão negativa de débitos', script = 'demo', vars, destFolder = null, fileNamePattern = 'Certidão {{cnpj}} {{data}}.pdf', startUrl = null, access = null } = {}) {
  return page.evaluate(async (o) => {
    await TR.auth.ready;
    if (!TR.auth.current()) {
      try { await TR.auth.setup({ company: 'Contabilidade Exemplo', name: 'Ana Souza', login: 'ana', dept: 'Fiscal', password: 'senha-de-teste-123' }); }
      catch (e) { if (e?.code !== 'already') throw e; }
    }
    const areas = await TR.data.areas.list();
    const area = areas.find((a) => a.name === 'Fiscal') || (await TR.data.areas.create({ name: 'Fiscal' }));
    const script = o.script === 'demo' ? TR.desk.demoScript() : o.script;
    if (o.startUrl) script.startUrl = o.startUrl;
    const vars = o.vars || [{ name: 'cnpj', label: 'CNPJ do cliente', kind: 'cnpj', example: '12.345.678/0001-90' }];
    script.vars = vars;
    const t = await TR.data.tasks.create(area.id, { title: o.title });
    const patch = { vars, script, exec: { model: 'claude-sonnet-5-5', effort: 'low' }, fileNamePattern: o.fileNamePattern, objective: 'Emitir a certidão negativa de débitos do cliente e salvar o PDF.' };
    if (o.destFolder) patch.destFolder = o.destFolder;
    if (o.access) patch.access = o.access;
    if (script.startUrl) patch.startUrl = script.startUrl;
    await TR.data.tasks.finalize(t.id, patch);
    return { areaId: area.id, taskId: t.id };
  }, { title, script, vars, destFolder, fileNamePattern, startUrl, access });
}

/** Waits for the run view's batch to finish. */
export async function waitDone(page, timeout = 60000) {
  await page.waitForFunction(() => { const b = TR.run.current(); return b && b.state === 'done' && !document.querySelector('.rn-sum')?.hidden; }, null, { timeout, polling: 200 });
}

/** Lets the page answer the live view's "Já resolvi" for the currently shown need. */
export async function clickResolved(page, timeout = 20000) {
  const btn = page.locator('.rn-lv:not([hidden]) button', { hasText: 'Já resolvi' }).first();
  await btn.waitFor({ state: 'visible', timeout });
  await btn.click();
}

/** CSV text → a file the page's file chooser can receive. */
export function writeTmp(dir, name, content) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}
