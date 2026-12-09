// Task REC engine — browser sessions: open/close, pages, downloads, dialogs, live view (CDP screencast)
// and input forwarding from the live view.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emit, err, log, addSecret } from './proto.mjs';
import { launchBrowser } from './browsers.mjs';
import { PAGE_LIB } from './pagelib.mjs';
import { sanitizeFileName, uniquePath, ensureDir, sleep, isWebUrl } from './util.mjs';

export const sessions = new Map();
let seq = 0;
const RUN_TAG = crypto.randomBytes(3).toString('hex');

export function getSession(id) {
  const s = sessions.get(id);
  if (!s || s.closed) throw err('NO_SESSION', 'Essa janela do navegador já foi fechada. Abra de novo.');
  return s;
}

const clamp = (n, a, b) => Math.max(a, Math.min(b, Number.isFinite(+n) ? +n : a));

export class Session {
  constructor(id, browser, context, o) {
    this.id = id;
    this.browser = browser;
    this.context = context;
    this.mode = o.mode;
    this.kind = o.kind;
    this.viewport = o.viewport;
    this.downloadsDir = o.downloadsDir || null;
    this.pages = [];
    this.page = null;
    this.cdps = new Map();
    this.refs = new Map();
    this.dialogs = [];
    this.view = null;
    this.rec = null;
    this.run = null;
    this.title = '';
    this.closed = false;
    this.downloadsStarted = 0;
    this.downloadsSaved = 0;
    this.lastDownloads = [];
  }

  attachPage(page) {
    if (this.pages.includes(page)) return;
    this.pages.push(page);
    this.setActive(page);
    page.on('close', () => {
      this.pages = this.pages.filter((p) => p !== page);
      this.cdps.delete(page);
      if (this.page === page) this.setActive(this.pages[this.pages.length - 1] || null);
      if (!this.pages.length && this.mode === 'headed' && !this.closed) {
        // The person closed the browser window.
        this.onClosed('window');
        this.browser.close().catch(() => {});
      }
    });
    page.on('dialog', async (d) => {
      const info = { type: d.type(), message: String(d.message() || '').slice(0, 300), at: Date.now() };
      this.dialogs.push(info);
      if (this.dialogs.length > 20) this.dialogs.shift();
      emit('dialog', { sessionId: this.id, ...info });
      try { if (d.type() === 'prompt') await d.dismiss(); else await d.accept(); } catch { /* already handled */ }
    });
    page.on('download', (dl) => this.onDownload(dl));
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      if (this.rec) this.rec.onNavigation(page).catch((e) => log('debug', 'rec nav', e.message));
    });
    page.on('load', async () => {
      if (page !== this.page) return;
      try { this.title = await page.title(); } catch { /* closed */ }
      emit('page.changed', { sessionId: this.id, url: page.url(), title: this.title });
      // A static page paints once. If the live view was attached while this navigation was still running (or the
      // renderer changed), that paint can be missed and the view stays on "Abrindo o navegador…": send one frame now.
      if (this.view && this.view.page === page) await this.pushFrameNow();
    });
  }

  setActive(page) {
    if (this.page === page) return;
    this.page = page;
    if (page) page.title().then((t) => { this.title = t; }).catch(() => {});
    if (this.view && page) this.attachView().catch((e) => log('debug', 'view attach', e.message));
  }

  async cdp(page) {
    if (!this.cdps.has(page)) this.cdps.set(page, page.context().newCDPSession(page));
    return this.cdps.get(page);
  }

  async ensureLib(frame) {
    try {
      const ok = await frame.evaluate('!!(window.__tr && window.__tr.v === 1)');
      if (!ok) await frame.evaluate(PAGE_LIB);
      return true;
    } catch { return false; }
  }

  /** Viewport screenshot as JPEG (CDP, fast). Coordinates = viewport CSS px (deviceScaleFactor 1). */
  async captureJpeg(page = this.page, quality = 70, timeout = 2500) {
    // A capture that races a navigation can hang in Chromium: bound it.
    const c = await this.cdp(page);
    let timer;
    const r = await Promise.race([
      c.send('Page.captureScreenshot', { format: 'jpeg', quality }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(err('TIMEOUT', 'A foto da tela demorou demais.')), timeout); }),
    ]).finally(() => clearTimeout(timer));
    const vp = page.viewportSize() || this.viewport;
    return { mime: 'image/jpeg', data: r.data, width: vp.width, height: vp.height };
  }

  /* ---------------- downloads ---------------- */
  async onDownload(dl) {
    this.downloadsStarted++;
    const suggested = dl.suggestedFilename() || 'arquivo';
    try {
      const run = this.run && !this.run.finished ? this.run : null;
      const dir = ensureDir((run && run.downloadsDir) || this.downloadsDir || path.join(os.tmpdir(), 'taskrec-downloads'));
      const name = run ? run.fileNameFor(suggested) : sanitizeFileName(suggested);
      const target = uniquePath(dir, name);
      await dl.saveAs(target);
      const out = { path: target, name: path.basename(target), suggested };
      this.downloadsSaved++;
      this.lastDownloads.push(out);
      emit('download', { sessionId: this.id, ...out });
      if (run) run.onDownload(out);
      if (this.rec) this.rec.onDownload(out);
    } catch (e) {
      this.downloadsSaved++;
      log('warn', 'download failed:', String(e.message).split('\n')[0]);
      emit('download', { sessionId: this.id, error: 'O arquivo não pôde ser baixado.', suggested });
      if (this.run && !this.run.finished) this.run.onDownload(null);
    }
  }

  /* ---------------- live view (CDP screencast, ≤ 8 fps) ---------------- */
  async startView(o = {}) {
    const want = {
      maxWidth: clamp(o.maxWidth || 1280, 200, 3840),
      maxHeight: clamp(o.maxHeight || 1600, 200, 3840),
      quality: clamp(o.quality || 60, 20, 95),
      interval: 1000 / clamp(o.fps || 8, 1, 8),
    };
    const v0 = this.view;
    // Idempotent: the same live view asked again keeps its single stream and just gets a fresh frame.
    if (v0 && v0.page === this.page && v0.cdp && Object.keys(want).every((k) => v0[k] === want[k])) {
      await this.pushFrameNow();
      return { started: true, already: true };
    }
    await this.stopView();
    this.view = { ...want, last: 0, pending: null, timer: null, cdp: null, page: null };
    await this.attachView();
    return { started: true };
  }

  async attachView() {
    const v = this.view;
    const page = this.page;
    if (!v || !page || v.page === page) return;
    await this.detachView();
    v.page = page;
    const cdp = await page.context().newCDPSession(page);
    v.cdp = cdp;
    cdp.on('Page.screencastFrame', (f) => {
      cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
      if (this.view !== v || v.page !== page) return;
      this.queueFrame({ jpeg: f.data, width: f.metadata.deviceWidth, height: f.metadata.deviceHeight });
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: v.quality, maxWidth: v.maxWidth, maxHeight: v.maxHeight, everyNthFrame: 1 });
    await this.pushFrameNow();
  }

  /** Sends a fresh frame right away (static pages produce no screencast frames). */
  async pushFrameNow() {
    const v = this.view; const page = this.page;
    if (!v || !page) return;
    try {
      const vp = page.viewportSize() || this.viewport;
      const scale = Math.min(1, v.maxWidth / vp.width, v.maxHeight / vp.height);
      const c = await this.cdp(page);
      const r = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: v.quality, clip: { x: 0, y: 0, width: vp.width, height: vp.height, scale } });
      this.queueFrame({ jpeg: r.data, width: vp.width, height: vp.height }, true);
    } catch (e) { log('debug', 'first frame', e.message); }
  }

  queueFrame(fr, now) {
    const v = this.view;
    if (!v) return;
    v.pending = fr;
    const wait = v.last + v.interval - Date.now();
    if (now || wait <= 0) { this.flushFrame(); return; }
    if (!v.timer) v.timer = setTimeout(() => { v.timer = null; this.flushFrame(); }, wait);
  }

  flushFrame() {
    const v = this.view;
    if (!v || !v.pending || this.closed) return;
    const fr = v.pending;
    v.pending = null;
    if (v.timer) { clearTimeout(v.timer); v.timer = null; }
    v.last = Date.now();
    let url = '';
    try { url = this.page ? this.page.url() : ''; } catch { /* closed */ }
    emit('frame', { sessionId: this.id, jpeg: fr.jpeg, width: Math.round(fr.width), height: Math.round(fr.height), url, title: this.title || '' });
  }

  async detachView() {
    const v = this.view;
    if (!v || !v.cdp) return;
    const c = v.cdp;
    v.cdp = null; v.page = null;
    try { await c.send('Page.stopScreencast'); } catch { /* page gone */ }
    try { await c.detach(); } catch { /* page gone */ }
  }

  async stopView() {
    if (!this.view) return { stopped: true };
    const v = this.view;
    if (v.timer) clearTimeout(v.timer);
    await this.detachView();
    this.view = null;
    return { stopped: true };
  }

  /* ---------------- life cycle ---------------- */
  onClosed(reason) {
    if (this.closed) return;
    this.closed = true;
    sessions.delete(this.id);
    try { if (this.rec) this.rec.finish(reason === 'close' ? 'stop' : 'closed'); } catch { /* ignore */ }
    try { if (this.run) this.run.abort('closed'); } catch { /* ignore */ }
    if (this.view && this.view.timer) clearTimeout(this.view.timer);
    this.view = null;
    emit('session.closed', { sessionId: this.id, reason });
  }

  async close() {
    if (this.rec) { try { await this.rec.stop(); } catch { /* ignore */ } }
    this.onClosed('close');
    try { await this.context.close(); } catch { /* ignore */ }
    try { await this.browser.close(); } catch { /* ignore */ }
  }

  /** Called by the in-page binding window.__trRec (recorder). */
  onBinding(source, payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.t === 'hello') return this.rec ? this.rec.hello() : { active: false };
    if (!this.rec) return { active: false };
    return this.rec.onEvent(source, payload);
  }
}

/* ---------------- commands ---------------- */

async function certOption(c, vault) {
  if (!c || typeof c !== 'object') return null;
  let origin;
  try { origin = new URL(c.origin).origin; } catch { throw err('BAD_ARGS', 'Informe o endereço do site que pede o certificado (ex.: https://nfse.exemplo.gov.br).'); }
  const out = { origin };
  if (c.pfxPath) {
    if (!fs.existsSync(c.pfxPath)) throw err('CERT_ERROR', 'Não encontrei o arquivo do certificado (.pfx) neste computador. Confira onde ele está salvo.', { reason: 'file' });
    out.pfxPath = c.pfxPath;
  } else if (c.certPath && c.keyPath) {
    out.certPath = c.certPath; out.keyPath = c.keyPath;
  } else throw err('BAD_ARGS', 'Escolha o arquivo do certificado A1 (.pfx).');
  let pass = typeof c.passphrase === 'string' ? c.passphrase : null;
  if (pass == null && c.passphraseItemId) pass = await vault.secretFor(c.passphraseItemId, 'password');
  if (pass != null) { addSecret(pass); out.passphrase = pass; }
  pass = null;
  return out;
}

export function makeSessionCommands({ vault }) {
  return {
    async 'browser.open'(a) {
      const mode = a.mode === 'headed' ? 'headed' : 'headless';
      const viewport = { width: clamp(a.viewport?.width || 1280, 320, 3840), height: clamp(a.viewport?.height || 800, 240, 2160) };
      const cert = a.clientCert ? await certOption(a.clientCert, vault) : null;
      const { browser, kind } = await launchBrowser({ mode, channel: a.channel });
      const opts = { viewport, deviceScaleFactor: 1, acceptDownloads: true, locale: a.locale || 'pt-BR', ignoreHTTPSErrors: !!a.ignoreHTTPSErrors };
      if (a.timezoneId) opts.timezoneId = a.timezoneId;
      if (cert) opts.clientCertificates = [cert];
      let context;
      try {
        context = await browser.newContext(opts);
      } catch (e) {
        await browser.close().catch(() => {});
        // reason 'open': the .pfx did not open (almost always the password) — the app may ask for it again
        if (cert) throw err('CERT_ERROR', 'Não consegui abrir o certificado digital. Confira o arquivo .pfx e a senha do certificado.', { reason: 'open' });
        throw e;
      }
      const id = 's' + (++seq) + '-' + RUN_TAG; // unique across engine restarts (desk request §2)
      const s = new Session(id, browser, context, { mode, kind, viewport, downloadsDir: a.downloadsDir });
      sessions.set(id, s);
      await context.exposeBinding('__trRec', (source, payload) => s.onBinding(source, payload));
      await context.addInitScript({ content: PAGE_LIB });
      context.on('page', (p) => s.attachPage(p));
      browser.on('disconnected', () => s.onClosed('disconnected'));
      const page = await context.newPage();
      s.attachPage(page);
      return { sessionId: id, browser: kind, mode, viewport };
    },

    async 'browser.close'(a) {
      const s = sessions.get(a.sessionId);
      if (s) await s.close();
      return { closed: true };
    },

    async 'page.goto'(a) {
      const s = getSession(a.sessionId);
      const url = String(a.url || '').trim();
      if (!isWebUrl(url)) throw err('BAD_ARGS', 'Esse endereço não parece válido. Ele precisa começar com http:// ou https://');
      if (s.rec) s.rec.expectGoto(url);
      await s.page.goto(url, { waitUntil: 'domcontentloaded', timeout: clamp(a.timeout || 45000, 1000, 180000) });
      await s.page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
      try { s.title = await s.page.title(); } catch { /* ignore */ }
      if (s.rec) await s.rec.recordGoto(s.page);
      return { url: s.page.url(), title: s.title };
    },

    async 'view.start'(a) { return getSession(a.sessionId).startView(a); },
    async 'view.stop'(a) { const s = sessions.get(a.sessionId); return s ? s.stopView() : { stopped: true }; },
    async 'view.frame'(a) { const s = getSession(a.sessionId); await s.pushFrameNow(); return { ok: true }; },

    async 'input.click'(a) {
      const s = getSession(a.sessionId);
      const x = +a.x, y = +a.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw err('BAD_ARGS', 'Faltou a posição do clique.');
      // While recording, press the button like a person does (~90 ms) so the step's screenshot is taken
      // before the click can start a navigation.
      const delay = a.delay != null ? clamp(a.delay, 0, 1000) : s.rec ? 90 : 0;
      await s.page.mouse.click(x, y, { button: ['left', 'right', 'middle'].includes(a.button) ? a.button : 'left', clickCount: clamp(a.clickCount || 1, 1, 3), delay });
      return { ok: true };
    },
    async 'input.move'(a) {
      const s = getSession(a.sessionId);
      await s.page.mouse.move(+a.x || 0, +a.y || 0);
      return { ok: true };
    },
    async 'input.type'(a) {
      // The text may be a secret typed by the person in the live view: it is never logged nor echoed.
      const s = getSession(a.sessionId);
      const text = String(a.text ?? '');
      if (text.length > 5000) throw err('BAD_ARGS', 'Texto grande demais para digitar de uma vez.');
      await s.page.keyboard.type(text, { delay: clamp(a.delay || 0, 0, 200) });
      return { ok: true };
    },
    async 'input.key'(a) {
      const s = getSession(a.sessionId);
      const map = { Return: 'Enter', Esc: 'Escape', ' ': 'Space', Spacebar: 'Space', Del: 'Delete', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' };
      const key = String(a.key || '').split('+').map((k) => map[k] || k).join('+');
      if (!key) throw err('BAD_ARGS', 'Faltou a tecla.');
      await s.page.keyboard.press(key);
      return { ok: true };
    },
    async 'input.scroll'(a) {
      const s = getSession(a.sessionId);
      const vp = s.page.viewportSize() || s.viewport;
      const x = Number.isFinite(+a.x) && a.x != null ? +a.x : vp.width / 2;
      const y = Number.isFinite(+a.y) && a.y != null ? +a.y : vp.height / 2;
      await s.page.mouse.move(x, y);
      await s.page.mouse.wheel(+a.dx || 0, +a.dy || 0);
      await sleep(60);
      return { ok: true };
    },
  };
}
