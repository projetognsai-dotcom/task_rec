/* Task REC — Executar dialog, view 'run' (Execução) and runs history (owner: run). SPEC §7, mockups tela-16/17.
 * Contract: docs/CONTRACTS.md §9. Report: docs/reports/run.md.
 *
 * TR.run.openExecute(taskId, {mode}) → dialog "Executar tarefa": "Para um cliente" (form from task.vars, light checks
 *   for CNPJ/CPF/datas/números) or "Para vários clientes" (.xlsx/.xls/.csv; SheetJS loaded lazily from cdnjs; CSV with
 *   ; or ,), automatic column → variable matching (adjustable), preview with checkboxes, destination folder + change.
 * view 'run' {taskId, token}: live view on top, queue (aguardando / executando / precisa de você / concluída / erro),
 *   "3 de 12", Pausar / Parar, the person's turn highlighted with "Resolver" + "Já resolvi", summary, "Abrir pasta",
 *   "Tentar de novo os que deram erro", "Salvar a correção na tarefa?" (TR.data.tasks.change), TR.data.runs.add,
 *   desktop notification at the end of a batch.
 * TR.run.history(taskId) → modal with past runs. TR.run.start({task, mode, rows, dest}) → goes to the view (no dialog).
 * Helpers: TR.run.validate(kind, value, {optional}) → {ok, value, error, warn} ; TR.run.kindOf(v) ;
 *   TR.run.parseCSV(text) ; TR.run.readSheet(File) ; TR.run.matchColumns(vars, header, rows) ; TR.run.current()
 *   TR.run.loadXlsx() → SheetJS (the copy in the page, or cdnjs pinned by SRI) ; TR.run.safeParse(fn) → fn() with any
 *   change to the shared prototypes undone (throws {code:'READ'} when the file tried) ; TR.run.demoRuns(taskId)
 */
(() => {
  'use strict';
  const TR = (window.TR = window.TR || {});
  const run = (TR.run = TR.run || {});
  const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  // Subresource integrity of that exact file: if the CDN copy ever changes, the browser refuses to run it.
  const XLSX_SRI = 'sha512-r22gChDnGvBylk90+2e/ycr3RVrDi8DIOkIGNhJlKfuyQM4tIRAI062MaV8sfjQKYVGjOBaZBOA87z+IhZE9DA==';
  const MAX_OPEN = 3; // browser sessions alive at once in a batch (1 running + people's turns waiting)
  const el = (...a) => TR.el(...a);
  const icon = (n) => (TR.ui?.icon ? TR.ui.icon(n) : TR.raw(''));
  const toast = (t, o) => { try { TR.ui?.toast?.(t, o); } catch { /* ui missing */ } };
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const p2 = (n) => String(n).padStart(2, '0');
  const fmtDur = (ms) => {
    const s = Math.max(1, Math.round((ms || 0) / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60), r = s % 60;
    if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
    return `${Math.floor(m / 60)} h ${m % 60} min`;
  };
  const showPath = (p) => String(p || '').replace(/\{\{\s*([^}]+?)\s*\}\}/g, '<$1>');
  const deskOk = () => !!(TR.desk && (TR.desk.available || TR.desk.demo));
  /** Simulated runs (demo mode), kept only in this window: taskId → [run] (newest first). */
  const demoRuns = new Map();
  run.demoRuns = (taskId) => (demoRuns.get(taskId) || []).map((r) => ({ ...r }));

  /* ================================================================== light validation */
  const HINT = {
    cnpj: 'Pode digitar com ou sem pontuação.',
    cpf: 'Pode digitar com ou sem pontuação.',
    date: 'Dia/mês/ano, por exemplo 31/01/2027.',
    number: 'Só números, por exemplo 1.250,00.',
    text: '',
  };
  run.kindOf = (v) => {
    const k = v?.kind;
    if (['cnpj', 'cpf', 'date', 'number', 'text'].includes(k)) return k;
    const n = norm(`${v?.name || ''} ${v?.label || ''}`);
    if (/cnpj/.test(n)) return 'cnpj';
    if (/cpf/.test(n)) return 'cpf';
    if (/^data|vencimento|nascimento/.test(n)) return 'date';
    return 'text';
  };
  const dvCnpj = (s) => {
    const val = (c) => c.charCodeAt(0) - 48;
    const calc = (len) => {
      const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
      let sum = 0; for (let i = 0; i < len; i++) sum += val(s[i]) * w[i];
      const r = sum % 11; return r < 2 ? 0 : 11 - r;
    };
    return calc(12) === +s[12] && calc(13) === +s[13] && !/^(\d)\1{13}$/.test(s);
  };
  const dvCpf = (d) => {
    if (/^(\d)\1{10}$/.test(d)) return false;
    const calc = (len) => { let sum = 0; for (let i = 0; i < len; i++) sum += +d[i] * (len + 1 - i); const r = (sum * 10) % 11; return r === 10 ? 0 : r; };
    return calc(9) === +d[9] && calc(10) === +d[10];
  };
  const excelDate = (n) => { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 864e5); return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`; };
  /** {ok, value (normalised), error (blocks), warn (asks to check)}. */
  run.validate = (kind, raw, { optional = false } = {}) => {
    const s0 = String(raw ?? '').trim();
    if (!s0) return optional ? { ok: true, value: '' } : { ok: false, value: '', error: 'Preencha este campo.' };
    if (kind === 'cnpj') {
      let s = s0.toUpperCase().replace(/[.\-/\s]/g, '');
      if (/^\d{12,13}$/.test(s)) s = s.padStart(14, '0'); // Excel drops leading zeros
      if (!/^[A-Z0-9]{12}\d{2}$/.test(s)) return { ok: false, value: s0, error: 'O CNPJ tem 14 caracteres, por exemplo 12.345.678/0001-90.' };
      const value = `${s.slice(0, 2)}.${s.slice(2, 5)}.${s.slice(5, 8)}/${s.slice(8, 12)}-${s.slice(12)}`;
      return dvCnpj(s) ? { ok: true, value } : { ok: true, value, warn: 'Esse CNPJ parece ter um número trocado. Confira.' };
    }
    if (kind === 'cpf') {
      let d = s0.replace(/[.\-\s]/g, '');
      if (/^\d{9,10}$/.test(d)) d = d.padStart(11, '0');
      if (!/^\d{11}$/.test(d)) return { ok: false, value: s0, error: 'O CPF tem 11 números, por exemplo 123.456.789-09.' };
      const value = `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
      return dvCpf(d) ? { ok: true, value } : { ok: true, value, warn: 'Esse CPF parece ter um número trocado. Confira.' };
    }
    if (kind === 'date') {
      let d, m, y;
      let x = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(s0);
      if (x) { d = +x[1]; m = +x[2]; y = +x[3]; if (y < 100) y += 2000; }
      else if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s0))) { y = +x[1]; m = +x[2]; d = +x[3]; }
      else if (/^\d{4,5}$/.test(s0) && +s0 > 20000 && +s0 < 80000) return { ok: true, value: excelDate(+s0) };
      const dt = y ? new Date(y, m - 1, d) : null;
      if (!dt || dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return { ok: false, value: s0, error: 'Use o formato dia/mês/ano, por exemplo 31/01/2027.' };
      return { ok: true, value: `${p2(d)}/${p2(m)}/${y}` };
    }
    if (kind === 'number') {
      const s = s0.replace(/\s/g, '').replace(/^R\$/i, '');
      if (!/^-?(\d{1,3}(\.\d{3})+(,\d+)?|\d+([.,]\d+)?)$/.test(s)) return { ok: false, value: s0, error: 'Use só números, por exemplo 1.250,00.' };
      return { ok: true, value: s };
    }
    return { ok: true, value: s0 };
  };

  /* ================================================================== spreadsheets */
  run.parseCSV = (text) => {
    text = String(text || '').replace(/^﻿/, '');
    const first = text.split(/\r?\n/).find((l) => l.trim()) || '';
    const count = (ch) => { let n = 0, q = false; for (const c of first) { if (c === '"') q = !q; else if (!q && c === ch) n++; } return n; };
    const delim = [';', ',', '\t'].map((d) => [d, count(d)]).sort((a, b) => b[1] - a[1])[0];
    const D = delim[1] ? delim[0] : ';';
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
      } else if (c === '"' && f === '') q = true;
      else if (c === D) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return { rows, delimiter: D };
  };
  const decodeText = (buf) => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
  };
  const cellText = (v) => {
    if (v == null) return '';
    if (v instanceof Date) { const d = new Date(v.getTime() + 12 * 3600e3); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`; }
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v).replace('.', ',');
    if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
    return String(v).replace(/\s+/g, ' ').trim();
  };
  /** Header = the first well-filled row among the first ones (skips a title line such as "Clientes — dezembro");
   *  data rows after it (empty rows skipped). */
  const toTable = (aoa) => {
    const rows = (aoa || []).map((r) => (Array.isArray(r) ? r.map(cellText) : []));
    const filled = (r) => r.filter((c) => c).length;
    const top = rows.map((r, i) => [i, filled(r)]).filter(([, n]) => n).slice(0, 10);
    if (!top.length) return { header: [], rows: [], rowNumbers: [] };
    const most = Math.max(...top.map(([, n]) => n));
    const hi = (top.find(([, n]) => n >= Math.min(2, most) && n >= most * 0.6) || top[0])[0];
    const width = Math.max(...rows.slice(hi).map((r) => r.length));
    const letter = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
    const seen = new Map();
    const header = Array.from({ length: width }, (_, i) => {
      let h = rows[hi][i] || `Coluna ${letter(i)}`;
      const k = norm(h); const n = (seen.get(k) || 0) + 1; seen.set(k, n);
      if (n > 1) h = `${h} (${n})`;
      return h;
    });
    const out = [], nums = [];
    rows.slice(hi + 1).forEach((r, j) => { if (r.some((c) => c)) { out.push(Array.from({ length: width }, (_, i) => r[i] || '')); nums.push(hi + j + 2); } });
    return { header, rows: out, rowNumbers: nums };
  };
  let xlsxLoading = null;
  function loadXlsxScript() {
    if (!xlsxLoading) xlsxLoading = new Promise((res, rej) => {
      const sc = document.createElement('script');
      sc.src = XLSX_URL; sc.integrity = XLSX_SRI; sc.crossOrigin = 'anonymous'; sc.referrerPolicy = 'no-referrer';
      sc.onload = res;
      sc.onerror = () => { xlsxLoading = null; sc.remove(); rej(new Error('xlsx')); };
      document.head.append(sc);
    });
    return xlsxLoading;
  }
  /** SheetJS: the copy already in the page (e.g. embedded by the build) or the pinned CDN file, checked by hash. */
  async function loadXlsx() {
    if (window.XLSX?.read) return window.XLSX;
    try { await loadXlsxScript(); } catch { /* below */ }
    if (!window.XLSX?.read) throw Object.assign(new Error('xlsx'), { code: 'XLSX', message: 'Não consegui abrir planilhas do Excel agora (parece que estamos sem internet). Salve a planilha como CSV (no Excel: Arquivo › Salvar como › CSV) e tente de novo.' });
    return window.XLSX;
  }
  run.loadXlsx = loadXlsx;
  /** Runs fn (a SheetJS parse of an outside file) and undoes anything it adds to or changes on the shared
   *  prototypes, so a crafted spreadsheet cannot pollute Object.prototype (CVE-2023-30533 in SheetJS 0.18.5)
   *  in a page that can reach files and programs. */
  const PROTOS = [Object.prototype, Array.prototype, Function.prototype, String.prototype];
  function noPollution(fn) {
    const before = PROTOS.map((p) => new Map(Reflect.ownKeys(p).map((k) => [k, Object.getOwnPropertyDescriptor(p, k)])));
    const restore = () => {
      let hit = false;
      PROTOS.forEach((p, i) => {
        for (const k of Reflect.ownKeys(p)) {
          const d = before[i].get(k), now = Object.getOwnPropertyDescriptor(p, k);
          if (!d) { hit = true; try { delete p[k]; } catch { /* frozen */ } }
          else if (now && (now.value !== d.value || now.get !== d.get || now.set !== d.set)) { hit = true; try { Object.defineProperty(p, k, d); } catch { /* frozen */ } }
        }
      });
      if (hit) console.warn('[run] a planilha tentou mexer em partes internas do navegador; desfeito.');
      return hit;
    };
    let out;
    try { out = fn(); } finally { if (restore()) out = undefined; }
    if (out === undefined) throw { code: 'READ', message: 'Não consegui ler essa planilha com segurança. Abra no Excel, salve de novo e tente outra vez.' };
    return out;
  }
  run.safeParse = noPollution;
  /** File → {name, kind:'xlsx'|'csv', sheets:[{name, header, rows, rowNumbers}]} */
  run.readSheet = async (file) => {
    const name = file?.name || 'planilha';
    const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase();
    const buf = new Uint8Array(await file.arrayBuffer());
    if (['csv', 'txt', 'tsv'].includes(ext)) {
      const { rows, delimiter } = run.parseCSV(decodeText(buf));
      return { name, kind: 'csv', delimiter, sheets: [{ name: 'Planilha', ...toTable(rows) }] };
    }
    if (!['xlsx', 'xls', 'xlsm', 'ods'].includes(ext)) throw { code: 'TYPE', message: 'Esse tipo de arquivo não é uma planilha. Use um arquivo do Excel (.xlsx) ou CSV.' };
    const X = await loadXlsx();
    let grid;
    try {
      grid = noPollution(() => {
        const wb = X.read(buf, { type: 'array', cellDates: true });
        return wb.SheetNames.map((sn) => ({ name: String(sn), rows: X.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: '', blankrows: false }) }));
      });
    } catch (e) { throw e?.code === 'READ' ? e : { code: 'READ', message: 'Não consegui ler essa planilha. Ela pode estar protegida por senha ou com defeito. Abra no Excel e salve de novo.' }; }
    const sheets = grid.map((g) => ({ name: g.name, ...toTable(g.rows) })).filter((s) => s.header.length);
    if (!sheets.length) throw { code: 'EMPTY', message: 'Essa planilha está vazia.' };
    return { name, kind: 'xlsx', sheets };
  };

  /* ---- column → variable matching ---- */
  const SYN = {
    cnpj: ['cnpj', 'cnpjdocliente', 'cnpjcpf', 'documento', 'inscricao'],
    cpf: ['cpf', 'cpfdocliente', 'documento', 'cpfcnpj'],
    date: ['data', 'vencimento', 'competencia', 'periodo'],
    number: ['valor', 'numero', 'quantidade', 'total'],
    text: [],
  };
  const LABEL_RE = /^(nome|cliente|razao|razaosocial|empresa|fantasia|nomefantasia|contribuinte|nomedocliente|nomedaempresa)/;
  const looksLike = (kind, values) => {
    const vs = values.filter(Boolean).slice(0, 20);
    if (!vs.length) return 0;
    const hit = vs.filter((v) => { const r = run.validate(kind, v); return r.ok && !r.warn; }).length;
    return hit / vs.length;
  };
  /** → {map:{varName: colIndex|-1}, auto:{varName:true}, labelCol} */
  run.matchColumns = (vars, header, rows) => {
    const scores = [];
    header.forEach((h, ci) => {
      const hn = norm(h);
      const col = rows.slice(0, 20).map((r) => r[ci]);
      vars.forEach((v) => {
        const kind = run.kindOf(v);
        const names = [norm(v.name), norm(v.label)].filter(Boolean);
        let s = 0;
        if (names.includes(hn)) s = 100;
        else if (hn && names.some((n) => n.length > 2 && (hn.includes(n) || n.includes(hn)))) s = 70;
        else if (hn && (SYN[kind] || []).some((x) => hn === x || hn.startsWith(x))) s = 55;
        if (kind !== 'text') { const ratio = looksLike(kind, col); if (ratio >= 0.6) s = Math.max(s, 40) + 10; else if (s && ratio === 0 && col.some(Boolean)) s -= 30; }
        if (s > 0) scores.push({ v: v.name, ci, s });
      });
    });
    scores.sort((a, b) => b.s - a.s);
    const map = {}, auto = {}, used = new Set();
    for (const x of scores) { if (x.v in map || used.has(x.ci) || x.s < 40) continue; map[x.v] = x.ci; auto[x.v] = true; used.add(x.ci); }
    for (const v of vars) if (!(v.name in map)) map[v.name] = -1;
    let labelCol = header.findIndex((h, i) => !used.has(i) && LABEL_RE.test(norm(h)));
    if (labelCol < 0) labelCol = -1;
    return { map, auto, labelCol };
  };

  /* ================================================================== helpers */
  const varsOf = (task) => {
    const v = Array.isArray(task?.vars) && task.vars.length ? task.vars : TR.exec?.scriptOf?.(task)?.vars || [];
    return v.filter((x) => x && x.name);
  };
  async function getTask(taskId) {
    if (taskId && typeof taskId === 'object') return taskId;
    try { return (await TR.data?.tasks?.get?.(taskId)) || null; } catch { return null; }
  }
  async function vaultLabel(id) {
    if (!id) return null;
    const find = (list) => (list || []).find((x) => x && (x.id === id || x.bwItemId === id))?.label || null;
    try {
      // TR.vault keeps the list wherever this mode keeps it (demo: this browser only); status() loads it once
      if (TR.vault?.items) { try { await TR.vault.status?.({ refresh: false }); } catch { /* list below */ } const hit = find(TR.vault.items()); if (hit) return hit; }
      return find(await TR.data?.vaultItems?.list?.());
    } catch { return null; }
  }
  /** The folder without its per-client {{var}} segment (what the folder picker should open). */
  function destBaseOf(d) {
    if (!d) return '';
    if (TR.panel?.destBase) return TR.panel.destBase(d);
    const p = String(d.base || d.path || '');
    const i = p.search(/[\\/][^\\/]*\{\{/);
    return i > 0 ? p.slice(0, i) : p;
  }
  /** "Trocar pasta" keeps the per-client subfolder the task had (…\Certidões\{{cnpj}} → <new folder>\{{cnpj}}).
   *  docs/requests/guide-to-run.md, ask 1. */
  function keepSubfolder(picked, old) {
    const m = String(old?.path || '').match(/[\\/](\{\{[^}]+\}\})[\\/]*$/);
    const sub = old?.subfolder || (m ? m[1] : '');
    if (!sub) return picked;
    if (TR.panel?.dest) return TR.panel.dest({ path: picked.path, label: picked.label || picked.path, kind: picked.kind || 'local' }, sub);
    const P = TR.desk?.path;
    const path = P?.join ? P.join(picked.path, sub) : String(picked.path).replace(/[\\/]+$/, '') + (String(picked.path).includes('\\') ? '\\' : '/') + sub;
    return { ...picked, path, base: picked.path, subfolder: sub };
  }
  /** Folder whose contents the person can open: the part of the path before any per-client {{var}}. */
  async function baseFolder(task, spec) {
    await TR.desk?.ready;
    const P = TR.desk.path;
    const s = (typeof spec === 'string' ? spec : spec?.path) || task?.destFolder?.path || null;
    if (s && /\{\{/.test(s)) {
      const parts = P.parts(s); const keep = [];
      for (const seg of parts) { if (/\{\{/.test(seg)) break; keep.push(seg); }
      return TR.desk.fs.resolve(P.join(...keep.filter(Boolean)) || '~');
    }
    return TR.exec.destDir(task, { override: spec || undefined });
  }
  async function askNotifications() {
    try {
      const d = TR.desk?.api;
      if (!TR.desk?.available || !d?.permissions?.state) return;
      const st = await d.permissions.state('notifications');
      if (st === 'prompt') await d.permissions.request(['notifications']);
    } catch { /* optional */ }
  }
  async function notify(body, { always = false } = {}) {
    try {
      await TR.desk?.ready;
      const d = TR.desk?.api;
      if (!TR.desk?.available || !d?.notification?.show) return false;
      if (!always && document.hasFocus() && !document.hidden) return false;
      const st = await d.permissions?.state?.('notifications');
      if (st !== 'granted') return false;
      await d.notification.show({ body: String(body).slice(0, 300) });
      return true;
    } catch { return false; }
  }
  async function openPath(p) {
    if (!p) return;
    try { await TR.desk.fs.openPath(p); } catch (e) { toast(TR.desk?.friendlyError ? TR.desk.friendlyError(e) : 'Não consegui abrir.', { kind: 'err' }); }
  }
  const openTask = (task) => {
    if (TR.guide?.open) return TR.guide.open(task.id, { areaId: task.areaId });
    if (TR.tasksList?.openTask) return TR.tasksList.openTask(task.id, task.areaId);
    return TR.ui.go('tasks', { areaId: task.areaId });
  };

  /* ================================================================== Executar dialog */
  run.openExecute = async (taskId, opts = {}) => {
    const task = await getTask(taskId);
    if (!task) { toast('Não encontrei essa tarefa.', { kind: 'err' }); return null; }
    await TR.desk?.ready;
    if (task.status && task.status !== 'ready') {
      toast('Esta tarefa ainda está sendo gravada. Termine a gravação para poder executar.', { kind: 'info', ms: 4500 });
      if (TR.guide?.open) TR.guide.open(task.id, { areaId: task.areaId });
      return null;
    }
    const script = TR.exec?.scriptOf?.(task);
    const vars = varsOf(task);
    const st = { mode: opts.mode === 'batch' && vars.length ? 'batch' : 'one', values: {}, errors: {}, warned: false, book: null, sheet: 0, map: {}, auto: {}, labelCol: -1, checked: new Set(), dest: task.destFolder || null, destChanged: false, saveDest: false };
    for (const v of vars) st.values[v.name] = '';

    const body = el('div', { class: 'rn-dlg' });
    const head = el('div', { class: 'rn-dlg-head' }, el('div', { class: 'rn-kicker', text: 'Executar tarefa' }), el('h2', { class: 'rn-dlg-title', text: task.title || 'Tarefa' }));
    body.append(head);
    if (TR.desk?.demo) body.append(el('div', { class: 'notebox neutral rn-demo', html: TR.html`${icon('info')}<span><b>Modo de demonstração.</b> A execução é simulada num site de exemplo, para você ver como funciona. No Task REC instalado, ela acontece de verdade.</span>` }));
    if (!script) body.append(el('div', { class: 'notebox', html: TR.html`${icon('alert')}<span>Esta tarefa ainda não tem os passos prontos para executar. Abra a tarefa e termine a gravação.</span>` }));

    const modes = el('div', { class: 'rn-modes', role: 'radiogroup', 'aria-label': 'Para quais clientes?' });
    const pane = el('div', { class: 'rn-pane' });
    if (vars.length) {
      body.append(el('div', { class: 'rn-q', text: 'Para quais clientes?' }));
      const mk = (mode, title, sub) => {
        const b = el('button', { type: 'button', class: 'rn-mode', role: 'radio', 'data-mode': mode },
          el('i', { class: 'rn-radio', 'aria-hidden': 'true' }), el('span', { class: 'rn-mode-t' }, el('b', { text: title }), el('small', { text: sub })));
        b.addEventListener('click', () => { st.mode = mode; st.warned = false; paint(); });
        return b;
      };
      modes.append(mk('one', 'Para um cliente', 'Preencha os dados aqui'), mk('batch', 'Para vários clientes', 'Use uma planilha do Excel ou CSV'));
      body.append(modes);
    } else {
      body.append(el('p', { class: 'rn-novars', text: 'Esta tarefa não precisa de nenhum dado: é só executar.' }));
    }
    body.append(pane);

    /* destination + access */
    const info = el('div', { class: 'rn-info' });
    const destLine = el('div', { class: 'rn-line' });
    const accLine = el('div', { class: 'rn-line', hidden: true });
    info.append(destLine, accLine);
    body.append(info);
    body.append(el('div', { class: 'rn-tip', text: 'Pode continuar usando o computador. Se eu precisar de você, aviso com uma notificação.' }));

    const outKind = script?.output?.kind || 'none';
    const paintDest = async () => {
      destLine.replaceChildren();
      if (outKind === 'none' && !st.dest) { destLine.append(el('span', { class: 'rn-ic', html: icon('folder') }), el('span', { class: 'rn-lt muted', text: 'Esta tarefa não baixa arquivos.' })); return; }
      let shown = st.dest?.path ? showPath(st.dest.path) : null;
      let note = '';
      if (!shown) { try { shown = await TR.exec.destDir(task); note = ' (pasta padrão)'; } catch { shown = 'Documentos › Task REC'; } }
      const change = el('button', { type: 'button', class: 'btn btn-sm btn-ghost rn-change', text: 'Trocar pasta' });
      change.addEventListener('click', async () => {
        const cur = st.dest || task.destFolder || null;
        const r = await TR.desk?.pickFolder?.({ title: 'Onde salvar os arquivos desta execução?', start: destBaseOf(cur) || undefined });
        if (r && r.path) { st.dest = keepSubfolder(r, cur); st.destChanged = true; paintDest(); }
      });
      destLine.append(el('span', { class: 'rn-ic rn-ic-folder', html: icon('folder') }), el('span', { class: 'rn-lt' }, 'Salvar em ', el('b', { text: shown }), note ? el('span', { class: 'muted', text: note }) : null), change);
      if (st.destChanged && task.status === 'ready') {
        const cb = el('input', { type: 'checkbox', class: 'check', checked: st.saveDest || null });
        cb.addEventListener('change', () => { st.saveDest = cb.checked; });
        destLine.append(el('label', { class: 'choice rn-savedest' }, cb, el('span', { text: 'Usar sempre esta pasta nesta tarefa' })));
      }
    };
    const paintAccess = async () => {
      const a = task.access || script?.access || {};
      let txt = '', ic = 'key';
      if (a.kind === 'cert-a1') txt = `Certificado digital A1${a.certPath ? ': ' + TR.desk.path.basename(a.certPath) : ''}${a.vaultItemId ? ' · senha do certificado vem do cofre' : a.certPath ? ' · a senha do certificado é pedida na hora' : ''}`;
      else if (a.kind === 'cert-a3') { txt = 'Certificado A3 (token): uma janela do Windows vai pedir o PIN — você digita.'; ic = 'usb'; }
      else if (a.kind === 'login' || a.kind === 'govbr') {
        const lb = await vaultLabel(a.vaultItemId);
        ic = 'lock';
        txt = a.vaultItemId ? `${a.kind === 'govbr' ? 'Entrada gov.br' : 'Senha do site'}: vem do cofre${lb ? ` (${lb})` : ''}` : 'O site pede login: quando precisar, eu aviso e você digita na tela ao vivo.';
      }
      if (!txt) { accLine.hidden = true; return; }
      accLine.replaceChildren(el('span', { class: 'rn-ic rn-ic-key', html: icon(ic) }), el('span', { class: 'rn-lt', text: txt }));
      accLine.hidden = false;
    };

    /* ---- one client ---- */
    const onePane = () => {
      const grid = el('div', { class: 'rn-fields' });
      for (const v of vars) {
        const kind = run.kindOf(v);
        const id = TR.uid('rnf');
        const inp = el('input', { id, class: 'input', type: 'text', value: st.values[v.name] || '', placeholder: v.example ? `Ex.: ${v.example}` : kind === 'date' ? 'dd/mm/aaaa' : '', autocomplete: 'off', spellcheck: 'false', 'data-var': v.name });
        const err = el('div', { class: 'err', hidden: !st.errors[v.name], text: st.errors[v.name] || '' });
        const hint = HINT[kind] ? el('div', { class: 'hint', text: HINT[kind] }) : null;
        const f = el('div', { class: 'field' + (st.errors[v.name] ? ' invalid' : '') }, el('label', { for: id, text: v.label || v.name }), inp, hint, err);
        inp.addEventListener('input', () => { st.values[v.name] = inp.value; st.warned = false; if (st.errors[v.name]) { delete st.errors[v.name]; err.hidden = true; f.classList.remove('invalid', 'warn'); } });
        inp.addEventListener('blur', () => {
          if (!inp.value.trim()) return;
          const r = run.validate(kind, inp.value, { optional: !!v.optional });
          if (r.ok) { inp.value = r.value; st.values[v.name] = r.value; }
          if (r.error || r.warn) { st.errors[v.name] = r.error || r.warn; err.textContent = r.error || r.warn; err.hidden = false; f.classList.toggle('invalid', !!r.error); f.classList.toggle('warn', !r.error); }
        });
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); modal.buttons[0]?.click(); } });
        grid.append(f);
      }
      return grid;
    };

    /* ---- many clients ---- */
    const sheetOf = () => st.book?.sheets[st.sheet] || null;
    const rowsOf = () => {
      const sh = sheetOf();
      if (!sh) return [];
      return sh.rows.map((cells, i) => {
        const values = {}, issues = [];
        for (const v of vars) {
          const ci = st.map[v.name];
          const r = run.validate(run.kindOf(v), ci >= 0 ? cells[ci] : '', { optional: !!v.optional });
          values[v.name] = r.ok ? r.value : String(cells[ci] ?? '');
          if (r.error) issues.push({ v, error: r.error });
          else if (r.warn) issues.push({ v, warn: r.warn });
        }
        const first = vars[0] ? values[vars[0].name] : '';
        const label = (st.labelCol >= 0 ? cells[st.labelCol] : '') || first || `Linha ${sh.rowNumbers[i]}`;
        return { i, n: sh.rowNumbers[i], label: String(label), values, issues, bad: issues.some((x) => x.error) };
      });
    };
    const resetChecks = () => { st.checked = new Set(rowsOf().filter((r) => !r.bad).map((r) => r.i)); };
    const loadFile = async (file) => {
      if (!file) return;
      pane.querySelector('.rn-drop')?.classList.add('busy');
      try {
        st.book = await run.readSheet(file);
        st.sheet = 0;
        const sh = sheetOf();
        if (!sh.rows.length) throw { message: 'Essa planilha só tem a linha de títulos. Coloque um cliente por linha embaixo dela.' };
        Object.assign(st, run.matchColumns(vars, sh.header, sh.rows));
        resetChecks();
      } catch (e) {
        st.book = null;
        toast(e?.message || 'Não consegui ler essa planilha.', { kind: 'err', ms: 6000 });
      }
      paint();
    };
    const batchPane = () => {
      const wrap = el('div', { class: 'rn-batch' });
      if (!st.book) {
        const btn = el('button', { type: 'button', class: 'btn', html: TR.html`${icon('sheet')}<span>Escolher planilha</span>` });
        const drop = el('div', { class: 'rn-drop' },
          el('div', { class: 'rn-drop-ic', html: icon('sheet') }),
          el('b', { text: 'Escolha a planilha com os clientes' }),
          el('small', { text: 'Excel (.xlsx, .xls) ou CSV. A primeira linha precisa ter os títulos das colunas, por exemplo: Cliente, CNPJ.' }), btn);
        const pick = async () => { const [f] = await TR.ui.pickFiles({ accept: '.xlsx,.xls,.xlsm,.ods,.csv,.txt' }); if (f) loadFile(f); };
        btn.addEventListener('click', pick);
        drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
        drop.addEventListener('dragleave', () => drop.classList.remove('over'));
        drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); loadFile(e.dataTransfer?.files?.[0]); });
        wrap.append(drop);
        return wrap;
      }
      const sh = sheetOf();
      const rows = rowsOf();
      /* file line */
      const swap = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: 'Trocar planilha' });
      swap.addEventListener('click', async () => { const [f] = await TR.ui.pickFiles({ accept: '.xlsx,.xls,.xlsm,.ods,.csv,.txt' }); if (f) loadFile(f); });
      const fileLine = el('div', { class: 'rn-file' }, el('span', { class: 'rn-ic rn-ic-sheet', html: icon('sheet') }),
        el('span', { class: 'rn-lt' }, el('b', { text: st.book.name }), el('span', { class: 'muted', text: ` · ${plural(sh.rows.length, 'linha', 'linhas')}` })), swap);
      wrap.append(fileLine);
      if (st.book.sheets.length > 1) {
        const sel = el('select', { class: 'select input-sm rn-sheetsel', 'aria-label': 'Aba da planilha' }, ...st.book.sheets.map((s, i) => el('option', { value: String(i), selected: i === st.sheet || null, text: s.name })));
        sel.addEventListener('change', () => { st.sheet = +sel.value; const s2 = sheetOf(); Object.assign(st, run.matchColumns(vars, s2.header, s2.rows)); resetChecks(); paint(); });
        wrap.append(el('div', { class: 'rn-maprow' }, el('span', { class: 'rn-mapl', text: 'Aba da planilha' }), sel));
      }
      /* mapping */
      const colSel = (val, onChange, noneLabel) => {
        const sel = el('select', { class: 'select input-sm' }, el('option', { value: '-1', text: noneLabel }), ...sh.header.map((h, i) => el('option', { value: String(i), selected: i === val || null, text: h })));
        sel.addEventListener('change', () => onChange(+sel.value));
        return sel;
      };
      const map = el('div', { class: 'rn-map' }, el('div', { class: 'rn-sub', text: 'Qual coluna tem cada informação?' }));
      for (const v of vars) {
        const sel = colSel(st.map[v.name], (ci) => { st.map[v.name] = ci; st.auto[v.name] = false; resetChecks(); paint(); }, '— escolha a coluna —');
        const tag = st.map[v.name] >= 0 && st.auto[v.name] ? el('span', { class: 'chip ok rn-auto', html: TR.html`${icon('check')}<span>achei sozinho</span>` })
          : st.map[v.name] < 0 ? el('span', { class: 'chip warn rn-auto', text: 'falta escolher' }) : null;
        map.append(el('div', { class: 'rn-maprow' + (st.map[v.name] < 0 ? ' missing' : '') }, el('span', { class: 'rn-mapl', text: v.label || v.name }), sel, tag));
      }
      map.append(el('div', { class: 'rn-maprow' }, el('span', { class: 'rn-mapl', text: 'Nome do cliente (aparece na fila)' }),
        colSel(st.labelCol, (ci) => { st.labelCol = ci; paint(); }, '— usar o primeiro dado —')));
      wrap.append(map);
      /* preview */
      const nOk = rows.filter((r) => st.checked.has(r.i)).length;
      const nBad = rows.filter((r) => r.bad).length;
      const nWarn = rows.filter((r) => !r.bad && r.issues.length).length;
      const all = el('input', { type: 'checkbox', class: 'check', 'aria-label': 'Marcar todos', checked: nOk && nOk === rows.length ? true : null });
      all.indeterminate = nOk > 0 && nOk < rows.length;
      all.addEventListener('change', () => { st.checked = all.checked ? new Set(rows.map((r) => r.i)) : new Set(); paint(); });
      const MAXP = 200;
      const thead = el('tr', {}, el('th', { class: 'rn-c-ck' }, all), el('th', { class: 'rn-c-n', text: 'Linha' }), el('th', { text: 'Cliente' }), ...vars.map((v) => el('th', { text: v.label || v.name })));
      const tbody = el('tbody');
      for (const r of rows.slice(0, MAXP)) {
        const ck = el('input', { type: 'checkbox', class: 'check', checked: st.checked.has(r.i) || null, 'aria-label': `Executar para ${r.label}` });
        ck.addEventListener('change', () => { if (ck.checked) st.checked.add(r.i); else st.checked.delete(r.i); paintCount(); all.checked = st.checked.size === rows.length; all.indeterminate = st.checked.size > 0 && st.checked.size < rows.length; });
        const tr = el('tr', { class: r.bad ? 'bad' : r.issues.length ? 'warn' : '' }, el('td', { class: 'rn-c-ck' }, ck), el('td', { class: 'rn-c-n', text: String(r.n) }), el('td', { class: 'rn-c-label', text: r.label }),
          ...vars.map((v) => { const is = r.issues.find((x) => x.v === v); const td = el('td', { class: is ? (is.error ? 'cell-bad' : 'cell-warn') : '', text: r.values[v.name] || '—' }); if (is) { td.title = is.error || is.warn; } return td; }));
        tbody.append(tr);
      }
      const count = el('div', { class: 'rn-count-line' });
      const paintCount = () => {
        const n = st.checked.size;
        // replaceChildren() would print a null as the text "null": drop the parts that do not apply
        count.replaceChildren(...[el('b', { text: plural(n, 'cliente marcado', 'clientes marcados') }),
          nBad ? el('span', { class: 'rn-errc', text: ` · ${plural(nBad, 'linha com dado errado ficou', 'linhas com dados errados ficaram')} de fora (em vermelho)` }) : null,
          nWarn ? el('span', { class: 'rn-warnc', text: ` · ${plural(nWarn, 'linha para conferir', 'linhas para conferir')} (em amarelo)` }) : null,
          rows.length > MAXP ? el('span', { class: 'muted', text: ` · mostrando ${MAXP} de ${rows.length}` }) : null].filter(Boolean));
      };
      paintCount();
      wrap.append(el('div', { class: 'rn-sub', text: 'Clientes: marque quem vai entrar nesta execução' }),
        el('div', { class: 'rn-prev' }, el('table', { class: 'rn-table' }, el('thead', {}, thead), tbody)), count);
      return wrap;
    };

    const paint = () => {
      TR.$$('.rn-mode', modes).forEach((b) => { const on = b.dataset.mode === st.mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
      pane.replaceChildren(vars.length ? (st.mode === 'batch' ? batchPane() : onePane()) : '');
    };

    const go = async () => {
      if (!script) { toast('Esta tarefa ainda não tem os passos prontos para executar.', { kind: 'err' }); return false; }
      let rows = [];
      let source = null;
      if (st.mode === 'one' || !vars.length) {
        let firstErr = null, warn = null;
        const values = {};
        for (const v of vars) {
          const r = run.validate(run.kindOf(v), st.values[v.name], { optional: !!v.optional });
          values[v.name] = r.ok ? r.value : st.values[v.name];
          if (r.error) { st.errors[v.name] = r.error; firstErr = firstErr || v.name; } else if (r.warn) { st.errors[v.name] = r.warn; warn = warn || v.name; } else delete st.errors[v.name];
        }
        if (firstErr || (warn && !st.warned)) {
          if (!firstErr) st.warned = true;
          paint();
          const inp = pane.querySelector(`[data-var="${CSS.escape(firstErr || warn)}"]`);
          inp?.focus();
          if (!firstErr) toast('Confira o aviso em amarelo. Se estiver certo, clique de novo em “Executar agora”.', { kind: 'info', ms: 5000 });
          return false;
        }
        st.values = { ...st.values, ...values };
        const first = vars[0] ? values[vars[0].name] : '';
        rows = [{ label: first || task.title || 'Execução', values }];
      } else {
        if (!st.book) { toast('Escolha a planilha com os clientes.', { kind: 'err' }); return false; }
        const miss = vars.find((v) => !(st.map[v.name] >= 0) && !v.optional);
        if (miss) { toast(`Escolha a coluna de “${miss.label || miss.name}”.`, { kind: 'err' }); return false; }
        const all = rowsOf();
        const chosen = all.filter((r) => st.checked.has(r.i));
        if (!chosen.length) { toast('Marque pelo menos um cliente.', { kind: 'err' }); return false; }
        rows = chosen.map((r) => ({ label: r.label, values: r.values, srcIndex: r.i }));
        const sh = sheetOf();
        source = { name: st.book.name, kind: st.book.kind, sheet: sh.name, header: sh.header, rows: sh.rows };
      }
      if (TR.desk?.available && !TR.desk.demo && TR.desk.ensureAccess) { const ok = await TR.desk.ensureAccess(); if (!ok) return false; }
      askNotifications();
      if (st.saveDest && st.destChanged && st.dest && TR.data?.tasks?.change) {
        const ok = await TR.data.tasks.change(task.id, { destFolder: st.dest }, { summary: `mudou a pasta de destino para “${st.dest.label || st.dest.path}”` });
        if (ok) task.destFolder = st.dest;
      }
      run.start({ task, mode: st.mode === 'batch' && vars.length ? 'batch' : 'one', rows, dest: st.destChanged ? st.dest : null, source });
      return true;
    };

    const modal = TR.ui.modal({
      body, width: 720, cls: 'rn-modal',
      actions: [{ label: 'Executar agora', icon: 'play', kind: 'primary', onClick: go, disabled: !script }, { label: 'Cancelar', kind: 'ghost' }],
    });
    paint(); paintDest(); paintAccess();
    return modal;
  };

  /* ================================================================== batch model */
  const batches = new Map(); // token → Batch (kept so "voltar" shows the result instead of running again)
  const pending = new Map(); // token → spec waiting for the view
  let currentBatch = null;
  run.current = () => currentBatch;

  /** Starts an execution without the dialog: {task, mode:'one'|'batch', rows:[{label, values}], dest, source}. */
  run.start = (spec) => {
    const token = TR.uid('run');
    pending.set(token, spec);
    return TR.ui.go('run', { taskId: spec.task.id, token });
  };

  const NEED_SHORT = { captcha: 'Verificação “Não sou um robô”', code: 'Digitar o código que chegou', cert: 'Confirmar o certificado digital', login: 'Entrar no site', vault: 'Abrir o cofre', help: 'O site mudou: fazer um passo na tela', unknown: 'Uma ação sua na tela', other: 'Uma ação sua na tela' };
  const STATUS_LABEL = { wait: 'aguardando', run: 'executando', need: 'precisa de você', ok: 'concluída', fail: 'erro', stop: 'não executado' };

  class Batch {
    constructor({ task, mode, rows, dest, source, token }) {
      this.task = task; this.mode = mode; this.dest = dest || null; this.source = source || null; this.token = token;
      this.script = TR.exec.scriptOf(task);
      this.rows = rows.map((r, i) => ({ id: i, label: r.label, values: r.values || {}, srcIndex: r.srcIndex, status: 'wait', step: null, need: null, outputs: [], error: null, fixes: [], recoveries: [], job: null, container: null, el: null, helping: false }));
      this.state = 'idle'; this.paused = false; this.stopping = false; this.manualFocus = null; this.focused = null;
      this.warnings = new Set(); this.steps = (this.script?.steps || []).map((s, i) => ({ desc: s.desc || s.action || `Passo ${i + 1}`, status: 'wait', human: s.action === 'human' }));
      this.build();
    }
    get single() { return this.mode !== 'batch'; }
    get running() { return this.state === 'running'; }

    /* ---------- DOM ---------- */
    build() {
      const t = this.task;
      this.backBtn = el('button', { type: 'button', class: 'rn-back', html: TR.html`${icon('left')}<span>${t.title || 'Tarefa'}</span>` });
      this.backBtn.addEventListener('click', () => openTask(t));
      this.stateEl = el('span', { class: 'rn-state' });
      this.pauseBtn = el('button', { type: 'button', class: 'btn rn-pause', hidden: this.single || null });
      this.pauseBtn.addEventListener('click', () => this.pause(!this.paused));
      this.stopBtn = el('button', { type: 'button', class: 'btn rn-stop', html: TR.html`<i class="rn-sq" aria-hidden="true"></i><span>Parar</span>` });
      this.stopBtn.addEventListener('click', () => this.stop());
      this.bar = el('div', { class: 'rn-bar' }, el('div', { class: 'rn-bar-t' }, this.stateEl, el('b', { class: 'rn-title', text: t.title || 'Tarefa' })), el('div', { class: 'rn-bar-a' }, this.pauseBtn, this.stopBtn));
      this.warnEl = el('div', { class: 'rn-warns', hidden: true });
      this.idle = el('div', { class: 'rn-idle' }, el('span', { class: 'spinner lg' }), el('span', { class: 'rn-idle-t', text: 'Preparando…' }));
      this.stage = el('div', { class: 'rn-stage' }, this.idle);
      this.msg = el('div', { class: 'rn-msg', hidden: true, role: 'status' });
      this.sum = el('div', { class: 'rn-sum', hidden: true });
      this.main = el('div', { class: 'rn-main' }, el('div', { class: 'rn-top' }, this.backBtn), this.bar, this.warnEl, this.sum, this.stage, this.msg);
      /* side */
      this.countEl = el('div', { class: 'rn-count' });
      this.statsEl = el('div', { class: 'rn-stats', hidden: this.single || null });
      this.listEl = el('div', { class: 'rn-list', role: 'list' });
      this.side = el('aside', { class: 'rn-side', 'aria-label': this.single ? 'Passos' : 'Fila de clientes' }, this.countEl, this.statsEl,
        el('div', { class: 'rn-list-h', text: this.single ? 'Passos' : 'Clientes' }), this.listEl);
      this.root = el('div', { class: 'rn-view' + (this.single ? ' rn-single' : ' rn-batchv') }, this.main, this.side);
      if (this.single) {
        this.stepEls = this.steps.map((s, i) => el('div', { class: 'rn-srow', role: 'listitem', 'data-status': 'wait' },
          el('span', { class: 'rn-sn', text: String(i + 1) }), el('span', { class: 'rn-st', text: s.desc })));
        this.listEl.append(...this.stepEls);
      } else {
        for (const r of this.rows) this.listEl.append(this.rowEl(r));
      }
      this.update();
    }
    rowEl(r) {
      const ic = el('span', { class: 'rn-ric', 'aria-hidden': 'true' });
      const name = el('b', { class: 'rn-rname', text: r.label });
      const sub = el('small', { class: 'rn-rsub' });
      const act = el('span', { class: 'rn-ract' });
      r.el = el('div', { class: 'rn-row', role: 'listitem', 'data-status': 'wait' }, ic, el('span', { class: 'rn-rt' }, name, sub), act);
      r.parts = { ic, sub, act };
      r.el.addEventListener('click', (e) => { if (e.target.closest('button')) return; if (r.job && !r.job.finished) this.setFocus(r, true); });
      return r.el;
    }
    paintRow(r) {
      if (!r.el) return;
      const { sub, act } = r.parts;
      r.el.dataset.status = r.status;
      r.el.classList.toggle('focused', this.focused === r && !this.single);
      let s = '';
      if (r.status === 'wait') s = 'Na fila';
      else if (r.status === 'run') s = r.helping ? 'O site mudou: pedindo ajuda ao Claude…' : r.step ? `Passo ${r.step.index + 1} de ${r.step.total}` : 'Abrindo o navegador…';
      else if (r.status === 'need') s = NEED_SHORT[r.need?.kind] || NEED_SHORT.other;
      else if (r.status === 'ok') s = r.outputs.length ? `Concluída · ${r.outputs.map((o) => o.name).join(', ')}` : 'Concluída';
      else if (r.status === 'fail') s = r.error || 'Deu erro.';
      else if (r.status === 'stop') s = 'Não executado';
      if (sub.textContent !== s) { sub.textContent = s; sub.title = s; }
      /* the action button is rebuilt only when it changes, so a click is never lost to a repaint */
      const want = r.status === 'need' && this.focused !== r ? 'resolve' : r.status === 'ok' && r.outputs.length && deskOk() ? 'open' : '';
      if (r.parts.actKind === want) return;
      r.parts.actKind = want;
      act.replaceChildren();
      if (want === 'resolve') {
        const b = el('button', { type: 'button', class: 'btn btn-sm btn-primary rn-resolve', text: 'Resolver' });
        b.addEventListener('click', () => this.setFocus(r, true));
        act.append(b);
      } else if (want === 'open') {
        const b = el('button', { type: 'button', class: 'btn btn-sm btn-ghost btn-icon rn-open', title: 'Abrir o arquivo', 'aria-label': `Abrir o arquivo de ${r.label}`, html: icon('doc') });
        b.addEventListener('click', () => openPath(r.outputs[0].path));
        act.append(b);
      }
    }
    update() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = null; this.paint(); });
    }
    paint() {
      const c = this.counts();
      /* state line */
      let st = 'Executando', cls = 'run';
      if (this.state === 'done') {
        if (c.ok === this.rows.length) { st = 'Concluída'; cls = 'ok'; } else if (this.stopped) { st = 'Parada'; cls = 'stop'; } else { st = 'Terminou com erros'; cls = 'err'; }
      } else if (this.stopping) { st = 'Parando…'; cls = 'stop'; } else if (this.paused) { st = 'Pausada'; cls = 'pause'; } else if (c.need) { st = 'Precisa de você'; cls = 'need'; }
      this.stateEl.className = 'rn-state ' + cls;
      this.stateEl.replaceChildren(el('i', { class: 'rn-dot', 'aria-hidden': 'true' }), el('span', { text: st }));
      const live = this.state !== 'done';
      this.pauseBtn.hidden = this.single || !live;
      const pauseHtml = String(this.paused ? TR.html`${icon('play')}<span>Continuar</span>` : TR.html`${icon('pause')}<span>Pausar</span>`);
      if (this._pauseHtml !== pauseHtml) { this._pauseHtml = pauseHtml; this.pauseBtn.innerHTML = pauseHtml; }
      this.pauseBtn.disabled = this.stopping;
      this.stopBtn.hidden = !live;
      this.stopBtn.disabled = this.stopping;
      /* count + stats */
      if (this.single) {
        const r = this.rows[0];
        const n = r.step ? r.step.index + 1 : 0;
        const total = r.step?.total || this.steps.length;
        this.countEl.replaceChildren(el('b', { text: this.state === 'done' ? (c.ok ? 'Concluída' : this.stopped ? 'Parada' : 'Com erro') : n ? `Passo ${n} de ${total}` : 'Começando' }),
          el('small', { text: this.rows[0].label }));
        this.steps.forEach((s, i) => { const e = this.stepEls[i]; if (e && e.dataset.status !== s.status) e.dataset.status = s.status; e?.classList.toggle('now', !!(r.step && r.step.index === i && this.state !== 'done')); });
      } else {
        const started = this.state === 'done' ? c.ok + c.fail : this.rows.filter((r) => r.job || r.status === 'ok' || r.status === 'fail').length;
        this.countEl.replaceChildren(el('b', { text: `${started} de ${this.rows.length}` }), el('small', { text: 'clientes' }));
        const tile = (n, label, k) => el('span', { class: 'rn-tile ' + k }, el('b', { text: String(n) }), el('small', { text: label }));
        this.statsEl.replaceChildren(tile(c.ok, c.ok === 1 ? 'pronto' : 'prontos', 'ok'), tile(c.need, 'precisa de você', 'need'), tile(c.fail, 'com erro', 'err'), tile(c.wait, 'na fila', 'wait'));
        for (const r of this.rows) this.paintRow(r);
      }
      /* stage */
      const f = this.focused;
      for (const r of this.rows) if (r.container) r.container.hidden = r !== f;
      this.idle.hidden = !!f || this.state === 'done';
      if (!f) this.idle.querySelector('.rn-idle-t').textContent = this.paused ? 'Pausada. Aperte “Continuar” para seguir com os próximos clientes.' : c.need && !c.run ? 'Esperando você resolver o que ficou pendente na fila ao lado.' : 'Preparando o próximo cliente…';
      this.stage.hidden = this.state === 'done';
      /* message for people's turns not on screen */
      const waiting = this.rows.filter((r) => r.status === 'need' && r !== f);
      if (waiting.length && !this.single) {
        const r = waiting[0];
        this.msg.replaceChildren(el('b', { text: `${r.label} precisa de você` }), document.createTextNode(`: ${(NEED_SHORT[r.need?.kind] || NEED_SHORT.other).toLowerCase()}. Clique em Resolver, na fila ao lado.` + (c.run ? ' Enquanto isso, sigo com os próximos clientes.' : '')));
        if (waiting.length > 1) this.msg.append(el('span', { class: 'rn-more', text: ` (mais ${plural(waiting.length - 1, 'cliente esperando', 'clientes esperando')})` }));
        this.msg.hidden = false;
      } else this.msg.hidden = true;
      /* warnings */
      this.warnEl.hidden = !this.warnings.size;
      this.warnEl.replaceChildren(...[...this.warnings].map((w) => el('div', { class: 'notebox', html: TR.html`${icon('alert')}<span>${w}</span>` })));
    }
    counts() {
      const c = { wait: 0, run: 0, need: 0, ok: 0, fail: 0, stop: 0 };
      for (const r of this.rows) c[r.status]++;
      return c;
    }

    /* ---------- focus: which live view is on screen ---------- */
    setFocus(r, manual = false) {
      if (manual) this.manualFocus = r;
      this.autoFocus();
      try { this.stage.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* ignore */ }
    }
    autoFocus() {
      const alive = (r) => r && r.job && !r.job.finished && r.container;
      let f = null;
      if (alive(this.manualFocus)) f = this.manualFocus; else this.manualFocus = null;
      if (!f) f = [...this.rows].reverse().find((r) => r.status === 'run' && alive(r)) || this.rows.find((r) => r.status === 'need' && alive(r)) || null;
      this.focused = f;
      this.update();
    }

    /* ---------- running ---------- */
    async start() {
      this.state = 'running'; this.t0 = Date.now();
      currentBatch = this;
      this.update();
      if (TR.exec.needsVault(this.task, this.script) && typeof TR.vault?.ensureUnlocked === 'function') {
        let ok = false;
        try { ok = await TR.vault.ensureUnlocked(); } catch { ok = false; }
        if (!ok) {
          this.warnings.add('Sem abrir o cofre eu não consigo entrar no site. Abra o cofre e execute de novo.');
          for (const r of this.rows) { r.status = 'stop'; r.error = 'O cofre não foi aberto.'; }
          this.stopped = true;
          return this.complete();
        }
      }
      if (TR.exec.certNeedsPassphrase?.(this.task, this.script) && typeof TR.exec.askCertPassphrase === 'function') this.certPass = this.certPassProvider();
      for (;;) {
        if (this.stopping) break;
        const next = this.rows.find((r) => r.status === 'wait');
        const open = this.rows.filter((r) => r.job && !r.job.finished);
        if (!next) { if (!open.length) break; await this.tick(); continue; }
        if (this.paused || open.some((r) => r.status === 'run') || open.length >= MAX_OPEN) { await this.tick(); continue; }
        this.startRow(next);
        await this.tick();
      }
      while (this.rows.some((r) => r.job && !r.job.finished)) await this.tick();
      await this.complete();
    }
    /** A1 certificate without the vault: one password for the whole run, asked on screen when the first browser
     *  opens and again only when it does not open the certificate. Kept only in this closure, forgotten in complete(). */
    certPassProvider() {
      let pass = null, cancelled = false, asking = null;
      this.forgetCertPass = () => { pass = null; asking = null; };
      return ({ retry } = {}) => {
        if (cancelled || this.state === 'done') return null;
        if (pass && !retry) return pass;
        if (!asking) {
          pass = null;
          asking = TR.exec.askCertPassphrase(this.task, { retry }).then((v) => {
            asking = null;
            if (typeof v === 'string' && v) { pass = v; return v; }
            cancelled = true; // the client being opened stops with the friendly reason; the rest are not executed
            if (!this.single) this.warnings.add('Sem a senha do certificado digital eu não consigo entrar no site. Execute de novo quando tiver a senha em mãos.');
            for (const r of this.rows) if (r.status === 'wait') { r.status = 'stop'; r.error = 'A senha do certificado não foi digitada.'; }
            this.update();
            return null;
          });
        }
        return asking;
      };
    }
    tick() { return new Promise((res) => { const t = setTimeout(res, 1000); this._wake = () => { clearTimeout(t); res(); }; }); }
    wake() { const w = this._wake; this._wake = null; w?.(); }
    startRow(r) {
      r.status = 'run'; r.step = null; r.error = null; r.outputs = [];
      r.container = el('div', { class: 'rn-lv', hidden: true });
      this.stage.append(r.container);
      r.job = TR.exec.run({
        task: this.task, script: this.script, label: r.label,
        vars: TR.exec.vars(this.task, r.values, { label: this.single ? null : r.label }),
        liveContainer: r.container, interactive: true, destDir: this.dest?.path || undefined,
        ...(this.certPass ? { certPassphrase: this.certPass } : {}),
        onEvent: (ev) => this.onJobEvent(r, ev),
      });
      r.job.done.then((res) => this.onRowDone(r, res));
      this.autoFocus();
    }
    onJobEvent(r, ev) {
      if (ev.type === 'step') {
        r.step = { index: ev.index, total: ev.total, message: ev.message };
        if (ev.status !== 'retry') r.helping = false;
        if (this.single) {
          const s = this.steps[ev.index];
          if (s) s.status = ev.status === 'running' ? 'run' : ev.status === 'ok' ? (ev.skipped ? 'skip' : 'ok') : ev.status === 'failed' ? 'fail' : ev.status === 'retry' ? 'retry' : s.status;
          for (let i = 0; i < ev.index; i++) if (this.steps[i].status === 'wait' || this.steps[i].status === 'run') this.steps[i].status = 'ok';
        }
      } else if (ev.type === 'need') { r.status = 'need'; r.need = { kind: ev.help ? 'help' : ev.kind, message: ev.message }; if (this.single && this.steps[ev.index]) this.steps[ev.index].status = 'need'; this.autoFocus(); this.wake(); }
      else if (ev.type === 'resume') { r.status = 'run'; r.need = null; if (this.single && r.step && this.steps[r.step.index]?.status === 'need') this.steps[r.step.index].status = 'run'; this.autoFocus(); this.wake(); }
      else if (ev.type === 'help') { r.helping = true; }
      else if (ev.type === 'recover') { r.helping = false; r.recoveries.push(ev); }
      else if (ev.type === 'warn') this.warnings.add(ev.message);
      this.update();
    }
    onRowDone(r, res) {
      r.status = res.status === 'ok' ? 'ok' : res.status === 'aborted' ? 'stop' : 'fail';
      r.outputs = res.outputs || []; r.error = res.status === 'ok' ? null : res.status === 'aborted' ? null : res.error;
      r.fixes = res.fixes || []; r.durationMs = res.durationMs; r.lastFrame = res.lastFrame; r.destDir = res.destDir; r.need = null; r.helping = false;
      if (this.single && res.status === 'ok') this.steps.forEach((s) => { if (s.status !== 'skip') s.status = 'ok'; });
      if (this.single && res.status === 'failed' && Number.isInteger(res.failedIndex) && this.steps[res.failedIndex]) this.steps[res.failedIndex].status = 'fail';
      if (res.warning) this.warnings.add(res.warning);
      r.container?.remove(); r.container = null;
      if (this.manualFocus === r) this.manualFocus = null;
      this.autoFocus();
      this.wake();
    }
    pause(on) {
      if (this.state !== 'running') return;
      this.paused = !!on;
      if (on) toast('Pausado. Termino o cliente que já começou e espero você apertar “Continuar”.', { kind: 'info', ms: 4500 });
      this.autoFocus(); this.wake();
    }
    async stop({ confirm = true } = {}) {
      if (this.state !== 'running' || this.stopping) return true;
      if (confirm) {
        const ok = await TR.ui.confirm({
          title: 'Parar a execução?',
          text: this.single ? 'Eu paro agora. Se algum arquivo já foi salvo, ele continua na pasta.' : 'Eu paro agora. O que já terminou continua salvo, e os clientes que faltam ficam marcados como “não executado”.',
          ok: 'Parar', cancel: 'Continuar executando', danger: true,
        });
        if (!ok) return false;
      }
      this.stopping = true; this.stopped = true;
      for (const r of this.rows) {
        if (r.status === 'wait') r.status = 'stop';
        else if (r.job && !r.job.finished) r.job.abort();
      }
      this.update(); this.wake();
      return true;
    }

    /* ---------- the end ---------- */
    async complete() {
      if (this.state === 'done') return;
      this.state = 'done'; this.stopping = false;
      this.forgetCertPass?.(); this.certPass = null;
      this.durationMs = Date.now() - (this.t0 || Date.now());
      this.focused = null;
      const c = this.counts();
      const fixes = [];
      for (const r of this.rows) for (const f of r.fixes || []) if (!fixes.some((x) => x.index === f.index)) fixes.push(f);
      this.fixes = fixes;
      try { this.openDir = await baseFolder(this.task, this.dest); } catch { this.openDir = this.rows.find((r) => r.destDir)?.destDir || null; }
      const runRec = {
        id: TR.uid('r'), at: this.t0, by: TR.auth?.current?.()?.id || null, mode: this.single ? 'one' : 'batch',
        total: this.rows.length, ok: c.ok, fail: this.single ? this.rows.length - c.ok : c.fail, stopped: c.stop || undefined, durationMs: this.durationMs,
        rows: this.rows.map((r) => ({ label: r.label, status: r.status === 'ok' ? 'ok' : r.status === 'fail' ? 'fail' : 'stopped', outputs: (r.outputs || []).map((o) => o.path), error: r.status === 'stop' ? r.error || null : r.error })),
      };
      const keepHere = (flag) => demoRuns.set(this.task.id, [{ ...runRec, ...flag }, ...(demoRuns.get(this.task.id) || [])].slice(0, 50));
      if (this.task?.id && TR.desk?.demo) {
        // A simulation is not an execution: it never goes to the shared database (no history entry for the office,
        // no audit line, no runCount). It stays in this window, shown as "Simulação" in the history.
        keepHere({ demo: true });
      } else if (this.task?.id && TR.store?.readOnly) {
        // A Viewer's run really happened on this computer; only its history cannot be saved (PLAT-2). Keep it here.
        keepHere({ unsaved: true });
      } else if (this.task?.id) {
        try {
          if (TR.data?.runs?.add) await TR.data.runs.add(this.task.id, runRec); // also logs "executou …" (do not log twice)
          else TR.audit?.log?.('task.run', { targetType: 'task', targetId: this.task.id, targetName: this.task.title, areaId: this.task.areaId, summary: `executou para ${runRec.total} ${runRec.total === 1 ? 'cliente' : 'clientes'}` });
        } catch (e) {
          if (e?.code === 'read_only') keepHere({ unsaved: true }); // learned on this write: the run itself is not a failure
          else console.warn('[run] runs.add', e?.code || e?.message || e);
        }
      }
      this.unsaved = !!(this.task?.id && !TR.desk?.demo && demoRuns.get(this.task.id)?.[0]?.id === runRec.id);
      if (!this.single && this.source) { try { this.sheetOut = await writeResultSheet(this); } catch (e) { console.warn('[run] result sheet', e?.message || e); } }
      const body = this.single
        ? (c.ok ? `Task REC: terminei “${this.task.title}”.` : `Task REC: “${this.task.title}” não terminou. Abra o Task REC para ver o que houve.`)
        : `Task REC terminou “${this.task.title}”: ${plural(c.ok, 'concluída', 'concluídas')}${c.fail ? `, ${c.fail} com erro` : ''}${c.stop ? `, ${c.stop} não ${c.stop === 1 ? 'executado' : 'executados'}` : ''}.`;
      notify(body, { always: !this.single });
      if (currentBatch === this && !this.attached) currentBatch = null;
      this.renderSummary();
      this.update();
      TR.bus?.emit('run:done', { taskId: this.task.id, total: runRec.total, ok: runRec.ok, fail: runRec.fail });
    }
    renderSummary() {
      const c = this.counts(), n = this.rows.length;
      const allOk = c.ok === n;
      let title, ic, cls;
      if (allOk) { title = this.single ? 'Pronto! A tarefa foi executada.' : `Pronto! ${n === 1 ? 'O cliente foi concluído' : `Os ${n} clientes foram concluídos`}.`; ic = 'check'; cls = 'ok'; }
      else if (this.stopped) { title = 'Execução parada.'; ic = 'pause'; cls = 'stop'; }
      else if (c.ok) { title = `Terminou, mas ${plural(c.fail, 'cliente deu', 'clientes deram')} erro.`; ic = 'alert'; cls = 'warn'; }
      else { title = this.single ? 'A execução não deu certo.' : 'Nenhum cliente foi concluído.'; ic = 'alert'; cls = 'err'; }
      const parts = [];
      if (!this.single || !allOk) parts.push(plural(c.ok, 'concluída', 'concluídas'));
      if (c.fail) parts.push(`${c.fail} com erro`);
      if (c.stop) parts.push(`${c.stop} não ${c.stop === 1 ? 'executado' : 'executados'}`);
      parts.push(`levou ${fmtDur(this.durationMs)}`);
      const head = el('div', { class: 'rn-sum-head ' + cls }, el('span', { class: 'rn-sum-ic', html: icon(ic) }),
        el('div', {}, el('h2', { class: 'serif', text: title }), el('p', { class: 'muted', text: parts.join(' · ') })));
      const box = [head];
      /* single: what happened + file(s) */
      if (this.single) {
        const r = this.rows[0];
        if (r.status === 'fail' && r.error) box.push(el('div', { class: 'rn-err', html: TR.html`${icon('alert')}<span><b>O que aconteceu:</b> ${r.error}</span>` }));
        const outs = r.outputs || [];
        if (outs.length) {
          const list = el('div', { class: 'rn-files' });
          for (const o of outs) {
            const b = el('button', { type: 'button', class: 'btn btn-sm', html: TR.html`${icon('doc')}<span>Abrir</span>` });
            b.addEventListener('click', () => openPath(o.path));
            list.append(el('div', { class: 'rn-fileo' }, el('span', { class: 'rn-ic', html: icon('doc') }), el('span', { class: 'rn-lt', text: o.name }), deskOk() ? b : null));
          }
          box.push(list);
        }
        if (r.lastFrame) box.push(el('figure', { class: 'rn-last' }, el('img', { src: r.lastFrame, alt: 'Última tela do site' }), el('figcaption', { text: 'Como o site ficou no final' })));
      } else if (c.fail) {
        const list = el('div', { class: 'rn-errs' }, el('div', { class: 'rn-sub', text: 'O que deu errado' }));
        for (const r of this.rows.filter((x) => x.status === 'fail').slice(0, 8)) list.append(el('div', { class: 'rn-errl' }, el('b', { text: r.label }), document.createTextNode(': ' + (r.error || 'deu erro.'))));
        if (c.fail > 8) list.append(el('div', { class: 'muted', text: `e mais ${c.fail - 8}…` }));
        box.push(list);
      }
      if (this.unsaved) box.push(el('div', { class: 'rn-line rn-unsaved' }, el('span', { class: 'rn-ic', html: icon('info') }), el('span', { class: 'rn-lt', text: 'Você só tem acesso para ver o Task REC, então esta execução não ficou no histórico da empresa (só aparece nesta janela).' })));
      /* folder */
      const anyOut = this.rows.some((r) => (r.outputs || []).length);
      if (this.openDir && (anyOut || this.sheetOut)) {
        const b = el('button', { type: 'button', class: 'btn btn-sm', html: TR.html`${icon('folder')}<span>Abrir pasta</span>` });
        b.addEventListener('click', () => openPath(this.openDir));
        box.push(el('div', { class: 'rn-line rn-folder' }, el('span', { class: 'rn-ic rn-ic-folder', html: icon('folder') }), el('span', { class: 'rn-lt' }, 'Os arquivos estão em ', el('b', { text: this.openDir })), deskOk() ? b : null));
      }
      if (this.sheetOut) {
        const b = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', html: TR.html`${icon('sheet')}<span>Abrir planilha</span>` });
        b.addEventListener('click', () => openPath(this.sheetOut));
        box.push(el('div', { class: 'rn-line' }, el('span', { class: 'rn-ic rn-ic-sheet', html: icon('sheet') }), el('span', { class: 'rn-lt' }, 'Salvei também a planilha com o resultado de cada cliente: ', el('b', { text: TR.desk.path.basename(this.sheetOut) })), deskOk() ? b : null));
      }
      /* fixes */
      if (this.fixes.length && this.task.status !== 'draft' && TR.data?.tasks?.change && !TR.store?.readOnly) {
        const nb = el('div', { class: 'notebox rn-fix' });
        const save = el('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Salvar a correção' });
        const no = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: 'Agora não' });
        const nums = this.fixes.map((f) => f.index + 1).sort((a, b) => a - b);
        nb.append(el('span', { class: 'rn-fix-ic', html: icon('refresh') }), el('div', { class: 'rn-fix-t' },
          el('b', { text: 'Salvar a correção na tarefa?' }),
          el('p', { text: `O site tinha mudado ${nums.length === 1 ? `no passo ${nums[0]}` : `nos passos ${nums.join(', ')}`} e o Claude achou o caminho novo. Se você salvar, a próxima execução já vai direto, sem precisar pedir ajuda.` }),
          el('div', { class: 'row' }, save, no)));
        save.addEventListener('click', async () => {
          TR.ui.busy(save, true);
          try {
            const fresh = (await getTask(this.task.id)) || this.task;
            const patch = TR.exec.applyFixes(fresh, this.fixes);
            const ok = patch ? await TR.data.tasks.change(fresh.id, patch, { summary: TR.exec.fixSummary(fresh, this.fixes), ok: 'Sim, salvar' }) : false;
            if (ok) { Object.assign(this.task, patch); nb.replaceChildren(el('span', { class: 'rn-fix-ic', html: icon('check') }), el('span', { text: 'Correção salva. A próxima execução já vai direto.' })); nb.classList.add('saved'); }
          } catch (e) { toast(TR.ui.friendlyError ? TR.ui.friendlyError(e) : 'Não consegui salvar.', { kind: 'err' }); }
          finally { if (save.isConnected) TR.ui.busy(save, false); }
        });
        no.addEventListener('click', () => nb.remove());
        box.push(nb);
      }
      /* actions */
      const acts = el('div', { class: 'rn-acts' });
      const failed = this.rows.filter((r) => r.status === 'fail');
      const notRun = this.rows.filter((r) => r.status === 'stop');
      const again = (rows) => run.start({ task: this.task, mode: this.mode === 'batch' || rows.length > 1 ? 'batch' : 'one', rows: rows.map((r) => ({ label: r.label, values: r.values })), dest: this.dest, source: null });
      if (failed.length) { const b = el('button', { type: 'button', class: 'btn btn-primary', html: TR.html`${icon('refresh')}<span>Tentar de novo ${this.single ? '' : `os que deram erro (${failed.length})`}</span>` }); b.addEventListener('click', () => again(failed)); acts.append(b); }
      if (notRun.length && !this.single) { const b = el('button', { type: 'button', class: 'btn' + (failed.length ? '' : ' btn-primary'), html: TR.html`${icon('play')}<span>Executar os que faltaram (${notRun.length})</span>` }); b.addEventListener('click', () => again(notRun)); acts.append(b); }
      if (this.single && this.stopped) { const b = el('button', { type: 'button', class: 'btn btn-primary', html: TR.html`${icon('refresh')}<span>Executar de novo</span>` }); b.addEventListener('click', () => again(this.rows)); acts.append(b); }
      const newRun = el('button', { type: 'button', class: 'btn', html: TR.html`${icon('play')}<span>Nova execução</span>` });
      newRun.addEventListener('click', () => run.openExecute(this.task.id));
      const hist = el('button', { type: 'button', class: 'btn btn-ghost', html: TR.html`${icon('history')}<span>Execuções anteriores</span>` });
      hist.addEventListener('click', () => run.history(this.task.id));
      const back = el('button', { type: 'button', class: 'btn btn-ghost', html: TR.html`${icon('left')}<span>Voltar para a tarefa</span>` });
      back.addEventListener('click', () => openTask(this.task));
      acts.append(newRun, hist, back);
      box.push(acts);
      this.sum.replaceChildren(...box);
      this.sum.hidden = false;
    }
  }

  /* ---- result spreadsheet (batch from a spreadsheet): original columns + Resultado / Arquivo / Observação ---- */
  async function writeResultSheet(b) {
    const src = b.source;
    if (!src || !b.openDir) return null;
    const byIdx = new Map(b.rows.map((r) => [r.srcIndex, r]));
    const header = [...src.header, 'Resultado Task REC', 'Arquivo', 'Observação'];
    const data = src.rows.map((cells, i) => {
      const r = byIdx.get(i);
      const res = !r ? 'Não selecionado' : r.status === 'ok' ? 'Concluída' : r.status === 'fail' ? 'Erro' : 'Não executado';
      return [...src.header.map((_, ci) => cells[ci] ?? ''), res, (r?.outputs || []).map((o) => o.name).join(', '), r?.error || ''];
    });
    const base = String(src.name || 'Planilha').replace(/\.[a-z0-9]+$/i, '');
    const fs = TR.desk.fs;
    let bytes, ext;
    if (src.kind === 'xlsx' && window.XLSX?.utils) {
      const X = window.XLSX;
      const ws = X.utils.aoa_to_sheet([header, ...data]);
      const wb = X.utils.book_new();
      X.utils.book_append_sheet(wb, ws, 'Resultado');
      bytes = new Uint8Array(X.write(wb, { type: 'array', bookType: 'xlsx' }));
      ext = '.xlsx';
    } else {
      const q = (v) => { const s = String(v ?? ''); return /[;"\n\r,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      bytes = new TextEncoder().encode('﻿' + [header, ...data].map((r) => r.map(q).join(';')).join('\r\n') + '\r\n');
      ext = '.csv';
    }
    const name = TR.exec.fileName(`${base} - resultado {{data}} {{hora}}`, {}, ext);
    await fs.ensureDir(b.openDir);
    const path = await fs.uniquePath(b.openDir, name);
    await fs.writeBytes(path, bytes);
    return path;
  }

  /* ================================================================== view 'run' */
  TR.ui?.view?.('run', {
    fill: true,
    async render(root, params = {}) {
      let b = params.token ? batches.get(params.token) : null;
      if (!b && params.token && pending.has(params.token)) {
        const spec = pending.get(params.token);
        pending.delete(params.token);
        b = new Batch({ ...spec, token: params.token });
        batches.set(params.token, b);
        for (const [k, x] of batches) if (batches.size > 6 && x.state === 'done' && x !== b) batches.delete(k);
        b.start().catch((e) => { console.error('[run] batch', e); b.complete(); });
      }
      if (!b) {
        const task = await getTask(params.taskId);
        root.append(el('div', { class: 'page' }, TR.ui.empty({
          icon: 'play', title: 'Esta execução já terminou',
          text: 'Para executar de novo, abra a janela “Executar”. As execuções anteriores ficam no histórico da tarefa.',
          action: task ? { label: 'Executar', icon: 'play', onClick: () => run.openExecute(task.id) } : { label: 'Voltar para as áreas', icon: 'left', onClick: () => TR.ui.go('areas') },
        })));
        return;
      }
      currentBatch = b;
      b.attached = true;
      root.append(b.root);
      b.update();
    },
    async beforeLeave() {
      const b = currentBatch;
      if (!b || b.state !== 'running') return true;
      const ok = await TR.ui.confirm({
        title: 'Sair da tela de execução?',
        text: 'A execução ainda está andando. Se você sair desta tela, eu paro a execução. O que já terminou continua salvo.',
        ok: 'Parar e sair', cancel: 'Ficar aqui', danger: true,
      });
      if (!ok) return false;
      await b.stop({ confirm: false });
      return true;
    },
    leave() {
      const b = currentBatch;
      if (b) { b.attached = false; b.root.remove(); }
      currentBatch = null;
    },
  });

  /* ================================================================== history modal */
  run.history = async (taskId) => {
    const task = await getTask(taskId);
    const body = el('div', { class: 'rn-hist' }, el('div', { html: TR.ui.spinner('Carregando as execuções…') }));
    const m = TR.ui.modal({ title: task ? `Execuções de “${task.title}”` : 'Execuções', body, width: 760, cls: 'rn-hist-modal', actions: [{ label: 'Fechar', kind: 'ghost' }] });
    let list = [];
    try { list = (await TR.data?.runs?.list?.(task?.id || taskId, { limit: 200 })) || []; } catch (e) { console.warn('[run] history', e); }
    list = [...run.demoRuns(task?.id || taskId), ...list].sort((a, b) => (b.at || 0) - (a.at || 0));
    body.replaceChildren();
    if (!list.length) {
      body.append(TR.ui.empty({ icon: 'history', title: 'Ainda não houve execuções', text: 'Cada vez que alguém executar esta tarefa, aparece aqui: quando, quem executou e o resultado de cada cliente.' }));
      return m;
    }
    const who = (id) => { try { return TR.auth?.memberName?.(id) || ''; } catch { return ''; } };
    for (const r of list) {
      const rows = el('div', { class: 'rn-hrows', hidden: true });
      const rr = r.rows || [];
      const nStop = rr.length ? rr.filter((x) => x.status === 'stopped').length : r.stopped || 0;
      const nFail = rr.length ? rr.filter((x) => x.status === 'fail').length : r.fail || 0;
      for (const x of r.rows || []) {
        const st = x.status === 'ok' ? ['ok', 'Concluída'] : x.status === 'fail' ? ['err', 'Erro'] : ['rn-chip-dim', 'Não executado'];
        const files = el('span', { class: 'rn-hfiles' });
        for (const p of x.outputs || []) {
          const name = TR.desk?.path ? TR.desk.path.basename(p) : String(p).split(/[\\/]/).pop();
          if (deskOk()) { const b = el('button', { type: 'button', class: 'linkish', text: name, title: p }); b.addEventListener('click', () => openPath(p)); files.append(b); }
          else files.append(el('span', { text: name, title: p }));
        }
        rows.append(el('div', { class: 'rn-hrow' }, el('span', { class: 'chip ' + st[0], text: st[1] }), el('b', { text: x.label || '—' }), files, x.error && x.error !== 'Não executado' ? el('span', { class: 'rn-herr', text: x.error }) : null));
      }
      const head = el('button', { type: 'button', class: 'rn-hhead', 'aria-expanded': 'false' },
        el('span', { class: 'rn-hwhen' }, el('b', { text: TR.fmt.dateTime(r.at) }), el('small', { class: 'muted', text: TR.fmt.rel(r.at) })),
        el('span', { class: 'rn-hwho', text: who(r.by) }),
        el('span', { class: 'rn-hmode', text: r.mode === 'batch' || r.total > 1 ? plural(r.total, 'cliente', 'clientes') : '1 cliente' }),
        el('span', { class: 'rn-hres' }, r.demo ? el('span', { class: 'chip rn-chip-sim', text: 'Simulação', title: 'Execução de demonstração: não fica no histórico da empresa.' }) : null,
          r.unsaved ? el('span', { class: 'chip rn-chip-sim', text: 'Só nesta janela', title: 'Você só tem acesso para ver o Task REC: esta execução não fica no histórico da empresa.' }) : null,
          r.ok ? el('span', { class: 'chip ok', text: plural(r.ok, 'concluída', 'concluídas') }) : null, nFail ? el('span', { class: 'chip err', text: `${nFail} com erro` }) : null,
          nStop ? el('span', { class: 'chip rn-chip-dim', text: `${nStop} não ${nStop === 1 ? 'executado' : 'executados'}` }) : null),
        el('span', { class: 'rn-hdur muted', text: r.durationMs ? fmtDur(r.durationMs) : '' }),
        el('span', { class: 'rn-hchev', html: icon('down') }));
      head.addEventListener('click', () => { rows.hidden = !rows.hidden; head.setAttribute('aria-expanded', rows.hidden ? 'false' : 'true'); });
      body.append(el('div', { class: 'rn-hitem' }, head, rows));
    }
    return m;
  };
})();
