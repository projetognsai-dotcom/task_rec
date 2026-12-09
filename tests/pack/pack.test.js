/*
 * Tests for the packaging skill (skill/empacotar-task-rec).
 *   node tests/pack/pack.test.js            (from the app folder or anywhere)
 * Builds the app to /tmp/tr-pack/task-rec.html (never dist/), packages it for the fictitious client
 * "Horizonte Contabilidade", checks the zip, the install text, the PDF (pages, text, PNG renders in
 * tests/pack/shots/) and loads the packaged app in Chromium to confirm the preset is applied.
 * Then runs the error cases (bad colour, bad logo, SVG with script, missing preset tag, secrets…).
 */
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const APP = path.resolve(__dirname, '..', '..');
const SKILL = path.join(APP, 'skill', 'empacotar-task-rec');
const PY = path.join(SKILL, 'scripts', 'empacotar.py');
const WORK = '/tmp/tr-pack/test';
const BUILT = '/tmp/tr-pack/task-rec.html';
const SHOTS = path.join(__dirname, 'shots');
const FIX = path.join(__dirname, 'fixtures');
const CLIENT = 'Horizonte Contabilidade';

let failed = 0, passed = 0;
function ok(cond, msg) { if (cond) { passed++; console.log('  ok   ' + msg); } else { failed++; console.log('  FAIL ' + msg); } }
function run(args, opts = {}) {
  const r = spawnSync('python3', [PY, ...args], { encoding: 'utf-8', ...opts });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
function unzipList(zip) {
  const py = 'import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps([[i.filename, i.flag_bits & 0x800] for i in z.infolist()]))';
  return JSON.parse(execFileSync('python3', ['-c', py, zip], { encoding: 'utf-8' }));
}
function presetOf(html) {
  const m = /<script type="application\/json" id="taskrec-preset">([\s\S]*?)<\/script>/.exec(html);
  return m ? JSON.parse(m[1]) : null;
}

(async () => {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });

  console.log('1. build the app to my own path');
  execFileSync('python3', [path.join(APP, 'build.py'), '--out', BUILT], { stdio: 'inherit' });
  const built = fs.readFileSync(BUILT, 'utf-8');
  ok(/id="taskrec-preset">\{\}<\/script>/.test(built), 'built app has an empty preset tag');

  console.log('2. package for "' + CLIENT + '"');
  const prev = path.join(WORK, 'previa');
  const r = run(['--html', BUILT, '--cliente', CLIENT, '--logo', path.join(FIX, 'logo-horizonte.png'), '--cor', '#0E3A63',
    '--saida', path.join(WORK, 'saida'), '--previa', prev, '--json']);
  if (r.code !== 0) console.log(r.out, r.err);
  ok(r.code === 0, 'empacotar.py exits 0');
  const summary = JSON.parse(r.out.trim().split('\n').pop());
  const dest = path.join(WORK, 'saida', 'Task REC - ' + CLIENT);
  const zip = path.join(dest, 'Task REC - ' + CLIENT + '.zip');
  ok(summary.zip === zip && fs.existsSync(zip), 'zip named "Task REC - <Cliente>.zip"');
  ok(fs.existsSync(path.join(dest, 'COMO INSTALAR.pdf')), 'PDF next to the zip');
  ok(fs.existsSync(path.join(dest, 'Task REC', 'task-rec.html')), 'folder "Task REC/" written');

  console.log('3. zip contents');
  const list = unzipList(zip);
  const names = list.map((x) => x[0]).sort();
  ok(JSON.stringify(names) === JSON.stringify(['Task REC/', 'Task REC/COMO INSTALAR.pdf', 'Task REC/PROMPT DE INSTALAÇÃO.txt', 'Task REC/task-rec.html']),
    'zip has exactly Task REC/{task-rec.html, COMO INSTALAR.pdf, PROMPT DE INSTALAÇÃO.txt}: ' + names.join(' | '));
  ok(list.find((x) => x[0].includes('INSTALAÇÃO'))[1] === 0x800, 'non-ASCII file name carries the UTF-8 flag');
  const ex = path.join(WORK, 'extraido');
  execFileSync('python3', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', zip, ex]);
  const html = fs.readFileSync(path.join(ex, 'Task REC', 'task-rec.html'), 'utf-8');
  const preset = presetOf(html);
  ok(preset && preset.clientName === CLIENT, 'preset.clientName');
  ok(preset && preset.accent === '#0e3a63', 'preset.accent normalised');
  ok(preset && /^data:image\/png;base64,/.test(preset.logoDataUrl), 'preset.logoDataUrl is a PNG data URL');
  ok(preset && preset.version === '1.0.0' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(preset.packagedAt), 'preset.version + packagedAt');
  ok(Object.keys(preset).sort().join() === 'accent,clientName,logoDataUrl,packagedAt,version', 'preset has exactly the 5 keys');
  ok(html.replace(/(<script type="application\/json" id="taskrec-preset">)[\s\S]*?(<\/script>)/, '$1{}$2') === built,
    'task-rec.html is byte-identical to the build except the preset');

  console.log('4. install text');
  const raw = fs.readFileSync(path.join(ex, 'Task REC', 'PROMPT DE INSTALAÇÃO.txt'));
  ok(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, 'UTF-8 BOM (Notepad shows accents)');
  const txt = raw.slice(3).toString('utf-8');
  ok(/\r\n/.test(txt) && !/[^\r]\n/.test(txt), 'CRLF line endings');
  ok(txt.includes(CLIENT) && !txt.includes('{{'), 'client name filled, no placeholders left');
  const capLine = txt.split('\r\n').find((l) => l.startsWith('{"desktop"'));
  let caps = null; try { caps = JSON.parse(capLine); } catch { /* reported below */ }
  ok(caps && JSON.stringify(caps) === JSON.stringify({ desktop: {}, db: {}, user: { scopes: ['profile'] }, sample: { images: true }, assets: { upload: 'interact' }, dictation: {}, downloads: true }),
    'capabilities line parses to the exact declaration');
  for (const s of ['task-rec.html', '"Task REC"', 'exatamente como ele está', 'Instalar como app', 'Compartilhar', 'link', 'publish_files', 'declare_capabilities', 'mesmo artefato'])
    ok(txt.includes(s), 'install text mentions ' + s);
  // PLAT-1: db writes need the Contributor level; colleagues left on "Pode ver" (Viewer) cannot save anything
  ok(/compartilhe com a organização[^\r\n]*“Pode usar”[^\r\n]*Contributor[^\r\n]*“Pode ver”/.test(txt), 'install text asks to share with "Pode usar" (Contributor), not "Pode ver"');
  ok(!/\(\d{2}\)\s?\d{4,5}-?\d{4}/.test(txt), 'no phone number invented');

  console.log('5. PDF');
  const pdf = path.join(ex, 'Task REC', 'COMO INSTALAR.pdf');
  const info = execFileSync('pdfinfo', [pdf], { encoding: 'utf-8' });
  ok(/Pages:\s+11/.test(info), '11 pages');
  ok(/595(\.\d+)? x 842|594\.96 x 841\.92/.test(info), 'A4');
  const text = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf-8' });
  for (const s of ['Como instalar', CLIENT, 'Antes de começar', 'Team ou Enterprise', 'Extrair tudo', 'Nova conversa', 'Adicionar pasta',
    'Ctrl', 'Instalar como app', 'Vamos começar', 'Se algo der errado', 'Texto de instalação', 'declare_capabilities',
    'Pode usar', 'não consegue salvar nada', 'nada fica salvo'])
    ok(text.includes(s), 'PDF text has "' + s + '"');
  ok(fs.readFileSync(pdf).equals(fs.readFileSync(path.join(dest, 'COMO INSTALAR.pdf'))), 'PDF next to zip = PDF inside zip');
  for (const f of fs.readdirSync(SHOTS)) if (/^pdf-\d+\.png$/.test(f)) fs.unlinkSync(path.join(SHOTS, f));
  execFileSync('pdftoppm', ['-r', '96', '-png', pdf, path.join(SHOTS, 'pdf')]);
  const pngs = fs.readdirSync(SHOTS).filter((f) => /^pdf-\d+\.png$/.test(f));
  ok(pngs.length === 11, 'PDF rendered to 11 PNGs in tests/pack/shots/');
  ok(fs.readdirSync(prev).filter((f) => f.endsWith('.png')).length === 11, '--previa wrote 11 page PNGs');

  console.log('6. packaged app in Chromium (no window.claude → local + demo mode)');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('file://' + path.join(ex, 'Task REC', 'task-rec.html'));
  await page.waitForTimeout(2500);
  const st = await page.evaluate(() => ({ preset: window.TR && window.TR.preset, title: document.title,
    company: document.querySelector('#su-company') ? document.querySelector('#su-company').value : null,
    setup: !!Array.from(document.querySelectorAll('h1')).find((h) => /Vamos começar/.test(h.textContent)) }));
  ok(st.title === 'Task REC', 'window title "Task REC"');
  ok(st.preset && st.preset.clientName === CLIENT, 'TR.preset read by the app');
  ok(st.setup, 'first run shows "Vamos começar"');
  ok(st.company === CLIENT, 'company field prefilled from the preset (data node uses TR.preset.clientName)');
  await page.screenshot({ path: path.join(SHOTS, 'app-setup.png') });
  const realErrors = errors.filter((e) => !/fonts\.(googleapis|gstatic)|net::ERR_/.test(e));
  ok(realErrors.length === 0, 'no console errors' + (realErrors.length ? ': ' + realErrors.slice(0, 3).join(' / ') : ''));
  await browser.close();

  console.log('7. re-run on the same folder (update) and error cases');
  ok(run(['--html', BUILT, '--cliente', CLIENT, '--saida', path.join(WORK, 'saida')]).code === 0, 're-running into the same folder works (no logo/colour)');
  const p2 = presetOf(fs.readFileSync(path.join(dest, 'Task REC', 'task-rec.html'), 'utf-8'));
  ok(p2.logoDataUrl === '' && p2.accent === '', 'optional fields empty when not given');
  fs.writeFileSync(path.join(dest, 'Task REC', 'nota.txt'), 'x');
  const r3 = run(['--html', BUILT, '--cliente', CLIENT, '--saida', path.join(WORK, 'saida')]);
  ok(r3.code === 1 && /não são do empacotador/.test(r3.err), 'refuses to wipe a folder with foreign files');
  fs.unlinkSync(path.join(dest, 'Task REC', 'nota.txt'));
  const bad = (args, re, label) => { const x = run(args); ok(x.code === 1 && re.test(x.err), label + ' → ' + x.err.trim().split('\n')[0]); };
  bad(['--html', BUILT, '--cliente', CLIENT, '--cor', 'azul', '--saida', WORK + '/e1'], /Cor inválida/, 'bad colour');
  bad(['--html', BUILT, '--cliente', '   ', '--saida', WORK + '/e2'], /nome do cliente/, 'empty client');
  bad(['--html', WORK + '/nao-existe.html', '--cliente', CLIENT, '--saida', WORK + '/e3'], /Não achei/, 'missing html');
  fs.writeFileSync(WORK + '/logo.gif', 'GIF89a');
  bad(['--html', BUILT, '--cliente', CLIENT, '--logo', WORK + '/logo.gif', '--saida', WORK + '/e4'], /PNG, JPG ou SVG/, 'logo type');
  fs.writeFileSync(WORK + '/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  bad(['--html', BUILT, '--cliente', CLIENT, '--logo', WORK + '/logo.svg', '--saida', WORK + '/e5'], /script/, 'SVG with script');
  fs.writeFileSync(WORK + '/fake.png', 'not a png');
  bad(['--html', BUILT, '--cliente', CLIENT, '--logo', WORK + '/fake.png', '--saida', WORK + '/e6'], /não é um PNG/, 'fake PNG');
  fs.writeFileSync(WORK + '/semtag.html', built.replace(/<script type="application\/json" id="taskrec-preset">\{\}<\/script>/, ''));
  bad(['--html', WORK + '/semtag.html', '--cliente', CLIENT, '--saida', WORK + '/e7'], /taskrec-preset/, 'html without preset tag');
  fs.writeFileSync(WORK + '/segredo.html', built.replace('</body>', '<!-- sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA --></body>'));
  bad(['--html', WORK + '/segredo.html', '--cliente', CLIENT, '--saida', WORK + '/e8'], /segurança/, 'html containing a secret');

  console.log('8. tricky client name (escaping + file name)');
  const tricky = 'Cartório São José & Filhos <b>Ltda</b>: "x"/y';
  const r4 = run(['--html', BUILT, '--cliente', tricky, '--saida', path.join(WORK, 'saida3'), '--json']);
  ok(r4.code === 0, 'packages a name with < > & " / :');
  const s4 = JSON.parse(r4.out.trim().split('\n').pop());
  ok(!/[<>:"|?*]/.test(path.basename(s4.zip)), 'zip file name is Windows-safe: ' + path.basename(s4.zip));
  const h4 = fs.readFileSync(path.join(s4.pasta_app, 'task-rec.html'), 'utf-8');
  ok(!h4.includes('<b>Ltda</b>') && presetOf(h4).clientName === tricky, 'preset JSON escapes "<" and round-trips the name');

  console.log('9. default --html (../../dist/task-rec.html relative to the skill), on a copy of the skill');
  const fake = path.join(WORK, 'fake-app');
  fs.cpSync(SKILL, path.join(fake, 'skill', 'empacotar-task-rec'), { recursive: true });
  const fpy = path.join(fake, 'skill', 'empacotar-task-rec', 'scripts', 'empacotar.py');
  const r5 = spawnSync('python3', [fpy, '--cliente', CLIENT, '--saida', path.join(WORK, 'saida5')], { encoding: 'utf-8' });
  ok(r5.status === 1 && /build\.py/.test(r5.stderr), 'without dist/ it asks to run build.py or pass --html');
  fs.mkdirSync(path.join(fake, 'dist'), { recursive: true });
  fs.copyFileSync(BUILT, path.join(fake, 'dist', 'task-rec.html'));
  const r6 = spawnSync('python3', [fpy, '--cliente', CLIENT, '--saida', path.join(WORK, 'saida5')], { encoding: 'utf-8' });
  ok(r6.status === 0 && r6.stdout.includes(path.join(fake, 'dist', 'task-rec.html')), 'uses dist/task-rec.html by default');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
