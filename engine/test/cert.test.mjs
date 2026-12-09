// Client certificates (e-CNPJ A1 .pfx): browser.open {clientCert:{pfxPath, passphrase|passphraseItemId,
// origin}} against a local HTTPS server that requires a client certificate. Certificates are generated
// with openssl (test skipped when openssl is missing).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startEngine, tmpDir } from './helpers.mjs';

const PASS = 'Cert-A1-senha-2026';
const hasOpenssl = (() => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
let dir, server, origin, eng;

function ssl(...args) { execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' }); }

before(async () => {
  if (!hasOpenssl) return;
  dir = tmpDir('tr-cert-');
  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=AC Teste Task REC');
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost');
  fs.writeFileSync(path.join(dir, 'srv.ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  ssl('x509', '-req', '-in', 'srv.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv.crt', '-days', '2', '-extfile', 'srv.ext');
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'cli.key', '-out', 'cli.csr', '-subj', '/CN=EMPRESA EXEMPLO LTDA:12345678000190');
  ssl('x509', '-req', '-in', 'cli.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'cli.crt', '-days', '2');
  ssl('pkcs12', '-export', '-out', 'ecnpj.pfx', '-inkey', 'cli.key', '-in', 'cli.crt', '-passout', 'pass:' + PASS);
  server = https.createServer({ key: fs.readFileSync(path.join(dir, 'srv.key')), cert: fs.readFileSync(path.join(dir, 'srv.crt')), ca: fs.readFileSync(path.join(dir, 'ca.crt')), requestCert: true, rejectUnauthorized: false }, (req, res) => {
    const c = req.socket.getPeerCertificate();
    res.writeHead(req.socket.authorized ? 200 : 403, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.socket.authorized
      ? `<!doctype html><title>NFS-e</title><h1>Emissor de NFS-e</h1><p id="ok">Certificado aceito: ${c.subject.CN}</p>`
      : '<!doctype html><title>NFS-e</title><h1>Emissor de NFS-e</h1><p>Certificado digital não encontrado. Selecione o certificado e tente novamente.</p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `https://127.0.0.1:${server.address().port}`;
  eng = startEngine();
});
after(async () => { await eng?.close(); server?.close(); });

async function openAndRead(clientCert) {
  const { sessionId } = await eng.call('browser.open', { mode: 'headless', ignoreHTTPSErrors: true, ...(clientCert ? { clientCert } : {}) });
  try {
    await eng.call('page.goto', { sessionId, url: origin + '/' }).catch((e) => ({ error: e }));
    const snap = await eng.call('page.snapshot', { sessionId });
    const need = await eng.call('page.need', { sessionId });
    return { text: snap.text, need };
  } finally { await eng.call('browser.close', { sessionId }); }
}

test('without certificate: the site refuses and page.need says "cert"', { skip: !hasOpenssl }, async () => {
  const r = await openAndRead(null);
  assert.match(r.text, /Certificado digital não encontrado/);
  assert.equal(r.need.need.kind, 'cert');
});

test('with the .pfx and its password the site accepts the certificate', { skip: !hasOpenssl }, async () => {
  const r = await openAndRead({ pfxPath: path.join(dir, 'ecnpj.pfx'), passphrase: PASS, origin });
  assert.match(r.text, /Certificado aceito: EMPRESA EXEMPLO LTDA:12345678000190/);
  assert.equal(r.need.need, null);
});

test('certificate password from the vault (passphraseItemId)', { skip: !hasOpenssl }, async () => {
  await eng.call('vault.login', { email: 'admin@contabilidade.exemplo', password: 'Mestra-de-teste-123' });
  const { id } = await eng.call('vault.createItem', { orgId: 'org-1', collectionIds: ['col-1'], name: 'Certificado e-CNPJ', password: PASS });
  const r = await openAndRead({ pfxPath: path.join(dir, 'ecnpj.pfx'), passphraseItemId: id, origin: origin + '/qualquer/caminho' });
  assert.match(r.text, /Certificado aceito/);
});

test('wrong password, missing file, missing origin → friendly errors; passphrase never logged', { skip: !hasOpenssl }, async () => {
  await assert.rejects(eng.call('browser.open', { mode: 'headless', ignoreHTTPSErrors: true, clientCert: { pfxPath: path.join(dir, 'ecnpj.pfx'), passphrase: 'senha-errada-cert', origin } }),
    (e) => e.code === 'CERT_ERROR' && e.error.reason === 'open' && /senha do certificado/.test(e.message));
  assert.equal((await eng.call('engine.sessions')).length, 0, 'no half-open session left behind');
  await assert.rejects(eng.call('browser.open', { mode: 'headless', clientCert: { pfxPath: path.join(dir, 'nao-existe.pfx'), passphrase: PASS, origin } }), (e) => e.code === 'CERT_ERROR' && e.error.reason === 'file' && /arquivo do certificado/.test(e.message));
  await assert.rejects(eng.call('browser.open', { mode: 'headless', clientCert: { pfxPath: path.join(dir, 'ecnpj.pfx'), passphrase: PASS } }), (e) => e.code === 'BAD_ARGS');
  const all = eng.allOutput();
  assert.ok(!all.includes(PASS) && !all.includes('senha-errada-cert'));
});
