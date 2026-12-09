// Task REC engine — recorder ("Eu mostro como faz"). The in-page library (pagelib) listens to the
// person's clicks, typing, selections and key presses and calls the binding window.__trRec; this module
// turns those events into Steps (robust target + element box + screenshot) and emits `rec.step`.
// The injected bar "● Gravando — Concluir gravação" emits `rec.done` when clicked.
// Password fields are never read: they become {action:'fillSecret', secret:true, value:null}.
import { emit, err, log } from './proto.mjs';
import { getSession } from './session.mjs';
import { frameOffset, frameSpec, makeStep, NEED_MSG } from './dom.mjs';
import { toastText } from './util.mjs';

const HUMAN_MSG = {
  captcha: NEED_MSG.captcha,
  code: NEED_MSG.code,
};
const TYPED = new Set(['typed', 'auto_bookmark', 'generated', 'keyword', 'keyword_generated', 'auto_toplevel', 'manual_subframe_never']);

function sameTarget(a, b) {
  if (!a || !b) return false;
  return a.css === b.css && JSON.stringify(a.frame || null) === JSON.stringify(b.frame || null);
}

export class Recorder {
  constructor(session, opts = {}) {
    this.s = session;
    this.opts = opts;
    this.steps = [];
    this.active = true;
    this.startedAt = Date.now();
    this.shots = new Map();
    this.chain = Promise.resolve();
    this.pos = 'top';
    this.lastActionAt = 0;
    this.expected = null;
    this.lastUrl = null;
  }

  hello() { return { active: this.active, startedAt: this.startedAt, count: this.steps.length, pos: this.pos }; }

  enqueue(fn) {
    this.chain = this.chain.then(fn).catch((e) => log('warn', 'recorder:', e && e.message));
    return this.chain;
  }

  async start() {
    for (const page of this.s.context.pages()) {
      for (const f of page.frames()) {
        if (!(await this.s.ensureLib(f))) continue;
        await f.evaluate((st) => window.__tr.rec.start(st), this.hello()).catch(() => {});
      }
    }
    const page = this.s.page;
    const url = page ? page.url() : '';
    if (/^(https?|file):/i.test(url)) {
      this.lastUrl = url;
      this.enqueue(async () => this.push({ action: 'goto', url }, await this.captureHidden(page), null, page));
    }
  }

  /** Screenshot with the recording bar hidden (the page already hid it for pointer/keyboard events). */
  async capture(page, flashBox) {
    try {
      return await this.s.captureJpeg(page);
    } catch { return null; } finally {
      page.mainFrame().evaluate((b) => window.__tr && window.__tr.rec.show(b), flashBox || null).catch(() => {});
    }
  }

  async captureHidden(page) {
    await page.mainFrame().evaluate(() => window.__tr && window.__tr.rec.hide()).catch(() => {});
    return this.capture(page);
  }

  onEvent(source, p) {
    if (!this.active) return { active: false };
    const page = source.page;
    const frame = source.frame;
    if (!page) return { ok: false };
    switch (p.t) {
      case 'down': {
        this.lastActionAt = Date.now();
        const offP = frameOffset(frame);
        const shotP = offP.then((off) => this.capture(page, p.box && off ? { ...p.box, x: p.box.x + off.x, y: p.box.y + off.y } : null));
        this.shots.set(p.seq, shotP);
        if (this.shots.size > 30) this.shots.delete(this.shots.keys().next().value);
        return { ok: true };
      }
      case 'click': case 'press': case 'fill': case 'select': case 'check': case 'human': case 'upload': {
        this.lastActionAt = Date.now();
        const offP = frameOffset(frame);
        const shotP = p.seq && this.shots.has(p.seq) ? this.shots.get(p.seq) : offP.then((off) => this.capture(page, p.box && off ? { ...p.box, x: p.box.x + off.x, y: p.box.y + off.y } : null));
        this.enqueue(async () => {
          const [shot, off] = await Promise.all([shotP, offP]);
          this.fromEvent(p, page, frame, shot, off || { x: 0, y: 0 });
        });
        // `hold`: the page waits for the screenshot before submitting the form (Enter key).
        return p.hold ? shotP.then(() => ({ ok: true }), () => ({ ok: true })) : { ok: true };
      }
      case 'done':
        this.enqueue(() => this.finish('done'));
        return { ok: true };
      case 'pos':
        this.pos = p.pos === 'bottom' ? 'bottom' : 'top';
        return { ok: true };
      default:
        return { ok: false };
    }
  }

  fromEvent(p, page, frame, shot, off) {
    const d = p.d || null;
    const vp = page.viewportSize() || this.s.viewport;
    const box = p.box ? { x: p.box.x + off.x, y: p.box.y + off.y, w: p.box.w, h: p.box.h, vw: vp.width, vh: vp.height } : null;
    const target = d ? { role: d.role, name: d.name, label: d.label, placeholder: d.placeholder, text: d.text, css: d.css, nth: d.nth, frame: frameSpec(frame) } : null;
    if (target && d.short && d.name) target.short = d.short; // display only (step text); never used to find the element
    let step;
    switch (p.t) {
      case 'click': step = { action: 'click', target }; break;
      case 'fill':
        if (p.secret) {
          step = { action: 'fillSecret', target, value: null, secret: p.itemId ? { itemId: String(p.itemId), field: p.field || 'password' } : true, secretField: p.field || 'password' };
        } else {
          step = { action: 'fill', target, value: String(p.value ?? '') };
        }
        break;
      case 'select': step = { action: 'select', target, value: p.value || null }; break;
      case 'check': step = { action: 'check', target, value: !!p.checked }; break;
      case 'press': step = { action: 'press', target, value: String(p.key || 'Enter') }; break;
      case 'upload': step = { action: 'upload', target, value: null, files: Array.isArray(p.names) ? p.names.map(String).slice(0, 10) : [] }; break;
      case 'human': step = { action: 'human', target, human: { kind: p.kind === 'code' ? 'code' : 'captcha', message: HUMAN_MSG[p.kind] || HUMAN_MSG.captcha } }; break;
      default: return;
    }
    const last = this.steps[this.steps.length - 1];
    // Typing again in the same field right after: update that step instead of adding another one.
    if (step.action === 'fill' && last && last.action === 'fill' && sameTarget(last.target, step.target)) {
      last.value = step.value; last.box = box || last.box;
      if (shot && this.opts.shots !== false) last.shot = shot;
      last.desc = makeStep({ ...last, desc: null }).desc;
      emit('rec.step', { sessionId: this.s.id, step: last, index: this.steps.length - 1, count: this.steps.length, updated: true });
      return;
    }
    if (step.action === 'human' && last && last.action === 'human' && last.human?.kind === step.human.kind) return;
    if (step.action === 'fillSecret' && last && last.action === 'fillSecret' && sameTarget(last.target, step.target)) return;
    this.push(step, shot, box, page);
  }

  push(o, shot, box, page) {
    const step = makeStep({ ...o, box, url: o.url || (page ? page.url() : null), shot: this.opts.shots === false ? null : shot });
    this.steps.push(step);
    const n = this.steps.length;
    emit('rec.step', { sessionId: this.s.id, step, index: n - 1, count: n });
    this.ui(page, { count: n, toast: { a: `Passo ${n} gravado:`, b: toastText(step) } });
    return step;
  }

  ui(page, o) {
    if (!page) return;
    page.mainFrame().evaluate((x) => window.__tr && window.__tr.rec.update(x), o).catch(() => {});
  }

  /** A navigation the person started by typing in the address bar (or a bookmark) becomes a goto step. */
  async onNavigation(page) {
    if (!this.active) return;
    const url = page.url();
    if (!/^(https?|file):/i.test(url)) return;
    if (this.expected && Date.now() - this.expected.at < 20000) return; // page.goto from the app: recorded by recordGoto
    let typed = null;
    try {
      const c = await this.s.cdp(page);
      const h = await c.send('Page.getNavigationHistory');
      const e = h.entries[h.currentIndex];
      if (e && e.url === url) typed = TYPED.has(e.transitionType);
    } catch { /* not available */ }
    if (typed === null) typed = Date.now() - this.lastActionAt > 3000;
    if (!typed || url === this.lastUrl) return;
    this.lastUrl = url;
    await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
    this.enqueue(async () => this.push({ action: 'goto', url }, await this.captureHidden(page), null, page));
  }

  expectGoto(url) { this.expected = { url, at: Date.now() }; }

  async recordGoto(page) {
    this.expected = null;
    if (!this.active) return;
    const url = page.url();
    if (!/^(https?|file):/i.test(url)) return;
    this.lastUrl = url;
    this.lastActionAt = Date.now();
    await this.enqueue(async () => this.push({ action: 'goto', url }, await this.captureHidden(page), null, page));
  }

  onDownload(out) {
    if (!this.active) return;
    this.enqueue(() => {
      for (let i = this.steps.length - 1; i >= 0 && i >= this.steps.length - 3; i--) {
        const st = this.steps[i];
        if (st.action === 'click' && Date.now() - st.at < 20000) {
          st.action = 'download';
          st.download = { suggested: out.suggested || out.name };
          st.desc = makeStep({ ...st, desc: null }).desc;
          emit('rec.step', { sessionId: this.s.id, step: st, index: i, count: this.steps.length, updated: true });
          return;
        }
      }
    });
  }

  async status() {
    let doneButton = null;
    try { doneButton = await this.s.page.mainFrame().evaluate(() => window.__tr && window.__tr.rec.doneBox()); } catch { /* ignore */ }
    return { active: this.active, count: this.steps.length, startedAt: this.startedAt, pos: this.pos, doneButton };
  }

  /** Ends the recording. reason: 'done' (person clicked the bar), 'stop' (rec.stop), 'closed'. */
  finish(reason) {
    if (!this.active) return this.steps;
    this.active = false;
    if (this.s.rec === this) this.s.rec = null;
    for (const page of this.s.context.pages()) {
      for (const f of page.frames()) f.evaluate(() => window.__tr && window.__tr.rec.stop()).catch(() => {});
    }
    if (reason !== 'stop') emit('rec.done', { sessionId: this.s.id, steps: this.steps, reason });
    return this.steps;
  }

  async stop() {
    await this.chain;
    return this.finish('stop');
  }
}

export function makeRecCommands() {
  return {
    async 'rec.start'(a) {
      const s = getSession(a.sessionId);
      if (s.run && !s.run.finished) throw err('BUSY', 'Esta janela está executando uma tarefa agora.');
      if (s.rec) return { started: true, already: true };
      s.rec = new Recorder(s, { shots: a.shots !== false });
      await s.rec.start();
      return { started: true, startedAt: s.rec.startedAt };
    },
    async 'rec.stop'(a) {
      const s = getSession(a.sessionId);
      if (!s.rec) return { steps: [] };
      const steps = await s.rec.stop();
      return { steps: a.withShots === false ? steps.map(({ shot, ...x }) => x) : steps };
    },
    async 'rec.status'(a) {
      const s = getSession(a.sessionId);
      return s.rec ? s.rec.status() : { active: false, count: 0 };
    },
  };
}
