// PDF: pdf.render (HTML file → PDF, used for the POP documents) and page.pdf (current page → PDF),
// headless and — when Xvfb is available — headed (copied through an MHTML snapshot).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { startEngine, startSite, sleep, tmpDir } from './helpers.mjs';

let eng, site, dir;
before(async () => { site = await startSite(); eng = startEngine(); dir = tmpDir('tr-pdf-'); });
after(async () => { await eng?.close(); await site?.close(); });

const has = (bin) => { try { execFileSync('which', [bin], { stdio: 'ignore' }); return true; } catch { return false; } };
function mediaBox(file) {
  if (!has('pdfinfo')) return null;
  const out = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
  const m = out.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
  const pages = +(out.match(/Pages:\s+(\d+)/) || [])[1];
  return m ? { w: +m[1], h: +m[2], pages } : null;
}
function pdfText(file) { return has('pdftotext') ? execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }) : null; }
function toPng(file, out) { if (has('pdftoppm')) execFileSync('pdftoppm', ['-png', '-r', '60', '-f', '1', '-l', '1', '-singlefile', file, out.replace(/\.png$/, '')]); }

const POP_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>POP</title>
<style>@page{size:A4;margin:16mm} body{font:14px/1.5 system-ui,Arial,sans-serif;color:#1d2433}
h1{color:#E5121B;margin:0 0 8px} .passo{border:1px solid #d9dee8;border-radius:8px;padding:10px 12px;margin:10px 0;break-inside:avoid}
.n{display:inline-block;background:#E5121B;color:#fff;border-radius:50%;width:24px;height:24px;text-align:center;line-height:24px;font-weight:700;margin-right:8px}
.shot{height:120px;background:linear-gradient(135deg,#1f3a5f,#4a78b5);border-radius:6px;margin-top:8px}</style></head>
<body><h1>Emitir certidão negativa de débitos</h1><p>Procedimento operacional padrão — Prefeitura Municipal de Exemplo.</p>
${Array.from({ length: 8 }, (_, i) => `<div class="passo"><span class="n">${i + 1}</span>Passo ${i + 1}: ação didática em português, com acentuação (ç, ã, é).<div class="shot"></div></div>`).join('')}
</body></html>`;

test('pdf.render: HTML → A4 PDF with background colors and accents', async () => {
  const html = path.join(dir, 'pop.html');
  fs.writeFileSync(html, POP_HTML);
  const pdfPath = path.join(dir, 'saida', 'POP Certidão.pdf');
  const r = await eng.call('pdf.render', { htmlPath: html, pdfPath });
  assert.equal(r.pdfPath, pdfPath);
  assert.ok(r.bytes > 3000);
  const b = fs.readFileSync(pdfPath);
  assert.equal(b.subarray(0, 5).toString(), '%PDF-');
  const mb = mediaBox(pdfPath);
  if (mb) { assert.ok(Math.abs(mb.w - 595) < 3 && Math.abs(mb.h - 842) < 3, JSON.stringify(mb)); assert.ok(mb.pages >= 2); }
  const t = pdfText(pdfPath);
  if (t) assert.match(t, /Emitir certidão negativa de débitos/);
  if (process.env.TR_SHOTS_DIR) toPng(pdfPath, path.join(process.env.TR_SHOTS_DIR, 'pdf-render.png'));
  // landscape
  const land = path.join(dir, 'paisagem.pdf');
  await eng.call('pdf.render', { htmlPath: html.replace('pop.html', 'pop2.html'), pdfPath: land }).catch((e) => assert.equal(e.code, 'NOT_FOUND'));
  fs.writeFileSync(path.join(dir, 'pop2.html'), POP_HTML.replace('size:A4;', ''));
  await eng.call('pdf.render', { htmlPath: path.join(dir, 'pop2.html'), pdfPath: land, landscape: true });
  const lb = mediaBox(land);
  if (lb) assert.ok(lb.w > lb.h, 'landscape ' + JSON.stringify(lb));
});

test('pdf.render errors are friendly', async () => {
  await assert.rejects(eng.call('pdf.render', {}), (e) => e.code === 'BAD_ARGS' && /HTML/.test(e.message));
  await assert.rejects(eng.call('pdf.render', { htmlPath: '/nao/existe.html', pdfPath: path.join(dir, 'x.pdf') }), (e) => e.code === 'NOT_FOUND');
  const html = path.join(dir, 'ok.html');
  fs.writeFileSync(html, '<p>oi</p>');
  await assert.rejects(eng.call('pdf.render', { htmlPath: html, pdfPath: '/proc/sem-permissao/x.pdf' }), (e) => (e.code === 'PDF_ERROR' || e.code === 'INTERNAL') && !/at |Error:/.test(e.message));
});

test('page.pdf (headless session)', async () => {
  const { sessionId } = await eng.call('browser.open', { mode: 'headless' });
  await eng.call('page.goto', { sessionId, url: site.url + '/resultado.html?cnpj=12.345.678/0001-90' });
  const pdfPath = path.join(dir, 'pagina.pdf');
  const r = await eng.call('page.pdf', { sessionId, pdfPath });
  assert.ok(r.bytes > 1000);
  const t = pdfText(pdfPath);
  if (t) assert.match(t, /NADA CONSTA/);
  await assert.rejects(eng.call('page.pdf', { sessionId }), (e) => e.code === 'BAD_ARGS');
  await eng.call('browser.close', { sessionId });
});

test('page.pdf (headed session through MHTML, needs Xvfb)', { skip: !process.env.DISPLAY && !has('Xvfb') }, async () => {
  let xvfb = null; let display = process.env.DISPLAY;
  if (!display) {
    display = ':' + (90 + Math.floor(Math.random() * 9));
    xvfb = spawn('Xvfb', [display, '-screen', '0', '1366x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
    await sleep(600);
  }
  const e2 = startEngine({ env: { DISPLAY: display } });
  try {
    const { sessionId, mode } = await e2.call('browser.open', { mode: 'headed' });
    assert.equal(mode, 'headed');
    await e2.call('page.goto', { sessionId, url: site.url + '/resultado.html?cnpj=98.765.432/0001-10' });
    const pdfPath = path.join(dir, 'headed.pdf');
    const r = await e2.call('page.pdf', { sessionId, pdfPath });
    assert.ok(r.bytes > 1000);
    const t = pdfText(pdfPath);
    if (t) assert.match(t, /98\.765\.432\/0001-10/);
    if (process.env.TR_SHOTS_DIR) toPng(pdfPath, path.join(process.env.TR_SHOTS_DIR, 'pdf-headed.png'));
  } finally {
    await e2.close();
    if (xvfb) xvfb.kill();
  }
});
