/* Task REC — TR.auth: first run, login, session, team. Views 'setup', 'login', 'team'.
 * Owner: data node. See docs/CONTRACTS.md §5 and SPEC §4.
 *
 * TR.auth.ready → Promise<member|null> ; current() → member|null (never carries the password hash)
 * isAdmin() ; require() → Promise<member> (shows 'setup' when the team is empty, else 'login')
 * logout() ; changePassword(old, new) ; memberName(id) ; members() (cached list, sync)
 * team.list() / add({name, login, dept, role, password}) / update(id, patch) / deactivate(id) /
 *   reactivate(id) / resetPassword(id, newPassword)   (admin only; at least one active admin kept)
 * Passwords: PBKDF2-SHA256 (WebCrypto), 210 000 iterations, 16-byte salt → team/{id}.pw.
 * Session: localStorage 'taskrec.session' {memberId, at, startedAt}; expires after 12 h without use.
 * Emits bus 'auth:changed' {member}.
 */
(() => {
  const TR = (window.TR = window.TR || {});
  const SESSION_KEY = 'taskrec.session';
  const IDLE_MS = 12 * 60 * 60 * 1000;
  const ITER = 210000;
  const MIN_PW = 8;
  const S = () => TR.store;
  const U = () => TR.data._ui;
  const now = () => Date.now();
  const fail = (code, message) => ({ code, message });
  const log = (a, o) => (TR.audit && TR.audit.log ? TR.audit.log(a, o) : Promise.resolve(false));
  const q = (s) => '“' + String(s ?? '') + '”';

  /* =================================================================== crypto */
  const b64 = (u8) => btoa(String.fromCharCode(...u8));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  async function derive(password, salt, iter) {
    if (!crypto || !crypto.subtle) throw fail('no_crypto', 'Este navegador não consegue proteger senhas. Abra o Task REC pelo aplicativo instalado.');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password).normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
    return new Uint8Array(bits);
  }
  async function hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await derive(password, salt, ITER);
    return { alg: 'pbkdf2-sha256', iter: ITER, salt: b64(salt), hash: b64(hash) };
  }
  async function verifyPassword(password, rec) {
    if (!rec || rec.alg !== 'pbkdf2-sha256' || !rec.salt || !rec.hash) return false;
    const got = await derive(password, unb64(rec.salt), rec.iter || ITER);
    const want = unb64(rec.hash);
    if (got.length !== want.length) return false;
    let d = 0; for (let i = 0; i < got.length; i++) d |= got[i] ^ want[i];
    return d === 0;
  }
  const WORDS = ['sol', 'mar', 'rio', 'lua', 'azul', 'verde', 'casa', 'gato', 'bola', 'flor', 'pera', 'caju', 'mel', 'vento', 'ponte', 'trem', 'livro', 'mesa', 'barco', 'nuvem', 'pedra', 'folha', 'praia', 'serra'];
  function provisionalPassword() {
    const r = crypto.getRandomValues(new Uint32Array(3));
    return `${WORDS[r[0] % WORDS.length]}-${String(1000 + (r[1] % 9000))}-${WORDS[r[2] % WORDS.length]}`;
  }

  /* =================================================================== members */
  const PUBLIC = ['id', 'name', 'login', 'dept', 'role', 'active', 'createdAt', 'createdBy', 'lastLoginAt', 'mustChange', 'updatedAt'];
  const pub = (m) => { if (!m) return null; const o = {}; for (const k of PUBLIC) if (m[k] !== undefined) o[k] = m[k]; return o; };
  const normLogin = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, '').replace(/\.{2,}/g, '.').slice(0, 40);
  const initials = (name) => { const p = String(name || '?').trim().split(/\s+/); return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase(); };
  const teamCache = new Map();
  let teamWatchOff = null;
  async function readTeam() {
    const list = await S().list('team');
    teamCache.clear();
    for (const m of list) teamCache.set(m.id, m);
    return list;
  }
  const sortTeam = (a) => a.sort((x, y) => (!!y.active - !!x.active) || String(x.name || '').localeCompare(String(y.name || ''), 'pt-BR'));
  const activeAdmins = (list, exceptId) => list.filter((m) => m.active && m.role === 'admin' && m.id !== exceptId);
  function suggestLogin(name, taken) {
    const parts = normLogin(name).split('.').filter(Boolean);
    if (!parts.length) return '';
    const cands = [parts[0], parts.length > 1 ? parts[0] + '.' + parts[parts.length - 1] : null].filter(Boolean);
    for (const c of cands) if (!taken.has(c)) return c;
    for (let i = 2; i < 99; i++) if (!taken.has(parts[0] + i)) return parts[0] + i;
    return parts[0] + Date.now().toString(36).slice(-3);
  }
  function checkPassword(pw, pw2) {
    if (!pw || String(pw).length < MIN_PW) return `A senha precisa ter pelo menos ${MIN_PW} letras ou números.`;
    if (pw2 !== undefined && pw !== pw2) return 'As duas senhas não estão iguais. Digite de novo, com calma.';
    return null;
  }

  /* =================================================================== session */
  let cur = null;
  const waiters = [];
  const readSession = () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; } };
  const writeSession = (s) => { try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* ignore */ } };
  const clearSession = () => { try { localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ } };
  let lastTouch = 0;
  function touch(force) {
    if (!cur) return;
    const t = now();
    if (!force && t - lastTouch < 60000) return;
    lastTouch = t;
    const s = readSession();
    if (s && s.memberId === cur.id) writeSession({ ...s, at: t });
  }
  function setCurrent(m) {
    cur = m ? pub(m) : null;
    TR.bus && TR.bus.emit('auth:changed', { member: cur });
  }
  function watchTeam() {
    if (teamWatchOff) return;
    teamWatchOff = S().watch('team', (list) => {
      teamCache.clear();
      for (const m of list) teamCache.set(m.id, m);
      if (cur) {
        const m = teamCache.get(cur.id);
        if (!m || !m.active) { localLogout('Seu acesso ao Task REC foi desativado por um administrador.'); return; }
        const p = pub(m);
        if (JSON.stringify(p) !== JSON.stringify(cur)) setCurrent(m);
      }
    });
  }
  /** The boot (99-boot) reacts to 'auth:changed' {member:null} by showing the login; without it we do. */
  const navigateToAuth = () => { if (!(TR.boot && typeof TR.boot.login === 'function')) showAuthView(); };
  function localLogout(message) {
    clearSession();
    const had = !!cur;
    setCurrent(null);
    if (had) {
      if (message) U().toast(message, { kind: 'info', ms: 6000 });
      navigateToAuth();
    }
  }
  function expireIfIdle() {
    if (!cur) return;
    const s = readSession();
    if (!s || s.memberId !== cur.id) return localLogout();
    if (now() - (s.at || 0) > IDLE_MS) localLogout('Por segurança, saímos da sua conta depois de 12 horas sem uso. É só entrar de novo.');
  }
  ['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, () => touch(false), { capture: true, passive: true }));
  setInterval(expireIfIdle, 60000);
  window.addEventListener('storage', (e) => {
    if (e.key !== SESSION_KEY) return;
    const s = readSession();
    if (!s && cur) localLogout();
    else if (s && (!cur || s.memberId !== cur.id)) {
      const m = teamCache.get(s.memberId);
      if (m && m.active) { setCurrent(m); resolveWaiters(); }
    }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') expireIfIdle(); });

  async function restore() {
    await S().ready;
    const s = readSession();
    if (!s || !s.memberId) return null;
    if (now() - (s.at || 0) > IDLE_MS) { clearSession(); return null; }
    let m = null;
    try { m = await S().get('team/' + S().safeSeg(s.memberId)); } catch (e) { console.warn('[TR.auth] restore', e); }
    if (!m || !m.active) { clearSession(); return null; }
    setCurrent({ ...m, id: s.memberId });
    touch(true);
    return cur;
  }
  function resolveWaiters() {
    const w = waiters.splice(0);
    for (const r of w) r(cur);
    return w.length;
  }
  async function showAuthView(params) {
    let empty = true;
    try { empty = (await readTeam()).length === 0; } catch (e) { console.warn('[TR.auth]', e); }
    U().go(empty ? 'setup' : 'login', params || {});
  }
  async function finishLogin(m, { setup } = {}) {
    const t = now();
    writeSession({ memberId: m.id, at: t, startedAt: t });
    lastTouch = t;
    try { await S().update('team/' + m.id, { lastLoginAt: t }); } catch (e) { console.warn('[TR.auth] lastLoginAt', e); }
    setCurrent({ ...m, lastLoginAt: t });
    watchTeam();
    if (!setup) log('auth.login', { targetType: 'member', targetId: m.id, targetName: m.name, summary: 'entrou no Task REC' });
    const n = resolveWaiters();
    // Whoever awaited require() (the boot) navigates; if nobody waited, go home ourselves.
    if (!n) setTimeout(() => U().go('areas'), 0);
  }

  /* =================================================================== API */
  const auth = (TR.auth = TR.auth || {});
  auth.hashPassword = hashPassword; // exposed for tests; never log the input
  auth.verifyPassword = verifyPassword;
  auth.provisionalPassword = provisionalPassword;
  auth.normLogin = normLogin;
  auth.initials = initials;
  auth.MIN_PW = MIN_PW;
  auth.current = () => cur;
  auth.isAdmin = () => !!(cur && cur.role === 'admin' && cur.active !== false);
  auth.memberName = (id) => (id === 'sistema' || !id ? 'O Task REC' : teamCache.get(id)?.name || 'Alguém que saiu da equipe');
  auth.members = () => sortTeam(Array.from(teamCache.values()).map(pub));
  auth.ready = restore().then((m) => { if (m) watchTeam(); return m; }, (e) => { console.error('[TR.auth] ready', e); return null; });
  auth.require = async () => {
    await auth.ready;
    if (cur) return cur;
    return new Promise((resolve) => { waiters.push(resolve); showAuthView(); });
  };
  auth.logout = () => {
    if (!cur) { clearSession(); navigateToAuth(); return; }
    localLogout();
  };

  /** First run: company + first admin. */
  auth.setup = async ({ company, name, login, dept, password }) => {
    await S().ready;
    const id = TR.uid('m');
    const lg = normLogin(login || name);
    if (!String(company || '').trim()) throw fail('field:company', 'Escreva o nome da empresa.');
    if (!String(name || '').trim()) throw fail('field:name', 'Escreva o seu nome.');
    if (!lg) throw fail('field:login', 'Escolha um usuário (só letras e números, sem espaço).');
    const pwErr = checkPassword(password); if (pwErr) throw fail('field:password', pwErr);
    const pw = await hashPassword(password);
    await S().modify('cfg/app', async (c) => {
      const team = await S().list('team');
      if (team.length) throw fail('already', 'O Task REC desta empresa já foi configurado. Entre com o seu usuário e senha.');
      return { ...(c || {}), clientName: String(company).trim(), createdAt: (c && c.createdAt) || now(), setupBy: id, setupAt: now() };
    }, { lease: true });
    const m = { name: String(name).trim(), login: lg, dept: String(dept || '').trim(), role: 'admin', pw, active: true, createdAt: now(), createdBy: id, lastLoginAt: null };
    await S().set('team/' + id, m);
    teamCache.set(id, { id, ...m });
    TR.bus && TR.bus.emit('cfg:changed', await S().get('cfg/app'));
    await finishLogin({ id, ...m }, { setup: true });
    log('auth.setup', { targetType: 'cfg', targetId: 'app', targetName: String(company).trim(), summary: 'configurou o Task REC para a empresa' });
    return cur;
  };

  const attempts = new Map(); // login -> {n, until}
  /** Returns {member} or {mustChange: member} (then call completeFirstAccess). Throws {code, message}. */
  auth.login = async (login, password) => {
    await S().ready;
    const lg = normLogin(login);
    if (!lg) throw fail('field:login', 'Digite o seu usuário.');
    if (!password) throw fail('field:password', 'Digite a sua senha.');
    const a = attempts.get(lg) || { n: 0, until: 0 };
    if (a.until > now()) throw fail('locked', `Muitas tentativas seguidas. Espere ${Math.ceil((a.until - now()) / 1000)} segundos e tente de novo, com calma.`);
    const team = await readTeam();
    if (!team.length) throw fail('empty', 'Ainda não há ninguém cadastrado. Vamos começar pela configuração.');
    const m = team.find((x) => x.login === lg);
    if (!m) throw fail('field:login', `Não encontramos o usuário ${q(lg)}. Confira se digitou certo — ele costuma ser o seu nome, como “rebeca” ou “rebeca.souza”.`);
    if (!(await verifyPassword(password, m.pw))) {
      a.n += 1; if (a.n >= 5) { a.until = now() + 30000; a.n = 0; }
      attempts.set(lg, a);
      throw fail('field:password', 'A senha não confere. Tente de novo com calma — letras maiúsculas e minúsculas fazem diferença.');
    }
    attempts.delete(lg);
    if (!m.active) throw fail('inactive', 'Este acesso foi desativado. Fale com o administrador do Task REC da sua empresa.');
    if (m.mustChange) return { mustChange: pub(m) };
    await finishLogin(m);
    return { member: cur };
  };
  /** First access with a provisional password: the person creates their own. */
  auth.completeFirstAccess = async (memberId, provisional, newPw, newPw2) => {
    const m = await S().get('team/' + memberId);
    if (!m || !(await verifyPassword(provisional, m.pw))) throw fail('field:password', 'A senha provisória não confere. Comece de novo.');
    const e = checkPassword(newPw, newPw2); if (e) throw fail('field:new', e);
    if (newPw === provisional) throw fail('field:new', 'Escolha uma senha diferente da provisória.');
    const pw = await hashPassword(newPw);
    await S().update('team/' + memberId, { pw, mustChange: false, updatedAt: now() });
    const fresh = { ...m, id: memberId, pw, mustChange: false };
    teamCache.set(memberId, fresh);
    await finishLogin(fresh);
    log('auth.password', { targetType: 'member', targetId: memberId, targetName: m.name, summary: 'criou a própria senha no primeiro acesso' });
    return cur;
  };
  auth.changePassword = async (oldPw, newPw, newPw2) => {
    if (!cur) throw fail('auth', 'Entre primeiro.');
    const m = await S().get('team/' + cur.id);
    if (!m || !(await verifyPassword(oldPw, m.pw))) throw fail('field:old', 'A senha atual não confere.');
    const e = checkPassword(newPw, newPw2); if (e) throw fail('field:new', e);
    await S().update('team/' + cur.id, { pw: await hashPassword(newPw), mustChange: false, updatedAt: now() });
    log('auth.password', { targetType: 'member', targetId: cur.id, targetName: cur.name, summary: 'trocou a própria senha' });
    return true;
  };

  const requireAdmin = () => { if (!auth.isAdmin()) throw fail('forbidden', 'Só quem é administrador pode mudar a equipe.'); };
  const team = (auth.team = {
    async list() { return sortTeam((await readTeam()).map(pub)); },
    async add({ name, login, dept, role = 'member', password }) {
      requireAdmin();
      const list = await readTeam();
      const nm = String(name || '').trim();
      if (!nm) throw fail('field:name', 'Escreva o nome da pessoa.');
      const lg = normLogin(login || suggestLogin(nm, new Set(list.map((x) => x.login))));
      if (!lg) throw fail('field:login', 'Escolha um usuário (só letras e números, sem espaço).');
      if (list.some((x) => x.login === lg)) throw fail('field:login', `Já existe alguém com o usuário ${q(lg)}. Escolha outro, por exemplo ${q(suggestLogin(nm + ' ' + (dept || '2'), new Set(list.map((x) => x.login))))}.`);
      const e = checkPassword(password); if (e) throw fail('field:password', e);
      const id = TR.uid('m');
      const m = { name: nm, login: lg, dept: String(dept || '').trim(), role: role === 'admin' ? 'admin' : 'member', pw: await hashPassword(password),
        mustChange: true, active: true, createdAt: now(), createdBy: cur.id, lastLoginAt: null };
      await S().set('team/' + id, m);
      teamCache.set(id, { id, ...m });
      log('team.add', { targetType: 'member', targetId: id, targetName: nm, summary: m.role === 'admin' ? 'adicionou como administrador' : 'adicionou à equipe' });
      return pub({ id, ...m });
    },
    async update(id, patch = {}) {
      requireAdmin();
      const list = await readTeam();
      const m = list.find((x) => x.id === id);
      if (!m) throw fail('not_found', 'Pessoa não encontrada.');
      const p = {};
      if ('name' in patch) { p.name = String(patch.name || '').trim(); if (!p.name) throw fail('field:name', 'Escreva o nome da pessoa.'); }
      if ('dept' in patch) p.dept = String(patch.dept || '').trim();
      if ('login' in patch) {
        p.login = normLogin(patch.login);
        if (!p.login) throw fail('field:login', 'Escolha um usuário (só letras e números, sem espaço).');
        if (list.some((x) => x.login === p.login && x.id !== id)) throw fail('field:login', `Já existe alguém com o usuário ${q(p.login)}.`);
      }
      if ('role' in patch) {
        p.role = patch.role === 'admin' ? 'admin' : 'member';
        if (m.role === 'admin' && p.role !== 'admin' && m.active && !activeAdmins(list, id).length) throw fail('last_admin', 'Sempre precisa existir pelo menos um administrador ativo. Torne outra pessoa administradora antes.');
      }
      const changes = [];
      if (p.name !== undefined && p.name !== m.name) changes.push('mudou o nome para ' + q(p.name));
      if (p.login !== undefined && p.login !== m.login) changes.push('mudou o usuário para ' + q(p.login));
      if (p.dept !== undefined && p.dept !== (m.dept || '')) changes.push('mudou o departamento para ' + q(p.dept || '—'));
      if (p.role !== undefined && p.role !== m.role) changes.push(p.role === 'admin' ? 'tornou administrador' : 'tirou de administrador');
      if (!changes.length) return pub(m);
      await S().update('team/' + id, { ...p, updatedAt: now() });
      const next = { ...m, ...p };
      teamCache.set(id, next);
      if (cur && cur.id === id) setCurrent(next);
      log('team.update', { targetType: 'member', targetId: id, targetName: next.name, summary: changes.join(', ') });
      return pub(next);
    },
    async deactivate(id) {
      requireAdmin();
      if (cur && cur.id === id) throw fail('self', 'Você não pode desativar o seu próprio acesso. Peça para outro administrador.');
      const list = await readTeam();
      const m = list.find((x) => x.id === id);
      if (!m) throw fail('not_found', 'Pessoa não encontrada.');
      if (m.role === 'admin' && !activeAdmins(list, id).length) throw fail('last_admin', 'Sempre precisa existir pelo menos um administrador ativo.');
      await S().update('team/' + id, { active: false, updatedAt: now() });
      teamCache.set(id, { ...m, active: false });
      log('team.deactivate', { targetType: 'member', targetId: id, targetName: m.name, summary: 'desativou o acesso' });
      return true;
    },
    async reactivate(id) {
      requireAdmin();
      const m = await S().get('team/' + id);
      if (!m) throw fail('not_found', 'Pessoa não encontrada.');
      await S().update('team/' + id, { active: true, updatedAt: now() });
      teamCache.set(id, { ...m, id, active: true });
      log('team.reactivate', { targetType: 'member', targetId: id, targetName: m.name, summary: 'reativou o acesso' });
      return true;
    },
    async resetPassword(id, newPw) {
      requireAdmin();
      const e = checkPassword(newPw); if (e) throw fail('field:password', e);
      const m = await S().get('team/' + id);
      if (!m) throw fail('not_found', 'Pessoa não encontrada.');
      await S().update('team/' + id, { pw: await hashPassword(newPw), mustChange: true, updatedAt: now() });
      log('team.reset', { targetType: 'member', targetId: id, targetName: m.name, summary: 'criou uma senha provisória' });
      return true;
    },
    // 'remove' maps to deactivate: history keeps pointing at the person.
    async remove(id) { return team.deactivate(id); },
  });

  /* =================================================================== small form kit */
  function field(label, control, hint) {
    const f = TR.el('div', { class: 'field' }, TR.el('label', { text: label }), control);
    if (control.id) f.firstChild.setAttribute('for', control.id);
    if (hint) f.append(TR.el('div', { class: 'hint', text: hint }));
    f.append(TR.el('div', { class: 'err', hidden: true }));
    return f;
  }
  function setErr(f, msg) {
    if (!f) return;
    const e = f.querySelector('.err');
    f.classList.toggle('invalid', !!msg);
    if (e) { e.textContent = msg || ''; e.hidden = !msg; }
  }
  const input = (o) => TR.el('input', { class: 'input', autocomplete: 'off', spellcheck: 'false', ...o });
  function pwInput(o) {
    const i = input({ type: 'password', ...o });
    const b = TR.el('button', { type: 'button', class: 'dt-eye', text: 'Mostrar', 'aria-label': 'Mostrar senha' });
    b.addEventListener('click', () => { const s = i.type === 'password'; i.type = s ? 'text' : 'password'; b.textContent = s ? 'Esconder' : 'Mostrar'; i.focus(); });
    const w = TR.el('div', { class: 'dt-pw' }, i, b);
    w.input = i;
    return w;
  }
  const DEPTS = ['Contábil', 'Fiscal', 'DP / RH', 'Financeiro', 'Administrativo', 'Societário', 'Diretoria'];
  function deptList() {
    let dl = document.getElementById('dt-depts');
    if (!dl) { dl = TR.el('datalist', { id: 'dt-depts' }, DEPTS.map((d) => TR.el('option', { value: d }))); document.body.append(dl); }
    return 'dt-depts';
  }
  /** The app's own messages as they are; platform errors (English, technical) in pt-BR via TR.store. */
  const userMsg = (e) => (TR.store?.userMessage ? TR.store.userMessage(e) : 'Algo deu errado. Tente de novo.');
  function showErr(fields, box, e) {
    const code = (e && e.code) || '';
    const msg = userMsg(e);
    if (code.startsWith('field:') && fields[code.slice(6)]) { setErr(fields[code.slice(6)], msg); fields[code.slice(6)].querySelector('input')?.focus(); return; }
    if (box) { box.textContent = msg; box.hidden = false; }
    else U().toast(msg, { kind: 'err', ms: 6000 });
  }
  const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = on ? label : btn.dataset.label; };
  auth._form = { field, setErr, input, pwInput, showErr, deptList };

  function authShell(root, cls) {
    document.getElementById('app')?.classList.add('no-header');
    const wrap = TR.el('div', { class: 'dt-auth ' + (cls || '') });
    const brand = TR.el('div', { class: 'dt-auth-brand' });
    brand.innerHTML = U().logo('lg');
    wrap.append(brand);
    installCard(wrap);
    root.append(wrap);
    return wrap;
  }
  /** Web viewer (no desktop): say it under the logo, with the install button (SPEC §3, guide step 5). */
  function installCard(wrap) {
    const D = TR.desk;
    if (!D || !D.ready) return;
    const card = TR.el('div', { class: 'banner dt-auth-install', role: 'note', hidden: true });
    wrap.append(card);
    Promise.race([D.ready, TR.sleep(5000).then(() => null)]).then(async (st) => {
      if (!card.isConnected) return;
      if (!st || st.available) { card.remove(); return; }
      const btnBox = TR.el('div', { class: 'row' });
      card.append(TR.el('span', { class: 'bi', html: U().icon('monitor') }),
        TR.el('div', { class: 'bt' },
          TR.el('b', { text: 'Você está vendo o Task REC no navegador.' }),
          TR.el('span', { text: 'Para gravar e executar tarefas, instale o aplicativo no computador:' })),
        btnBox);
      card.hidden = false;
      try { if (D.installButton) await D.installButton(btnBox); } catch (e) { console.error('[TR.auth] install button', e); }
      if (!btnBox.childElementCount) btnBox.remove();
    }).catch((e) => { console.error('[TR.auth] install card', e); card.remove(); });
  }
  const leaveAuth = () => document.getElementById('app')?.classList.remove('no-header');
  function localNote() {
    if (TR.store.mode !== 'local') return null;
    return TR.el('p', { class: 'dt-auth-foot dim', text: 'Modo local: os dados ficam guardados só neste computador.' });
  }

  /* =================================================================== view: setup */
  const setupOffs = [];
  U().view('setup', {
    render(root) {
      const wrap = authShell(root, 'wide');
      const card = TR.el('form', { class: 'dt-auth-card card', novalidate: true });
      card.append(
        TR.el('h1', { class: 'serif dt-auth-title', text: 'Vamos começar' }),
        TR.el('p', { class: 'muted dt-auth-lede', text: 'Primeiro, vamos cadastrar a sua empresa e você, que vai ser o administrador do Task REC. Leva um minuto.' }),
      );
      const f = {};
      const company = input({ id: 'su-company', placeholder: 'Ex.: Horizonte Contabilidade', value: TR.preset?.clientName || '', autocomplete: 'organization' });
      const name = input({ id: 'su-name', placeholder: 'Ex.: Rebeca Souza', autocomplete: 'name' });
      const login = input({ id: 'su-login', placeholder: 'Ex.: rebeca', autocapitalize: 'none' });
      const dept = input({ id: 'su-dept', placeholder: 'Ex.: Contábil', list: deptList() });
      const pw = pwInput({ id: 'su-pw', autocomplete: 'new-password' });
      const pw2 = pwInput({ id: 'su-pw2', autocomplete: 'new-password' });
      f.company = field('Nome da empresa', company, 'Aparece no topo das telas.');
      f.name = field('Seu nome', name);
      f.login = field('Usuário', login, 'É o que você digita para entrar. Sugerimos um a partir do seu nome — pode trocar.');
      f.dept = field('Departamento', dept, 'Onde você trabalha. Ex.: Contábil, Fiscal, DP.');
      f.password = field('Senha', pw, `Pelo menos ${MIN_PW} letras ou números. Uma frase curta que só você saiba é ótima.`);
      f.password2 = field('Repita a senha', pw2);
      let loginTouched = false;
      login.addEventListener('input', () => { loginTouched = !!login.value; });
      name.addEventListener('input', () => { if (!loginTouched) login.value = suggestLogin(name.value, new Set()); });
      const grid = TR.el('div', { class: 'dt-grid2' }, f.login, f.dept, f.password, f.password2);
      const note = TR.el('div', { class: 'notebox neutral dt-auth-note' });
      note.innerHTML = String(TR.html`${TR.raw(U().icon('users'))}<div>Como <b>administrador</b>, você cadastra as outras pessoas da equipe, configura o cofre de senhas e as configurações. Todo mundo vê todas as áreas e tarefas — o login serve para registrar <b>quem mudou o quê</b>.</div>`);
      const box = TR.el('div', { class: 'dt-alert', hidden: true, role: 'alert' });
      const btn = TR.el('button', { type: 'submit', class: 'btn btn-primary btn-lg btn-block', text: 'Criar e entrar', 'data-label': 'Criar e entrar' });
      card.append(TR.el('div', { class: 'dt-grid2' }, f.company, f.name), grid, note, box, btn);
      // a Viewer cannot write: say so before they fill the form (the banner on top explains how to fix it)
      const readOnly = () => {
        if (!S().readOnly) return;
        box.textContent = 'Com acesso só para ver, não dá para fazer a primeira configuração daqui. Quem administra precisa liberar o seu acesso para usar — ou abrir o Task REC e configurar primeiro.';
        box.classList.add('info'); box.hidden = false;
        btn.disabled = true;
      };
      readOnly();
      const offRo = TR.bus ? TR.bus.on('store:readonly', () => { if (btn.isConnected) readOnly(); }) : null;
      setupOffs.push(() => offRo && offRo());
      card.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        Object.values(f).forEach((x) => setErr(x, '')); box.hidden = true;
        const e2 = checkPassword(pw.input.value, pw2.input.value);
        if (e2) { setErr(pw.input.value.length < MIN_PW ? f.password : f.password2, e2); return; }
        busy(btn, true, 'Preparando…');
        try {
          await auth.setup({ company: company.value, name: name.value, login: login.value || name.value, dept: dept.value, password: pw.input.value });
          U().toast(`Pronto, ${cur.name.split(' ')[0]}! O Task REC está configurado.`, { kind: 'ok' });
        } catch (e) {
          if (e && e.code === 'already') { U().toast(e.message, { kind: 'info', ms: 6000 }); U().go('login'); return; }
          showErr(f, box, e);
        } finally { if (btn.isConnected) { busy(btn, false, 'x'); if (S().readOnly) btn.disabled = true; } }
      });
      wrap.append(card);
      const ln = localNote(); if (ln) wrap.append(ln);
      setTimeout(() => (company.value ? name : company).focus(), 0);
    },
    leave() { setupOffs.splice(0).forEach((f) => f()); leaveAuth(); },
  });

  /* =================================================================== view: login */
  U().view('login', {
    render(root, params = {}) {
      const wrap = authShell(root);
      const company = TR.el('p', { class: 'dt-auth-company muted' });
      wrap.querySelector('.dt-auth-brand').after(company);
      TR.data.cfg.get().then((c) => { company.textContent = c.clientName || ''; }).catch(() => {});
      const card = TR.el('form', { class: 'dt-auth-card card', novalidate: true });
      wrap.append(card);
      const step1 = () => {
        card.innerHTML = '';
        const f = {};
        const login = input({ id: 'li-login', placeholder: 'Ex.: rebeca', autocapitalize: 'none', autocomplete: 'username', value: params.login || '' });
        const pw = pwInput({ id: 'li-pw', autocomplete: 'current-password' });
        f.login = field('Usuário', login);
        f.password = field('Senha', pw);
        const box = TR.el('div', { class: 'dt-alert', hidden: true, role: 'alert' });
        const btn = TR.el('button', { type: 'submit', class: 'btn btn-primary btn-lg btn-block', text: 'Entrar', 'data-label': 'Entrar' });
        const forgot = TR.el('button', { type: 'button', class: 'link dt-forgot', text: 'Esqueci minha senha' });
        forgot.addEventListener('click', forgotModal);
        card.append(TR.el('h1', { class: 'serif dt-auth-title', text: 'Entrar' }), TR.el('p', { class: 'muted dt-auth-lede', text: 'Digite o seu usuário e a sua senha.' }), f.login, f.password, box, btn, forgot);
        card.onsubmit = async (ev) => {
          ev.preventDefault();
          Object.values(f).forEach((x) => setErr(x, '')); box.hidden = true;
          busy(btn, true, 'Entrando…');
          try {
            const r = await auth.login(login.value, pw.input.value);
            if (r.mustChange) return step2(r.mustChange, pw.input.value);
          } catch (e) {
            if (e && e.code === 'empty') { U().go('setup'); return; }
            showErr(f, box, e);
          } finally { if (btn.isConnected) busy(btn, false, 'x'); }
        };
        if (params.message) { box.textContent = params.message; box.hidden = false; box.classList.add('info'); }
        setTimeout(() => (login.value ? pw.input : login).focus(), 0);
      };
      const step2 = (m, provisional) => {
        card.innerHTML = '';
        const f = {};
        const a = pwInput({ id: 'fa-pw', autocomplete: 'new-password' });
        const b = pwInput({ id: 'fa-pw2', autocomplete: 'new-password' });
        f.new = field('Nova senha', a, `Pelo menos ${MIN_PW} letras ou números. Só você vai saber.`);
        f.new2 = field('Repita a nova senha', b);
        const box = TR.el('div', { class: 'dt-alert', hidden: true, role: 'alert' });
        const btn = TR.el('button', { type: 'submit', class: 'btn btn-primary btn-lg btn-block', text: 'Salvar e entrar', 'data-label': 'Salvar e entrar' });
        card.append(TR.el('h1', { class: 'serif dt-auth-title', text: `Olá, ${String(m.name || '').split(' ')[0]}!` }),
          TR.el('p', { class: 'muted dt-auth-lede', text: 'Você entrou com uma senha provisória. Agora crie a sua própria senha — é ela que você vai usar daqui para a frente.' }),
          f.new, f.new2, box, btn);
        card.onsubmit = async (ev) => {
          ev.preventDefault();
          Object.values(f).forEach((x) => setErr(x, '')); box.hidden = true;
          const e2 = checkPassword(a.input.value, b.input.value);
          if (e2) { setErr(a.input.value.length < MIN_PW ? f.new : f.new2, e2); return; }
          busy(btn, true, 'Salvando…');
          try { await auth.completeFirstAccess(m.id, provisional, a.input.value, b.input.value); U().toast('Senha criada. Bem-vindo ao Task REC!', { kind: 'ok' }); }
          catch (e) { showErr(f, box, e); }
          finally { if (btn.isConnected) busy(btn, false, 'x'); }
        };
        setTimeout(() => a.input.focus(), 0);
      };
      step1();
      wrap.append(TR.el('p', { class: 'dt-auth-foot muted', text: 'Cada pessoa da equipe tem o próprio usuário. Assim, tudo o que muda fica registrado com o nome de quem fez.' }));
      const ln = localNote(); if (ln) wrap.append(ln);
    },
    leave: leaveAuth,
  });
  async function forgotModal() {
    const admins = (await readTeam().catch(() => [])).filter((m) => m.active && m.role === 'admin').map((m) => m.name);
    const body = TR.el('div', { class: 'stack' },
      TR.el('p', { text: 'Sem problema, isso acontece. Por segurança, ninguém consegue ver a sua senha — nem o administrador.' }),
      TR.el('p', { text: admins.length ? `Peça para ${admins.length > 1 ? 'um dos administradores' : 'o administrador'} (${admins.join(', ')}) criar uma senha provisória para você.` : 'Peça para o administrador do Task REC criar uma senha provisória para você.' }),
      TR.el('p', { class: 'muted', text: 'Ele faz assim: Equipe → no seu nome, ⋯ → “Criar senha provisória”. Depois você entra com ela e cria uma senha nova.' }));
    U().modal({ title: 'Esqueci minha senha', body, actions: [{ label: 'Entendi', kind: 'primary' }] });
  }

  /* =================================================================== view: team */
  const ROLE = { admin: 'Administrador', member: 'Membro' };
  function roleChoice(value) {
    const wrap = TR.el('div', { class: 'dt-roles', role: 'radiogroup' });
    const opts = [
      ['member', 'Membro', 'Grava, executa e altera tarefas.'],
      ['admin', 'Administrador', 'Também cadastra pessoas, configura o cofre de senhas e as configurações.'],
    ];
    for (const [v, l, d] of opts) {
      const r = TR.el('input', { type: 'radio', name: 'dt-role', value: v, checked: v === value });
      wrap.append(TR.el('label', { class: 'dt-role' }, r, TR.el('span', {}, TR.el('b', { text: l }), TR.el('small', { text: d }))));
    }
    wrap.get = () => wrap.querySelector('input:checked')?.value || 'member';
    return wrap;
  }
  function credentialsModal(title, m, pw, intro) {
    const pre = TR.el('div', { class: 'dt-cred' },
      TR.el('div', {}, TR.el('span', { class: 'muted', text: 'Usuário' }), TR.el('b', { class: 'mono', text: m.login })),
      TR.el('div', {}, TR.el('span', { class: 'muted', text: 'Senha provisória' }), TR.el('b', { class: 'mono', text: pw })));
    const body = TR.el('div', { class: 'stack' }, TR.el('p', { text: intro }), pre,
      TR.el('p', { class: 'muted small', text: 'Passe esses dados para a pessoa pessoalmente ou por mensagem. No primeiro acesso, o Task REC pede para ela criar uma senha própria. Esta senha provisória não aparece de novo.' }));
    U().modal({ title, body, dismissable: false, actions: [
      { label: 'Copiar', kind: 'ghost', close: false, onClick: async () => { try { await navigator.clipboard.writeText(`Usuário: ${m.login}\nSenha provisória: ${pw}`); U().toast('Copiado.', { kind: 'ok' }); } catch { U().toast('Não deu para copiar. Anote os dados.', { kind: 'err' }); } return false; } },
      { label: 'Pronto', kind: 'primary' },
    ] });
  }
  function memberModal(existing, onDone) {
    const isNew = !existing;
    const f = {};
    const name = input({ placeholder: 'Ex.: Paulo Lima', value: existing?.name || '' });
    const login = input({ placeholder: 'Ex.: paulo', value: existing?.login || '', autocapitalize: 'none' });
    const dept = input({ placeholder: 'Ex.: Fiscal', value: existing?.dept || '', list: deptList() });
    const roles = roleChoice(existing?.role || 'member');
    f.name = field('Nome', name);
    f.login = field('Usuário', login, 'O que a pessoa digita para entrar. Só letras, números e ponto.');
    f.dept = field('Departamento', dept);
    const body = TR.el('form', { class: 'stack dt-member-form', novalidate: true }, f.name, TR.el('div', { class: 'dt-grid2' }, f.login, f.dept),
      TR.el('div', { class: 'field' }, TR.el('label', { text: 'Papel' }), roles));
    let pwInp = null;
    if (isNew) {
      pwInp = input({ value: provisionalPassword(), class: 'input mono' });
      const regen = TR.el('button', { type: 'button', class: 'btn btn-sm', text: 'Gerar outra' });
      regen.addEventListener('click', () => { pwInp.value = provisionalPassword(); });
      f.password = field('Senha provisória', TR.el('div', { class: 'row' }, pwInp, regen), 'A pessoa usa esta senha só no primeiro acesso e depois cria a dela.');
      body.append(f.password);
    }
    const box = TR.el('div', { class: 'dt-alert', hidden: true, role: 'alert' });
    body.append(box);
    let loginTouched = !!existing;
    login.addEventListener('input', () => { loginTouched = true; });
    name.addEventListener('input', () => { if (!loginTouched) login.value = suggestLogin(name.value, new Set(Array.from(teamCache.values()).map((x) => x.login))); });
    const submit = async () => {
      Object.values(f).forEach((x) => setErr(x, '')); box.hidden = true;
      try {
        if (isNew) {
          const m = await team.add({ name: name.value, login: login.value, dept: dept.value, role: roles.get(), password: pwInp.value });
          onDone && onDone();
          setTimeout(() => credentialsModal(`Pronto! ${m.name.split(' ')[0]} já pode entrar`, m, pwInp.value, `${m.name} foi adicionado à equipe como ${ROLE[m.role].toLowerCase()}.`), 50);
        } else {
          await team.update(existing.id, { name: name.value, login: login.value, dept: dept.value, role: roles.get() });
          U().toast('Cadastro atualizado.', { kind: 'ok' });
          onDone && onDone();
        }
        return true;
      } catch (e) { showErr(f, box, e); return false; }
    };
    body.addEventListener('submit', (ev) => { ev.preventDefault(); });
    const m = U().modal({ title: isNew ? 'Adicionar pessoa' : 'Editar cadastro', body, width: 520, actions: [
      { label: 'Cancelar', kind: 'ghost' },
      { label: isNew ? 'Adicionar' : 'Salvar', kind: 'primary', onClick: submit },
    ] });
    return m; // TR.ui.modal focuses the first field itself
  }
  function resetModal(m, onDone) {
    const pwi = input({ value: provisionalPassword(), class: 'input mono' });
    const regen = TR.el('button', { type: 'button', class: 'btn btn-sm', text: 'Gerar outra' });
    regen.addEventListener('click', () => { pwi.value = provisionalPassword(); });
    const fp = field('Senha provisória', TR.el('div', { class: 'row' }, pwi, regen), `${m.name.split(' ')[0]} vai usar esta senha uma vez e depois criar a própria. A senha antiga deixa de funcionar.`);
    const body = TR.el('div', { class: 'stack' }, TR.el('p', { text: `Vamos criar uma senha provisória para ${m.name}.` }), fp);
    U().modal({ title: 'Criar senha provisória', body, width: 480, actions: [
      { label: 'Cancelar', kind: 'ghost' },
      { label: 'Criar senha', kind: 'primary', onClick: async () => {
        setErr(fp, '');
        try { await team.resetPassword(m.id, pwi.value); onDone && onDone(); setTimeout(() => credentialsModal('Senha provisória criada', m, pwi.value, `Agora ${m.name.split(' ')[0]} entra com esta senha e cria uma nova.`), 50); return true; }
        catch (e) { setErr(fp, userMsg(e)); return false; }
      } },
    ] });
  }
  U().view('team', {
    render(root) {
      U().header(root);
      const page = TR.el('div', { class: 'page dt-team' });
      root.append(page);
      const back = TR.el('button', { type: 'button' }); back.innerHTML = U().icon('left') + '<span>Áreas</span>';
      back.addEventListener('click', () => U().go('areas'));
      page.append(TR.el('div', { class: 'crumb' }, back));
      const head = TR.el('div', { class: 'page-head' },
        TR.el('div', {}, TR.el('h1', { class: 'serif', text: 'Equipe' }),
          TR.el('p', { class: 'sub', text: 'Quem pode entrar no Task REC. Cada pessoa usa o próprio usuário e senha — assim o histórico mostra quem fez cada mudança.' })));
      page.append(head);
      if (!auth.isAdmin()) {
        page.append(TR.el('div', { class: 'card dt-empty' }, TR.el('p', { text: 'Só quem é administrador pode ver e mudar a equipe.' }), TR.el('p', { class: 'muted', text: 'Se você precisa cadastrar alguém, fale com o administrador do Task REC da sua empresa.' })));
        return;
      }
      const add = TR.el('button', { type: 'button', class: 'btn btn-primary' }); add.innerHTML = U().icon('plus') + '<span>Adicionar pessoa</span>';
      head.append(TR.el('div', { class: 'actions' }, add));
      const list = TR.el('div', { class: 'dt-team-list' });
      const counts = TR.el('p', { class: 'section-title' });
      page.append(counts, list);
      const draw = (members) => {
        list.innerHTML = '';
        const act = members.filter((m) => m.active);
        counts.textContent = `${act.length} ${act.length === 1 ? 'pessoa ativa' : 'pessoas ativas'}` + (members.length > act.length ? ` · ${members.length - act.length} desativada${members.length - act.length > 1 ? 's' : ''}` : '');
        for (const m of members) {
          const row = TR.el('div', { class: 'dt-member card' + (m.active ? '' : ' off'), 'data-id': m.id });
          const av = TR.el('div', { class: 'avatar lg dt-av', text: initials(m.name) });
          const info = TR.el('div', { class: 'grow' },
            TR.el('div', { class: 'row dt-mname' }, TR.el('b', { text: m.name }), cur && cur.id === m.id ? TR.el('span', { class: 'badge', text: 'Você' }) : null),
            TR.el('div', { class: 'muted small', text: [m.login, m.dept].filter(Boolean).join(' · ') }));
          const role = TR.el('span', { class: 'chip' + (m.role === 'admin' ? ' accent' : ''), text: ROLE[m.role] || 'Membro' });
          const st = TR.el('span', { class: 'chip ' + (m.active ? 'ok' : ''), text: m.active ? 'Ativo' : 'Desativado' });
          const last = TR.el('span', { class: 'dim small dt-last', text: m.lastLoginAt ? 'Último acesso ' + TR.fmt.rel(m.lastLoginAt) : 'Ainda não entrou' });
          const more = TR.el('button', { type: 'button', class: 'btn btn-icon btn-ghost', 'aria-label': 'Mais opções para ' + m.name }); more.innerHTML = U().icon('more');
          more.addEventListener('click', () => U().menu(more, [
            { label: 'Editar cadastro', icon: 'doc', onClick: () => memberModal(m, refresh) },
            { label: 'Criar senha provisória', icon: 'key', onClick: () => resetModal(m, refresh) },
            '-',
            m.active
              ? { label: 'Desativar acesso', icon: 'lock', danger: true, disabled: cur && cur.id === m.id, onClick: () => deactivate(m) }
              : { label: 'Reativar acesso', icon: 'refresh', onClick: () => reactivate(m) },
          ]));
          row.append(av, info, role, st, last, more);
          list.append(row);
        }
      };
      const refresh = async () => { try { draw(await team.list()); } catch (e) { U().toast(TR.store.errorText(e), { kind: 'err' }); } };
      const deactivate = async (m) => {
        const ok = await U().confirm({ title: `Desativar o acesso de ${m.name}?`, text: `${m.name.split(' ')[0]} não vai conseguir mais entrar no Task REC. Tudo o que fez continua no histórico, e você pode reativar quando quiser.`, ok: 'Sim, desativar', danger: true });
        if (!ok) return;
        try { await team.deactivate(m.id); U().toast('Acesso desativado.', { kind: 'ok' }); refresh(); } catch (e) { U().toast(userMsg(e), { kind: 'err', ms: 6000 }); }
      };
      const reactivate = async (m) => {
        const ok = await U().confirm({ title: `Reativar o acesso de ${m.name}?`, text: `${m.name.split(' ')[0]} volta a poder entrar com o mesmo usuário e a mesma senha de antes.`, ok: 'Sim, reativar' });
        if (!ok) return;
        try { await team.reactivate(m.id); U().toast('Acesso reativado.', { kind: 'ok' }); refresh(); } catch (e) { U().toast(userMsg(e), { kind: 'err' }); }
      };
      add.addEventListener('click', () => memberModal(null, refresh));
      list.append(TR.el('div', { class: 'dt-loading', html: TR.raw(U().spinner('Carregando a equipe…')) }));
      refresh();
    },
  });
})();
