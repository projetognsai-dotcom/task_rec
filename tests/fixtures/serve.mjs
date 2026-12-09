// Static HTTP server for the Task REC test fixtures (fake Prefeitura portal + ERP Web Exemplo).
//   node tests/fixtures/serve.mjs [port]        → serves tests/fixtures/site on http://127.0.0.1:<port>
//   import { start } from './serve.mjs'; const srv = await start({ port: 0 }); srv.url; await srv.close();
// Extra routes: POST /api/login (fake login, never stores the password), GET /baixar/certidao.pdf?cnpj=…
// (attachment), GET /visualizar/certidao.pdf (inline PDF), GET /__state (what the site saw), ?delay=ms.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE_DIR = path.join(HERE, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8' };

/** Builds a tiny valid one-page PDF with the given ASCII lines. */
export function makePdf(lines) {
  const esc = (s) => String(s).replace(/[^\x20-\x7e]/g, '?').replace(/([()\\])/g, '\\$1');
  const content = ['BT', '/F1 18 Tf', '72 770 Td', ...lines.flatMap((l, i) => [i ? '0 -28 Td' : '', `(${esc(l)}) Tj`]).filter(Boolean), 'ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function readBody(req) {
  return new Promise((resolve) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e6) req.destroy(); }); req.on('end', () => resolve(b)); });
}

/**
 * @param {{port?:number, host?:string, root?:string, login?:{user:string, pass:string}}} o
 * @returns {Promise<{url:string, port:number, state:object, close:()=>Promise<void>}>}
 */
export async function start(o = {}) {
  const root = o.root || SITE_DIR;
  const login = o.login || { user: process.env.FIXTURE_USER || 'contador', pass: process.env.FIXTURE_PASS || 'Prefeitura#2026' };
  const state = { logins: [], downloads: [], requests: 0 };
  const server = http.createServer(async (req, res) => {
    state.requests++;
    const u = new URL(req.url, 'http://x');
    const delay = Math.min(+u.searchParams.get('delay') || 0, 20000);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    try {
      if (req.method === 'POST' && u.pathname === '/api/login') {
        const p = new URLSearchParams(await readBody(req));
        const ok = p.get('usuario') === login.user && p.get('senha') === login.pass;
        state.logins.push({ user: p.get('usuario'), ok, at: Date.now() }); // the password is never stored
        res.writeHead(302, ok ? { Location: '/painel.html', 'Set-Cookie': 'sess=ok; Path=/; HttpOnly' } : { Location: '/login.html?erro=1' });
        return res.end();
      }
      if (u.pathname === '/__state') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(state)); }
      if (u.pathname === '/baixar/certidao.pdf' || u.pathname === '/visualizar/certidao.pdf') {
        const cnpj = u.searchParams.get('cnpj') || '00.000.000/0000-00';
        state.downloads.push({ cnpj, at: Date.now() });
        const pdf = makePdf(['PREFEITURA MUNICIPAL DE EXEMPLO', 'CERTIDAO NEGATIVA DE DEBITOS', `CNPJ: ${cnpj}`, 'Situacao: NADA CONSTA']);
        const h = { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length };
        if (u.pathname.startsWith('/baixar/')) h['Content-Disposition'] = 'attachment; filename="certidao-negativa.pdf"';
        res.writeHead(200, h);
        return res.end(pdf);
      }
      let p = decodeURIComponent(u.pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.normalize(path.join(root, p));
      if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><meta charset="utf-8"><title>Não encontrada</title><h1>Página não encontrada</h1>');
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      res.writeHead(500); res.end('erro');
    }
  });
  await new Promise((r) => server.listen(o.port || 0, o.host || '127.0.0.1', r));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    state,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = parseInt(process.argv[2] || '8080', 10);
  start({ port }).then((s) => console.log(`Fixtures em ${s.url}  (Ctrl+C para parar)`));
}
