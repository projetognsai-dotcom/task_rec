/* Test-only stub of TR.store / TR.data / TR.auth / TR.desk for the ui node (injected with
 * page.addInitScript before the app's scripts). Never part of src/.
 * Options (window.__UI_STUB__): {auth:'admin'|'member'|false, desk:true|false, vault:true|false,
 *   clientName, accent, empty:true (no areas), readOnly:true (a Viewer: TR.store.readOnly)}.
 * Records calls in window.__calls. */
(() => {
  const o = window.__UI_STUB__ || {};
  const TR = (window.TR = window.TR || {});
  const calls = (window.__calls = []);
  const log = (name, args) => calls.push({ name, args: JSON.parse(JSON.stringify(args ?? null)) });
  const emit = (e, d) => window.TR.bus?.emit(e, d);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const H = 36e5, D = 864e5, now = Date.now();
  const steps = (n) => Array.from({ length: n }, (_, i) => ({ id: 's' + i, action: 'click', desc: 'Passo ' + (i + 1) }));

  const db = {
    cfg: { clientName: o.clientName ?? 'Horizonte Contabilidade', ...(o.accent ? { accent: o.accent } : {}) },
    vault: { configured: !!o.vault },
    areas: o.empty ? [] : [
      { id: 'a1', name: 'Contábil', icon: 'calc', color: '#f2a65a', order: 1, pinned: false, archived: false, createdAt: now - 40 * D, updatedAt: now - 2 * D },
      { id: 'a2', name: 'Fiscal', icon: 'receipt', color: '#86b9ea', order: 2, pinned: false, archived: false, createdAt: now - 40 * D, updatedAt: now - 1 * D },
      { id: 'a3', name: 'Financeiro', icon: 'wallet', color: '#57d49a', order: 3, pinned: false, archived: false, createdAt: now - 40 * D, updatedAt: now - 7 * D },
      { id: 'a4', name: 'DP / RH', icon: 'users', color: '#c39bff', order: 4, pinned: false, archived: false, createdAt: now - 40 * D, updatedAt: now - 3 * D },
      { id: 'a5', name: 'Mariana · Compras', icon: 'initials', color: '#ff8f94', order: 5, pinned: false, archived: false, createdAt: now - 10 * D, updatedAt: now - 2 * H },
      { id: 'a6', name: 'Projetos antigos', icon: 'folder', color: '#b8b8b8', order: 6, pinned: false, archived: true, createdAt: now - 90 * D, updatedAt: now - 60 * D },
    ],
    tasks: [],
  };
  const T = (id, areaId, title, desc2, extra = {}) => ({
    id, areaId, title, desc2, descFull: extra.descFull || desc2, category: extra.category || 'Outros', status: 'ready', pinned: false, archived: false,
    createdAt: now - (extra.age || 20) * D, updatedAt: now - (extra.upd || 2) * D, createdBy: 'm2', updatedBy: 'm2', steps: steps(extra.n || 8),
    startUrl: extra.url || 'https://portal.prefeitura.sp.gov.br/certidoes', access: { kind: extra.acc || 'none' },
    destFolder: extra.dest ? { path: extra.dest, label: 'Pasta', kind: 'rede' } : null, fileNamePattern: extra.fn || '', version: 1, ...extra.more,
  });
  if (!o.empty) db.tasks.push(
    T('t1', 'a1', 'Emitir certidão negativa na prefeitura', 'Emite a CND municipal de cada cliente da planilha de controle e salva o PDF na pasta do cliente.', { category: 'Certidões', n: 9, upd: 2, age: 30, dest: '\\\\SERVIDOR\\Contabil\\Certidões\\', fn: 'CND {{cnpj}}.pdf', more: { pinned: true } }),
    T('t2', 'a1', 'Baixar notas fiscais de serviço do mês', 'Entra no portal da NFS-e, baixa XML e PDF das notas emitidas no mês e organiza por cliente.', { category: 'Notas fiscais', n: 7, upd: 1, age: 25, more: { pinned: true } }),
    T('t3', 'a1', 'Consultar situação fiscal no e-CAC', 'Acessa o e-CAC com certificado digital e salva o relatório de situação fiscal de cada empresa.', { category: 'Impostos', n: 11, upd: 5, age: 12, acc: 'cert-a1', url: 'https://cav.receita.fazenda.gov.br/', dest: '\\\\SERVIDOR\\Contabil\\Situação fiscal\\', fn: 'Situação {{cnpj}}.pdf', descFull: 'Entra no e-CAC com o certificado de cada empresa, abre o relatório de situação fiscal e salva o PDF na pasta do cliente.' }),
    T('t4', 'a1', 'Lançar notas de entrada no ERP', 'Lança no sistema web as notas de entrada recebidas por e-mail, conferindo CFOP e valores.', { category: 'Notas fiscais', n: 14, upd: 7, age: 40, acc: 'login' }),
    T('t5', 'a1', 'Gerar boletos de honorários', 'Gera no banco os boletos de honorários do mês para os clientes ativos e salva cada um em PDF.', { category: 'Boletos e guias', n: 10, upd: 21, age: 50 }),
    T('t6', 'a1', 'Atualizar estoque no sistema web', 'Registra no sistema web as movimentações de estoque lançadas na planilha do almoxarifado.', { category: 'Estoque', n: 8, upd: 30, age: 31 }),
    { ...T('t7', 'a1', 'Conferir guias do Simples', '', { category: 'Impostos', n: 0, upd: 0.1, age: 0.1 }), status: 'draft', desc2: '', descFull: '' },
    T('t8', 'a1', 'Emitir guia do Simples Nacional', 'Gera o DAS de cada empresa do Simples no portal e salva o PDF na pasta do mês.', { category: 'Impostos', more: { archived: true, archivedAt: new Date(new Date().getFullYear(), 10, 10).getTime() } }),
    T('t9', 'a1', 'Conferir certidões trabalhistas', 'Emite a CNDT de cada cliente e registra a validade na planilha de controle.', { category: 'Certidões', more: { archived: true, archivedAt: new Date(new Date().getFullYear(), 9, 2).getTime() } }),
    T('t10', 'a1', 'Baixar extratos do banco', 'Entra no internet banking e baixa o extrato do mês de cada conta em OFX e PDF.', { category: 'Relatórios', more: { archived: true, archivedAt: new Date(new Date().getFullYear(), 8, 18).getTime() } }),
    T('t11', 'a1', 'Cadastrar clientes novos no ERP', 'Cadastra no sistema web os clientes da planilha de entrada com CNPJ e endereço.', { category: 'Cadastros', more: { archived: true, archivedAt: new Date(new Date().getFullYear(), 7, 25).getTime() } }),
    T('t12', 'a2', 'Apurar ISS do mês', 'Calcula o ISS de cada cliente no portal da prefeitura e emite a guia.', { category: 'Impostos' }),
    T('t13', 'a4', 'Enviar eventos do eSocial', 'Envia os eventos periódicos do eSocial de cada empresa.', { category: 'Folha e DP', more: { pinned: true } }),
  );

  /* store */
  const assets = new Map(); let an = 0;
  TR.store = {
    mode: 'local', ready: Promise.resolve(), readOnly: !!o.readOnly,
    READ_ONLY_TEXT: 'Você só tem acesso para ver o Task REC. Para criar, gravar ou mudar alguma coisa, peça ao administrador para compartilhar o Task REC com você com permissão para usar (e não só ver).',
    async uploadAsset(blob, name) { const id = 'as' + (++an); assets.set(id, blob); log('store.uploadAsset', { name, size: blob.size, type: blob.type }); return { id, url: URL.createObjectURL(blob) }; },
    assetUrl(id) { const b = assets.get(id); return b ? Promise.resolve(URL.createObjectURL(b)) : Promise.resolve(null); },
    async assetBlob(id) { return assets.get(id) || null; },
  };

  /* data */
  const confirmChange = (summary) => window.TR.ui.confirm({ title: 'Tem certeza que quer alterar esta tarefa?', text: summary || '', ok: 'Sim, alterar' });
  TR.data = {
    cfg: { async get() { return clone(db.cfg); }, async set(p) { log('cfg.set', p); Object.assign(db.cfg, p); emit('cfg:changed'); } },
    areas: {
      async list() { return clone(db.areas); },
      watch() { return () => {}; },
      async create(a) { log('areas.create', a); const x = { id: 'a' + Date.now(), createdAt: Date.now(), updatedAt: Date.now(), ...a }; db.areas.push(x); emit('data:areas'); return clone(x); },
      async update(id, p) { log('areas.update', { id, p }); const a = db.areas.find((x) => x.id === id); Object.assign(a, p, { updatedAt: Date.now() }); emit('data:areas'); return clone(a); },
      async remove(id) { db.areas = db.areas.filter((x) => x.id !== id); emit('data:areas'); },
    },
    tasks: {
      async list(areaId, { archived } = {}) { return clone(db.tasks.filter((t) => t.areaId === areaId && (archived === undefined || !!t.archived === !!archived))); },
      watch() { return () => {}; },
      async get(id) { return clone(db.tasks.find((t) => t.id === id) || null); },
      async saveDraft(id, p) { log('tasks.saveDraft', { id, p }); Object.assign(db.tasks.find((t) => t.id === id), p, { updatedAt: Date.now() }); emit('data:tasks', { areaId: db.tasks.find((t) => t.id === id).areaId }); },
      async change(id, p, { summary } = {}) {
        log('tasks.change', { id, p, summary });
        if (!(await confirmChange(summary))) return false;
        const t = db.tasks.find((x) => x.id === id); Object.assign(t, p, { updatedAt: Date.now(), version: (t.version || 1) + 1 }); emit('data:tasks', { areaId: t.areaId }); return true;
      },
      async archive(ids, on) {
        log('tasks.archive', { ids, on });
        if (!(await confirmChange(on ? 'Arquivar a tarefa' : `Desarquivar ${ids.length} tarefa(s)`))) return false;
        for (const id of ids) { const t = db.tasks.find((x) => x.id === id); t.archived = !!on; t.archivedAt = on ? Date.now() : null; t.updatedAt = Date.now(); }
        emit('data:tasks', {}); return true;
      },
      async pin(id, on) { log('tasks.pin', { id, on }); const t = db.tasks.find((x) => x.id === id); t.pinned = !!on; emit('data:tasks', { areaId: t.areaId }); return true; },
    },
    vault: { async getCfg() { return clone(db.vault); } },
  };
  window.__db = db;

  /* auth */
  const members = [
    { id: 'm1', name: 'Ana Ribeiro', login: 'ana', dept: 'Contábil', role: 'admin', active: true },
    { id: 'm2', name: 'Mariana Souza', login: 'mariana', dept: 'Compras', role: 'member', active: true },
  ];
  if (o.auth !== false) {
    let me = o.auth === 'member' ? members[1] : members[0];
    TR.auth = {
      ready: Promise.resolve(),
      current: () => (me ? clone(me) : null),
      isAdmin: () => me?.role === 'admin',
      async require() {
        log('auth.require', null);
        if (me) return clone(me);
        const ui = window.TR.ui;
        if (!ui.hasView('login')) {
          ui.view('login', {
            render(root) {
              root.innerHTML = '<div class="page narrow"><h1 class="title">Entrar</h1><p class="sub">Tela de login de teste (stub).</p><button class="btn btn-primary" id="stub-login" style="margin-top:20px">Entrar como Ana</button></div>';
            },
          });
        }
        await ui.go('login');
        await new Promise((res) => document.getElementById('stub-login').addEventListener('click', res, { once: true }));
        me = members[0]; emit('auth:changed', { member: clone(me) });
        return clone(me);
      },
      async logout() { log('auth.logout', null); me = null; emit('auth:changed', { member: null }); },
      team: { async list() { return clone(members); } },
    };
  }

  /* desk (demo) */
  if (o.desk !== false) {
    TR.desk = {
      ready: Promise.resolve({ available: false, platform: 'linux', demo: true }), available: false, demo: true,
      installButton(c) { const b = document.createElement('button'); b.className = 'btn btn-primary'; b.textContent = 'Instalar como app'; c.append(b); },
      async pickFolder(opts) { log('desk.pickFolder', opts); return { path: '\\\\SERVIDOR\\Contabil\\Certidões', label: 'Certidões', kind: 'rede' }; },
    };
  }
  /* other modules: record calls */
  TR.run = { openExecute(id) { log('run.openExecute', id); } };
  TR.guide = { open(id, p) { log('guide.open', { id, p }); } };
  TR.audit = { openVersions(id) { log('audit.openVersions', id); } };
  TR.vault = { open() { log('vault.open', null); } };
})();
