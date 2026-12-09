// Task REC engine — in-page library. pageLib() is serialised with toString() and injected into every
// frame (context.addInitScript + frame.evaluate fallback). It must not reference anything outside itself.
// It builds DOM only with createElement/textContent (works under CSP and Trusted Types) and NEVER reads
// the value of password / secret fields.

/* eslint-disable no-restricted-globals */
export function pageLib() {
  if (window.__tr && window.__tr.v === 1) return 'ok';
  const D = document;
  const api = { v: 1 };
  const norm = (s) => String(s == null ? '' : s).replace(/[\s\u00a0\u200b]+/g, ' ').trim();
  const cut = (s, n) => { s = norm(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const tag = (el) => (el && el.tagName ? el.tagName.toLowerCase() : '');
  const style = (el) => { try { return getComputedStyle(el); } catch (e) { return null; } };
  const inputType = (el) => String(el.getAttribute('type') || 'text').toLowerCase();
  const isField = (el) => ['input', 'select', 'textarea'].includes(tag(el));

  function isVisible(el) {
    if (!el || !el.isConnected || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = style(el);
    return !cs || cs.visibility === 'visible';
  }
  const inView = (r) => r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;

  /* ---------- roles and accessible names (close to Playwright's getByRole) ---------- */
  function roleOf(el) {
    const explicit = String(el.getAttribute('role') || '').trim().split(/\s+/)[0];
    if (explicit && explicit !== 'presentation' && explicit !== 'none') return explicit;
    const t = tag(el);
    switch (t) {
      case 'a': case 'area': return el.hasAttribute('href') ? 'link' : null;
      case 'button': return 'button';
      case 'input': {
        const ty = inputType(el);
        if (ty === 'hidden') return null;
        if (['button', 'submit', 'reset', 'image', 'file'].includes(ty)) return 'button';
        if (ty === 'checkbox') return 'checkbox';
        if (ty === 'radio') return 'radio';
        if (ty === 'range') return 'slider';
        if (ty === 'number') return 'spinbutton';
        if (ty === 'search') return el.hasAttribute('list') ? 'combobox' : 'searchbox';
        if (el.hasAttribute('list') && ['email', 'tel', 'text', 'url', ''].includes(ty)) return 'combobox';
        return 'textbox';
      }
      case 'select': return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
      case 'textarea': return 'textbox';
      case 'img': return el.getAttribute('alt') === '' ? null : 'img';
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return 'heading';
      case 'option': return 'option';
      case 'nav': return 'navigation';
      case 'main': return 'main';
      case 'table': return 'table';
      case 'tr': return 'row';
      case 'td': return 'cell';
      case 'th': return 'columnheader';
      case 'ul': case 'ol': return 'list';
      case 'li': return 'listitem';
      case 'dialog': return 'dialog';
      case 'iframe': return 'iframe';
      default: return null;
    }
  }
  const FROM_CONTENT = new Set(['button', 'link', 'checkbox', 'radio', 'heading', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'cell', 'columnheader', 'rowheader', 'switch', 'treeitem', 'tooltip', 'gridcell', 'row']);
  function pseudo(el, which) {
    try {
      const c = getComputedStyle(el, which).content;
      if (c && c !== 'none' && c !== 'normal') { const m = c.match(/^"(.*)"$/); return m ? m[1] : ''; }
    } catch (e) { /* ignore */ }
    return '';
  }
  function hiddenForName(el) {
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
    const cs = style(el);
    return !!cs && (cs.display === 'none' || cs.visibility === 'hidden');
  }
  function contentText(node, depth, skip) {
    if (depth > 25 || node === skip) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const el = node; const t = tag(el);
    if (['script', 'style', 'noscript', 'template', 'svg', 'head', 'tr-rec-ui'].includes(t)) return t === 'svg' ? norm(el.getAttribute('aria-label')) : '';
    if (hiddenForName(el)) return '';
    if (depth > 0) {
      const al = norm(el.getAttribute('aria-label'));
      if (al) return ' ' + al + ' ';
      if (t === 'img') return ' ' + norm(el.getAttribute('alt')) + ' ';
      if (t === 'input') {
        const ty = inputType(el);
        if (['button', 'submit', 'reset'].includes(ty)) return ' ' + norm(el.value) + ' ';
        if (['text', 'email', 'tel', 'url', 'search', 'number'].includes(ty) && !isSecretField(el)) return ' ' + norm(el.value) + ' ';
        return '';
      }
      if (t === 'select') { const o = el.selectedOptions && el.selectedOptions[0]; return o ? ' ' + norm(o.textContent) + ' ' : ''; }
      if (t === 'textarea') return '';
    }
    let s = pseudo(el, '::before');
    const kids = el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes;
    for (const c of kids) s += contentText(c, depth + 1, skip);
    s += pseudo(el, '::after');
    const cs = style(el);
    const inline = cs && (cs.display === 'inline' || cs.display === 'contents');
    return inline ? s : ' ' + s + ' ';
  }
  function textOfIds(el, attr) {
    const ids = String(el.getAttribute(attr) || '').split(/\s+/).filter(Boolean);
    const root = el.getRootNode ? el.getRootNode() : D;
    return ids.map((id) => { const r = (root.getElementById ? root.getElementById(id) : null) || D.getElementById(id); return r ? contentText(r, 1, el) : ''; }).join(' ');
  }
  function labelsText(el) {
    const out = [];
    try { for (const l of el.labels || []) out.push(contentText(l, 0, el)); } catch (e) { /* ignore */ }
    return norm(out.join(' '));
  }
  function nameOf(el, role) {
    if (role === undefined) role = roleOf(el);
    let s = norm(textOfIds(el, 'aria-labelledby')); if (s) return s;
    s = norm(el.getAttribute('aria-label')); if (s) return s;
    const t = tag(el);
    if (t === 'input') {
      const ty = inputType(el);
      if (['button', 'submit', 'reset'].includes(ty)) { const v = norm(el.value); if (v) return v; return ty === 'submit' ? 'Submit' : ty === 'reset' ? 'Reset' : ''; }
      if (ty === 'image') return norm(el.getAttribute('alt')) || norm(el.getAttribute('value')) || 'Submit';
    }
    if (isField(el)) {
      s = labelsText(el); if (s) return s;
      s = norm(el.getAttribute('title')); if (s) return s;
      return norm(el.getAttribute('placeholder'));
    }
    if (t === 'img') return norm(el.getAttribute('alt')) || norm(el.getAttribute('title'));
    if (t === 'fieldset') { const lg = el.querySelector('legend'); if (lg) return norm(contentText(lg, 0)); }
    if (FROM_CONTENT.has(role) || t === 'label') { s = norm(contentText(el, 0)); if (s) return s; }
    return norm(el.getAttribute('title'));
  }

  /* ---------- secrets ---------- */
  const SECRET_AC = /^(current-password|new-password|one-time-code|cc-number|cc-csc)$/i;
  function isSecretField(el) {
    if (!el || tag(el) !== 'input' && tag(el) !== 'textarea') return false;
    if (el.hasAttribute('data-tr-secret')) return true;
    if (tag(el) === 'input' && inputType(el) === 'password') return true;
    const ac = String(el.getAttribute('autocomplete') || '').trim();
    if (SECRET_AC.test(ac) && !/one-time-code/i.test(ac)) return true;
    // Some sites use a plain text box for the password: judge by its name/label.
    if (secretDepth > 0) return false;
    secretDepth++;
    let hint;
    try { hint = [el.name, el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), labelsText(el)].join(' '); } finally { secretDepth--; }
    return /\bsenha\b|password|passwd|\bpin\b|palavra[- ]passe/i.test(hint) && !/esqueci|forgot|confirm[ae]?\s+e-?mail/i.test(hint);
  }
  let secretDepth = 0;
  const CODE_RE = /c[óo]digo|code|token|\botp\b|2fa|verifica[çc][ãa]o|\bsms\b|autentica[çc][ãa]o|pin\b/i;
  const NOT_CODE_RE = /cep|postal|captcha|barras|produto|cliente|cnpj|cpf|ncm|cfop|servi[çc]o|munic[ií]pio|ibge|rastreio|desconto|promo|cupom|item|nota/i;
  function isCodeField(el) {
    if (!el || tag(el) !== 'input') return false;
    if (String(el.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code') return true;
    const ty = inputType(el);
    if (!['text', 'tel', 'number', 'password'].includes(ty)) return false;
    const hint = [el.name, el.id, el.getAttribute('placeholder'), labelsText(el), el.getAttribute('aria-label')].join(' ');
    return CODE_RE.test(hint) && !NOT_CODE_RE.test(hint);
  }
  api.isSecretField = isSecretField;

  /* ---------- CSS selector and robust description ---------- */
  const cssEsc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c));
  const attrSel = (t, a, v) => `${t}[${a}="${String(v).replace(/["\\]/g, '\\$&')}"]`;
  const uniq = (root, sel) => { try { return root.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const goodId = (id) => !!id && id.length < 60 && !/\d{4,}|^\d|[:{}[\]]|^(ember|react|ng-|mui-|radix-|headlessui-|j_id|gwt-|ext-)/i.test(id);
  function cssFor(el) {
    const root = (el.getRootNode && el.getRootNode()) || D;
    const t = tag(el);
    if (goodId(el.id) && uniq(root, '#' + cssEsc(el.id))) return '#' + cssEsc(el.id);
    for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy', 'name', 'aria-label', 'placeholder', 'title', 'alt']) {
      const v = el.getAttribute(a);
      if (v && v.length < 80) { const s = attrSel(t, a, v); if (uniq(root, s)) return s; }
    }
    const classes = Array.from(el.classList || []).filter((c) => /^[a-zA-Z][\w-]{1,30}$/.test(c) && !/\d{3,}|^(on|active|is-|has-|hover|focus|selected|open|ng-|css-|sc-|jsx-)/i.test(c)).slice(0, 3).map((c) => '.' + cssEsc(c)).join('');
    if (t === 'a') {
      const h = el.getAttribute('href');
      if (h && h.length < 140 && !/^javascript:/i.test(h)) {
        const s = attrSel('a', 'href', h); if (uniq(root, s)) return s;
        if (classes && uniq(root, 'a' + classes + s.slice(1))) return 'a' + classes + s.slice(1);
      }
    }
    if (classes && uniq(root, t + classes)) return t + classes;
    if ((t === 'input' || t === 'button') && el.getAttribute('type') && el.getAttribute('value') && el.getAttribute('value').length < 60 && !isSecretField(el)) {
      const s = `${t}[type="${el.getAttribute('type')}"]` + `[value="${el.getAttribute('value').replace(/["\\]/g, '\\$&')}"]`;
      if (uniq(root, s)) return s;
    }
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && tag(cur) !== 'html') {
      if (cur !== el && goodId(cur.id) && uniq(root, '#' + cssEsc(cur.id))) { parts.unshift('#' + cssEsc(cur.id)); break; }
      let part = tag(cur);
      const parent = cur.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (uniq(root, parts.join(' > '))) return parts.join(' > ');
      cur = parent;
    }
    return parts.join(' > ');
  }
  // A link or button that wraps a title and a description (a "card"): its accessible name is all of its text, which
  // is right for finding it but too long to read in a step. short = its first line, used only to describe the step.
  const SHORT_ROLES = new Set(['link', 'button', 'menuitem', 'tab', 'option', 'treeitem']);
  function shortName(el, role, name) {
    if (!name || !SHORT_ROLES.has(role) || el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) return null;
    let lines;
    try { lines = String(el.innerText || '').split('\n').map(norm).filter(Boolean); } catch (e) { return null; }
    const first = lines[0] || '';
    return lines.length > 1 && first.length >= 2 && first.length <= 60 && name.length > first.length + 3 && name.startsWith(first) ? first : null;
  }
  function describe(el) {
    const role = roleOf(el);
    const name = nameOf(el, role);
    const t = tag(el);
    const fieldish = isField(el);
    const label = fieldish ? labelsText(el) || norm(textOfIds(el, 'aria-labelledby')) : '';
    const placeholder = norm(el.getAttribute('placeholder'));
    let text = '';
    if (!fieldish) { text = norm(el.innerText || el.textContent || ''); if (text.length > 80) text = ''; }
    const css = cssFor(el);
    let nth = 0;
    try { const root = (el.getRootNode && el.getRootNode()) || D; nth = Math.max(0, Array.from(root.querySelectorAll(css)).indexOf(el)); } catch (e) { /* ignore */ }
    return {
      role: role || null, name: name && name.length <= 200 ? name : null, short: shortName(el, role, name), label: label || null,
      placeholder: placeholder || null, text: text || null, css, nth, tag: t,
      type: t === 'input' ? inputType(el) : null, secret: isSecretField(el), captcha: isCaptchaEl(el), code: isCodeField(el),
    };
  }
  function box(el) {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight };
  }
  api.describe = describe;
  api.box = box;
  api.roleOf = roleOf;
  api.nameOf = (el) => nameOf(el);

  const CLICKABLE = 'a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=treeitem],[onclick]';
  function clickable(el) {
    if (!el || el.nodeType !== 1) return el;
    const c = el.closest ? el.closest(CLICKABLE) : null;
    if (c) return c;
    let cur = el; let best = null;
    while (cur && cur.nodeType === 1 && tag(cur) !== 'body') {
      const cs = style(cur);
      if (cs && cs.cursor === 'pointer') best = cur; else if (best) break;
      cur = cur.parentElement;
    }
    return best || el;
  }

  /* ---------- deep query (open shadow roots) ---------- */
  function allDeep(root, sel, out) {
    try { for (const el of root.querySelectorAll(sel)) out.push(el); } catch (e) { return out; }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) allDeep(el.shadowRoot, sel, out);
    return out;
  }
  api.byRef = (ref) => allDeep(D, `[data-tr-ref="${String(ref).replace(/["\\]/g, '')}"]`, [])[0] || null;

  /* ---------- snapshot ---------- */
  const SNAP = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=textbox],[role=searchbox],[role=switch],[role=treeitem],[onclick],[contenteditable=""],[contenteditable="true"],h1,h2,h3,img[alt]:not([alt=""]),iframe';
  function valueOf(el) {
    const t = tag(el);
    if (t === 'select') { const o = Array.from(el.selectedOptions || []).map((x) => norm(x.label || x.textContent)); return cut(o.join(', '), 160); }
    if (t === 'input') {
      const ty = inputType(el);
      if (ty === 'checkbox' || ty === 'radio') return undefined;
      if (ty === 'file') return Array.from(el.files || []).map((f) => f.name).join(', ');
    }
    if (isSecretField(el)) return el.value ? '••••' : '';
    return cut(el.value, 200);
  }
  function labelVisible(el) { try { return Array.from(el.labels || []).some(isVisible); } catch (e) { return false; } }
  api.snapshot = (start, max) => {
    start = start || 0; max = max || 300;
    for (const e of allDeep(D, '[data-tr-ref]', [])) e.removeAttribute('data-tr-ref');
    const out = []; let i = start;
    for (const el of allDeep(D, SNAP, [])) {
      if (out.length >= max) break;
      if (el.closest && el.closest('tr-rec-ui')) continue;
      const t = tag(el);
      const vis = isVisible(el);
      if (!vis && !(isField(el) && labelVisible(el))) continue;
      const r = el.getBoundingClientRect();
      const ref = 'e' + (++i);
      el.setAttribute('data-tr-ref', ref);
      const role = roleOf(el);
      const o = { ref, role: role || t, name: cut(nameOf(el, role), 120), tag: t };
      if (t === 'input') o.type = inputType(el);
      if (isField(el)) {
        const v = valueOf(el); if (v !== undefined) o.value = v;
        const lb = labelsText(el); if (lb) o.label = cut(lb, 120);
        const ph = el.getAttribute('placeholder'); if (ph) o.placeholder = cut(ph, 80);
        if (el.required) o.required = true;
      }
      if (o.type === 'checkbox' || o.type === 'radio') o.checked = !!el.checked;
      else if (el.hasAttribute('aria-checked')) o.checked = el.getAttribute('aria-checked') === 'true';
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') o.disabled = true;
      if (t === 'a') { const h = el.getAttribute('href') || ''; if (h && h.length <= 160 && !/^javascript:/i.test(h)) o.href = h; }
      o.x = Math.round(r.left); o.y = Math.round(r.top); o.w = Math.round(r.width); o.h = Math.round(r.height);
      o.visible = vis && inView(r);
      out.push(o);
    }
    return { elements: out, next: i, text: api.visibleText(6000), title: D.title, url: location.href };
  };
  api.visibleText = (max) => {
    let s = '';
    try { s = (D.body && D.body.innerText) || ''; } catch (e) { s = ''; }
    s = s.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
    return s.slice(0, max || 6000);
  };
  api.hasText = (text) => norm(api.visibleText(200000)).toLowerCase().includes(norm(text).toLowerCase());

  /* ---------- human verification detection (never solved by the engine) ---------- */
  const CAP_RE = /recaptcha|hcaptcha|turnstile|challenges\.cloudflare|captcha|arkoselabs|funcaptcha|geetest/i;
  const ROBOT_RE = /n[ãa]o\s+sou\s+(um\s+)?rob[ôo]|i'?m\s+not\s+a\s+robot|not\s+a\s+robot|verifica[çc][ãa]o\s+humana|sou\s+humano/i;
  function smallBox(el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.width * r.height < 520 * 320; }
  function isCaptchaEl(el) {
    if (!el || el.nodeType !== 1) return false;
    if (window !== window.top && CAP_RE.test(location.href)) return true;
    let cur = el;
    for (let k = 0; cur && cur.nodeType === 1 && k < 4; k++, cur = cur.parentElement) {
      const s = (cur.id || '') + ' ' + (typeof cur.className === 'string' ? cur.className : '');
      if (/captcha/i.test(s) && smallBox(cur)) return true;
    }
    const lab = el.closest && el.closest('label');
    const txt = (isField(el) ? labelsText(el) : '') + ' ' + nameOf(el) + ' ' + (lab ? lab.innerText : '');
    return ROBOT_RE.test(txt);
  }
  api.isCaptchaEl = isCaptchaEl;
  /** The whole widget around a "Não sou um robô" checkbox (for the highlight in the live view). */
  function widgetOf(cb) {
    let cur = cb.parentElement;
    for (let k = 0; cur && cur.nodeType === 1 && k < 4; k++, cur = cur.parentElement) {
      const s = (cur.id || '') + ' ' + (typeof cur.className === 'string' ? cur.className : '');
      if (/captcha|recaptcha|robot|robo/i.test(s) && smallBox(cur) && isVisible(cur)) return cur;
    }
    const lab = cb.closest && cb.closest('label');
    if (lab && isVisible(lab)) return lab;
    return isVisible(cb) ? cb : cb.parentElement;
  }
  api.detectNeed = (only) => {
    const resp = D.querySelector('textarea[name="g-recaptcha-response"], textarea[name="h-captcha-response"], input[name="cf-turnstile-response"]');
    const solved = !!(resp && resp.value);
    for (const f of D.querySelectorAll('iframe')) {
      if ((CAP_RE.test(f.src || '') || CAP_RE.test(f.title || '')) && isVisible(f)) {
        const r = f.getBoundingClientRect();
        if (r.width > 40 && r.height > 40 && !solved) return { kind: 'captcha', reason: 'iframe', box: box(f) };
      }
    }
    for (const cb of allDeep(D, 'input[type=checkbox], [role=checkbox]', [])) {
      const checked = tag(cb) === 'input' ? cb.checked : cb.getAttribute('aria-checked') === 'true';
      if (checked) continue;
      const lab = cb.closest && cb.closest('label');
      const txt = labelsText(cb) + ' ' + nameOf(cb) + ' ' + (lab ? lab.innerText : '') + ' ' + (cb.parentElement ? cb.parentElement.innerText : '');
      if (ROBOT_RE.test(txt) && (isVisible(cb) || labelVisible(cb) || (cb.parentElement && isVisible(cb.parentElement)))) return { kind: 'captcha', reason: 'checkbox', box: box(widgetOf(cb)) };
    }
    for (const el of allDeep(D, '[class*=captcha i], [id*=captcha i], img[src*=captcha i], img[alt*=captcha i]', [])) {
      if (!isVisible(el) || !smallBox(el)) continue;
      const scope = tag(el) === 'img' ? (el.closest('form') || el.parentElement) : el;
      const input = scope && scope.querySelector('input[type=text], input:not([type])');
      if (input && !input.value && isVisible(input)) return { kind: 'captcha', reason: 'image', box: box(el) };
      const cb = el.querySelector && el.querySelector('input[type=checkbox]');
      if (cb && !cb.checked) return { kind: 'captcha', reason: 'widget', box: box(el) };
    }
    if (only === 'captcha') return null;
    for (const inp of allDeep(D, 'input', [])) {
      if (!isVisible(inp) || inp.disabled || inp.readOnly || inp.value) continue;
      if (isCodeField(inp)) return { kind: 'code', reason: 'field', box: box(inp) };
    }
    const txt = api.visibleText(20000);
    if (/certificado digital/i.test(txt) && /(selecion|escolh|insira|conect|aguardando|n[ãa]o (foi )?(encontrad|reconhecid|detectad|localizad))/i.test(txt)) return { kind: 'cert', reason: 'text' };
    return null;
  };

  /* ---------- recorder (only active between rec.start and the end of the recording) ---------- */
  const rec = { active: false, startedAt: 0, count: 0, pos: 'top', host: null, ui: null, seq: 0, lastDown: null, lastVal: new WeakMap(), timer: null, showTimer: null, lastEnterAt: 0, flashBox: null };
  api.rec = rec;
  const send = (p) => { try { const f = window.__trRec; if (typeof f === 'function') return f(p); } catch (e) { /* ignore */ } return Promise.resolve(null); };
  const ours = (e) => { const p = e.composedPath ? e.composedPath() : []; return !!rec.host && p.includes(rec.host); };
  const evTarget = (e) => {
    const p = e.composedPath ? e.composedPath() : [];
    const t = p[0] && p[0].nodeType === 1 ? p[0] : e.target;
    return t && t.nodeType === 1 ? t : t && t.parentElement;
  };

  const CSS_TEXT = `
:host{all:initial}
.bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;background:#E5121B;color:#fff;border-radius:12px;padding:6px 6px 6px 14px;font:600 14px/1.2 "Segoe UI",Inter,system-ui,-apple-system,Arial,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35),0 0 0 1px rgba(0,0,0,.08);pointer-events:auto;user-select:none;white-space:nowrap;z-index:2}
.bar.bottom{top:auto;bottom:10px}
.dot{width:10px;height:10px;border-radius:50%;background:#fff;animation:trb 1.2s infinite}
@keyframes trb{50%{opacity:.25}}
.lbl{letter-spacing:.2px}
.time{font-variant-numeric:tabular-nums;font-weight:500;opacity:.92}
.sep{width:1px;height:18px;background:rgba(255,255,255,.45)}
.count{font-weight:500}
button{all:unset;box-sizing:border-box;cursor:pointer;font:inherit}
.done{background:#fff;color:#141414;border-radius:8px;padding:8px 12px;display:inline-flex;align-items:center;gap:8px;font-weight:700}
.done:hover{background:#f2f2f2}
.done:focus-visible,.move:focus-visible{outline:2px solid #fff;outline-offset:2px}
.sq{width:10px;height:10px;background:#E5121B;border-radius:2px;display:inline-block}
.move{width:30px;height:30px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:16px;font-weight:700}
.move:hover{background:rgba(255,255,255,.2)}
.toast{position:fixed;top:64px;left:50%;transform:translateX(-50%);background:#141414;color:#fff;border-radius:10px;padding:9px 14px;font:500 13.5px/1.3 "Segoe UI",Inter,system-ui,-apple-system,Arial,sans-serif;display:flex;gap:9px;align-items:center;box-shadow:0 10px 30px rgba(0,0,0,.4);opacity:0;transition:opacity .2s;max-width:80vw;white-space:nowrap;overflow:hidden;pointer-events:none}
.toast.bottom{top:auto;bottom:64px}
.toast.show{opacity:1}
.toast b{font-weight:700;overflow:hidden;text-overflow:ellipsis}
.ok{flex:none;width:18px;height:18px;border-radius:50%;background:#1f9d55;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:700}
.c{position:fixed;width:26px;height:26px;border:3px solid #E5121B;pointer-events:none;opacity:.9}
.tl{top:3px;left:3px;border-right:0;border-bottom:0}.tr{top:3px;right:3px;border-left:0;border-bottom:0}
.bl{bottom:3px;left:3px;border-right:0;border-top:0}.br{bottom:3px;right:3px;border-left:0;border-top:0}
.flash{position:fixed;border:3px solid #E5121B;border-radius:6px;box-shadow:0 0 0 4px rgba(229,18,27,.2);pointer-events:none;opacity:0;transition:opacity .3s}
.flash.show{opacity:1}`;
  function mk(t, cls, text) { const e = D.createElement(t); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function fmtTime(ms) { const s = Math.max(0, Math.floor(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
  function ensureUI() {
    if (!rec.active || window !== window.top || !D.documentElement) return;
    if (rec.host && rec.host.isConnected) return;
    const host = D.createElement('tr-rec-ui');
    host.style.setProperty('all', 'initial', 'important');
    host.style.setProperty('position', 'fixed', 'important');
    host.style.setProperty('inset', '0', 'important');
    host.style.setProperty('pointer-events', 'none', 'important');
    host.style.setProperty('z-index', '2147483647', 'important');
    host.style.setProperty('display', 'block', 'important');
    const root = host.attachShadow({ mode: 'closed' });
    try { const sh = new CSSStyleSheet(); sh.replaceSync(CSS_TEXT); root.adoptedStyleSheets = [sh]; } catch (e) { root.appendChild(mk('style', null, CSS_TEXT)); }
    const ui = {};
    for (const k of ['tl', 'tr', 'bl', 'br']) root.appendChild(mk('div', 'c ' + k));
    ui.flash = root.appendChild(mk('div', 'flash'));
    ui.bar = root.appendChild(mk('div', 'bar'));
    ui.bar.setAttribute('role', 'toolbar');
    ui.bar.setAttribute('aria-label', 'Gravação do Task REC');
    ui.bar.appendChild(mk('span', 'dot'));
    ui.bar.appendChild(mk('span', 'lbl', 'Gravando'));
    ui.time = ui.bar.appendChild(mk('span', 'time', '00:00'));
    ui.bar.appendChild(mk('span', 'sep'));
    ui.count = ui.bar.appendChild(mk('span', 'count', ''));
    ui.done = ui.bar.appendChild(mk('button', 'done'));
    ui.done.appendChild(mk('span', 'sq'));
    ui.doneText = ui.done.appendChild(mk('span', null, 'Concluir gravação'));
    ui.done.title = 'Terminei de mostrar a tarefa';
    ui.move = ui.bar.appendChild(mk('button', 'move', '↓'));
    ui.move.title = 'Mover esta barra para baixo';
    ui.move.setAttribute('aria-label', 'Mover a barra');
    ui.toast = root.appendChild(mk('div', 'toast'));
    ui.toastOk = ui.toast.appendChild(mk('span', 'ok', '✓'));
    ui.toastA = ui.toast.appendChild(mk('span', null, ''));
    ui.toastB = ui.toast.appendChild(mk('b', null, ''));
    ui.done.addEventListener('click', (e) => {
      e.stopPropagation();
      ui.doneText.textContent = 'Concluindo…';
      send({ t: 'done' });
    });
    ui.move.addEventListener('click', (e) => { e.stopPropagation(); rec.pos = rec.pos === 'top' ? 'bottom' : 'top'; place(); send({ t: 'pos', pos: rec.pos }); });
    // Keep pointer events on the bar from reaching the page.
    for (const ev of ['pointerdown', 'mousedown', 'mouseup', 'click']) ui.bar.addEventListener(ev, (e) => e.stopPropagation());
    rec.host = host; rec.ui = ui;
    D.documentElement.appendChild(host);
    place(); paint();
  }
  function place() {
    const ui = rec.ui; if (!ui) return;
    const b = rec.pos === 'bottom';
    ui.bar.classList.toggle('bottom', b); ui.toast.classList.toggle('bottom', b);
    ui.move.textContent = b ? '↑' : '↓';
    ui.move.title = b ? 'Mover esta barra para cima' : 'Mover esta barra para baixo';
  }
  function paint() {
    const ui = rec.ui; if (!ui) return;
    ui.time.textContent = fmtTime(Date.now() - rec.startedAt);
    ui.count.textContent = rec.count === 1 ? '1 passo' : rec.count + ' passos';
  }
  function hideUI() {
    if (!rec.host) return;
    rec.host.style.setProperty('visibility', 'hidden', 'important');
    clearTimeout(rec.showTimer);
    rec.showTimer = setTimeout(showUI, 1500);
  }
  function showUI(flash) {
    clearTimeout(rec.showTimer);
    if (!rec.host) return;
    rec.host.style.setProperty('visibility', 'visible', 'important');
    if (flash && rec.ui && flash.w > 0) {
      const f = rec.ui.flash;
      f.style.left = flash.x - 4 + 'px'; f.style.top = flash.y - 4 + 'px';
      f.style.width = flash.w + 2 + 'px'; f.style.height = flash.h + 2 + 'px';
      f.classList.add('show');
      setTimeout(() => f.classList.remove('show'), 700);
    }
  }
  function startRec(st) {
    rec.active = true;
    rec.startedAt = (st && st.startedAt) || Date.now();
    rec.count = (st && st.count) || 0;
    rec.pos = (st && st.pos) || 'top';
    if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', ensureUI, { once: true }); else ensureUI();
    clearInterval(rec.timer);
    rec.timer = setInterval(() => { if (!rec.active) return; ensureUI(); paint(); }, 1000);
  }
  rec.start = (st) => { startRec(st); return true; };
  rec.stop = () => {
    rec.active = false;
    clearInterval(rec.timer); clearTimeout(rec.showTimer);
    if (rec.host) rec.host.remove();
    rec.host = null; rec.ui = null;
    return true;
  };
  rec.hide = () => { hideUI(); return true; };
  rec.show = (flash) => { showUI(flash); return true; };
  rec.update = (o) => {
    if (o && typeof o.count === 'number') rec.count = o.count;
    paint();
    if (o && o.toast && rec.ui) {
      const ui = rec.ui;
      ui.toastA.textContent = o.toast.a || '';
      ui.toastB.textContent = o.toast.b || '';
      ui.toast.classList.add('show');
      clearTimeout(ui.toastTimer);
      ui.toastTimer = setTimeout(() => ui.toast.classList.remove('show'), 2600);
    }
    return true;
  };
  rec.doneBox = () => (rec.ui ? box(rec.ui.done) : null);

  function recordFill(el) {
    if (isCaptchaEl(el)) { send({ t: 'human', kind: 'captcha', d: describe(el), box: box(el) }); return; }
    if (isSecretField(el) || el.hasAttribute('data-tr-vault-item')) {
      // The value of a secret field is never read.
      const last = rec.lastVal.get(el);
      if (last && last.secret && Date.now() - last.at < 4000) return;
      rec.lastVal.set(el, { secret: true, at: Date.now() });
      hideUI();
      send({ t: 'fill', secret: true, field: el.getAttribute('data-tr-vault-field') || 'password', itemId: el.getAttribute('data-tr-vault-item') || null, d: describe(el), box: box(el) });
      return;
    }
    if (isCodeField(el)) { send({ t: 'human', kind: 'code', d: describe(el), box: box(el) }); return; }
    const v = el.value;
    const last = rec.lastVal.get(el);
    if (last && last.v === v) return;
    rec.lastVal.set(el, { v, at: Date.now() });
    hideUI();
    send({ t: 'fill', d: describe(el), box: box(el), value: v });
  }
  addEventListener('pointerdown', (e) => {
    if (!rec.active || !e.isTrusted || ours(e) || e.button !== 0) return;
    const raw = evTarget(e); if (!raw) return;
    const el = clickable(raw);
    rec.lastDown = { seq: ++rec.seq, el, at: Date.now() };
    hideUI();
    send({ t: 'down', seq: rec.seq, box: box(el) });
  }, true);
  addEventListener('click', (e) => {
    if (!rec.active || !e.isTrusted || ours(e)) return;
    if (e.detail === 0 && Date.now() - rec.lastEnterAt < 600) return; // click synthesised by Enter (already recorded as a key press)
    const raw = evTarget(e); if (!raw) return;
    const el = clickable(raw); const t = tag(el);
    if (t === 'input' && !['button', 'submit', 'reset', 'image'].includes(inputType(el))) return; // recorded on change
    if (t === 'select' || t === 'textarea' || t === 'option') return;
    if (t === 'label') {
      const c = el.control;
      if (c && (tag(c) !== 'input' || !['button', 'submit', 'reset', 'image'].includes(inputType(c)))) return;
    }
    const seq = rec.lastDown && rec.lastDown.el === el && Date.now() - rec.lastDown.at < 5000 ? rec.lastDown.seq : null;
    if (isCaptchaEl(el)) { send({ t: 'human', kind: 'captcha', seq, d: describe(el), box: box(el) }); return; }
    send({ t: 'click', seq, d: describe(el), box: box(el) });
  }, true);
  addEventListener('change', (e) => {
    if (!rec.active || !e.isTrusted || ours(e)) return;
    const el = evTarget(e); if (!el) return;
    const t = tag(el);
    if (t === 'select') {
      const opts = Array.from(el.selectedOptions || []).map((o) => ({ label: norm(o.label || o.textContent), value: o.value }));
      hideUI();
      send({ t: 'select', d: describe(el), box: box(el), value: opts[0] || null, values: opts.length > 1 ? opts : undefined });
      return;
    }
    if (t === 'input') {
      const ty = inputType(el);
      if (ty === 'checkbox' || ty === 'radio') {
        const shown = isVisible(el) ? el : (Array.from(el.labels || []).find(isVisible) || el.parentElement || el);
        if (isCaptchaEl(el)) { send({ t: 'human', kind: 'captcha', d: describe(el), box: box(shown) }); return; }
        hideUI();
        send({ t: 'check', d: describe(el), box: box(shown), checked: !!el.checked });
        return;
      }
      if (ty === 'file') { send({ t: 'upload', d: describe(el), box: box(el), names: Array.from(el.files || []).map((f) => f.name) }); return; }
    }
    if (t === 'input' || t === 'textarea') recordFill(el);
  }, true);
  addEventListener('keydown', (e) => {
    if (!rec.active || !e.isTrusted || ours(e)) return;
    const k = e.key;
    if (k !== 'Enter' && k !== 'Escape' && !/^F\d{1,2}$/.test(k)) return;
    const el = evTarget(e);
    const t = tag(el);
    if (k === 'Enter' && (t === 'textarea' && !e.ctrlKey)) return;
    if (k === 'Enter' && (t === 'button' || t === 'a' || (t === 'input' && ['button', 'submit', 'reset', 'image', 'checkbox', 'radio'].includes(inputType(el))))) return; // becomes a click
    if (k === 'Enter' && (t === 'input' || t === 'textarea')) recordFill(el);
    rec.lastEnterAt = k === 'Enter' ? Date.now() : rec.lastEnterAt;
    const real = el && el !== D.body && el !== D.documentElement;
    hideUI();
    const msg = { t: 'press', key: k, d: real ? describe(el) : null, box: real ? box(el) : null };
    if (k === 'Enter' && t === 'input' && el.form && !e.defaultPrevented && !e.isComposing) {
      // Hold the implicit form submission until the engine has taken the step's screenshot
      // (otherwise the picture would race the navigation). Site handlers still receive the key.
      const form = el.form;
      let siteCancelled = false;
      const orig = e.preventDefault.bind(e);
      try { Object.defineProperty(e, 'preventDefault', { value: () => { siteCancelled = true; orig(); }, configurable: true }); } catch (x) { /* keep default */ }
      orig();
      let fired = false;
      const go = () => { if (fired) return; fired = true; if (!siteCancelled && el.isConnected) implicitSubmit(form); };
      msg.hold = true;
      Promise.resolve(send(msg)).then(go, go);
      setTimeout(go, 1500);
      return;
    }
    send(msg);
  }, true);
  function implicitSubmit(form) {
    const els = Array.from(form.elements || []);
    const btn = els.find((b) => (tag(b) === 'button' && b.type === 'submit') || (tag(b) === 'input' && ['submit', 'image'].includes(inputType(b))));
    if (btn) { if (!btn.disabled) btn.click(); return; }
    const blocking = els.filter((x) => tag(x) === 'input' && ['text', 'search', 'url', 'tel', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number'].includes(inputType(x)));
    if (blocking.length <= 1) { try { form.requestSubmit(); } catch (x) { form.submit(); } }
  }

  // Ask the engine whether a recording is going on (new documents during a recording).
  const hello = () => {
    if (typeof window.__trRec !== 'function') return false;
    send({ t: 'hello' }).then((st) => { if (st && st.active) startRec(st); }).catch(() => {});
    return true;
  };
  if (!hello()) {
    setTimeout(hello, 0);
  }

  window.__tr = api;
  return 'ok';
}

export const PAGE_LIB = `(${pageLib.toString()})();`;
