// Unit tests: Windows-safe file names, {{var}} substitution and built-ins, step descriptions, and the
// browser choice order (TR_BROWSER_PATH → msedge → chrome → bundled chromium).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeFileName, uniquePath, subst, varsIn, hasVar, builtinVars, describeStep, ensureDir } from '../lib/util.mjs';
import { startEngine, tmpDir } from './helpers.mjs';

test('sanitizeFileName: Windows-safe names', () => {
  assert.equal(sanitizeFileName('Certidão 12.345.678/0001-90 04-12-2026.pdf'), 'Certidão 12.345.678-0001-90 04-12-2026.pdf');
  assert.equal(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j.pdf'), 'a-b-c-d-e-f-g-h-i-j.pdf');
  assert.equal(sanitizeFileName('  nome com   espaços.  '), 'nome com espaços');
  assert.equal(sanitizeFileName('CON'), '_CON');
  assert.equal(sanitizeFileName('lpt1.txt'), '_lpt1.txt');
  assert.equal(sanitizeFileName('linha\u0000\u0007nova.pdf'), 'linhanova.pdf');
  assert.equal(sanitizeFileName(''), 'arquivo');
  assert.equal(sanitizeFileName('...'), 'arquivo');
  const long = sanitizeFileName('x'.repeat(300) + '.pdf');
  assert.ok(long.length <= 180 && long.endsWith('.pdf'));
});

test('uniquePath never overwrites; ensureDir creates nested folders', () => {
  const d = tmpDir('tr-unit-');
  const nested = ensureDir(path.join(d, 'a', 'b', 'c'));
  assert.ok(fs.statSync(nested).isDirectory());
  const p1 = uniquePath(nested, 'Relatório.pdf');
  fs.writeFileSync(p1, 'x');
  const p2 = uniquePath(nested, 'Relatório.pdf');
  assert.equal(path.basename(p2), 'Relatório (2).pdf');
  fs.writeFileSync(p2, 'x');
  assert.equal(path.basename(uniquePath(nested, 'Relatório.pdf')), 'Relatório (3).pdf');
  assert.throws(() => ensureDir(path.join(p1, 'sub')));
});

test('{{var}} substitution with built-ins', () => {
  const b = builtinVars(new Date(2026, 0, 15, 9, 5));
  assert.equal(b.data, '15-01-2026');
  assert.equal(b.dataBR, '15/01/2026');
  assert.equal(b.dataISO, '2026-01-15');
  assert.equal(b.hora, '09-05');
  assert.equal(b.competencia, '12/2025', 'previous month');
  assert.equal(subst('CNPJ {{cnpj}} - {{ CNPJ }} - {{nao_existe}}', { cnpj: '1' }), 'CNPJ 1 - 1 - {{nao_existe}}');
  assert.match(subst('Certidão {{data}}', {}), /^Certidão \d\d-\d\d-\d{4}$/);
  assert.deepEqual(varsIn('{{a}} x {{ inscrição }} {{a}}'), ['a', 'inscrição', 'a']);
  assert.equal(hasVar({}, 'data'), true);
  assert.equal(hasVar({ Cliente: 'x' }, 'cliente'), true);
  assert.equal(hasVar({}, 'cliente'), false);
});

test('describeStep: didactic pt-BR imperatives', () => {
  assert.equal(describeStep({ action: 'click', target: { role: 'button', name: 'Emitir certidão' } }), 'Clique em “Emitir certidão”');
  assert.equal(describeStep({ action: 'fill', target: { label: 'CNPJ' }, value: '{{cnpj}}' }), 'Digite “{{cnpj}}” no campo “CNPJ”');
  assert.equal(describeStep({ action: 'select', target: { label: 'Finalidade' }, value: { label: 'Licitação' } }), 'Escolha “Licitação” em “Finalidade”');
  assert.match(describeStep({ action: 'fillSecret', target: { label: 'Senha' } }), /senha/);
  assert.match(describeStep({ action: 'goto', url: 'https://www.exemplo.gov.br/servicos' }), /^Abra o endereço/);
  assert.match(describeStep({ action: 'download', target: { name: 'Baixar' } }), /baixar o arquivo/);
});

const CHROMIUM = ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'].find((p) => fs.existsSync(p));

test('browser choice: TR_BROWSER_PATH first; explicit chromium channel; missing custom path falls back', async () => {
  if (CHROMIUM) {
    const e = startEngine({ env: { TR_BROWSER_PATH: CHROMIUM } });
    try {
      const h = await e.call('hello');
      assert.equal(h.browsers[0], 'custom');
      const o = await e.call('browser.open', { mode: 'headless' });
      assert.equal(o.browser, 'custom');
    } finally { await e.close(); }
  }
  const e2 = startEngine({ env: { TR_BROWSER_PATH: '/nao/existe/chrome' } });
  try {
    const h = await e2.call('hello');
    assert.ok(!h.browsers.includes('custom'));
    const o = await e2.call('browser.open', { mode: 'headless' });
    assert.equal(o.browser, h.browsers[0], 'first available browser in preference order');
    const c = await e2.call('browser.open', { mode: 'headless', channel: 'chromium' });
    assert.equal(c.browser, h.browsers.includes('chromium') ? 'chromium' : h.browsers[0]);
  } finally { await e2.close(); }
});
