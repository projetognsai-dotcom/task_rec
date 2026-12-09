// Task REC engine — small helpers: paths, file names (Windows-safe), {{var}} substitution, step texts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Addresses the engine may open in the site browser: web pages (http/https) and the empty page (about:blank).
 *  Never local files (file:), inline documents (data:), scripts (javascript:) or browser pages (chrome:, edge:, about:…),
 *  whatever the caller sends (a page's text could try to steer Claude there). */
export function isWebUrl(url) {
  const u = String(url ?? '').trim();
  if (/^about:blank$/i.test(u)) return true;
  if (!/^https?:\/\//i.test(u)) return false;
  try { const p = new URL(u); return p.protocol === 'http:' || p.protocol === 'https:'; } catch { return false; }
}

/** Folder where Task REC keeps its local files (~/TaskREC unless TR_HOME is set). */
export function trHome() {
  return process.env.TR_HOME || path.join(os.homedir(), 'TaskREC');
}

/** mkdir -p, one level at a time (Node's recursive mkdir can spin forever on some special folders). */
export function ensureDir(dir) {
  const abs = path.resolve(String(dir));
  const missing = [];
  let cur = abs;
  for (let i = 0; i < 64; i++) {
    let st = null;
    try { st = fs.statSync(cur); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (st) { if (!st.isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' }); break; }
    missing.unshift(cur);
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  for (const d of missing) { try { fs.mkdirSync(d); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
  return abs;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/**
 * Makes a file name valid on Windows, macOS and Linux: removes <>:"/\|?* and control characters
 * (a CNPJ "12.345.678/0001-90" becomes "12.345.678-0001-90"), trims trailing dots/spaces, avoids
 * reserved device names and keeps the name under 180 characters (extension preserved).
 */
export function sanitizeFileName(name, fallback = 'arquivo') {
  let s = String(name ?? '').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!s || /^[.\-\s]+$/.test(s)) s = fallback;
  if (RESERVED.test(s)) s = '_' + s;
  if (s.length > 180) {
    const ext = path.extname(s).slice(0, 12);
    s = s.slice(0, 180 - ext.length).trim() + ext;
  }
  return s;
}

/** "dir/Nome.pdf" → "dir/Nome (2).pdf" when the file already exists. */
export function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let n = 2; fs.existsSync(p) && n < 1000; n++) p = path.join(dir, `${base} (${n})${ext}`);
  return p;
}

const pad = (n) => String(n).padStart(2, '0');
/** Values every script can use without declaring them. */
export function builtinVars(d = new Date()) {
  const dd = pad(d.getDate()), mm = pad(d.getMonth() + 1), yyyy = String(d.getFullYear());
  const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  return {
    data: `${dd}-${mm}-${yyyy}`, // safe for file names
    dataBR: `${dd}/${mm}/${yyyy}`,
    hoje: `${dd}/${mm}/${yyyy}`,
    dataISO: `${yyyy}-${mm}-${dd}`,
    hora: `${pad(d.getHours())}-${pad(d.getMinutes())}`,
    dia: dd, mes: mm, ano: yyyy,
    mesAno: `${mm}-${yyyy}`,
    competencia: `${pad(prev.getMonth() + 1)}/${prev.getFullYear()}`,
  };
}

const VAR_RE = /\{\{\s*([\p{L}\p{N}_.\-]+)\s*\}\}/gu;
export function varsIn(str) {
  const found = [];
  if (typeof str !== 'string') return found;
  for (const m of str.matchAll(VAR_RE)) found.push(m[1]);
  return found;
}
function lookup(vars, name) {
  if (vars && Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
  if (vars) {
    const low = name.toLowerCase();
    for (const k of Object.keys(vars)) if (k.toLowerCase() === low) return vars[k];
  }
  return undefined;
}
/** Replaces {{name}} by vars[name] (or a built-in such as {{data}}); unknown names are left as they are. */
export function subst(str, vars) {
  if (typeof str !== 'string') return str;
  const b = builtinVars();
  return str.replace(VAR_RE, (all, name) => {
    let v = lookup(vars, name);
    if (v === undefined) v = lookup(b, name);
    return v === undefined || v === null ? all : String(v);
  });
}
export function hasVar(vars, name) {
  return lookup(vars, name) !== undefined || lookup(builtinVars(), name) !== undefined;
}

const KEY_PT = { Enter: 'Enter', Escape: 'Esc', Tab: 'Tab', Backspace: 'Apagar', Delete: 'Delete', ArrowDown: 'seta para baixo', ArrowUp: 'seta para cima', ArrowLeft: 'seta para a esquerda', ArrowRight: 'seta para a direita', Space: 'Espaço', ' ': 'Espaço' };
const q = (s) => `“${String(s).replace(/\s+/g, ' ').trim().slice(0, 70)}”`;
/** What to call the target in a step's text. short: first line of a card-like link/button whose full accessible
 *  name (title + description) stays in name for finding it. */
export function targetLabel(t) {
  if (!t) return '';
  return (typeof t.short === 'string' && t.short) || t.name || t.label || t.text || t.placeholder || '';
}
/** Default pt-BR imperative description of a step (Claude refines it later). */
export function describeStep(step) {
  const t = step.target || {};
  const what = targetLabel(t);
  const field = t.label || t.name || t.placeholder || '';
  const v = step.value;
  switch (step.action) {
    case 'goto': {
      let u = step.url || v || '';
      try { const x = new URL(u); u = x.host + (x.pathname !== '/' ? x.pathname : ''); } catch { /* keep */ }
      return `Abra o endereço ${u}`;
    }
    case 'click': return what ? `Clique em ${q(what)}` : 'Clique no ponto indicado';
    case 'download': return what ? `Clique em ${q(what)} para baixar o arquivo` : 'Baixe o arquivo';
    case 'fill': return field ? `Digite ${v ? q(v) + ' ' : ''}no campo ${q(field)}` : `Digite ${v ? q(v) : 'o texto'}`;
    case 'fillSecret': {
      const f = (step.secret && step.secret.field) || step.secretField || 'password';
      const label = f === 'username' ? 'o usuário' : f === 'totp' ? 'o código do autenticador' : 'a senha';
      return `Digite ${label}${field ? ' no campo ' + q(field) : ''} (vem do cofre)`;
    }
    case 'select': return `Escolha ${q(v && typeof v === 'object' ? (v.label || v.value) : v)}${field ? ' em ' + q(field) : ''}`;
    case 'check': return `${v === false || v === 'false' ? 'Desmarque' : 'Marque'} ${q(what || 'a opção')}`;
    case 'press': return `Aperte a tecla ${KEY_PT[v] || v}`;
    case 'wait': return 'Espere a página carregar';
    case 'scroll': return 'Role a página';
    case 'upload': return `Envie o arquivo${field ? ' no campo ' + q(field) : ''}`;
    case 'human': {
      const k = step.human && step.human.kind;
      if (k === 'captcha') return `Marque ${q(what || 'Não sou um robô')} (você resolve na hora)`;
      if (k === 'code') return 'Digite o código de verificação que o site enviar (você recebe na hora)';
      if (k === 'cert') return 'Escolha o certificado digital (ou digite o PIN do token)';
      if (k === 'login') return 'Digite a senha na hora';
      return (step.human && step.human.message) || 'Faça este passo na tela';
    }
    case 'checkpoint': return v ? `Confira se aparece ${q(v)}` : 'Confira a tela';
    default: return step.action || 'Passo';
  }
}

/** Short past-tense text for the recorder toast ("clicou em “Certidões”"). */
export function toastText(step) {
  const what = targetLabel(step.target);
  switch (step.action) {
    case 'goto': return 'abriu o endereço';
    case 'click': return what ? `clicou em ${q(what)}` : 'clicou';
    case 'download': return 'baixou o arquivo';
    case 'fill': return `preencheu ${q(step.target?.label || what || 'o campo')}`;
    case 'fillSecret': return 'senha (vem do cofre, não foi gravada)';
    case 'select': return `escolheu ${q(step.value?.label || step.value?.value || step.value || '')}`;
    case 'check': return step.value === false ? `desmarcou ${q(what)}` : `marcou ${q(what)}`;
    case 'press': return `apertou ${KEY_PT[step.value] || step.value}`;
    case 'human': return step.human?.kind === 'captcha' ? 'verificação humana (você resolve na hora)' : 'passo feito por você';
    default: return step.action;
  }
}

/** Copy of a step without heavy/binary fields (for run.help and logs). */
export function lightStep(step) {
  if (!step || typeof step !== 'object') return step;
  const { shot, ...rest } = step;
  return rest;
}

export function findInPath(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) for (const n of names) {
    const p = path.join(d, n);
    try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return null;
}
