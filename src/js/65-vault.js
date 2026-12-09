/* Task REC — cofre de senhas (Bitwarden). Owner: vault. SPEC §8 ; CONTRACTS §9 (TR.vault) and §7 (vault.* engine commands).
 *
 * TR.vault.open()                         → view 'vault' (admin: guided conversation + management; others: a kind page)
 * TR.vault.status({refresh=true})         → Promise<{configured, unlocked, loggedIn, installed, email, orgId, orgName,
 *                                            serverUrl, items, available, demo}>  (never starts the engine just to look)
 * TR.vault.ensureUnlocked({reason})       → Promise<boolean>  modal "Abrir o cofre": first time e-mail + senha mestra
 *                                            (+ two-step code), later only the senha mestra. Session lives only in the engine.
 * TR.vault.pickItem({kind, title})        → Promise<{id, bwItemId, label, site, kind, members}|null>
 * TR.vault.canUse(itemId, memberId?)      → boolean (sync, from the metadata cache; memberId defaults to the current person)
 * TR.vault.items() → metadata list (copy) ; TR.vault.lock() ; TR.vault.newItem({kind}) (admin) ; TR.vault.unlocked (getter)
 * Bus: 'vault:status' {unlocked, configured, loggedIn} whenever one of them changes.
 *
 * Ids: the Task REC metadata id IS the Bitwarden item id (doc vaultitems/{bwItemId}), so task.access.vaultItemId and
 *   step.secret.itemId go straight to the engine (vault.fill, browser.open clientCert.passphraseItemId).
 * Secrets (master password, 2-step codes, site passwords, organization API key) are typed only in the secure modals
 *   (type=password, autocomplete off, no <form>), read at the moment of the engine call, cleared right after and when the
 *   modal closes. They never reach the db, the audit log, the chat, the console or a Claude prompt. The free-question chat
 *   refuses to send text that looks like a password.
 * The open vault belongs to the person who typed the senha mestra: when the Task REC user changes (or logs out) it is
 *   locked, and a vault opened by someone else counts as closed (ensureUnlocked locks it and asks for the person's own).
 * Demo mode (no desktop app): every vault.* command is simulated here (2-step code, organizations, collections, members,
 *   organization API) and the desk simulator's vault state is kept in step. The demo's config and password list stay in
 *   this browser (never in the shared db or the audit log), so trying the demo never changes the office's real vault.
 * The organization API key goes only to the Bitwarden server this computer is logged in to (vault.status, i.e. bw's own
 *   config), never to vault/cfg.serverUrl: that doc is shared and any member who can write could point it elsewhere.
 */
(() => {
  'use strict';
  const TR = (window.TR = window.TR || {});
  const V = (TR.vault = TR.vault || {});
  const el = (...a) => TR.el(...a);
  const icon = (n, c) => (TR.ui?.icon ? TR.ui.icon(n, c) : TR.raw(''));
  const toast = (t, o) => { try { TR.ui?.toast?.(t, o); } catch { /* ui not ready */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const later = (fn) => setTimeout(fn, 0);
  const LS = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };
  const E = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
  const meNow = () => { try { return TR.auth?.current?.() || null; } catch { return null; } };
  const isAdmin = () => { try { return TR.ui?.isAdmin ? TR.ui.isAdmin() : !!TR.auth?.isAdmin?.(); } catch { return false; } };
  const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
  const validEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || '').trim());
  const hostOf = (u) => { try { return new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u).host.replace(/^www\./, ''); } catch { return String(u || ''); } };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const joinNames = (a) => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' e ' + a[a.length - 1]);
  /** Only the error code is ever logged: never arguments, messages or values. */
  const logErr = (where, e) => { try { console.warn('[vault]', where, (e && e.code) || 'erro'); } catch { /* ignore */ } };

  /* =================================================================== constants and copy */
  const LINK = {
    pricing: 'https://bitwarden.com/pricing/business/',
    register: 'https://vault.bitwarden.com/#/register',
    registerEU: 'https://vault.bitwarden.eu/#/register',
  };
  const SERVERS = [
    { id: 'us', url: 'https://vault.bitwarden.com', label: 'Bitwarden — Estados Unidos (o mais comum)' },
    { id: 'eu', url: 'https://vault.bitwarden.eu', label: 'Bitwarden — Europa' },
    { id: 'self', url: '', label: 'Servidor próprio da empresa' },
  ];
  const KINDS = {
    login: { label: 'Login de site', short: 'Login', icon: 'key', user: 'Usuário (o login do site)', userPh: 'Ex.: contabilidade.empresa', pass: 'Senha do site', sitePh: 'Ex.: https://portal.prefeitura.sp.gov.br', namePh: 'Ex.: Portal da Prefeitura' },
    govbr: { label: 'Conta gov.br', short: 'gov.br', icon: 'id', user: 'CPF da conta gov.br', userPh: 'Ex.: 123.456.789-09', pass: 'Senha do gov.br', sitePh: 'https://sso.acesso.gov.br', namePh: 'Ex.: gov.br da Maria (sócia)' },
    'cert-a1': { label: 'Certificado digital A1', short: 'Certificado A1', icon: 'shield', user: '', userPh: '', pass: 'Senha do certificado (do arquivo .pfx)', sitePh: 'Ex.: https://www.nfse.gov.br (opcional)', namePh: 'Ex.: Certificado A1 da empresa' },
  };
  const COLL_PREFIX = 'Task REC · ';
  const MASTER_MIN = 12; // Bitwarden's minimum master password length (used by the demo only)
  const SECURE_TEXT = 'O que você digita aqui vai direto para o cofre: não aparece na conversa, não vai para o Claude e não fica guardado no Task REC.';

  const FRIENDLY = {
    UNAVAILABLE: 'O cofre só funciona no Task REC instalado no computador.',
    VAULT_NOT_INSTALLED: 'O programa do cofre (Bitwarden) ainda não está instalado neste computador.',
    VAULT_NOT_LOGGED: 'O cofre ainda não foi conectado neste computador.',
    VAULT_LOCKED: 'O cofre está fechado. Abra o cofre com a senha mestra.',
    VAULT_OFFLINE: 'Não consegui falar com o Bitwarden. Confira a internet e tente de novo.',
    TIMEOUT: 'O Bitwarden demorou demais para responder. Tente de novo.',
    API_NOT_CONNECTED: 'A chave da organização não está mais conectada. Vamos conectar de novo.',
    ENGINE_STOPPED: 'O motor do Task REC parou. Tente de novo: ele liga sozinho.',
    SETUP_NEEDED: 'Este computador ainda não foi preparado. Abra “Preparando este computador” e tente de novo.',
    VAULT_AUTH: 'E-mail ou senha mestra incorretos. Confira e tente de novo com calma.',
    CODE_INVALID: 'Esse código não foi aceito. Ele pode ter expirado.',
    NO_PENDING: 'O pedido de código expirou. Comece de novo.',
    API_AUTH: 'A chave da organização não foi aceita. Confira o client_id e o client_secret no Admin Console.',
    API_ERROR: 'O Bitwarden recusou o pedido.',
    NOT_FOUND: 'Não encontrei isso no cofre. Pode ter sido apagado.',
    BAD_ARGS: 'Faltou alguma informação. Confira os campos.',
    VAULT_ERROR: 'O Bitwarden respondeu com um erro. Tente de novo.',
  };
  // the engine's vault.* errors already come with a pt-BR sentence written for the person (never a secret)
  const OWN_MSG = /^(VAULT_|API_|CODE_|NEED_|NO_PENDING$|NOT_FOUND$|BAD_ARGS$|TIMEOUT$)/;
  /** pt-BR sentence for an error. Engine messages are already pt-BR and never carry a secret. */
  function friendly(e) {
    const c = (e && e.code) || '';
    const m = e && typeof e.message === 'string' ? e.message : '';
    if (m && !/^[A-Z][A-Z_]{2,}\b/.test(m) && (OWN_MSG.test(c) || /[áéíóúãõçê]|\bnão\b|\bo\b|\ba\b/i.test(m))) return m;
    if (FRIENDLY[c]) return FRIENDLY[c];
    return TR.desk?.friendlyError ? TR.desk.friendlyError(e) : 'Algo não deu certo. Tente de novo.';
  }

  /* =================================================================== illustrations (static, trusted markup) */
  const F = 'Inter,Segoe UI,Arial,sans-serif';
  const SV = (w, h, inner) => `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${inner}</svg>`;
  const T = (x, y, s, txt, fill = '#1f2937', w = 400, anchor = 'start') => `<text x="${x}" y="${y}" font-size="${s}" font-weight="${w}" fill="${fill}" font-family="${F}" text-anchor="${anchor}">${TR.esc(txt)}</text>`;
  const HL = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="none" stroke="#E5121B" stroke-width="2.4"/>`;
  const R = (x, y, w, h, fill, rx = 4, stroke = 'none') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}"/>`;
  const BW = '#175ddc';
  const WIN = (inner, url = '') => SV(240, 140, `${R(1, 1, 238, 138, '#f5f7fa', 9, '#3a3a3a')}<path d="M1 10a9 9 0 0 1 9-9h220a9 9 0 0 1 9 9v11H1z" fill="#e2e6ec"/>`
    + `<circle cx="11" cy="11" r="2.6" fill="#ff6159"/><circle cx="19.5" cy="11" r="2.6" fill="#ffbd2e"/><circle cx="28" cy="11" r="2.6" fill="#28c941"/>${R(40, 5.5, 150, 11, '#fff', 5.5)}${T(46, 13.6, 6.5, url, '#6b7280')}${inner}`);
  const BWBAR = (title = 'Bitwarden') => `${R(1, 21, 238, 16, BW, 0)}<path d="M9 25h7v4.5c0 2.6-1.8 4-3.5 4.6-1.7-.6-3.5-2-3.5-4.6z" fill="#fff"/>${T(20, 32, 7.5, title, '#fff', 600)}`;
  const NAV = (items, on) => R(1, 37, 56, 102, '#e9edf3', 0) + items.map((t, i) => `${i === on ? R(4, 42 + i * 15, 50, 12, '#d5def0', 3) : ''}${T(8, 50.5 + i * 15, 6.6, t, i === on ? BW : '#374151', i === on ? 600 : 400)}`).join('');
  const BTN = (x, y, w, txt, fill = BW, ink = '#fff') => `${R(x, y, w, 13, fill, 4)}${T(x + w / 2, y + 9, 6.6, txt, ink, 600, 'middle')}`;
  const FIELD = (x, y, w, label, val = '', valInk = '#111827') => `${T(x, y, 6.2, label, '#6b7280')}${R(x, y + 3, w, 13, '#fff', 3, '#cbd2dc')}${val ? T(x + 4, y + 12, 6.8, val, valInk) : ''}`;
  const PIC = {
    pricing: () => WIN(`${BWBAR('Planos para empresas')}`
      + [['Grátis', 'sem custo', 1], ['Teams', 'por pessoa', 0], ['Enterprise', 'empresas grandes', 0]].map(([n, s, on], i) => {
        const x = 12 + i * 75;
        return `${R(x, 46, 66, 82, '#fff', 6, on ? BW : '#d5dbe4')}${T(x + 33, 64, 8.5, n, '#111827', 700, 'middle')}${T(x + 33, 76, 6.2, s, '#6b7280', 400, 'middle')}`
          + `${R(x + 10, 84, 46, 3, '#e5e7eb', 1.5)}${R(x + 10, 91, 38, 3, '#e5e7eb', 1.5)}${BTN(x + 8, 106, 50, 'Começar', on ? BW : '#eef2f7', on ? '#fff' : BW)}`;
      }).join('') + HL(10, 44, 70, 86), 'bitwarden.com/pricing/business'),
    register: () => WIN(`${BWBAR('Criar conta')}${FIELD(30, 52, 180, 'E-mail da empresa', 'admin@suaempresa.com.br')}${FIELD(30, 78, 180, 'Seu nome', 'Paula Lima')}${BTN(30, 106, 180, 'Continuar')}${HL(27, 52, 186, 20)}`, 'vault.bitwarden.com/#/register'),
    master: () => WIN(`${BWBAR('Senha mestra')}${FIELD(30, 52, 180, 'Senha mestra (12 ou mais caracteres)', '••••••••••••••')}${FIELD(30, 78, 180, 'Digite de novo', '••••••••••••••')}`
      + `<path d="M36 112l6-10 6 10z" fill="#f59e0b"/>${T(39.5, 110.5, 6, '!', '#fff', 700)}${T(52, 111, 6.8, 'Se esquecer, ninguém recupera.', '#b45309', 600)}${HL(27, 52, 186, 20)}`, 'vault.bitwarden.com'),
    neworg: () => WIN(`${BWBAR('Cofres')}${NAV(['Cofres', 'Enviar', 'Ferramentas'], 0)}${BTN(64, 44, 80, '+ Nova organização')}${HL(61, 41, 86, 19)}`
      + `${FIELD(66, 74, 160, 'Nome da organização', 'Nome da sua empresa')}${FIELD(66, 102, 160, 'Plano', 'Grátis')}`, 'vault.bitwarden.com'),
    members: () => WIN(`${BWBAR('Admin Console')}${NAV(['Cofres', 'Membros', 'Grupos', 'Relatórios', 'Configurações'], 1)}${BTN(160, 44, 72, '+ Convidar membro')}${HL(157, 41, 78, 19)}`
      + [0, 1, 2].map((i) => `${R(64, 66 + i * 20, 168, 16, '#fff', 3, '#e5e7eb')}<circle cx="73" cy="${74 + i * 20}" r="4.5" fill="#c7d2fe"/>${R(82, 71 + i * 20, 50 - i * 8, 4, '#d1d5db', 2)}`).join(''), 'vault.bitwarden.com/#/organizations'),
    invite: () => WIN(`${BWBAR('Admin Console')}${R(40, 42, 160, 92, '#fff', 6, '#cbd2dc')}${T(48, 55, 7.5, 'Convidar membro', '#111827', 700)}${FIELD(48, 64, 144, 'E-mail', 'ana@suaempresa.com.br')}`
      + `<circle cx="52" cy="99" r="3.2" fill="${BW}"/>${T(59, 101.5, 6.6, 'Usuário', '#111827', 600)}<circle cx="100" cy="99" r="3.2" fill="none" stroke="#9ca3af"/>${T(107, 101.5, 6.6, 'Administrador', '#6b7280')}${BTN(140, 116, 52, 'Salvar')}${HL(45, 64, 150, 20)}`, 'vault.bitwarden.com/#/organizations'),
    collections: () => WIN(`${BWBAR('Admin Console')}${R(40, 42, 160, 92, '#fff', 6, '#cbd2dc')}${T(48, 55, 6.8, 'Função', '#6b7280')}${T(78, 55, 6.8, 'Coleções', BW, 700)}${R(78, 57, 30, 1.6, BW, 0)}`
      + `${R(48, 66, 7, 7, BW, 1.5)}<path d="M49.5 69.5l1.6 1.6 2.8-3" stroke="#fff" stroke-width="1.2" fill="none"/>${T(60, 72, 6.8, 'Task REC · Ana', '#111827', 600)}${T(150, 72, 6.2, 'Pode ver', '#374151')}`
      + `${R(48, 82, 7, 7, '#fff', 1.5, '#9ca3af')}${T(60, 88, 6.8, 'Task REC · Bruno', '#6b7280')}${BTN(140, 116, 52, 'Salvar')}${HL(45, 62, 150, 15)}`, 'vault.bitwarden.com/#/organizations'),
    mail: () => SV(240, 140, `${R(1, 1, 238, 138, '#f5f7fa', 9, '#3a3a3a')}${R(50, 26, 140, 88, '#fff', 6, '#cbd2dc')}<path d="M50 32l70 44 70-44" fill="none" stroke="#cbd2dc" stroke-width="2"/>`
      + `${T(120, 70, 7.2, 'Convite para a organização', '#111827', 700, 'middle')}${BTN(85, 84, 70, 'Aceitar convite')}${HL(82, 81, 76, 19)}`),
    settings: () => WIN(`${BWBAR('Admin Console')}${NAV(['Cofres', 'Membros', 'Relatórios', 'Configurações', '  Informações', '  Assinatura'], 3)}${HL(3, 102, 52, 14)}`
      + `${T(66, 52, 8, 'Informações da organização', '#111827', 700)}${FIELD(66, 62, 160, 'Nome', 'Nome da sua empresa')}${FIELD(66, 90, 160, 'E-mail de cobrança', 'financeiro@suaempresa.com.br')}`, 'vault.bitwarden.com/#/organizations'),
    apikey: () => WIN(`${BWBAR('Admin Console')}${NAV(['Cofres', 'Membros', 'Relatórios', 'Configurações'], 3)}${T(66, 52, 8, 'Chave de API', '#111827', 700)}`
      + `${R(66, 58, 160, 3, '#e5e7eb', 1.5)}${R(66, 65, 130, 3, '#e5e7eb', 1.5)}${R(66, 72, 145, 3, '#e5e7eb', 1.5)}${BTN(66, 84, 76, 'Ver chave de API')}${HL(63, 81, 82, 19)}${BTN(150, 84, 76, 'Trocar chave', '#eef2f7', BW)}`, 'vault.bitwarden.com/#/organizations'),
    apifields: () => WIN(`${BWBAR('Chave de API')}${FIELD(30, 50, 180, 'client_id', 'organization.3f2b8c1e-…')}${FIELD(30, 78, 180, 'client_secret', '••••••••••••••••••••')}${HL(27, 50, 186, 48)}`
      + `${T(30, 118, 6.6, 'Copie os dois e cole no formulário seguro.', '#374151')}`, 'vault.bitwarden.com/#/organizations'),
    safe: () => SV(240, 140, `${R(1, 1, 238, 138, '#141414', 12)}<g transform="translate(64 18)">${R(0, 0, 112, 100, '#2b2b2b', 12, '#444')}${R(9, 9, 94, 82, '#222', 8, '#3a3a3a')}`
      + `<circle cx="56" cy="50" r="24" fill="#1a1a1a" stroke="#5a5a5a" stroke-width="3"/><circle cx="56" cy="50" r="6" fill="#E5121B"/>`
      + [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<line x1="56" y1="${50 - 18}" x2="56" y2="${50 - 22}" stroke="#777" stroke-width="2" transform="rotate(${a} 56 50)"/>`).join('')
      + `${R(98, 38, 6, 24, '#555', 2)}${R(14, 100, 16, 8, '#333', 2)}${R(82, 100, 16, 8, '#333', 2)}</g>`
      + `<g transform="translate(176 22)"><path d="M14 0l14 5v10c0 9-6 15-14 18C6 30 0 24 0 15V5z" fill="#1f7a46"/><path d="M8 15l4.5 4.5L21 11" stroke="#fff" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>`
      + `<g transform="translate(22 78)" fill="#ececec"><circle cx="9" cy="9" r="8" fill="none" stroke="#ececec" stroke-width="3"/><rect x="16" y="7.5" width="20" height="3" rx="1.5"/><rect x="29" y="9" width="3" height="7" rx="1"/><rect x="34" y="9" width="3" height="5" rx="1"/></g>`),
    noai: () => SV(48, 48, `<rect x="9" y="12" width="30" height="24" rx="7" fill="none" stroke="currentColor" stroke-width="2.4"/><line x1="24" y1="6" x2="24" y2="12" stroke="currentColor" stroke-width="2.4"/><circle cx="24" cy="5" r="2.2" fill="currentColor"/>`
      + `<circle cx="18" cy="24" r="3" fill="currentColor"/><circle cx="30" cy="24" r="3" fill="currentColor"/><line x1="6" y1="40" x2="42" y2="8" stroke="#E5121B" stroke-width="3.2" stroke-linecap="round"/>`),
  };

  /* =================================================================== engine calls (+ demo simulator) */
  const DEMO_KEY = 'taskrec.vault.demo';
  const demo = {
    st: { loggedIn: false, unlocked: false, email: null, serverUrl: 'https://vault.bitwarden.com', pending: null, verified: new Set(), collections: [], items: new Map(), seq: 0, api: false, apiMembers: null },
    mirror() {
      const sv = TR.desk?.sim?.vault;
      if (sv) { sv.loggedIn = this.st.loggedIn; sv.unlocked = this.st.unlocked; sv.email = this.st.email; }
      // like the real CLI, the login survives a restart (the vault comes back locked); the demo keeps no passwords
      const s = this.st;
      LS.set(DEMO_KEY, JSON.stringify({ loggedIn: s.loggedIn, email: s.email, serverUrl: s.serverUrl, verified: [...s.verified], collections: s.collections, items: [...s.items.values()], seq: s.seq, apiMembers: s.apiMembers }));
    },
    load() {
      if (this.loaded) return;
      this.loaded = true;
      try {
        const o = JSON.parse(LS.get(DEMO_KEY) || 'null');
        if (!o) return;
        Object.assign(this.st, { loggedIn: !!o.loggedIn, unlocked: false, email: o.email || null, serverUrl: o.serverUrl || this.st.serverUrl, verified: new Set(o.verified || []),
          collections: Array.isArray(o.collections) ? o.collections : [], items: new Map((o.items || []).map((i) => [i.id, i])), seq: o.seq || 0, apiMembers: o.apiMembers || null });
      } catch { /* start clean */ }
    },
    need() {
      if (!this.st.loggedIn) throw E('VAULT_NOT_LOGGED', FRIENDLY.VAULT_NOT_LOGGED);
      if (!this.st.unlocked) throw E('VAULT_LOCKED', FRIENDLY.VAULT_LOCKED);
    },
    orgName() { try { return TR.ui?.cfg?.()?.clientName || 'Empresa Exemplo'; } catch { return 'Empresa Exemplo'; } },
    async call(cmd, a) {
      const f = this.cmds[cmd];
      if (!f) return TR.desk.engine.call(cmd, a); // not a vault command: the desk simulator answers
      this.load();
      if (cmd !== 'vault.lock') await sleep(cmd === 'vault.login' || cmd === 'vault.unlock' || cmd === 'vault.code' ? 450 : 180);
      const r = f.call(this, a || {});
      this.mirror();
      return r;
    },
    cmds: {
      'vault.status'() { const s = this.st; return { installed: true, loggedIn: s.loggedIn, unlocked: s.unlocked, email: s.email, serverUrl: s.serverUrl, apiConnected: s.api, pending: s.pending ? s.pending.stage : null, demo: true }; },
      'vault.login'(a) {
        const s = this.st;
        if (a.code && s.pending) return this.cmds['vault.code'].call(this, { code: a.code });
        const email = String(a.email || '').trim();
        const n = typeof a.password === 'string' ? a.password.length : 0; // only the length is looked at; the value is dropped here
        if (!email || !n) throw E('BAD_ARGS', 'Informe o e-mail e a senha mestra do Bitwarden.');
        if (!validEmail(email) || n < MASTER_MIN) throw E('VAULT_AUTH', 'E-mail ou senha mestra incorretos. Confira e tente de novo com calma. (Na demonstração, qualquer senha mestra com 12 caracteres ou mais funciona.)');
        if (a.serverUrl) s.serverUrl = String(a.serverUrl);
        if (s.loggedIn && s.email && s.email.toLowerCase() === email.toLowerCase()) { s.unlocked = true; return { loggedIn: true, unlocked: true, email }; }
        s.loggedIn = false; s.unlocked = false;
        if (!s.verified.has(email.toLowerCase())) {
          s.pending = { email, stage: '2fa' };
          throw E('NEED_2FA', 'O Bitwarden pediu o código de verificação em duas etapas. Abra o aplicativo autenticador (ou o e-mail) e digite o código.', { stage: '2fa' });
        }
        s.loggedIn = true; s.unlocked = true; s.email = email;
        return { loggedIn: true, unlocked: true, email };
      },
      'vault.code'(a) {
        const s = this.st;
        if (!s.pending) throw E('NO_PENDING', 'Não há um login esperando código. Comece a conexão de novo.');
        const p = s.pending; s.pending = null;
        if (!/^\d{6}$/.test(String(a.code || '').trim())) throw E('CODE_INVALID', 'Esse código não foi aceito. Ele pode ter expirado. Vamos tentar de novo.');
        s.verified.add(p.email.toLowerCase());
        s.loggedIn = true; s.unlocked = true; s.email = p.email;
        return { loggedIn: true, unlocked: true, email: p.email };
      },
      'vault.unlock'(a) {
        const s = this.st;
        if (!s.loggedIn) throw E('VAULT_NOT_LOGGED', FRIENDLY.VAULT_NOT_LOGGED);
        const n = typeof a.password === 'string' ? a.password.length : 0;
        if (!n) throw E('BAD_ARGS', 'Digite a senha mestra.');
        if (n < MASTER_MIN) throw E('VAULT_AUTH', 'A senha mestra não confere. Tente de novo com calma. (Na demonstração, qualquer senha mestra com 12 caracteres ou mais funciona.)');
        s.unlocked = true;
        return { unlocked: true };
      },
      'vault.lock'() { this.st.unlocked = false; return { unlocked: false }; },
      'vault.logout'() { Object.assign(this.st, { loggedIn: false, unlocked: false, email: null, pending: null }); return { loggedIn: false }; },
      'vault.sync'() { this.need(); return { synced: true, at: Date.now() }; },
      'vault.orgs'() { this.need(); return [{ id: 'org-demo', name: this.orgName() }]; },
      'vault.collections'(a) { this.need(); return this.st.collections.filter((c) => !a.orgId || c.organizationId === a.orgId).map((c) => ({ ...c })); },
      'vault.createCollection'(a) {
        this.need();
        if (!a.orgId || !a.name) throw E('BAD_ARGS', 'Informe a organização e o nome da coleção.');
        const c = { id: 'col-demo-' + (++this.st.seq), name: String(a.name), organizationId: String(a.orgId) };
        this.st.collections.push(c);
        return { ...c };
      },
      'vault.members'() { this.need(); return (this.cmds['vault.api.members'].call({ ...this, st: { ...this.st, api: true } }) || []).map((m) => ({ id: m.id, email: m.email, name: m.name, status: m.status, type: m.type })); },
      'vault.items'(a) {
        this.need();
        return [...this.st.items.values()].filter((i) => !a.orgId || i.organizationId === a.orgId)
          .map((i) => ({ id: i.id, name: i.name, uri: i.uri, username: i.username, collectionIds: i.collectionIds.slice(), organizationId: i.organizationId, type: 1, hasPassword: i.hasPassword, hasTotp: false, revisionDate: new Date(i.at).toISOString() }));
      },
      'vault.createItem'(a) {
        this.need();
        if (!a.name) throw E('BAD_ARGS', 'Dê um nome para a senha (ex.: “Portal da Prefeitura”).');
        const ids = (a.collectionIds || []).map(String);
        if (a.orgId && !ids.length) throw E('BAD_ARGS', 'Escolha pelo menos uma pessoa que pode usar esta senha.');
        const id = 'demo-item-' + (++this.st.seq) + '-' + Math.random().toString(36).slice(2, 6);
        // the password itself is dropped: the demo only remembers that there is one
        this.st.items.set(id, { id, name: String(a.name), uri: a.uri ? String(a.uri) : null, username: a.username ? String(a.username) : null, collectionIds: ids, organizationId: a.orgId || null, hasPassword: !!a.password, at: Date.now() });
        return { id };
      },
      'vault.updateItem'(a) {
        this.need();
        const i = this.st.items.get(a.id);
        if (!i) throw E('NOT_FOUND', 'Não encontrei esse item no cofre. Ele pode ter sido apagado.');
        if (a.name != null) i.name = String(a.name);
        if (a.uri !== undefined) i.uri = a.uri ? String(a.uri) : null;
        if (a.username !== undefined) i.username = a.username ? String(a.username) : null;
        if (a.password) i.hasPassword = true;
        i.at = Date.now();
        return { id: i.id };
      },
      'vault.deleteItem'(a) { this.need(); this.st.items.delete(a.id); return { deleted: true }; },
      'vault.setItemCollections'(a) {
        this.need();
        if (!a.id || !a.orgId) throw E('BAD_ARGS', 'Faltou o item ou a organização.');
        let i = this.st.items.get(a.id);
        if (!i) { i = { id: a.id, name: 'Senha', uri: null, username: null, collectionIds: [], organizationId: a.orgId, hasPassword: true, at: Date.now() }; this.st.items.set(a.id, i); }
        i.collectionIds = (a.collectionIds || []).map(String);
        return { id: a.id, collectionIds: i.collectionIds.slice() };
      },
      'vault.api.connect'(a) {
        if (!a.clientId || !a.clientSecret) throw E('BAD_ARGS', 'Informe o client_id e o client_secret da chave de API da organização.');
        if (!/^organization\./.test(String(a.clientId).trim())) throw E('API_AUTH', 'A chave de API da organização não foi aceita. Confira o client_id e o client_secret no Admin Console.');
        this.st.api = true;
        return { connected: true, apiHost: 'https://api.bitwarden.com' };
      },
      'vault.api.disconnect'() { this.st.api = false; return { connected: false }; },
      'vault.api.status'() { return { connected: !!this.st.api, apiHost: this.st.api ? 'https://api.bitwarden.com' : null }; },
      'vault.api.members'() {
        if (!this.st.api) throw E('API_NOT_CONNECTED', FRIENDLY.API_NOT_CONNECTED);
        if (!this.st.apiMembers) this.st.apiMembers = [{ id: 'om-1', userId: 'u-1', name: meNow()?.name || 'Administrador', email: this.st.email || 'admin@empresa.exemplo', type: 0, status: 2, collections: [] }];
        return this.st.apiMembers.map((m) => ({ ...m, collections: m.collections.slice() }));
      },
      'vault.api.invite'(a) {
        if (!this.st.api) throw E('API_NOT_CONNECTED', FRIENDLY.API_NOT_CONNECTED);
        const email = String(a.email || '').trim();
        if (!validEmail(email)) throw E('BAD_ARGS', 'Esse e-mail não parece válido.');
        this.cmds['vault.api.members'].call(this);
        if (this.st.apiMembers.some((m) => m.email.toLowerCase() === email.toLowerCase())) throw E('API_ERROR', 'O Bitwarden recusou o pedido. (Essa pessoa já foi convidada.)');
        const m = { id: 'om-' + (++this.st.seq), userId: null, name: null, email, type: 2, status: 0, collections: (a.collectionIds || []).map(String) };
        this.st.apiMembers.push(m);
        return { ...m, collections: m.collections.slice() };
      },
      'vault.api.setMemberCollections'(a) {
        if (!this.st.api) throw E('API_NOT_CONNECTED', FRIENDLY.API_NOT_CONNECTED);
        this.cmds['vault.api.members'].call(this);
        const m = this.st.apiMembers.find((x) => x.id === a.memberId);
        if (!m) throw E('NOT_FOUND', 'Não encontrei esse membro na organização.');
        m.collections = (a.collectionIds || []).map(String);
        return { ...m, collections: m.collections.slice() };
      },
    },
  };

  /** Sends a vault.* command to the engine (or to the demo simulator). Never logs arguments. */
  async function call(cmd, args = {}) {
    await TR.desk?.ready;
    if (TR.desk?.demo) return demo.call(cmd, args);
    if (!TR.desk?.available || !TR.desk?.engine?.call) throw E('UNAVAILABLE', FRIENDLY.UNAVAILABLE);
    return TR.desk.engine.call(cmd, args);
  }

  /* =================================================================== where the config and the password list live */
  // Real mode: the office's shared db (TR.data: vault/cfg + vaultitems/*, with the audit log). Demo mode: this browser only
  // (memory + localStorage), so trying the demo never marks the office's vault as configured, never lists passwords that do
  // not exist in Bitwarden and writes nothing to the audit log. Both hold metadata only (never a secret).
  const isDemo = () => !!TR.desk?.demo;
  /** View-only access (a Viewer): nothing about the shared vault can be saved. The demo keeps its data in this browser. */
  const roVault = () => !isDemo() && !!(TR.ui?.readOnly ? TR.ui.readOnly() : TR.store?.readOnly);
  const RO_TEXT = () => TR.store?.READ_ONLY_TEXT || 'Você só tem acesso para ver o Task REC. Peça ao administrador a permissão para usar.';
  const byLabel = (a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'pt-BR');
  const demoData = {
    d: null,
    get() {
      if (this.d) return this.d;
      let o = null;
      try { o = JSON.parse(LS.get(DEMO_KEY + '.data') || 'null'); } catch { /* start clean */ }
      this.d = { cfg: o && typeof o.cfg === 'object' ? o.cfg : null, items: Array.isArray(o?.items) ? o.items : [] };
      return this.d;
    },
    save() { LS.set(DEMO_KEY + '.data', JSON.stringify(this.d)); },
  };
  const vdata = {
    async getCfg() { return isDemo() ? (demoData.get().cfg ? { ...demoData.get().cfg } : null) : (await TR.data?.vault?.getCfg?.()) || null; },
    async listItems() { return isDemo() ? demoData.get().items.map((i) => ({ ...i })).sort(byLabel) : (await TR.data?.vaultItems?.list?.()) || []; },
    canSaveItems: () => isDemo() || !!TR.data?.vaultItems?.save,
    async setCfg(patch, opts) {
      if (!isDemo()) {
        if (!TR.data?.vault?.setCfg) throw E('NO_DATA', 'Não consegui salvar a configuração do cofre.');
        return TR.data.vault.setCfg(patch, opts);
      }
      const d = demoData.get();
      d.cfg = { ...(d.cfg || {}), ...patch, updatedAt: Date.now(), updatedBy: meNow()?.id || null };
      demoData.save();
      return { ...d.cfg };
    },
    async saveItem(o) {
      if (!isDemo()) return TR.data.vaultItems.save(o);
      const d = demoData.get();
      const t = Date.now(), by = meNow()?.id || null;
      const cur = d.items.find((x) => x.id === o.id);
      const next = { ...(cur || { createdAt: t, createdBy: by }), ...o, members: (o.members || []).filter((x) => typeof x === 'string'), updatedAt: t, updatedBy: by };
      d.items = d.items.filter((x) => x.id !== o.id).concat(next);
      demoData.save();
      return { ...next };
    },
    async removeItem(id) {
      if (!isDemo()) return TR.data?.vaultItems?.remove?.(id);
      const d = demoData.get();
      d.items = d.items.filter((x) => x.id !== id);
      demoData.save();
      return true;
    },
  };

  /* =================================================================== state: config, items, live status */
  let cfg = null;
  let items = [];
  let started = null;
  const live = { installed: null, loggedIn: null, unlocked: false, email: null, serverUrl: null };
  const watchers = new Set(); // refresh callbacks of mounted views/cards
  let lastSig = null;
  function refreshViews() { for (const fn of [...watchers]) { try { fn(); } catch (e) { logErr('refresh', e); } } }
  function emitStatus() {
    const sig = `${!!live.unlocked}|${!!cfg?.configured}|${live.loggedIn}`;
    if (sig === lastSig) return;
    lastSig = sig;
    try { TR.bus?.emit('vault:status', { unlocked: !!live.unlocked, configured: !!cfg?.configured, loggedIn: live.loggedIn }); } catch { /* ignore */ }
  }
  function setLive(p) { Object.assign(live, p || {}); emitStatus(); refreshViews(); }
  // who opened the vault on this computer — kept in sessionStorage (a member id, not a secret) so a page reload keeps knowing whose vault is open
  const BY_KEY = 'taskrec.vault.by';
  let unlockedBy = (() => { try { return sessionStorage.getItem(BY_KEY) || null; } catch { return null; } })();
  function setUnlockedBy(id) {
    unlockedBy = id || null;
    try { if (unlockedBy) sessionStorage.setItem(BY_KEY, unlockedBy); else sessionStorage.removeItem(BY_KEY); } catch { /* ignore */ }
  }
  // "open" means open for the person using Task REC now (a vault someone else opened on this computer counts as closed)
  const fromStatus = (s) => ({ installed: s?.installed !== false, loggedIn: !!s?.loggedIn, unlocked: !!s?.unlocked && !!unlockedBy && unlockedBy === meNow()?.id, email: s?.email || null, serverUrl: s?.serverUrl || null });

  function start() {
    if (started) return started;
    started = (async () => {
      try { await TR.store?.ready; } catch { /* store failed: nothing to read */ }
      try { await TR.desk?.ready; } catch { /* desk failed: demo flag stays as it is */ }
      try { cfg = await vdata.getCfg(); } catch (e) { logErr('cfg', e); }
      try { items = await vdata.listItems(); } catch (e) { logErr('items', e); }
      if (!isDemo()) { // the demo's config and list live in this browser only: nothing to watch in the shared db
        try { TR.data?.vault?.watchCfg?.((c) => { cfg = c || null; emitStatus(); refreshViews(); }); } catch (e) { logErr('watchCfg', e); }
        try { TR.data?.vaultItems?.watch?.((a) => { items = Array.isArray(a) ? a : []; refreshViews(); }); } catch (e) { logErr('watchItems', e); }
      }
      emitStatus();
    })();
    return started;
  }
  async function reloadCache() {
    try { cfg = await vdata.getCfg(); } catch (e) { logErr('cfg', e); }
    try { items = await vdata.listItems(); } catch (e) { logErr('items', e); }
    emitStatus(); refreshViews();
  }
  // the session key lives only in the engine: when it stops, the vault is closed
  try { TR.desk?.engine?.on?.('exit', () => setLive({ unlocked: false })); } catch { /* desk missing */ }
  try { TR.bus?.on('engine:status', (d) => { if (d && d.running === false) setLive({ unlocked: false }); }); } catch { /* bus missing */ }
  // another person on this computer must not inherit an open vault: lock it when the Task REC user changes (or logs out)
  // (unlockedBy = the Task REC person who typed the senha mestra; the same person updating their profile keeps it open)
  function lockNow() {
    setUnlockedBy(null);
    if (live.unlocked || TR.desk?.demo || TR.desk?.engine?.running) call('vault.lock').catch(() => {});
    setLive({ unlocked: false });
  }
  try {
    TR.bus?.on('auth:changed', (d) => {
      const id = d?.member?.id || null;
      if (id) start().catch(() => {});
      if (id && id === unlockedBy) return;
      if (live.unlocked || unlockedBy) lockNow();
    });
  } catch { /* bus missing */ }
  // The cache and its two live watches (vault/cfg, vaultitems) start once someone is signed in, or on the first
  // vault call: nothing about the vault is read on the setup/login screens.
  Promise.resolve().then(() => { if (!TR.auth || meNow()) return start(); }).catch(() => {});

  async function saveCfg(patch, opts) {
    if (roVault()) throw E('read_only', RO_TEXT());
    cfg = await vdata.setCfg(patch, opts);
    emitStatus(); refreshViews();
    return cfg;
  }
  async function teamList() {
    try {
      const t = TR.auth?.team?.list ? await TR.auth.team.list() : (TR.auth?.members?.() || []);
      return (t || []).filter((m) => m && m.id && m.active !== false);
    } catch (e) {
      logErr('team', e);
      try { return (TR.auth?.members?.() || []).filter((m) => m && m.active !== false); } catch { return []; }
    }
  }
  /** "Task REC · Ana"; when two people share a name, the login tells them apart. */
  function collName(m, team) {
    const dup = team.filter((x) => String(x.name).trim().toLowerCase() === String(m.name).trim().toLowerCase()).length > 1;
    return COLL_PREFIX + String(m.name || 'Pessoa').trim() + (dup && m.login ? ` (${m.login})` : '');
  }
  /** Plano Grátis: the whole team shares one Bitwarden account and one collection ("Task REC · Equipe"). */
  const isFree = () => cfg?.plan === 'free';
  const TEAM_COLL = COLL_PREFIX + 'Equipe';
  const colOf = (memberId) => cfg?.memberCollections?.[memberId] || (isFree() ? cfg?.teamCollectionId || null : null);
  // Admin Console links: the server this computer is logged in to comes first (cfg is shared: a member could repoint it)
  const vaultBase = () => { const u = String((live.loggedIn && live.serverUrl) || cfg?.serverUrl || SERVERS[0].url).replace(/\/+$/, ''); return /^https:\/\//i.test(u) ? u : SERVERS[0].url; };
  const adminUrl = (page) => (cfg?.orgId ? `${vaultBase()}/#/organizations/${encodeURIComponent(cfg.orgId)}/${page}` : `${vaultBase()}/#/vault`);
  const emailKey = (id) => 'taskrec.vault.email.' + (id || 'x');

  /* =================================================================== public API */
  V.open = () => TR.ui?.go?.('vault');
  Object.defineProperty(V, 'unlocked', { get: () => !!live.unlocked, configurable: true });
  V.items = () => items.map((i) => ({ ...i, members: (i.members || []).slice() }));
  V.canUse = (itemId, memberId) => {
    const mid = memberId || meNow()?.id;
    if (!itemId || !mid) return false;
    const it = items.find((i) => i.id === itemId || i.bwItemId === itemId);
    if (it && isFree()) return true;
    return !!(it && Array.isArray(it.members) && it.members.includes(mid));
  };
  V.status = async ({ refresh = true } = {}) => {
    await start();
    await TR.desk?.ready;
    const isDemo = !!TR.desk?.demo;
    const avail = !!(TR.desk?.available || isDemo);
    const running = isDemo || !!TR.desk?.engine?.running;
    if (avail && running && refresh) {
      try { setLive(fromStatus(await call('vault.status'))); } catch (e) { logErr('status', e); }
    } else if (avail && !running && live.unlocked) setLive({ unlocked: false });
    return {
      configured: !!cfg?.configured, provider: 'bitwarden', orgId: cfg?.orgId || null, orgName: cfg?.orgName || null, serverUrl: cfg?.serverUrl || null,
      items: items.length, unlocked: !!live.unlocked, loggedIn: live.loggedIn, installed: live.installed, email: live.email, available: avail, demo: isDemo,
    };
  };
  V.lock = async () => {
    try { await call('vault.lock'); } catch (e) { logErr('lock', e); }
    setUnlockedBy(null);
    setLive({ unlocked: false });
    return true;
  };
  let unlocking = null;
  V.ensureUnlocked = (o = {}) => unlocking || (unlocking = doEnsureUnlocked(o).finally(() => { unlocking = null; }));
  async function doEnsureUnlocked(o) {
    await start();
    await TR.desk?.ready;
    if (!TR.desk?.available && !TR.desk?.demo) { toast(FRIENDLY.UNAVAILABLE, { kind: 'info' }); return false; }
    let st;
    try { st = await call('vault.status'); } catch (e) { logErr('status', e); toast(friendly(e), { kind: 'err' }); return false; }
    setLive(fromStatus(st));
    // open, but by someone else (or we cannot tell who): close it and ask this person for their own senha mestra
    if (st && st.unlocked && unlockedBy && unlockedBy === meNow()?.id) return true;
    if (st && st.unlocked) { await call('vault.lock').catch(() => {}); setUnlockedBy(null); setLive({ unlocked: false }); st = { ...st, unlocked: false }; }
    if (st && st.installed === false) { await notInstalled(); return false; }
    // the computer may still be logged in with someone else's Bitwarden account: then this person signs in with their own
    const me = meNow();
    const mine = String(LS.get(emailKey(me?.id)) || cfg?.memberLinks?.[me?.id]?.email || '').trim();
    const other = !!(st?.loggedIn && st?.email && mine && String(st.email).toLowerCase() !== mine.toLowerCase());
    return secureLogin({ mode: 'unlock', loggedIn: !!st?.loggedIn && !other, email: other ? mine : st?.email || '', serverUrl: st?.serverUrl || cfg?.serverUrl || '', reason: o.reason });
  }
  V.pickItem = (o = {}) => pickItem(o);
  V.newItem = async (o = {}) => {
    if (!isAdmin()) { toast('Só o administrador guarda senhas no cofre.', { kind: 'info' }); return null; }
    if (roVault()) { toast(RO_TEXT(), { kind: 'info', ms: 7000 }); return null; }
    await start();
    if (!cfg?.configured) { toast('Configure o cofre primeiro.', { kind: 'info' }); return null; }
    if (!(await V.ensureUnlocked({ reason: 'Para guardar uma senha nova, o cofre precisa estar aberto neste computador.' }))) return null;
    return itemForm({ kind: o.kind });
  };

  /* =================================================================== small UI pieces */
  function rich(text) {
    const inline = (s) => TR.esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    const box = el('div', { class: 'vt-rich' });
    const blocks = String(text || '').replace(/\r/g, '').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
    for (const b of blocks) {
      const lines = b.split('\n').map((l) => l.trim()).filter(Boolean);
      const ol = lines.length > 1 && lines.every((l) => /^\d+[.)]\s+/.test(l));
      const ul = lines.every((l) => /^[-•*]\s+/.test(l));
      if (ol || ul) {
        const lst = el(ol ? 'ol' : 'ul');
        for (const l of lines) lst.append(el('li', { html: TR.raw(inline(l.replace(/^(\d+[.)]|[-•*])\s+/, ''))) }));
        box.append(lst);
      } else box.append(el('p', { html: TR.raw(lines.map(inline).join('<br>')) }));
    }
    return box;
  }
  /** An external https link (opens in the browser; the desktop app hands plain links to the system browser). */
  function link(href, text) {
    if (!/^https:\/\//i.test(String(href || ''))) return el('span', { text });
    const a = el('a', { class: 'vt-link', href, target: '_blank', rel: 'noopener noreferrer' });
    a.append(el('span', { text }));
    if (TR.ui?.iconEl) a.append(TR.ui.iconEl('right'));
    return a;
  }
  function secureStrip(extra = '') {
    return el('div', { class: 'vt-secure', html: TR.html`${icon('lock')}<div><b>Formulário seguro.</b> ${SECURE_TEXT}${extra ? ' ' : ''}${extra}</div>` });
  }
  function avatar(m) {
    const n = String(m?.name || '?');
    let h = 0; for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const hues = [8, 28, 200, 260, 150, 320, 45, 180];
    const a = el('span', { class: 'vt-av', text: TR.ui?.initials ? TR.ui.initials(n) : n.slice(0, 2).toUpperCase(), 'aria-hidden': 'true' });
    a.style.background = `hsl(${hues[h % hues.length]} 32% 26%)`;
    a.style.color = `hsl(${hues[h % hues.length]} 70% 82%)`;
    return a;
  }
  function stepCards(cards) {
    const box = el('div', { class: 'vt-steps' });
    cards.forEach((c, i) => {
      const cap = el('div', { class: 'vt-cap' }, el('b', { text: String(i + 1) }), el('div', { class: 'vt-cap-t' }, rich(c.text)));
      if (c.link) cap.querySelector('.vt-cap-t').append(link(c.link.href, c.link.text));
      box.append(el('div', { class: 'vt-sc' }, el('div', { class: 'vt-pic', html: TR.raw(c.pic ? c.pic() : '') }), cap));
    });
    return box;
  }
  function inputEl(o = {}) {
    const i = el('input', {
      class: 'input', type: o.type || 'text', id: o.id || TR.uid('vf'), placeholder: o.placeholder || '', autocomplete: 'off',
      spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', inputmode: o.inputmode || null, maxlength: String(o.maxlength || 300),
      'data-lpignore': 'true', 'data-1p-ignore': 'true', 'data-vt-secret': o.secret ? '1' : null,
    });
    if (o.value) i.value = o.value;
    return i;
  }
  function field(label, control, hint) {
    const err = el('div', { class: 'err', role: 'alert' });
    const f = el('div', { class: 'field' }, label ? el('label', { for: control.id, text: label }) : null, control, hint ? el('div', { class: 'hint', text: hint }) : null, err);
    f.setErr = (t) => { err.textContent = t || ''; f.classList.toggle('invalid', !!t); if (t) { try { control.focus(); } catch { /* ignore */ } } };
    if (control.addEventListener) control.addEventListener('input', () => f.setErr(''));
    return f;
  }
  function pwField(label, o = {}) {
    const inp = inputEl({ type: 'password', secret: true, placeholder: o.placeholder || '' });
    const eye = el('button', { class: 'vt-eye', type: 'button', text: 'mostrar', 'aria-label': 'Mostrar o que estou digitando' });
    const setEye = (show) => { eye.textContent = show ? 'esconder' : 'mostrar'; eye.setAttribute('aria-label', show ? 'Esconder o que estou digitando' : 'Mostrar o que estou digitando'); };
    eye.addEventListener('click', () => { const show = inp.type === 'password'; inp.type = show ? 'text' : 'password'; setEye(show); inp.focus(); });
    const f = field(label, inp, o.hint);
    const wrap = el('div', { class: 'vt-pw' });
    f.replaceChild(wrap, inp);
    wrap.append(inp, eye);
    f.input = inp;
    f.reset = () => { inp.value = ''; inp.type = 'password'; setEye(false); };
    return f;
  }
  /** Empties every input of a node (secret or not) — used when a secure form closes. */
  function wipe(root) {
    if (!root) return;
    for (const i of root.querySelectorAll('input, textarea')) {
      if (i.type === 'checkbox' || i.type === 'radio') continue;
      i.value = '';
      if (i.dataset.vtSecret) i.type = 'password';
    }
  }
  function setPrimary(m, text) {
    const b = m?.buttons?.[m.buttons.length - 1];
    if (!b) return;
    later(() => { const s = b.querySelector('span:last-child') || b; s.textContent = text; });
  }
  function enterSubmits(m, ...inputs) {
    for (const i of inputs) i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); const b = m.buttons[m.buttons.length - 1]; if (b && !b.disabled) b.click(); }
    });
  }

  /* =================================================================== secure modal: connect / open the vault */
  function notInstalled() {
    return new Promise((resolve) => {
      TR.ui.modal({
        title: 'Falta o programa do cofre', width: 460,
        body: rich('Para abrir o cofre, este computador precisa do **programa do Bitwarden**. O Task REC instala sozinho em “Preparando este computador” — é só apertar um botão.'),
        actions: [{ label: 'Agora não' }, { label: 'Preparar este computador', kind: 'primary', onClick: () => { later(() => TR.desk?.setup?.open?.()); } }],
        onClose: () => resolve(),
      });
    });
  }

  /**
   * mode 'connect' (setup: e-mail + senha mestra + servidor) or 'unlock' (only the senha mestra when this computer is
   * already logged in). Handles the two-step code, the new-device code and the choice of two-step method.
   * Resolves true when the vault is open.
   */
  function secureLogin({ mode = 'unlock', loggedIn = false, email = '', serverUrl = '', reason = '' } = {}) {
    return new Promise((resolve) => {
      const me = meNow();
      let ok = false;
      let step = mode === 'unlock' && loggedIn ? 'pw' : 'cred'; // cred | pw | code | method
      let codeStage = '2fa';
      let methods = [];
      let method = null;
      let usedServer = null; // the server this login went to (saved with the organization, used for the organization key)
      const known = email || LS.get(emailKey(me?.id)) || cfg?.memberLinks?.[me?.id]?.email || (mode === 'connect' ? LS.get(emailKey('admin')) : '') || '';
      const body = el('div', { class: 'vt-form' });
      const intro = el('div', { class: 'vt-intro' });
      const emailIn = inputEl({ type: 'email', placeholder: 'nome@suaempresa.com.br', value: known, maxlength: 200 });
      const fEmail = field('E-mail da conta do Bitwarden', emailIn);
      const fPw = pwField('Senha mestra', { hint: mode === 'connect' ? 'A senha que abre o cofre do Bitwarden (12 caracteres ou mais).' : '' });
      const acct = el('div', { class: 'vt-acct' });
      const other = el('button', { class: 'vt-lk', type: 'button', text: 'Não é você? Entrar com outra conta' });
      other.addEventListener('click', () => { step = 'cred'; render(); emailIn.focus(); });
      const sel = el('select', { class: 'select', id: TR.uid('vs') });
      for (const s of SERVERS) sel.append(el('option', { value: s.id, text: s.label }));
      const cur = String(serverUrl || cfg?.serverUrl || '').replace(/\/+$/, '').toLowerCase();
      const preset = SERVERS.find((s) => s.url && s.url === cur);
      sel.value = preset ? preset.id : cur && !/bitwarden\.(com|eu)$/.test(hostOf(cur)) ? 'self' : 'us';
      const selfIn = inputEl({ type: 'url', placeholder: 'https://cofre.suaempresa.com.br', value: preset || !cur ? '' : cur });
      const fSelf = field('Endereço do servidor da empresa', selfIn);
      const fServer = field('Onde fica a conta', sel, 'Se você não sabe, deixe a primeira opção.');
      const serverBox = el('div', { class: 'vt-server' }, fServer, fSelf);
      const details = el('details', { class: 'vt-more' }, el('summary', { text: 'A conta fica em outro servidor?' }));
      const codeIn = inputEl({ type: 'text', inputmode: 'numeric', placeholder: '123456', maxlength: 12, secret: false });
      codeIn.classList.add('vt-code');
      const fCode = field('Código de verificação', codeIn);
      const codeHelp = el('div', { class: 'vt-codehelp' });
      const methodBox = el('div', { class: 'vt-methods', role: 'radiogroup' });
      const errBox = el('div', { class: 'vt-err', role: 'alert' });
      const demoNote = TR.desk?.demo ? el('div', { class: 'vt-demo-note', text: 'Demonstração: nada vai para o Bitwarden. Qualquer senha mestra com 12 caracteres ou mais funciona; o código é qualquer número de 6 dígitos.' }) : null;
      body.append(secureStrip(), intro, acct, fEmail, fPw, serverBox, details, codeHelp, fCode, methodBox, errBox);
      if (demoNote) body.append(demoNote);
      sel.addEventListener('change', () => { fSelf.hidden = sel.value !== 'self'; });

      function serverValue() {
        if (sel.value === 'self') {
          const u = selfIn.value.trim().replace(/\/+$/, '');
          // https only — except a server on this same computer (http://localhost), which never crosses the network
          return /^https:\/\/[^\s/]+/i.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(u) ? u : false;
        }
        return (SERVERS.find((s) => s.id === sel.value) || SERVERS[0]).url;
      }
      function render() {
        const isCred = step === 'cred', isPw = step === 'pw', isCode = step === 'code', isMethod = step === 'method';
        intro.replaceChildren(rich(isCode ? '' : isMethod ? 'Sua conta tem **mais de um jeito** de verificação em duas etapas. Qual você vai usar agora?'
          : mode === 'connect' ? 'Digite os dados da **conta do Bitwarden** de quem administra a empresa.'
            : (reason || 'Esta tarefa usa uma senha guardada no **cofre da empresa**. Para o Task REC digitar a senha no site, abra o cofre com a **sua senha mestra** do Bitwarden.')
              + '\n\nO cofre fica aberto só enquanto o Task REC estiver aberto neste computador.'));
        intro.hidden = isCode;
        acct.hidden = !isPw;
        if (isPw) acct.replaceChildren(el('span', { class: 'muted', text: 'Conta: ' }), el('b', { text: email || 'conta conectada neste computador' }), other);
        fEmail.hidden = !isCred;
        fPw.hidden = !(isCred || isPw);
        const showServer = isCred;
        if (mode === 'connect') { serverBox.hidden = !showServer; details.hidden = true; if (showServer && serverBox.parentNode !== body) body.insertBefore(serverBox, details); }
        else {
          details.hidden = !showServer; serverBox.hidden = !showServer;
          if (serverBox.parentNode !== details) details.append(serverBox);
          if (sel.value !== 'us') details.open = true;
        }
        fSelf.hidden = sel.value !== 'self';
        fCode.hidden = !isCode; codeHelp.hidden = !isCode;
        if (isCode) {
          codeHelp.replaceChildren(rich(codeStage === 'device'
            ? 'É a **primeira vez** desta conta neste computador. O Bitwarden mandou um **código para o e-mail** da conta. Abra o e-mail e digite o código aqui.'
            : 'A conta pede a **verificação em duas etapas**. Abra o **aplicativo autenticador** no celular (ou o e-mail cadastrado) e digite o **código de 6 números**.'));
          fCode.querySelector('label').textContent = codeStage === 'device' ? 'Código que chegou no e-mail' : 'Código de verificação';
        }
        methodBox.hidden = !isMethod;
        if (isMethod) {
          methodBox.replaceChildren(...methods.map((mt, i) => {
            const r = el('input', { type: 'radio', name: 'vt-method', value: String(mt.id), id: 'vt-m' + i });
            if (i === 0) r.checked = true;
            return el('label', { class: 'vt-method', for: 'vt-m' + i }, r, el('span', { text: mt.label }));
          }));
        }
        setPrimary(m, isCode ? 'Confirmar código' : isMethod ? 'Continuar' : mode === 'connect' ? 'Conectar' : 'Abrir o cofre');
        later(() => { const t = isCode ? codeIn : isCred ? (emailIn.value ? fPw.input : emailIn) : isPw ? fPw.input : null; try { t?.focus(); } catch { /* ignore */ } });
      }
      function success(r, em) {
        fPw.reset(); codeIn.value = '';
        ok = true;
        const mail = r?.email || em || email || live.email || null;
        if (mail) { LS.set(emailKey(me?.id), mail); if (mode === 'connect') LS.set(emailKey('admin'), mail); }
        setUnlockedBy(me?.id || null);
        setLive({ installed: true, loggedIn: true, unlocked: true, email: mail, ...(usedServer ? { serverUrl: usedServer } : {}) });
        toast('Cofre aberto neste computador.', { kind: 'ok' });
        return true;
      }
      function onError(e) {
        const c = e?.code || '';
        logErr('login', e);
        if (c === 'NEED_2FA' || c === 'NEED_DEVICE_CODE') { codeStage = e.stage === 'device' || c === 'NEED_DEVICE_CODE' ? 'device' : '2fa'; step = 'code'; render(); return false; }
        if (c === 'NEED_2FA_METHOD') {
          methods = Array.isArray(e.methods) && e.methods.length ? e.methods : [{ id: 0, label: 'Aplicativo autenticador' }, { id: 1, label: 'E-mail' }];
          step = 'method'; render(); return false;
        }
        if (c === 'CODE_INVALID' || c === 'NO_PENDING') { step = mode === 'unlock' && loggedIn ? 'pw' : 'cred'; render(); errBox.textContent = friendly(e) + ' Aperte o botão de novo para receber outro código.'; return false; }
        if (c === 'VAULT_AUTH') { fPw.reset(); render(); errBox.textContent = friendly(e); later(() => fPw.input.focus()); return false; }
        if (c === 'VAULT_NOT_LOGGED') { step = 'cred'; loggedIn = false; render(); errBox.textContent = 'Este computador ainda não está conectado ao cofre. Digite o e-mail e a senha mestra.'; return false; }
        if (c === 'VAULT_NOT_INSTALLED') { errBox.textContent = FRIENDLY.VAULT_NOT_INSTALLED + ' Feche esta janela e abra “Preparando este computador”.'; return false; }
        errBox.textContent = friendly(e);
        return false;
      }
      async function submit() {
        errBox.textContent = '';
        try {
          if (step === 'code') {
            const code = codeIn.value.replace(/\s+/g, '');
            if (!code) { fCode.setErr('Digite o código que chegou.'); return false; }
            codeIn.value = '';
            return success(await call('vault.code', { code }), emailIn.value.trim());
          }
          if (step === 'method') {
            const r = methodBox.querySelector('input:checked');
            method = r ? parseInt(r.value, 10) : 0;
            step = 'cred'; // the method goes with a new vault.login (the e-mail and the senha mestra are still in the fields)
          }
          const em = step === 'pw' ? email : emailIn.value.trim();
          if (step !== 'pw' && !validEmail(em)) { fEmail.setErr('Digite o e-mail da conta do Bitwarden (por exemplo, nome@suaempresa.com.br).'); return false; }
          if (!fPw.input.value) { fPw.setErr('Digite a senha mestra.'); return false; }
          const server = step === 'pw' ? null : serverValue();
          if (server === false) { fSelf.setErr('Digite o endereço do servidor da empresa, começando com https://'); return false; }
          if (step === 'pw') return success(await call('vault.unlock', { password: fPw.input.value }), em);
          usedServer = server || null;
          const args = { email: em, password: fPw.input.value, serverUrl: server };
          if (method != null) args.method = method;
          return success(await call('vault.login', args), em);
        } catch (e) { return onError(e); }
      }
      const m = TR.ui.modal({
        title: mode === 'connect' ? 'Conectar o cofre' : 'Abrir o cofre', body, width: 480, cls: 'vt-modal',
        actions: [{ label: 'Cancelar' }, { label: mode === 'connect' ? 'Conectar' : 'Abrir o cofre', kind: 'primary', onClick: submit }],
        onClose: () => { wipe(body); resolve(ok); },
      });
      enterSubmits(m, emailIn, fPw.input, codeIn, selfIn);
      render();
    });
  }

  /**
   * Secure modal for the organization API key (client_id + client_secret). Resolves true when connected.
   * The key goes to the server Bitwarden is logged in to on this computer (vault.status = bw's own config), shown in the
   * form; never to cfg.serverUrl (shared doc, writable by any member).
   */
  async function apiKeyModal() {
    let server = null;
    try { server = (await call('vault.status'))?.serverUrl || null; } catch (e) { logErr('status', e); }
    return new Promise((resolve) => {
      let ok = false;
      const body = el('div', { class: 'vt-form' });
      const idIn = inputEl({ placeholder: 'organization.xxxxxxxx-xxxx-…', maxlength: 200 });
      const fId = field('client_id', idIn, 'Começa com “organization.”');
      const fSecret = pwField('client_secret');
      const errBox = el('div', { class: 'vt-err', role: 'alert' });
      const dest = server ? el('div', { class: 'vt-dest' }, el('span', { text: 'A chave vai só para ' }), el('b', { text: hostOf(server) }),
        el('span', { text: ', o servidor do Bitwarden em que você entrou neste computador.' })) : null;
      body.append(...[secureStrip('A chave fica só na memória enquanto o Task REC estiver aberto.'),
        rich('Cole aqui a **chave de API da organização** (Admin Console → Configurações → Informações da organização → Chave de API → Ver chave de API).'), dest, fId, fSecret, errBox].filter(Boolean));
      if (TR.desk?.demo) body.append(el('div', { class: 'vt-demo-note', text: 'Demonstração: qualquer client_id que comece com “organization.” funciona.' }));
      const submit = async () => {
        errBox.textContent = '';
        const clientId = idIn.value.trim();
        if (!clientId) { fId.setErr('Cole o client_id.'); return false; }
        if (!/^organization\./i.test(clientId)) { fId.setErr('O client_id da organização começa com “organization.”. Confira se você copiou a chave da organização (e não a chave pessoal).'); return false; }
        if (!fSecret.input.value.trim()) { fSecret.setErr('Cole o client_secret.'); return false; }
        try {
          // the server comes from this computer's Bitwarden login, never from the shared config (see the header)
          await call('vault.api.connect', { clientId, clientSecret: fSecret.input.value.trim(), ...(server ? { serverUrl: server } : {}) });
          fSecret.reset(); ok = true;
          return true;
        } catch (e) {
          logErr('api.connect', e);
          fSecret.reset();
          errBox.textContent = friendly(e);
          return false;
        }
      };
      const m = TR.ui.modal({ title: 'Chave da organização', body, width: 480, cls: 'vt-modal', actions: [{ label: 'Cancelar' }, { label: 'Conectar a chave', kind: 'primary', onClick: submit }], onClose: () => { wipe(body); resolve(ok); } });
      enterSubmits(m, idIn, fSecret.input);
    });
  }

  /* =================================================================== "Nova senha" / edit form */
  /**
   * New (item undefined) or edit. Assumes the vault is open. Resolves the saved metadata or null.
   * The password is read from the input at the moment of the engine call and the input is cleared right after.
   */
  async function itemForm({ item = null, kind = null } = {}) {
    await start();
    const team = await teamList();
    let bwMeta = null;
    if (item) { try { bwMeta = ((await call('vault.items', { orgId: cfg?.orgId })) || []).find((x) => x.id === (item.bwItemId || item.id)) || null; } catch (e) { logErr('items', e); } }
    return new Promise((resolve) => {
      let saved = null;
      let k = item?.kind || (KINDS[kind] ? kind : 'login');
      const body = el('div', { class: 'vt-form vt-itemform' });
      const seg = el('div', { class: 'vt-seg', role: 'radiogroup', 'aria-label': 'Tipo' });
      const segBtns = Object.entries(KINDS).map(([id, d]) => {
        const b = el('button', { type: 'button', class: 'vt-segb', role: 'radio', 'data-kind': id, html: TR.html`${icon(d.icon)}<span>${d.label}</span>` });
        b.addEventListener('click', () => { k = id; renderKind(); });
        seg.append(b);
        return b;
      });
      const nameIn = inputEl({ placeholder: '', value: item?.label || '', maxlength: 120 });
      const fName = field('Nome da senha (para você reconhecer)', nameIn);
      const siteIn = inputEl({ type: 'url', placeholder: '', value: item?.site || bwMeta?.uri || '', maxlength: 400 });
      // SEC-1: the engine types this password only on pages of this site (VAULT_ORIGIN otherwise)
      const fSite = field('Endereço do site', siteIn, 'O Task REC só digita esta senha nas páginas deste site. Em outro site, ele para e avisa.');
      const userIn = inputEl({ placeholder: '', value: bwMeta?.username || '', maxlength: 200 });
      const fUser = field('Usuário', userIn);
      const fPw = pwField('Senha', { placeholder: item ? 'Deixe em branco para manter a senha atual' : '' });
      const who = el('div', { class: 'vt-who' });
      const whoErr = el('div', { class: 'err', role: 'alert' });
      const all = el('button', { type: 'button', class: 'vt-lk', text: 'Marcar todos' });
      const chosen = new Set(item ? item.members || [] : []);
      const boxes = team.map((m) => {
        const has = !!colOf(m.id);
        const cb = el('input', { type: 'checkbox', class: 'check', value: m.id, disabled: !has });
        cb.checked = chosen.has(m.id) && has;
        cb.addEventListener('change', () => { whoErr.textContent = ''; });
        const row = el('label', { class: 'vt-whorow' + (has ? '' : ' off'), title: has ? '' : 'Esta pessoa ainda não tem gaveta no cofre. Crie em “Pessoas no cofre”.' },
          cb, avatar(m), el('span', { class: 'vt-whon', text: m.name }), el('span', { class: 'vt-whod', text: has ? (m.dept || (m.role === 'admin' ? 'Administrador' : '')) : 'sem gaveta' }));
        who.append(row);
        return cb;
      });
      all.addEventListener('click', () => { const on = boxes.some((b) => !b.checked && !b.disabled); boxes.forEach((b) => { if (!b.disabled) b.checked = on; }); all.textContent = on ? 'Desmarcar todos' : 'Marcar todos'; });
      const whoField = el('div', { class: 'field' }, el('div', { class: 'vt-whohead' }, el('span', { class: 'label', text: 'Quem pode usar' }), all), who, whoErr);
      if (!team.length) who.append(el('div', { class: 'muted small', text: 'Ninguém na equipe ainda.' }));
      if (isFree()) whoField.replaceChildren(el('span', { class: 'label', text: 'Quem pode usar' }), el('div', { class: 'muted small', text: 'Toda a equipe (plano Grátis: uma conta para todos).' }));
      const errBox = el('div', { class: 'vt-err', role: 'alert' });
      body.append(secureStrip(), el('div', { class: 'field' }, el('span', { class: 'label', text: 'Que tipo de senha é?' }), seg), fName, fSite, fUser, fPw, whoField, errBox);
      if (TR.desk?.demo) body.append(el('div', { class: 'vt-demo-note', text: 'Demonstração: a senha não é guardada em lugar nenhum.' }));
      function renderKind() {
        const d = KINDS[k];
        segBtns.forEach((b) => { const on = b.dataset.kind === k; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
        nameIn.placeholder = d.namePh;
        siteIn.placeholder = d.sitePh;
        fSite.querySelector('label').textContent = k === 'cert-a1' ? 'Site onde o certificado é usado (opcional)' : 'Endereço do site';
        const hint = fSite.querySelector('.hint');
        if (hint) hint.textContent = k === 'cert-a1' ? 'O certificado é escolhido pelo navegador; o site aqui serve só para você reconhecer.' : 'O Task REC só digita esta senha nas páginas deste site. Em outro site, ele para e avisa.';
        if (k === 'govbr' && !siteIn.value) siteIn.value = 'https://sso.acesso.gov.br';
        if (k !== 'govbr' && siteIn.value === 'https://sso.acesso.gov.br') siteIn.value = '';
        fUser.hidden = !d.user;
        if (d.user) { fUser.querySelector('label').textContent = d.user; userIn.placeholder = d.userPh; }
        fPw.querySelector('label').textContent = d.pass;
      }
      renderKind();
      const submit = async () => {
        errBox.textContent = '';
        if (roVault()) { errBox.textContent = RO_TEXT(); return false; } // before anything reaches Bitwarden
        const label = nameIn.value.trim();
        if (!label) { fName.setErr('Dê um nome para reconhecer esta senha (ex.: “Portal da Prefeitura”).'); return false; }
        let site = siteIn.value.trim();
        if (site && !/^https?:\/\//i.test(site)) site = 'https://' + site;
        if (k !== 'cert-a1' && !site) { fSite.setErr('Escreva o endereço do site onde esta senha é usada.'); return false; }
        if (!item && !fPw.input.value) { fPw.setErr('Digite a senha.'); return false; }
        const members = isFree() ? team.map((m) => m.id) : boxes.filter((b) => b.checked).map((b) => b.value);
        if (!members.length) { whoErr.textContent = 'Marque pelo menos uma pessoa que pode usar esta senha.'; return false; }
        const collectionIds = [...new Set(members.map(colOf).filter(Boolean))];
        const username = KINDS[k].user ? userIn.value.trim() : '';
        try {
          if (!item) {
            const r = await call('vault.createItem', { orgId: cfg.orgId, collectionIds, name: label, uri: site || null, username: username || null, password: fPw.input.value, notes: 'Guardada pelo Task REC.' });
            fPw.reset();
            saved = await saveMeta({ id: r.id, bwItemId: r.id, label, site, kind: k, members });
            if (vdata.canSaveItems() && !saved) toast('A senha foi guardada no Bitwarden, mas não consegui anotar no Task REC. Feche e abra o cofre de novo.', { kind: 'err' });
            return true;
          }
          const changes = [];
          if (label !== item.label) changes.push(`nome: “${label}”`);
          if ((site || '') !== (item.site || '')) changes.push('endereço do site');
          if (k !== item.kind) changes.push(`tipo: ${KINDS[k].label}`);
          if (bwMeta && (username || '') !== (bwMeta.username || '')) changes.push('usuário');
          if (fPw.input.value) changes.push('a senha será trocada');
          const before = (item.members || []).slice().sort().join(',');
          const membersChanged = before !== members.slice().sort().join(',');
          if (membersChanged) changes.push('quem pode usar');
          if (!changes.length) return true;
          const yes = await TR.ui.confirm({ title: 'Tem certeza que quer alterar esta senha?', text: `“${item.label}” — ${changes.join(', ')}.`, ok: 'Sim, alterar' });
          if (!yes) return false;
          const id = item.bwItemId || item.id;
          const patch = { id, name: label, uri: site || null };
          if (KINDS[k].user) patch.username = username || null;
          if (fPw.input.value) patch.password = fPw.input.value;
          await call('vault.updateItem', patch);
          fPw.reset();
          if (membersChanged) await call('vault.setItemCollections', { id, orgId: cfg.orgId, collectionIds });
          saved = await saveMeta({ ...item, id: item.id, bwItemId: id, label, site, kind: k, members });
          return true;
        } catch (e) {
          logErr(item ? 'updateItem' : 'createItem', e);
          errBox.textContent = friendly(e);
          return false;
        }
      };
      const m = TR.ui.modal({
        title: item ? 'Alterar senha' : 'Nova senha', body, width: 560, cls: 'vt-modal',
        actions: [{ label: 'Cancelar' }, { label: item ? 'Salvar alterações' : 'Guardar no cofre', kind: 'primary', onClick: submit }],
        onClose: () => { wipe(body); resolve(saved); },
      });
      enterSubmits(m, nameIn, siteIn, userIn, fPw.input);
    });
  }
  async function saveMeta(o) {
    if (!vdata.canSaveItems() || roVault()) return null;
    try {
      const r = await vdata.saveItem({ id: o.id, bwItemId: o.bwItemId || o.id, label: o.label, site: o.site || '', kind: o.kind, members: o.members });
      const i = items.findIndex((x) => x.id === r.id);
      if (i >= 0) items[i] = r; else items.push(r);
      items.sort(byLabel);
      refreshViews();
      return r;
    } catch (e) { logErr('saveMeta', e); return null; }
  }
  async function removeItem(item) {
    if (roVault()) { toast(RO_TEXT(), { kind: 'info', ms: 7000 }); return false; }
    const yes = await TR.ui.confirm({
      title: 'Remover esta senha do cofre?', danger: true, ok: 'Sim, remover',
      text: `“${item.label}” sai do cofre da empresa (fica 30 dias na lixeira do Bitwarden).\nAs tarefas que usam esta senha vão pedir para alguém digitar na hora.`,
    });
    if (!yes) return false;
    if (!(await V.ensureUnlocked({ reason: 'Para remover a senha, o cofre precisa estar aberto neste computador.' }))) return false;
    try {
      await call('vault.deleteItem', { id: item.bwItemId || item.id });
    } catch (e) {
      if (e?.code !== 'NOT_FOUND') { logErr('deleteItem', e); toast(friendly(e), { kind: 'err' }); return false; }
    }
    try { await vdata.removeItem(item.id); } catch (e) { logErr('removeMeta', e); }
    items = items.filter((x) => x.id !== item.id);
    refreshViews();
    toast(`“${item.label}” foi removida do cofre.`, { kind: 'ok' });
    return true;
  }
  /** One checkbox of the matrix: gives or takes one person's access to one password. */
  async function toggleAccess(item, memberId, on, team) {
    const members = new Set(item.members || []);
    if (on) members.add(memberId); else members.delete(memberId);
    const list = [...members];
    if (!list.length) { toast('Cada senha precisa de pelo menos uma pessoa. Se ninguém vai usar, remova a senha.', { kind: 'info' }); return false; }
    if (!(await V.ensureUnlocked({ reason: 'Para mudar quem pode usar a senha, o cofre precisa estar aberto neste computador.' }))) return false;
    try {
      await call('vault.setItemCollections', { id: item.bwItemId || item.id, orgId: cfg.orgId, collectionIds: [...new Set(list.map(colOf).filter(Boolean))] });
      await saveMeta({ ...item, members: list });
      const who = team.find((m) => m.id === memberId)?.name || 'A pessoa';
      toast(on ? `${firstName(who)} agora pode usar “${item.label}”.` : `${firstName(who)} não usa mais “${item.label}”.`, { kind: 'ok' });
      return true;
    } catch (e) { logErr('setItemCollections', e); toast(friendly(e), { kind: 'err' }); return false; }
  }

  /* =================================================================== pickItem (used by the guided recording) */
  async function pickItem({ kind = null, title = '' } = {}) {
    await start();
    if (!cfg?.configured) return null;
    const mine = meNow()?.id || null;
    return new Promise((resolve) => {
      let picked = null;
      let sel = null;
      const body = el('div', { class: 'vt-pick' });
      const list = el('div', { class: 'vt-picklist', role: 'radiogroup' });
      const errBox = el('div', { class: 'vt-err', role: 'alert' });
      const draw = () => {
        const same = items.filter((i) => !kind || i.kind === kind);
        const rest = items.filter((i) => kind && i.kind !== kind);
        list.replaceChildren();
        const row = (it) => {
          const can = !mine || isFree() || (it.members || []).includes(mine);
          const r = el('input', { type: 'radio', name: 'vt-pick', value: it.id });
          if (sel === it.id) r.checked = true;
          r.addEventListener('change', () => { sel = it.id; errBox.textContent = ''; });
          return el('label', { class: 'vt-pickrow' }, r, el('span', { class: 'vt-pki', html: icon(KINDS[it.kind]?.icon || 'key') }),
            el('span', { class: 'vt-pkt' }, el('b', { text: it.label || 'Senha' }), el('small', { text: [KINDS[it.kind]?.short, it.site ? hostOf(it.site) : ''].filter(Boolean).join(' · ') })),
            el('span', { class: 'chip ' + (can ? 'ok' : 'warn'), text: can ? 'Você pode usar' : 'Sem acesso para você' }));
        };
        same.forEach((it) => list.append(row(it)));
        if (rest.length) {
          const d = el('details', { class: 'vt-more' }, el('summary', { text: `Outras senhas do cofre (${rest.length})` }));
          rest.forEach((it) => d.append(row(it)));
          list.append(d);
        }
        if (!same.length) {
          list.prepend(el('div', { class: 'vt-pickempty' }, rich(kind ? `Ainda não há **${KINDS[kind]?.label || 'senha'}** guardado no cofre.` : 'Ainda não há senhas no cofre.'),
            el('div', { class: 'muted small', text: isAdmin() ? 'Você pode guardar agora mesmo — o Task REC abre o formulário seguro.' : 'Peça para quem administra o Task REC guardar a senha no cofre.' })));
        }
      };
      draw();
      body.append(rich('Escolha qual senha do **cofre da empresa** esta tarefa vai usar. Na hora de rodar, o Task REC pega a senha no cofre e **digita sozinho** — o Claude nunca vê.'), list, errBox);
      const actions = [{ label: 'Agora não' }];
      if (isAdmin()) actions.push({ label: 'Guardar uma nova', icon: 'plus', onClick: async () => { const it = await V.newItem({ kind }); if (it) { sel = it.id; draw(); } return false; } });
      actions.push({ label: 'Usar esta senha', kind: 'primary', onClick: () => {
        const it = items.find((i) => i.id === sel);
        if (!it) { errBox.textContent = 'Escolha uma senha da lista.'; return false; }
        picked = { id: it.id, bwItemId: it.bwItemId || it.id, label: it.label, site: it.site || '', kind: it.kind, members: (it.members || []).slice() };
        return true;
      } });
      TR.ui.modal({ title: title || 'Qual senha do cofre?', body, width: 520, cls: 'vt-modal', actions, onClose: () => resolve(picked) });
    });
  }

  /* =================================================================== the conversation (view 'vault') */
  let S = null; // state of the mounted view
  const alive = (st) => st && S === st && st.root?.isConnected;
  const STAGES = [
    { id: 'what', label: 'Entender o cofre' },
    { id: 'account', label: 'Conta da empresa' },
    { id: 'connect', label: 'Conectar neste computador' },
    { id: 'org', label: 'Organização' },
    { id: 'coll', label: 'Gavetas da equipe' },
    { id: 'people', label: 'Acesso das pessoas' },
    { id: 'items', label: 'Senhas' },
  ];
  const STAGE_TEXT = {
    intro: 'início', what: 'explicando o que é o Bitwarden e por que é seguro', account: 'perguntando se a empresa já tem conta no Bitwarden',
    create: 'mostrando como criar a conta e a organização no Bitwarden', connect: 'conectando o cofre neste computador (formulário seguro)',
    org: 'escolhendo a organização do Bitwarden', coll: 'criando uma coleção (gaveta) por pessoa da equipe', people: 'dando acesso às pessoas (convite e gaveta)',
    'people.auto': 'convidando as pessoas com a chave de API da organização', 'people.manual': 'passo a passo no Admin Console do Bitwarden',
    items: 'guardando as senhas dos sites e escolhendo quem pode usar', done: 'configuração concluída', manage: 'cofre já configurado: cuidando das senhas',
  };

  function addNode(node) {
    if (!S) return node;
    S.col.append(node);
    S.stick = true;
    requestAnimationFrame(() => { if (S?.thread) S.thread.scrollTop = S.thread.scrollHeight; });
    return node;
  }
  function say(text, extra) {
    const b = el('div', { class: 'bubble ai vt-msg' });
    if (text) b.append(rich(text));
    for (const x of [].concat(extra || [])) if (x) b.append(x);
    return addNode(b);
  }
  function sys(text) { return addNode(el('div', { class: 'bubble sys vt-msg', text })); }
  function meSay(text) { return addNode(el('div', { class: 'bubble me vt-msg' }, el('div', { class: 'txt', text }))); }
  function thinking(text = 'Pensando') {
    const b = addNode(el('div', { class: 'bubble ai vt-msg vt-think', html: TR.ui?.dots ? TR.ui.dots(text) : TR.esc(text + '…') }));
    return () => b.remove();
  }
  function deactivate() {
    if (!S) return;
    for (const a of S.col.querySelectorAll('.vt-acts:not(.off)')) { a.classList.add('off'); a.querySelectorAll('button').forEach((b) => { b.disabled = true; }); }
  }
  /**
   * Asks a question with choice buttons. choices: [{id, label, kind:'pri'|'ghost'|'rec', icon, run}]. Only the newest
   * question is active; it is remembered so it can be shown again after a free question.
   */
  function ask(text, choices, { extra = null, stage = null, repeat = false } = {}) {
    if (!S) return null;
    deactivate();
    if (stage) setStage(stage);
    const acts = el('div', { class: 'vt-acts' });
    for (const c of choices) {
      const b = el('button', { type: 'button', class: 'vt-chp' + (c.kind ? ' ' + c.kind : ''), 'data-choice': c.id, html: TR.html`${c.icon ? icon(c.icon) : ''}<span>${c.label}</span>` });
      b.addEventListener('click', async () => {
        if (b.disabled || acts.classList.contains('off')) return;
        acts.classList.add('off'); b.classList.add('chosen');
        acts.querySelectorAll('button').forEach((x) => { x.disabled = true; });
        if (S) S.pending = null;
        try { await c.run?.(); } catch (e) { flowError(e, () => ask(text, choices, { extra, stage })); }
      });
      acts.append(b);
    }
    const ex = typeof extra === 'function' ? extra() : extra;
    const msg = say(repeat ? '' : text, [repeat ? el('div', { class: 'vt-again', text: 'Voltando ao que estávamos fazendo:' }) : null, repeat ? rich(text) : null, ex, acts]);
    // a function extra is drawn again on a repeat; a node (a form being filled) moves down with the question
    S.pending = { text, choices, extra, stage };
    return msg;
  }
  function flowError(e, retry) {
    logErr('flow', e);
    if (!S) return;
    const c = e?.code || '';
    if (c === 'read_only' || roVault()) return stReadOnly(false);
    if (c === 'VAULT_LOCKED' || c === 'VAULT_NOT_LOGGED') setLive({ unlocked: false });
    ask(`Ops, não deu certo: ${friendly(e)}`, [{ id: 'retry', label: 'Tentar de novo', kind: 'pri', icon: 'refresh', run: retry }, { id: 'areas', label: 'Voltar para as áreas', kind: 'ghost', run: () => TR.ui.go('areas') }]);
  }
  function setStage(id) {
    if (!S) return;
    S.stage = id;
    const order = ['intro', 'what', 'account', 'create', 'connect', 'org', 'coll', 'people', 'people.auto', 'people.manual', 'items', 'done', 'manage'];
    const idx = order.indexOf(id);
    if (idx > S.maxStageIdx) S.maxStageIdx = idx;
    renderPanel();
  }
  async function requireOpen(reason) {
    const ok = await V.ensureUnlocked({ reason });
    if (!ok && S) sys('O cofre continua fechado.');
    return ok;
  }

  /* ---------- 1. intro and explanation ---------- */
  function stIntro() {
    setStage('intro');
    const hero = el('div', { class: 'vt-hero' },
      el('h1', { class: 'serif', html: TR.html`<span class="vt-hero-ic">${icon('lock')}</span><span>Cofre de senhas</span>` }),
      rich('Aqui você liga o **cofre de senhas da empresa** ao Task REC. Depois disso, quando uma tarefa precisar entrar num site, o Task REC pega a senha no cofre e **digita sozinho** — sem ninguém anotar senha em papel e **sem a IA ver nenhuma senha**.'),
      el('div', { class: 'vt-phases', html: TR.html`<span><b>1</b> Entender o cofre</span><span><b>2</b> Conta da empresa</span><span><b>3</b> Conectar</span><span><b>4</b> Gavetas da equipe</span><span><b>5</b> Senhas</span>` }));
    const acts = el('div', { class: 'vt-acts vt-hero-acts' });
    const go = el('button', { type: 'button', class: 'vt-chp pri vt-big', 'data-choice': 'start', html: TR.html`${icon('lock')}<span>Começar</span>` });
    go.addEventListener('click', () => { acts.classList.add('off'); go.disabled = true; go.classList.add('chosen'); stWhat(); });
    acts.append(go);
    hero.append(acts);
    addNode(el('div', { class: 'vt-msg' }, hero));
    S.pending = { text: 'Quando quiser, aperte **Começar**.', choices: [{ id: 'start', label: 'Começar', kind: 'pri', icon: 'lock', run: stWhat }] };
  }
  function safetyCards() {
    const card = (ic, title, text) => el('div', { class: 'vt-safe-c' }, el('div', { class: 'vt-safe-i', html: ic }), el('div', {}, el('b', { text: title }), rich(text)));
    return el('div', { class: 'vt-safe' },
      card(icon('lock'), 'Criptografia de ponta a ponta', 'As senhas são embaralhadas **no seu computador** antes de sair dele, com o padrão **AES-256** — o mesmo usado por bancos e governos. Na internet, elas só viajam embaralhadas.'),
      card(icon('key'), 'Conhecimento zero', 'Só quem sabe a **senha mestra** consegue abrir o cofre. **Nem o Bitwarden** consegue ver as senhas da empresa.'),
      card(icon('shield'), 'Código aberto e auditado', 'O programa é **aberto**: especialistas do mundo todo podem conferir como ele funciona, e empresas independentes fazem **auditorias de segurança** com frequência.'),
      card(TR.raw(PIC.noai()), 'A IA nunca vê as senhas', 'O Task REC pega a senha no cofre e **digita direto no site**. Ela não aparece na tela e **nunca vai para o Claude**. Também não fica escrita em conversas, histórico, registros, POPs ou vídeos.'));
  }
  function stWhat(next) {
    setStage('what');
    say('Primeiro, o que é o **Bitwarden**? É um **cofre digital de senhas**: um lugar seguro onde a empresa guarda as senhas dos sites. Cada pessoa abre o cofre com uma senha só dela, a **senha mestra**.',
      el('div', { class: 'vt-heropic', html: TR.raw(PIC.safe()) }));
    say('**Por que é seguro?**', safetyCards());
    ask('Ficou alguma dúvida? Pode perguntar aqui embaixo, do seu jeito. Se estiver tudo claro, vamos em frente.', [
      { id: 'ok', label: 'Entendi, vamos continuar', kind: 'pri', icon: 'check', run: () => (typeof next === 'function' ? next() : stAccount()) },
    ]);
  }

  /* ---------- 2. account ---------- */
  function stAccount() {
    ask('**A empresa já tem conta no Bitwarden?**', [
      { id: 'yes', label: 'Sim, já tem', kind: 'pri', run: () => { meSay('Sim, já tem'); stConnect(); } },
      { id: 'no', label: 'Não, ainda não', run: () => { meSay('Não, ainda não'); stCreate(); } },
      { id: 'unsure', label: 'Não sei', kind: 'ghost', run: () => { meSay('Não sei'); stUnsure(); } },
    ], { stage: 'account' });
  }
  function stUnsure() {
    ask('Um jeito fácil de descobrir: pergunte para quem cuida da informática, ou procure no e-mail da empresa mensagens do **Bitwarden** (por exemplo, “Bem-vindo ao Bitwarden” ou um convite para uma organização). Se ninguém conhece, provavelmente ainda não tem.', [
      { id: 'yes', label: 'Tem sim', kind: 'pri', run: () => { meSay('Tem sim'); stConnect(); } },
      { id: 'no', label: 'Não tem', run: () => { meSay('Não tem'); stCreate(); } },
    ], { stage: 'account' });
  }
  function stCreate() {
    setStage('create');
    say('Sem problema! Criar é rápido. Faça estes passos no **navegador** (pode deixar o Task REC aberto):', [
      stepCards([
        { pic: PIC.pricing, text: 'Abra a página de planos e escolha o **Grátis** — dá para começar sem pagar nada.', link: { href: LINK.pricing, text: 'Abrir os planos do Bitwarden' } },
        { pic: PIC.register, text: 'Crie a conta de quem vai **administrar**, com o **e-mail da empresa**.', link: { href: LINK.register, text: 'Criar a conta no Bitwarden' } },
        { pic: PIC.master, text: 'Escolha uma **senha mestra** forte (12 caracteres ou mais) e guarde num lugar seguro. **Se esquecer, ninguém recupera** — nem o Bitwarden.' },
        { pic: PIC.neworg, text: 'Já dentro do Bitwarden, clique em **Nova organização**, coloque o **nome da empresa** e escolha o plano **Grátis**.' },
      ]),
      planCompare(),
    ]);
    ask('Quando terminar, me avise aqui.', [
      { id: 'done', label: 'Pronto, já criei', kind: 'pri', icon: 'check', run: () => { meSay('Pronto, já criei'); stConnect(); } },
      { id: 'later', label: 'Vou fazer isso depois', kind: 'ghost', run: () => {
        meSay('Vou fazer isso depois');
        ask('Combinado! Quando a conta estiver pronta, volte em **Configurar cofre** que eu continuo daqui.', [
          { id: 'areas', label: 'Voltar para as áreas', kind: 'pri', icon: 'left', run: () => TR.ui.go('areas') },
          { id: 'done', label: 'Já criei, vamos continuar', run: () => stConnect() },
        ]);
      } },
    ], { stage: 'create' });
  }

  /** Grátis × Teams, side by side (used in the tutorial and when choosing). */
  function planCompare() {
    return el('div', { class: 'notebox neutral vt-note vt-plans', html: TR.html`${icon('users')}<div>
      <p><b>Grátis (o padrão):</b> a equipe usa <b>uma conta só</b>. Quem administra passa o <b>e-mail e a senha mestra</b> da conta para os colegas, e cada um abre o cofre no computador dele. Funciona com <b>quantas pessoas quiser</b> no Task REC, e todos usam todas as senhas.</p>
      <p><b>Atenção:</b> quem tem a senha mestra também consegue <b>ver as senhas</b> no site do Bitwarden. Passe só para quem vai usar e, se alguém sair da equipe, <b>troque a senha mestra</b>.</p>
      <p><b>Teams (pago, por pessoa):</b> cada pessoa tem <b>conta própria</b> e só usa as senhas que você liberar. Para tirar o acesso de alguém, basta removê-la — sem trocar a senha de ninguém.</p></div>` });
  }
  /** Asks once how the team enters the vault; saved as cfg.plan ('free' | 'teams'). */
  function stPlan(next) {
    setStage('coll');
    ask('Antes das gavetas: **como a equipe vai entrar no cofre?**', [
      { id: 'free', label: 'Todos com a mesma conta (Grátis)', kind: 'pri', icon: 'users', run: async () => {
        meSay('Todos com a mesma conta (Grátis)');
        try { await saveCfg({ plan: 'free' }, { summary: 'escolheu o plano Grátis do cofre (uma conta para a equipe)' }); } catch (e) { return flowError(e, () => stPlan(next)); }
        next();
      } },
      { id: 'teams', label: 'Cada um com a sua conta (Teams)', icon: 'user', run: async () => {
        meSay('Cada um com a sua conta (Teams)');
        try { await saveCfg({ plan: 'teams' }, { summary: 'escolheu o plano Teams do cofre (uma conta por pessoa)' }); } catch (e) { return flowError(e, () => stPlan(next)); }
        next();
      } },
    ], { stage: 'coll', extra: planCompare });
  }
  const FREE_SHARE = 'Como vocês vão usar **uma conta só**, não precisa convidar ninguém. Em cada computador, quando uma tarefa precisar de senha, o Task REC pede para **abrir o cofre**: a pessoa digita o **e-mail e a senha mestra da conta da empresa** no formulário seguro — uma vez por computador.\n\n**Importante:** passe a senha mestra pessoalmente (nunca por WhatsApp ou e-mail) e só para quem vai usar o Task REC. Se alguém sair da equipe, **troque a senha mestra** no Bitwarden e passe a nova para quem fica.';
  function stShareFree() {
    setStage('people');
    say(FREE_SHARE);
    stItems();
  }

  /* ---------- 3. connect ---------- */
  function stConnect() {
    ask('Agora vamos **conectar** o cofre neste computador. Você vai digitar o **e-mail** e a **senha mestra** da conta do Bitwarden — e, se a conta pedir, o **código de verificação** (o de 6 números do aplicativo ou do e-mail).', [
      { id: 'open', label: 'Abrir o formulário seguro', kind: 'pri', icon: 'lock', run: doConnect },
    ], { stage: 'connect', extra: () => el('div', { class: 'vt-tip', html: TR.html`${icon('lock')}<span>Por segurança, <b>nada disso é digitado aqui na conversa</b>: vou abrir um <b>formulário seguro</b>. O que você digita lá vai direto para o cofre.</span>` }) });
  }
  async function doConnect() {
    const st = S;
    let status = null;
    const stop = thinking('Conferindo o programa do cofre neste computador');
    try { status = await call('vault.status'); } catch (e) { stop(); return flowError(e, doConnect); }
    stop();
    if (!alive(st)) return;
    setLive(fromStatus(status));
    if (status?.installed === false) {
      return ask('Antes, este computador precisa do **programa do cofre** (Bitwarden). O Task REC instala sozinho — é só apertar o botão e esperar.', [
        { id: 'setup', label: 'Preparar este computador', kind: 'pri', icon: 'download', run: async () => { await TR.desk?.setup?.open?.(); if (alive(st)) stConnect(); } },
      ]);
    }
    const ok = await secureLogin({ mode: 'connect', loggedIn: !!status?.loggedIn, email: status?.email || '', serverUrl: status?.serverUrl || cfg?.serverUrl || '' });
    if (!alive(st)) return;
    if (!ok) {
      return ask('Tudo bem, a janela foi fechada sem conectar. Quando quiser, é só abrir de novo.', [
        { id: 'open', label: 'Abrir o formulário seguro', kind: 'pri', icon: 'lock', run: doConnect },
      ], { stage: 'connect' });
    }
    say('Pronto! O cofre está **conectado e aberto** neste computador.');
    stOrg();
  }

  /* ---------- 4. organization ---------- */
  async function stOrg() {
    const st = S;
    setStage('org');
    const stop = thinking('Procurando as organizações da conta');
    let orgs;
    // the Bitwarden program keeps a local copy: an organization created on the site after the login only shows up after a sync
    try { await call('vault.sync'); } catch (e) { logErr('sync', e); }
    try { orgs = (await call('vault.orgs')) || []; } catch (e) { stop(); return flowError(e, async () => { if (await requireOpen()) stOrg(); }); }
    stop();
    if (!alive(st)) return;
    const choose = async (o, said) => {
      meSay(said || o.name);
      try {
        const serverUrl = live.serverUrl || cfg?.serverUrl || SERVERS[0].url;
        const changed = cfg?.orgId && cfg.orgId !== o.id;
        await saveCfg({ provider: 'bitwarden', serverUrl, orgId: o.id, orgName: o.name, ...(changed ? { memberCollections: {}, memberLinks: {}, configured: false } : {}) },
          { summary: `ligou o cofre de senhas à organização “${o.name}” do Bitwarden` });
      } catch (e) { return flowError(e, () => choose(o, said)); }
      if (alive(st)) stCollections();
    };
    if (!orgs.length) {
      return ask('Não achei nenhuma **organização** nessa conta. A organização é o **cofre da empresa**, que pode ser dividido entre as pessoas. Crie uma no Bitwarden: **Nova organização** → nome da empresa → plano.', [
        { id: 'again', label: 'Já criei, procurar de novo', kind: 'pri', icon: 'refresh', run: () => stOrg() },
        { id: 'areas', label: 'Voltar para as áreas', kind: 'ghost', run: () => TR.ui.go('areas') },
      ], { extra: () => stepCards([{ pic: PIC.neworg, text: 'No Bitwarden, clique em **Nova organização**, coloque o nome da empresa e escolha o plano.' }]) });
    }
    if (orgs.length === 1) {
      const o = orgs[0];
      return ask(`Encontrei a organização **${o.name}**. É o cofre da empresa?`, [
        { id: 'yes', label: 'Sim, é essa', kind: 'pri', icon: 'check', run: () => choose(o, 'Sim, é essa') },
        { id: 'no', label: 'Não é essa', kind: 'ghost', run: () => {
          meSay('Não é essa');
          ask('Então a organização certa deve estar em **outra conta** do Bitwarden. Vamos conectar com a conta certa?', [
            { id: 'other', label: 'Conectar com outra conta', kind: 'pri', icon: 'lock', run: doConnect },
            { id: 'again', label: 'Procurar de novo', run: () => stOrg() },
          ]);
        } },
      ]);
    }
    return ask('Encontrei **mais de uma organização** nessa conta. Qual é a da empresa?', orgs.map((o, i) => ({ id: 'org' + i, label: o.name, kind: i === 0 ? 'pri' : '', run: () => choose(o) })));
  }

  /* ---------- 5. collections (one "gaveta" per person) ---------- */
  async function stCollections() {
    const st = S;
    setStage('coll');
    const team = await teamList();
    if (!alive(st)) return;
    if (!cfg?.plan && !cfg?.configured) return stPlan(stCollections);
    if (isFree()) {
      return ask(`Vou criar **uma gaveta só**, “${TEAM_COLL}”, para as senhas da empresa (no Bitwarden, a gaveta se chama **coleção**). No plano Grátis, **toda a equipe** usa todas as senhas.`, [
        { id: 'create', label: 'Criar a gaveta', kind: 'pri', icon: 'folder', run: () => doCollections() },
      ]);
    }
    const preview = () => el('div', { class: 'vt-people' }, ...team.map((m) => el('div', { class: 'vt-prow' }, avatar(m), el('span', { class: 'vt-pn', text: m.name }),
      el('span', { class: 'vt-coll', html: TR.html`${icon('folder')}<span>${collName(m, team)}</span>` }))));
    ask('Agora vou criar uma **gaveta** para cada pessoa da equipe (no Bitwarden, a gaveta se chama **coleção**). Assim cada pessoa só enxerga as senhas que você liberar para ela.', [
      { id: 'create', label: 'Criar as gavetas', kind: 'pri', icon: 'folder', run: () => doCollections() },
    ], { extra: preview });
  }
  /** Creates the missing collections ("Task REC · Nome") and saves the map memberId → collectionId. */
  async function ensureCollections({ onProgress } = {}) {
    const team = await teamList();
    const existing = (await call('vault.collections', { orgId: cfg.orgId })) || [];
    if (isFree()) {
      let c = existing.find((x) => x.id === cfg.teamCollectionId) || existing.find((x) => x.name === TEAM_COLL);
      let created = 0;
      if (!c) { onProgress?.(null); c = await call('vault.createCollection', { orgId: cfg.orgId, name: TEAM_COLL }); created = 1; }
      const map = Object.fromEntries(team.map((m) => [m.id, c.id]));
      const first = !cfg.configured;
      await saveCfg({ memberCollections: map, teamCollectionId: c.id, configured: true, ...(first ? { configuredBy: meNow()?.id || null, configuredAt: Date.now() } : {}) },
        first ? { summary: `configurou o cofre de senhas (organização “${cfg.orgName}”, plano Grátis, uma gaveta para a equipe)` } : { silent: true });
      return { team, created, map };
    }
    const map = { ...(cfg.memberCollections || {}) };
    let created = 0;
    for (const m of team) {
      const name = collName(m, team);
      if (map[m.id] && existing.some((c) => c.id === map[m.id])) continue;
      const found = existing.find((c) => c.name === name);
      if (found) { map[m.id] = found.id; continue; }
      onProgress?.(m);
      const c = await call('vault.createCollection', { orgId: cfg.orgId, name });
      map[m.id] = c.id; existing.push(c); created++;
    }
    const first = !cfg.configured;
    await saveCfg({ memberCollections: map, configured: true, ...(first ? { configuredBy: meNow()?.id || null, configuredAt: Date.now() } : {}) },
      created || first ? { summary: first ? `configurou o cofre de senhas (organização “${cfg.orgName}”, ${plural(team.length, 'gaveta', 'gavetas')})` : `criou ${plural(created, 'gaveta nova', 'gavetas novas')} no cofre` } : { silent: true });
    return { team, created, map };
  }
  async function doCollections() {
    const st = S;
    if (!(await requireOpen('Para criar as gavetas, o cofre precisa estar aberto neste computador.'))) return stCollections();
    const stop = thinking('Criando as gavetas');
    let r;
    try { r = await ensureCollections(); } catch (e) { stop(); return flowError(e, doCollections); }
    stop();
    if (!alive(st)) return;
    if (isFree()) {
      say(r.created ? `Pronto! Criei a gaveta **${TEAM_COLL}** no cofre.` : `Pronto! A gaveta **${TEAM_COLL}** já estava no cofre.`);
      return stShareFree();
    }
    say(r.created ? `Pronto! Criei **${plural(r.created, 'gaveta', 'gavetas')}** no cofre.` : 'Pronto! As gavetas da equipe já estavam no cofre.');
    stPeople();
  }

  /* ---------- 6. people: invitations and access ---------- */
  async function stPeople() {
    const st = S;
    setStage('people');
    const team = await teamList();
    if (!alive(st)) return;
    const onlyMe = team.length <= 1;
    // the two option cards belong to the question (class vt-acts): they switch off with it
    const extra = () => {
      const btn = (id, cls, ic, label, fn) => {
        const b = el('button', { type: 'button', class: 'vt-chp ' + cls, 'data-choice': id, html: TR.html`${icon(ic)}<span>${label}</span>` });
        b.addEventListener('click', () => { if (b.disabled) return; deactivate(); b.classList.add('chosen'); if (S) S.pending = null; meSay(label); fn(); });
        return b;
      };
      const opt = (pic, tag, title, text, b) => el('div', { class: 'vt-opt' }, el('div', { class: 'vt-opt-pic', html: TR.raw(pic()) }), el('div', { class: 'vt-opt-tag', text: tag }), el('h5', { text: title }), rich(text), el('div', { class: 'vt-opt-b' }, b));
      return el('div', { class: 'vt-opts vt-acts' },
        opt(PIC.apikey, 'Jeito 1 — automático', 'O Task REC convida', 'Com a **chave da organização**, o Task REC convida cada pessoa por e-mail e já libera a gaveta dela.', btn('auto', 'pri', 'key', 'Usar a chave da organização', stPeopleAuto)),
        opt(PIC.members, 'Jeito 2 — você mesmo', 'Eu faço no site', 'Eu mostro, passo a passo, onde clicar no **Admin Console** do Bitwarden.', btn('manual', '', 'compass', 'Ver o passo a passo', stPeopleManual)));
    };
    ask('Cada pessoa precisa de uma **conta própria** no Bitwarden, dentro da organização da empresa, com acesso à **gaveta dela**. Dá para fazer de dois jeitos:'
      + (onlyMe ? '\n\nComo por enquanto **só você** está na equipe, pode **pular** esta parte e voltar aqui quando cadastrar mais pessoas.' : ''), [
      { id: 'skip', label: 'Pular por enquanto', kind: onlyMe ? 'pri' : 'ghost', run: () => { meSay('Pular por enquanto'); stItems(); } },
    ], { stage: 'people', extra });
  }
  function stPeopleAuto() {
    setStage('people.auto');
    say('A **chave da organização** fica no **Admin Console** do Bitwarden:', stepCards([
      { pic: PIC.settings, text: 'Abra o **Admin Console** e vá em **Configurações → Informações da organização**.', link: { href: adminUrl('settings/account'), text: 'Abrir o Admin Console' } },
      { pic: PIC.apikey, text: 'Desça até **Chave de API** e clique em **Ver chave de API**. Confirme com a sua senha mestra.' },
      { pic: PIC.apifields, text: 'Copie o **client_id** e o **client_secret** e cole no formulário seguro.' },
    ]));
    ask('A chave fica **só na memória** enquanto o Task REC estiver aberto — não é salva em lugar nenhum.', [
      { id: 'open', label: 'Abrir o formulário seguro', kind: 'pri', icon: 'lock', run: doApiConnect },
      { id: 'manual', label: 'Prefiro fazer no site', kind: 'ghost', run: () => { meSay('Prefiro fazer no site'); stPeopleManual(); } },
    ]);
  }
  async function doApiConnect() {
    const st = S;
    const ok = await apiKeyModal();
    if (!alive(st)) return;
    if (!ok) return ask('A chave não foi conectada. Quer tentar de novo?', [
      { id: 'open', label: 'Abrir o formulário seguro', kind: 'pri', icon: 'lock', run: doApiConnect },
      { id: 'manual', label: 'Prefiro fazer no site', kind: 'ghost', run: () => stPeopleManual() },
    ]);
    say('Chave conectada. ✓');
    stInviteForm();
  }
  async function stInviteForm() {
    const st = S;
    const stop = thinking('Vendo quem já está na organização');
    let team, orgMembers;
    try { team = await teamList(); orgMembers = (await call('vault.api.members')) || []; } catch (e) { stop(); return flowError(e, stInviteForm); }
    stop();
    if (!alive(st)) return;
    const links = cfg?.memberLinks || {};
    const rows = team.map((m) => {
      const known = links[m.id]?.email || (m.id === meNow()?.id ? live.email : '') || orgMembers.find((x) => x.name && String(x.name).toLowerCase() === String(m.name).toLowerCase())?.email || '';
      const inp = inputEl({ type: 'email', placeholder: 'e-mail da pessoa', value: known, maxlength: 200 });
      inp.classList.add('input-sm');
      const status = el('span', { class: 'vt-st' });
      const found = known && orgMembers.find((x) => String(x.email || '').toLowerCase() === known.toLowerCase());
      if (found) status.append(el('span', { class: 'chip ok', text: found.status === 0 ? 'já convidada' : 'já está na organização' }));
      return { m, inp, status, row: el('div', { class: 'vt-prow' }, avatar(m), el('span', { class: 'vt-pn', text: m.name }), inp, status) };
    });
    const card = el('div', { class: 'vt-people vt-invite' }, ...rows.map((r) => r.row));
    ask('Confira o **e-mail** de cada pessoa. O Bitwarden manda o convite para esse e-mail; quem já está na organização só ganha acesso à gaveta.', [
      { id: 'go', label: 'Convidar e liberar as gavetas', kind: 'pri', icon: 'users', run: () => doInvites(rows, orgMembers) },
      { id: 'skip', label: 'Fazer isso depois', kind: 'ghost', run: async () => { await call('vault.api.disconnect').catch(() => {}); stItems(); } },
    ], { extra: card });
  }
  async function doInvites(rows, orgMembers) {
    const st = S;
    const links = { ...(cfg?.memberLinks || {}) };
    let invited = 0, granted = 0, failed = 0;
    for (const r of rows) r.inp.disabled = true;
    const stop = thinking('Convidando as pessoas');
    for (const r of rows) {
      const email = r.inp.value.trim();
      r.status.replaceChildren();
      if (!email) { r.status.append(el('span', { class: 'chip', text: 'sem e-mail — pulado' })); continue; }
      if (!validEmail(email)) { r.status.append(el('span', { class: 'chip warn', text: 'e-mail inválido' })); failed++; continue; }
      const col = colOf(r.m.id);
      try {
        const om = orgMembers.find((x) => String(x.email || '').toLowerCase() === email.toLowerCase());
        if (om) {
          const cols = [...new Set([...(om.collections || []), ...(col ? [col] : [])])];
          await call('vault.api.setMemberCollections', { memberId: om.id, collectionIds: cols });
          links[r.m.id] = { email, bwMemberId: om.id, status: om.status === 0 ? 'invited' : 'ok', at: Date.now() };
          r.status.append(el('span', { class: 'chip ok', text: 'gaveta liberada' }));
          granted++;
        } else {
          const nm = await call('vault.api.invite', { email, collectionIds: col ? [col] : [] });
          links[r.m.id] = { email, bwMemberId: nm?.id || null, status: 'invited', at: Date.now() };
          r.status.append(el('span', { class: 'chip ok', text: 'convite enviado' }));
          invited++;
        }
      } catch (e) {
        logErr('invite', e);
        r.status.append(el('span', { class: 'chip err', text: 'não deu certo', title: friendly(e) }));
        failed++;
      }
    }
    stop();
    try { await call('vault.api.disconnect'); } catch { /* memory only anyway */ }
    try { await saveCfg({ memberLinks: links, peopleMode: 'auto' }, { silent: true }); } catch (e) { logErr('links', e); }
    if ((invited || granted) && !isDemo()) {
      try { await TR.audit?.log?.('vault.people', { targetType: 'vault', targetId: 'cfg', targetName: cfg?.orgName || 'Cofre', summary: `convidou ${plural(invited, 'pessoa', 'pessoas')} para o cofre e liberou ${plural(invited + granted, 'gaveta', 'gavetas')}` }); } catch { /* never throws */ }
    }
    if (!alive(st)) return;
    say(`Pronto: **${plural(invited, 'convite enviado', 'convites enviados')}** e **${plural(granted, 'gaveta liberada', 'gavetas liberadas')}**${failed ? ` (${plural(failed, 'pessoa ficou', 'pessoas ficaram')} de fora — passe o mouse em “não deu certo” para ver o motivo)` : ''}. Desconectei a chave da organização.`);
    if (invited) {
      say('Agora falta uma coisinha que o Bitwarden exige que seja feita **por você**: quando cada pessoa **aceitar o convite** (pelo e-mail) e criar a senha mestra dela, entre no **Admin Console → Membros** e clique em **Confirmar** ao lado do nome dela.',
        el('div', { class: 'vt-linkrow' }, link(adminUrl('members'), 'Abrir Membros no Admin Console')));
    }
    stItems();
  }
  async function stPeopleManual() {
    const st = S;
    setStage('people.manual');
    const team = await teamList();
    if (!alive(st)) return;
    say('Faça isto no **Admin Console** do Bitwarden, **uma vez para cada pessoa**:', [
      stepCards([
        { pic: PIC.members, text: 'Abra o Admin Console e clique em **Membros → Convidar membro**.', link: { href: adminUrl('members'), text: 'Abrir Membros no Admin Console' } },
        { pic: PIC.invite, text: 'Digite o **e-mail** da pessoa e escolha o tipo **Usuário**.' },
        { pic: PIC.collections, text: 'Na aba **Coleções**, marque a gaveta **Task REC · Nome da pessoa** com a permissão **Pode ver**. Clique em **Salvar**.' },
        { pic: PIC.mail, text: 'A pessoa recebe um e-mail, **aceita o convite** e cria a **senha mestra dela**. Depois, você volta em **Membros** e clica em **Confirmar**.' },
      ]),
    ]);
    const links = { ...(cfg?.memberLinks || {}) };
    const card = () => el('div', { class: 'vt-people' }, ...team.map((m) => {
      // the account that set up the vault is already in the organization (as its owner): nothing to invite
      if (isOwnerRow(m)) {
        return el('div', { class: 'vt-prow' }, avatar(m), el('span', { class: 'vt-pn', text: m.name }),
          el('span', { class: 'vt-coll', html: TR.html`${icon('folder')}<span>${collName(m, team)}</span>` }), el('span', { class: 'chip ok', text: 'conta que configurou o cofre' }));
      }
      const cb = el('input', { type: 'checkbox', class: 'check', 'aria-label': 'Feito para ' + m.name });
      cb.checked = !!links[m.id]?.manual;
      cb.addEventListener('change', async () => {
        links[m.id] = { ...(links[m.id] || {}), manual: cb.checked, at: Date.now() };
        try { await saveCfg({ memberLinks: links, peopleMode: 'manual' }, { silent: true }); } catch (e) { logErr('links', e); }
      });
      return el('label', { class: 'vt-prow' }, avatar(m), el('span', { class: 'vt-pn', text: m.name }),
        el('span', { class: 'vt-coll', html: TR.html`${icon('folder')}<span>${collName(m, team)}</span>` }), el('span', { class: 'vt-done' }, cb, el('span', { text: 'Feito' })));
    }));
    ask('Vá marcando aqui quem você já convidou — assim você não se perde.', [
      { id: 'next', label: 'Pronto, continuar', kind: 'pri', icon: 'check', run: () => { meSay('Pronto, continuar'); stItems(); } },
      { id: 'auto', label: 'Prefiro o jeito automático', kind: 'ghost', run: () => stPeopleAuto() },
    ], { extra: card });
  }

  /** The Task REC person whose Bitwarden account set up the vault (owner of the organization). */
  function isOwnerRow(m) {
    if (!m) return false;
    if (cfg?.configuredBy) return m.id === cfg.configuredBy;
    return m.id === meNow()?.id;
  }

  /* ---------- 7. passwords + access matrix ---------- */
  function stItems() {
    setStage('items');
    const n = items.length;
    ask(n ? `Agora as **senhas dos sites**. Já há **${plural(n, 'senha', 'senhas')}** no cofre — você pode guardar outras e mudar quem pode usar cada uma.`
      : 'Último passo: cadastrar aqui as **senhas dos sites** que as tarefas vão usar — por exemplo, o login do portal da prefeitura ou do gov.br. Clique em **Nova senha** para cada uma.\n\nO Task REC guarda a senha no Bitwarden e, na hora de executar uma tarefa, **digita sozinho no site**.'
        + (isFree() ? ' No plano Grátis, **toda a equipe** pode usar todas as senhas que você cadastrar.' : ' Para cada senha, você escolhe **quem pode usar**.'), [
      { id: 'new', label: 'Nova senha', kind: 'pri', icon: 'plus', run: () => doNewItem() },
      { id: 'later', label: n ? 'Terminei' : 'Fazer isso depois', kind: 'ghost', run: () => stDone() },
    ], { extra: n ? matrixCard : null });
  }
  async function doNewItem(kind) {
    const st = S;
    if (!(await requireOpen('Para guardar uma senha nova, o cofre precisa estar aberto neste computador.'))) { if (alive(st)) stItems(); return; }
    const it = await itemForm({ kind });
    if (!alive(st)) return;
    if (!it) return stItems();
    const team = await teamList();
    const names = team.filter((m) => (it.members || []).includes(m.id)).map((m) => firstName(m.name));
    say(isFree() ? `Guardei **${it.label}** no cofre. ✓ Toda a equipe pode usar.` : `Guardei **${it.label}** no cofre. ✓ Quem pode usar: **${joinNames(names) || 'ninguém'}**.`);
    ask('Quer guardar outra?', [
      { id: 'new', label: 'Outra senha', kind: 'pri', icon: 'plus', run: () => doNewItem() },
      { id: 'done', label: 'Terminei', kind: 'ghost', icon: 'check', run: () => { meSay('Terminei'); stDone(); } },
    ], { extra: matrixCard });
  }
  function stDone() {
    setStage('done');
    const team = Object.keys(cfg?.memberCollections || {}).length;
    if (isFree()) {
      say(`Pronto! O cofre está **configurado**. ✓\n\n- Organização: **${cfg?.orgName || '—'}** (plano **Grátis**)\n- Uma gaveta para a equipe: **${TEAM_COLL}**\n- **${plural(items.length, 'senha guardada', 'senhas guardadas')}**\n\nQuando uma tarefa precisar de uma senha, cada pessoa abre o cofre **uma vez** no computador dela, com o **e-mail e a senha mestra da conta da empresa**. Daí em diante o Task REC digita sozinho.`);
      return ask('O que você quer fazer agora?', [
        { id: 'areas', label: 'Voltar para as áreas', kind: 'pri', icon: 'left', run: () => TR.ui.go('areas') },
        { id: 'new', label: 'Nova senha', icon: 'plus', run: () => doNewItem() },
      ]);
    }
    say(`Pronto! O cofre está **configurado**. ✓\n\n- Organização: **${cfg?.orgName || '—'}**\n- **${plural(team, 'gaveta', 'gavetas')}** da equipe\n- **${plural(items.length, 'senha guardada', 'senhas guardadas')}**\n\nQuando uma tarefa precisar de uma senha, cada pessoa abre o cofre **uma vez** no computador dela, com a **senha mestra dela**. Daí em diante o Task REC digita sozinho.`);
    ask('O que você quer fazer agora?', [
      { id: 'areas', label: 'Voltar para as áreas', kind: 'pri', icon: 'left', run: () => TR.ui.go('areas') },
      { id: 'new', label: 'Nova senha', icon: 'plus', run: () => doNewItem() },
    ]);
  }

  /* ---------- already configured: management ---------- */
  /** View-only access: explain, and offer only what does not write (Bitwarden itself is not touched either). */
  function stReadOnly(first = true) {
    setStage(cfg?.configured ? 'manage' : 'intro');
    say(`${RO_TEXT()}\n\nPor isso, aqui não dá para configurar o cofre nem guardar senhas.${first && cfg?.configured ? ` O cofre está ligado à organização **${cfg?.orgName || 'do Bitwarden'}**.` : ''}`);
    ask('O que você quer fazer?', [
      { id: 'how', label: 'Como funciona e por que é seguro', icon: 'shield', run: () => { meSay('Como funciona e por que é seguro'); stWhat(() => stReadOnly(false)); } },
      { id: 'areas', label: 'Voltar para as áreas', kind: 'ghost', run: () => TR.ui.go('areas') },
    ]);
  }
  function stManage(first = true) {
    setStage('manage');
    if (first) say(isFree() ? `O cofre da empresa já está ligado à organização **${cfg?.orgName || 'do Bitwarden'}** (plano **Grátis**: toda a equipe usa a mesma conta e todas as senhas).`
      : `O cofre da empresa já está ligado à organização **${cfg?.orgName || 'do Bitwarden'}**. Aqui você guarda senhas e escolhe **quem pode usar** cada uma.`);
    ask('O que você quer fazer?', [
      { id: 'new', label: 'Nova senha', kind: 'pri', icon: 'plus', run: () => doNewItem() },
      isFree() ? { id: 'people', label: 'Como a equipe abre o cofre', icon: 'users', run: () => { meSay('Como a equipe abre o cofre'); say(FREE_SHARE); stManage(false); } }
        : { id: 'people', label: 'Pessoas no cofre', icon: 'users', run: () => { meSay('Pessoas no cofre'); stPeopleStatus(); } },
      { id: 'how', label: 'Como funciona e por que é seguro', icon: 'shield', run: () => { meSay('Como funciona e por que é seguro'); stWhat(() => stManage(false)); } },
      { id: 'org', label: 'Usar outra organização', kind: 'ghost', run: async () => {
        const yes = await TR.ui.confirm({ title: 'Ligar o cofre a outra organização?', text: 'As gavetas e as senhas que já estão no Bitwarden continuam lá. Você vai conectar de novo e escolher a organização.', ok: 'Sim, conectar de novo' });
        if (yes) { meSay('Usar outra organização'); stConnect(); } else stManage(false);
      } },
    ], { extra: matrixCard });
  }
  async function stPeopleStatus() {
    const st = S;
    const team = await teamList();
    if (!alive(st)) return;
    const links = cfg?.memberLinks || {};
    const missing = team.filter((m) => !colOf(m.id));
    const card = () => el('div', { class: 'vt-people' }, ...team.map((m) => {
      const l = links[m.id] || {};
      const acc = l.status === 'ok' || isOwnerRow(m) ? ['ok', 'acesso liberado'] : l.status === 'invited' ? ['warn', 'convidada'] : l.manual ? ['ok', 'feito no site'] : ['', 'ainda não convidada'];
      return el('div', { class: 'vt-prow' }, avatar(m), el('span', { class: 'vt-pn', text: m.name }),
        colOf(m.id) ? el('span', { class: 'vt-coll', html: TR.html`${icon('folder')}<span>${collName(m, team)}</span>` }) : el('span', { class: 'chip warn', text: 'sem gaveta' }),
        el('span', { class: 'chip ' + acc[0], text: acc[1] }));
    }));
    const choices = [];
    if (missing.length) choices.push({ id: 'coll', label: `Criar ${plural(missing.length, 'gaveta que falta', 'gavetas que faltam')}`, kind: 'pri', icon: 'folder', run: async () => { await doCollectionsOnly(); } });
    choices.push({ id: 'auto', label: 'Convidar com a chave da organização', kind: missing.length ? '' : 'pri', icon: 'key', run: () => stPeopleAuto() });
    choices.push({ id: 'manual', label: 'Ver o passo a passo', icon: 'compass', run: () => stPeopleManual() });
    choices.push({ id: 'back', label: 'Voltar', kind: 'ghost', run: () => stManage(false) });
    ask(missing.length ? `**${joinNames(missing.map((m) => firstName(m.name)))}** ainda não ${missing.length === 1 ? 'tem gaveta' : 'têm gaveta'} no cofre. Quem entrou na equipe depois precisa de uma.` : 'Estas são as pessoas da equipe e as gavetas delas no cofre:', choices, { extra: card });
  }
  async function doCollectionsOnly() {
    const st = S;
    if (!(await requireOpen('Para criar as gavetas, o cofre precisa estar aberto neste computador.'))) return stPeopleStatus();
    const stop = thinking('Criando as gavetas');
    try { const r = await ensureCollections(); stop(); if (alive(st)) say(`Pronto! Criei **${plural(r.created, 'gaveta', 'gavetas')}**.`); } catch (e) { stop(); return flowError(e, doCollectionsOnly); }
    if (alive(st)) stPeopleStatus();
  }

  /* ---------- the access matrix (passwords × people) ---------- */
  function matrixCard() {
    // only the newest table stays in the conversation (older ones would show the same thing)
    S?.col?.querySelectorAll('.vt-mx-card').forEach((c) => c.remove());
    const card = el('div', { class: 'vt-mx-card' });
    let drawing = false, again = false;
    const draw = async () => {
      if (drawing) { again = true; return; }
      drawing = true;
      try { await drawNow(); } catch (e) { logErr('matrix', e); } finally { drawing = false; }
      if (again && card.isConnected) { again = false; draw(); }
    };
    const drawNow = async () => {
      const team = await teamList();
      const cols = isFree() ? [] : team;
      const head = el('div', { class: 'vt-mx-head' }, isFree() ? el('div', {}, el('b', { text: 'Senhas da equipe' }), el('div', { class: 'muted small', text: 'Plano Grátis: toda a equipe usa todas as senhas.' }))
        : el('div', {}, el('b', { text: 'Quem pode usar cada senha' }), el('div', { class: 'muted small', text: 'Marque ou desmarque: muda na hora, no Bitwarden e aqui.' })));
      const add = el('button', { type: 'button', class: 'btn btn-sm', html: TR.html`${icon('plus')}<span>Nova senha</span>` });
      add.addEventListener('click', () => doNewItem());
      head.append(add);
      if (!items.length) { card.replaceChildren(head, el('div', { class: 'vt-mx-empty', text: 'Nenhuma senha guardada ainda.' })); return; }
      const table = el('table', { class: 'vt-mx' });
      const thr = el('tr', {}, el('th', { class: 'vt-mx-item', scope: 'col', text: 'Senha' }));
      for (const m of cols) thr.append(el('th', { scope: 'col', title: m.name + (colOf(m.id) ? '' : ' — sem gaveta no cofre') }, el('div', { class: 'vt-mx-who' }, avatar(m), el('span', { text: firstName(m.name) }))));
      thr.append(el('th', { class: 'vt-mx-x' }));
      const tbody = el('tbody');
      for (const it of items) {
        const tr = el('tr', {}, el('th', { scope: 'row', class: 'vt-mx-item' }, el('div', { class: 'vt-mx-name' }, el('span', { class: 'vt-pki', html: icon(KINDS[it.kind]?.icon || 'key') }),
          el('span', { class: 'vt-pkt' }, el('b', { text: it.label || 'Senha' }), el('small', { text: [KINDS[it.kind]?.short, it.site ? hostOf(it.site) : ''].filter(Boolean).join(' · ') })))));
        for (const m of cols) {
          const has = !!colOf(m.id);
          const cb = el('input', { type: 'checkbox', class: 'check', disabled: !has, 'aria-label': `${m.name} pode usar ${it.label}`, 'data-item': it.id, 'data-member': m.id });
          cb.checked = (it.members || []).includes(m.id);
          cb.addEventListener('change', async () => {
            cb.disabled = true;
            const ok = await toggleAccess(it, m.id, cb.checked, team);
            if (!ok) cb.checked = !cb.checked;
            cb.disabled = false;
          });
          tr.append(el('td', { title: has ? '' : 'Esta pessoa ainda não tem gaveta no cofre.' }, cb));
        }
        const more = el('button', { type: 'button', class: 'vt-mx-more', 'aria-label': 'Mais opções de ' + (it.label || 'senha'), html: icon('more') });
        more.addEventListener('click', () => TR.ui.menu(more, [
          { label: 'Alterar', icon: 'edit', onClick: async () => { if (await requireOpen('Para alterar a senha, o cofre precisa estar aberto neste computador.')) await itemForm({ item: it }); } },
          '-',
          { label: 'Remover do cofre', icon: 'trash', danger: true, onClick: () => removeItem(it) },
        ]));
        tr.append(el('td', { class: 'vt-mx-x' }, more));
        tbody.append(tr);
      }
      table.append(el('thead', {}, thr), tbody);
      card.replaceChildren(head, el('div', { class: 'vt-mx-scroll' }, table));
    };
    const refresh = () => { if (!card.isConnected) { watchers.delete(refresh); return; } draw(); };
    watchers.add(refresh);
    draw();
    return card;
  }

  /* ---------- free questions (Claude, kind 'vault.chat') ---------- */
  /** Text that looks like a password (or a key/code given with a value) is never shown nor sent. */
  /**
   * True when a chat message seems to carry a password or a code. Errs on the side of blocking: a blocked
   * question only costs a gentle "não escreva senhas aqui"; a leaked password would go to Claude.
   */
  const NOT_A_VALUE = /^(a|o|um|uma|de|do|da|que|qual|quais|para|pra|isso|essa|esse|ela|ele|mestra|nova|novo|forte|fraca|segura|seguro|aqui|agora|onde|como|quando|muito|longa|curta|grande|pequena|obrigat[oó]ria|necess[aá]ria|diferente|igual|mesma|mesmo|minha|sua|dele|dela|guardada|salva|certa|errada|v[aá]lida|vencida)$/i;
  function looksSecret(t) {
    const s = String(t || '').trim();
    if (!s) return false;
    // a strong-looking token: letters + digits + a symbol (not a link, not an e-mail address)
    const strong = (w) => {
      const x = w.replace(/^[("'“]+|[)"'”.,;:!?]+$/g, '');
      if (x.length < 8 || /^https?:\/\//i.test(x) || /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(x)) return false;
      return /[A-Za-zÀ-ÿ]/.test(x) && /\d/.test(x) && /[^\wÀ-ÿ.,\-/]/.test(x);
    };
    if (s.split(/\s+/).some(strong)) return true;
    // "senha/código/chave … é|:|= <valor>"
    for (const m of s.matchAll(/(senha|password|passe|pwd|chave|client[_ ]?secret|secret|segredo|token|c[oó]digo|pin)(?![a-zà-ÿ])[^\n?]{0,25}?(?:\s(?:é|eh|e|=|era|fica)\s+|\s*[:=]\s*)["'“]?([^\s"'”?]{4,})/gi)) {
      const v = m[2].replace(/[.,;:!]+$/, '');
      const plainWordQuestion = /^[a-zà-ÿ]+$/.test(v) && /\?\s*$/.test(s);
      if (v.length >= 4 && !NOT_A_VALUE.test(v) && !plainWordQuestion) return true;
    }
    // a two-step code: "código" near a 6–8 digit number
    if (/c[oó]digo\D{0,20}\b\d{6,8}\b/i.test(s)) return true;
    return false;
  }

  const FAQ = [
    [/esque(ci|cer|ço)|perd(i|er)|recuper/i, 'Se alguém **esquecer a senha mestra**, ninguém consegue recuperar — nem o Bitwarden. É isso que garante que só a empresa abre o cofre. Por isso, guarde a senha mestra num lugar seguro. Se uma pessoa da equipe esquecer a dela, quem administra pode **removê-la e convidá-la de novo** na organização.'],
    [/pre[çc]o|cust|pag|plano|gr[aá]tis|gratuit|valor|teams/i, 'O Task REC funciona com o plano **Grátis** do Bitwarden: a equipe usa **uma conta só** (quem administra passa o e-mail e a senha mestra para os colegas) e todos usam todas as senhas. Quem tem a senha mestra também vê as senhas no site do Bitwarden; se alguém sair, troque a senha mestra. No **Teams** (pago, por pessoa), cada pessoa tem conta própria e só usa as senhas que você liberar. Os valores estão na página de planos do Bitwarden.'],
    [/\bia\b|claude|intelig|rob[oô]/i, 'A IA **nunca vê as senhas**. O Task REC pega a senha no cofre e digita **direto no site**. Ela não aparece na tela, não vai para o Claude e não fica escrita em conversas, histórico, registros, POPs ou vídeos.'],
    [/segur|confi|hack|vaz|invad|roub/i, 'O Bitwarden embaralha as senhas **no seu computador** (criptografia **AES-256**) antes de mandar para a internet, e só quem sabe a **senha mestra** abre o cofre — nem o Bitwarden vê. O programa é **aberto** e passa por **auditorias independentes**.'],
    [/gaveta|cole[çc]/i, 'A **gaveta** (no Bitwarden, “coleção”) é uma pasta dentro do cofre da empresa. No plano **Grátis** há uma gaveta só, “Task REC · Equipe”, com todas as senhas. No **Teams**, cada pessoa tem a sua, “Task REC · Nome”, e a senha fica na gaveta de quem pode usar.'],
  ];
  function faq(text) {
    const hit = FAQ.find(([re]) => re.test(text));
    if (hit) return hit[1];
    // Claude switched off for this view is permanent: never invite to ask again
    return TR.ai?.blocked ? 'Essa eu não sei responder sem o Claude, que está desligado aqui. Siga os botões: eu explico cada passo.'
      : 'Agora não consegui perguntar ao Claude. Se quiser, pergunte de novo daqui a pouco — ou siga os botões: eu explico cada passo.';
  }
  function chatPrompt(text) {
    const hist = (S?.qa || []).slice(-4).map((x) => `Pessoa: ${x.q}\nGuia: ${x.a}`).join('\n\n') || '(nenhuma)';
    return `Você é o Guia do Task REC: um professor paciente que ajuda pessoas com pouca familiaridade com tecnologia. Agora você ajuda quem administra a empresa a ligar o cofre de senhas (Bitwarden) ao Task REC.

COMO FALAR
- Português do Brasil, "você", frases curtas, palavras do dia a dia. Se usar um termo técnico, explique entre parênteses.
- Responda em no máximo 6 frases curtas. Texto simples: pode usar **negrito** e listas com "- ".

FATOS (use só estes; se não souber, diga que não sabe e sugira a ajuda do Bitwarden)
- Bitwarden é um cofre digital de senhas. Criptografia de ponta a ponta (AES-256) feita no computador; conhecimento zero (só quem sabe a senha mestra abre; nem o Bitwarden vê as senhas); código aberto e auditado por empresas independentes.
- Se alguém esquecer a senha mestra, ninguém recupera (nem o Bitwarden).
- Plano Grátis (o padrão no Task REC): a equipe usa uma conta só do Bitwarden. Quem administra passa o e-mail e a senha mestra para os colegas; cada um abre o cofre no computador dele com esses dados; todos usam todas as senhas, que ficam na gaveta "Task REC · Equipe". Funciona com quantas pessoas quiser no Task REC. Quem tem a senha mestra também consegue ver as senhas no site do Bitwarden: passe só para quem vai usar e, se alguém sair da equipe, troque a senha mestra.
- Plano Teams (pago por pessoa): cada pessoa tem conta própria e só usa as senhas liberadas para ela; para tirar o acesso, basta remover a pessoa.
- No Task REC a IA nunca vê as senhas: o Task REC pega a senha no cofre e digita direto no site; a senha nunca vai para o Claude e nunca fica em conversas, histórico, registros, POPs ou vídeos. No Task REC ficam só o nome da senha, o site e quem pode usar.
- No Teams, cada pessoa da equipe tem conta própria no Bitwarden e uma "gaveta" (coleção "Task REC · Nome"). A senha fica nas gavetas de quem pode usar.
- Cada pessoa abre o cofre uma vez no computador dela (e-mail + senha mestra; depois só a senha mestra). Fica aberto enquanto o Task REC estiver aberto.
- (Só no Teams) A chave de API da organização (Admin Console → Configurações → Informações da organização → Chave de API) deixa o Task REC convidar pessoas e liberar gavetas sozinho; ela fica só na memória.
- Depois que a pessoa aceita o convite, quem administra precisa clicar em "Confirmar" em Admin Console → Membros.

REGRAS
- Nunca peça, aceite, repita ou adivinhe senhas, senha mestra, códigos ou chaves. Se a pessoa quiser informar uma, diga para usar o formulário seguro (a janelinha com cadeado).
- Não invente botões nem telas. Não prometa nada sobre preços além dos fatos.

ONDE ESTAMOS: ${(isFree() && { coll: 'criando a gaveta única da equipe (plano Grátis)', people: 'explicando como a equipe abre o cofre com a conta da empresa' }[S?.stage]) || STAGE_TEXT[S?.stage] || 'configurando o cofre'}.${cfg?.plan ? ` Plano escolhido: ${isFree() ? 'Grátis (uma conta para a equipe, uma gaveta só)' : 'Teams (uma conta e uma gaveta por pessoa)'}.` : ''} ${cfg?.configured ? 'O cofre já está configurado.' : 'O cofre ainda não está configurado.'} Senhas guardadas: ${items.length}.

CONVERSA RECENTE
${hist}

PERGUNTA DA PESSOA
${text}`;
  }
  async function onFree(text) {
    const st = S;
    if (!st || st.thinking) return;
    if (looksSecret(text)) {
      meSay('•••••• (apagado por segurança)');
      say('Opa! Parece que você escreveu uma **senha** (ou um código) aqui na conversa. Por segurança, eu **apaguei** a mensagem e **não** mandei para o Claude.\n\nSenhas só vão nos **formulários seguros** — as janelinhas com o cadeado.');
      return again();
    }
    meSay(text);
    st.thinking = true; syncComposer();
    const stop = thinking();
    let answer = '';
    try {
      const can = await TR.ai?.available?.();
      // Claude off for this view: say why once, then answer only from the ready-made answers
      if (!can) answer = (TR.ai?.blocked && !st.aiNoted ? `${TR.ai.errorText(TR.ai.blocked)}\n\n` : '') + faq(text);
      if (!can && TR.ai?.blocked) st.aiNoted = true;
      else {
        const r = await TR.ai.ask({ kind: 'vault.chat', input: chatPrompt(text) });
        answer = String(r?.text || '').trim() || faq(text);
      }
    } catch (e) {
      logErr('chat', e);
      const off = !!TR.ai?.blocked;
      answer = (e && e.code && TR.ai?.errorText && !(off && st.aiNoted) ? TR.ai.errorText(e.code) + '\n\n' : '') + faq(text);
      if (off) st.aiNoted = true;
    }
    stop();
    if (!alive(st)) return;
    st.thinking = false; syncComposer();
    st.qa.push({ q: text.slice(0, 400), a: answer.slice(0, 800) });
    say(answer);
    again();
  }
  function again() {
    const p = S?.pending;
    if (!p) return;
    ask(p.text, p.choices, { extra: p.extra, repeat: true });
  }

  /* ---------- composer (text + microphone + send) ---------- */
  function buildComposer(st) {
    const input = el('textarea', { rows: '1', 'aria-label': 'Pergunta para o guia', placeholder: 'Tire uma dúvida sobre o cofre…', autocomplete: 'off', spellcheck: 'true' });
    const send = el('button', { class: 'send', type: 'button', title: 'Enviar', 'aria-label': 'Enviar', html: icon('up'), disabled: true });
    const mic = el('button', { class: 'cb vt-mic', type: 'button', title: 'Falar em vez de digitar', 'aria-label': 'Falar em vez de digitar', html: icon('mic'), hidden: true });
    const note = el('span', { class: 'note vt-cnote', html: TR.html`${icon('lock')}<span>Não escreva senhas aqui: elas vão só nos formulários seguros.</span>` });
    const box = el('div', { class: 'composer vt-composer' }, input, el('div', { class: 'composer-row' }, el('div', { class: 'left' }, note), el('div', { class: 'right' }, mic, send)));
    const size = () => { input.style.height = 'auto'; input.style.height = Math.min(160, input.scrollHeight) + 'px'; };
    st.sync = () => { send.disabled = !input.value.trim() || st.thinking; };
    input.addEventListener('input', () => { size(); st.sync(); });
    const submit = async () => {
      const t = input.value.trim();
      if (!t || st.thinking) return;
      if (st.dictOn) { try { await st.dict?.stop?.(); } catch { /* ignore */ } }
      input.value = ''; size(); st.sync();
      await onFree(t);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    send.addEventListener('click', submit);
    TR.use?.('dictation')?.then((d) => {
      if (!alive(st) || !d) return;
      st.dict = d; mic.hidden = false;
      let base = '';
      st.offs.push(d.onPartial?.(({ text }) => { if (alive(st)) { input.value = (base ? base + ' ' : '') + (text || ''); size(); st.sync(); } }) || (() => {}));
      st.offs.push(d.onFinal?.(({ text }) => { if (alive(st)) { base = ((base ? base + ' ' : '') + (text || '')).trim(); input.value = base; size(); st.sync(); } }) || (() => {}));
      st.offs.push(d.onState?.(({ state, reason }) => {
        if (!alive(st)) return;
        st.dictOn = state === 'listening' || state === 'starting';
        mic.classList.toggle('on', st.dictOn);
        if (state === 'starting') base = input.value.trim();
        if (state === 'idle' && reason === 'unavailable') mic.hidden = true;
      }) || (() => {}));
    }).catch(() => {});
    mic.addEventListener('click', () => {
      const d = st.dict; if (!d) return;
      if (st.dictOn) { Promise.resolve(d.stop?.()).catch(() => {}); return; }
      Promise.resolve(d.start?.()).catch((e) => { const c = e?.code || e?.name || ''; if (c === 'not_granted') { mic.hidden = true; toast('Sem permissão para o microfone. Pode digitar normalmente.'); } else if (c !== 'dismissed') toast('Não consegui ligar o microfone agora.', { kind: 'err' }); });
    });
    st.input = input;
    return box;
  }
  function syncComposer() { try { S?.sync?.(); } catch { /* ignore */ } }

  /* ---------- right panel ---------- */
  function renderPanel() {
    const st = S;
    if (!st?.panel) return;
    const p = st.panel;
    const open = !!live.unlocked;
    const status = el('div', { class: 'panel-card vt-pstatus' + (open ? ' on' : '') },
      el('div', { class: 'panel-card-head', html: TR.html`${icon(open ? 'check' : 'lock')}<span>${open ? 'Cofre aberto' : 'Cofre fechado'}</span>` }),
      el('div', { class: 'vt-psub', text: open ? 'Aberto neste computador até você fechar o Task REC.' : cfg?.configured ? 'Abre com a senha mestra quando precisar.' : 'Ainda não conectado.' }));
    if (cfg?.orgName) status.append(el('div', { class: 'vt-porg', html: TR.html`${icon('building')}<span>${cfg.orgName}</span>` }));
    if (open) {
      const b = el('button', { type: 'button', class: 'btn btn-sm btn-block', html: TR.html`${icon('lock')}<span>Fechar o cofre</span>` });
      b.addEventListener('click', () => V.lock());
      status.append(b);
    } else if (cfg?.configured) {
      const b = el('button', { type: 'button', class: 'btn btn-sm btn-block', html: TR.html`${icon('key')}<span>Abrir o cofre</span>` });
      b.addEventListener('click', () => V.ensureUnlocked({ reason: 'Abra o cofre com a **sua senha mestra** do Bitwarden para guardar senhas e mudar quem pode usar cada uma.' }));
      status.append(b);
    }
    const done = {
      what: st.maxStageIdx >= 2 || !!cfg?.configured, account: st.maxStageIdx >= 4 || !!cfg?.orgId,
      connect: !!cfg?.orgId || open, org: !!cfg?.orgId, coll: !!cfg?.configured,
      people: isFree() ? !!cfg?.configured : Object.keys(cfg?.memberLinks || {}).length > 0, items: items.length > 0,
    };
    const curStage = { intro: 'what', what: 'what', account: 'account', create: 'account', connect: 'connect', org: 'org', coll: 'coll', people: 'people', 'people.auto': 'people', 'people.manual': 'people', items: 'items' }[st.stage];
    const ol = el('ol', { class: 'vt-plist' });
    const freeLabel = { coll: 'Gaveta da equipe', people: 'Como a equipe entra' };
    for (const s of STAGES) ol.append(el('li', { class: (done[s.id] ? 'ok' : '') + (curStage === s.id ? ' cur' : '') }, el('span', { class: 'vt-pdot', html: done[s.id] ? icon('check') : '' }), el('span', { text: (isFree() && freeLabel[s.id]) || s.label })));
    const steps = el('div', { class: 'panel-card' }, el('div', { class: 'panel-card-head', html: TR.html`${icon('compass')}<span>Passo a passo</span>` }), ol);
    const counts = el('div', { class: 'panel-card vt-pcounts' },
      el('div', {}, el('b', { text: String(items.length) }), el('span', { text: items.length === 1 ? 'senha guardada' : 'senhas guardadas' })),
      el('div', {}, el('b', { text: String(Object.keys(cfg?.memberCollections || {}).length) }), el('span', { text: 'gavetas da equipe' })));
    const safe = el('div', { class: 'panel-card vt-psafe' }, el('div', { class: 'panel-card-head', html: TR.html`${icon('shield')}<span>A IA nunca vê as senhas</span>` }),
      el('p', { text: 'O Task REC guarda só o nome da senha, o site e quem pode usar. A senha fica no Bitwarden e é digitada direto no site.' }));
    p.replaceChildren(el('div', { class: 'panel-title', text: 'Cofre de senhas' }), status, steps, counts, safe);
  }

  /* ---------- non-admin page ---------- */
  async function renderMember(root) {
    await start();
    const me = meNow();
    let admins = [];
    try { admins = (await teamList()).filter((m) => m.role === 'admin').map((m) => m.name); } catch { /* ignore */ }
    const mine = items.filter((i) => me && (isFree() || (i.members || []).includes(me.id)));
    const page = el('div', { class: 'page vt-member' });
    const box = el('div', { class: 'vt-mbox' },
      el('div', { class: 'vt-mbig', html: icon('lock') }),
      el('h1', { class: 'serif', text: 'Só o administrador configura o cofre' }),
      rich(`O cofre de senhas da empresa é ligado e cuidado por quem administra o Task REC${admins.length ? ` (**${joinNames(admins)}**)` : ''}. Você não precisa fazer nada aqui.`),
      rich(isFree() ? 'Quando uma tarefa precisar de uma senha, o Task REC pede para você **abrir o cofre** com o **e-mail e a senha mestra da conta da empresa** no Bitwarden (peça para quem administra) — uma vez, neste computador. Depois ele **digita a senha no site sozinho**. A IA nunca vê as senhas.'
        : 'Quando uma tarefa precisar de uma senha, o Task REC pede para você **abrir o cofre** com a **sua senha mestra** do Bitwarden — uma vez, neste computador. Depois ele **digita a senha no site sozinho**. A IA nunca vê as senhas.'));
    if (cfg?.configured) {
      const list = el('div', { class: 'vt-mine' }, el('b', { text: mine.length ? 'Senhas que você pode usar' : 'Ainda não há senhas liberadas para você.' }));
      if (mine.length) list.append(el('ul', {}, ...mine.map((i) => el('li', { text: `${i.label}${i.site ? ' — ' + hostOf(i.site) : ''}` }))));
      box.append(list);
    }
    const acts = el('div', { class: 'vt-macts' });
    const back = el('button', { type: 'button', class: 'btn btn-primary', html: TR.html`${icon('left')}<span>Voltar para as áreas</span>` });
    back.addEventListener('click', () => TR.ui.go('areas'));
    acts.append(back);
    if (cfg?.configured) {
      const openB = el('button', { type: 'button', class: 'btn', html: TR.html`${icon('key')}<span>Abrir o cofre neste computador</span>` });
      openB.addEventListener('click', async () => { if (await V.ensureUnlocked({ reason: 'Abra o cofre com a sua senha mestra do Bitwarden. Ele fica aberto enquanto o Task REC estiver aberto neste computador.' })) toast('Pronto: o cofre está aberto neste computador.', { kind: 'ok' }); });
      acts.append(openB);
    }
    box.append(acts);
    page.append(box);
    root.replaceChildren(page);
  }

  /* ---------- the view ---------- */
  async function renderVault(root) {
    await start();
    await reloadCache();
    if (!isAdmin()) return renderMember(root);
    const st = { root, offs: [], qa: [], stage: 'intro', maxStageIdx: 0, pending: null, thinking: false };
    S = st;
    const back = el('button', { type: 'button', html: TR.html`${icon('left')}<span>Áreas</span>` });
    back.addEventListener('click', () => TR.ui.go('areas'));
    const top = el('div', { class: 'chat-top vt-top' }, el('nav', { class: 'crumb', 'aria-label': 'Caminho' }, back, el('span', { class: 'sep', text: '/' }), el('span', { class: 'here', text: 'Cofre de senhas' })));
    if (TR.desk?.demo) top.append(el('span', { class: 'chip warn vt-demo', title: 'Nada é enviado ao Bitwarden; as respostas são simuladas.', text: 'Demonstração' }));
    st.col = el('div', { class: 'thread-col vt-col' });
    st.thread = el('div', { class: 'thread vt-thread' }, st.col);
    const main = el('div', { class: 'chat-main vt-main' }, top, st.thread, buildComposer(st));
    st.panel = el('aside', { class: 'panel vt-panel', 'aria-label': 'Situação do cofre' });
    st.layout = el('div', { class: 'layout-chat vt' }, main, st.panel);
    root.replaceChildren(st.layout);
    // follow the conversation: stay at the bottom while it grows (cards fill in late), unless the person scrolled up
    st.stick = true;
    st.thread.addEventListener('scroll', () => { const t = st.thread; st.stick = t.scrollHeight - t.scrollTop - t.clientHeight < 90; }, { passive: true });
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => { if (st.stick && alive(st)) st.thread.scrollTop = st.thread.scrollHeight; });
      ro.observe(st.col);
      st.offs.push(() => ro.disconnect());
    }
    const refresh = () => { if (alive(st)) renderPanel(); else watchers.delete(refresh); };
    watchers.add(refresh);
    st.offs.push(() => watchers.delete(refresh));
    renderPanel();
    // live status without starting the engine just to look
    V.status().catch(() => {});
    if (TR.desk?.demo) sys('Demonstração: nada é enviado ao Bitwarden. As respostas são simuladas.');
    if (roVault()) stReadOnly(); else if (cfg?.configured) stManage(); else stIntro();
    // access turned view-only while the page is open: stop offering what would write
    if (TR.bus?.on) st.offs.push(TR.bus.on('store:readonly', () => { if (alive(st) && roVault()) stReadOnly(false); }) || (() => {}));
  }

  if (TR.ui?.view) {
    TR.ui.view('vault', {
      fill: true,
      render: (root) => renderVault(root),
      leave() {
        const st = S;
        if (!st) return;
        for (const off of st.offs) { try { off(); } catch { /* ignore */ } }
        try { st.dict?.stop?.(); } catch { /* ignore */ }
        if (st.input) st.input.value = '';
        S = null;
      },
    });
  }

  /* test hooks (no secrets: the demo never keeps a password, only its length is checked) */
  V._call = call;
  V._demo = demo;
  V._data = { getCfg: () => vdata.getCfg(), list: () => vdata.listItems() }; // where this mode keeps config + list
  V._looksSecret = looksSecret;
})();
