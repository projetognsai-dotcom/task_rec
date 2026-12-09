/* Task REC — TR.audit: activity log, history view, task versions modal. Owner: data node.
 * See docs/CONTRACTS.md §5 and SPEC §4.
 *
 * TR.audit.log(action, {targetType, targetId, targetName, areaId, summary, versionFrom, versionTo})
 *   → Promise<boolean>  (never throws). Entries are aggregated in logs/{yyyy-mm-dd}_{memberId}
 *   (overflow → …_p2, _p3) to respect the 25 000-document cap.
 * TR.audit.list({from, to, memberId, taskId, areaId, limit}) → entries (newest first), each with
 *   memberId and date. TR.audit.sentence(entry) → readable pt-BR line; TR.audit.parts(entry) →
 *   [{t, k}] segments for rendering (k: 'who' | 'target' | undefined).
 * View 'history' (params {taskId?, areaId?, memberId?}) ; TR.audit.openVersions(taskId).
 */
(() => {
  const TR = (window.TR = window.TR || {});
  const S = () => TR.store;
  const U = () => TR.data._ui;
  const LOG_LIMIT = 220 * 1024;
  const q = (s) => '“' + String(s ?? '') + '”';
  const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');
  const dateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  /* =================================================================== log */
  async function log(action, o = {}) {
    try {
      await S().ready;
      const memberId = (TR.auth && TR.auth.current && TR.auth.current()?.id) || 'sistema';
      const date = dateStr(new Date());
      const raw = { at: Date.now(), action: String(action || 'other'), targetType: o.targetType || null, targetId: o.targetId || null,
        targetName: o.targetName != null ? String(o.targetName).slice(0, 200) : null, areaId: o.areaId || null,
        summary: o.summary != null ? String(o.summary).slice(0, 500) : null,
        versionFrom: o.versionFrom ?? null, versionTo: o.versionTo ?? null };
      const entry = TR.data && TR.data.scrub ? TR.data.scrub(raw) : raw;
      const base = `${date}_${S().safeSeg(memberId)}`;
      for (let part = 1; part < 40; part++) {
        let full = false;
        await S().modify('logs/' + base + (part > 1 ? '_p' + part : ''), (cur) => {
          const doc = cur || { date, memberId, part, entries: [] };
          const next = { ...doc, entries: [...(doc.entries || []), entry] };
          if (cur && S().sizeOf(next) > LOG_LIMIT) { full = true; return undefined; }
          return next;
        });
        if (!full) break;
      }
      TR.bus && TR.bus.emit('audit:logged', { action });
      return true;
    } catch (e) {
      console.warn('[TR.audit] não deu para registrar no histórico:', e && (e.code || e.message));
      return false;
    }
  }

  function flatten(docs) {
    const out = [];
    for (const d of docs) for (const e of d.entries || []) out.push({ ...e, memberId: d.memberId, date: d.date });
    return out.sort((a, b) => (b.at || 0) - (a.at || 0));
  }
  function filterEntries(list, f = {}) {
    return list.filter((e) => (!f.memberId || e.memberId === f.memberId)
      && (!f.taskId || (e.targetType === 'task' && e.targetId === f.taskId))
      && (!f.areaId || e.areaId === f.areaId));
  }
  async function list(f = {}) {
    const where = [];
    if (f.from) where.push(['date', '>=', f.from]);
    if (f.to) where.push(['date', '<=', f.to]);
    if (f.memberId) where.push(['memberId', '==', f.memberId]);
    const docs = await S().list('logs', { where, orderBy: ['date', 'desc'], limit: 1000 });
    const out = filterEntries(flatten(docs), f);
    return f.limit ? out.slice(0, f.limit) : out;
  }

  /* =================================================================== sentences */
  const who = (e) => ({ t: TR.auth && TR.auth.memberName ? TR.auth.memberName(e.memberId) : 'Alguém', k: 'who' });
  const tgt = (e) => ({ t: e.targetName || 'sem nome', k: 'target' });
  const tail = (s) => (s ? { t: ' — ' + s } : null);
  const SENT = {
    'task.create': (e) => [who(e), { t: ' criou a tarefa ' }, tgt(e)],
    'task.change': (e) => [who(e), { t: ' alterou a tarefa ' }, tgt(e), tail(e.summary)],
    'task.revert': (e) => [who(e), { t: ' voltou a tarefa ' }, tgt(e), { t: ' ' + String(e.summary || '').replace(/^voltou\s+/, '') }],
    'task.archive': (e) => [who(e), { t: ' arquivou a tarefa ' }, tgt(e)],
    'task.unarchive': (e) => [who(e), { t: ' desarquivou a tarefa ' }, tgt(e)],
    'task.pin': (e) => [who(e), { t: /desafix/.test(e.summary || '') ? ' desafixou a tarefa ' : ' fixou a tarefa ' }, tgt(e)],
    'task.run': (e) => [who(e), { t: ' executou a tarefa ' }, tgt(e), { t: String(e.summary || '').replace(/^executou(\s+a tarefa)?/, '') }],
    'area.create': (e) => [who(e), { t: ' criou a área ' }, tgt(e)],
    'area.update': (e) => [who(e), { t: ' alterou a área ' }, tgt(e), tail(e.summary)],
    'area.archive': (e) => [who(e), { t: ' arquivou a área ' }, tgt(e)],
    'area.remove': (e) => [who(e), { t: ' apagou a área ' }, tgt(e)],
    'team.add': (e) => [who(e), { t: ' adicionou ' }, tgt(e), { t: /administrador/.test(e.summary || '') ? ' à equipe, como administrador' : ' à equipe' }],
    'team.update': (e) => [who(e), { t: ' alterou o cadastro de ' }, tgt(e), tail(e.summary)],
    'team.deactivate': (e) => [who(e), { t: ' desativou o acesso de ' }, tgt(e)],
    'team.reactivate': (e) => [who(e), { t: ' reativou o acesso de ' }, tgt(e)],
    'team.reset': (e) => [who(e), { t: ' criou uma senha provisória para ' }, tgt(e)],
    'auth.setup': (e) => [who(e), { t: ' configurou o Task REC para a empresa ' }, tgt(e)],
    'auth.login': (e) => [who(e), { t: ' entrou no Task REC' }],
    'auth.password': (e) => [who(e), { t: ' ' + (e.summary || 'trocou a própria senha') }],
    'cfg.update': (e) => [who(e), { t: ' alterou as configurações' }, tail(e.summary)],
    'vault.cfg': (e) => [who(e), { t: ' ' + (e.summary || 'alterou o cofre de senhas') }],
    'vault.item.add': (e) => [who(e), { t: ' adicionou a senha ' }, tgt(e), { t: ' ao cofre' }],
    'vault.item.update': (e) => [who(e), { t: /quem pode/.test(e.summary || '') ? ' mudou quem pode usar a senha ' : ' alterou a senha ' }, tgt(e), { t: /quem pode/.test(e.summary || '') ? '' : ' no cofre' }],
    'vault.item.remove': (e) => [who(e), { t: ' removeu a senha ' }, tgt(e), { t: ' do cofre' }],
  };
  function parts(e) {
    const f = SENT[e.action];
    let p;
    if (f) p = f(e);
    else {
      const kind = e.targetType === 'task' ? ' (tarefa ' : e.targetType === 'area' ? ' (área ' : ' (';
      p = [who(e), { t: ' ' + (e.summary || e.action || 'fez uma alteração') }, e.targetName ? { t: kind } : null, e.targetName ? tgt(e) : null, e.targetName ? { t: ')' } : null];
    }
    return p.filter((x) => x && x.t);
  }
  const sentence = (e) => parts(e).map((x) => x.t).join('');

  /* =================================================================== versions modal */
  const FIELD_LABEL = { title: 'nome', objective: 'objetivo', desc2: 'descrição', descFull: 'descrição', category: 'tipo', steps: 'passos',
    script: 'passos', vars: 'dados que mudam', access: 'acesso ao site', exec: 'modelo de execução', destFolder: 'pasta de destino',
    fileNamePattern: 'nome dos arquivos', templates: 'arquivos modelo', startUrl: 'endereço do site', method: 'jeito de gravar' };
  function diffLabels(a, b) {
    if (!a || !b) return [];
    const out = new Set();
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (FIELD_LABEL[k] && JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) out.add(FIELD_LABEL[k]);
    return [...out];
  }
  async function openVersions(taskId) {
    const body = TR.el('div', { class: 'dt-versions' });
    body.innerHTML = U().spinner('Carregando as versões…');
    let task = null;
    try { task = await TR.data.tasks.get(taskId); } catch (e) { console.warn(e); }
    const modal = U().modal({
      title: task ? `Versões de ${q(task.title)}` : 'Versões da tarefa', body, width: 680,
      actions: [{ label: 'Fechar', kind: 'primary' }],
    });
    const foot = modal.el && (modal.el.querySelector('.modal-foot') || modal.el.querySelector('.dt-fb-foot'));
    let origBtn = null;
    if (foot) {
      origBtn = TR.el('button', { type: 'button', class: 'btn dt-orig', text: 'Voltar à versão original' });
      origBtn.addEventListener('click', () => doRevert(1));
      foot.prepend(origBtn);
      foot.classList.add('dt-versions-foot');
    }
    const doRevert = async (n) => {
      try {
        const ok = await TR.data.tasks.revert(taskId, n);
        if (!ok) return;
        task = await TR.data.tasks.get(taskId);
        U().toast(n === 1 ? `Pronto! A tarefa voltou à versão original. Isso virou a versão ${task.version}.` : `Pronto! A tarefa voltou para a versão ${n}. Isso virou a versão ${task.version}.`, { kind: 'ok', ms: 5000 });
        draw();
      } catch (e) { U().toast(TR.store.userMessage ? TR.store.userMessage(e) : TR.store.errorText(e), { kind: 'err', ms: 6000 }); }
    };
    const draw = async () => {
      let versions = [];
      try { versions = await TR.data.tasks.versions(taskId); } catch (e) { body.textContent = TR.store.errorText(e); return; }
      body.innerHTML = '';
      if (!task || !versions.length) {
        body.append(TR.el('p', { class: 'muted', text: task && task.status !== 'ready' ? 'Esta tarefa ainda está sendo gravada. As versões começam quando ela fica pronta.' : 'Ainda não há versões guardadas para esta tarefa.' }));
        if (origBtn) origBtn.hidden = true;
        return;
      }
      body.append(TR.el('p', { class: 'muted dt-versions-lede', text: 'Cada vez que a tarefa muda, o Task REC guarda uma versão. Você pode voltar para qualquer uma — isso cria uma versão nova, e nada se perde.' }));
      const ul = TR.el('div', { class: 'dt-vlist' });
      versions.forEach((v, i) => {
        const prev = versions[i + 1];
        const current = v.n === task.version;
        const row = TR.el('div', { class: 'dt-vrow' + (current ? ' current' : ''), 'data-n': v.n });
        const badges = TR.el('span', { class: 'row' });
        if (current) badges.append(TR.el('span', { class: 'chip ok', text: 'Atual' }));
        if (v.n === 1) badges.append(TR.el('span', { class: 'chip', text: 'Original' }));
        const head = TR.el('div', { class: 'row dt-vhead' }, TR.el('b', { text: `Versão ${v.n}` }), badges);
        const meta = TR.el('div', { class: 'muted small', text: `${TR.fmt.dateTime(v.at)} · ${TR.auth.memberName(v.by)}` });
        const sum = TR.el('div', { class: 'dt-vsum', text: cap(v.summary || '') });
        const info = TR.el('div', { class: 'grow' }, head, meta, sum);
        const changed = prev ? diffLabels(prev.snapshot, v.snapshot) : [];
        if (changed.length && v.action !== 'task.revert') info.append(TR.el('div', { class: 'dim small', text: 'O que mudou: ' + changed.join(', ') }));
        row.append(info);
        if (!current) {
          const b = TR.el('button', { type: 'button', class: 'btn btn-sm', text: 'Voltar para esta versão' });
          b.addEventListener('click', () => doRevert(v.n));
          row.append(b);
        }
        ul.append(row);
      });
      body.append(ul);
      const head = modal.el && modal.el.querySelector('.modal-head h2, .dt-fb-title');
      if (head) head.textContent = `Versões de ${q(task.title)}`;
      const v1 = versions.find((v) => v.n === 1);
      const curV = versions.find((v) => v.n === task.version);
      const isOriginal = !v1 || task.version === 1 || (curV && JSON.stringify(curV.snapshot) === JSON.stringify(v1.snapshot));
      if (origBtn) origBtn.hidden = isOriginal;
    };
    draw();
    return modal;
  }

  /* =================================================================== history view */
  const PERIODS = [
    { id: 'today', label: 'Hoje', days: 0 },
    { id: '7d', label: 'Últimos 7 dias', days: 6 },
    { id: '30d', label: 'Últimos 30 dias', days: 29 },
    { id: '90d', label: 'Últimos 90 dias', days: 89 },
    { id: 'year', label: 'Este ano', days: null },
    { id: 'all', label: 'Tudo', days: -1 },
  ];
  function periodFrom(id) {
    const p = PERIODS.find((x) => x.id === id) || PERIODS[2];
    const d = new Date();
    if (p.days === -1) return null;
    if (p.days === null) return `${d.getFullYear()}-01-01`;
    d.setDate(d.getDate() - p.days);
    return dateStr(d);
  }
  const dayFmt = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  function dayLabel(date) {
    const today = dateStr(new Date());
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (date === today) return 'Hoje';
    if (date === dateStr(y)) return 'Ontem';
    const [Y, M, D] = date.split('-').map(Number);
    return cap(dayFmt.format(new Date(Y, M - 1, D)));
  }
  const sel = (cls, opts) => {
    const s = TR.el('select', { class: 'select ' + (cls || '') });
    for (const o of opts) {
      if (o.group) { const g = TR.el('optgroup', { label: o.group }); for (const x of o.items) g.append(TR.el('option', { value: x.value, text: x.label })); s.append(g); }
      else s.append(TR.el('option', { value: o.value, text: o.label }));
    }
    return s;
  };

  let hv = null; // state of the open history view
  U().view('history', {
    render(root, params = {}) {
      U().header(root);
      const st = { period: params.taskId ? 'all' : '30d', memberId: params.memberId || '', target: params.taskId ? 't:' + params.taskId : params.areaId ? 'a:' + params.areaId : '', shown: 200, entries: [], off: null };
      hv = { st, offAuth: null };
      const page = TR.el('div', { class: 'page dt-history' });
      root.append(page);
      const back = TR.el('button', { type: 'button' }); back.innerHTML = U().icon('left') + '<span>Voltar</span>';
      back.addEventListener('click', () => (TR.ui && typeof TR.ui.back === 'function' ? TR.ui.back() : U().go('areas')));
      page.append(TR.el('div', { class: 'crumb' }, back));
      const head = TR.el('div', { class: 'page-head' },
        TR.el('div', {}, TR.el('h1', { class: 'serif', text: 'Histórico' }),
          TR.el('p', { class: 'sub', text: 'Tudo o que foi criado ou alterado no Task REC: quem fez, o quê e quando.' })));
      page.append(head);
      const verBtn = TR.el('button', { type: 'button', class: 'btn', hidden: true }); verBtn.innerHTML = U().icon('refresh') + '<span>Versões desta tarefa</span>';
      verBtn.addEventListener('click', () => { const t = st.target.startsWith('t:') && st.target.slice(2); if (t) openVersions(t); });
      head.append(TR.el('div', { class: 'actions' }, verBtn));

      const fPerson = sel('dt-f-person', [{ value: '', label: 'Todas as pessoas' }]);
      const fTarget = sel('dt-f-target', [{ value: '', label: 'Todas as áreas e tarefas' }]);
      const fPeriod = sel('dt-f-period', PERIODS.map((p) => ({ value: p.id, label: p.label })));
      fPeriod.value = st.period;
      const filters = TR.el('div', { class: 'dt-filters' },
        TR.el('label', { class: 'dt-filter' }, TR.el('span', { text: 'Pessoa' }), fPerson),
        TR.el('label', { class: 'dt-filter' }, TR.el('span', { text: 'Área ou tarefa' }), fTarget),
        TR.el('label', { class: 'dt-filter' }, TR.el('span', { text: 'Período' }), fPeriod));
      const statusBox = TR.el('div', { class: 'notebox neutral dt-hstatus', hidden: true, role: 'status' });
      const listEl = TR.el('div', { class: 'dt-hlist' });
      page.append(filters, statusBox, listEl);
      listEl.innerHTML = U().spinner('Carregando o histórico…');

      let tasksById = new Map();
      const fillFilters = async () => {
        const members = TR.auth.members ? TR.auth.members() : [];
        fPerson.innerHTML = '';
        fPerson.append(TR.el('option', { value: '', text: 'Todas as pessoas' }));
        for (const m of members) fPerson.append(TR.el('option', { value: m.id, text: m.name + (m.active ? '' : ' (desativado)') }));
        fPerson.value = st.memberId;
        let areas = [], tasks = [];
        try { [areas, tasks] = await Promise.all([TR.data.areas.list(), TR.data.tasks.list(null)]); } catch (e) { console.warn(e); }
        tasksById = new Map(tasks.map((t) => [t.id, t]));
        fTarget.innerHTML = '';
        fTarget.append(TR.el('option', { value: '', text: 'Todas as áreas e tarefas' }));
        if (areas.length) { const g = TR.el('optgroup', { label: 'Áreas' }); for (const a of areas) g.append(TR.el('option', { value: 'a:' + a.id, text: a.name })); fTarget.append(g); }
        const ready = tasks.filter((t) => t.status === 'ready').sort((a, b) => String(a.title).localeCompare(String(b.title), 'pt-BR'));
        if (ready.length) { const g = TR.el('optgroup', { label: 'Tarefas' }); for (const t of ready) g.append(TR.el('option', { value: 't:' + t.id, text: t.title || 'Sem título' })); fTarget.append(g); }
        if (st.target && !fTarget.querySelector(`option[value="${CSS.escape(st.target)}"]`)) {
          const t = tasksById.get(st.target.slice(2));
          fTarget.append(TR.el('option', { value: st.target, text: t ? t.title : 'Tarefa selecionada' }));
        }
        fTarget.value = st.target;
        verBtn.hidden = !st.target.startsWith('t:');
        draw();
      };

      const draw = () => {
        const f = { memberId: st.memberId };
        if (st.target.startsWith('t:')) f.taskId = st.target.slice(2);
        if (st.target.startsWith('a:')) f.areaId = st.target.slice(2);
        const all = filterEntries(st.entries, f);
        listEl.innerHTML = '';
        if (!st.loaded) { listEl.innerHTML = U().spinner('Carregando o histórico…'); return; }
        if (!all.length) {
          listEl.append(TR.el('div', { class: 'card dt-empty' }, TR.el('p', { text: 'Nada por aqui neste período.' }), TR.el('p', { class: 'muted', text: 'Tente escolher um período maior ou “Todas as pessoas”.' })));
          return;
        }
        const shown = all.slice(0, st.shown);
        let day = null, group = null;
        for (const e of shown) {
          const d = e.date || dateStr(new Date(e.at));
          if (d !== day) {
            day = d;
            listEl.append(TR.el('h3', { class: 'section-title dt-day', text: dayLabel(d) }));
            group = TR.el('div', { class: 'dt-hgroup card' });
            listEl.append(group);
          }
          const line = TR.el('div', { class: 'dt-hline' });
          const name = TR.auth.memberName(e.memberId);
          line.append(TR.el('span', { class: 'dt-htime dim', text: TR.fmt.time(e.at) }), TR.el('span', { class: 'avatar dt-hav', text: TR.auth.initials(name) }));
          const txt = TR.el('span', { class: 'dt-htext grow' });
          for (const p of parts(e)) txt.append(p.k ? TR.el(p.k === 'who' ? 'b' : 'span', { class: p.k === 'target' ? 'dt-target' : '', text: p.t }) : document.createTextNode(p.t));
          if (e.versionTo && e.targetType === 'task') txt.append(TR.el('span', { class: 'dim small dt-hver', text: ` · versão ${e.versionTo}` }));
          line.append(txt);
          if (e.targetType === 'task' && tasksById.has(e.targetId)) {
            const vb = TR.el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: 'Versões' });
            vb.addEventListener('click', () => openVersions(e.targetId));
            line.append(vb);
          }
          group.append(line);
        }
        if (all.length > shown.length) {
          const more = TR.el('button', { type: 'button', class: 'btn dt-more', text: `Mostrar mais (${all.length - shown.length})` });
          more.addEventListener('click', () => { st.shown += 200; draw(); });
          listEl.append(more);
        }
      };

      const subscribe = () => {
        if (st.off) st.off();
        st.loaded = false; statusBox.hidden = true; draw();
        const from = periodFrom(st.period);
        const qy = { where: from ? [['date', '>=', from]] : [], orderBy: ['date', 'desc'], limit: 1000 };
        st.off = S().watch('logs', (docs) => { st.entries = flatten(docs); st.loaded = true; draw(); }, qy, {
          onStatus: ({ status, error }) => {
            if (status === 'slow') { statusBox.hidden = false; statusBox.textContent = st.loaded ? 'O histórico pode estar desatualizado: a conexão está lenta. Vamos continuar tentando sozinhos.' : 'Ainda não conseguimos carregar o histórico. Confira a internet — vamos continuar tentando sozinhos.'; }
            else if (status === 'error') { statusBox.hidden = false; statusBox.textContent = 'Não foi possível carregar o histórico agora. ' + TR.store.errorText(error); if (!st.loaded) { st.loaded = true; draw(); } }
            else statusBox.hidden = true;
          },
        });
      };
      fPerson.addEventListener('change', () => { st.memberId = fPerson.value; st.shown = 200; draw(); });
      fTarget.addEventListener('change', () => { st.target = fTarget.value; st.shown = 200; verBtn.hidden = !st.target.startsWith('t:'); draw(); });
      fPeriod.addEventListener('change', () => { st.period = fPeriod.value; st.shown = 200; subscribe(); });
      hv.offAuth = TR.bus && TR.bus.on('auth:changed', () => fillFilters());
      subscribe();
      fillFilters();
    },
    leave() {
      if (hv && hv.st.off) hv.st.off();
      if (hv && hv.offAuth) hv.offAuth();
      hv = null;
    },
  });

  TR.audit = Object.assign(TR.audit || {}, { log, list, parts, sentence, openVersions, PERIODS });
})();
