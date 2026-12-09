// desk node — the REAL setup wizard with network installs (npm install of the engine dependencies).
// Opt-in, slow (downloads playwright-core and @bitwarden/cli from the npm registry):
//   node tests/desk/install.test.mjs
// Uses the system Node (>= engine "engines.node"); the portable-Node download path is only exercised when
// TR_DESK_PORTABLE=1 (then a fake PATH without node forces the nodejs.org download + SHA-256 check).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchApp, buildApp } from '../harness.mjs';

const OUT = process.env.TR_DESK_OUT || '/tmp/tr-desk';
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const portable = process.env.TR_DESK_PORTABLE === '1';
const html = buildApp(path.join(OUT, 'task-rec.html'));
const log = [];
// portable mode: hide every node from the spawned programs (PATH with only basic tools)
let engineEnv = {};
if (portable) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-bin-'));
  for (const t of ['sh', 'bash', 'curl', 'tar', 'sha256sum', 'shasum', 'uname', 'mkdir', 'rm', 'mv', 'cat', 'ls', 'gzip', 'xz']) {
    for (const d of ['/usr/bin', '/bin', '/usr/local/bin']) { const p = path.join(d, t); if (fs.existsSync(p)) { try { fs.symlinkSync(p, path.join(bin, t)); } catch { /* dup */ } break; } }
  }
  engineEnv = { PATH: bin };
}
const app = await launchApp({ html, skipInstall: false, engineLog: (d) => log.push(d), engineEnv, deskOpts: portable ? { noSystemNode: true } : {} });
const { page, home } = app;
let ok = false;
try {
  await page.evaluate(() => { window.__wz = TR.desk.setup.open(); });
  await page.getByRole('button', { name: 'Preparar este computador' }).click();
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < 15 * 60000) {
    const s = await page.evaluate(() => ({ now: document.querySelector('.dk-wz-now')?.textContent || '', done: [...document.querySelectorAll('.modal button')].some((b) => /Concluir|Tentar de novo/.test(b.textContent)) }));
    if (s.now !== last) { console.log('  …', s.now); last = s.now; }
    if (s.done) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  await page.screenshot({ path: path.join(SHOTS, 'install-01-done.png') });
  const err = await page.locator('.dk-wz-err:not([hidden])').count();
  if (err) {
    await page.getByRole('button', { name: 'Ver detalhes técnicos' }).click().catch(() => {});
    await page.screenshot({ path: path.join(SHOTS, 'install-02-error.png') });
    throw new Error('wizard error: ' + (await page.locator('.dk-wz-err').textContent()) + '\n' + (await page.locator('.dk-wz-details').textContent().catch(() => '')));
  }
  const eng = path.join(home, 'TaskREC', 'engine');
  assert.ok(fs.existsSync(path.join(eng, 'node_modules', 'playwright-core', 'package.json')), 'playwright-core installed in ~/TaskREC/engine');
  assert.ok(fs.existsSync(path.join(eng, '.taskrec-deps')), 'deps marker');
  if (portable) assert.ok(fs.existsSync(path.join(home, 'TaskREC', 'node')), 'portable node in ~/TaskREC/node');
  const check = await page.evaluate(() => TR.desk.setup.check());
  assert.ok(check.ready && check.playwright, JSON.stringify(check));
  // second run: nothing to install again
  await page.getByRole('button', { name: 'Concluir' }).click();
  const t1 = Date.now();
  await page.evaluate(() => { window.__wz = TR.desk.setup.open(); });
  await page.getByRole('button', { name: 'Preparar este computador' }).click();
  await page.getByRole('button', { name: 'Concluir' }).waitFor({ timeout: 120000 });
  console.log('  second run took', Date.now() - t1, 'ms');
  assert.ok(Date.now() - t1 < 60000, 'idempotent second run is quick');
  ok = true;
  console.log('  ok   real install' + (portable ? ' (portable Node)' : ''));
} catch (e) {
  console.log('  FAIL real install\n       ', e.message.slice(0, 3000));
  console.log(log.join('').slice(-2000));
} finally {
  await app.close();
}
process.exit(ok ? 0 : 1);
