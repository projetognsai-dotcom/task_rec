// Task REC engine — script runner. Replays a Script with {{var}} values: resolves each target with
// fallbacks, waits and retries, stops for the person when a human check appears (run.need → run.continue),
// asks the app/Claude when a target cannot be found (run.help → run.resolve), saves downloads with the
// file-name pattern, produces the output (download/pdf/screenshot) and checks success.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emit, err, log, toProtoError } from './proto.mjs';
import { getSession } from './session.mjs';
import { resolveTarget, refLocator, describeLocator, perform, detectNeed, snapshot, NEED_MSG, withNav } from './dom.mjs';
import { subst, varsIn, hasVar, sanitizeFileName, uniquePath, ensureDir, sleep, lightStep, describeStep, isWebUrl } from './util.mjs';
import { savePdf } from './pdf.mjs';

class Aborted extends Error { constructor(reason) { super('aborted'); this.reason = reason; } }
class StepError extends Error { constructor(code, message) { super(message); this.code = code; } }

const SUBMITTY = new Set(['click', 'press', 'download']);

export class Runner {
  constructor(session, { script, vars, options, vault }) {
    this.s = session;
    this.script = script;
    this.vars = vars && typeof vars === 'object' ? vars : {};
    const o = options || {};
    this.stepTimeout = Math.max(1000, Math.min(+o.stepTimeout || 15000, 180000));
    this.retries = Math.max(0, Math.min(Number.isInteger(o.retries) ? o.retries : 2, 5));
    this.needTimeout = Math.max(10000, +o.needTimeout || 30 * 60000);
    this.downloadsDir = o.downloadsDir || session.downloadsDir || path.join(os.tmpdir(), 'taskrec-downloads');
    this.fileNamePattern = o.fileName || (script.output && script.output.fileName) || null;
    this.vault = vault;
    this.id = 'run' + Date.now().toString(36);
    this.outputs = [];
    this.fixes = [];
    this.extracted = {};
    this.finished = false;
    this.aborted = null;
    this.waiter = null;
    this.pdfResponse = null;
    this.handledNeeds = new Set();
  }

  /* ---------- helpers ---------- */
  ev(name, data) { emit(name, { sessionId: this.s.id, runId: this.id, ...data }); }
  checkAbort() { if (this.aborted) throw new Aborted(this.aborted); }

  fileNameFor(suggested) {
    const ext = path.extname(suggested || '') || '';
    if (!this.fileNamePattern) return sanitizeFileName(suggested || 'arquivo');
    let name = sanitizeFileName(subst(this.fileNamePattern, this.vars));
    if (!path.extname(name) && ext) name += ext;
    return name;
  }
  onDownload(out) {
    if (out) this.outputs.push({ path: out.path, name: out.name, kind: 'download' });
  }

  wait(kind, index) {
    this.checkAbort();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiter = null; reject(new StepError('NEED_TIMEOUT', 'Fiquei esperando muito tempo e parei.')); }, this.needTimeout);
      this.waiter = { kind, index, resolve: (v) => { clearTimeout(timer); this.waiter = null; resolve(v); }, reject: (e) => { clearTimeout(timer); this.waiter = null; reject(e); } };
    });
  }

  continue() {
    if (!this.waiter) return false;
    if (this.waiter.kind === 'help') this.waiter.resolve({ action: 'retry' }); else this.waiter.resolve(true);
    return true;
  }
  resolve(index, fix) {
    if (!this.waiter || this.waiter.kind !== 'help') return false;
    if (Number.isInteger(index) && index !== this.waiter.index) return false;
    this.waiter.resolve(fix || { action: 'retry' });
    return true;
  }
  abort(reason = 'aborted') {
    if (this.finished) return false;
    this.aborted = reason;
    if (this.waiter) this.waiter.reject(new Aborted(reason));
    return true;
  }

  async need(index, kind, message, box) {
    this.ev('run.need', { index, kind, message: message || NEED_MSG[kind] || NEED_MSG.unknown, box: box || null });
    await this.wait('need', index);
    this.checkAbort();
    await this.s.page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
  }

  stepView(step) {
    // Step with {{vars}} applied (the original script is never modified).
    const t = step.target ? { ...step.target } : null;
    if (t) for (const k of ['name', 'label', 'placeholder', 'text', 'css']) if (typeof t[k] === 'string') t[k] = subst(t[k], this.vars);
    let value = step.value;
    if (typeof value === 'string') value = subst(value, this.vars);
    else if (value && typeof value === 'object' && !Array.isArray(value)) value = { ...value, label: subst(value.label, this.vars), value: subst(value.value, this.vars) };
    return { ...step, target: t, value, url: typeof step.url === 'string' ? subst(step.url, this.vars) : step.url };
  }

  missingVars() {
    const names = new Set();
    const scan = (v) => { if (typeof v === 'string') varsIn(v).forEach((n) => names.add(n)); else if (v && typeof v === 'object') Object.values(v).forEach(scan); };
    for (const st of this.script.steps || []) { if (st.action === 'goto') scan(st.url); scan(st.value); scan(st.target); }
    scan(this.script.startUrl);
    if (this.script.success) scan(this.script.success);
    return [...names].filter((n) => !hasVar(this.vars, n));
  }

  /* ---------- locating with fallbacks, needs and help ---------- */
  async locate(index, st, { optional } = {}) {
    let target = st.target;
    for (let round = 0; round < 50; round++) {
      this.checkAbort();
      const r = await resolveTarget(this.s, target, { timeout: optional ? Math.min(3000, this.stepTimeout) : this.stepTimeout, isAborted: () => !!this.aborted });
      this.checkAbort();
      if (r) { this.via = r.strategy; return r; }
      if (optional) return null;
      const need = await detectNeed(this.s).catch(() => null);
      if (need && !this.handledNeeds.has(`${index}:${need.kind}`)) {
        this.handledNeeds.add(`${index}:${need.kind}`);
        await this.need(index, need.kind, need.message, need.box);
        continue;
      }
      this.ev('run.step', { index, status: 'retry', message: 'Não achei este ponto na página. Pedindo ajuda…' });
      const snap = await snapshot(this.s).catch(() => null);
      this.ev('run.help', { index, step: lightStep(st), snapshot: snap, reason: 'not_found', message: `Não achei ${describeStep(st).replace(/^\w/, (c) => c.toLowerCase())}.` });
      const fix = await this.wait('help', index);
      this.checkAbort();
      if (!fix || fix.action === 'retry') continue;
      if (fix.action === 'skip') return { skipped: true };
      if (fix.ref) {
        const { loc, frame } = refLocator(this.s, fix.ref);
        if ((await loc.count()) === 1) {
          const d = await describeLocator(this.s, loc, frame).catch(() => null);
          if (d) { await d.handle.dispose().catch(() => {}); this.fixes.push({ index, newTarget: d.target }); }
          this.via = 'help-ref';
          return { loc, frame, strategy: 'help-ref', newTarget: d && d.target };
        }
        continue;
      }
      if (fix.target && typeof fix.target === 'object') {
        target = { ...fix.target };
        this.fixes.push({ index, newTarget: fix.target });
        continue;
      }
    }
    throw new StepError('NOT_FOUND', 'Não consegui achar este ponto na página.');
  }

  async waitDownload(before, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      this.checkAbort();
      if (this.s.downloadsSaved > before) return true;
      await sleep(150);
    }
    return this.s.downloadsSaved > before;
  }

  async savePdfResponse() {
    const r = this.pdfResponse;
    if (!r) return false;
    try {
      const body = await r.body();
      const dir = ensureDir(this.downloadsDir);
      let suggested = 'documento.pdf';
      try { suggested = decodeURIComponent(path.basename(new URL(r.url()).pathname)) || suggested; } catch { /* default */ }
      if (!/\.pdf$/i.test(suggested)) suggested += '.pdf';
      const p = uniquePath(dir, this.fileNameFor(suggested));
      fs.writeFileSync(p, body);
      this.outputs.push({ path: p, name: path.basename(p), kind: 'download' });
      this.ev('download', { path: p, name: path.basename(p) });
      this.pdfResponse = null;
      return true;
    } catch (e) { log('warn', 'inline pdf save failed', e.message); return false; }
  }

  /* ---------- one step ---------- */
  async execStep(index, raw) {
    const st = this.stepView(raw);
    const page = () => this.s.page;
    const timeout = this.stepTimeout;
    switch (st.action) {
      case 'goto': {
        const url = st.url || st.value;
        if (!url) return;
        if (!isWebUrl(url)) throw new StepError('BAD_URL', 'Este passo manda abrir um endereço que não é de um site. Eu só abro endereços que começam com http:// ou https://.');
        const dlBefore = this.s.downloadsStarted; const savedBefore = this.s.downloadsSaved;
        await page().goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(timeout, 30000) }).catch(async (e) => {
          // The address is a file: Chromium aborts the navigation and downloads it instead.
          if (/ERR_ABORTED|Download is starting/i.test(String(e && e.message))) {
            await sleep(800);
            if (this.s.downloadsStarted > dlBefore) { await this.waitDownload(savedBefore, Math.max(timeout, 20000)); return; }
          }
          const pe = toProtoError(e);
          if (pe.code === 'CERT_ERROR') { await this.need(index, 'cert', NEED_MSG.cert); return; }
          throw new StepError(pe.code, pe.message);
        });
        await page().waitForLoadState('load', { timeout: 8000 }).catch(() => {});
        return;
      }
      case 'wait': {
        if (st.target) { const r = await this.locate(index, st); if (r && r.loc) await r.loc.waitFor({ state: 'visible', timeout }); return; }
        if (typeof st.value === 'string' && st.value && !/^\d+$/.test(st.value)) { await page().getByText(st.value).first().waitFor({ state: 'visible', timeout: +st.timeout || timeout * 2 }); return; }
        await sleep(Math.max(0, Math.min(+st.value || 1000, 120000)));
        return;
      }
      case 'human': {
        const k = (st.human && st.human.kind) || 'unknown';
        await this.need(index, k, (st.human && st.human.message) || NEED_MSG[k], st.box || null);
        return;
      }
      case 'checkpoint': {
        if (typeof st.value === 'string' && st.value) {
          const ok = await page().getByText(st.value).first().waitFor({ state: 'visible', timeout }).then(() => true, () => false);
          if (!ok) throw new StepError('CHECK_FAILED', `Não apareceu na tela o texto esperado: “${st.value}”.`);
          return;
        }
        if (st.target) {
          const r = await this.locate(index, st);
          if (r && r.loc) this.extracted[st.name || `passo${index + 1}`] = String(await r.loc.innerText({ timeout }).catch(() => '')).trim().slice(0, 500);
        }
        return;
      }
      case 'scroll': {
        if (st.target) { const r = await this.locate(index, st, { optional: true }); if (r && r.loc) await r.loc.scrollIntoViewIfNeeded({ timeout }); return; }
        const v = st.value && typeof st.value === 'object' ? st.value : { dy: +st.value || 500 };
        await page().mouse.wheel(+v.dx || 0, +v.dy || 0);
        return;
      }
      case 'press':
        if (!st.target) { await withNav(page(), () => page().keyboard.press(String(st.value || 'Enter'))); return; }
        break;
      default: break;
    }

    if (SUBMITTY.has(st.action)) {
      const need = await detectNeed(this.s, 'captcha').catch(() => null);
      if (need && !this.handledNeeds.has(`${index}:captcha`)) {
        this.handledNeeds.add(`${index}:captcha`);
        await this.need(index, 'captcha', need.message, need.box);
      }
    }

    const secret = st.action === 'fillSecret' || (st.secret && typeof st.secret === 'object' && st.secret.itemId);
    if (!st.target) throw new StepError('BAD_STEP', 'Este passo não diz onde agir.');
    const r = await this.locate(index, st, { optional: !!st.optional });
    if (!r) { this.ev('run.step', { index, status: 'ok', message: 'Passo opcional pulado (não apareceu).', skipped: true }); return 'skipped'; }
    if (r.skipped) return 'skipped';
    const { loc } = r;
    await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});

    if (secret) {
      const sec = st.secret && typeof st.secret === 'object' ? st.secret : null;
      if (sec && sec.itemId && this.vault) {
        for (;;) {
          try { await this.vault.fillLocator(loc, sec.itemId, sec.field || st.secretField || 'password'); break; } catch (e) {
            if (e && e.code === 'VAULT_LOCKED') { await this.need(index, 'vault', NEED_MSG.vault); continue; }
            throw e;
          }
        }
      } else {
        const b = await loc.boundingBox().catch(() => null);
        await loc.focus().catch(() => {});
        await this.need(index, 'login', NEED_MSG.login, b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } : null);
      }
      return;
    }

    if (st.action === 'download') {
      const before = this.s.downloadsSaved;
      await perform(this.s.page, 'click', loc, st, timeout);
      const got = await this.waitDownload(before, Math.max(timeout, 20000));
      if (!got && !(await this.savePdfResponse())) throw new StepError('NO_DOWNLOAD', 'Cliquei para baixar, mas nenhum arquivo foi baixado.');
      return;
    }
    if (st.action === 'upload') {
      const files = st.value; // a path (usually from a {{variável}}); recorded file names are only descriptive
      if (!files || (Array.isArray(files) && !files.length)) throw new StepError('BAD_STEP', 'Falta o arquivo para enviar.');
      await perform(this.s.page, 'upload', loc, { files }, timeout);
      return;
    }
    await perform(this.s.page, st.action, loc, st, timeout);
  }

  /* ---------- whole run ---------- */
  async run() {
    const started = Date.now();
    let status = 'ok'; let error = null; let errorCode = null; let failedIndex = null;
    const onResp = (resp) => {
      try {
        if (resp.request().isNavigationRequest() && /application\/pdf/i.test(resp.headers()['content-type'] || '') && !/attachment/i.test(resp.headers()['content-disposition'] || '')) this.pdfResponse = resp;
      } catch { /* ignore */ }
    };
    this.s.page.on('response', onResp);
    try {
      const missing = this.missingVars();
      if (missing.length) throw new StepError('MISSING_VARS', `Falta o valor de: ${missing.map((m) => `“${m}”`).join(', ')}.`);
      const steps = Array.isArray(this.script.steps) ? this.script.steps : [];
      if (this.script.startUrl && (!steps.length || steps[0].action !== 'goto')) {
        if (!isWebUrl(subst(this.script.startUrl, this.vars))) throw new StepError('BAD_URL', 'O endereço inicial da tarefa não é de um site. Eu só abro endereços que começam com http:// ou https://.');
        await this.s.page.goto(subst(this.script.startUrl, this.vars), { waitUntil: 'domcontentloaded', timeout: Math.max(this.stepTimeout, 30000) });
        await this.s.page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
      }
      for (let i = 0; i < steps.length; i++) {
        this.checkAbort();
        const raw = steps[i] || {};
        this.ev('run.step', { index: i, status: 'running', message: raw.desc || describeStep(this.stepView(raw)) });
        let attempt = 0;
        for (;;) {
          try {
            this.via = null;
            const res = await this.execStep(i, raw);
            if (res !== 'skipped') this.ev('run.step', { index: i, status: 'ok', message: 'Feito.', ...(this.via ? { via: this.via } : {}) });
            break;
          } catch (e) {
            if (e instanceof Aborted) throw e;
            const code = e.code || toProtoError(e).code;
            const retryable = !['MISSING_VARS', 'BAD_STEP', 'BAD_URL', 'NEED_TIMEOUT', 'CHECK_FAILED', 'VAULT_NOT_INSTALLED', 'VAULT_ERROR', 'VAULT_ORIGIN', 'VAULT_FIELD'].includes(code);
            if (retryable && attempt < this.retries) {
              attempt++;
              this.ev('run.step', { index: i, status: 'retry', message: `Tentando de novo (${attempt} de ${this.retries})…` });
              await sleep(600 * attempt);
              continue;
            }
            failedIndex = i;
            // A new target found for a step that then failed is not a correction: never report it to be saved
            // (e.g. a password step pointed at an ordinary text box is refused by the vault and must not stick).
            this.fixes = this.fixes.filter((f) => f.index !== i);
            const msg = e instanceof StepError || e.code ? e.message : toProtoError(e).message;
            this.ev('run.step', { index: i, status: 'failed', message: msg });
            throw Object.assign(new StepError(code || 'STEP_FAILED', msg), { index: i });
          }
        }
      }
      await this.produceOutput();
      await this.checkSuccess();
    } catch (e) {
      if (e instanceof Aborted) { status = 'aborted'; error = e.reason === 'closed' ? 'A janela do navegador foi fechada.' : 'Execução parada.'; errorCode = 'ABORTED'; } else {
        status = 'failed';
        errorCode = e.code || 'FAILED';
        error = e instanceof StepError || e.code ? e.message : toProtoError(e).message;
        if (Number.isInteger(e.index)) failedIndex = e.index;
      }
    } finally {
      try { this.s.page && this.s.page.off('response', onResp); } catch { /* ignore */ }
    }
    this.finished = true;
    if (this.s.run === this) this.s.run = null;
    let url = null, title = null;
    try { url = this.s.page.url(); title = await this.s.page.title(); } catch { /* closed */ }
    this.extracted.url = url; this.extracted.title = title;
    this.ev('run.done', { status, outputs: this.outputs, extracted: this.extracted, error, errorCode, failedIndex, fixes: this.fixes, durationMs: Date.now() - started });
  }

  async produceOutput() {
    const out = this.script.output || { kind: 'none' };
    const kind = out.kind || 'none';
    if (kind === 'download') {
      if (this.outputs.some((o) => o.kind === 'download')) return;
      if (this.s.downloadsStarted > this.s.downloadsSaved) await this.waitDownload(this.s.downloadsSaved, Math.max(this.stepTimeout, 30000));
      if (this.outputs.some((o) => o.kind === 'download')) return;
      if (await this.savePdfResponse()) return;
      throw new StepError('NO_DOWNLOAD', 'A tarefa terminou, mas nenhum arquivo foi baixado.');
    }
    if (kind === 'pdf' || kind === 'screenshot') {
      const dir = ensureDir(this.downloadsDir);
      const ext = kind === 'pdf' ? '.pdf' : '.png';
      let name = sanitizeFileName(subst(this.fileNamePattern || (kind === 'pdf' ? 'Resultado {{data}}' : 'Tela {{data}} {{hora}}'), this.vars));
      if (path.extname(name).toLowerCase() !== ext) name += ext;
      const p = uniquePath(dir, name);
      if (kind === 'pdf') await savePdf(this.s, p);
      else await this.s.page.screenshot({ path: p, fullPage: true, timeout: 30000 });
      this.outputs.push({ path: p, name: path.basename(p), kind });
    }
  }

  async checkSuccess() {
    const sc = this.script.success;
    if (!sc) return;
    const page = this.s.page;
    if (sc.text) {
      const text = subst(sc.text, this.vars);
      const ok = await page.getByText(text).first().waitFor({ state: 'visible', timeout: this.stepTimeout }).then(() => true, async () => {
        const main = page.mainFrame();
        await this.s.ensureLib(main);
        return main.evaluate((t) => window.__tr.hasText(t), text).catch(() => false);
      });
      if (!ok) throw new StepError('CHECK_FAILED', `A tarefa terminou, mas não apareceu o resultado esperado: “${text}”.`);
      this.extracted.successText = text;
    }
    if (sc.url) {
      const want = subst(sc.url, this.vars);
      const url = page.url();
      let ok;
      if (want.includes('*')) {
        const re = new RegExp('^' + want.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
        ok = re.test(url);
      } else ok = url.includes(want);
      if (!ok) throw new StepError('CHECK_FAILED', 'A tarefa terminou numa página diferente da esperada.');
    }
  }
}

export function makeRunCommands({ vault }) {
  return {
    async 'run.start'(a) {
      const s = getSession(a.sessionId);
      if (s.run && !s.run.finished) throw err('BUSY', 'Esta janela já está executando uma tarefa.');
      if (s.rec) throw err('BUSY', 'Esta janela está gravando. Conclua a gravação antes de executar.');
      const script = a.script;
      if (!script || !Array.isArray(script.steps)) throw err('BAD_ARGS', 'O roteiro da tarefa está vazio ou com defeito.');
      const r = new Runner(s, { script, vars: a.vars, options: a.options, vault });
      s.run = r;
      r.run().catch((e) => log('error', 'runner crashed', e));
      return { started: true, runId: r.id, steps: script.steps.length };
    },
    async 'run.continue'(a) {
      const s = getSession(a.sessionId);
      return { ok: !!(s.run && s.run.continue()) };
    },
    async 'run.resolve'(a) {
      const s = getSession(a.sessionId);
      const fix = a.fix || {};
      return { ok: !!(s.run && s.run.resolve(Number.isInteger(a.index) ? a.index : undefined, fix)) };
    },
    async 'run.abort'(a) {
      const s = getSession(a.sessionId);
      return { ok: !!(s.run && s.run.abort('aborted')) };
    },
    async 'run.status'(a) {
      const s = getSession(a.sessionId);
      const r = s.run;
      return r ? { running: !r.finished, runId: r.id, waiting: r.waiter ? { kind: r.waiter.kind, index: r.waiter.index } : null, outputs: r.outputs } : { running: false };
    },
  };
}

