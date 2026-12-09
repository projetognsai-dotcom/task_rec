// Task REC engine — page understanding and actions: snapshot with stable refs, screenshots, robust
// targets (role+name → label → placeholder → text → css → nth), need detection and the `act` command.
import { err, log } from './proto.mjs';
import { getSession } from './session.mjs';
import { describeStep, sleep, isWebUrl } from './util.mjs';

/* ---------------- frames ---------------- */
export function frameSpec(frame) {
  if (!frame || !frame.parentFrame()) return null;
  return { name: frame.name() || null, url: frame.url() };
}
const noQuery = (u) => String(u || '').split('#')[0].split('?')[0];
export function frameFor(session, spec) {
  const page = session.page;
  if (!spec) return page.mainFrame();
  const frames = page.frames();
  if (spec.name) { const f = frames.find((x) => x.name() === spec.name); if (f) return f; }
  if (spec.url) {
    const want = noQuery(spec.url);
    const f = frames.find((x) => noQuery(x.url()) === want) || frames.find((x) => { try { return new URL(x.url()).origin === new URL(spec.url).origin && x.parentFrame(); } catch { return false; } });
    if (f) return f;
  }
  return page.mainFrame();
}
/** Offset of a frame's viewport inside the page viewport (null when the frame is not visible). */
export async function frameOffset(frame) {
  if (!frame || !frame.parentFrame()) return { x: 0, y: 0 };
  try {
    const el = await frame.frameElement();
    const b = await el.boundingBox();
    return b && b.width > 1 && b.height > 1 ? { x: Math.round(b.x), y: Math.round(b.y) } : null;
  } catch { return null; }
}

/* ---------------- targets ---------------- */
function strategies(base, t) {
  const list = [];
  if (t.role && t.name) list.push(['role', () => base.getByRole(t.role, { name: t.name, exact: true })]);
  if (t.label) list.push(['label', () => base.getByLabel(t.label, { exact: true })]);
  if (t.placeholder) list.push(['placeholder', () => base.getByPlaceholder(t.placeholder, { exact: true })]);
  if (t.text) list.push(['text', () => base.getByText(t.text, { exact: true })]);
  // Positional paths and class-only selectors ("button.btn") are weak: tried only after a while.
  if (t.css) list.push([/nth-of-type|^body|^html|>/.test(t.css) || /^[a-z]*(\.[\w-]+)+$/i.test(t.css) ? 'css-path' : 'css', () => base.locator(t.css)]);
  if (t.role && t.name) list.push(['role-loose', () => base.getByRole(t.role, { name: t.name })]);
  if (t.label) list.push(['label-loose', () => base.getByLabel(t.label)]);
  return list;
}
async function uniqueOf(loc) {
  const n = await loc.count();
  if (n === 1) return loc;
  if (n > 1) {
    const v = loc.filter({ visible: true });
    if ((await v.count()) === 1) return v;
  }
  return null;
}
/**
 * Finds the element of a target, polling until `timeout`. Strong strategies are tried alone during the
 * first part of the wait so that a positional CSS path never grabs an element of the previous page.
 * @returns {Promise<{loc, frame, strategy}|null>}
 */
export async function resolveTarget(session, target, { timeout = 15000, isAborted } = {}) {
  if (!target || typeof target !== 'object') return null;
  const start = Date.now();
  const deadline = start + Math.max(0, timeout);
  const strongOnlyUntil = start + Math.min(4000, timeout * 0.4);
  for (;;) {
    if (isAborted && isAborted()) return null;
    const weakOk = Date.now() >= strongOnlyUntil;
    const frame = frameFor(session, target.frame);
    for (const [kind, mk] of strategies(frame, target)) {
      if (!weakOk && (kind === 'css-path' || kind.endsWith('-loose'))) continue;
      try { const loc = await uniqueOf(mk()); if (loc) return { loc, frame, strategy: kind }; } catch { /* invalid selector or detached frame */ }
    }
    if (weakOk && target.css && Number.isInteger(target.nth)) {
      try { const l = frame.locator(target.css); if ((await l.count()) > target.nth) return { loc: l.nth(target.nth), frame, strategy: 'nth' }; } catch { /* next */ }
    }
    if (Date.now() >= deadline) return null;
    await sleep(250);
  }
}

export function refLocator(session, ref) {
  const r = String(ref || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!r) throw err('BAD_ARGS', 'Faltou indicar o elemento (ref).');
  const frame = session.refs.get(r) || session.page.mainFrame();
  return { loc: frame.locator(`[data-tr-ref="${r}"]`), frame };
}

async function ariaRoleName(loc) {
  try {
    const snap = await loc.ariaSnapshot({ timeout: 2000 });
    const m = String(snap).split('\n')[0].match(/^- ([\w-]+)(?: "((?:[^"\\]|\\.)*)")?/);
    if (!m) return null;
    return { role: m[1], name: m[2] != null ? JSON.parse(`"${m[2]}"`) : null };
  } catch { return null; }
}

/**
 * Describes the element behind a locator as a robust target, verified against Playwright's own
 * locators (each strategy kept only if it really finds this element). Also returns its box.
 */
export async function describeLocator(session, loc, frame) {
  const h = await loc.elementHandle({ timeout: 5000 });
  if (!h) throw err('NOT_FOUND', 'Não achei esse elemento na página.');
  await session.ensureLib(frame);
  const d = await h.evaluate((el) => window.__tr.describe(el));
  await h.evaluate((el) => el.setAttribute('data-tr-me', '1'));
  const check = async (l) => { try { return await l.evaluateAll((els) => ({ n: els.length, i: els.findIndex((e) => e.hasAttribute('data-tr-me')) })); } catch { return { n: 0, i: -1 }; } };
  try {
    if (d.role && d.name) {
      let r = await check(frame.getByRole(d.role, { name: d.name, exact: true }));
      if (r.i < 0) {
        const fixed = await ariaRoleName(loc);
        if (fixed && fixed.name) { d.role = fixed.role; d.name = fixed.name; r = await check(frame.getByRole(d.role, { name: d.name, exact: true })); }
        if (r.i < 0) d.name = null;
      }
    }
    if (d.label && (await check(frame.getByLabel(d.label, { exact: true }))).i < 0) d.label = null;
    if (d.placeholder && (await check(frame.getByPlaceholder(d.placeholder, { exact: true }))).i < 0) d.placeholder = null;
    if (d.text && (await check(frame.getByText(d.text, { exact: true }))).i < 0) d.text = null;
    if (d.css) { const r = await check(frame.locator(d.css)); d.nth = r.i >= 0 ? r.i : 0; }
  } finally {
    await h.evaluate((el) => el.removeAttribute('data-tr-me')).catch(() => {});
  }
  const off = (await frameOffset(frame)) || { x: 0, y: 0 };
  const b = await h.evaluate((el) => window.__tr.box(el));
  const vp = session.page.viewportSize() || session.viewport;
  const box = { x: b.x + off.x, y: b.y + off.y, w: b.w, h: b.h, vw: vp.width, vh: vp.height };
  const target = { role: d.role, name: d.name, label: d.label, placeholder: d.placeholder, text: d.text, css: d.css, nth: d.nth, frame: frameSpec(frame) };
  if (d.short && d.name) target.short = d.short; // display only (step text); never used to find the element
  return { target, box, tag: d.tag, type: d.type, secret: !!d.secret, captcha: !!d.captcha, code: !!d.code, handle: h };
}

/* ---------------- navigation-aware actions ---------------- */
/** Runs fn and, if it started a navigation of the main frame, waits for the new page to load. */
export async function withNav(page, fn, settleMs = 15000) {
  let started = false;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  const main = page.mainFrame();
  const onReq = (r) => { try { if (r.isNavigationRequest() && r.frame() === main) started = true; } catch { /* ignore */ } };
  const onNav = (f) => { if (f === main) resolveDone('nav'); };
  const onDl = () => resolveDone('download');
  const onFail = (r) => { try { if (r.isNavigationRequest() && r.frame() === main) resolveDone('failed'); } catch { /* ignore */ } };
  const onFin = (r) => { try { if (r.isNavigationRequest() && r.frame() === main) setTimeout(() => resolveDone('finished'), 400); } catch { /* ignore */ } };
  page.on('request', onReq); page.on('framenavigated', onNav); page.on('download', onDl); page.on('requestfailed', onFail); page.on('requestfinished', onFin);
  try {
    const res = await fn();
    await sleep(150);
    if (started) {
      const how = await Promise.race([done, sleep(settleMs).then(() => 'timeout')]);
      if (how === 'nav' || how === 'finished') {
        await page.waitForLoadState('domcontentloaded', { timeout: settleMs }).catch(() => {});
        await page.waitForLoadState('load', { timeout: 3000 }).catch(() => {});
      }
    }
    return res;
  } finally {
    page.off('request', onReq); page.off('framenavigated', onNav); page.off('download', onDl); page.off('requestfailed', onFail); page.off('requestfinished', onFin);
  }
}

const digits = (s) => String(s ?? '').replace(/\D+/g, '');
/** fill(); if the site's input mask ignores it, types the characters one by one. Never logs the value. */
export async function fillSmart(loc, value, timeout = 15000) {
  const v = String(value ?? '');
  await loc.fill(v, { timeout });
  let got = null;
  try { got = await loc.inputValue({ timeout: 2000 }); } catch { return; }
  if (got === v || (digits(v) && digits(got) === digits(v))) return;
  await loc.fill('', { timeout });
  await loc.pressSequentially(v, { delay: 25, timeout });
}
export async function selectSmart(loc, value, timeout = 15000) {
  const v = value && typeof value === 'object' ? value : { label: String(value ?? ''), value: String(value ?? '') };
  const tries = [];
  if (v.label) tries.push({ label: v.label });
  if (v.value != null && v.value !== '') tries.push({ value: String(v.value) });
  if (v.label) tries.push(v.label);
  for (const t of tries) {
    try { const r = await loc.selectOption(t, { timeout: Math.min(timeout, 4000) }); if (r && r.length) return; } catch { /* next */ }
  }
  throw err('NOT_FOUND', `A opção “${v.label || v.value}” não existe mais nessa lista.`);
}
export async function checkSmart(loc, on, timeout = 15000) {
  try { await loc.setChecked(on, { timeout: Math.min(timeout, 4000) }); return; } catch { /* hidden custom checkbox */ }
  try { await loc.setChecked(on, { force: true, timeout: 3000 }); return; } catch { /* label */ }
  const ok = await loc.evaluate((el, want) => {
    if (el.checked === want) return true;
    const l = (el.labels && el.labels[0]) || el.closest('label');
    if (l) { l.click(); return el.checked === want; }
    return false;
  }, on).catch(() => false);
  if (!ok) throw err('ACTION_FAILED', 'Não consegui marcar essa opção.');
}

/** Performs one action on a located element. */
export async function perform(page, type, loc, a, timeout = 15000) {
  switch (type) {
    case 'click': case 'download': return withNav(page, () => loc.click({ timeout }));
    case 'fill': return fillSmart(loc, a.value, timeout);
    case 'select': return withNav(page, () => selectSmart(loc, a.value, timeout));
    case 'check': return withNav(page, () => checkSmart(loc, !(a.value === false || a.value === 'false'), timeout));
    case 'press': return withNav(page, () => loc.press(String(a.key || a.value || 'Enter'), { timeout }));
    case 'upload': return loc.setInputFiles(a.files || a.value, { timeout });
    case 'hover': return loc.hover({ timeout });
    default: throw err('BAD_ARGS', `Ação desconhecida: ${type}`);
  }
}

/* ---------------- need detection ---------------- */
export const NEED_MSG = {
  captcha: 'Apareceu uma verificação “Não sou um robô”. Resolva ali na tela ao vivo e depois clique em “Já resolvi”.',
  code: 'O site pediu um código de verificação (que chega por SMS, e-mail ou aplicativo). Digite o código na tela ao vivo e clique em “Já resolvi”.',
  cert: 'O site pediu o certificado digital. Escolha o certificado (ou digite o PIN do token na janela que abrir) e clique em “Já resolvi”.',
  login: 'Digite a senha no campo indicado, na tela ao vivo, e clique em “Já resolvi”. O Task REC não guarda o que você digitar.',
  vault: 'Para continuar, abra o cofre de senhas (só a senha mestra) e clique em “Já resolvi”.',
  unknown: 'O site está pedindo algo que só uma pessoa pode fazer. Resolva na tela ao vivo e clique em “Já resolvi”.',
};
export async function detectNeed(session, only) {
  const page = session.page;
  if (!page) return null;
  // Captcha iframes are detected from the main frame (it can tell whether they were already solved).
  const main = page.mainFrame();
  await session.ensureLib(main);
  let r = null;
  try { r = await main.evaluate((o) => window.__tr.detectNeed(o), only || null); } catch { r = null; }
  if (!r) {
    for (const f of page.frames()) {
      if (f === main) continue;
      const off = await frameOffset(f);
      if (!off) continue;
      await session.ensureLib(f);
      try { r = await f.evaluate((o) => window.__tr.detectNeed(o), only || null); } catch { r = null; }
      if (r) { if (r.box) { r.box.x += off.x; r.box.y += off.y; } break; }
    }
  }
  if (!r) return null;
  return { kind: r.kind, message: NEED_MSG[r.kind] || NEED_MSG.unknown, box: r.box || null, reason: r.reason };
}

/* ---------------- snapshot and screenshot ---------------- */
export async function snapshot(session) {
  const page = session.page;
  session.refs = new Map();
  const main = page.mainFrame();
  const frames = [main, ...page.frames().filter((f) => f !== main)].slice(0, 9);
  const elements = [];
  let text = '';
  let next = 0;
  for (const f of frames) {
    try {
      const off = f === main ? { x: 0, y: 0 } : await frameOffset(f);
      if (!off) continue;
      await session.ensureLib(f);
      const max = Math.max(0, 400 - elements.length);
      if (!max) break;
      const r = await f.evaluate(([s, m]) => window.__tr.snapshot(s, m), [next, f === main ? Math.min(max, 320) : Math.min(max, 80)]);
      next = r.next;
      const spec = frameSpec(f);
      for (const e of r.elements) {
        e.x += off.x; e.y += off.y;
        if (spec) e.frame = spec;
        session.refs.set(e.ref, f);
        elements.push(e);
      }
      if (f === main) text = r.text || '';
      else if (r.text && text.length < 5600) text += `\n[quadro ${spec && (spec.name || spec.url)}]\n` + r.text.slice(0, 1200);
    } catch (e) { log('debug', 'snapshot frame', e.message); }
  }
  const need = await detectNeed(session, 'captcha').catch(() => null);
  let title = '';
  try { title = await page.title(); } catch { /* ignore */ }
  const dialogs = session.dialogs.splice(0);
  return { url: page.url(), title, text: text.slice(0, 6000), elements, captcha: !!need, dialogs, viewport: page.viewportSize() || session.viewport };
}

function pngSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(12) === 0x49484452) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  return { width: 0, height: 0 };
}
export async function screenshot(session, a = {}) {
  const page = session.page;
  const vp = page.viewportSize() || session.viewport;
  let box;
  if (a.ref) {
    const { loc, frame } = refLocator(session, a.ref);
    if (!(await loc.count())) throw err('NOT_FOUND', 'Esse elemento não está mais na página. Tire uma nova foto da página e tente de novo.');
    await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    if (a.crop) {
      const buf = await loc.screenshot({ type: 'png', timeout: 10000 });
      const sz = pngSize(buf);
      return { png: buf.toString('base64'), ...sz, box: { x: 0, y: 0, w: sz.width, h: sz.height, vw: sz.width, vh: sz.height } };
    }
    const d = await describeLocator(session, loc, frame).catch(() => null);
    if (d) { box = d.box; await d.handle.dispose().catch(() => {}); }
  }
  const buf = await page.screenshot({ type: 'png', fullPage: !!a.fullPage, timeout: 20000 });
  const sz = pngSize(buf);
  const out = { png: buf.toString('base64'), ...sz };
  if (box) out.box = { ...box, vw: vp.width, vh: vp.height };
  return out;
}

/* ---------------- steps ---------------- */
let stepSeq = 0;
export function newStepId() { return 'st' + Date.now().toString(36) + (++stepSeq).toString(36); }
export function makeStep(o) {
  const step = {
    id: o.id || newStepId(), action: o.action, target: o.target || null, value: o.value === undefined ? null : o.value,
    secret: o.secret || null, desc: '', url: o.url || null, box: o.box || null, optional: !!o.optional,
    human: o.human || null, shot: o.shot || null, at: Date.now(),
  };
  if (o.secretField) step.secretField = o.secretField;
  if (o.files) step.files = o.files;
  step.desc = o.desc || describeStep(step);
  return step;
}

/* ---------------- act ---------------- */
export async function act(a) {
  const s = getSession(a.sessionId);
  const page = s.page;
  const x = a.action || {};
  const type = x.type;
  const timeout = Math.max(1000, Math.min(+x.timeout || +a.timeout || 15000, 120000));
  const wantShot = a.shot !== false;
  if (type === 'goto') {
    const url = String(x.url || x.value || '').trim();
    // only web pages: never a local file, data:, javascript: or a browser page, whoever asks (SEC-3)
    if (!isWebUrl(url)) throw err('BAD_ARGS', 'Esse endereço não parece válido. Ele precisa começar com http:// ou https://');
    if (s.rec) s.rec.expectGoto(url);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(timeout, 30000) });
    await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
    if (s.rec) await s.rec.recordGoto(page);
    const step = makeStep({ action: 'goto', url: page.url(), shot: wantShot ? await s.captureJpeg(page) : null });
    return { ok: true, step, url: page.url() };
  }
  if (type === 'wait') {
    if (x.ref || x.target) {
      const loc = x.ref ? refLocator(s, x.ref).loc : (await resolveTarget(s, x.target, { timeout }))?.loc;
      if (!loc) throw err('NOT_FOUND', 'O elemento esperado não apareceu.');
      await loc.waitFor({ state: 'visible', timeout });
    } else if (typeof x.value === 'string' && x.value && !/^\d+$/.test(x.value)) {
      await page.getByText(x.value).first().waitFor({ state: 'visible', timeout });
    } else {
      await sleep(Math.max(0, Math.min(+x.value || 1000, 120000)));
    }
    return { ok: true, step: makeStep({ action: 'wait', value: x.value ?? null, url: page.url() }), url: page.url() };
  }
  if (type === 'scroll' && !x.ref && !x.target) {
    const v = x.value && typeof x.value === 'object' ? x.value : { dy: +x.value || 500 };
    const vp = page.viewportSize() || s.viewport;
    await page.mouse.move(vp.width / 2, vp.height / 2);
    await page.mouse.wheel(+v.dx || 0, +v.dy || 0);
    await sleep(100);
    return { ok: true, step: makeStep({ action: 'scroll', value: v, url: page.url() }), url: page.url() };
  }
  if (type === 'press' && !x.ref && !x.target) {
    const key = String(x.key || x.value || 'Enter');
    const shot = wantShot ? await s.captureJpeg(page) : null;
    await withNav(page, () => page.keyboard.press(key));
    return { ok: true, step: makeStep({ action: 'press', value: key, url: page.url(), shot }), url: page.url() };
  }
  if (!['click', 'fill', 'select', 'check', 'press', 'scroll', 'upload', 'hover'].includes(type)) throw err('BAD_ARGS', `Ação desconhecida: ${type}`);

  let loc, frame;
  if (x.ref) {
    ({ loc, frame } = refLocator(s, x.ref));
    if (!(await loc.count())) throw err('NOT_FOUND', 'Esse elemento não está mais na página. Tire uma nova foto da página (snapshot) e tente de novo.');
  } else if (x.target) {
    const r = await resolveTarget(s, x.target, { timeout });
    if (!r) throw err('NOT_FOUND', 'Não achei esse elemento na página.');
    ({ loc, frame } = r);
  } else throw err('BAD_ARGS', 'Diga em qual elemento agir (ref ou target).');

  await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  const info = await describeLocator(s, loc, frame);
  await info.handle.dispose().catch(() => {});
  if (info.captcha && (type === 'click' || type === 'check' || type === 'fill')) {
    const step = makeStep({ action: 'human', target: info.target, box: info.box, url: page.url(), human: { kind: 'captcha', message: NEED_MSG.captcha } });
    throw err('HUMAN_NEEDED', 'Esta é uma verificação “Não sou um robô”. Quem resolve é a pessoa, na tela ao vivo.', { step });
  }
  if (type === 'scroll') {
    await loc.scrollIntoViewIfNeeded({ timeout });
    return { ok: true, step: makeStep({ action: 'scroll', target: info.target, url: page.url() }), url: page.url() };
  }
  const shot = wantShot ? await s.captureJpeg(page) : null;
  await perform(page, type, loc, x, timeout);
  const secret = type === 'fill' && info.secret;
  const step = makeStep({
    action: secret ? 'fillSecret' : type,
    target: info.target,
    value: secret ? null : type === 'press' ? String(x.key || x.value || 'Enter') : type === 'check' ? !(x.value === false || x.value === 'false') : type === 'upload' ? null : x.value ?? null,
    secret: secret ? true : null,
    secretField: secret ? 'password' : undefined,
    box: info.box, url: page.url(), shot,
  });
  return { ok: true, step, url: page.url() };
}

export function makeDomCommands() {
  return {
    async 'page.snapshot'(a) { return snapshot(getSession(a.sessionId)); },
    async 'page.screenshot'(a) { return screenshot(getSession(a.sessionId), a); },
    async 'page.need'(a) { return { need: await detectNeed(getSession(a.sessionId), a.only) }; },
    async act(a) { return act(a); },
  };
}
