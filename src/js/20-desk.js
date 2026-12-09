/* Task REC — desktop bridge (owner: desk). Contract: docs/CONTRACTS.md §6. Notes: docs/reports/desk.md.
 *
 * TR.desk.ready → Promise<{available, platform, demo}> ; TR.desk.available / .demo / .api / .platform
 * TR.desk.installButton(container) → Promise<state>      "Instalar como app" / "Abrir o app" / one line
 * TR.desk.ensureAccess() → Promise<boolean>              full-access permission (call it from a click)
 * TR.desk.setup.check() / .open() / .ensure()            wizard "Preparando este computador"
 * TR.desk.engine.call(cmd, args, {timeout, signal}) / .on(evt, cb) → off / .stop() / .start() / .running / .info
 * TR.desk.fs.*  (all async; '~' = home folder; platform separators)   TR.desk.path.* (pure helpers)
 * TR.desk.pickFolder({title, start}) → {path, label, kind}|null ; TR.desk.pickFile({title, exts, start}) → {path, name}|null
 * TR.desk.liveView(container, {sessionId, interactive, pinned, autoStart, onPause, onStop}) → {el, setStatus, …}
 * TR.desk.friendlyError(e) → sentence in pt-BR
 * TR.desk.knownFolders({refresh}) → Promise<{home, desktop, documents, downloads}>  real folders (OneDrive folder backup on Windows)
 * Demo mode (no desktop app, or ?demo): the engine, fs and pickers are served by a simulator
 *   (TR.desk.sim) that draws a fake "Prefeitura Exemplo" site. TR.desk.demoScript() → a sample Script.
 * Test hooks: window.__TR_DESK_OPTS__ = {skipInstall, nodePath, enginePath, demo, demoSpeed, noSystemNode}.
 */
(() => {
  'use strict';
  const TR = (window.TR = window.TR || {});
  const desk = (TR.desk = TR.desk || {});
  const OPTS = Object.assign({}, window.__TR_DESK_OPTS__ || {});
  const LS = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
  const qs = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(''); } })();
  const FORCE_DEMO = !!OPTS.demo || qs.has('demo') || /(^|[#&])demo(\b|=)/.test(location.hash || '') || LS.get('taskrec.demo') === '1';
  const SPEED = Math.max(0.02, Number(OPTS.demoSpeed || qs.get('demoSpeed') || 1) || 1);
  const ui = () => TR.ui || {};
  const el = (...a) => TR.el(...a);
  const icon = (n) => (TR.ui?.icon ? TR.ui.icon(n) : TR.raw(''));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const toast = (t, o) => { try { ui().toast?.(t, o); } catch { /* ui not ready */ } };
  const unique = (a) => [...new Set(a.filter(Boolean))];
  const dbg = (...a) => TR.debug?.('[desk]', ...a);

  /* ================================================================== errors */
  const E = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
  const errCode = (e) => {
    if (!e) return '';
    if (typeof e.code === 'string' && e.code) return e.code;
    const m = /^([A-Z][A-Z_]{2,})\b/.exec(String(e.message || e));
    return m ? m[1] : '';
  };
  const FRIENDLY = {
    ENOENT: 'Não encontrei esse arquivo ou pasta.',
    EACCES: 'O Task REC não tem permissão para mexer nesse lugar.',
    EPERM: 'O Task REC não tem permissão para fazer isso neste computador.',
    ENOSYS: 'Esse recurso está desligado neste computador.',
    ENOTSUP: 'A janela do Task REC precisa estar aberta na tela para isso. Abra a janela e tente de novo.',
    EAGAIN: 'O Task REC está com muitas coisas abertas ao mesmo tempo. Feche uma execução e tente de novo.',
    EBUSY: 'Espere um segundinho e tente de novo.',
    EEXIST: 'Já existe um arquivo ou pasta com esse nome.',
    ENOSPC: 'O disco deste computador está cheio.',
    ECANCELED: 'Cancelado.',
    TIMEOUT: 'Demorou demais e eu parei de esperar. Tente de novo.',
    ENGINE_STOPPED: 'O motor do Task REC parou. Tente de novo: ele liga sozinho.',
    SETUP_NEEDED: 'Este computador ainda não foi preparado para gravar e executar tarefas.',
    NO_ACCESS: 'O Task REC precisa da permissão para usar este computador.',
    UNAVAILABLE: 'Isso só funciona no Task REC instalado no computador.',
    DEMO: 'Isso não funciona no modo de demonstração.',
  };
  desk.friendlyError = (e) => {
    const c = errCode(e);
    if (e && typeof e.message === 'string' && e.message && !/^[A-Z][A-Z_]{2,}\b/.test(e.message) && /[áéíóúãõçê]|\bnão\b|\bo\b/i.test(e.message)) return e.message;
    return FRIENDLY[c] || 'Algo deu errado aqui. Tente de novo.';
  };

  /* ================================================================== platform + paths */
  function guessPlatform() {
    const s = `${navigator.userAgentData?.platform || ''} ${navigator.platform || ''} ${navigator.userAgent || ''}`;
    if (/win/i.test(s)) return 'win32';
    if (/mac|iphone|ipad/i.test(s)) return 'darwin';
    return 'linux';
  }
  desk.available = false;
  desk.demo = false;
  desk.api = null;
  desk.platform = guessPlatform();
  const isWin = () => desk.platform === 'win32';

  const P = (desk.path = {
    get sep() { return isWin() ? '\\' : '/'; },
    splitRoot(p, win = isWin()) {
      p = String(p ?? '');
      if (win) {
        let m = /^(\\\\[^\\]+\\[^\\]+)(\\|$)/.exec(p);
        if (m) return [m[1] + '\\', p.slice(m[0].length)];
        m = /^([A-Za-z]:)(\\|$)/.exec(p);
        if (m) return [m[1].toUpperCase() + '\\', p.slice(m[0].length)];
        if (p.startsWith('\\')) return ['\\', p.slice(1)];
        return ['', p];
      }
      if (p.startsWith('/')) return ['/', p.slice(1)];
      return ['', p];
    },
    normalize(p, win = isWin()) {
      p = String(p ?? '').trim();
      if (win) p = p.replace(/\//g, '\\');
      const sep = win ? '\\' : '/';
      const [root, rest] = P.splitRoot(p, win);
      const parts = [];
      for (const s of rest.split(sep)) {
        if (!s || s === '.') continue;
        if (s === '..') { if (parts.length && parts[parts.length - 1] !== '..') parts.pop(); else if (!root) parts.push('..'); continue; }
        parts.push(s);
      }
      return root + parts.join(sep) || root || '.';
    },
    isAbs(p, win = isWin()) { p = String(p || ''); return win ? /^([A-Za-z]:[\\/]|\\\\|\/\/)/.test(p) : p.startsWith('/'); },
    join(...parts) {
      const ps = parts.flat().map((x) => (x == null ? '' : String(x))).filter(Boolean);
      if (!ps.length) return '.';
      let acc = ps[0];
      for (const x of ps.slice(1)) acc = P.isAbs(x) ? x : acc + P.sep + x;
      return P.normalize(acc);
    },
    dirname(p) {
      const n = P.normalize(p);
      const [root, rest] = P.splitRoot(n);
      if (!rest) return root || '.';
      const parts = rest.split(P.sep); parts.pop();
      return root + parts.join(P.sep) || root || '.';
    },
    basename(p) {
      const n = P.normalize(p);
      const [root, rest] = P.splitRoot(n);
      if (!rest) return root;
      return rest.split(P.sep).pop();
    },
    extname(p) { const b = P.basename(p); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; },
    /** Splits a path into [root, ...folders] (root may be '' for relative paths). */
    parts(p) { const n = P.normalize(p); const [root, rest] = P.splitRoot(n); return [root, ...(rest ? rest.split(P.sep) : [])]; },
    isUnc(p) { return /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(String(p || '')); },
    /** Same folder? Case-insensitive on Windows. */
    same(a, b) { const x = P.normalize(a), y = P.normalize(b); return isWin() ? x.toLowerCase() === y.toLowerCase() : x === y; },
    inside(child, parent) {
      const c = P.normalize(child), p = P.normalize(parent);
      const cc = isWin() ? c.toLowerCase() : c, pp = isWin() ? p.toLowerCase() : p;
      return cc === pp || cc.startsWith(pp.endsWith(P.sep) ? pp : pp + P.sep);
    },
    /** File name valid on Windows, macOS and Linux (CNPJ slashes become hyphens). */
    safeName(name, fallback = 'arquivo') {
      let s = String(name ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/[<>:"/\\|?*]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '');
      if (!s || /^[.\-\s]+$/.test(s)) s = fallback;
      if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = '_' + s;
      return s.slice(0, 180);
    },
  });

  /* ================================================================== detection */
  let readyResolve;
  desk.ready = new Promise((r) => { readyResolve = r; });
  (async () => {
    let api = null;
    try { api = await TR.use('desktop'); } catch { api = null; }
    const available = !!(api && api.fs && api.childProcess);
    desk.api = api;
    if (available && api.os?.platform) { try { desk.platform = (await api.os.platform()) || desk.platform; } catch { /* keep guess */ } }
    desk.available = available;
    desk.demo = !available || FORCE_DEMO;
    if (desk.demo && !available) desk.platform = guessPlatform() === 'darwin' ? 'darwin' : 'win32'; // the demo imitates the client's computer
    const st = { available, platform: desk.platform, demo: desk.demo };
    try { TR.bus?.emit('desk:ready', st); } catch { /* ignore */ }
    readyResolve(st);
  })().catch((e) => {
    console.error('[desk] detection', e);
    desk.demo = true;
    readyResolve({ available: false, platform: desk.platform, demo: true });
  });

  /* ================================================================== install button */
  desk.installButton = async (container) => {
    if (!container) return null;
    const st = await desk.ready;
    const api = desk.api;
    container.replaceChildren();
    if (st.available && !st.demo) return 'running';
    let state = 'unavailable';
    try { state = (await api?.install?.state?.()) || 'unavailable'; } catch { state = 'unavailable'; }
    const paint = (s) => {
      container.replaceChildren();
      const canOpen = s === 'installed' && typeof api?.install?.open === 'function';
      if (s === 'available' || canOpen) {
        const b = el('button', { class: 'btn btn-primary dk-install', type: 'button', html: TR.html`${icon(canOpen ? 'monitor' : 'download')}<span>${canOpen ? 'Abrir o app' : 'Instalar como app'}</span>` });
        b.addEventListener('click', async () => {
          b.disabled = true;
          try {
            const r = await (canOpen ? api.install.open() : api.install.request());
            if (r === 'installed' && !canOpen) {
              toast('Pronto! O Task REC está sendo instalado. Quando terminar, abra pelo menu de aplicativos do computador.', { kind: 'ok', ms: 7000 });
              paint('installed');
              return;
            }
            if (r === 'failed') toast('Não deu certo agora. Tente de novo pelo aplicativo do Claude.', { kind: 'err' });
            if (r === 'unavailable') paint('unavailable');
          } catch (e) {
            console.warn('[desk] install', e?.message || e);
            toast('Para instalar, clique no botão de novo, com a janela do Claude aberta.', { kind: 'err' });
          } finally { b.disabled = false; }
        });
        container.append(b);
      } else if (s === 'installed') {
        container.append(el('span', { class: 'dk-install-note', text: 'O Task REC já está instalado neste computador. Abra pelo menu de aplicativos.' }));
      } else {
        container.append(el('span', { class: 'dk-install-note', text: 'Para instalar, abra esta página no aplicativo do Claude para computador e escolha "Instalar como app".' }));
      }
    };
    paint(state);
    return state;
  };

  /* ================================================================== permission */
  /** 'unavailable' is often only "not known yet" (the Claude app is still signing in or learning the page's
   *  version): ask again a few times, about 4 s in all, before telling the person anything. */
  async function accessState(tries = 5, onWait = null) {
    let st = 'unavailable';
    for (let i = 0; i < tries; i++) {
      try { st = await desk.api.permissions.state('full-access'); } catch { st = 'unavailable'; }
      if (st !== 'unavailable' || i === tries - 1) return st;
      if (i === 0) onWait?.();
      await sleep(400 * (i + 1));
    }
    return st;
  }
  async function requestAccess() {
    try {
      const r = await desk.api.permissions.request(['full-access']);
      return (r && r['full-access']) || (await accessState(3));
    } catch (e) {
      if (errCode(e) === 'ENOTSUP') { toast('Deixe a janela do Task REC aberta na tela e clique de novo.', { kind: 'err' }); return 'hidden'; }
      return accessState(3);
    }
  }
  desk.ensureAccess = async () => {
    await desk.ready;
    if (desk.demo) return true;
    const api = desk.api;
    if (!api?.permissions?.state) return !!api?.fs;
    let st = await accessState(5, () => toast('Só um instante: o aplicativo do Claude ainda está terminando de abrir…', { kind: 'info', ms: 4000 }));
    if (st === 'granted') return true;
    if (st === 'prompt') {
      st = await requestAccess();
      if (st === 'granted') return true;
      if (st === 'hidden') return false;
    }
    if (st === 'denied') return accessDeniedModal();
    return accessUnavailableModal();
  };
  function accessDeniedModal() {
    return new Promise((resolve) => {
      let ok = false;
      const note = el('p', { class: 'dk-muted', hidden: true });
      const body = el('div', { class: 'stack' },
        el('p', { text: 'Para gravar e executar tarefas, o Task REC precisa usar os arquivos e programas deste computador.' }),
        el('p', { text: 'Essa permissão foi recusada antes. Clique em "Abrir as permissões" e ligue a opção de acesso total. Depois volte aqui.' }),
        note);
      ui().modal({
        title: 'O Task REC precisa de permissão', body, width: 480,
        onClose: () => resolve(ok),
        actions: [
          { label: 'Agora não', kind: 'ghost' },
          { label: 'Abrir as permissões', kind: 'primary', onClick: async () => {
            try { await desk.api.permissions.manage(); } catch (e) { console.warn('[desk] manage', e?.message || e); }
            const st = await desk.api.permissions.state('full-access').catch(() => 'unavailable');
            if (st === 'granted') { ok = true; return true; }
            note.hidden = false; note.textContent = 'Ainda está desligado. Ligue o acesso total na janela de permissões e tente de novo.';
            return false;
          } },
        ],
      });
    });
  }
  /** Still 'unavailable' after waiting: the reason cannot be known from here (still opening, another organization
   *  selected, or an install that is not the company's own), so say what to try first and let the person retry. */
  function accessUnavailableModal() {
    return new Promise((resolve) => {
      let result = false;
      const note = el('p', { class: 'small', hidden: true, role: 'status' });
      const body = el('div', { class: 'stack' },
        el('p', { text: 'O aplicativo do Claude ainda não liberou o Task REC para usar este computador.' }),
        el('p', { text: 'Muitas vezes ele só está terminando de abrir. Espere alguns segundos e clique em "Tentar de novo".' }),
        el('p', { class: 'muted small', text: 'Se continuar assim, confira duas coisas: o aplicativo do Claude está aberto na organização da sua empresa? E o Task REC foi instalado pela sua própria empresa? Na dúvida, fale com quem cuida do Task REC aí.' }),
        note);
      ui().modal({
        title: 'Ainda não deu para liberar o acesso', width: 500, body,
        onClose: () => resolve(result),
        actions: [
          { label: 'Agora não', kind: 'ghost' },
          { label: 'Tentar de novo', kind: 'primary', onClick: async () => {
            let st = await accessState(3);
            if (st === 'prompt') st = await requestAccess();
            if (st === 'granted') { result = true; return true; }
            if (st === 'denied') { result = accessDeniedModal(); return true; }
            note.hidden = false;
            note.textContent = 'Ainda não foi liberado. Espere mais um pouco e tente de novo.';
            return false;
          } },
        ],
      });
    });
  }

  /* ================================================================== demo file system (in memory) */
  class MemFs {
    constructor() { this.m = new Map(); this.roots = new Set(); }
    k(p) { const n = P.normalize(p); return isWin() ? n.toLowerCase() : n; }
    abs(p) { return P.normalize(p); }
    nf(p) { return E('ENOENT', `ENOENT: no such file or directory, '${p}'`); }
    isRoot(p) { const [root, rest] = P.splitRoot(P.normalize(p)); return !!root && !rest; }
    has(p) { return this.isRoot(p) ? this.roots.has(this.k(p)) : this.m.has(this.k(p)); }
    isDir(p) { return this.isRoot(p) ? this.roots.has(this.k(p)) : !!this.m.get(this.k(p))?.dir; }
    put(p, rec) { this.m.set(this.k(p), { path: this.abs(p), mtime: Date.now(), ...rec }); }
    mkdirp(p) {
      const [root] = P.splitRoot(this.abs(p));
      if (root) this.roots.add(this.k(root));
      const chain = [];
      for (let c = this.abs(p); !this.isRoot(c) && c !== '.'; c = P.dirname(c)) { chain.unshift(c); if (P.dirname(c) === c) break; }
      for (const c of chain) {
        const cur = this.m.get(this.k(c));
        if (cur && !cur.dir) throw E('EEXIST', `EEXIST: file already exists, '${c}'`);
        if (!cur) this.put(c, { dir: true });
      }
    }
    async exists(p) { return this.has(p); }
    async mkdir(p, o = {}) {
      if (this.has(p)) { if (o.recursive && this.isDir(p)) return; throw E('EEXIST', `EEXIST: file already exists, '${p}'`); }
      if (!o.recursive && !this.isDir(P.dirname(p))) throw this.nf(p);
      this.mkdirp(p);
    }
    async writeFile(p, data, enc) {
      if (!this.isDir(P.dirname(p))) throw this.nf(p);
      if (this.isDir(p)) throw E('EISDIR', `EISDIR: illegal operation on a directory, '${p}'`);
      let bytes;
      if (typeof data === 'string') bytes = enc === 'base64' ? b64ToBytes(data) : new TextEncoder().encode(data);
      else bytes = new Uint8Array(data);
      this.put(p, { dir: false, data: bytes });
    }
    async appendFile(p, data, enc) {
      const cur = this.m.get(this.k(p));
      const add = typeof data === 'string' ? (enc === 'base64' ? b64ToBytes(data) : new TextEncoder().encode(data)) : new Uint8Array(data);
      if (!cur) return this.writeFile(p, add);
      const out = new Uint8Array(cur.data.length + add.length); out.set(cur.data); out.set(add, cur.data.length);
      cur.data = out; cur.mtime = Date.now();
    }
    async readFile(p, enc) {
      const r = this.m.get(this.k(p));
      if (!r) throw this.nf(p);
      if (r.dir) throw E('EISDIR', `EISDIR: illegal operation on a directory, '${p}'`);
      if (enc === 'utf8') return new TextDecoder().decode(r.data);
      if (enc === 'base64') return bytesToB64(r.data);
      return new Uint8Array(r.data);
    }
    async readdir(p) {
      if (!this.has(p)) throw this.nf(p);
      if (!this.isDir(p)) throw E('ENOTDIR', `ENOTDIR: not a directory, '${p}'`);
      const key = this.k(p);
      const out = [];
      for (const r of this.m.values()) if (this.k(P.dirname(r.path)) === key && this.k(r.path) !== key) out.push({ name: P.basename(r.path), isFile: !r.dir, isDirectory: !!r.dir, isSymbolicLink: false });
      return out;
    }
    async stat(p) {
      if (this.isRoot(p) && !this.has(p)) throw this.nf(p);
      if (this.isRoot(p)) return { size: 0, mode: 0o40755, mtimeMs: Date.now(), ctimeMs: Date.now(), birthtimeMs: Date.now(), isFile: false, isDirectory: true, isSymbolicLink: false };
      const r = this.m.get(this.k(p));
      if (!r) throw this.nf(p);
      return { size: r.dir ? 0 : r.data.length, mode: r.dir ? 0o40755 : 0o100644, mtimeMs: r.mtime, ctimeMs: r.mtime, birthtimeMs: r.mtime, isFile: !r.dir, isDirectory: !!r.dir, isSymbolicLink: false };
    }
    async lstat(p) { return this.stat(p); }
    async rm(p, o = {}) {
      if (!this.has(p)) { if (o.force) return; throw this.nf(p); }
      const key = this.k(p);
      if (this.isDir(p)) {
        const kids = [...this.m.keys()].filter((k) => k.startsWith(key + P.sep));
        if (kids.length && !o.recursive) throw E('ENOTEMPTY', `ENOTEMPTY: directory not empty, '${p}'`);
        kids.forEach((k) => this.m.delete(k));
      }
      this.m.delete(key);
    }
    async rmdir(p) { return this.rm(p); }
    async rename(a, b) {
      if (!this.has(a)) throw this.nf(a);
      const ka = this.k(a);
      const moves = [...this.m.entries()].filter(([k]) => k === ka || k.startsWith(ka + P.sep));
      for (const [k, r] of moves) {
        this.m.delete(k);
        const np = P.normalize(this.abs(b) + r.path.slice(this.abs(a).length));
        this.m.set(this.k(np), { ...r, path: np });
      }
    }
    async copyFile(a, b) { const d = await this.readFile(a); await this.writeFile(b, d); }
    async realpath(p) { if (!this.has(p)) throw this.nf(p); return this.abs(p); }
  }
  const memfs = new MemFs();
  let demoHome = null;
  function seedDemoFs() {
    if (demoHome) return demoHome;
    const win = isWin();
    demoHome = win ? 'C:\\Users\\voce' : desk.platform === 'darwin' ? '/Users/voce' : '/home/voce';
    const H = (...p) => P.join(demoHome, ...p);
    const dirs = [
      H('Desktop'), H('Documents', 'Clientes', 'Padaria Bom Pão'), H('Documents', 'Clientes', 'Mercado Central'), H('Documents', 'Clientes', 'Farmácia Saúde'),
      H('Documents', 'Certidões'), H('Documents', 'Certificados'), H('Documents', 'Planilhas'), H('Downloads'),
      H('OneDrive - Empresa Exemplo', 'Contábil', 'CND'), H('OneDrive - Empresa Exemplo', 'Fiscal'), H('Dropbox', 'Clientes'), H('Google Drive', 'Relatórios'),
      H('TaskREC', 'engine'),
    ];
    if (win) dirs.push('\\\\servidor\\contabil\\CND', '\\\\servidor\\contabil\\Fiscal', '\\\\servidor\\contabil\\DP', 'D:\\Arquivos');
    else dirs.push('/Volumes/contabil/CND', '/Volumes/contabil/Fiscal');
    dirs.forEach((d) => memfs.mkdirp(d));
    const fake = (txt) => new TextEncoder().encode(txt);
    memfs.put(H('Documents', 'Certificados', 'Empresa Exemplo - certificado A1.pfx'), { dir: false, data: fake('arquivo de demonstração') });
    memfs.put(H('Documents', 'Planilhas', 'Controle de CND.xlsx'), { dir: false, data: fake('arquivo de demonstração') });
    memfs.put(H('Documents', 'Planilhas', 'Clientes ativos.csv'), { dir: false, data: fake('Cliente;CNPJ\nPadaria Bom Pão;12.345.678/0001-90\n') });
    memfs.put(H('Desktop', 'Leia-me.txt'), { dir: false, data: fake('Arquivo de demonstração do Task REC.') });
    return demoHome;
  }

  /* ================================================================== bytes helpers */
  function b64ToBytes(b64) {
    const bin = atob(String(b64 || '').replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  desk.b64ToBytes = b64ToBytes;
  desk.bytesToB64 = bytesToB64;

  /* ================================================================== fs helpers */
  const rawFs = () => (desk.demo ? memfs : desk.api?.fs);
  function needFs() {
    const f = rawFs();
    if (!f) throw E('UNAVAILABLE', FRIENDLY.UNAVAILABLE);
    return f;
  }
  let homeCache = null;
  const fsx = (desk.fs = {
    async home() {
      await desk.ready;
      if (desk.demo) return seedDemoFs();
      if (homeCache) return homeCache;
      const api = desk.api;
      if (!api?.os?.homedir) throw E('UNAVAILABLE', FRIENDLY.UNAVAILABLE);
      homeCache = P.normalize(await api.os.homedir());
      return homeCache;
    },
    /** Absolute path: '~' and relative paths start at the home folder. */
    async resolve(p) {
      let s = String(p ?? '').trim();
      if (!s) throw E('EINVAL', 'EINVAL: empty path');
      if (isWin()) s = s.replace(/\//g, '\\');
      if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return P.join(await fsx.home(), s.slice(2));
      if (!P.isAbs(s)) return P.join(await fsx.home(), s);
      return P.normalize(s);
    },
    join: (...a) => P.join(...a),
    dirname: (p) => P.dirname(p),
    basename: (p) => P.basename(p),
    get sep() { return P.sep; },
    async exists(p) { await desk.ready; try { return !!(await needFs().exists(await fsx.resolve(p))); } catch (e) { if (errCode(e) === 'UNAVAILABLE') throw e; return false; } },
    async stat(p) { await desk.ready; return needFs().stat(await fsx.resolve(p)); },
    async isDir(p) { try { return !!(await fsx.stat(p)).isDirectory; } catch { return false; } },
    async ensureDir(p) { await desk.ready; const a = await fsx.resolve(p); await needFs().mkdir(a, { recursive: true }); return a; },
    async writeText(p, s) {
      await desk.ready;
      const a = await fsx.resolve(p);
      await fsx.ensureDir(P.dirname(a));
      await needFs().writeFile(a, String(s ?? ''), 'utf8');
      return a;
    },
    async appendText(p, s) { await desk.ready; const a = await fsx.resolve(p); await fsx.ensureDir(P.dirname(a)); await needFs().appendFile(a, String(s ?? ''), 'utf8'); return a; },
    /** data: Uint8Array | ArrayBuffer | Blob. Falls back to base64 when the bridge refuses raw bytes. */
    async writeBytes(p, data) {
      await desk.ready;
      const a = await fsx.resolve(p);
      await fsx.ensureDir(P.dirname(a));
      let bytes;
      if (data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer());
      else if (data instanceof Uint8Array) bytes = data;
      else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
      else if (typeof data === 'string') bytes = new TextEncoder().encode(data);
      else throw E('EINVAL', 'EINVAL: bytes expected');
      const f = needFs();
      try { await f.writeFile(a, bytes); } catch (e) {
        if (errCode(e) !== 'EINVAL') throw e;
        await f.writeFile(a, bytesToB64(bytes), 'base64');
      }
      return a;
    },
    async readText(p) { await desk.ready; return needFs().readFile(await fsx.resolve(p), 'utf8'); },
    async readBytes(p) {
      await desk.ready;
      const f = needFs();
      const a = await fsx.resolve(p);
      const r = await f.readFile(a);
      if (r instanceof Uint8Array) return r;
      if (typeof r === 'string') return b64ToBytes(await f.readFile(a, 'base64'));
      return new Uint8Array(r);
    },
    async readBlob(p, type = '') { return new Blob([await fsx.readBytes(p)], { type: type || mimeOf(p) }); },
    /** Folder entries: [{name, path, isDirectory, isFile}] (symlinks resolved when possible). */
    async list(p) {
      await desk.ready;
      const a = await fsx.resolve(p);
      const f = needFs();
      const ents = await f.readdir(a);
      const out = [];
      await Promise.all(ents.map(async (x) => {
        let isDir = !!x.isDirectory, isFile = !!x.isFile;
        if (x.isSymbolicLink) { try { const s = await f.stat(P.join(a, x.name)); isDir = !!s.isDirectory; isFile = !!s.isFile; } catch { return; } }
        out.push({ name: x.name, path: P.join(a, x.name), isDirectory: isDir, isFile });
      }));
      return out;
    },
    async remove(p, o = {}) { await desk.ready; return needFs().rm(await fsx.resolve(p), { recursive: !!o.recursive, force: o.force !== false }); },
    async rename(a, b) { await desk.ready; return needFs().rename(await fsx.resolve(a), await fsx.resolve(b)); },
    async copy(a, b) { await desk.ready; const bb = await fsx.resolve(b); await fsx.ensureDir(P.dirname(bb)); return needFs().copyFile(await fsx.resolve(a), bb); },
    /** "Nome.pdf" → "Nome (2).pdf" when the file already exists in dir. */
    async uniquePath(dir, name) {
      const ext = P.extname(name); const base = name.slice(0, name.length - ext.length);
      let p = P.join(await fsx.resolve(dir), name);
      for (let n = 2; (await fsx.exists(p)) && n < 1000; n++) p = P.join(P.dirname(p), `${base} (${n})${ext}`);
      return p;
    },
    async openPath(p) {
      await desk.ready;
      const a = await fsx.resolve(p);
      if (desk.demo) return demoOpen(a);
      if (!desk.api?.shell?.openPath) throw E('UNAVAILABLE', FRIENDLY.UNAVAILABLE);
      return desk.api.shell.openPath(a);
    },
    async showInFolder(p) {
      await desk.ready;
      const a = await fsx.resolve(p);
      if (desk.demo) { toast(`No Task REC instalado, a pasta abriria aqui: ${a}`, { kind: 'info', ms: 5000 }); return; }
      if (!desk.api?.shell?.showItemInFolder) throw E('UNAVAILABLE', FRIENDLY.UNAVAILABLE);
      return desk.api.shell.showItemInFolder(a);
    },
    /** Moves to the Trash / Recycle Bin (prefer this for the person's own files). */
    async trash(p) {
      await desk.ready;
      const a = await fsx.resolve(p);
      if (desk.demo) return memfs.rm(a, { recursive: true, force: true });
      return desk.api.shell.trashItem(a);
    },
    /** A fresh path inside ~/TaskREC/tmp (folder created). */
    async tmpFile(name = 'arquivo') {
      const dir = await fsx.ensureDir(P.join(await fsx.home(), 'TaskREC', 'tmp'));
      const safe = P.safeName(name);
      return P.join(dir, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}-${safe}`);
    },
    /** ~/TaskREC (created). */
    async appDir(...sub) { return fsx.ensureDir(P.join(await fsx.home(), 'TaskREC', ...sub)); },
  });
  const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webm: 'video/webm', mp4: 'video/mp4', txt: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/html', htm: 'text/html', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xml: 'application/xml', zip: 'application/zip' };
  const mimeOf = (p) => MIME[P.extname(p).slice(1).toLowerCase()] || 'application/octet-stream';
  function demoOpen(a) {
    if (!memfs.has(a)) { toast('Não encontrei esse arquivo.', { kind: 'err' }); return; }
    if (memfs.isDir(a)) { toast(`No Task REC instalado, a pasta abriria aqui: ${a}`, { kind: 'info', ms: 5000 }); return; }
    memfs.readFile(a).then((bytes) => {
      const url = URL.createObjectURL(new Blob([bytes], { type: mimeOf(a) }));
      let w = null;
      try { w = window.open(url, '_blank', 'noopener'); } catch { w = null; }
      if (!w) toast(`No Task REC instalado, este arquivo abriria no programa do computador: ${P.basename(a)}`, { kind: 'info', ms: 5000 });
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }).catch(() => toast('Não consegui abrir esse arquivo.', { kind: 'err' }));
  }

  /* ================================================================== child processes */
  /** Runs a program without a shell and collects its output. Resolves {code, signal, stdout, stderr}. */
  function runProc(cmd, args = [], o = {}) {
    return new Promise((resolve, reject) => {
      const api = desk.api;
      if (!api?.childProcess?.spawn) { reject(E('UNAVAILABLE', FRIENDLY.UNAVAILABLE)); return; }
      let out = '', err = '', done = false, timer = null, exitTimer = null;
      let cp;
      try { cp = api.childProcess.spawn(cmd, args, o.cwd ? { cwd: o.cwd } : {}); } catch (e) { reject(e); return; }
      const finish = (code, signal, error) => {
        if (done) return; done = true;
        clearTimeout(timer); clearTimeout(exitTimer);
        if (error) reject(error); else resolve({ code, signal, stdout: out, stderr: err });
      };
      cp.stdout.on('data', (c) => { out += c; if (out.length > 4e6) out = out.slice(-2e6); try { o.onOut?.(c); } catch { /* ignore */ } });
      cp.stderr.on('data', (c) => { err += c; if (err.length > 4e6) err = err.slice(-2e6); try { o.onErr?.(c); } catch { /* ignore */ } });
      cp.on('error', (e) => finish(null, null, e));
      cp.on('close', (code, signal) => finish(code, signal));
      cp.on('exit', (code, signal) => { exitTimer = setTimeout(() => finish(code, signal), 400); });
      if (o.timeout) timer = setTimeout(() => { try { cp.kill('SIGKILL')?.catch?.(() => {}); } catch { /* ignore */ } finish(null, null, E('TIMEOUT', FRIENDLY.TIMEOUT)); }, o.timeout);
    });
  }
  desk.runProc = runProc;
  async function execLines(command, timeout = 15000) {
    try {
      const r = await desk.api.childProcess.exec(command, { timeout });
      return r && r.code === 0 ? String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    } catch { return []; }
  }
  /** PowerShell single-quoted literal (only quote characters are special). */
  const psq = (s) => "'" + String(s).replace(/['\u2018\u2019\u201a\u201b]/g, (m) => m + m) + "'";

  /* ================================================================== engine files + setup */
  let ENGINE_FILES = {};
  try { ENGINE_FILES = JSON.parse(document.getElementById('tr-engine-files')?.textContent || '{}') || {}; } catch { ENGINE_FILES = {}; }
  const enginePkg = () => { try { return JSON.parse(ENGINE_FILES['package.json'] || '{}'); } catch { return {}; } };
  function hash53(str, seed = 0) {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  let engineVer = null;
  const engineVersion = () => {
    if (engineVer) return engineVer;
    const keys = Object.keys(ENGINE_FILES).sort();
    engineVer = `${TR.version || '0'}-${enginePkg().version || '0'}-${hash53(keys.map((k) => k + '\n' + ENGINE_FILES[k]).join('\n\u0000'))}`;
    return engineVer;
  };
  const depsKey = () => JSON.stringify(enginePkg().dependencies || {});
  const minNodeMajor = () => { const m = /(\d+)/.exec(String(enginePkg().engines?.node || '')); return Math.max(18, m ? +m[1] : 18); };
  desk.engineVersion = engineVersion;

  async function paths() {
    const home = await fsx.home();
    const root = P.join(home, 'TaskREC');
    return { home, root, engine: P.join(root, 'engine'), node: P.join(root, 'node'), tmp: P.join(root, 'tmp'), downloads: P.join(root, 'downloads') };
  }
  desk.paths = paths;
  const portableBin = (p) => (isWin() ? P.join(p.node, 'node.exe') : P.join(p.node, 'bin', 'node'));

  async function nodeVersion(bin) {
    try {
      const r = await runProc(bin, ['--version'], { timeout: 25000 });
      const m = /v(\d+)\.(\d+)\.(\d+)/.exec(r.stdout || '');
      if (r.code !== 0 || !m) return null;
      return { version: m[0].slice(1), major: +m[1] };
    } catch { return null; }
  }
  async function findNpmCli(bin) {
    let real = bin;
    try { real = P.normalize(await desk.api.fs.realpath(bin)); } catch { /* keep */ }
    const cands = [];
    for (const d of unique([P.dirname(real), P.dirname(bin)])) {
      cands.push(P.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
      cands.push(P.join(P.dirname(d), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
      cands.push(P.join(P.dirname(d), 'libexec', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    }
    for (const c of cands) if (await fsx.exists(c)) return c;
    return null;
  }
  async function systemNodeCandidates() {
    const c = [];
    if (OPTS.nodePath) c.push(OPTS.nodePath);
    if (OPTS.noSystemNode) return c; // tests of the portable-Node path
    if (isWin()) {
      c.push(...(await execLines('where node')).filter((l) => /node\.exe$/i.test(l)));
      c.push('C:\\Program Files\\nodejs\\node.exe');
    } else {
      c.push(...(await execLines('command -v node')).filter((l) => l.startsWith('/')));
      c.push('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node');
    }
    return unique(c);
  }
  async function loginShellNode() {
    if (isWin() || OPTS.noSystemNode) return [];
    const sh = desk.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
    return (await execLines(`${sh} -lc 'command -v node'`, 20000)).filter((l) => l.startsWith('/'));
  }
  /** Looks for a usable Node (system ≥ minimum with npm, then the portable one). No download. */
  async function findNode({ deep = false } = {}) {
    const min = minNodeMajor();
    const p = await paths();
    const tryBin = async (bin, source) => {
      if (!(await fsx.exists(bin))) return null;
      const v = await nodeVersion(bin);
      if (!v || v.major < min) return null;
      const npmCli = OPTS.skipInstall ? null : await findNpmCli(bin);
      if (!npmCli && !OPTS.skipInstall) return null;
      return { path: bin, version: v.version, major: v.major, npmCli, source };
    };
    let list = await systemNodeCandidates();
    for (const c of list) { const r = await tryBin(c, 'system'); if (r) return r; }
    const port = await tryBin(portableBin(p), 'portable');
    if (port) return port;
    if (deep) { list = await loginShellNode(); for (const c of list) { const r = await tryBin(c, 'system'); if (r) return r; } }
    return null;
  }
  const NODE_KEY = 'taskrec.desk.node';
  async function cachedNode() {
    let c = null;
    try { c = JSON.parse(LS.get(NODE_KEY) || 'null'); } catch { c = null; }
    if (OPTS.nodePath && (!c || c.path !== OPTS.nodePath)) c = null;
    if (c && c.path && (await fsx.exists(c.path)) && (OPTS.skipInstall || (c.npmCli && (await fsx.exists(c.npmCli)))) && c.major >= minNodeMajor()) return c;
    const found = await findNode();
    if (found) LS.set(NODE_KEY, JSON.stringify(found)); else LS.del(NODE_KEY);
    return found;
  }

  /** Writes the embedded engine files to ~/TaskREC/engine when their version changed. */
  async function writeEngineFiles(p, force = false) {
    const names = Object.keys(ENGINE_FILES);
    if (!names.includes('engine.mjs') && !OPTS.enginePath) throw E('ENGINE_MISSING', 'Os arquivos do motor não vieram junto com este Task REC. Peça uma versão nova para quem cuida do Task REC.');
    const verFile = P.join(p.engine, '.taskrec-version');
    const cur = (await fsx.readText(verFile).catch(() => '')).trim();
    if (!force && cur === engineVersion() && (await fsx.exists(P.join(p.engine, 'engine.mjs')))) return false;
    await fsx.ensureDir(p.engine);
    for (const rel of names) {
      const dest = P.join(p.engine, ...rel.split('/'));
      await fsx.writeText(dest, ENGINE_FILES[rel]);
    }
    await fsx.writeText(verFile, engineVersion());
    return true;
  }

  /* ----- downloads (no admin rights): PowerShell on Windows, curl elsewhere ----- */
  async function download(url, out, onBytes) {
    let poll = null;
    if (onBytes) poll = setInterval(async () => { try { const s = await desk.api.fs.stat(out); onBytes(s.size); } catch { /* not yet */ } }, 700);
    try {
      let r;
      if (isWin()) {
        const script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; " +
          'try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}; ' +
          'try { [Net.WebRequest]::DefaultWebProxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials } catch {}; ' +
          `Invoke-WebRequest -UseBasicParsing -Uri ${psq(url)} -OutFile ${psq(out)}`;
        r = await runProc('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20 * 60000 });
      } else {
        r = await runProc('curl', ['-fL', '-sS', '--retry', '2', '--connect-timeout', '25', '-o', out, url], { timeout: 20 * 60000 });
      }
      if (r.code !== 0) throw E('DOWNLOAD_FAILED', 'Não consegui baixar da internet. Confira a conexão (e se a empresa usa um bloqueio de sites) e tente de novo.', { detail: (r.stderr || '').slice(-400) });
    } finally { if (poll) clearInterval(poll); }
  }
  async function sha256File(file) {
    let r;
    if (isWin()) r = await runProc('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-FileHash -Algorithm SHA256 -LiteralPath ${psq(file)}).Hash`], { timeout: 120000 });
    else if (desk.platform === 'darwin') r = await runProc('shasum', ['-a', '256', file], { timeout: 120000 });
    else r = await runProc('sha256sum', [file], { timeout: 120000 });
    const m = /\b([a-fA-F0-9]{64})\b/.exec(r.stdout || '');
    return m ? m[1].toLowerCase() : null;
  }
  async function extract(archive, destDir) {
    await fsx.remove(destDir, { recursive: true }).catch(() => {});
    await fsx.ensureDir(destDir);
    let r;
    if (isWin()) {
      r = await runProc('tar.exe', ['-xf', archive, '-C', destDir], { timeout: 15 * 60000 }).catch(() => ({ code: 1 }));
      if (r.code !== 0) {
        await fsx.remove(destDir, { recursive: true }).catch(() => {});
        await fsx.ensureDir(destDir);
        const script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; " + `Expand-Archive -LiteralPath ${psq(archive)} -DestinationPath ${psq(destDir)} -Force`;
        r = await runProc('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20 * 60000 });
      }
    } else {
      r = await runProc('tar', [archive.endsWith('.xz') ? '-xJf' : '-xzf', archive, '-C', destDir], { timeout: 15 * 60000 });
    }
    if (r.code !== 0) throw E('EXTRACT_FAILED', 'Não consegui descompactar o arquivo baixado. Tente de novo.', { detail: (r.stderr || '').slice(-400) });
  }
  /** Portable Node from nodejs.org into ~/TaskREC/node (checked with SHA-256). */
  async function installPortableNode(p, say) {
    const arch = String((await desk.api.os.arch().catch(() => 'x64')) || 'x64');
    const plat = isWin() ? 'win' : desk.platform === 'darwin' ? 'darwin' : 'linux';
    const a = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null;
    if (!a) throw E('NODE_ARCH', 'Este computador é de um tipo antigo (32 bits) que o Task REC não consegue usar. Fale com quem cuida dos computadores da empresa.');
    const ext = plat === 'win' ? '.zip' : plat === 'darwin' ? '.tar.gz' : '.tar.xz';
    const line = OPTS.nodeLine || `latest-v${Math.max(24, minNodeMajor())}.x`;
    const base = `https://nodejs.org/dist/${line}/`;
    await fsx.ensureDir(p.tmp);
    const sums = P.join(p.tmp, 'node-SHASUMS256.txt');
    say('Procurando a versão certa do Node.js…');
    await download(base + 'SHASUMS256.txt', sums);
    const txt = await fsx.readText(sums);
    const re = new RegExp(`^([a-f0-9]{64})\\s+(node-v[\\d.]+-${plat}-${a}${ext.replace(/\./g, '\\.')})$`, 'm');
    const m = re.exec(txt);
    if (!m) throw E('NODE_NOT_FOUND', 'Não encontrei o Node.js para este computador no site oficial. Tente de novo mais tarde.');
    const [, hash, file] = m;
    const archive = P.join(p.tmp, file);
    say('Baixando o Node.js (cerca de 30 MB)…');
    await download(base + file, archive, (n) => say(`Baixando o Node.js… ${(n / 1048576).toFixed(0)} MB`));
    say('Conferindo se o arquivo chegou inteiro…');
    const got = await sha256File(archive);
    if (got !== hash) { await fsx.remove(archive).catch(() => {}); throw E('NODE_HASH', 'O arquivo baixado veio com defeito. Tente de novo.'); }
    say('Descompactando…');
    const ex = P.join(p.tmp, 'node-extract');
    await extract(archive, ex);
    const inner = P.join(ex, file.replace(/\.(zip|tar\.gz|tar\.xz)$/, ''));
    if (!(await fsx.exists(inner))) throw E('EXTRACT_FAILED', 'O Node.js não veio do jeito esperado. Tente de novo.');
    await fsx.remove(p.node, { recursive: true }).catch(() => {});
    await desk.api.fs.rename(inner, p.node);
    await fsx.remove(archive).catch(() => {});
    await fsx.remove(ex, { recursive: true }).catch(() => {});
    await fsx.remove(sums).catch(() => {});
    const bin = portableBin(p);
    const v = await nodeVersion(bin);
    if (!v) throw E('NODE_BROKEN', 'O Node.js foi instalado, mas não abriu. Às vezes o antivírus bloqueia: tente de novo ou fale com quem cuida dos computadores.');
    const npmCli = await findNpmCli(bin);
    return { path: bin, version: v.version, major: v.major, npmCli, source: 'portable' };
  }
  /** `node npm-cli.js install` inside ~/TaskREC/engine (never .cmd). Idempotent via .taskrec-deps. */
  async function installDeps(p, node, say) {
    const marker = P.join(p.engine, '.taskrec-deps');
    const want = depsKey();
    const have = (await fsx.readText(marker).catch(() => '')).trim();
    const pw = await fsx.exists(P.join(p.engine, 'node_modules', 'playwright-core', 'package.json'));
    if (have === want && pw) return false;
    if (!node.npmCli) throw E('NPM_MISSING', 'Não encontrei o instalador de pacotes (npm) junto com o Node.js. Tente de novo.');
    say('Instalando as peças… isso pode levar alguns minutos.');
    const t0 = Date.now();
    const tick = setInterval(() => say(`Instalando as peças… ${Math.round((Date.now() - t0) / 1000)} s`), 1000);
    let r;
    try {
      r = await runProc(node.path, [node.npmCli, 'install', '--prefix', p.engine, '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error'], { cwd: p.engine, timeout: 25 * 60000 });
    } finally { clearInterval(tick); }
    if (r.code !== 0) throw E('NPM_FAILED', 'A instalação das peças não terminou. Confira a internet e tente de novo.', { detail: (r.stderr || r.stdout || '').slice(-600) });
    await fsx.writeText(marker, want);
    return true;
  }
  const BROWSER_PATHS = {
    win32: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', '~\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'],
    darwin: ['/Applications/Microsoft Edge.app', '/Applications/Google Chrome.app', '~/Applications/Google Chrome.app'],
    linux: ['/opt/microsoft/msedge/msedge', '/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge', '/usr/bin/chromium'],
  };
  async function browserInstalled() {
    for (const b of BROWSER_PATHS[desk.platform] || BROWSER_PATHS.linux) if (await fsx.exists(b)) return true;
    return false;
  }

  const setup = (desk.setup = {});
  setup.check = async () => {
    await desk.ready;
    if (desk.demo) return { node: true, engine: true, playwright: true, bw: true, browser: true, ready: true, demo: true };
    const r = { node: false, engine: false, playwright: false, bw: false, browser: false, ready: false };
    try {
      const p = await paths();
      const node = await cachedNode();
      r.node = !!node;
      if (node) { r.nodePath = node.path; r.nodeVersion = node.version; r.nodeSource = node.source; }
      const ver = (await fsx.readText(P.join(p.engine, '.taskrec-version')).catch(() => '')).trim();
      r.engine = !!OPTS.enginePath || (ver === engineVersion() && (await fsx.exists(P.join(p.engine, 'engine.mjs'))));
      const nm = P.join(p.engine, 'node_modules');
      const depsOk = (await fsx.readText(P.join(p.engine, '.taskrec-deps')).catch(() => '')).trim() === depsKey();
      r.playwright = !!OPTS.skipInstall || (await fsx.exists(P.join(nm, 'playwright-core', 'package.json')));
      r.bw = await fsx.exists(P.join(nm, '@bitwarden', 'cli', 'package.json'));
      r.browser = real.info ? (real.info.browsers || []).length > 0 : await browserInstalled();
      r.ready = r.node && (OPTS.skipInstall ? true : depsOk && r.playwright);
    } catch (e) { r.error = desk.friendlyError(e); r.errorCode = errCode(e); }
    return r;
  };
  let wizardOpen = null;
  setup.open = (o = {}) => {
    if (wizardOpen) return wizardOpen;
    wizardOpen = openWizard(o).finally(() => { wizardOpen = null; });
    return wizardOpen;
  };
  setup.ensure = async () => {
    const st = await setup.check();
    if (st.ready) return true;
    return setup.open({ reason: 'engine' });
  };

  /* ----- the wizard "Preparando este computador" ----- */
  const WZ_STEPS = [
    { k: 'access', w: 5, t: 'Permissão para usar este computador', s: 'O Claude vai perguntar se o Task REC pode usar arquivos e programas. Clique em "Permitir".' },
    { k: 'node', w: 35, t: 'Programa que faz o Task REC funcionar (Node.js)', s: 'Gratuito e seguro. Fica só na pasta TaskREC, sem senha de administrador.' },
    { k: 'engine', w: 8, t: 'Arquivos do Task REC', s: 'Copiados para a pasta TaskREC, dentro da sua pasta pessoal.' },
    { k: 'deps', w: 42, t: 'Controle do navegador e cofre de senhas', s: 'Peças que deixam o Task REC usar o navegador e o Bitwarden.' },
    { k: 'test', w: 10, t: 'Teste final', s: 'Confere se o navegador (Microsoft Edge ou Google Chrome) abre direitinho.' },
  ];
  function openWizard() {
    return new Promise((resolve) => {
      let ok = false, running = false;
      const rows = {};
      const list = el('ol', { class: 'dk-wz-steps' });
      for (const [i, s] of WZ_STEPS.entries()) {
        const mark = el('span', { class: 'dk-wz-mark', text: String(i + 1) });
        const note = el('small', { class: 'dk-wz-note', text: s.s });
        const row = el('li', { class: 'dk-wz-step', dataset: { k: s.k, st: 'wait' } }, mark, el('div', { class: 'dk-wz-txt' }, el('b', { text: s.t }), note));
        rows[s.k] = { row, mark, note, base: s.s };
        list.append(row);
      }
      const bar = el('i');
      const now = el('div', { class: 'dk-wz-now', text: 'É só uma vez. Leva poucos minutos e não precisa de senha de administrador.' });
      const errBox = el('div', { class: 'dk-wz-err', hidden: true });
      const details = el('pre', { class: 'dk-wz-details', hidden: true });
      const body = el('div', { class: 'dk-wz' },
        el('p', { class: 'dk-wz-lead', text: 'Antes de gravar a primeira tarefa, o Task REC precisa preparar algumas coisas neste computador.' }),
        list, el('div', { class: 'progress dk-wz-bar' }, bar), now, errBox, details);
      const m = ui().modal({ title: 'Preparando este computador', body, width: 560, dismissable: false, onClose: () => resolve(ok) });
      m.el.classList.add('dk-wz-modal');
      const later = el('button', { class: 'btn btn-ghost', type: 'button', text: 'Agora não' });
      const go = el('button', { class: 'btn btn-primary', type: 'button', html: TR.html`${icon('download')}<span>Preparar este computador</span>` });
      const foot = el('div', { class: 'modal-foot' }, later, go);
      m.el.append(foot);
      later.addEventListener('click', () => { if (!running) m.close('dismiss'); });
      requestAnimationFrame(() => { try { go.focus({ preventScroll: true }); } catch { /* ignore */ } });

      const setStep = (k, st, note) => {
        const r = rows[k]; if (!r) return;
        r.row.dataset.st = st;
        r.mark.innerHTML = '';
        if (st === 'run') r.mark.append(el('span', { class: 'spinner' }));
        else if (st === 'ok') r.mark.innerHTML = String(icon('check'));
        else if (st === 'err') r.mark.innerHTML = String(icon('alert'));
        else r.mark.textContent = String(WZ_STEPS.findIndex((s) => s.k === k) + 1);
        r.note.textContent = note || r.base;
      };
      let doneW = 0;
      const total = WZ_STEPS.reduce((a, s) => a + s.w, 0);
      const setBar = (extra = 0) => { bar.style.width = Math.min(100, Math.round(((doneW + extra) / total) * 100)) + '%'; };
      const log = [];

      async function run() {
        if (running) return;
        running = true; errBox.hidden = true; details.hidden = true; doneW = 0; setBar();
        later.hidden = true; go.disabled = true;
        go.innerHTML = String(TR.html`<span class="spinner"></span><span>Preparando…</span>`);
        WZ_STEPS.forEach((s) => setStep(s.k, 'wait'));
        let cur = null;
        const step = async (k, fn) => {
          cur = k; setStep(k, 'run');
          const w = WZ_STEPS.find((s) => s.k === k).w;
          const say = (t) => { rows[k].note.textContent = t; now.textContent = t; };
          const note = await fn(say, (f) => setBar(w * Math.max(0, Math.min(1, f))));
          doneW += w; setBar();
          setStep(k, 'ok', note);
        };
        try {
          await desk.ready;
          if (desk.demo) {
            for (const s of WZ_STEPS) await step(s.k, async (say) => { say('Preparando (demonstração)…'); await sd(500 + s.w * 12); return 'Pronto.'; });
            throw { demoDone: true };
          }
          if (!desk.available) throw E('UNAVAILABLE', FRIENDLY.UNAVAILABLE);
          let p, node;
          await step('access', async () => {
            if (!(await desk.ensureAccess())) throw E('NO_ACCESS', 'Sem essa permissão o Task REC não consegue preparar o computador. Clique em "Tentar de novo" e escolha "Permitir".');
            p = await paths();
            for (const d of [p.root, p.engine, p.tmp, p.downloads]) await fsx.ensureDir(d);
            return 'Permissão liberada.';
          });
          await step('node', async (say) => {
            say('Procurando o Node.js neste computador…');
            node = await findNode({ deep: true });
            if (node) { LS.set(NODE_KEY, JSON.stringify(node)); return node.source === 'portable' ? `Já estava instalado (versão ${node.version}).` : `Este computador já tem o Node.js ${node.version}.`; }
            node = await installPortableNode(p, say);
            LS.set(NODE_KEY, JSON.stringify(node));
            return `Instalado (versão ${node.version}).`;
          });
          await step('engine', async (say) => {
            say('Copiando os arquivos…');
            await real.stop();
            const wrote = await writeEngineFiles(p);
            return wrote ? 'Arquivos copiados.' : 'Já estavam em dia.';
          });
          await step('deps', async (say) => {
            if (OPTS.skipInstall) return 'Usando as peças que já estão no computador.';
            await real.stop();
            const did = await installDeps(p, node, say);
            return did ? 'Instalado.' : 'Já estava instalado.';
          });
          await step('test', async (say) => {
            say('Ligando o motor e procurando o navegador…');
            await real.stop();
            const info = await real.startRaw();
            const b = (info && info.browsers) || [];
            if (!b.length) throw E('NO_BROWSER', 'Não encontrei o Microsoft Edge nem o Google Chrome neste computador. Instale um deles e clique em "Tentar de novo".');
            const name = b.includes('msedge') ? 'Microsoft Edge' : b.includes('chrome') ? 'Google Chrome' : 'navegador';
            return `Tudo certo com o ${name}.`;
          });
          ok = true;
          setBar(); bar.style.width = '100%';
          now.textContent = 'Tudo pronto! Este computador já pode gravar e executar tarefas.';
          now.classList.add('ok');
          go.disabled = false;
          go.innerHTML = String(TR.html`${icon('check')}<span>Concluir</span>`);
          go.onclick = () => m.close('action');
          try { TR.bus?.emit('desk:setup', { ready: true }); } catch { /* ignore */ }
        } catch (e0) {
          let e = e0;
          if (e && e.demoDone) {
            ok = true; bar.style.width = '100%';
            now.textContent = 'Tudo pronto! (No modo de demonstração nada é instalado de verdade.)'; now.classList.add('ok');
            go.disabled = false; go.innerHTML = String(TR.html`${icon('check')}<span>Concluir</span>`); go.onclick = () => m.close('action');
            return;
          }
          console.warn('[desk] setup', errCode(e), e?.message || e);
          if (cur) setStep(cur, 'err', desk.friendlyError(e));
          errBox.hidden = false;
          errBox.replaceChildren(el('b', { text: 'Não deu certo desta vez. ' }), el('span', { text: desk.friendlyError(e) }));
          log.push(`[${new Date().toISOString()}] ${cur || '-'} ${errCode(e) || ''} ${String(e?.detail || e?.message || e).slice(0, 800)}`);
          const more = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Ver detalhes técnicos' });
          more.addEventListener('click', () => { details.hidden = !details.hidden; details.textContent = log.concat(real.logTail().slice(-20)).join('\n'); });
          errBox.append(more);
          now.textContent = '';
          later.hidden = false; later.textContent = 'Fechar';
          go.disabled = false;
          go.innerHTML = String(TR.html`${icon('refresh')}<span>Tentar de novo</span>`);
        } finally { running = false; }
      }
      go.addEventListener('click', () => { if (!ok) run(); });
    });
  }

  /* ================================================================== engine client */
  const bus = (() => {
    const subs = new Map();
    return {
      on(evt, fn) { if (!subs.has(evt)) subs.set(evt, new Set()); subs.get(evt).add(fn); return () => subs.get(evt)?.delete(fn); },
      emit(evt, data) {
        for (const key of [evt, '*']) for (const fn of subs.get(key) || []) {
          try { key === '*' ? fn(evt, data) : fn(data); } catch (e) { console.error('[desk] listener', evt, e); }
        }
      },
    };
  })();
  const TIMEOUTS = { hello: 25000, 'browser.open': 120000, 'browser.close': 30000, 'page.goto': 90000, act: 90000, 'page.snapshot': 45000,
    'page.screenshot': 45000, 'pdf.render': 180000, 'page.pdf': 90000, 'run.start': 45000, 'rec.start': 45000, 'rec.stop': 45000,
    'vault.login': 180000, 'vault.unlock': 120000, 'vault.sync': 180000, 'vault.status': 60000 };
  const timeoutFor = (cmd) => TIMEOUTS[cmd] || (cmd.startsWith('vault.') ? 90000 : 30000);

  const real = {
    proc: null, alive: false, gen: 0, buf: '', seq: 0, pending: new Map(), starting: null, stopping: false,
    crashes: [], info: null, chain: Promise.resolve(), errTail: [],
    logTail() { return this.errTail.slice(); },
    async start() {
      if (this.alive && this.info) return this.info;
      if (this.starting) return this.starting;
      this.starting = (async () => {
        const ok = await setup.ensure();
        if (!ok) throw E('SETUP_NEEDED', FRIENDLY.SETUP_NEEDED);
        return this.startRaw();
      })().finally(() => { this.starting = null; });
      return this.starting;
    },
    startRaw() {
      if (this.alive && this.info) return Promise.resolve(this.info);
      if (!this.rawStarting) this.rawStarting = this.startRawOnce().finally(() => { this.rawStarting = null; });
      return this.rawStarting;
    },
    rawStarting: null,
    async startRawOnce() {
      const p = await paths();
      await writeEngineFiles(p);
      const node = await cachedNode();
      if (!node) throw E('SETUP_NEEDED', FRIENDLY.SETUP_NEEDED);
      const entry = OPTS.enginePath ? await fsx.resolve(OPTS.enginePath) : P.join(p.engine, 'engine.mjs');
      this.spawn(node.path, [entry], P.dirname(entry));
      try {
        this.info = await this.request('hello', {}, { timeout: timeoutFor('hello') });
      } catch (e) {
        this.kill();
        throw errCode(e) === 'ENGINE_STOPPED' ? E('ENGINE_START', 'O motor do Task REC não ligou. Abra "Preparando este computador" de novo.', { detail: this.errTail.slice(-5).join('\n') }) : e;
      }
      try { TR.bus?.emit('engine:status', { running: true, info: this.info }); } catch { /* ignore */ }
      bus.emit('status', { running: true, info: this.info });
      return this.info;
    },
    spawn(bin, args, cwd) {
      const gen = ++this.gen;
      this.buf = ''; this.alive = true; this.stopping = false; this.chain = Promise.resolve();
      const cp = desk.api.childProcess.spawn(bin, args, { cwd });
      this.proc = cp;
      let ended = false;
      const end = (code, signal, err) => { if (ended || gen !== this.gen) return; ended = true; this.onExit(code, signal, err); };
      cp.stdout.on('data', (c) => { if (gen === this.gen) this.onData(c); });
      cp.stderr.on('data', (c) => { if (gen === this.gen) this.onErr(c); });
      cp.on('error', (e) => end(null, null, e));
      cp.on('exit', (code, signal) => end(code, signal));
      cp.on('close', (code, signal) => end(code, signal));
    },
    decoder: null,
    onData(chunk) {
      if (typeof chunk !== 'string') { this.decoder = this.decoder || new TextDecoder(); chunk = this.decoder.decode(chunk, { stream: true }); }
      const parts = (this.buf + chunk).split('\n');
      this.buf = parts.pop();
      if (this.buf.length > 64 * 1048576) { console.warn('[desk] engine line too long, dropped'); this.buf = ''; }
      for (const raw of parts) {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (line.trim()) this.onLine(line);
      }
    },
    onLine(line) {
      let msg;
      try { msg = JSON.parse(line); } catch { this.pushErr('[stdout] ' + line.slice(0, 200)); return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(p.t);
        p.off?.();
        if (msg.ok === false) {
          const er = msg.error || {};
          p.reject(E(er.code || 'ENGINE_ERROR', er.message || 'O motor do Task REC não conseguiu fazer isso.', { ...er, cmd: p.cmd }));
        } else p.resolve(msg.result);
        return;
      }
      if (msg.event) bus.emit(msg.event, msg.data || {});
    },
    pushErr(line) {
      this.errTail.push(String(line).slice(0, 500));
      if (this.errTail.length > 300) this.errTail.splice(0, this.errTail.length - 300);
    },
    errBuf: '',
    onErr(chunk) {
      const parts = (this.errBuf + String(chunk)).split('\n');
      this.errBuf = parts.pop().slice(-4000);
      for (const l of parts) if (l.trim()) { this.pushErr(l); dbg('engine', l); }
    },
    onExit(code, signal, err) {
      const wasUp = !!this.info;
      const unexpected = !this.stopping;
      this.alive = false; this.proc = null; this.info = null;
      for (const [, p] of this.pending) {
        clearTimeout(p.t); p.off?.();
        p.reject(E('ENGINE_STOPPED', FRIENDLY.ENGINE_STOPPED, { cmd: p.cmd }));
      }
      this.pending.clear();
      if (err) this.pushErr('[spawn] ' + (err.message || err));
      try { TR.bus?.emit('engine:status', { running: false }); } catch { /* ignore */ }
      bus.emit('status', { running: false });
      bus.emit('exit', { code, signal, unexpected });
      this.stopping = false;
      if (unexpected && wasUp && !this.unloading) {
        const now = Date.now();
        this.crashes = this.crashes.filter((t) => now - t < 60000);
        this.crashes.push(now);
        console.warn('[desk] engine stopped unexpectedly', code, signal);
        if (this.crashes.length <= 3) {
          setTimeout(() => {
            if (this.alive || this.starting || this.unloading) return;
            this.startRaw().then(() => bus.emit('restart', { count: this.crashes.length })).catch((e) => console.warn('[desk] engine restart', e?.message || e));
          }, 700 * this.crashes.length);
        }
      }
    },
    request(cmd, args, o = {}) {
      if (!this.alive || !this.proc || this.stopping) return Promise.reject(E('ENGINE_STOPPED', FRIENDLY.ENGINE_STOPPED));
      const id = 'r' + (++this.seq);
      const timeout = o.timeout == null ? timeoutFor(cmd) : o.timeout;
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject, cmd, t: null, off: null };
        if (timeout > 0) entry.t = setTimeout(() => { this.pending.delete(id); entry.off?.(); reject(E('TIMEOUT', 'O motor do Task REC demorou demais para responder.', { cmd })); }, timeout);
        if (o.signal) {
          if (o.signal.aborted) { reject(E('cancelled', 'Parado.')); return; }
          const onAbort = () => { this.pending.delete(id); clearTimeout(entry.t); reject(E('cancelled', 'Parado.')); };
          o.signal.addEventListener('abort', onAbort, { once: true });
          entry.off = () => o.signal.removeEventListener('abort', onAbort);
        }
        this.pending.set(id, entry);
        const line = JSON.stringify({ id, cmd, args: args || {} }) + '\n';
        const proc = this.proc;
        this.chain = this.chain.then(() => proc.stdin.write(line)).catch((e) => {
          if (this.pending.has(id)) { this.pending.delete(id); clearTimeout(entry.t); entry.off?.(); reject(E('ENGINE_STOPPED', FRIENDLY.ENGINE_STOPPED, { detail: String(e?.message || e) })); }
        });
      });
    },
    kill() {
      const cp = this.proc;
      if (!cp) return;
      this.stopping = true;
      try { cp.kill('SIGTERM')?.catch?.(() => {}); } catch { /* ignore */ }
    },
    async stop({ now = false } = {}) {
      const cp = this.proc;
      if (!cp || !this.alive) return;
      this.stopping = true;
      const gen = this.gen;
      if (now) { try { cp.stdin.end()?.catch?.(() => {}); } catch { /* ignore */ } this.kill(); return; }
      this.chain = this.chain.then(() => cp.stdin.end()).catch(() => {}); // after the writes already queued
      const t0 = Date.now();
      while (this.alive && this.gen === gen && Date.now() - t0 < 2000) await sleep(100);
      if (this.alive && this.gen === gen) { this.kill(); const t1 = Date.now(); while (this.alive && this.gen === gen && Date.now() - t1 < 2000) await sleep(100); }
      if (this.alive && this.gen === gen) { try { cp.kill('SIGKILL')?.catch?.(() => {}); } catch { /* ignore */ } this.onExit(null, 'SIGKILL'); }
    },
  };

  desk.engine = {
    async call(cmd, args = {}, o = {}) {
      await desk.ready;
      if (desk.demo) return sim.call(cmd, args, o);
      if (!desk.available) throw E('UNAVAILABLE', FRIENDLY.UNAVAILABLE);
      if (!real.alive || !real.info) await real.start();
      return real.request(cmd, args, o);
    },
    on(evt, cb) { return bus.on(evt, cb); },
    async start() { await desk.ready; return desk.demo ? sim.call('hello', {}) : real.start(); },
    async stop() { await desk.ready; if (!desk.demo) return real.stop(); },
    get running() { return desk.demo ? true : real.alive; },
    get info() { return desk.demo ? sim.hello() : real.info; },
    logTail: () => real.logTail(),
    /** Internal: line parser exposed for tests. */
    _feed: (chunk) => real.onData(chunk),
  };
  window.addEventListener('pagehide', () => { real.unloading = true; real.stop({ now: true }); });

  /* ================================================================== demo simulator */
  const W = 1280, H = 800;
  const C = { blue: '#17324f', nav: '#234a75', bg: '#f6f7f9', ink: '#1d2430', muted: '#5b6676', line: '#d3d9e2', green: '#1f7a46', red: '#E5121B' };
  const FONT = (w, s) => `${w} ${s}px "Segoe UI", Inter, system-ui, Arial, sans-serif`;
  const SITE = 'https://portal.prefeitura.exemplo.gov.br';
  const FINALIDADES = ['Comprovação junto a terceiros', 'Licitação', 'Financiamento bancário'];
  const sd = (ms) => sleep(ms * SPEED);
  const today = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };
  const plus90 = () => { const d = new Date(Date.now() + 90 * 864e5); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };

  function demoPdf(lines) {
    const enc = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
    const content = ['BT', '/F1 20 Tf', '60 770 Td', `(${enc(lines[0] || 'Task REC')}) Tj`, '/F1 12 Tf']
      .concat(lines.slice(1).flatMap((l) => ['0 -26 Td', `(${enc(l)}) Tj`])).concat(['ET']).join('\n');
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
    let pdf = '%PDF-1.4\n';
    const offs = [];
    objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new TextEncoder().encode(pdf);
  }
  const subst = (s, vars) => String(s ?? '').replace(/\{\{\s*([\p{L}\p{N}_.-]+)\s*\}\}/gu, (m, k) => {
    const d = new Date(); const p2 = (n) => String(n).padStart(2, '0');
    const builtin = { data: `${p2(d.getDate())}-${p2(d.getMonth() + 1)}-${d.getFullYear()}`, dataBR: today(), hoje: today(), mes: p2(d.getMonth() + 1), ano: String(d.getFullYear()), mesAno: `${p2(d.getMonth() + 1)}-${d.getFullYear()}` };
    const v = vars && Object.keys(vars).find((x) => x.toLowerCase() === k.toLowerCase());
    return v != null ? String(vars[v]) : builtin[k] != null ? builtin[k] : m;
  });

  class SimSession {
    constructor(id, o = {}) {
      this.id = id;
      this.vw = o.viewport?.width || W; this.vh = o.viewport?.height || H;
      this.canvas = document.createElement('canvas'); this.canvas.width = this.vw; this.canvas.height = this.vh;
      this.ctx = this.canvas.getContext('2d');
      this.page = 'blank'; this.url = 'about:blank'; this.title = '';
      this.f = { cnpj: '', fin: 0, cap: 0 }; // cap: 0 not ticked, 1 checking, 2 ok
      this.focus = null; this.error = ''; this.els = []; this.refs = new Map();
      this.cursor = null; this.ripple = null; this.highlight = false;
      this.rec = null; this.viewing = false; this.last = 0; this.timer = null; this.caret = true;
      this.downloadsDir = o.downloadsDir || null; this.run = null; this.closed = false;
      this.blink = setInterval(() => { if (this.focus && this.viewing) { this.caret = !this.caret; this.paint(); } }, 600);
    }
    get offY() { return this.rec ? 40 : 0; }
    title_() { return { blank: '', home: 'Portal do Contribuinte — Prefeitura Exemplo', cnd: 'Certidão Negativa — Prefeitura Exemplo', ok: 'Certidão emitida — Prefeitura Exemplo', soon: 'Prefeitura Exemplo' }[this.page] || 'Prefeitura Exemplo'; }
    go(page, url) {
      if (page === 'cnd' && this.page !== 'cnd') this.f = { cnpj: '', fin: 0, cap: 0 }; // a fresh form, like a real page load
      this.page = page; this.url = url || this.url; this.title = this.title_(); this.focus = null; this.error = '';
      if (page === 'cnd' && url && !/negativa/.test(url)) this.url = SITE + '/certidoes/negativa';
      bus.emit('page.changed', { sessionId: this.id, url: this.url, title: this.title });
      this.paint();
    }
    navigate(url) {
      const u = String(url || '').trim();
      if (!u || /^about:blank$/i.test(u)) return this.go('blank', 'about:blank');
      const low = u.toLowerCase();
      if (/certid|negativa|cnd/.test(low)) return this.go('cnd', SITE + '/certidoes/negativa');
      return this.go('home', /^https?:\/\//i.test(u) ? u : 'https://' + u.replace(/^\/+/, ''));
    }
    /* ---------- layout: elements in logical 1280×800 coordinates ---------- */
    layout() {
      const els = [];
      const add = (o) => { els.push(o); return o; };
      if (this.page !== 'blank') {
        const tabs = [['Início', 40, 100, 'home'], ['Serviços', 140, 120, 'soon'], ['Certidões', 260, 130, 'cnd'], ['Tributos', 390, 115, 'soon'], ['Ajuda', 505, 95, 'soon']];
        for (const [name, x, w, to] of tabs) add({ id: 'nav-' + to + '-' + name, role: 'link', tag: 'a', name, x, y: 96, w, h: 50, kind: 'nav', to, active: (to === this.page) || (to === 'cnd' && this.page === 'ok') });
        add({ id: 'entrar', role: 'link', tag: 'a', name: 'Entrar', x: 1150, y: 30, w: 90, h: 34, kind: 'nav', to: 'soon' });
      }
      if (this.page === 'home') {
        const cards = [['Certidão negativa de débitos', 'Emita na hora a certidão municipal do seu CNPJ ou CPF.', 'cnd'], ['Segunda via do IPTU', 'Imprima o boleto do IPTU deste ano.', 'soon'], ['Nota fiscal de serviço', 'Emita e consulte notas fiscais de serviço (NFS-e).', 'soon']];
        cards.forEach(([t, d, to], i) => {
          const x = 60 + i * 400;
          add({ id: 'card-' + i, role: 'button', tag: 'button', name: 'Acessar ' + t, label: t, x: x + 24, y: 382, w: 120, h: 40, kind: 'go', to, card: { x, y: 262, w: 370, h: 180, t, d } });
        });
      } else if (this.page === 'cnd') {
        add({ id: 'cnpj', role: 'textbox', tag: 'input', type: 'text', name: 'CNPJ do contribuinte', label: 'CNPJ do contribuinte', placeholder: '00.000.000/0000-00', x: 60, y: 252, w: 440, h: 48, kind: 'input' });
        add({ id: 'fin', role: 'combobox', tag: 'select', name: 'Finalidade', label: 'Finalidade', x: 60, y: 344, w: 440, h: 48, kind: 'select' });
        add({ id: 'captcha', role: 'checkbox', tag: 'input', type: 'checkbox', name: 'Não sou um robô', label: 'Não sou um robô', x: 60, y: 420, w: 360, h: 76, kind: 'captcha' });
        add({ id: 'emitir', role: 'button', tag: 'button', name: 'Emitir certidão', x: 60, y: 524, w: 200, h: 52, kind: 'submit' });
        add({ id: 'voltar', role: 'link', tag: 'a', name: 'Voltar ao início', x: 290, y: 538, w: 150, h: 24, kind: 'nav', to: 'home' });
      } else if (this.page === 'ok') {
        add({ id: 'baixar', role: 'button', tag: 'button', name: 'Baixar PDF', x: 60, y: 344, w: 170, h: 50, kind: 'download' });
        add({ id: 'nova', role: 'button', tag: 'button', name: 'Nova consulta', x: 246, y: 344, w: 170, h: 50, kind: 'nav', to: 'cnd', reset: true });
      } else if (this.page === 'soon') {
        add({ id: 'inicio', role: 'button', tag: 'button', name: 'Voltar ao início', x: 60, y: 300, w: 200, h: 48, kind: 'nav', to: 'home' });
      }
      if (this.rec) {
        add({ id: 'rec-auto', role: 'button', tag: 'button', name: 'Fazer sozinho (demonstração)', x: 800, y: 6, w: 262, h: 28, kind: 'rec-auto', bar: true });
        add({ id: 'rec-done', role: 'button', tag: 'button', name: 'Concluir gravação', x: 1076, y: 6, w: 190, h: 28, kind: 'rec-done', bar: true });
      }
      this.els = els;
      return els;
    }
    elAt(lx, ly) {
      const els = this.layout();
      for (const e of els.filter((x) => x.bar).concat(els.filter((x) => !x.bar))) {
        const y = e.bar ? e.y : e.y + this.offY;
        if (lx >= e.x && lx <= e.x + e.w && ly >= y && ly <= y + e.h) return e;
      }
      return null;
    }
    byId(id) { return this.layout().find((e) => e.id === id || (id === 'nav-cert' && e.id === 'nav-cnd-Certidões')); }
    /** Element box in viewport px. */
    box(e) { const sx = this.vw / W, sy = this.vh / H; return { x: Math.round(e.x * sx), y: Math.round((e.y + (e.bar ? 0 : this.offY)) * sy), w: Math.round(e.w * sx), h: Math.round(e.h * sy), vw: this.vw, vh: this.vh }; }
    /* ---------- drawing ---------- */
    paint() {
      if (this.closed) return;
      const now = Date.now();
      if (this.timer) return;
      const wait = Math.max(0, this.last + 125 - now);
      this.timer = setTimeout(() => { this.timer = null; this.last = Date.now(); this.draw(); if (this.viewing) this.emitFrame(); }, wait);
    }
    emitFrame() {
      const jpeg = this.canvas.toDataURL('image/jpeg', 0.76).slice('data:image/jpeg;base64,'.length);
      bus.emit('frame', { sessionId: this.id, jpeg, width: this.vw, height: this.vh, url: this.url, title: this.title });
    }
    shot() { this.draw(); return { mime: 'image/jpeg', data: this.canvas.toDataURL('image/jpeg', 0.8).slice(23), width: this.vw, height: this.vh }; }
    draw() {
      const c = this.ctx;
      c.setTransform(this.vw / W, 0, 0, this.vh / H, 0, 0);
      c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H);
      const rr = (x, y, w, h, r) => { c.beginPath(); c.roundRect ? c.roundRect(x, y, w, h, r) : c.rect(x, y, w, h); };
      const txt = (s, x, y, f, col, al = 'left') => { c.font = f; c.fillStyle = col; c.textAlign = al; c.textBaseline = 'middle'; c.fillText(s, x, y); };
      const els = this.layout();
      c.save();
      c.translate(0, this.offY);
      if (this.page === 'blank') {
        txt('Página em branco', W / 2, H / 2 - 20, FONT(400, 18), '#9aa3ae', 'center');
      } else {
        c.fillStyle = C.blue; c.fillRect(0, 0, W, 96);
        c.fillStyle = '#fff'; c.beginPath(); c.arc(62, 48, 24, 0, Math.PI * 2); c.fill();
        c.fillStyle = C.blue; c.beginPath(); c.moveTo(50, 50); c.lineTo(62, 38); c.lineTo(74, 50); c.lineTo(74, 60); c.lineTo(50, 60); c.closePath(); c.fill();
        txt('Prefeitura Exemplo', 100, 38, FONT(700, 22), '#fff');
        txt('Portal do Contribuinte', 100, 64, FONT(400, 15), '#c9d6e6');
        txt('Acessibilidade', 1100, 47, FONT(400, 14), '#c9d6e6', 'right');
        c.fillStyle = C.nav; c.fillRect(0, 96, W, 50);
        c.fillStyle = C.bg; c.fillRect(0, 146, W, H - 146);
        for (const e of els.filter((x) => x.kind === 'nav' && x.y === 96)) {
          if (e.active) { c.fillStyle = C.bg; rr(e.x, e.y + 6, e.w, e.h - 6, [8, 8, 0, 0]); c.fill(); }
          txt(e.name, e.x + e.w / 2, e.y + 26, FONT(e.active ? 600 : 500, 16), e.active ? C.blue : '#e3ebf5', 'center');
        }
        const ent = els.find((x) => x.id === 'entrar');
        if (ent) { c.strokeStyle = '#8fb0d6'; c.lineWidth = 1.2; rr(ent.x, ent.y, ent.w, ent.h, 8); c.stroke(); txt('Entrar', ent.x + ent.w / 2, ent.y + ent.h / 2, FONT(600, 14), '#fff', 'center'); }
        if (this.page === 'home') {
          txt('Bem-vindo ao Portal do Contribuinte', 60, 196, FONT(700, 28), C.blue);
          txt('Escolha um serviço abaixo.', 60, 232, FONT(400, 16), C.muted);
          for (const e of els.filter((x) => x.card)) {
            const k = e.card;
            c.fillStyle = '#fff'; rr(k.x, k.y, k.w, k.h, 12); c.fill(); c.strokeStyle = C.line; c.lineWidth = 1; c.stroke();
            txt(k.t, k.x + 24, k.y + 36, FONT(700, 18), C.blue);
            txt(k.d, k.x + 24, k.y + 70, FONT(400, 14), C.muted);
            c.fillStyle = C.blue; rr(e.x, e.y, e.w, e.h, 8); c.fill();
            txt('Acessar  →', e.x + e.w / 2, e.y + e.h / 2, FONT(600, 14), '#fff', 'center');
          }
          txt('Prefeitura Exemplo · site de demonstração do Task REC', 60, 760, FONT(400, 13), '#9aa3ae');
        } else if (this.page === 'cnd') {
          txt('Certidão Negativa de Débitos Municipais', 60, 196, FONT(700, 26), C.blue);
          c.fillStyle = '#fff'; rr(800, 176, 420, 96, 10); c.fill(); c.strokeStyle = C.line; c.stroke();
          txt('A certidão é emitida na hora quando não há', 822, 208, FONT(400, 15), C.ink);
          txt('pendências. Validade de 90 dias.', 822, 236, FONT(400, 15), C.ink);
          const inp = els.find((x) => x.id === 'cnpj');
          txt(inp.label, inp.x, inp.y - 18, FONT(500, 15), C.ink);
          c.fillStyle = '#fff'; rr(inp.x, inp.y, inp.w, inp.h, 8); c.fill();
          c.strokeStyle = this.focus === 'cnpj' ? '#2f6fb3' : '#b9c3cf'; c.lineWidth = this.focus === 'cnpj' ? 2 : 1.2; c.stroke();
          if (this.f.cnpj) txt(this.f.cnpj, inp.x + 16, inp.y + 25, FONT(400, 17), C.ink);
          else txt(inp.placeholder, inp.x + 16, inp.y + 25, FONT(400, 17), '#9aa3ae');
          if (this.focus === 'cnpj' && this.caret) { c.font = FONT(400, 17); const tw = this.f.cnpj ? c.measureText(this.f.cnpj).width : 0; c.fillStyle = C.ink; c.fillRect(inp.x + 17 + tw, inp.y + 13, 1.6, 24); }
          const sel = els.find((x) => x.id === 'fin');
          txt(sel.label, sel.x, sel.y - 18, FONT(500, 15), C.ink);
          c.fillStyle = '#fff'; rr(sel.x, sel.y, sel.w, sel.h, 8); c.fill(); c.strokeStyle = '#b9c3cf'; c.lineWidth = 1.2; c.stroke();
          txt(FINALIDADES[this.f.fin], sel.x + 16, sel.y + 25, FONT(400, 17), C.ink);
          c.strokeStyle = C.muted; c.lineWidth = 2; c.beginPath(); c.moveTo(sel.x + sel.w - 30, sel.y + 20); c.lineTo(sel.x + sel.w - 23, sel.y + 28); c.lineTo(sel.x + sel.w - 16, sel.y + 20); c.stroke();
          const cap = els.find((x) => x.id === 'captcha');
          c.fillStyle = '#f9f9f9'; rr(cap.x, cap.y, cap.w, cap.h, 6); c.fill(); c.strokeStyle = '#d3d3d3'; c.lineWidth = 1; c.stroke();
          const bx = cap.x + 22, by = cap.y + 24;
          if (this.f.cap === 2) {
            c.strokeStyle = '#1f9d55'; c.lineWidth = 4; c.beginPath(); c.moveTo(bx + 3, by + 15); c.lineTo(bx + 11, by + 24); c.lineTo(bx + 28, by + 4); c.stroke();
          } else if (this.f.cap === 1) {
            c.strokeStyle = '#4a90e2'; c.lineWidth = 3; c.beginPath(); c.arc(bx + 14, by + 14, 11, (Date.now() / 150) % (Math.PI * 2), ((Date.now() / 150) % (Math.PI * 2)) + 4.2); c.stroke();
          } else {
            c.fillStyle = '#fff'; rr(bx, by, 28, 28, 3); c.fill(); c.strokeStyle = '#c1c1c1'; c.lineWidth = 2; c.stroke();
          }
          txt('Não sou um robô', cap.x + 68, cap.y + 38, FONT(400, 16), '#222');
          txt('verificação', cap.x + cap.w - 50, cap.y + 30, FONT(400, 11), '#777', 'center');
          txt('de segurança', cap.x + cap.w - 50, cap.y + 46, FONT(400, 11), '#777', 'center');
          if (this.highlight) {
            c.strokeStyle = C.red; c.lineWidth = 4; rr(cap.x - 8, cap.y - 8, cap.w + 16, cap.h + 16, 10); c.stroke();
            c.fillStyle = C.red; rr(cap.x + cap.w + 26, cap.y + 16, 236, 44, 10); c.fill();
            txt('✋  Sua vez: clique aqui', cap.x + cap.w + 144, cap.y + 38, FONT(700, 17), '#fff', 'center');
          }
          const b = els.find((x) => x.id === 'emitir');
          c.fillStyle = C.green; rr(b.x, b.y, b.w, b.h, 8); c.fill();
          txt('Emitir certidão', b.x + b.w / 2, b.y + b.h / 2, FONT(600, 17), '#fff', 'center');
          const v = els.find((x) => x.id === 'voltar');
          txt('Voltar ao início', v.x, v.y + 12, FONT(500, 15), '#2f6fb3');
          if (this.error) txt(this.error, 60, 600, FONT(500, 15), '#c0262d');
        } else if (this.page === 'ok') {
          c.fillStyle = '#fff'; rr(60, 176, 760, 130, 12); c.fill(); c.strokeStyle = '#cfe3d6'; c.lineWidth = 1.2; c.stroke();
          c.fillStyle = C.green; c.beginPath(); c.arc(126, 241, 34, 0, Math.PI * 2); c.fill();
          c.strokeStyle = '#fff'; c.lineWidth = 5; c.beginPath(); c.moveTo(110, 242); c.lineTo(122, 254); c.lineTo(143, 230); c.stroke();
          txt('Certidão emitida', 186, 224, FONT(700, 22), C.blue);
          txt(`CNPJ ${this.f.cnpj || '12.345.678/0001-90'} · Situação: negativa · válida até ${plus90()}`, 186, 260, FONT(400, 15), C.muted);
          const b1 = els.find((x) => x.id === 'baixar'), b2 = els.find((x) => x.id === 'nova');
          c.fillStyle = C.blue; rr(b1.x, b1.y, b1.w, b1.h, 8); c.fill(); txt('Baixar PDF', b1.x + b1.w / 2, b1.y + b1.h / 2, FONT(600, 16), '#fff', 'center');
          c.fillStyle = '#fff'; rr(b2.x, b2.y, b2.w, b2.h, 8); c.fill(); c.strokeStyle = '#b9c3cf'; c.stroke(); txt('Nova consulta', b2.x + b2.w / 2, b2.y + b2.h / 2, FONT(600, 16), C.blue, 'center');
        } else if (this.page === 'soon') {
          txt('Este serviço não faz parte da demonstração', 60, 196, FONT(700, 26), C.blue);
          txt('Use o menu Certidões para ver o exemplo completo.', 60, 240, FONT(400, 16), C.muted);
          const b = els.find((x) => x.id === 'inicio');
          c.fillStyle = C.blue; rr(b.x, b.y, b.w, b.h, 8); c.fill(); txt('Voltar ao início', b.x + b.w / 2, b.y + b.h / 2, FONT(600, 16), '#fff', 'center');
        }
      }
      c.restore();
      if (this.rec) {
        c.fillStyle = C.red; c.fillRect(0, 0, W, 40);
        c.fillStyle = '#fff'; c.beginPath(); c.arc(24, 20, 7, 0, Math.PI * 2); c.fill();
        txt('Gravando — faça a tarefa normalmente', 42, 21, FONT(600, 15), '#fff');
        const a = els.find((x) => x.id === 'rec-auto'), d = els.find((x) => x.id === 'rec-done');
        c.fillStyle = 'rgba(255,255,255,.18)'; rr(a.x, a.y, a.w, a.h, 14); c.fill();
        txt('▶  Fazer sozinho (demonstração)', a.x + a.w / 2, a.y + 14, FONT(600, 13), '#fff', 'center');
        c.fillStyle = '#fff'; rr(d.x, d.y, d.w, d.h, 14); c.fill();
        txt('■  Concluir gravação', d.x + d.w / 2, d.y + 14, FONT(700, 13), C.red, 'center');
      }
      if (this.ripple) {
        const t = (Date.now() - this.ripple.t) / 450;
        if (t >= 1) this.ripple = null;
        else { c.strokeStyle = `rgba(229,18,27,${1 - t})`; c.lineWidth = 3; c.beginPath(); c.arc(this.ripple.x, this.ripple.y, 8 + 22 * t, 0, Math.PI * 2); c.stroke(); setTimeout(() => this.paint(), 60); }
      }
      if (this.cursor) {
        const { x, y } = this.cursor;
        c.fillStyle = '#fff'; c.strokeStyle = '#111'; c.lineWidth = 1.4;
        c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + 22); c.lineTo(x + 6, y + 17); c.lineTo(x + 10, y + 26); c.lineTo(x + 14, y + 24); c.lineTo(x + 10, y + 15); c.lineTo(x + 17, y + 15); c.closePath(); c.fill(); c.stroke();
      }
      if (this.f.cap === 1) setTimeout(() => this.paint(), 120);
    }
    /* ---------- interaction (shared by the person, autoplay and runs) ---------- */
    pointAt(e) { const y = e.bar ? e.y : e.y + this.offY; return { x: e.x + Math.min(e.w / 2, 60), y: y + e.h / 2 }; }
    async moveTo(e, animate) {
      if (!animate && this.cursor && this.elAt(this.cursor.x, this.cursor.y)?.id === e.id) return; // a person clicked right there
      const to = this.pointAt(e);
      if (animate && this.cursor) {
        const from = { ...this.cursor };
        for (let i = 1; i <= 6; i++) { this.cursor = { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 }; this.paint(); await sd(40); }
      }
      this.cursor = to;
    }
    /** Clicks an element; returns a recordable step description or null. */
    async clickEl(e, { animate = false, source = 'person' } = {}) {
      if (!e) return null;
      await this.moveTo(e, animate);
      this.ripple = { ...this.cursor, t: Date.now() };
      this.paint();
      const box = this.box(e);
      const target = { role: e.role, name: e.name, label: e.label || null, placeholder: e.placeholder || null, text: e.tag === 'input' ? null : e.name, css: null, nth: 0, frame: null };
      if (e.kind === 'rec-done') { this.finishRec('bar'); return null; }
      if (e.kind === 'rec-auto') { this.autoplay(); return null; }
      if (e.kind === 'nav' || e.kind === 'go') {
        if (e.reset) { this.f = { cnpj: '', fin: 0, cap: 0 }; }
        const url = e.to === 'home' ? SITE + '/' : e.to === 'cnd' ? SITE + '/certidoes/negativa' : SITE + '/servicos';
        this.go(e.to, url);
        return { action: 'click', target, box, desc: `Clique em “${e.label && e.kind === 'go' ? e.label : e.name}”` };
      }
      if (e.kind === 'input') { this.focus = e.id; this.caret = true; this.paint(); return null; }
      if (e.kind === 'select') {
        this.f.fin = (this.f.fin + 1) % FINALIDADES.length; this.focus = null; this.paint();
        return { action: 'select', target, box, value: FINALIDADES[this.f.fin], desc: `Escolha “${FINALIDADES[this.f.fin]}” em “Finalidade”` };
      }
      if (e.kind === 'captcha') {
        if (this.f.cap === 0) {
          this.f.cap = 1; this.paint();
          setTimeout(() => { this.f.cap = 2; this.highlight = false; this.paint(); bus.emit('sim.captcha', { sessionId: this.id, solved: true }); }, 700 * SPEED);
        }
        return { action: 'human', target, box, human: { kind: 'captcha', message: 'Resolva a verificação “Não sou um robô”.' }, desc: 'Resolva a verificação “Não sou um robô” (você faz)' };
      }
      if (e.kind === 'submit') {
        this.focus = null;
        if (!this.f.cnpj.trim()) { this.error = 'Digite o CNPJ do contribuinte.'; this.paint(); }
        else if (this.f.cap !== 2) { this.error = 'Marque a verificação “Não sou um robô”.'; this.paint(); }
        else this.go('ok', SITE + '/certidoes/negativa/emitida');
        return { action: 'click', target, box, desc: 'Clique em “Emitir certidão”' };
      }
      if (e.kind === 'download') {
        const out = await this.download();
        return { action: 'download', target, box, desc: 'Clique em “Baixar PDF” para baixar a certidão', out };
      }
      return null;
    }
    async download(fileName) {
      const home = seedDemoFs();
      const dir = await fsx.resolve(this.run?.downloadsDir || this.downloadsDir || P.join(home, 'Downloads'));
      memfs.mkdirp(dir);
      let name = P.safeName(fileName || `Certidão negativa ${String(this.f.cnpj || 'demonstração').replace(/\D/g, '') || 'demonstracao'}.pdf`);
      if (!/\.pdf$/i.test(name)) name += '.pdf';
      const path = await fsx.uniquePath(dir, name);
      await memfs.writeFile(path, demoPdf(['Prefeitura Exemplo', 'Certidao Negativa de Debitos Municipais', `CNPJ: ${this.f.cnpj || '12.345.678/0001-90'}`, `Emitida em ${today()} - valida ate ${plus90()}`, '', 'DOCUMENTO DE DEMONSTRACAO DO TASK REC - SEM VALOR LEGAL']));
      const out = { path, name: P.basename(path), suggested: name };
      bus.emit('download', { sessionId: this.id, ...out });
      return out;
    }
    typeText(text) {
      if (this.focus !== 'cnpj') return false;
      this.f.cnpj = (this.f.cnpj + text).slice(0, 24); this.error = ''; this.caret = true; this.paint();
      return true;
    }
    key(k) {
      const key = String(k || '');
      if (this.focus === 'cnpj') {
        if (/^(Backspace)$/.test(key)) { this.f.cnpj = this.f.cnpj.slice(0, -1); this.paint(); return null; }
        if (/(Control|Meta)\+a$/i.test(key)) return null;
        if (key === 'Tab') { this.focus = null; this.paint(); return null; }
      }
      if (key === 'Enter' && this.page === 'cnd') return this.clickEl(this.byId('emitir'));
      return null;
    }
    /* ---------- recording ---------- */
    recStep(o) {
      if (!this.rec || !o) return;
      const step = { id: TR.uid ? TR.uid('s') : 's' + Date.now(), action: o.action, target: o.target || null, value: o.value ?? null, secret: null, desc: o.desc || '', url: this.url, box: o.box || null, optional: false, human: o.human || null, shot: this.shot(), at: Date.now() };
      if (o.out) step.file = { name: o.out.name };
      this.rec.steps.push(step);
      bus.emit('rec.step', { sessionId: this.id, step, index: this.rec.steps.length - 1, count: this.rec.steps.length });
    }
    recType(text) {
      if (!this.rec) return;
      const e = this.byId('cnpj');
      const last = this.rec.steps[this.rec.steps.length - 1];
      if (last && last.action === 'fill' && last.target?.name === e.name) {
        last.value = this.f.cnpj; last.desc = `Preencha “${e.label}” com “${this.f.cnpj}”`; last.shot = this.shot();
        bus.emit('rec.step', { sessionId: this.id, step: last, index: this.rec.steps.length - 1, count: this.rec.steps.length, updated: true });
        return;
      }
      this.recStep({ action: 'fill', target: { role: e.role, name: e.name, label: e.label, placeholder: e.placeholder, text: null, css: null, nth: 0, frame: null }, box: this.box(e), value: this.f.cnpj, desc: `Preencha “${e.label}” com “${this.f.cnpj}”` });
      void text;
    }
    finishRec(reason) {
      if (!this.rec) return [];
      const steps = this.rec.steps;
      this.rec = null; this.paint();
      if (reason !== 'stop') bus.emit('rec.done', { sessionId: this.id, steps, reason });
      return steps;
    }
    async autoplay() {
      if (this.autoplaying) return;
      this.autoplaying = true;
      try {
        if (!this.cursor) this.cursor = { x: 640, y: 420 };
        if (this.page === 'blank') { await this.personGoto(SITE + '/'); await sd(900); }
        if (this.page !== 'cnd') { await this.personClick(this.byId('nav-cert'), true); await sd(900); }
        await this.personClick(this.byId('cnpj'), true); await sd(300);
        for (const ch of '12.345.678/0001-90') { this.personType(ch); await sd(40); }
        await sd(500);
        await this.personClick(this.byId('captcha'), true); await sd(1300);
        await this.personClick(this.byId('emitir'), true); await sd(1100);
        await this.personClick(this.byId('baixar'), true); await sd(1300);
        if (this.rec) { const d = this.byId('rec-done'); await this.moveTo(d, true); this.ripple = { ...this.cursor, t: Date.now() }; this.paint(); await sd(300); this.finishRec('bar'); }
      } finally { this.autoplaying = false; }
    }
    async personGoto(url) {
      this.navigate(url);
      if (this.rec) this.recStep({ action: 'goto', desc: `Abra o site ${String(this.url).replace(/^https?:\/\//, '').replace(/\/$/, '')}`, value: null });
    }
    async personClick(e, animate = false) {
      const s = await this.clickEl(e, { animate });
      if (s) this.recStep(s);
    }
    personType(text) { if (this.typeText(text)) this.recType(text); }
    /* ---------- snapshot ---------- */
    snapshot() {
      const els = this.layout();
      this.refs.clear();
      const out = els.map((e, i) => {
        const ref = 'e' + (i + 1);
        this.refs.set(ref, e);
        const b = this.box(e);
        const value = e.id === 'cnpj' ? this.f.cnpj : e.id === 'fin' ? FINALIDADES[this.f.fin] : e.id === 'captcha' ? (this.f.cap === 2 ? 'checked' : '') : null;
        return { ref, role: e.role, name: e.name, tag: e.tag, type: e.type || null, value, placeholder: e.placeholder || null, label: e.label || null, x: b.x, y: b.y, w: b.w, h: b.h, visible: true };
      });
      const text = {
        blank: '',
        home: 'Prefeitura Exemplo Portal do Contribuinte Início Serviços Certidões Tributos Ajuda Bem-vindo ao Portal do Contribuinte Escolha um serviço abaixo. Certidão negativa de débitos Segunda via do IPTU Nota fiscal de serviço',
        cnd: 'Certidão Negativa de Débitos Municipais CNPJ do contribuinte Finalidade Não sou um robô Emitir certidão A certidão é emitida na hora quando não há pendências. Validade de 90 dias.' + (this.error ? ' ' + this.error : ''),
        ok: `Certidão emitida CNPJ ${this.f.cnpj} Situação: negativa válida até ${plus90()} Baixar PDF Nova consulta`,
        soon: 'Este serviço não faz parte da demonstração',
      }[this.page] || '';
      return { url: this.url, title: this.title, text, elements: out, captcha: this.page === 'cnd' && this.f.cap !== 2, dialogs: [] };
    }
    findTarget(t) {
      if (!t) return null;
      const els = this.layout().filter((e) => !e.bar);
      const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      const keys = [t.name, t.label, t.placeholder, t.text].filter(Boolean).map(norm);
      for (const k of keys) {
        const hit = els.find((e) => norm(e.name) === k || norm(e.label) === k) || els.find((e) => norm(e.name).includes(k) || (k.length > 3 && k.includes(norm(e.name))));
        if (hit) return hit;
      }
      return null;
    }
    close() { this.closed = true; clearInterval(this.blink); clearTimeout(this.timer); }
  }

  const DEMO_SCRIPT = () => ({
    version: 1, startUrl: SITE + '/',
    vars: [{ name: 'cnpj', label: 'CNPJ do cliente', example: '12.345.678/0001-90', kind: 'cnpj' }],
    access: { kind: 'none' },
    steps: [
      { id: 'd1', action: 'goto', url: SITE + '/', desc: 'Abra o portal da prefeitura' },
      { id: 'd2', action: 'click', target: { role: 'link', name: 'Certidões' }, desc: 'Clique em “Certidões”' },
      { id: 'd3', action: 'fill', target: { role: 'textbox', name: 'CNPJ do contribuinte', label: 'CNPJ do contribuinte' }, value: '{{cnpj}}', desc: 'Preencha o CNPJ do cliente' },
      { id: 'd4', action: 'human', human: { kind: 'captcha', message: 'Resolva a verificação “Não sou um robô”.' }, target: { role: 'checkbox', name: 'Não sou um robô' }, desc: 'Resolva a verificação “Não sou um robô” (você faz)' },
      { id: 'd5', action: 'click', target: { role: 'button', name: 'Emitir certidão' }, desc: 'Clique em “Emitir certidão”' },
      { id: 'd6', action: 'download', target: { role: 'button', name: 'Baixar PDF' }, desc: 'Baixe o PDF da certidão' },
      { id: 'd7', action: 'checkpoint', desc: 'Confira se a certidão foi emitida' },
    ],
    output: { kind: 'download', fileName: 'Certidão {{cnpj}} {{data}}.pdf' },
    success: { text: 'Certidão emitida' },
  });
  desk.demoScript = DEMO_SCRIPT;

  const sim = (desk.sim = {
    sessions: new Map(), n: 0,
    vault: { installed: true, loggedIn: false, unlocked: false, email: null, items: new Map(), collections: [], seq: 0 },
    hello() { return { version: 'demo', platform: desk.platform, node: 'demonstração', browsers: ['msedge'], bw: true, demo: true }; },
    get(id) { const s = this.sessions.get(id); if (!s || s.closed) throw E('NO_SESSION', 'O navegador desta gravação já foi fechado.'); return s; },
    async call(cmd, a = {}) {
      const fn = this.cmds[cmd];
      if (!fn) throw E('DEMO', `${FRIENDLY.DEMO} (${cmd})`);
      await sd(cmd === 'browser.open' ? 500 : cmd.startsWith('vault.') ? 350 : 60);
      return fn.call(this, a || {});
    },
    /** For tests and the demo: performs the sample task as if a person did it. */
    autoplay(sessionId) { return this.get(sessionId).autoplay(); },
    cmds: {
      hello() { return sim.hello(); },
      'browser.open'(a) {
        const id = 'demo' + (++sim.n);
        const s = new SimSession(id, a);
        sim.sessions.set(id, s);
        s.draw();
        return { sessionId: id, browser: 'msedge', mode: a.mode || 'headless', viewport: { width: s.vw, height: s.vh } };
      },
      'browser.close'(a) {
        const s = sim.sessions.get(a.sessionId);
        if (s) { s.close(); sim.sessions.delete(a.sessionId); bus.emit('session.closed', { sessionId: a.sessionId, reason: 'closed' }); }
        return { closed: true };
      },
      'view.start'(a) { const s = sim.get(a.sessionId); s.viewing = true; s.paint(); return { started: true }; },
      'view.stop'(a) { const s = sim.sessions.get(a.sessionId); if (s) s.viewing = false; return { stopped: true }; },
      'view.frame'(a) { const s = sim.get(a.sessionId); s.draw(); if (s.viewing) s.emitFrame(); return { ok: true }; },
      async 'input.click'(a) {
        const s = sim.get(a.sessionId);
        const lx = (+a.x * W) / s.vw, ly = (+a.y * H) / s.vh;
        s.cursor = { x: lx, y: ly };
        const e = s.elAt(lx, ly);
        if (!e) { if (s.focus) { s.focus = null; } s.ripple = { x: lx, y: ly, t: Date.now() }; s.paint(); return { ok: true }; }
        await s.personClick(e);
        return { ok: true };
      },
      'input.move'(a) { const s = sim.get(a.sessionId); s.cursor = { x: (+a.x * W) / s.vw, y: (+a.y * H) / s.vh }; s.paint(); return { ok: true }; },
      'input.type'(a) { const s = sim.get(a.sessionId); s.personType(String(a.text ?? '')); return { ok: true }; },
      async 'input.key'(a) { const s = sim.get(a.sessionId); const st = await s.key(a.key); if (st) s.recStep(st); else if (s.rec && a.key === 'Backspace') s.recType(''); return { ok: true }; },
      'input.scroll'() { return { ok: true }; },
      async 'page.goto'(a) { const s = sim.get(a.sessionId); await s.personGoto(a.url); await sd(300); return { url: s.url, title: s.title }; },
      'page.snapshot'(a) { return sim.get(a.sessionId).snapshot(); },
      'page.screenshot'(a) {
        const s = sim.get(a.sessionId); s.draw();
        const r = { png: s.canvas.toDataURL('image/png').slice('data:image/png;base64,'.length), width: s.vw, height: s.vh };
        if (a.ref && s.refs.has(a.ref)) r.box = s.box(s.refs.get(a.ref));
        return r;
      },
      async act(a) {
        const s = sim.get(a.sessionId);
        const x = a.action || {};
        let e = x.ref ? s.refs.get(x.ref) : s.findTarget(x.target);
        let st = null;
        if (x.type === 'goto') { s.navigate(x.url || x.value); await sd(400); st = { action: 'goto', desc: `Abra o site ${String(s.url).replace(/^https?:\/\//, '')}` }; }
        else if (x.type === 'wait') { await sd(Math.min(+x.value || 800, 5000)); st = { action: 'wait', desc: 'Espere a página carregar' }; }
        else if (x.type === 'scroll') st = { action: 'wait', desc: 'Role a página' };
        else if (x.type === 'press') { st = (await s.key(x.key || x.value)) || { action: 'press', value: x.key || x.value, desc: `Aperte ${x.key || x.value}` }; }
        else {
          if (!e) throw E('NOT_FOUND', 'Não encontrei esse item na página.');
          if (x.type === 'fill') { await s.clickEl(e, { animate: true }); s.focus = e.id; s.f.cnpj = ''; s.typeText(String(x.value ?? '')); st = { action: 'fill', target: { role: e.role, name: e.name, label: e.label }, box: s.box(e), value: x.value, desc: `Preencha “${e.label || e.name}” com “${x.value}”` }; }
          else st = await s.clickEl(e, { animate: true });
        }
        await sd(250);
        const step = { id: TR.uid ? TR.uid('s') : 's' + Date.now(), action: st?.action || x.type, target: st?.target || null, value: st?.value ?? null, secret: null, desc: st?.desc || '', url: s.url, box: st?.box || null, optional: false, human: st?.human || null, shot: s.shot(), at: Date.now() };
        return { ok: true, step, url: s.url };
      },
      'rec.start'(a) { const s = sim.get(a.sessionId); s.rec = { steps: [] }; s.paint(); return { started: true }; },
      'rec.stop'(a) { const s = sim.get(a.sessionId); const steps = s.finishRec('stop'); return { steps }; },
      'run.start'(a) {
        const s = sim.get(a.sessionId);
        if (s.run && !s.run.finished) throw E('BUSY', 'Já tem uma execução andando neste navegador.');
        const run = { id: 'run' + Date.now().toString(36), aborted: false, finished: false, waiting: null, downloadsDir: a.options?.downloadsDir || null, fileName: a.options?.fileName || a.script?.output?.fileName || null, outputs: [] };
        s.run = run;
        simRun(s, run, a.script, a.vars || {}).catch((e) => console.error('[desk] demo run', e));
        return { started: true, runId: run.id };
      },
      'run.continue'(a) { const s = sim.get(a.sessionId); if (s.run?.waiting) s.run.waiting(); return { ok: true }; },
      'run.resolve'(a) { const s = sim.get(a.sessionId); if (s.run?.waiting) s.run.waiting(a.fix || {}); return { ok: true }; },
      'run.abort'(a) { const s = sim.sessions.get(a.sessionId); if (s?.run) { s.run.aborted = true; s.run.waiting?.(); } return { ok: true }; },
      async 'pdf.render'(a) {
        let title = 'Documento';
        try { const html = await memfs.readFile(a.htmlPath, 'utf8'); title = (/<title>([^<]*)<\/title>/i.exec(html) || [])[1] || title; } catch { /* html may be elsewhere */ }
        memfs.mkdirp(P.dirname(a.pdfPath));
        await memfs.writeFile(a.pdfPath, demoPdf([title, 'Documento gerado no modo de demonstracao do Task REC.', `Data: ${today()}`]));
        return { pdfPath: a.pdfPath };
      },
      async 'page.pdf'(a) { const s = sim.get(a.sessionId); memfs.mkdirp(P.dirname(a.pdfPath)); await memfs.writeFile(a.pdfPath, demoPdf([s.title || 'Pagina', s.url, `Data: ${today()}`])); return { pdfPath: a.pdfPath }; },
      /* fake vault: metadata only; any password received is dropped on the spot */
      'vault.status'() { const v = sim.vault; return { installed: true, loggedIn: v.loggedIn, unlocked: v.unlocked, email: v.email, serverUrl: 'https://vault.bitwarden.com' }; },
      'vault.login'(a) { if (!a.email || !a.password) throw E('BAD_LOGIN', 'Confira o e-mail e a senha mestra.'); sim.vault.loggedIn = true; sim.vault.unlocked = true; sim.vault.email = String(a.email); return { ok: true }; },
      'vault.unlock'(a) { if (!a.password) throw E('BAD_PASSWORD', 'Digite a senha mestra.'); if (!sim.vault.loggedIn) throw E('NOT_LOGGED', 'Entre no cofre primeiro.'); sim.vault.unlocked = true; return { ok: true }; },
      'vault.lock'() { sim.vault.unlocked = false; return { ok: true }; },
      'vault.sync'() { return { ok: true }; },
      'vault.orgs'() { return [{ id: 'org-demo', name: 'Empresa Exemplo' }]; },
      'vault.collections'() { return sim.vault.collections.slice(); },
      'vault.createCollection'(a) { const c = { id: 'col' + (++sim.vault.seq), name: String(a.name || 'Coleção'), orgId: a.orgId }; sim.vault.collections.push(c); return c; },
      'vault.members'() { return []; },
      'vault.items'(a) { const q = String(a.search || '').toLowerCase(); return [...sim.vault.items.values()].filter((i) => !q || i.name.toLowerCase().includes(q)).map((i) => ({ ...i })); },
      'vault.createItem'(a) { const id = 'item' + (++sim.vault.seq); sim.vault.items.set(id, { id, name: String(a.name || 'Senha'), uri: a.uri || null, username: a.username || null, collectionIds: a.collectionIds || [] }); return { id }; },
      'vault.updateItem'(a) { const i = sim.vault.items.get(a.id); if (!i) throw E('NOT_FOUND', 'Essa senha não existe mais no cofre.'); for (const k of ['name', 'uri', 'username']) if (a[k] != null) i[k] = String(a[k]); return { ok: true }; },
      'vault.deleteItem'(a) { sim.vault.items.delete(a.id); return { ok: true }; },
      'vault.setItemCollections'(a) { const i = sim.vault.items.get(a.id); if (i) i.collectionIds = a.collectionIds || []; return { ok: true }; },
      'vault.api.connect'() { return { ok: true }; },
      'vault.api.members'() { return []; },
      'vault.api.invite'() { return { ok: true }; },
      'vault.api.setMemberCollections'() { return { ok: true }; },
      'vault.fill'(a) { const s = sim.get(a.sessionId); if (s.focus === 'cnpj') s.typeText(''); return { ok: true }; },
    },
  });

  /** Plays a Script on the fake site: run.step events, one captcha run.need, a fake output file. */
  async function simRun(s, run, script, vars) {
    const steps = (script && Array.isArray(script.steps) && script.steps.length ? script.steps : DEMO_SCRIPT().steps);
    const total = steps.length;
    const ev = (name, data) => bus.emit(name, { sessionId: s.id, runId: run.id, ...data });
    let needAsked = false, downloaded = false;
    const t0 = Date.now();
    s.cursor = s.cursor || { x: 640, y: 420 };
    const waitPerson = (index, kind, message) => new Promise((resolve) => {
      s.highlight = kind === 'captcha'; s.paint();
      ev('run.need', { index, kind, message });
      run.waiting = (fix) => { run.waiting = null; resolve(fix); };
    });
    const askCaptcha = async (i) => {
      if (needAsked || s.f.cap === 2) return;
      needAsked = true;
      if (s.page !== 'cnd') s.go('cnd', SITE + '/certidoes/negativa');
      await waitPerson(i, 'captcha', 'Apareceu a verificação “Não sou um robô”. Clique no quadradinho direto na tela ao vivo e depois aperte “Já resolvi”.');
      s.highlight = false;
      if (s.f.cap !== 2) { s.f.cap = 2; s.paint(); }
      await sd(400);
    };
    const storyline = async (i) => {
      if (s.page === 'blank' || s.page === 'soon') { s.navigate(SITE + '/'); return; }
      if (s.page === 'home') { await s.clickEl(s.byId('nav-cert'), { animate: true }); return; }
      if (s.page === 'cnd') {
        if (!s.f.cnpj) { await s.clickEl(s.byId('cnpj'), { animate: true }); s.typeText(String(vars.cnpj || '12.345.678/0001-90')); return; }
        await askCaptcha(i);
        await s.clickEl(s.byId('emitir'), { animate: true }); return;
      }
      if (s.page === 'ok' && !downloaded) { const st = await s.clickEl(s.byId('baixar'), { animate: true }); if (st?.out) { run.outputs.push(await renameOut(st.out)); downloaded = true; } }
    };
    const renameOut = async (out) => {
      if (!run.fileName) return { path: out.path, name: out.name };
      let name = P.safeName(subst(run.fileName, { cnpj: s.f.cnpj, ...vars }));
      if (!/\.[a-z0-9]{2,4}$/i.test(name)) name += '.pdf';
      const dest = await fsx.uniquePath(P.dirname(out.path), name);
      await memfs.rename(out.path, dest);
      return { path: dest, name: P.basename(dest) };
    };
    try {
      for (let i = 0; i < total; i++) {
        if (run.aborted) break;
        const st = steps[i] || {};
        const msg = st.desc || st.action || `Passo ${i + 1}`;
        ev('run.step', { index: i, total, status: 'running', message: msg });
        await sd(650);
        if (run.aborted) break;
        const act = st.action;
        if (act === 'goto') s.navigate(subst(st.url || st.value || script?.startUrl || SITE + '/', vars));
        else if (act === 'human' || st.human) {
          if (st.human?.kind === 'captcha' || /rob[oô]|captcha/i.test(st.target?.name || st.desc || '')) {
            if (s.page !== 'cnd') await storyline(i);
            await askCaptcha(i);
          } else {
            await waitPerson(i, st.human?.kind || 'other', st.human?.message || 'Faça esta parte na tela ao vivo e depois aperte “Já resolvi”.');
            s.highlight = false;
          }
        } else if (act === 'fill' || act === 'fillSecret') {
          let e = s.findTarget(st.target);
          if (!e || e.kind !== 'input') { if (s.page !== 'cnd') await storyline(i); e = s.byId('cnpj'); }
          if (e) {
            await s.clickEl(e, { animate: true });
            s.f.cnpj = '';
            const v = act === 'fillSecret' ? '••••••••' : subst(st.value ?? '{{cnpj}}', vars);
            for (const ch of String(v).replace(/\{\{[^}]*\}\}/g, '12.345.678/0001-90')) { s.typeText(ch); await sd(18); }
          }
        } else if (act === 'select') {
          const e = s.findTarget(st.target) || s.byId('fin');
          if (e && e.kind === 'select') await s.clickEl(e, { animate: true }); else await storyline(i);
        } else if (act === 'check') {
          await askCaptcha(i);
        } else if (act === 'click' || act === 'download') {
          const e = s.findTarget(st.target);
          if (e && e.kind === 'submit') await askCaptcha(i);
          if (e && (e.kind !== 'download' || !downloaded)) {
            const r = await s.clickEl(e, { animate: true });
            if (r?.out) { run.outputs.push(await renameOut(r.out)); downloaded = true; }
          } else if (!e) await storyline(i);
        } else if (act === 'press') {
          await s.key(st.key || st.value);
        } else {
          await sd(300);
        }
        await sd(350);
        if (run.aborted) break;
        ev('run.step', { index: i, total, status: 'ok', message: msg });
      }
      if (!run.aborted && !downloaded && script?.output?.kind !== 'none') {
        if (s.page !== 'ok') { s.f.cnpj = s.f.cnpj || String(vars.cnpj || '12.345.678/0001-90'); s.f.cap = 2; s.go('ok', SITE + '/certidoes/negativa/emitida'); await sd(400); }
        const out = await s.download();
        run.outputs.push(await renameOut(out));
      }
      run.finished = true;
      ev('run.done', run.aborted
        ? { status: 'aborted', outputs: run.outputs, extracted: {}, error: null, durationMs: Date.now() - t0 }
        : { status: 'ok', outputs: run.outputs, extracted: { situacao: 'Negativa', validade: plus90() }, error: null, durationMs: Date.now() - t0 });
    } catch (e) {
      run.finished = true;
      ev('run.done', { status: 'failed', outputs: run.outputs, extracted: {}, error: { code: errCode(e) || 'DEMO', message: desk.friendlyError(e) }, durationMs: Date.now() - t0 });
    }
  }

  /* ================================================================== live view */
  const NEED = {
    captcha: { icon: 'hand', title: 'Sua vez: resolva a verificação na tela ao vivo' },
    code: { icon: 'key', title: 'Sua vez: digite o código na tela ao vivo' },
    cert: { icon: 'usb', title: 'Sua vez: confirme o certificado digital' },
    login: { icon: 'lock', title: 'Sua vez: entre no site pela tela ao vivo' },
    other: { icon: 'hand', title: 'Sua vez' },
  };
  const STATES = {
    idle: { cls: '', text: '' },
    opening: { cls: 'dk-chip-dim', text: 'Abrindo o navegador…' },
    running: { cls: 'dk-chip-ok', text: 'Claude executando' },
    recording: { cls: 'dk-chip-rec', text: 'Gravando' },
    waiting: { cls: 'dk-chip-warn', text: 'Aguardando você' },
    paused: { cls: 'dk-chip-dim', text: 'Pausado' },
    done: { cls: 'dk-chip-ok', text: 'Concluído' },
    error: { cls: 'dk-chip-err', text: 'Parou com erro' },
  };
  const SPECIAL_KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert',
    'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12']);

  desk.liveView = (container, o = {}) => {
    const opts = { interactive: true, autoStart: true, pinned: false, ...o };
    let sessionId = opts.sessionId || null;
    let interactive = !!opts.interactive;
    let vp = { w: 1280, h: 800 };
    let destroyed = false, gotFrame = false, started = false, paused = false;

    const dot = el('span', { class: 'dk-lv-dot' });
    const urlEl = el('span', { class: 'dk-lv-url', text: 'Abrindo o navegador…' });
    const chip = el('span', { class: 'dk-lv-chip', hidden: true });
    const pauseBtn = el('button', { class: 'dk-lv-btn', type: 'button', hidden: !opts.onPause, html: TR.html`${icon('pause')}<span>Pausar</span>` });
    const stopBtn = el('button', { class: 'dk-lv-btn', type: 'button', hidden: !opts.onStop, html: TR.html`${icon('x')}<span>Parar</span>` });
    const fullBtn = el('button', { class: 'dk-lv-btn', type: 'button', html: TR.html`${icon('expand')}<span>Tela cheia</span>` });
    const head = el('div', { class: 'dk-lv-head' }, el('span', { class: 'dk-lv-live' }, dot, el('span', { text: 'Ao vivo' })), urlEl, el('span', { class: 'dk-lv-sp' }), chip, pauseBtn, stopBtn, fullBtn);
    const canvas = el('canvas', { class: 'dk-lv-canvas', width: 1280, height: 800, 'aria-label': 'Tela ao vivo do navegador' });
    const ctx = canvas.getContext('2d');
    const kb = el('textarea', { class: 'dk-lv-kb', 'aria-label': 'Digitar no site', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', tabindex: '-1' });
    const placeholder = el('div', { class: 'dk-lv-ph' }, el('span', { class: 'spinner lg' }), el('span', { class: 'dk-lv-ph-t', text: 'Abrindo o navegador…' }));
    const hint = el('div', { class: 'dk-lv-hint', hidden: true, text: 'Clique na tela para usar o site. Tudo o que você digitar vai para o site.' });
    const screen = el('div', { class: 'dk-lv-screen', tabindex: interactive ? '0' : '-1' }, canvas, placeholder, kb, hint);
    const needBox = el('div', { class: 'dk-lv-need', hidden: true });
    const stepEl = el('b', { class: 'dk-lv-step' });
    const statusEl = el('span', { class: 'dk-lv-status', text: '' });
    const dashes = el('span', { class: 'dk-lv-dashes' });
    const foot = el('div', { class: 'dk-lv-foot' }, stepEl, statusEl, el('span', { class: 'dk-lv-sp' }), dashes);
    const root = el('div', { class: 'dk-live' + (opts.pinned ? ' dk-pinned' : '') + (interactive ? ' dk-interactive' : '') }, head, screen, needBox, foot);
    if (container) container.append(root);

    /* ---- frames ---- */
    const img = new Image();
    let decoding = false, nextFrame = null;
    const showFrame = (fr) => {
      if (decoding) { nextFrame = fr; return; }
      decoding = true;
      img.onload = () => {
        if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) { canvas.width = img.naturalWidth; canvas.height = img.naturalHeight; }
        ctx.drawImage(img, 0, 0);
        decoding = false;
        if (markEl) placeMark();
        if (!gotFrame) { gotFrame = true; placeholder.hidden = true; root.classList.add('dk-has-frame'); if (api.state === 'opening') api.setState('idle'); }
        if (nextFrame) { const n = nextFrame; nextFrame = null; showFrame(n); }
      };
      img.onerror = () => { decoding = false; if (nextFrame) { const n = nextFrame; nextFrame = null; showFrame(n); } };
      img.src = 'data:image/jpeg;base64,' + fr.jpeg;
    };
    const offs = [];
    offs.push(bus.on('frame', (d) => {
      if (destroyed || !sessionId || d.sessionId !== sessionId || !d.jpeg) return;
      vp = { w: d.width || vp.w, h: d.height || vp.h };
      if (d.url != null) { urlEl.textContent = String(d.url).replace(/^https?:\/\//, '') || 'Página em branco'; urlEl.title = String(d.url); }
      showFrame(d);
    }));
    offs.push(bus.on('page.changed', (d) => { if (d.sessionId === sessionId && d.url) { urlEl.textContent = String(d.url).replace(/^https?:\/\//, ''); urlEl.title = String(d.url); } }));
    offs.push(bus.on('session.closed', (d) => {
      if (d.sessionId !== sessionId) return;
      placeholder.hidden = false; placeholder.querySelector('.spinner')?.remove();
      placeholder.querySelector('.dk-lv-ph-t').textContent = 'O navegador foi fechado.';
      root.classList.remove('dk-has-frame'); gotFrame = false; hint.hidden = true;
    }));
    offs.push(bus.on('exit', () => {
      if (!sessionId || destroyed) return;
      placeholder.hidden = false; placeholder.querySelector('.spinner')?.remove();
      placeholder.querySelector('.dk-lv-ph-t').textContent = 'O navegador fechou porque o motor do Task REC parou. Tente de novo em instantes.';
      root.classList.remove('dk-has-frame'); gotFrame = false; started = false; hint.hidden = true;
      if (api.state !== 'idle' && api.state !== 'done') api.setState('error', 'O motor parou');
    }));

    const startView = async () => {
      if (!opts.autoStart || !sessionId || started) return;
      started = true;
      try { await desk.engine.call('view.start', { sessionId, maxWidth: 1280, quality: 60 }); } catch (e) { started = false; console.warn('[desk] view.start', e?.message || e); }
    };

    /* ---- input forwarding ---- */
    let chain = Promise.resolve();
    const send = (cmd, args) => { if (!sessionId || !interactive || destroyed) return; chain = chain.then(() => desk.engine.call(cmd, { sessionId, ...args }, { timeout: 30000 })).catch((e) => dbg('input', cmd, errCode(e))); };
    const toViewport = (ev) => {
      const r = canvas.getBoundingClientRect();
      const ratio = canvas.width / canvas.height;
      let dw = r.width, dh = r.height, ox = 0, oy = 0;
      if (r.width / r.height > ratio) { dw = r.height * ratio; ox = (r.width - dw) / 2; } else { dh = r.width / ratio; oy = (r.height - dh) / 2; }
      const x = ((ev.clientX - r.left - ox) / dw) * vp.w, y = ((ev.clientY - r.top - oy) / dh) * vp.h;
      if (x < 0 || y < 0 || x > vp.w || y > vp.h) return null;
      return { x: Math.round(x), y: Math.round(y), cx: ev.clientX - r.left, cy: ev.clientY - r.top };
    };
    const ripple = (pt) => {
      const d = el('span', { class: 'dk-lv-ripple', style: { left: pt.cx + 'px', top: pt.cy + 'px' } });
      screen.append(d); setTimeout(() => d.remove(), 600);
    };
    let typeBuf = '', typeTimer = null;
    const flushType = () => { clearTimeout(typeTimer); typeTimer = null; if (typeBuf) { const t = typeBuf; typeBuf = ''; send('input.type', { text: t }); } };
    const queueType = (t) => { if (!t) return; typeBuf += t; clearTimeout(typeTimer); typeTimer = setTimeout(flushType, 40); };
    canvas.addEventListener('click', (ev) => {
      if (!interactive || !gotFrame) return;
      const pt = toViewport(ev); if (!pt) return;
      ripple(pt);
      flushType();
      send('input.click', { x: pt.x, y: pt.y, clickCount: Math.min(3, ev.detail || 1) });
      try { kb.focus({ preventScroll: true }); } catch { /* ignore */ }
    });
    canvas.addEventListener('contextmenu', (ev) => { if (interactive) ev.preventDefault(); });
    screen.addEventListener('focus', () => { if (interactive) try { kb.focus({ preventScroll: true }); } catch { /* ignore */ } });
    kb.addEventListener('focus', () => { root.classList.add('dk-typing'); hint.hidden = true; });
    kb.addEventListener('blur', () => root.classList.remove('dk-typing'));
    let composing = false;
    kb.addEventListener('compositionstart', () => { composing = true; });
    kb.addEventListener('compositionend', () => { composing = false; queueType(kb.value); kb.value = ''; });
    kb.addEventListener('input', () => { if (composing) return; queueType(kb.value); kb.value = ''; });
    kb.addEventListener('keydown', (ev) => {
      if (!interactive || composing || ev.isComposing) return;
      const mod = (ev.ctrlKey ? 'Control+' : '') + (ev.altKey ? 'Alt+' : '') + (ev.metaKey ? 'Meta+' : '') + (ev.shiftKey && (SPECIAL_KEYS.has(ev.key) || ev.ctrlKey || ev.metaKey) ? 'Shift+' : '');
      const isPaste = (ev.ctrlKey || ev.metaKey) && /^v$/i.test(ev.key);
      if (isPaste) return; // the paste lands in the textarea and goes out as typing
      if (ev.key === 'Escape' && root.classList.contains('dk-full') && !ev.shiftKey) { ev.preventDefault(); setFull(false); return; }
      if (SPECIAL_KEYS.has(ev.key) || ((ev.ctrlKey || ev.metaKey) && ev.key.length === 1)) {
        ev.preventDefault();
        flushType();
        send('input.key', { key: mod + (ev.key.length === 1 ? ev.key.toLowerCase() : ev.key) });
      }
    });
    let wheel = { dx: 0, dy: 0, t: null, pt: null };
    canvas.addEventListener('wheel', (ev) => {
      if (!interactive || !gotFrame) return;
      ev.preventDefault();
      const k = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? 600 : 1;
      wheel.dx += ev.deltaX * k; wheel.dy += ev.deltaY * k;
      wheel.pt = toViewport(ev);
      if (!wheel.t) wheel.t = setTimeout(() => {
        const { dx, dy, pt } = wheel; wheel = { dx: 0, dy: 0, t: null, pt: null };
        send('input.scroll', { dx: Math.round(dx), dy: Math.round(dy), ...(pt ? { x: pt.x, y: pt.y } : {}) });
      }, 90);
    }, { passive: false });
    screen.addEventListener('mouseenter', () => { if (interactive && gotFrame && !root.classList.contains('dk-typing') && !root.classList.contains('dk-need-on')) hint.hidden = false; });
    screen.addEventListener('mouseleave', () => { hint.hidden = true; });

    /* ---- header buttons ---- */
    const setFull = (on) => {
      root.classList.toggle('dk-full', !!on);
      fullBtn.innerHTML = String(on ? TR.html`${icon('x')}<span>Sair da tela cheia</span>` : TR.html`${icon('expand')}<span>Tela cheia</span>`);
      if (on) document.body.classList.add('dk-noscroll'); else document.body.classList.remove('dk-noscroll');
      if (markEl) { requestAnimationFrame(placeMark); setTimeout(placeMark, 300); }
    };
    fullBtn.addEventListener('click', () => setFull(!root.classList.contains('dk-full')));
    const onDocKey = (ev) => { if (ev.key === 'Escape' && root.classList.contains('dk-full') && document.activeElement !== kb) setFull(false); };
    document.addEventListener('keydown', onDocKey);
    pauseBtn.addEventListener('click', async () => {
      paused = !paused;
      pauseBtn.innerHTML = String(paused ? TR.html`${icon('play')}<span>Continuar</span>` : TR.html`${icon('pause')}<span>Pausar</span>`);
      try { await opts.onPause?.(paused); } catch (e) { console.warn('[desk] onPause', e); }
    });
    stopBtn.addEventListener('click', async () => { try { await opts.onStop?.(); } catch (e) { console.warn('[desk] onStop', e); } });

    /* ---- needs ---- */
    let need = null;
    /* "Sua vez" highlight: a red box over the part of the page the person must act on (run.need.box, viewport CSS px) */
    let markBox = null, markEl = null;
    const placeMark = () => {
      if (!markEl) return;
      const r = canvas.getBoundingClientRect(), sr = screen.getBoundingClientRect();
      if (!r.width || !r.height || !gotFrame) { markEl.hidden = true; return; }
      const ratio = canvas.width / canvas.height;
      let dw = r.width, dh = r.height, ox = 0, oy = 0;
      if (r.width / r.height > ratio) { dw = r.height * ratio; ox = (r.width - dw) / 2; } else { dh = r.width / ratio; oy = (r.height - dh) / 2; }
      const k = dw / vp.w, pad = 6;
      Object.assign(markEl.style, { left: (r.left - sr.left + ox + markBox.x * k - pad) + 'px', top: (r.top - sr.top + oy + markBox.y * k - pad) + 'px',
        width: (markBox.w * k + pad * 2) + 'px', height: (markBox.h * k + pad * 2) + 'px' });
      markEl.hidden = false;
    };
    const setMark = (box) => {
      markEl?.remove(); markEl = null; markBox = null;
      if (!box || !(box.w > 0) || !(box.h > 0)) return;
      markBox = { x: +box.x || 0, y: +box.y || 0, w: +box.w, h: +box.h };
      markEl = el('div', { class: 'dk-lv-mark', 'aria-hidden': 'true', hidden: true });
      screen.append(markEl);
      requestAnimationFrame(placeMark);
    };
    const onResize = () => { if (markEl) placeMark(); };
    window.addEventListener('resize', onResize);
    const clearNeed = (why = 'cleared') => {
      if (!need) return;
      const n = need; need = null;
      setMark(null);
      needBox.hidden = true; needBox.replaceChildren();
      root.classList.remove('dk-need-on');
      if (api.state === 'waiting') api.setState(api.prevState || 'running');
      n.resolve(why);
    };
    const notify = async (text) => {
      try {
        if (desk.demo || (document.hasFocus() && !document.hidden)) return;
        const st = await desk.api?.permissions?.state?.('notifications');
        if (st === 'granted') await desk.api.notification.show({ body: ('O Task REC precisa de você: ' + text).slice(0, 290) });
      } catch { /* optional */ }
    };

    const api = {
      el: root,
      state: 'idle', prevState: null,
      get sessionId() { return sessionId; },
      setSession(id) {
        if (id === sessionId && (started || !id)) return; // same id after an engine restart → start the view again
        if (sessionId && started) desk.engine.call('view.stop', { sessionId }).catch(() => {});
        sessionId = id || null; started = false; gotFrame = false;
        placeholder.hidden = false; root.classList.remove('dk-has-frame');
        if (!placeholder.querySelector('.spinner')) placeholder.prepend(el('span', { class: 'spinner lg' }));
        placeholder.querySelector('.dk-lv-ph-t').textContent = 'Abrindo o navegador…';
        if (sessionId) startView();
      },
      setInteractive(on) { interactive = !!on; root.classList.toggle('dk-interactive', interactive); screen.tabIndex = interactive ? 0 : -1; },
      setState(state, label) {
        const s = STATES[state] || STATES.idle;
        if (state !== 'waiting') api.prevState = state;
        api.state = state;
        chip.hidden = !(label || s.text);
        chip.className = 'dk-lv-chip ' + s.cls;
        chip.textContent = label || s.text;
        root.dataset.state = state;
      },
      /** text | {text, step, total, state} */
      setStatus(x) {
        const o2 = typeof x === 'object' && x ? x : { text: x };
        if (o2.state) api.setState(o2.state);
        if (o2.step != null) { stepEl.textContent = o2.total ? `Passo ${o2.step} de ${o2.total}` : `Passo ${o2.step}`; api.setProgress(o2.step, o2.total); }
        else if (o2.step === null) stepEl.textContent = '';
        statusEl.textContent = o2.text == null ? statusEl.textContent : String(o2.text);
      },
      setProgress(n, total) {
        if (!total) { dashes.replaceChildren(); return; }
        const max = Math.min(total, 24);
        dashes.replaceChildren(...Array.from({ length: max }, (_, i) => el('i', { class: i + 1 < Math.round((n / total) * max) ? 'done' : i + 1 === Math.round((n / total) * max) ? 'now' : '' })));
      },
      setUrl(u) { urlEl.textContent = String(u || '').replace(/^https?:\/\//, ''); urlEl.title = String(u || ''); },
      /** Shows the call to action; resolves when the person presses the button (or clearNeed()). */
      needUser({ kind = 'other', message = '', button = 'Já resolvi', title, box = null } = {}) {
        if (need) clearNeed('replaced');
        setMark(box);
        const k = NEED[kind] || NEED.other;
        return new Promise((resolve) => {
          need = { resolve, kind };
          const help = el('p', { class: 'dk-lv-need-help', hidden: true, text: 'A tela ao vivo é a imagem logo acima. Se não estiver vendo o que pedi, clique em "Tela cheia" ou role a página dentro dela com a rodinha do mouse.' });
          const ok = el('button', { class: 'btn btn-primary btn-lg dk-lv-ok', type: 'button', html: TR.html`${icon('check')}<span>${button || 'Já resolvi'}</span>` });
          const notSee = el('button', { class: 'btn btn-lg dk-lv-notsee', type: 'button', text: 'Não estou vendo' });
          ok.addEventListener('click', () => clearNeed('done'));
          notSee.addEventListener('click', () => { help.hidden = false; if (sessionId) desk.engine.call('view.frame', { sessionId }).catch(() => {}); });
          needBox.replaceChildren(
            el('div', { class: 'dk-lv-need-ic', html: icon(k.icon) }),
            el('div', { class: 'dk-lv-need-txt' }, el('b', { text: title || k.title }), message ? el('p', { text: message }) : null, help),
            el('div', { class: 'dk-lv-need-btns' }, ok, notSee));
          needBox.hidden = false;
          root.classList.add('dk-need-on');
          hint.hidden = true;
          api.setState('waiting');
          try { root.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* ignore */ }
          notify(message || title || k.title);
        });
      },
      clearNeed: () => clearNeed('cleared'),
      /** Last frame as a JPEG data URL (or null before the first frame). */
      snapshotImage() { return gotFrame ? canvas.toDataURL('image/jpeg', 0.85) : null; },
      setFull,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        clearNeed('destroyed');
        offs.forEach((f) => f());
        document.removeEventListener('keydown', onDocKey);
        window.removeEventListener('resize', onResize);
        document.body.classList.remove('dk-noscroll');
        if (opts.autoStart && sessionId && started) desk.engine.call('view.stop', { sessionId }).catch(() => {});
        root.remove();
      },
    };
    api.setState(opts.state || 'opening');
    if (sessionId) startView();
    return api;
  };

  /* ================================================================== folder / file picker */
  const HIDE_NAMES = new Set(['appdata', 'application data', 'cookies', 'local settings', 'my documents', 'nethood', 'printhood', 'recent', 'sendto', 'start menu', 'templates',
    'intelgraphicsprofiles', 'microsoftedgebackups', 'ntuser.dat', 'desktop.ini', 'thumbs.db', 'library', 'system volume information', '$recycle.bin', 'node_modules']);
  const hiddenName = (n) => n.startsWith('.') || n.startsWith('$') || n.startsWith('~$') || HIDE_NAMES.has(n.toLowerCase()) || /^ntuser\./i.test(n);
  const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

  async function firstExisting(cands) { for (const c of cands) if (c && (await fsx.isDir(c))) return c; return null; }
  /** Windows' own answer for the Área de Trabalho and Documentos folders. It knows OneDrive folder backup (Known Folder
   *  Move: "OneDrive - Empresa\Documentos"), redirected folders and localized names. UTF-8 in base64, because the
   *  console code page would garble "Área de Trabalho". → {desktop, documents} (absolute paths or null) */
  async function winKnownFolders() {
    const ps = "$ErrorActionPreference='Stop'; $d=[Environment]::GetFolderPath('Desktop'); $m=[Environment]::GetFolderPath('MyDocuments'); "
      + '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($d + [char]10 + $m))';
    try {
      const r = await desk.runProc('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 15000 });
      if (r.code !== 0) return {};
      const [desktop, documents] = new TextDecoder().decode(b64ToBytes(String(r.stdout || '').trim())).split('\n').map((x) => x.trim());
      const abs = (p) => (p && P.isAbs(p) ? P.normalize(p) : null);
      return { desktop: abs(desktop), documents: abs(documents) };
    } catch { return {}; }
  }
  async function findKnownFolders() {
    const home = await fsx.home();
    const H = (...p) => P.join(home, ...p);
    const win = isWin() ? await winKnownFolders() : {};
    let clouds = [];
    try { clouds = (await fsx.list(home)).filter((e) => e.isDirectory && /^OneDrive( - .+)?$/i.test(e.name)).map((e) => e.path); } catch { clouds = []; }
    const inCloud = (...names) => clouds.flatMap((c) => names.map((n) => P.join(c, n)));
    return {
      home,
      desktop: await firstExisting([win.desktop, H('Desktop'), H('Área de Trabalho'), ...inCloud('Desktop', 'Área de Trabalho')]),
      documents: await firstExisting([win.documents, H('Documents'), H('Documentos'), ...inCloud('Documents', 'Documentos')]),
      downloads: await firstExisting([H('Downloads'), H('Transferências')]),
    };
  }
  let knownCache = null;
  /** The person's real folders → {home, desktop, documents, downloads} (null when not found). Cached; {refresh:true} asks again. */
  desk.knownFolders = ({ refresh = false } = {}) => {
    if (refresh || !knownCache) knownCache = findKnownFolders().catch((e) => { knownCache = null; throw e; });
    return knownCache;
  };
  async function localPlaces() {
    const home = await fsx.home();
    const out = [{ label: 'Pasta pessoal', path: home, icon: 'user' }];
    const kf = await desk.knownFolders().catch(() => ({}));
    if (kf.desktop) out.push({ label: 'Área de Trabalho', path: kf.desktop, icon: 'monitor' });
    if (kf.documents) out.push({ label: 'Documentos', path: kf.documents, icon: 'doc' });
    if (kf.downloads) out.push({ label: 'Downloads', path: kf.downloads, icon: 'download' });
    if (isWin()) {
      const drives = await Promise.all('CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async (l) => ((await withTimeout(fsx.isDir(l + ':\\'), 3000).catch(() => false)) ? l : null)));
      for (const l of drives.filter(Boolean)) out.push({ label: `Disco ${l}:`, path: l + ':\\', icon: 'server' });
    }
    return out;
  }
  async function cloudPlaces() {
    const home = await fsx.home();
    const out = [];
    const seen = new Set();
    const add = (label, path) => { const k = P.normalize(path).toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push({ label, path, icon: 'cloud' }); } };
    let ents = [];
    try { ents = await fsx.list(home); } catch { ents = []; }
    for (const e of ents.filter((x) => x.isDirectory)) {
      if (/^OneDrive( - .+)?$/i.test(e.name)) add(e.name.replace(/^OneDrive - /i, 'OneDrive · '), e.path);
      else if (/^(Google Drive|Meu Drive|My Drive)$/i.test(e.name)) add('Google Drive', e.path);
      else if (/^Dropbox( \(.+\))?$/i.test(e.name)) add(e.name, e.path);
      else if (/^(Box|Box Sync|iCloudDrive|iCloud Drive)$/i.test(e.name)) add(e.name, e.path);
    }
    if (desk.platform === 'darwin') {
      const cs = P.join(home, 'Library', 'CloudStorage');
      try {
        for (const e of (await fsx.list(cs)).filter((x) => x.isDirectory)) {
          if (/^GoogleDrive/i.test(e.name)) { const inner = await firstExisting([P.join(e.path, 'Meu Drive'), P.join(e.path, 'My Drive')]); add('Google Drive', inner || e.path); }
          else if (/^OneDrive/i.test(e.name)) add(e.name.replace(/^OneDrive-?/i, 'OneDrive ').trim(), e.path);
          else if (/^(Dropbox|Box)/i.test(e.name)) add(e.name, e.path);
        }
      } catch { /* none */ }
      const icloud = P.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
      if (await fsx.isDir(icloud)) add('iCloud Drive', icloud);
    }
    if (isWin()) {
      const letters = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');
      const hits = await Promise.all(letters.map(async (l) => withTimeout(firstExisting([`${l}:\\Meu Drive`, `${l}:\\My Drive`]), 3000).catch(() => null)));
      hits.filter(Boolean).forEach((h) => add('Google Drive', h));
    }
    return out;
  }
  async function netPlaces() {
    if (desk.platform === 'darwin') {
      try { return (await fsx.list('/Volumes')).filter((e) => e.isDirectory && !/^Macintosh HD/i.test(e.name)).map((e) => ({ label: e.name, path: e.path, icon: 'server' })); } catch { return []; }
    }
    return [];
  }
  const NET_KEY = 'taskrec.desk.netRecent';
  const netRecent = () => { try { return JSON.parse(LS.get(NET_KEY) || '[]').filter((x) => typeof x === 'string').slice(0, 5); } catch { return []; } };
  const netLabel = (p) => (P.isUnc(p) ? String(p).replace(/[\\/]+$/, '') : p);
  const rememberNet = (p) => LS.set(NET_KEY, JSON.stringify(unique([p, ...netRecent()]).slice(0, 5)));
  const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw E('TIMEOUT', 'A rede não respondeu.'); })]);

  function openPicker({ mode = 'folder', title, start, exts = [] } = {}) {
    return new Promise((resolve) => {
      let result = null;
      const st = { tab: 'local', cwd: null, places: { local: [], nuvem: [], rede: [] }, selected: null, loading: 0, entries: [] };
      const lastKey = mode === 'file' ? 'taskrec.desk.lastFileFolder' : 'taskrec.desk.lastFolder';
      const extSet = new Set(exts.map((x) => String(x).toLowerCase().replace(/^\*?\.?/, '.')));
      const seg = el('div', { class: 'dk-pk-seg', role: 'tablist' });
      const TABS = [['local', 'monitor', 'Este computador'], ['rede', 'server', 'Pasta da rede'], ['nuvem', 'cloud', 'Nuvem sincronizada']];
      const tabBtns = {};
      for (const [k, ic, label] of TABS) {
        const b = el('button', { type: 'button', role: 'tab', class: 'dk-pk-tab', html: TR.html`${icon(ic)}<span>${label}</span>` });
        b.addEventListener('click', () => setTab(k));
        tabBtns[k] = b; seg.append(b);
      }
      const places = el('div', { class: 'dk-pk-places' });
      const netInput = el('input', { class: 'input dk-pk-netin', type: 'text', placeholder: isWin() ? '\\\\SERVIDOR\\pasta' : '/Volumes/pasta', spellcheck: 'false', autocomplete: 'off' });
      const netGo = el('button', { class: 'btn', type: 'button', text: 'Abrir' });
      const netMsg = el('div', { class: 'dk-pk-netmsg' });
      const net = el('div', { class: 'dk-pk-net', hidden: true },
        el('label', { class: 'dk-pk-netlabel', text: isWin() ? 'Endereço da pasta da rede' : 'Pasta da rede (já conectada no Finder)' }),
        el('div', { class: 'dk-pk-netrow' }, netInput, netGo), netMsg);
      const upBtn = el('button', { class: 'btn btn-icon btn-sm dk-pk-up', type: 'button', title: 'Voltar uma pasta', 'aria-label': 'Voltar uma pasta', html: icon('up') });
      const crumbs = el('nav', { class: 'dk-pk-crumbs', 'aria-label': 'Caminho' });
      const bar = el('div', { class: 'dk-pk-bar' }, upBtn, crumbs);
      const listEl = el('div', { class: 'dk-pk-list', role: 'listbox', tabindex: '0' });
      const selPath = el('span', { class: 'dk-pk-path' });
      const sel = el('div', { class: 'dk-pk-sel' }, el('span', { class: 'dk-pk-selic', html: icon(mode === 'file' ? 'doc' : 'folder') }), selPath);
      const demoNote = desk.demo ? el('div', { class: 'dk-pk-demo', text: 'Modo de demonstração: estas pastas são de exemplo. No Task REC instalado aparecem as pastas do seu computador.' }) : null;
      const body = el('div', { class: 'dk-pk' }, seg, places, net, bar, listEl, sel, demoNote);
      const m = ui().modal({ title: title || (mode === 'file' ? 'Escolher arquivo' : 'Escolher pasta'), body, width: 760, onClose: () => resolve(result) });
      m.el.classList.add('dk-pk-modal');
      const newBtn = el('button', { class: 'btn btn-ghost dk-pk-new', type: 'button', hidden: mode !== 'folder', html: TR.html`${icon('plus')}<span>Nova pasta</span>` });
      const cancel = el('button', { class: 'btn', type: 'button', text: 'Cancelar' });
      const choose = el('button', { class: 'btn btn-primary', type: 'button', html: TR.html`${icon('check')}<span>${mode === 'file' ? 'Escolher este arquivo' : 'Escolher esta pasta'}</span>` });
      m.el.append(el('div', { class: 'modal-foot dk-pk-foot' }, newBtn, el('span', { class: 'dk-sp' }), cancel, choose));
      cancel.addEventListener('click', () => m.close('dismiss'));

      const kindOf = (p) => {
        if (P.isUnc(p) || st.places.rede.some((x) => P.inside(p, x.path))) return 'rede';
        if (st.places.nuvem.some((x) => P.inside(p, x.path))) return 'nuvem';
        return 'local';
      };
      /** Friendly name of a folder: the place label when it is one (Documents → "Documentos"), else its name. */
      const labelOf = (p, name) => {
        for (const x of [...st.places.local, ...st.places.nuvem, ...st.places.rede]) if (x.label !== 'Pasta pessoal' && P.same(x.path, p)) return x.label;
        return name || P.basename(p) || netLabel(p);
      };
      const refreshFoot = () => {
        if (mode === 'file') { choose.disabled = !st.selected; selPath.textContent = st.selected || 'Nenhum arquivo escolhido'; }
        else { choose.disabled = !st.cwd; selPath.textContent = st.cwd ? netLabel(st.cwd) : ''; }
        newBtn.disabled = !st.cwd;
        upBtn.disabled = !st.cwd || P.dirname(st.cwd) === st.cwd;
      };
      const paintPlaces = () => {
        places.replaceChildren();
        const list = st.places[st.tab] || [];
        for (const pl of list) {
          const b = el('button', { type: 'button', class: 'dk-pk-place' + (st.cwd && P.same(pl.path, st.cwd) ? ' on' : ''), title: pl.path, html: TR.html`${icon(pl.icon || 'folder')}<span>${pl.label}</span>` });
          b.addEventListener('click', () => go(pl.path));
          places.append(b);
        }
        if (st.tab === 'nuvem' && !list.length) places.append(el('p', { class: 'dk-pk-empty-places', text: 'Não encontrei pastas de nuvem neste computador. Se você usa OneDrive, Google Drive ou Dropbox, instale o aplicativo deles e ligue a sincronização. Depois volte aqui.' }));
        if (st.tab === 'rede') {
          for (const r of netRecent()) {
            if (st.places.rede.some((x) => P.same(x.path, r))) continue;
            const b = el('button', { type: 'button', class: 'dk-pk-place' + (st.cwd && P.same(r, st.cwd) ? ' on' : ''), title: r, html: TR.html`${icon('server')}<span>${netLabel(r)}</span>` });
            b.addEventListener('click', () => { netInput.value = r; openNet(); });
            places.append(b);
          }
        }
      };
      const paintCrumbs = () => {
        crumbs.replaceChildren();
        if (!st.cwd) return;
        const parts = P.parts(st.cwd);
        let acc = '';
        const home = homeCache || (desk.demo ? demoHome : null);
        const homeParts = home ? P.parts(home) : null;
        let startAt = 0;
        if (homeParts && P.inside(st.cwd, home)) { startAt = homeParts.length; }
        const items = [];
        if (startAt) { items.push({ label: 'Pasta pessoal', path: home }); acc = home; }
        else { acc = parts[0]; items.push({ label: labelOf(parts[0] || P.sep), path: parts[0] || P.sep }); startAt = 1; }
        for (const seg2 of parts.slice(startAt)) { acc = P.join(acc, seg2); items.push({ label: labelOf(acc, seg2), path: acc }); }
        items.forEach((it, i) => {
          if (i) crumbs.append(el('span', { class: 'dk-pk-cs', text: '›' }));
          const b = el('button', { type: 'button', class: 'dk-pk-crumb' + (i === items.length - 1 ? ' on' : ''), text: it.label, title: it.path });
          b.addEventListener('click', () => go(it.path));
          crumbs.append(b);
        });
        crumbs.scrollLeft = crumbs.scrollWidth;
      };
      const paintList = (msg) => {
        listEl.replaceChildren();
        if (msg) { listEl.append(el('div', { class: 'dk-pk-msg', text: msg })); return; }
        const dirs = st.entries.filter((e) => e.isDirectory);
        const files = st.entries.filter((e) => e.isFile && (mode === 'file' ? !extSet.size || extSet.has(P.extname(e.name).toLowerCase()) : false));
        const otherFiles = mode === 'folder' ? st.entries.filter((e) => e.isFile).length : 0;
        if (!dirs.length && !files.length) {
          listEl.append(el('div', { class: 'dk-pk-msg', text: mode === 'file' ? (extSet.size ? `Nenhum arquivo ${[...extSet].join(' ou ')} nesta pasta.` : 'Esta pasta está vazia.') : 'Nenhuma pasta aqui dentro. Você pode escolher esta mesma, ou criar uma com "Nova pasta".' }));
        }
        for (const d of dirs) {
          const row = el('button', { type: 'button', class: 'dk-pk-row dir', role: 'option', title: d.path, html: TR.html`${icon('folder')}<span class="nm">${d.name}</span>${icon('right')}` });
          row.addEventListener('click', () => go(d.path));
          listEl.append(row);
        }
        for (const f of files) {
          const row = el('button', { type: 'button', class: 'dk-pk-row file' + (st.selected && P.same(st.selected, f.path) ? ' on' : ''), role: 'option', title: f.path, html: TR.html`${icon(/\.(pfx|p12)$/i.test(f.name) ? 'key' : 'doc')}<span class="nm">${f.name}</span>` });
          row.addEventListener('click', () => { st.selected = f.path; listEl.querySelectorAll('.dk-pk-row.on').forEach((x) => x.classList.remove('on')); row.classList.add('on'); refreshFoot(); });
          row.addEventListener('dblclick', () => { st.selected = f.path; pick(); });
          listEl.append(row);
        }
        if (otherFiles) listEl.append(el('div', { class: 'dk-pk-files', text: otherFiles === 1 ? 'e 1 arquivo' : `e ${otherFiles} arquivos` }));
      };
      async function go(path) {
        const seq = ++st.loading;
        listEl.replaceChildren(el('div', { class: 'dk-pk-msg' }, el('span', { class: 'spinner' }), el('span', { text: ' Abrindo…' })));
        let ents;
        try { ents = await withTimeout(fsx.list(path), P.isUnc(path) ? 25000 : 15000); } catch (e) {
          if (seq !== st.loading) return;
          const c = errCode(e);
          st.cwd = P.normalize(path); st.entries = [];
          paintCrumbs(); paintPlaces(); refreshFoot();
          paintList(c === 'ENOENT' ? 'Esta pasta não existe (ou não está conectada agora).' : c === 'EACCES' || c === 'EPERM' ? 'Não tenho permissão para abrir esta pasta.' : c === 'TIMEOUT' ? 'A pasta demorou demais para responder.' : 'Não consegui abrir esta pasta.');
          choose.disabled = true;
          return;
        }
        if (seq !== st.loading) return;
        st.cwd = P.normalize(path);
        st.entries = ents.filter((e) => !hiddenName(e.name)).sort((a, b) => collator.compare(a.name, b.name));
        if (mode === 'file' && st.selected && !P.inside(st.selected, st.cwd)) st.selected = null;
        LS.set(lastKey, st.cwd);
        paintCrumbs(); paintPlaces(); paintList(); refreshFoot();
      }
      function setTab(k) {
        st.tab = k;
        Object.entries(tabBtns).forEach(([kk, b]) => { b.classList.toggle('on', kk === k); b.setAttribute('aria-selected', String(kk === k)); });
        net.hidden = k !== 'rede';
        paintPlaces();
        const list = st.places[k] || [];
        if (k === 'rede') {
          if (!(st.cwd && kindOf(st.cwd) === 'rede')) { st.cwd = null; st.entries = []; paintCrumbs(); paintList(isWin() ? 'Escreva acima o endereço da pasta da rede e clique em "Abrir".' : 'Escolha uma pasta da rede acima, ou escreva o caminho dela.'); refreshFoot(); }
          setTimeout(() => { try { netInput.focus(); } catch { /* ignore */ } }, 30);
        } else if (k === 'nuvem') {
          if (list.length) go(list[0].path); else { st.cwd = null; st.entries = []; paintCrumbs(); paintList(' '); listEl.replaceChildren(); refreshFoot(); }
        } else if (!st.cwd || kindOf(st.cwd) !== 'local') {
          go((list.find((x) => x.label === 'Documentos') || list[0])?.path || '~');
        }
      }
      async function openNet() {
        let v = netInput.value.trim().replace(/^"|"$/g, '');
        netMsg.textContent = ''; netMsg.className = 'dk-pk-netmsg';
        if (!v) { netMsg.textContent = 'Escreva o endereço da pasta.'; netMsg.classList.add('err'); return; }
        if (/^smb:\/\//i.test(v)) { netMsg.textContent = desk.platform === 'darwin' ? 'No Mac, conecte a pasta pelo Finder (menu Ir › Conectar ao Servidor). Depois ela aparece aqui embaixo.' : 'Escreva no formato \\\\SERVIDOR\\pasta.'; netMsg.classList.add('err'); return; }
        if (isWin()) {
          v = v.replace(/\//g, '\\');
          if (!/^\\\\[^\\/:*?"<>|\s][^\\/:*?"<>|]*\\[^\\/:*?"<>|]+/.test(v) && !/^[A-Za-z]:\\/.test(v)) {
            netMsg.textContent = 'O endereço da rede começa com duas barras invertidas. Exemplo: \\\\SERVIDOR\\Contabil'; netMsg.classList.add('err'); return;
          }
        } else if (!v.startsWith('/')) { netMsg.textContent = 'Escreva o caminho completo, começando com /'; netMsg.classList.add('err'); return; }
        netMsg.replaceChildren(el('span', { class: 'spinner' }), el('span', { text: ' Procurando a pasta na rede…' }));
        netGo.disabled = true;
        let okDir = false;
        try { okDir = await withTimeout(fsx.isDir(v), 25000); } catch { okDir = false; }
        netGo.disabled = false;
        if (!okDir) { netMsg.textContent = 'Não consegui abrir essa pasta. Confira se o endereço está certo e se este computador está ligado na rede da empresa.'; netMsg.className = 'dk-pk-netmsg err'; return; }
        netMsg.textContent = '';
        rememberNet(P.normalize(v));
        const nv = P.normalize(v);
        if (!st.places.rede.some((x) => P.same(x.path, nv))) st.places.rede = [...st.places.rede, { label: netLabel(nv), path: nv, icon: 'server' }];
        go(v);
      }
      netGo.addEventListener('click', openNet);
      netInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); openNet(); } });
      upBtn.addEventListener('click', () => { if (st.cwd) go(P.dirname(st.cwd)); });
      newBtn.addEventListener('click', async () => {
        if (!st.cwd) return;
        let name = '', hint = `A pasta vai ficar dentro de "${labelOf(st.cwd)}".`;
        for (;;) {
          name = await ui().prompt({ title: 'Nova pasta', label: 'Nome da nova pasta', placeholder: 'Ex.: Certidões 2026', ok: 'Criar pasta', value: name, hint });
          if (name == null) return;
          name = name.trim().replace(/[. ]+$/g, '');
          if (!name) { hint = 'Escreva um nome para a pasta.'; continue; }
          if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) { hint = 'O nome não pode ter estes sinais: < > : " / \\ | ? * — troque ou apague e tente de novo.'; continue; }
          if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) { hint = 'Esse nome é reservado pelo Windows. Escolha outro.'; continue; }
          break;
        }
        const target = P.join(st.cwd, name);
        try {
          if (await fsx.exists(target)) { toast('Já existe uma pasta com esse nome aqui. Abri ela para você.', { kind: 'info' }); go(target); return; }
          await fsx.ensureDir(target);
          toast('Pasta criada.', { kind: 'ok' });
          go(target);
        } catch (e) { toast(desk.friendlyError(e), { kind: 'err' }); }
      });
      function pick() {
        if (mode === 'file') {
          if (!st.selected) return;
          result = { path: st.selected, name: P.basename(st.selected) };
        } else {
          if (!st.cwd) return;
          result = { path: st.cwd, label: labelOf(st.cwd), kind: kindOf(st.cwd) };
        }
        m.close('action');
      }
      choose.addEventListener('click', pick);
      refreshFoot();

      (async () => {
        try {
          await desk.ready;
          if (!desk.demo && !(await desk.ensureAccess())) { m.close('dismiss'); return; }
          const [loc, cloud, netp] = await Promise.all([localPlaces(), cloudPlaces(), netPlaces()]);
          st.places = { local: loc, nuvem: cloud, rede: unique([...netp.map((x) => x.path)]).map((p) => ({ label: P.basename(p), path: p, icon: 'server' })) };
          let s0 = start ? (start.path || start) : (LS.get(lastKey) || '');
          if (s0 && mode === 'file' && !(await fsx.isDir(s0))) s0 = P.dirname(s0);
          if (s0 && (await withTimeout(fsx.isDir(s0), 8000).catch(() => false))) {
            const k = P.isUnc(s0) ? 'rede' : st.places.nuvem.some((x) => P.inside(s0, x.path)) ? 'nuvem' : 'local';
            st.tab = k;
            Object.entries(tabBtns).forEach(([kk, b]) => { b.classList.toggle('on', kk === k); b.setAttribute('aria-selected', String(kk === k)); });
            net.hidden = k !== 'rede';
            if (k === 'rede') netInput.value = s0;
            await go(s0);
          } else setTab('local');
        } catch (e) {
          console.warn('[desk] picker', e?.message || e);
          paintList(desk.friendlyError(e));
        }
      })();
    });
  }
  desk.pickFolder = async (o = {}) => { await desk.ready; if (!desk.available && !desk.demo) return null; return openPicker({ ...o, mode: 'folder' }); };
  desk.pickFile = async (o = {}) => { await desk.ready; if (!desk.available && !desk.demo) return null; return openPicker({ ...o, mode: 'file' }); };

  /* ================================================================== status helper */
  desk.status = () => ({ available: desk.available, demo: desk.demo, platform: desk.platform, engineRunning: desk.demo ? true : real.alive });
})();
