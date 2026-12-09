// media node — shared test helpers: build, synthetic screenshots from tests/fixtures/site, a fake task,
// a scripted `sample` mock for kinds 'pop.text' and 'video.script'.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.resolve(HERE, '..', '..');
export const OUT = process.env.TR_MEDIA_OUT || '/tmp/tr-media';
export const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

export function loadPlaywright() {
  try { return require('playwright'); } catch { /* fall through */ }
  for (const r of ['/opt/node-tools/node_modules', process.env.NODE_PATH].filter(Boolean)) {
    try { return createRequire(path.join(r, 'noop.js'))('playwright'); } catch { /* next */ }
  }
  throw new Error('playwright not found');
}

export function build(out = path.join(OUT, 'task-rec.html')) {
  execFileSync('python3', [path.join(APP, 'build.py'), '--out', out], { stdio: 'pipe' });
  return out;
}

const results = [];
export async function step(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name, `(${Date.now() - t0} ms)`); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', String(e.stack || e.message).split('\n').slice(0, 5).join('\n        ')); }
}
export function summary() {
  const fail = results.filter((r) => r[0] !== 'ok');
  console.log(`\n${results.length - fail.length}/${results.length} ok`);
  return fail.length ? 1 : 0;
}

/** Screenshots (1280×800, DPR 1) of the fake prefeitura site with the element boxes of each step. */
export async function makeShots(browser, siteUrl) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const shot = async (sel) => {
    let box = null;
    if (sel) { const b = await page.locator(sel).first().boundingBox(); box = { x: b.x, y: b.y, w: b.width, h: b.height, vw: 1280, vh: 800 }; }
    const png = await page.screenshot();
    return { b64: png.toString('base64'), box, url: page.url() };
  };
  const out = {};
  await page.goto(siteUrl + '/index.html');
  out.home = await shot(null);
  out.entrar = await shot('a.entrar');
  out.certidoes = await shot('a.card:has-text("Certidões")');
  await page.goto(siteUrl + '/login.html');
  out.senha = await shot('#senha');
  await page.goto(siteUrl + '/certidoes.html');
  out.cnd = await shot('.lista a:has-text("negativa")');
  await page.goto(siteUrl + '/certidao-negativa.html');
  out.cnpj = await shot('#cnpj');
  out.robo = await shot('#captcha');
  out.emitir = await shot('button.btn');
  await ctx.close();
  return out;
}

/** Uploads the screenshots inside the app and returns a task object (not saved). */
export async function makeTask(page, shots, { id = 'tmedia1', areaId = 'amedia1', subset = null } = {}) {
  const ids = await page.evaluate(async (all) => {
    await TR.store.ready;
    const res = {};
    for (const [k, v] of Object.entries(all)) {
      const bin = atob(v.b64); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      res[k] = (await TR.store.uploadAsset(new Blob([a], { type: 'image/png' }), k + '.png')).id;
    }
    return res;
  }, shots);
  const S = (k, o) => ({ id: 's-' + k, url: shots[k].url, shotAssetId: ids[k], box: shots[k].box, ...o });
  let steps = [
    S('home', { action: 'goto', desc: 'Abra o Portal do Contribuinte da prefeitura' }),
    S('entrar', { action: 'click', target: { role: 'link', name: 'Entrar' }, desc: 'Clique em “Entrar”' }),
    S('senha', { action: 'fillSecret', target: { role: 'textbox', label: 'Senha', type: 'password' }, secret: { itemId: 'vi1', field: 'password' }, value: 'segredo123', desc: 'Digite a senha' }),
    S('certidoes', { action: 'click', target: { role: 'link', name: 'Certidões' }, desc: 'Clique em “Certidões”' }),
    S('cnd', { action: 'click', target: { role: 'link', name: 'Certidão negativa de débitos' }, desc: 'Clique em “Certidão negativa de débitos”' }),
    S('cnpj', { action: 'fill', target: { role: 'textbox', label: 'CNPJ' }, value: '{{cnpj}}', desc: 'Digite o CNPJ do cliente no campo “CNPJ”' }),
    S('robo', { action: 'human', human: { kind: 'captcha', message: 'Marque “Não sou um robô” e resolva o desafio, se aparecer.' }, desc: 'Marque “Não sou um robô”' }),
    S('emitir', { action: 'download', target: { role: 'button', name: 'Emitir certidão' }, desc: 'Clique em “Emitir certidão” para baixar o PDF' }),
  ];
  if (subset) steps = steps.filter((s) => subset.includes(s.id.slice(2)));
  return {
    id, areaId, title: 'Emitir certidão negativa na prefeitura', status: 'ready', version: 1,
    objective: 'Emitir a Certidão Negativa de Débitos (CND) municipal de cada cliente e salvar o PDF na pasta do cliente.',
    desc2: 'Entra no portal da prefeitura, emite a CND pelo CNPJ e salva o PDF na pasta do cliente.',
    descFull: 'Entra no Portal do Contribuinte, abre Certidões, emite a certidão negativa de débitos pelo CNPJ do cliente e salva o PDF.',
    method: 'gravar', startUrl: shots.home.url,
    steps, vars: [{ name: 'cnpj', label: 'CNPJ do cliente', example: '12.345.678/0001-90', kind: 'cnpj' }],
    access: { kind: 'login', vaultItemId: 'vi1' },
    destFolder: { path: '~/Documents/Certidões', label: 'Documentos › Certidões', kind: 'local' },
    fileNamePattern: 'Certidão {{cnpj}} {{data}}.pdf',
    templates: [{ name: 'Controle de CND.xlsx', summary: 'Lista de clientes ativos com CNPJ e data da última certidão.' }],
    pop: { status: 'none' }, video: { status: 'none' }, createdAt: Date.now(), updatedAt: Date.now(),
  };
}

/** Scripted answers for TR.ai (window.__TR_SAMPLE_MOCK__). Records what it received in window.__mediaMockLog. */
export const SAMPLE_MOCK = `
window.__mediaMockLog = [];
window.__TR_SAMPLE_MOCK__ = async (input, opts) => {
  const text = typeof input === 'string' ? input : input.map((m) => m.content).join('\\n');
  window.__mediaMockLog.push({ kind: opts.kind, images: (opts.images || []).length, model: opts.model, effort: opts.effort, len: text.length, hasSecret: /segredo123/.test(text) });
  await new Promise((r) => setTimeout(r, 120));
  if (opts.kind === 'pop.text') {
    const n = (text.match(/"n": \\d+/g) || []).length;
    const passos = [];
    for (let i = 1; i <= n; i++) passos.push({ n: i, titulo: i === 4 ? 'Clique em “Certidões”' : 'Passo escrito pelo Claude ' + i, instrucao: i === 4 ? 'No quadro “Serviços mais procurados”, clique no cartão “Certidões” (destacado em vermelho).' : 'Instrução clara e curta para o passo ' + i + '.', resultado: i === 4 ? 'Abre a lista de certidões disponíveis.' : 'A próxima tela aparece.', atencao: i === 4 ? 'Se o portal estiver fora do ar, tente de novo em 15 minutos.' : '' });
    return { objetivo: 'Emitir mensalmente a Certidão Negativa de Débitos (CND) municipal de cada cliente e arquivar o PDF na pasta do cliente.',
      aplicacao: 'Departamento Contábil. Clientes ativos da planilha Controle de CND.xlsx.',
      responsaveis: { executa: 'Task REC (automático)', acompanha: 'Mariana Souza', aprova: '' },
      definicoes: [{ termo: 'CND', significado: 'Certidão Negativa de Débitos: documento que mostra que a empresa não deve tributos à prefeitura.' }, { termo: 'CNPJ', significado: 'Número de cadastro da empresa na Receita Federal.' }],
      materiais: ['Acesso ao Portal do Contribuinte', 'Senha do portal guardada no cofre', 'Planilha Controle de CND.xlsx'],
      passos, resultado: 'O PDF da certidão fica salvo na pasta do cliente.', registros: 'Cada execução fica registrada no Task REC.',
      atencao: ['Se aparecer “Não sou um robô”, o Task REC chama você.', 'Se o site mudar, avise quem gravou a tarefa.'] };
  }
  if (opts.kind === 'video.script') {
    const n = (text.match(/"passo": \\d+/g) || []).length;
    const cams = ['aproximar', 'deslizar', 'diagonal', 'afastar'];
    const cenas = [];
    for (let i = 1; i <= n; i++) cenas.push({ passo: i, legenda: i === 2 ? 'Digite o CNPJ do cliente' : 'Cena ' + i + ' do roteiro', rotulo: ['Certidões', 'CNPJ', 'Emitir', 'Senha', 'Site', 'Lista', 'Robô', 'PDF'][i - 1] || 'Passo', camera: cams[i % 4], zoom: 2, segundos: 5 });
    return { titulo: 'Emitir certidão negativa', subtitulo: 'Portal do Contribuinte · Prefeitura', cenas };
  }
  return { text: 'ok', truncated: false };
};`;
