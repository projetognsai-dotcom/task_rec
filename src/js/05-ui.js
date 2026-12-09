/* Task REC UI kit — TR.ui (owner: ui). See docs/CONTRACTS.md §4 and docs/reports/ui.md.
 *
 * Views/router  TR.ui.view(name, {render(root, params), leave(), beforeLeave(), header:false, fill:true})
 *               TR.ui.go(name, params, {replace}) → Promise ; TR.ui.back() ; TR.ui.current {name, params}
 *               TR.ui.hasView(name) ; TR.ui.mount(appEl) (shell: header + #tr-view)
 * Dialogs       TR.ui.modal / confirm / prompt ; TR.ui.toast ; TR.ui.menu ; TR.ui.tooltip
 * Markup        TR.ui.icon / logo / spinner / dots → trusted markup (a TR.raw object: works inside
 *               TR.html`…`, TR.el(tag,{html}), innerHTML and `${…}`). TR.ui.iconEl(name) → SVGElement.
 *               TR.ui.empty({icon,title,text,action}) → Element
 * Header        TR.ui.header(root) ; TR.ui.refreshHeader()
 * Config        TR.ui.cfg() (cached cfg/app) ; TR.ui.reloadCfg() ; TR.ui.saveCfg(patch) ; TR.ui.applyCfg(cfg)
 *               TR.ui.uploadLogo() ; TR.ui.removeLogo()
 * Toasts        TR.ui.toast(text,{kind,ms,action}) ; TR.ui.clearToasts({all}) (stale ones go on every view
 *               change, all on Sair) ; on chat pages they sit at the top of the conversation, one at a time
 * Read-only     TR.ui.readOnly() (TR.store.readOnly: a Viewer) ; TR.ui.guardWrite() → false + explanation
 *               when this person can only view ; the shell shows a banner (#tr-ro) while read-only
 * Helpers       TR.ui.isAdmin() ; TR.ui.member() ; TR.ui.initials(name) ; TR.ui.rgba(hex,a)
 *               TR.ui.pickFiles({accept,multiple}) → Promise<File[]> ; TR.ui.busy(button, on, text)
 *               TR.ui.loading(root, text) ; TR.ui.openVault()
 */
(() => {
  const TR = (window.TR = window.TR || {});
  const ui = (TR.ui = TR.ui || {});
  const esc = TR.esc;
  const raw = TR.raw;

  /* ------------------------------------------------------------------ icons */
  // Extra icons used by the UI that the shared sprite may not have yet. Injected only when missing
  // (the sprite wins if the lead adds a symbol with the same id). Requested in docs/requests/ui-to-lead.md.
  const EXTRA_ICONS = {
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    history: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18c1 0 1.5-.7 1.5-1.5 0-.4-.2-.8-.4-1.1-.3-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.4-4-7.9-9-7.9z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="10.5" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-5M12 8h.01"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.3"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
    cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M3 4h2l2.5 11h11L21 8H6.2"/>',
    truck: '<path d="M3 6h11v10H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    building: '<path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M16 9h3a1 1 0 0 1 1 1v11M2 21h20M8 7h4M8 11h4M8 15h4"/>',
    scale: '<path d="M12 3v18M7 21h10M5 7h14M5 7l-3 6a3 3 0 0 0 6 0zM19 7l-3 6a3 3 0 0 0 6 0z"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
  };
  function injectIcons() {
    const missing = Object.keys(EXTRA_ICONS).filter((n) => !document.getElementById('i-' + n));
    if (!missing.length) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'absolute';
    svg.id = 'tr-ui-icons';
    svg.innerHTML = missing.map((n) => `<symbol id="i-${n}" viewBox="0 0 24 24">${EXTRA_ICONS[n]}</symbol>`).join('');
    (document.body || document.documentElement).prepend(svg);
  }
  if (document.body) injectIcons(); else document.addEventListener('DOMContentLoaded', injectIcons);

  const cleanName = (n) => String(n || '').replace(/^i-/, '').replace(/[^a-z0-9-]/gi, '');
  /** Trusted markup for a sprite icon. */
  ui.icon = (name, cls = 'i') => raw(`<svg class="${esc(cls)}" aria-hidden="true" focusable="false"><use href="#i-${cleanName(name)}"/></svg>`);
  /** Same icon as an SVGElement (for TR.el children). */
  ui.iconEl = (name, cls = 'i') => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#i-' + cleanName(name)); s.append(u);
    return s;
  };
  /** Task REC logo (#lg-taskrec) with the "uma solução AIA TECH" signature. cls: '' | 'sm' | 'lg'. */
  ui.logo = (cls = '', { signature = true } = {}) => raw(
    `<span class="tr-logo ${esc(cls)}"><svg class="mk" viewBox="0 0 846 216" role="img" aria-label="Task REC"><use href="#lg-taskrec"/></svg>` +
    (signature ? '<span class="sg">uma solução <svg viewBox="0 0 272 100" role="img" aria-label="AIA"><use href="#lg-aia"/></svg> TECH</span>' : '') +
    '</span>');
  ui.spinner = (text = '', cls = '') => raw(`<span class="spinner-wrap" role="status"><span class="spinner ${esc(cls)}" aria-hidden="true"></span>${text ? `<span>${esc(text)}</span>` : '<span class="sr-only">Carregando</span>'}</span>`);
  ui.dots = (text = '') => raw(`<span class="dots-text" role="status">${esc(text)}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></span>`);
  ui.loading = (root, text = 'Carregando…') => {
    if (!root) return;
    root.replaceChildren(TR.el('div', { class: 'boot-wait', html: ui.spinner(text) }));
  };

  /** Empty state. action: {label, icon, kind, onClick} or a Node. Returns an Element. */
  ui.empty = ({ icon = 'doc', title = '', text = '', action = null } = {}) => {
    const box = TR.el('div', { class: 'empty' },
      TR.el('div', { class: 'ei', html: ui.icon(icon) }),
      title ? TR.el('h3', { text: title }) : null,
      text ? TR.el('p', { text }) : null);
    if (action instanceof Node) box.append(action);
    else if (action && action.label) {
      const b = TR.el('button', { class: 'btn ' + kindClass(action.kind || 'primary'), type: 'button' });
      b.innerHTML = TR.html`${action.icon ? ui.icon(action.icon) : ''}<span>${action.label}</span>`;
      b.addEventListener('click', (e) => action.onClick?.(e));
      box.append(b);
    }
    return box;
  };

  /* ------------------------------------------------------------------ helpers */
  ui.initials = (name) => {
    const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'e', '·', '-', '/', '&']);
    const words = String(name || '').trim().split(/[\s·/\-&]+/).filter((w) => w && !STOP.has(w.toLowerCase()));
    if (!words.length) return '?';
    const a = words[0][0] || '';
    const b = words.length > 1 ? words[words.length - 1][0] : (words[0][1] || '');
    return (a + b).toUpperCase();
  };
  const HEX = /^#([0-9a-f]{6})$/i;
  ui.validHex = (c) => (typeof c === 'string' && HEX.test(c.trim()) ? c.trim().toLowerCase() : null);
  ui.rgba = (hex, a = 1) => {
    const h = ui.validHex(hex); if (!h) return `rgba(155,155,155,${a})`;
    const n = parseInt(h.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };
  ui.member = () => { try { return TR.auth?.current?.() || null; } catch { return null; } };
  /** Without TR.auth (local demo) the person is treated as admin so every screen can be seen. */
  ui.isAdmin = () => { try { return TR.auth ? !!TR.auth.isAdmin?.() : true; } catch { return false; } };
  ui.openVault = () => (TR.vault?.open ? TR.vault.open() : ui.go('vault'));
  /** Show a busy state on a button (disables it). */
  ui.busy = (btn, on, text) => {
    if (!btn) return;
    if (on) {
      if (!btn.dataset.trLabel) btn.dataset.trLabel = btn.innerHTML;
      btn.disabled = true; btn.setAttribute('aria-busy', 'true');
      btn.innerHTML = `<span class="spinner" aria-hidden="true" style="width:14px;height:14px;border-width:2px"></span>${text ? `<span>${esc(text)}</span>` : ''}`;
    } else {
      if (btn.dataset.trLabel) btn.innerHTML = btn.dataset.trLabel;
      delete btn.dataset.trLabel; btn.disabled = false; btn.removeAttribute('aria-busy');
    }
  };
  /** Opens the system file picker. Resolves [] when cancelled. */
  ui.pickFiles = ({ accept = '', multiple = false } = {}) => new Promise((resolve) => {
    const inp = TR.el('input', { type: 'file', accept: accept || null, multiple: multiple || null, style: { position: 'fixed', left: '-9999px' } });
    let done = false;
    const finish = (files) => { if (done) return; done = true; inp.remove(); resolve(files); };
    inp.addEventListener('change', () => finish(Array.from(inp.files || [])));
    inp.addEventListener('cancel', () => finish([]));
    document.body.append(inp);
    inp.click();
  });
  const kindClass = (k) => ({ primary: 'btn-primary', danger: 'btn-danger', ghost: 'btn-ghost', rec: 'btn-rec', accent: 'btn-accent' }[k] || '');
  // storage codes → TR.store.userMessage (read_only → "você só tem acesso para ver…"); Claude codes → TR.ai.errorText;
  // the app's own pt-BR messages pass through; never a platform's English text or a raw code
  const STORE_CODES = /^(read_only|permission_denied|quota_exceeded|invalid_argument|resource_exhausted|revoked|too_large|unsupported_type|quota_or_state|store_unavailable|timeout|not_found|already|locked|empty|inactive|forbidden|self|last_admin|auth)$/;
  const AI_CODES = /^(not_granted|sampling_disabled|not_declared|capability_disabled|capability_removed|rate_limited|session_expired|refused|invalid_json|upstream_error|unavailable|prompt_too_large|image_rejected)$/;
  const friendly = (e, fallback = 'Algo não deu certo. Tente de novo em instantes.') => {
    const c = e && typeof e.code === 'string' ? e.code : '';
    if (c && (STORE_CODES.test(c) || c.startsWith('field:')) && TR.store?.userMessage) return TR.store.userMessage(e);
    if (c === 'cancelled') return 'Parado.';
    if (c && AI_CODES.test(c) && TR.ai?.errorText) return TR.ai.errorText(c);
    const m = e && typeof e.message === 'string' ? e.message : '';
    if (m && m.length < 400 && /[ãõçáéíóúâêô]|\bnão\b/i.test(m) && !/^[A-Z_]{3,}\b/.test(m)) return m; // our own pt-BR message
    return fallback;
  };
  ui.friendlyError = friendly;

  /* ------------------------------------------------------------------ shell + router */
  const views = new Map();
  const hist = [];
  const NO_HEADER = new Set(['login', 'setup']);
  let cur = null; // {name, params, def, host}
  let navToken = 0;
  ui.current = null;

  ui.view = (name, def) => { if (!name || !def || typeof def.render !== 'function') throw new Error('TR.ui.view: render required'); views.set(name, def); return def; };
  ui.hasView = (name) => views.has(name);

  /** Builds the shell inside #app (idempotent): header + view root. */
  ui.mount = (app = document.getElementById('app')) => {
    if (!app) { app = TR.el('div', { id: 'app' }); document.body.append(app); }
    let header = app.querySelector(':scope > #tr-header');
    let main = app.querySelector(':scope > #tr-view');
    if (!header) { header = TR.el('header', { id: 'tr-header', class: 'tr-header' }); app.prepend(header); }
    if (!main) { main = TR.el('main', { id: 'tr-view', class: 'tr-view' }); app.append(main); }
    if (!app.querySelector(':scope > #tr-ro')) {
      header.after(TR.el('div', { id: 'tr-ro', class: 'tr-ro', role: 'note', hidden: true }));
      paintReadOnly();
      TR.store?.ready?.then?.(paintReadOnly, () => {});
    }
    if (!header.dataset.ready) { header.dataset.ready = '1'; ui.header(header); }
    return { app, header, view: main };
  };

  /* ------------------------------------------------------------------ read-only access (Viewers) */
  ui.readOnly = () => !!TR.store?.readOnly;
  const roText = () => TR.store?.READ_ONLY_TEXT || 'Você só tem acesso para ver o Task REC. Peça ao administrador a permissão para usar.';
  /** For write actions: resolves false (and explains why) when this person can only view. */
  ui.guardWrite = () => {
    if (!ui.readOnly()) return true;
    ui.toast(roText(), { kind: 'info', ms: 7000 });
    return false;
  };
  function paintReadOnly() {
    const box = document.getElementById('tr-ro');
    if (!box) return;
    const on = ui.readOnly();
    box.hidden = !on;
    if (on && !box.childElementCount) box.append(TR.el('span', { class: 'ro-i', html: ui.icon('info') }), TR.el('span', { text: roText() }));
  }
  TR.bus?.on?.('store:readonly', paintReadOnly);

  async function leaveCurrent() {
    if (!cur) return true;
    try { if (cur.def?.beforeLeave && (await cur.def.beforeLeave()) === false) return false; } catch (e) { console.error('[ui] beforeLeave', e); }
    try { cur.def?.leave?.(); } catch (e) { console.error('[ui] leave', cur.name, e); }
    return true;
  }

  /** Switch to a view. opts.replace: do not push the current view to history. */
  ui.go = async (name, params = {}, opts = {}) => {
    const shell = ui.mount();
    closeMenu(); hideTip();
    if (!(await leaveCurrent())) return false;
    ui.clearToasts();
    const token = ++navToken;
    if (cur && !opts.replace && !opts._back && !NO_HEADER.has(cur.name)) {
      hist.push({ name: cur.name, params: cur.params });
      if (hist.length > 40) hist.shift();
    }
    const def = views.get(name) || null;
    const host = TR.el('div', { class: `view view-${String(name).replace(/[^a-z0-9-]/gi, '')}` });
    if (def?.fill) host.classList.add('view-fill');
    shell.view.replaceChildren(host);
    shell.view.scrollTop = 0;
    cur = { name, params: params || {}, def, host };
    ui.current = { name, params: cur.params };
    shell.app.classList.toggle('no-header', def ? def.header === false || (def.header === undefined && NO_HEADER.has(name)) : false);
    shell.app.dataset.view = name;
    if (!def) {
      host.append(TR.el('div', { class: 'page' }, ui.empty({
        icon: 'compass', title: 'Esta parte ainda não está pronta',
        text: 'Ela vai aparecer aqui numa próxima versão do Task REC.',
        action: { label: 'Voltar para as áreas', icon: 'left', onClick: () => ui.go('areas') },
      })));
    } else {
      try { await def.render(host, cur.params); } catch (e) {
        console.error('[ui] render', name, e);
        if (token === navToken) {
          host.replaceChildren(TR.el('div', { class: 'page' }, ui.empty({
            icon: 'alert', title: 'Não consegui abrir esta tela',
            text: 'Algo deu errado ao carregar. Tente de novo; se continuar, feche e abra o Task REC.',
            action: { label: 'Tentar de novo', icon: 'refresh', onClick: () => ui.go(name, params, { replace: true }) },
          })));
        }
      }
    }
    if (token === navToken) TR.bus?.emit('ui:view', { name, params: cur.params });
    return true;
  };
  ui.back = () => {
    while (hist.length) {
      const h = hist.pop();
      if (h.name !== cur?.name || JSON.stringify(h.params) !== JSON.stringify(cur?.params)) return ui.go(h.name, h.params, { _back: true });
    }
    return ui.go('areas', {}, { _back: true });
  };
  ui.clearHistory = () => { hist.length = 0; };

  /* ------------------------------------------------------------------ modal */
  const modalStack = [];
  ui.modal = ({ title = '', body = null, actions = [], width = null, onClose = null, dismissable = true, cls = '' } = {}) => {
    const prevFocus = document.activeElement;
    const back = TR.el('div', { class: 'modal-back' });
    const box = TR.el('div', { class: 'modal' + (title ? '' : ' no-title') + (cls ? ' ' + cls : ''), role: 'dialog', 'aria-modal': 'true', tabindex: '-1' });
    if (width) box.style.width = typeof width === 'number' ? width + 'px' : String(width);
    let closed = false;
    const close = (reason = 'close') => {
      if (closed) return; closed = true;
      back.remove();
      const i = modalStack.indexOf(api); if (i >= 0) modalStack.splice(i, 1);
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') { try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ } }
      try { onClose?.(reason); } catch (e) { console.error('[ui] modal onClose', e); }
    };
    if (title) {
      const id = TR.uid('mt');
      box.setAttribute('aria-labelledby', id);
      const head = TR.el('div', { class: 'modal-head' }, TR.el('h2', { id, text: title }));
      if (dismissable) {
        const x = TR.el('button', { class: 'x', type: 'button', 'aria-label': 'Fechar', html: ui.icon('x') });
        x.addEventListener('click', () => close('dismiss'));
        head.append(x);
      }
      box.append(head);
    }
    const bodyEl = TR.el('div', { class: 'modal-body' });
    if (body instanceof Node) bodyEl.append(body);
    else if (body != null) bodyEl.innerHTML = String(body); // contract: string body is trusted markup
    box.append(bodyEl);
    const buttons = [];
    if (actions && actions.length) {
      const foot = TR.el('div', { class: 'modal-foot' });
      for (const a of actions) {
        const b = TR.el('button', { class: 'btn ' + kindClass(a.kind), type: 'button' });
        b.innerHTML = TR.html`${a.icon ? ui.icon(a.icon) : ''}<span>${a.label}</span>`;
        if (a.disabled) b.disabled = true;
        b.addEventListener('click', async () => {
          if (b.disabled) return;
          let r;
          try {
            const p = a.onClick ? a.onClick({ close, el: box, body: bodyEl, button: b }) : undefined;
            if (p && typeof p.then === 'function') { ui.busy(b, true); buttons.forEach((x) => (x.disabled = true)); }
            r = await p;
          } catch (e) {
            console.error('[ui] modal action', e);
            ui.toast(friendly(e), { kind: 'err' });
            r = false;
          } finally {
            if (b.getAttribute('aria-busy')) ui.busy(b, false);
            buttons.forEach((x, i) => (x.disabled = !!actions[i].disabled));
          }
          if (r === false) return;
          if (a.close !== false) close('action');
        });
        buttons.push(b); foot.append(b);
      }
      box.append(foot);
    }
    back.append(box);
    let downOnBack = false;
    back.addEventListener('mousedown', (e) => { downOnBack = e.target === back; });
    back.addEventListener('click', (e) => { if (e.target === back && downOnBack && dismissable) close('dismiss'); });
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = focusables(box); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    back.style.zIndex = String(400 + modalStack.length * 2);
    document.body.append(back);
    const api = { el: box, body: bodyEl, close, dismissable, buttons };
    modalStack.push(api);
    hideTip(); closeMenu();
    requestAnimationFrame(() => {
      // never steal the focus from a field the person (or a password manager) is already typing in:
      // text meant for "Senha" must not land in the first field of the form
      if (closed || (box.contains(document.activeElement) && document.activeElement !== box)) return;
      const target = box.querySelector('[autofocus]') || box.querySelector('.modal-body input:not([type=hidden]):not([disabled]), .modal-body textarea, .modal-body select')
        || buttons.find((b) => b.classList.contains('btn-primary') || b.classList.contains('btn-danger')) || box;
      try { target.focus({ preventScroll: true }); } catch { /* ignore */ }
    });
    return api;
  };
  const focusables = (root) => Array.from(root.querySelectorAll('button:not([disabled]), [href], input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
    .filter((x) => x.offsetParent !== null || x === document.activeElement);

  const textBlock = (text) => {
    const d = TR.el('div');
    String(text || '').split(/\n{1,}/).filter(Boolean).forEach((line) => d.append(TR.el('p', { text: line })));
    return d;
  };
  /** Resolves true when the person confirms. `text` is plain text (\n = new paragraph); `body` (Node) adds content. */
  ui.confirm = ({ title = 'Tem certeza?', text = '', body = null, ok = 'Confirmar', cancel = 'Cancelar', danger = false, width = 440 } = {}) => new Promise((resolve) => {
    let val = false;
    const content = textBlock(text);
    if (body instanceof Node) content.append(body);
    ui.modal({
      title, body: content, width,
      actions: [{ label: cancel, onClick: () => { val = false; } }, { label: ok, kind: danger ? 'danger' : 'primary', onClick: () => { val = true; } }],
      onClose: () => resolve(val),
    });
  });
  /** Resolves the typed text (trimmed, except passwords) or null when cancelled. */
  ui.prompt = ({ title = '', label = '', value = '', placeholder = '', ok = 'Salvar', cancel = 'Cancelar', type = 'text', hint = '', required = true, multiline = false, maxLength = 300, width = 460 } = {}) => new Promise((resolve) => {
    let val = null;
    const id = TR.uid('pf');
    const input = multiline
      ? TR.el('textarea', { class: 'input', id, placeholder, maxlength: String(maxLength), rows: '3' })
      : TR.el('input', { class: 'input', id, type: type === 'password' ? 'password' : 'text', placeholder, maxlength: String(maxLength), autocomplete: type === 'password' ? 'new-password' : 'off', spellcheck: type === 'password' ? 'false' : null });
    input.value = value || '';
    const err = TR.el('div', { class: 'err', role: 'alert' });
    const field = TR.el('div', { class: 'field' }, label ? TR.el('label', { for: id, text: label }) : null, input, hint ? TR.el('div', { class: 'hint', text: hint }) : null, err);
    const read = () => (type === 'password' ? input.value : input.value.trim());
    const submit = () => {
      const v = read();
      if (required && !v) { err.textContent = 'Escreva alguma coisa aqui antes de continuar.'; field.classList.add('invalid'); input.classList.add('shake'); setTimeout(() => input.classList.remove('shake'), 350); input.focus(); return false; }
      val = v; return true;
    };
    const m = ui.modal({
      title, body: field, width,
      actions: [{ label: cancel, onClick: () => { val = null; } }, { label: ok, kind: 'primary', onClick: () => submit() }],
      onClose: () => resolve(val),
    });
    input.addEventListener('input', () => { err.textContent = ''; field.classList.remove('invalid'); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); if (submit()) m.close('action'); }
    });
    requestAnimationFrame(() => { input.focus(); if (!multiline && type !== 'password') input.select(); });
  });

  /* ------------------------------------------------------------------ toast */
  let toastBox = null; const recentToasts = new Map();
  // On chat pages (task, vault) the newest message, its answer buttons and the composer are at the
  // bottom, so the toasts go to the top of the conversation (under the breadcrumb bar and the live
  // view), centred on the chat column, one at a time. Elsewhere they stay at the bottom centre.
  function chatAnchor() {
    const thread = TR.$$('.layout-chat .thread').find((t) => t.offsetParent !== null);
    const r = thread?.getBoundingClientRect();
    if (!r || r.height < 60 || r.width < 200) return null;
    return { top: Math.round(r.top + 10), left: Math.round(r.left + r.width / 2), width: Math.round(r.width) };
  }
  function placeToasts() {
    if (!toastBox) return;
    const a = chatAnchor();
    toastBox.classList.toggle('in-chat', !!a);
    toastBox.style.top = a ? a.top + 'px' : '';
    toastBox.style.left = a ? a.left + 'px' : '';
    toastBox.style.maxWidth = a ? Math.max(220, a.width - 32) + 'px' : '';
  }
  TR.bus?.on?.('ui:view', () => requestAnimationFrame(placeToasts));
  window.addEventListener('resize', () => placeToasts());
  /**
   * Removes toasts. {all:true}: every one (Sair: the next person must not read them). Otherwise (on a
   * view change) the stale ones: a toast made less than 1 s before the change is about it ("Área
   * criada", "Pronto, Rebeca!") and follows to the next screen once; sticky ones (ms:0) stay.
   */
  ui.clearToasts = ({ all = false } = {}) => {
    if (!toastBox) return;
    const now = Date.now();
    for (const t of Array.from(toastBox.children)) {
      if (!all) {
        if (t._sticky) continue;
        if (!t._carried && now - (t._at || 0) < 1000) { t._carried = true; continue; }
      }
      t.remove();
    }
  };
  TR.bus?.on?.('auth:changed', (d) => { if (!d?.member) ui.clearToasts({ all: true }); });
  ui.toast = (text, { kind = 'info', ms, action = null } = {}) => {
    const msg = String(text ?? ''); if (!msg) return null;
    const key = kind + '|' + msg; const now = Date.now();
    if (recentToasts.get(key) > now - 1500) return null;
    recentToasts.set(key, now);
    if (!toastBox || !toastBox.isConnected) {
      toastBox = TR.el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
      document.body.append(toastBox);
    }
    placeToasts();
    const t = TR.el('div', { class: 'toast ' + (['ok', 'err', 'info'].includes(kind) ? kind : 'info') });
    t.innerHTML = TR.html`<span class="ti">${ui.icon(kind === 'ok' ? 'check' : kind === 'err' ? 'x' : 'info')}</span><span class="tx"></span>`;
    t.querySelector('.tx').textContent = msg;
    const dismiss = () => { if (!t.isConnected) return; t.classList.add('leaving'); setTimeout(() => t.remove(), 200); };
    if (action && action.label) {
      const b = TR.el('button', { class: 'btn btn-sm', type: 'button', text: action.label });
      b.addEventListener('click', () => { dismiss(); action.onClick?.(); });
      t.append(b);
    }
    const x = TR.el('button', { class: 'tx-x', type: 'button', 'aria-label': 'Fechar aviso', html: ui.icon('x') });
    x.addEventListener('click', dismiss); t.append(x);
    const life = ms ?? (kind === 'err' ? 6000 : 3200);
    t._at = now; t._sticky = !(life > 0);
    toastBox.append(t);
    const max = toastBox.classList.contains('in-chat') ? 1 : 4;
    while (toastBox.children.length > max) toastBox.firstElementChild.remove();
    if (life > 0) {
      let timer = setTimeout(dismiss, life);
      t.addEventListener('mouseenter', () => clearTimeout(timer));
      t.addEventListener('mouseleave', () => { timer = setTimeout(dismiss, 1800); });
    }
    return { el: t, close: dismiss };
  };

  /* ------------------------------------------------------------------ menu */
  let openMenu = null;
  function closeMenu() { if (openMenu) openMenu.close(); }
  ui.closeMenu = closeMenu;
  /**
   * Popover menu under an element (or at {x,y}). items: {label, icon, onClick, danger, disabled, checked, hint}
   * | '-' | {header:'Texto'} | {node: Element}. opts: {align:'end'|'start', minWidth}. Clicking the same anchor
   * again closes it. Returns {el, close} or null when it was just closed.
   */
  ui.menu = (anchor, items = [], { align = 'end', minWidth = null } = {}) => {
    if (openMenu) { const same = openMenu.anchor === anchor; openMenu.close(); if (same) return null; }
    hideTip();
    const m = TR.el('div', { class: 'menu', role: 'menu', tabindex: '-1' });
    if (minWidth) m.style.minWidth = minWidth + 'px';
    const hasCheck = items.some((it) => it && typeof it === 'object' && it.checked !== undefined);
    const btns = [];
    for (const it of items) {
      if (!it) continue;
      if (it === '-') { m.append(TR.el('hr', { class: 'menu-sep' })); continue; }
      if (it.header) { m.append(TR.el('div', { class: 'menu-head', text: it.header })); continue; }
      if (it.node instanceof Node) { m.append(it.node); continue; }
      const b = TR.el('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), type: 'button', role: it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem' });
      if (it.checked !== undefined) b.setAttribute('aria-checked', it.checked ? 'true' : 'false');
      b.innerHTML = TR.html`${it.icon ? ui.icon(it.icon) : ''}<span class="lbl"></span>${hasCheck ? (it.checked ? ui.icon('check', 'i ck') : raw('<span class="ck"></span>')) : ''}`;
      b.querySelector('.lbl').textContent = it.label || '';
      if (it.hint) b.title = it.hint;
      if (it.disabled) b.disabled = true;
      b.addEventListener('click', () => {
        api.close(false);
        Promise.resolve().then(() => it.onClick?.()).catch((e) => { console.error('[ui] menu action', e); ui.toast(friendly(e), { kind: 'err' }); });
      });
      btns.push(b); m.append(b);
    }
    document.body.append(m);
    const isEl = anchor instanceof Element;
    const r = isEl ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
    const mw = m.offsetWidth, mh = m.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    let left = align === 'start' ? r.left : r.right - mw;
    left = Math.max(8, Math.min(left, vw - mw - 8));
    let top = r.bottom + 6;
    if (top + mh > vh - 8 && r.top - mh - 6 > 8) top = r.top - mh - 6;
    top = Math.max(8, Math.min(top, vh - mh - 8));
    m.style.left = left + 'px'; m.style.top = top + 'px';
    if (isEl) anchor.setAttribute('aria-expanded', 'true');
    const onDown = (e) => { if (!m.contains(e.target) && !(isEl && anchor.contains(e.target))) api.close(false); };
    const onScroll = (e) => { if (!m.contains(e.target)) api.close(false); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); api.close(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const live = btns.filter((b) => !b.disabled); if (!live.length) return;
        const i = live.indexOf(document.activeElement);
        const n = e.key === 'ArrowDown' ? (i + 1) % live.length : (i <= 0 ? live.length - 1 : i - 1);
        live[n].focus();
      } else if (e.key === 'Tab') api.close(false);
    };
    const onResize = () => api.close(false);
    const api = {
      el: m, anchor,
      close(refocus = false) {
        if (!m.isConnected) return;
        m.remove(); openMenu = openMenu === api ? null : openMenu;
        document.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onResize);
        document.removeEventListener('keydown', onKey, true);
        if (isEl) { anchor.setAttribute('aria-expanded', 'false'); if (refocus) anchor.focus?.(); }
      },
    };
    setTimeout(() => {
      if (!m.isConnected) return;
      document.addEventListener('pointerdown', onDown, true);
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onResize);
    }, 0);
    document.addEventListener('keydown', onKey, true);
    openMenu = api;
    try { m.focus({ preventScroll: true }); } catch { /* ignore */ }
    return api;
  };

  /* ------------------------------------------------------------------ tooltip */
  let tipEl = null;
  function hideTip() { if (tipEl) { tipEl.remove(); tipEl = null; } }
  ui.hideTooltip = hideTip;
  /**
   * Hover/focus tooltip. content: string (plain text) | Node | () => string|Node|null.
   * opts: {delay=450, small=false, offsetX=0}. Returns off().
   */
  ui.tooltip = (target, content, { delay = 450, small = false, offsetX = 0 } = {}) => {
    if (!target) return () => {};
    let timer = null;
    const show = () => {
      // the target may have been re-rendered away (no mouseleave then) or the pointer may have left
      if (!target.isConnected || !target.matches(':hover, :focus-within')) return;
      if (openMenu || modalStack.length && !target.closest('.modal')) return;
      let c = typeof content === 'function' ? content() : content;
      if (c == null || c === '') return;
      hideTip();
      tipEl = TR.el('div', { class: 'tip' + (small || typeof c === 'string' && c.length < 60 ? ' small' : ''), role: 'tooltip' });
      if (c instanceof Node) tipEl.append(c); else tipEl.textContent = String(c);
      tipEl.style.visibility = 'hidden';
      document.body.append(tipEl);
      const r = target.getBoundingClientRect();
      const tw = tipEl.offsetWidth, th = tipEl.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
      let left = Math.max(8, Math.min(r.left + offsetX, vw - tw - 8));
      let top = r.bottom + 8;
      if (top + th > vh - 8) top = r.top - th - 8;
      if (top < 8) top = Math.max(8, Math.min(vh - th - 8, r.top + 8));
      tipEl.style.left = left + 'px'; tipEl.style.top = top + 'px'; tipEl.style.visibility = '';
    };
    const enter = () => { clearTimeout(timer); timer = setTimeout(show, delay); };
    const leave = () => { clearTimeout(timer); hideTip(); };
    const focusIn = (e) => { if (e.target.matches?.(':focus-visible')) enter(); };
    target.addEventListener('mouseenter', enter);
    target.addEventListener('mouseleave', leave);
    target.addEventListener('focusin', focusIn);
    target.addEventListener('focusout', leave);
    target.addEventListener('pointerdown', leave);
    return () => {
      leave();
      target.removeEventListener('mouseenter', enter); target.removeEventListener('mouseleave', leave);
      target.removeEventListener('focusin', focusIn); target.removeEventListener('focusout', leave); target.removeEventListener('pointerdown', leave);
    };
  };
  window.addEventListener('scroll', hideTip, true);

  /* global Escape for the top modal (menus handle their own Escape first, in capture phase) */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !modalStack.length) return;
    const top = modalStack[modalStack.length - 1];
    if (top.dismissable) { e.preventDefault(); top.close('dismiss'); }
  });

  /* ------------------------------------------------------------------ config (cfg/app) */
  let cfgCache = null;
  const DEFAULT_ACCENT = '#e5121b';
  ui.cfg = () => cfgCache || {};
  ui.DEFAULT_ACCENT = DEFAULT_ACCENT;
  const setAccentVars = (accent) => {
    const n = parseInt(accent.slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const st = document.documentElement.style;
    st.setProperty('--accent', accent);
    st.setProperty('--accent-ink', lum > 0.6 ? '#111111' : '#ffffff');
    st.setProperty('--accent-soft', `rgba(${r},${g},${b},.16)`);
    return accent;
  };
  /** The accent that applies now (saved cfg → preset → default red). */
  ui.accent = () => ui.validHex((cfgCache || {}).accent) || ui.validHex(TR.preset?.accent) || DEFAULT_ACCENT;
  /** Applies an accent to the page without saving it (live preview). */
  ui.previewAccent = (hex) => setAccentVars(ui.validHex(hex) || ui.accent());
  /** Merges cfg into the cache (when given) and applies accent. Does not save. */
  ui.applyCfg = (cfg) => {
    if (cfg && typeof cfg === 'object') cfgCache = { ...(cfgCache || {}), ...cfg };
    return setAccentVars(ui.accent());
  };
  ui.reloadCfg = async () => {
    try { const c = await TR.data?.cfg?.get?.(); cfgCache = c && typeof c === 'object' ? { ...c } : (cfgCache || {}); } catch (e) { console.error('[ui] cfg.get', e); cfgCache = cfgCache || {}; }
    ui.applyCfg();
    renderHeader();
    return cfgCache;
  };
  /** Saves part of cfg/app, updates the cache, accent and header. Resolves true when saved. */
  ui.saveCfg = async (patch) => {
    if (!TR.data?.cfg?.set) { ui.toast('Não deu para salvar agora: o armazenamento ainda não está pronto.', { kind: 'err' }); return false; }
    await TR.data.cfg.set(patch);
    cfgCache = { ...(cfgCache || {}), ...patch };
    ui.applyCfg(); renderHeader();
    return true;
  };

  /* logo upload (admin) — also used by the settings view */
  async function shrinkImage(file, max = 640) {
    if (!/^image\/(png|jpe?g|webp|gif|bmp)$/i.test(file.type)) return file; // svg and others: keep as is
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      if (k >= 1 && file.size < 400 * 1024) return file;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((res) => c.toBlob((b) => res(b || file), 'image/png'));
    } catch { return file; } finally { URL.revokeObjectURL(url); }
  }
  ui.uploadLogo = async () => {
    if (!ui.isAdmin() || !ui.guardWrite()) return false;
    const [file] = await ui.pickFiles({ accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/gif' });
    if (!file) return false;
    if (!/^image\//.test(file.type)) { ui.toast('Esse arquivo não é uma imagem. Escolha um PNG, JPG ou SVG.', { kind: 'err' }); return false; }
    if (file.size > 8 * 1024 * 1024) { ui.toast('Essa imagem é grande demais (mais de 8 MB). Escolha uma menor.', { kind: 'err' }); return false; }
    if (!TR.store?.uploadAsset) { ui.toast('Não deu para guardar a logo agora. Tente de novo em instantes.', { kind: 'err' }); return false; }
    const t = ui.toast('Enviando a logo…', { ms: 0 });
    try {
      const blob = await shrinkImage(file);
      const res = await TR.store.uploadAsset(blob, 'logo-empresa' + (blob.type === 'image/svg+xml' ? '.svg' : '.png'));
      if (!res?.id) throw new Error('no asset id');
      await ui.saveCfg({ logoAssetId: res.id });
      t?.close(); ui.toast('Pronto! A logo da empresa foi salva.', { kind: 'ok' });
      return true;
    } catch (e) {
      console.error('[ui] logo upload', e);
      t?.close(); ui.toast('Não consegui salvar a logo. Tente de novo.', { kind: 'err' });
      return false;
    }
  };
  ui.removeLogo = async () => {
    if (!ui.isAdmin() || !ui.guardWrite()) return false;
    const ok = await ui.confirm({ title: 'Remover a logo da empresa?', text: 'O espaço no canto de cima volta a ficar vazio. Você pode enviar outra logo quando quiser.', ok: 'Remover logo', danger: true });
    if (!ok) return false;
    try { await ui.saveCfg({ logoAssetId: null }); ui.toast('Logo removida.', { kind: 'ok' }); return true; } catch (e) { console.error(e); ui.toast('Não consegui remover a logo. Tente de novo.', { kind: 'err' }); return false; }
  };

  /* ------------------------------------------------------------------ header */
  let hdrRoot = null, hdrSubscribed = false, hdrSig = '', hdrSeq = 0;
  const isDataImg = (s) => typeof s === 'string' && /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/i.test(s);
  ui.header = (root) => {
    hdrRoot = root || hdrRoot || document.getElementById('tr-header');
    if (!hdrRoot) return null;
    hdrRoot.classList.add('tr-header');
    if (!hdrSubscribed && TR.bus) {
      hdrSubscribed = true;
      TR.bus.on('cfg:changed', () => { ui.reloadCfg(); });
      TR.bus.on('auth:changed', () => { hdrSig = ''; renderHeader(); });
    }
    hdrSig = '';
    renderHeader();
    return hdrRoot;
  };
  ui.refreshHeader = () => { hdrSig = ''; renderHeader(); };

  function renderHeader() {
    if (!hdrRoot) return;
    const c = cfgCache || {};
    const m = ui.member();
    const admin = ui.isAdmin();
    const sig = JSON.stringify([c.logoAssetId || '', c.clientName || '', TR.preset?.clientName || '', admin, m?.id || m?.login || '', m?.name || '', !!TR.auth]);
    if (sig === hdrSig && hdrRoot.childElementCount) return;
    hdrSig = sig;
    const seq = ++hdrSeq;
    const left = TR.el('div', { class: 'tr-hl' });
    const right = TR.el('div', { class: 'tr-hr' });
    hdrRoot.replaceChildren(left, right);
    buildLogoSlot(left, seq);
    // user menu
    if (m || !TR.auth) {
      const name = m?.name || 'Demonstração';
      const ub = TR.el('button', { class: 'tr-user', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Sua conta' });
      const av = TR.el('span', { class: 'avatar', 'aria-hidden': 'true' });
      if (m) av.textContent = ui.initials(name); else av.innerHTML = String(ui.icon('user', 'i i-sm'));
      ub.append(av, TR.el('span', { class: 'name', text: name }), ui.iconEl('down'));
      ub.addEventListener('click', () => openUserMenu(ub));
      right.append(ub, TR.el('span', { class: 'tr-hsep', 'aria-hidden': 'true' }));
    }
    const brand = TR.el('button', { class: 'tr-brand', type: 'button', title: 'Ir para as áreas', html: ui.logo() });
    brand.addEventListener('click', () => { if (ui.current?.name !== 'areas' && (ui.member() || !TR.auth)) ui.go('areas'); });
    right.append(brand);
  }

  async function buildLogoSlot(left, seq) {
    const c = cfgCache || {};
    const admin = ui.isAdmin() && (!TR.auth || !!ui.member());
    const name = c.clientName || TR.preset?.clientName || '';
    let src = null;
    if (c.logoAssetId && TR.store?.assetUrl) {
      try { src = await TR.store.assetUrl(c.logoAssetId); } catch (e) { console.error('[ui] logo url', e); }
    }
    if (!src && isDataImg(TR.preset?.logoDataUrl)) src = TR.preset.logoDataUrl;
    if (seq !== hdrSeq || !left.isConnected) return;
    let slot;
    if (src) {
      slot = TR.el(admin ? 'button' : 'div', { class: 'tr-clogo full', type: admin ? 'button' : null, title: admin ? 'Trocar ou remover a logo' : (name || null) });
      const img = TR.el('img', { alt: name ? `Logo ${name}` : 'Logo da empresa' });
      img.src = String(src);
      img.addEventListener('load', () => {
        // square-ish logos get the company name beside them (like the mockup); wide wordmarks do not
        if (name && img.naturalWidth / Math.max(1, img.naturalHeight) < 1.7 && !slot.querySelector('.cname')) slot.append(TR.el('span', { class: 'cname', text: name }));
      });
      img.addEventListener('error', () => { img.remove(); if (!slot.querySelector('.cname')) slot.append(TR.el('span', { class: 'cname', text: name || 'Logo da empresa' })); });
      slot.append(img);
      if (admin) slot.addEventListener('click', () => ui.menu(slot, [
        { label: 'Trocar logo', icon: 'image', onClick: () => ui.uploadLogo() },
        ...(c.logoAssetId ? [{ label: 'Remover logo', icon: 'trash', danger: true, onClick: () => ui.removeLogo() }] : []),
      ], { align: 'start' }));
    } else if (admin) {
      slot = TR.el('button', { class: 'tr-clogo', type: 'button', title: 'Clique para enviar a logo da sua empresa' });
      slot.innerHTML = TR.html`<span class="plus">${ui.icon('plus')}</span><span>Logo da empresa</span>`;
      slot.addEventListener('click', () => ui.uploadLogo());
      if (name) { left.append(slot, TR.el('span', { class: 'tr-clogo text-only' }, TR.el('span', { class: 'cname', text: name }))); return; }
    } else if (name) {
      slot = TR.el('div', { class: 'tr-clogo text-only' }, TR.el('span', { class: 'cname', text: name }));
    } else {
      slot = TR.el('span');
    }
    left.append(slot);
  }

  function openUserMenu(anchor) {
    const m = ui.member();
    const admin = ui.isAdmin();
    const head = TR.el('div', { class: 'menu-user' },
      TR.el('span', { class: 'avatar', text: m ? ui.initials(m.name) : '' }),
      TR.el('div', { class: 'grow' },
        TR.el('b', { class: 'ellipsis', text: m?.name || 'Modo de demonstração' }),
        TR.el('small', { text: m ? [m.role === 'admin' ? 'Administrador' : 'Membro', m.dept].filter(Boolean).join(' · ') : 'Sem login neste computador' })));
    if (!m) head.firstChild.innerHTML = String(ui.icon('user', 'i i-sm'));
    const items = [{ node: head }, '-'];
    if (admin) items.push({ label: 'Equipe', icon: 'users', onClick: () => ui.go('team') });
    items.push({ label: 'Histórico', icon: 'history', onClick: () => ui.go('history') });
    if (admin) items.push({ label: 'Configurar cofre', icon: 'lock', onClick: () => ui.openVault() });
    if (admin) items.push({ label: 'Configurações', icon: 'gear', onClick: () => ui.go('settings') });
    if (TR.auth?.logout && m) items.push('-', { label: 'Sair', icon: 'logout', onClick: logout });
    ui.menu(anchor, items, { minWidth: 250 });
  }

  async function logout() {
    ui.clearToasts({ all: true });
    try { await TR.auth.logout(); } catch (e) { console.error('[ui] logout', e); }
    hist.length = 0;
    hdrSig = ''; renderHeader();
    if (TR.boot?.login) TR.boot.login(); else ui.go('login', {}, { replace: true });
  }
})();
