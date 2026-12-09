/* Task REC — TR.data repositories over TR.store. Owner: data node. See docs/CONTRACTS.md §5.
 *
 * cfg.get()/set(patch)/watch(cb)
 * areas.list({archived?})/watch(cb)/create(o)/update(id, patch, {summary})/remove(id)
 * tasks.list(areaId, {archived})/watch(areaId, cb)/get(id)/create(areaId, o) (draft)
 *   saveDraft(id, patch)      no confirm and no version while status==='draft'
 *   finalize(id, patch)       ready + version 1 (the original) + log "Criou a tarefa"
 *   (a task with demo:true, made in the demo without the desktop app, never goes to the activity log)
 *   change(id, patch, {summary, confirmText, confirm:true}) → Promise<boolean>  (ready tasks:
 *     TR.ui.confirm "Tem certeza que quer alterar esta tarefa?" + summary → save, version n+1, log)
 *   archive(ids, bool) (confirm + version + log; sets archivedAt / clears it), pin(id, bool) (no confirm, log only)
 *   versions(id), revert(id, n) (confirm + new version), setMeta(id, patch) (system fields only:
 *   lastRunAt, runCount, pop, video — no confirm/version/log), describeChange(task, patch)
 * chats.get(taskId)/append(taskId, msg)/replace(taskId, msgs)/watch(taskId, cb)  (last 200 kept)
 * runs.add(taskId, run)/list(taskId)  (aggregated per task+month; add also updates lastRunAt,
 *   runCount and writes the log line — callers must not log runs again)
 * vault.getCfg()/setCfg(p) ; vaultItems.list()/watch(cb)/save(o)/remove(id)  (metadata only)
 * TR.data._ui: internal adapter over TR.ui (feature-detected) with minimal fallbacks.
 */
(() => {
  const TR = (window.TR = window.TR || {});
  const S = () => TR.store;
  const err = (code, message) => ({ code, message });
  const now = () => Date.now();
  const me = () => (TR.auth && typeof TR.auth.current === 'function' ? TR.auth.current() : null);
  const meId = () => me()?.id || null;
  const emit = (e, d) => TR.bus && TR.bus.emit(e, d);
  const log = (action, o) => (TR.audit && typeof TR.audit.log === 'function' ? TR.audit.log(action, o) : Promise.resolve(false));
  // a task made while trying the demo (no desktop app) carries demo:true: it never goes to the company's activity log
  const logTask = (t, action, o) => (t && t.demo ? Promise.resolve(false) : log(action, o));
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const uid = (p) => (TR.uid ? TR.uid(p) : p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));

  /* ---- never let a secret reach the store (safety net; callers must not send them) ---- */
  const SECRET_KEY = /^(password|passwd|passphrase|senha|masterpassword|master_password|clientsecret|client_secret|apikey|api_key|accesstoken|access_token|refreshtoken|refresh_token|pin|otp|totpcode)$/i;
  function scrub(v, depth = 0) {
    if (depth > 40) return v;
    if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
    if (isObj(v)) {
      const o = {};
      for (const [k, x] of Object.entries(v)) {
        if (SECRET_KEY.test(k) && x != null && x !== '') { console.warn('[TR.data] campo sigiloso descartado antes de salvar:', k); continue; }
        if (x === undefined) continue;
        o[k] = scrub(x, depth + 1);
      }
      return o;
    }
    return v;
  }

  /* =================================================================== UI adapter */
  const views = new Map();
  let fbCurrent = null;
  const has = (fn) => TR.ui && typeof TR.ui[fn] === 'function';
  const fbIcon = (name, cls = 'i') => `<svg class="${cls}"><use href="#i-${String(name).replace(/[^a-z0-9-]/gi, '')}"/></svg>`;
  function fbModal({ title, body, actions = [], width, onClose, dismissable = true } = {}) {
    const back = TR.el('div', { class: 'dt-fb-back' });
    const box = TR.el('div', { class: 'dt-fb-modal', role: 'dialog', 'aria-modal': 'true' });
    if (width) box.style.width = typeof width === 'number' ? width + 'px' : width;
    if (title) box.append(TR.el('h2', { class: 'dt-fb-title', text: title }));
    const b = TR.el('div', { class: 'dt-fb-body' });
    if (body instanceof Node) b.append(body); else if (body != null) b.innerHTML = String(body);
    box.append(b);
    let closed = false;
    const close = () => { if (closed) return; closed = true; back.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
    const onKey = (e) => { if (e.key === 'Escape' && dismissable) close(); };
    document.addEventListener('keydown', onKey);
    if (actions.length) {
      const f = TR.el('div', { class: 'dt-fb-foot' });
      for (const a of actions) {
        const btn = TR.el('button', { type: 'button', class: 'btn ' + (a.kind === 'primary' ? 'btn-primary' : a.kind === 'danger' ? 'btn-danger' : a.kind === 'ghost' ? 'btn-ghost' : ''), text: a.label });
        btn.addEventListener('click', async () => {
          let r; try { r = a.onClick ? await a.onClick() : undefined; } catch (e) { console.error(e); r = false; }
          if (r !== false && a.close !== false) close();
        });
        f.append(btn);
      }
      box.append(f);
    }
    back.addEventListener('mousedown', (e) => { if (e.target === back && dismissable) close(); });
    back.append(box);
    document.body.append(back);
    setTimeout(() => box.querySelector('input,select,textarea,button.btn-primary')?.focus(), 0);
    return { el: box, close };
  }
  function fbConfirm({ title, text, ok = 'Confirmar', cancel = 'Cancelar', danger = false } = {}) {
    return new Promise((resolve) => {
      let v = false;
      fbModal({ title, body: TR.el('p', { text: text || '' }), onClose: () => resolve(v),
        actions: [{ label: cancel, kind: 'ghost' }, { label: ok, kind: danger ? 'danger' : 'primary', onClick: () => { v = true; } }] });
    });
  }
  function fbToast(text, { kind = 'info', ms = 3000 } = {}) {
    let box = document.querySelector('.dt-fb-toasts');
    if (!box) { box = TR.el('div', { class: 'dt-fb-toasts' }); document.body.append(box); }
    const t = TR.el('div', { class: 'dt-fb-toast ' + kind, role: 'status', text });
    box.append(t);
    setTimeout(() => t.remove(), ms);
  }
  function fbMenu(anchor, items) {
    document.querySelectorAll('.dt-fb-menu').forEach((m) => m.remove());
    const m = TR.el('div', { class: 'dt-fb-menu', role: 'menu' });
    for (const it of items) {
      if (it === '-') { m.append(TR.el('hr')); continue; }
      const b = TR.el('button', { type: 'button', class: 'dt-fb-mi' + (it.danger ? ' danger' : ''), text: it.label, disabled: !!it.disabled });
      b.addEventListener('click', () => { m.remove(); it.onClick && it.onClick(); });
      m.append(b);
    }
    const r = anchor.getBoundingClientRect();
    m.style.top = r.bottom + 4 + 'px'; m.style.left = Math.max(8, r.right - 220) + 'px';
    document.body.append(m);
    setTimeout(() => document.addEventListener('mousedown', function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off); } }), 0);
    return { close: () => m.remove() };
  }
  function fbGo(name, params = {}) {
    const def = views.get(name);
    const app = document.getElementById('app') || document.body;
    if (fbCurrent && fbCurrent.def.leave) { try { fbCurrent.def.leave(); } catch (e) { console.error(e); } }
    app.innerHTML = '';
    if (!def) { app.append(TR.el('p', { class: 'muted', style: { padding: '40px' }, text: 'Tela indisponível: ' + name })); return; }
    const root = TR.el('div', { class: 'dt-fb-view view' });
    app.append(root);
    fbCurrent = { name, params, def };
    def.render(root, params);
  }
  function fbHeader(root) {
    const u = me();
    const bar = TR.el('div', { class: 'dt-fb-header' });
    bar.innerHTML = String(TR.html`<div class="dt-fb-hl"><span class="muted">${(TR.data && TR.data._cfgName) || ''}</span></div>
      <div class="dt-fb-hr"><svg class="dt-fb-logo" viewBox="0 0 846 216"><use href="#lg-taskrec"/></svg></div>`);
    if (u) {
      const menuBtn = TR.el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: u.name });
      menuBtn.addEventListener('click', () => fbMenu(menuBtn, [
        ...(u.role === 'admin' ? [{ label: 'Equipe', onClick: () => U.go('team') }] : []),
        { label: 'Histórico', onClick: () => U.go('history') },
        '-',
        { label: 'Sair', onClick: () => TR.auth.logout() },
      ]));
      bar.querySelector('.dt-fb-hr').prepend(menuBtn);
    }
    root.append(bar);
    return bar;
  }
  function registerView(name, def) {
    views.set(name, def);
    if (has('view')) { TR.ui.view(name, def); def._registered = true; return; }
    // TR.ui may finish loading later: try again once the page is parsed.
    const retry = () => { if (!def._registered && has('view')) { TR.ui.view(name, def); def._registered = true; } };
    setTimeout(retry, 0);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', retry, { once: true });
  }
  const U = {
    has,
    view: registerView,
    go: (name, params) => (has('go') && (views.get(name)?._registered || !views.has(name)) ? TR.ui.go(name, params) : fbGo(name, params)),
    current: () => (TR.ui && TR.ui.current) || (fbCurrent && { name: fbCurrent.name, params: fbCurrent.params }) || null,
    modal: (o) => (has('modal') ? TR.ui.modal(o) : fbModal(o)),
    confirm: (o) => (has('confirm') ? TR.ui.confirm(o) : fbConfirm(o)),
    toast: (t, o) => (has('toast') ? TR.ui.toast(t, o) : fbToast(t, o)),
    menu: (a, items) => (has('menu') ? TR.ui.menu(a, items) : fbMenu(a, items)),
    icon: (n, c) => (has('icon') ? TR.ui.icon(n, c) : fbIcon(n, c)),
    logo: (cls) => (has('logo') ? TR.ui.logo(cls) : `<span class="tr-logo ${TR.esc(cls || '')}"><svg class="mk" viewBox="0 0 846 216"><use href="#lg-taskrec"/></svg><span class="sg">uma solução <svg viewBox="0 0 272 100"><use href="#lg-aia"/></svg> TECH</span></span>`),
    spinner: (t) => (has('spinner') ? TR.ui.spinner(t) : `<span class="spinner-wrap"><span class="spinner"></span>${TR.esc(t || '')}</span>`),
    /** Renders the app header into root when the shell does not already show one. */
    header: (root) => {
      if (document.querySelector('#app > .tr-header')) return null; // shell header present
      if (has('header')) { const r = TR.ui.header(root); if (r instanceof Node && !root.contains(r)) root.prepend(r); return r; }
      return fbHeader(root);
    },
  };

  /* =================================================================== helpers */
  const PASTS = { fez: 'fazer', pôs: 'pôr', trouxe: 'trazer', disse: 'dizer', deu: 'dar', viu: 'ver', foi: 'ir' };
  /** "mudou a pasta de destino" → "mudar a pasta de destino" (for the confirmation sentence). */
  function toInfinitive(summary) {
    const s = String(summary || '').trim();
    const m = s.match(/^([A-Za-zÀ-ÿ]+)(.*)$/);
    if (!m) return null;
    const w = m[1].toLowerCase();
    let inf = PASTS[w];
    if (!inf) {
      if (/ou$/.test(w)) inf = w.slice(0, -2) + 'ar';
      else if (/eu$/.test(w)) inf = w.slice(0, -2) + 'er';
      else if (/iu$/.test(w)) inf = w.slice(0, -2) + 'ir';
    }
    return inf ? inf + m[2] : null;
  }
  const listJoin = (a) => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' e ' + a[a.length - 1]);
  const q = (s) => '“' + String(s ?? '') + '”';
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

  /* =================================================================== cfg */
  const cfg = {
    async get() { return (await S().get('cfg/app')) || {}; },
    async set(patch, opts = {}) {
      const p = scrub(patch || {});
      const next = await S().modify('cfg/app', (cur) => ({ ...(cur || { createdAt: now() }), ...p, updatedAt: now(), updatedBy: meId() }));
      TR.data._cfgName = next.clientName || '';
      emit('cfg:changed', clone(next));
      if (!opts.silent) {
        const parts = [];
        if ('clientName' in p) parts.push('mudou o nome da empresa para ' + q(p.clientName));
        if ('logoAssetId' in p) parts.push(p.logoAssetId ? 'trocou o logo da empresa' : 'tirou o logo da empresa');
        if ('accent' in p) parts.push('mudou a cor do Task REC');
        if ('defaultFolder' in p) parts.push('mudou a pasta de destino padrão');
        if (parts.length || opts.summary) log('cfg.update', { targetType: 'cfg', targetId: 'app', targetName: 'Configurações', summary: opts.summary || listJoin(parts) });
      }
      return next;
    },
    watch(cb) { return S().watch('cfg/app', (d) => cb(d || {})); },
  };

  /* =================================================================== areas */
  const sortAreas = (a) => a.sort((x, y) => (!!y.pinned - !!x.pinned) || ((x.order ?? 1e9) - (y.order ?? 1e9)) || ((x.createdAt || 0) - (y.createdAt || 0)));
  const AREA_KEYS = ['name', 'icon', 'color', 'order', 'pinned', 'archived'];
  function areaSummary(cur, p) {
    const parts = [];
    if ('name' in p && p.name !== cur?.name) parts.push('renomeou para ' + q(p.name));
    if (('icon' in p && p.icon !== cur?.icon) || ('color' in p && p.color !== cur?.color)) parts.push('mudou o ícone e a cor');
    if ('pinned' in p && !!p.pinned !== !!cur?.pinned) parts.push(p.pinned ? 'fixou no topo' : 'desafixou');
    if ('archived' in p && !!p.archived !== !!cur?.archived) parts.push(p.archived ? 'arquivou a área' : 'desarquivou a área');
    if ('order' in p && !parts.length) parts.push('mudou a ordem');
    return listJoin(parts);
  }
  const areas = {
    async list(opts = {}) {
      let a = await S().list('areas');
      if (opts.archived !== undefined) a = a.filter((x) => !!x.archived === !!opts.archived);
      return sortAreas(a);
    },
    watch(cb, opts) { return S().watch('areas', (a) => cb(sortAreas(a)), undefined, opts); },
    async get(id) { return S().get('areas/' + id); },
    async create(o = {}) {
      const id = o.id || uid('a');
      const list = await S().list('areas');
      const area = { name: String(o.name || 'Nova área').trim(), icon: o.icon || 'folder', color: o.color || '#9b9b9b',
        order: o.order ?? (list.reduce((m, x) => Math.max(m, x.order ?? 0), 0) + 1), pinned: !!o.pinned, archived: false,
        createdAt: now(), createdBy: meId(), updatedAt: now() };
      await S().set('areas/' + id, scrub(area));
      log('area.create', { targetType: 'area', targetId: id, targetName: area.name, areaId: id, summary: 'criou a área' });
      emit('data:areas', { id });
      return { id, ...area };
    },
    async update(id, patch, opts = {}) {
      const p = {};
      for (const k of Object.keys(patch || {})) if (AREA_KEYS.includes(k)) p[k] = patch[k];
      let before = null;
      const next = await S().modify('areas/' + id, (cur) => {
        if (!cur) throw err('not_found', 'Área não encontrada');
        before = cur;
        return { ...cur, ...scrub(p), updatedAt: now(), updatedBy: meId() };
      });
      const summary = opts.summary || areaSummary(before, p);
      if (summary && !opts.silent) log(p.archived === true ? 'area.archive' : 'area.update', { targetType: 'area', targetId: id, targetName: next.name, areaId: id, summary });
      emit('data:areas', { id });
      return { id, ...next };
    },
    async remove(id) {
      const cur = await S().get('areas/' + id);
      await S().del('areas/' + id);
      if (cur) log('area.remove', { targetType: 'area', targetId: id, targetName: cur.name, areaId: id, summary: 'apagou a área' });
      emit('data:areas', { id });
      return true;
    },
  };

  /* =================================================================== tasks */
  const TASK_DEFAULTS = () => ({
    title: '', objective: '', desc2: '', descFull: '', category: '', status: 'draft', pinned: false, archived: false,
    lastRunAt: null, runCount: 0, version: 0, method: null, startUrl: '', steps: [], script: null, vars: [],
    access: { kind: 'none', vaultItemId: null, certPath: '', note: '' }, exec: null, destFolder: null, fileNamePattern: '',
    templates: [], pop: { assetId: null, pdfPath: '', htmlAssetId: null, status: 'none', updatedAt: null },
    video: { path: '', assetId: null, status: 'none', updatedAt: null },
  });
  /** Fields that are bookkeeping, not content: kept out of version snapshots and reverts. */
  const NON_CONTENT = ['id', 'areaId', 'status', 'pinned', 'archived', 'archivedAt', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'lastRunAt', 'runCount', 'version', 'pop', 'video'];
  /** System fields setMeta may write without confirmation/version/log. */
  const META = ['lastRunAt', 'runCount', 'pop', 'video'];
  const MAX_VERSIONS = 60; // version 1 is always kept
  const TASK_SOFT_LIMIT = 200 * 1024;
  const snapshotOf = (t) => { const s = {}; for (const [k, v] of Object.entries(t)) if (!NON_CONTENT.includes(k)) s[k] = clone(v); return s; };
  const FIELD_SUMMARY = {
    title: (t, p) => 'renomeou para ' + q(p.title),
    objective: () => 'mudou o objetivo',
    desc2: () => 'mudou a descrição', descFull: () => 'mudou a descrição',
    category: (t, p) => 'mudou o tipo para ' + q(p.category),
    steps: () => 'alterou os passos', script: () => 'alterou os passos',
    vars: () => 'mudou os dados que mudam a cada vez',
    access: () => 'mudou o acesso ao site',
    exec: (t, p) => (p.exec && p.exec.model ? 'mudou o modelo de execução para ' + (TR.modelLabel ? TR.modelLabel(p.exec.model) : p.exec.model) + (p.exec.effort ? ' · ' + (TR.effortLabel ? TR.effortLabel(p.exec.effort) : p.exec.effort).toLowerCase() : '') : 'mudou o modelo de execução'),
    destFolder: (t, p) => (p.destFolder ? 'mudou a pasta de destino' + (p.destFolder.label || p.destFolder.path ? ' para ' + q(p.destFolder.label || p.destFolder.path) : '') : 'tirou a pasta de destino'),
    fileNamePattern: () => 'mudou o nome dos arquivos salvos',
    templates: (t, p) => ((p.templates || []).length > (t.templates || []).length ? 'adicionou arquivo modelo' : (p.templates || []).length < (t.templates || []).length ? 'removeu arquivo modelo' : 'alterou os arquivos modelo'),
    startUrl: () => 'mudou o endereço do site',
    method: () => 'mudou o jeito de gravar',
    areaId: () => 'moveu para outra área',
    archived: (t, p) => (p.archived ? 'arquivou a tarefa' : 'desarquivou a tarefa'),
  };
  function describeChange(task, patch) {
    const parts = [];
    const seen = new Set();
    for (const k of Object.keys(patch || {})) {
      const f = FIELD_SUMMARY[k];
      if (!f || JSON.stringify(patch[k]) === JSON.stringify(task?.[k])) continue;
      const s = f(task || {}, patch);
      if (!seen.has(s)) { seen.add(s); parts.push(s); }
    }
    return listJoin(parts) || 'alterou a tarefa';
  }
  function confirmSentence(task, summary, opts) {
    if (opts.confirmText) return opts.confirmText;
    const inf = toInfinitive(summary);
    const name = task && task.title ? q(task.title) : 'esta tarefa';
    return inf ? `Na tarefa ${name}, você vai ${inf}. Isso cria uma versão nova — dá para voltar atrás depois, pelo histórico de versões.`
      : `Na tarefa ${name}: ${summary}. Isso cria uma versão nova — dá para voltar atrás depois, pelo histórico de versões.`;
  }
  function checkTaskSize(t) {
    const n = S().sizeOf(t);
    if (n > TASK_SOFT_LIMIT) console.warn('[TR.data] tarefa com ' + Math.round(n / 1024) + ' KB (ideal < 200 KB; imagens devem ir como assets)');
  }
  async function pruneVersions(id) {
    try {
      const list = await S().list(`tasks/${id}/versions`, { orderBy: ['n', 'desc'], limit: 1000 });
      const extra = list.filter((v) => v.n !== 1).slice(MAX_VERSIONS - 1);
      for (const v of extra) await S().del(`tasks/${id}/versions/${v.id}`);
    } catch (e) { console.warn('[TR.data] prune versions', e); }
  }
  /** Save + version n+1 + log (no confirmation here). */
  async function applyChange(id, patch, { summary, action = 'task.change', extra } = {}) {
    let from = 0, saved = null, before = '';
    const p = scrub(patch || {});
    await S().modify('tasks/' + id, (cur) => {
      if (!cur) throw err('not_found', 'Tarefa não encontrada');
      from = cur.version || 1; before = cur.title;
      saved = { ...cur, ...p, id, version: from + 1, updatedAt: now(), updatedBy: meId() };
      checkTaskSize(saved);
      return saved;
    }, { lease: true });
    const to = from + 1;
    await S().set(`tasks/${id}/versions/${to}`, { n: to, at: saved.updatedAt, by: meId(), summary, action, ...(extra || {}), snapshot: snapshotOf(saved) });
    // the history names the task as it was called before this change ("alterou a tarefa X — renomeou para Y")
    await logTask(saved, action, { targetType: 'task', targetId: id, targetName: before || saved.title, areaId: saved.areaId, summary, versionFrom: from, versionTo: to });
    emit('data:tasks', { areaId: saved.areaId, taskId: id });
    if (to % 10 === 0 || to > MAX_VERSIONS) pruneVersions(id);
    return saved;
  }
  const byUpdated = (a) => a.sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
  const tasks = {
    async list(areaId, opts = {}) {
      const where = areaId ? [['areaId', '==', areaId]] : [];
      let a = await S().list('tasks', { where });
      if (opts.archived !== undefined) a = a.filter((t) => !!t.archived === !!opts.archived);
      if (opts.status) a = a.filter((t) => t.status === opts.status);
      return byUpdated(a);
    },
    /** Watches every task of an area (archived ones included; filter in the view). */
    watch(areaId, cb, opts) { return S().watch('tasks', (a) => cb(byUpdated(a)), areaId ? { where: [['areaId', '==', areaId]] } : {}, opts); },
    watchOne(id, cb, opts) { return S().watch('tasks/' + id, cb, undefined, opts); },
    async get(id) { return id ? S().get('tasks/' + id) : null; },
    async create(areaId, o = {}) {
      const id = o.id || uid('t');
      const t = { ...TASK_DEFAULTS(), ...scrub(o), id, areaId: areaId || o.areaId || null, status: 'draft', version: 0,
        createdAt: now(), createdBy: meId(), updatedAt: now(), updatedBy: meId() };
      await S().set('tasks/' + id, t);
      emit('data:tasks', { areaId: t.areaId, taskId: id });
      return t;
    },
    async saveDraft(id, patch) {
      const cur = await S().get('tasks/' + id);
      if (!cur) throw err('not_found', 'Tarefa não encontrada');
      if (cur.status === 'ready') {
        console.warn('[TR.data] saveDraft numa tarefa pronta: virou tasks.change (com confirmação)');
        return tasks.change(id, patch);
      }
      const p = scrub(patch || {});
      delete p.status; delete p.version;
      const next = await S().modify('tasks/' + id, (c) => (c ? { ...c, ...p, id, updatedAt: now(), updatedBy: meId() } : undefined));
      if (next) checkTaskSize(next);
      emit('data:tasks', { areaId: next?.areaId, taskId: id });
      return next;
    },
    async finalize(id, patch = {}) {
      let already = false, saved = null;
      const p = scrub(patch);
      await S().modify('tasks/' + id, (cur) => {
        if (!cur) throw err('not_found', 'Tarefa não encontrada');
        if (cur.status === 'ready') { already = true; return undefined; }
        saved = { ...cur, ...p, id, status: 'ready', version: 1, updatedAt: now(), updatedBy: meId() };
        return saved;
      });
      if (already) return applyChange(id, p, { summary: 'gravou a tarefa de novo', action: 'task.change' });
      await S().set(`tasks/${id}/versions/1`, { n: 1, at: saved.updatedAt, by: meId(), summary: 'criou a tarefa', action: 'task.create', snapshot: snapshotOf(saved) });
      await logTask(saved, 'task.create', { targetType: 'task', targetId: id, targetName: saved.title, areaId: saved.areaId, summary: 'criou a tarefa', versionTo: 1 });
      emit('data:tasks', { areaId: saved.areaId, taskId: id });
      return saved;
    },
    describeChange,
    /** For ready tasks: confirm → save → version n+1 → log. Drafts are saved directly. */
    async change(id, patch, opts = {}) {
      const cur = await S().get('tasks/' + id);
      if (!cur) throw err('not_found', 'Tarefa não encontrada');
      if (cur.status !== 'ready') { await tasks.saveDraft(id, patch); return true; }
      const summary = opts.summary || describeChange(cur, patch);
      if (opts.confirm !== false) {
        const ok = await U.confirm({ title: 'Tem certeza que quer alterar esta tarefa?', text: confirmSentence(cur, summary, opts),
          ok: opts.ok || 'Sim, alterar', cancel: 'Cancelar', danger: !!opts.danger });
        if (!ok) return false;
      }
      await applyChange(id, patch, { summary, action: opts.action || 'task.change' });
      return true;
    },
    async archive(ids, archived = true) {
      const list = (await Promise.all([].concat(ids || []).map((i) => S().get('tasks/' + i)))).filter((t) => t && !!t.archived !== !!archived);
      if (!list.length) return true;
      const verb = archived ? 'arquivar' : 'desarquivar';
      const text = list.length === 1
        ? `Você vai ${verb} a tarefa ${q(list[0].title)}.` + (archived ? ' Ela sai da lista principal e fica na aba “Arquivadas”. Dá para desarquivar quando quiser.' : ' Ela volta para a lista de tarefas.')
        : `Você vai ${verb} ${list.length} tarefas.` + (archived ? ' Elas ficam na aba “Arquivadas”. Dá para desarquivar quando quiser.' : ' Elas voltam para a lista de tarefas.');
      const ok = await U.confirm({ title: list.length === 1 ? 'Tem certeza que quer alterar esta tarefa?' : 'Tem certeza que quer alterar estas tarefas?', text, ok: archived ? 'Sim, arquivar' : 'Sim, desarquivar', cancel: 'Cancelar' });
      if (!ok) return false;
      for (const t of list) {
        const ap = { archived: !!archived, archivedAt: archived ? now() : null }; // archivedAt: shown as "Arquivada em …"
        if (t.status !== 'ready') { await S().modify('tasks/' + t.id, (c) => (c ? { ...c, ...ap, updatedAt: now(), updatedBy: meId() } : undefined)); emit('data:tasks', { areaId: t.areaId, taskId: t.id }); }
        else await applyChange(t.id, ap, { summary: archived ? 'arquivou a tarefa' : 'desarquivou a tarefa', action: archived ? 'task.archive' : 'task.unarchive' });
      }
      return true;
    },
    async pin(id, pinned = true) {
      const next = await S().modify('tasks/' + id, (c) => (c && !!c.pinned !== !!pinned ? { ...c, pinned: !!pinned } : undefined));
      if (next && next.pinned === !!pinned) {
        logTask(next, 'task.pin', { targetType: 'task', targetId: id, targetName: next.title, areaId: next.areaId, summary: pinned ? 'fixou a tarefa' : 'desafixou a tarefa' });
        emit('data:tasks', { areaId: next.areaId, taskId: id });
      }
      return true;
    },
    /** System bookkeeping (lastRunAt, runCount, pop, video): no confirmation, version or log. */
    async setMeta(id, patch) {
      const p = {};
      for (const [k, v] of Object.entries(patch || {})) {
        if (META.includes(k)) p[k] = v; else console.warn('[TR.data] setMeta ignorou o campo', k, '(use tasks.change)');
      }
      const next = await S().modify('tasks/' + id, (c) => (c ? { ...c, ...scrub(p) } : undefined));
      if (next) emit('data:tasks', { areaId: next.areaId, taskId: id });
      return next;
    },
    async versions(id) { return S().list(`tasks/${id}/versions`, { orderBy: ['n', 'desc'], limit: 1000 }); },
    async version(id, n) { return S().get(`tasks/${id}/versions/${n}`); },
    async revert(id, n) {
      const cur = await S().get('tasks/' + id);
      if (!cur) throw err('not_found', 'Tarefa não encontrada');
      const v = await S().get(`tasks/${id}/versions/${n}`);
      if (!v || !v.snapshot) throw err('not_found', 'Essa versão não existe mais');
      const original = Number(n) === 1;
      const who = v.by && TR.auth?.memberName ? TR.auth.memberName(v.by) : '';
      const when = TR.fmt ? TR.fmt.dateTime(v.at) : '';
      const label = original ? 'a versão original (versão 1)' : `a versão ${n}`;
      const ok = await U.confirm({
        title: 'Tem certeza que quer alterar esta tarefa?',
        text: `Você vai voltar a tarefa ${q(cur.title)} para ${label}` + (when ? `, de ${when}` : '') + (who ? `, feita por ${who}` : '') +
          '. Nada se perde: o jeito de agora continua guardado no histórico de versões.',
        ok: original ? 'Sim, voltar à original' : 'Sim, voltar para esta versão', cancel: 'Cancelar',
      });
      if (!ok) return false;
      const patch = {};
      const defs = TASK_DEFAULTS();
      for (const k of Object.keys(cur)) if (!NON_CONTENT.includes(k)) patch[k] = k in defs ? clone(defs[k]) : null;
      Object.assign(patch, clone(v.snapshot));
      await applyChange(id, patch, { summary: original ? 'voltou à versão original' : `voltou para a versão ${n}`, action: 'task.revert', extra: { revertedTo: Number(n) } });
      return true;
    },
  };

  /* =================================================================== chats */
  const MAX_MSGS = 200, CHAT_LIMIT = 200 * 1024;
  function normMsg(m) {
    const o = scrub({ id: m.id || uid('m'), role: m.role || 'ai', kind: m.kind || '', text: m.text == null ? '' : String(m.text), data: m.data ?? null, at: m.at || now() });
    if (o.text.length > 20000) o.text = o.text.slice(0, 20000) + ' […]';
    if (o.data != null && S().sizeOf(o.data) > 24 * 1024) o.data = { dropped: true };
    return o;
  }
  function trimMsgs(msgs) {
    let a = msgs.slice(-MAX_MSGS);
    while (a.length > 1 && S().sizeOf({ messages: a }) > CHAT_LIMIT) a = a.slice(Math.ceil(a.length / 10));
    return a;
  }
  const chats = {
    async get(taskId) { return (await S().get('chats/' + taskId))?.messages || []; },
    async append(taskId, msg) {
      const m = normMsg(msg || {});
      await S().modify('chats/' + taskId, (cur) => ({ taskId, messages: trimMsgs([...((cur && cur.messages) || []), m]), updatedAt: now() }));
      return m;
    },
    async replace(taskId, msgs) {
      const list = trimMsgs((msgs || []).map(normMsg));
      await S().set('chats/' + taskId, { taskId, messages: list, updatedAt: now() });
      return list;
    },
    watch(taskId, cb) { return S().watch('chats/' + taskId, (d) => cb((d && d.messages) || [])); },
  };

  /* =================================================================== runs */
  const RUNS_LIMIT = 200 * 1024;
  function normRun(r) {
    const rows = (r.rows || []).slice(0, 1000).map((x) => ({ label: String(x.label ?? '').slice(0, 200), status: x.status || 'ok',
      outputs: (x.outputs || []).slice(0, 20).map((p) => String(typeof p === 'object' && p ? p.path || p.name || '' : p).slice(0, 400)),
      error: x.error ? String(x.error).slice(0, 500) : null }));
    const ok = r.ok ?? rows.filter((x) => x.status === 'ok' || x.status === 'concluida' || x.status === 'done').length;
    const total = r.total ?? (rows.length || 1);
    // stopped = rows that did not run (the person pressed "Parar", or the vault stayed closed). docs/requests/run-to-data.md
    const stopped = Number(r.stopped ?? rows.filter((x) => x.status === 'stopped').length) || 0;
    return scrub({ id: r.id || uid('r'), at: r.at || now(), by: r.by || meId(), mode: r.mode || (total > 1 ? 'batch' : 'one'), total, ok,
      fail: r.fail ?? Math.max(0, total - ok - stopped), stopped, durationMs: r.durationMs || 0, rows, truncatedRows: (r.rows || []).length > 1000 || undefined });
  }
  const runSummary = (r) => (r.mode === 'batch' || r.total > 1
    ? `executou para ${r.total} clientes — ${r.ok} ${r.ok === 1 ? 'concluída' : 'concluídas'}` + (r.fail ? `, ${r.fail} com erro` : '')
      + (r.stopped ? `, ${r.stopped} não ${r.stopped === 1 ? 'executado' : 'executados'}` : '')
    : r.stopped && !r.ok ? 'executou a tarefa — parada antes de terminar'
      : r.fail ? 'executou a tarefa — deu erro' : 'executou a tarefa — concluída');
  const runs = {
    async add(taskId, run) {
      const r = normRun(run || {});
      const d = new Date(r.at);
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      await S().modify(`runs/${S().safeSeg(taskId)}_${month}`, (cur) => {
        let list = [...((cur && cur.runs) || []), r];
        while (list.length > 1 && S().sizeOf({ runs: list }) > RUNS_LIMIT) list = list.slice(1);
        return { taskId, month, runs: list };
      });
      const t = await S().modify('tasks/' + taskId, (c) => (c ? { ...c, lastRunAt: r.at, runCount: (c.runCount || 0) + 1 } : undefined));
      log('task.run', { targetType: 'task', targetId: taskId, targetName: t?.title || '', areaId: t?.areaId, summary: runSummary(r) });
      if (t) emit('data:tasks', { areaId: t.areaId, taskId });
      return r;
    },
    async list(taskId, opts = {}) {
      const docs = await S().list('runs', { where: [['taskId', '==', taskId]] });
      const all = docs.flatMap((x) => x.runs || []).reverse().sort((a, b) => (b.at || 0) - (a.at || 0)); // same ms: last added first
      return opts.limit ? all.slice(0, opts.limit) : all;
    },
  };

  /* =================================================================== vault (metadata only) */
  const ITEM_KEYS = ['label', 'site', 'kind', 'bwItemId', 'members', 'createdBy', 'createdAt', 'updatedAt', 'updatedBy'];
  const vault = {
    async getCfg() { return S().get('vault/cfg'); },
    async setCfg(p, opts = {}) {
      const next = await S().modify('vault/cfg', (cur) => ({ ...(cur || {}), ...scrub(p || {}), updatedAt: now(), updatedBy: meId() }));
      if (!opts.silent) log('vault.cfg', { targetType: 'vault', targetId: 'cfg', targetName: 'Cofre', summary: opts.summary || (p && p.configured ? 'configurou o cofre de senhas' : 'alterou o cofre de senhas') });
      emit('vault:status', { configured: !!next.configured });
      return next;
    },
    watchCfg(cb) { return S().watch('vault/cfg', cb); },
  };
  const vaultItems = {
    async list() { return (await S().list('vaultitems')).sort((a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'pt-BR')); },
    watch(cb, opts) { return S().watch('vaultitems', (a) => cb(a.sort((x, y) => String(x.label || '').localeCompare(String(y.label || ''), 'pt-BR'))), {}, opts); },
    async save(o = {}) {
      const id = o.id || uid('v');
      const clean = {};
      for (const k of ITEM_KEYS) if (o[k] !== undefined) clean[k] = o[k];
      clean.members = Array.isArray(clean.members) ? clean.members.filter((x) => typeof x === 'string') : [];
      let isNew = false, before = null;
      const next = await S().modify('vaultitems/' + id, (cur) => {
        isNew = !cur; before = cur;
        return { ...(cur || { createdAt: now(), createdBy: meId() }), ...scrub(clean), updatedAt: now(), updatedBy: meId() };
      });
      const membersChanged = before && JSON.stringify(before.members || []) !== JSON.stringify(next.members || []);
      log(isNew ? 'vault.item.add' : 'vault.item.update', { targetType: 'vaultitem', targetId: id, targetName: next.label,
        summary: isNew ? 'adicionou a senha ao cofre' : membersChanged ? 'mudou quem pode usar a senha' : 'alterou a senha no cofre' });
      return { id, ...next };
    },
    async remove(id) {
      const cur = await S().get('vaultitems/' + id);
      await S().del('vaultitems/' + id);
      if (cur) log('vault.item.remove', { targetType: 'vaultitem', targetId: id, targetName: cur.label, summary: 'removeu a senha do cofre' });
      return true;
    },
  };

  TR.data = Object.assign(TR.data || {}, { cfg, areas, tasks, chats, runs, vault, vaultItems, scrub, _ui: U, _cap: cap, TASK_DEFAULTS, describeChange, toInfinitive });
})();
