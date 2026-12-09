/* Task REC — view 'tasks' (Tarefas gravadas / Arquivadas) (owner: ui). SPEC §2.3, §0.7, tela-02/03. */
(() => {
  const TR = window.TR;
  const ui = TR.ui;
  const { el } = TR;

  /** Sort menu — exactly Claude Projects' menu (SPEC §0.7). ONE array, used to build the menu. */
  const SORT_OPTIONS = Object.freeze([
    { id: 'updated', label: 'Última atualização' },
    { id: 'created', label: 'Recém-criados' },
    { id: 'alpha', label: 'Alfabética' },
    '-',
    { id: 'group', label: 'Agrupar por tipo', toggle: true },
  ]);
  /** Category order for "Agrupar por tipo" (task.category, chosen by Claude when the task is finalised). */
  const CATEGORIES = ['Certidões', 'Notas fiscais', 'Boletos e guias', 'Impostos', 'Folha e DP', 'Cadastros', 'Estoque', 'Relatórios', 'Outros'];
  const LS_SORT = 'taskrec.tasks.sort';
  const LS_GROUP = 'taskrec.tasks.group';
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };
  const SORT_IDS = SORT_OPTIONS.filter((o) => o !== '-' && !o.toggle).map((o) => o.id);
  const getSort = () => { const v = ls.get(LS_SORT, 'updated'); return SORT_IDS.includes(v) ? v : 'updated'; };
  const getGroup = () => ls.get(LS_GROUP, '0') === '1';
  TR.tasksList = { SORT_OPTIONS, CATEGORIES };

  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const coll = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
  const CMP = {
    updated: (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0),
    created: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
    alpha: (a, b) => coll.compare(a.title || '', b.title || ''),
  };
  const shortDate = (ts) => { try { return new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short' }).format(ts); } catch { return TR.fmt.date(ts); } };
  const ACCESS = { login: 'login e senha (cofre)', govbr: 'gov.br', 'cert-a1': 'certificado A1', 'cert-a3': 'certificado A3 (token)' };
  const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
  const stepsOf = (t) => (Array.isArray(t.script?.steps) ? t.script.steps.length : Array.isArray(t.steps) ? t.steps.length : 0);

  /* ------------------------------------------------------------------ actions (shared with others via TR.tasksList) */
  const openTask = (t, areaId) => (TR.guide?.open ? TR.guide.open(t.id, { areaId: areaId || t.areaId }) : ui.go('task', { taskId: t.id, areaId: areaId || t.areaId }));
  const newTask = (areaId) => {
    if (ui.guardWrite && !ui.guardWrite()) return null; // a Viewer cannot record (the banner says why)
    return TR.guide?.open ? TR.guide.open(null, { areaId }) : ui.go('task', { areaId });
  };
  function execute(t, areaId) {
    if (t.status === 'draft') return openTask(t, areaId);
    if (TR.run?.openExecute) return TR.run.openExecute(t.id);
    ui.toast('A execução ainda não está disponível aqui. Vou abrir a tarefa para você.', { kind: 'info' });
    return openTask(t, areaId);
  }
  Object.assign(TR.tasksList, { openTask, newTask, execute });

  /* ------------------------------------------------------------------ view */
  let offs = [];
  ui.view('tasks', {
    async render(root, params = {}) {
      offs.forEach((f) => f()); offs = [];
      const areaId = params.areaId;
      const st = {
        tab: params.tab === 'archived' ? 'archived' : 'mine', q: '', searchOpen: false,
        sort: getSort(), group: getGroup(), selected: new Set(), mine: [], archived: [], area: null, loaded: false, names: new Map(),
      };
      const page = el('div', { class: 'page' });
      root.append(page);

      /* area */
      try { st.area = ((await TR.data?.areas?.list?.()) || []).find((a) => a && a.id === areaId) || null; } catch (e) { console.error('[tasks] areas.list', e); }
      if (!root.isConnected) return;
      const crumb = el('nav', { class: 'crumb', 'aria-label': 'Caminho' });
      const back = el('button', { type: 'button', html: TR.html`${ui.icon('left')}<span>Áreas</span>` });
      back.addEventListener('click', () => ui.go('areas'));
      crumb.append(back);
      if (st.area) crumb.append(el('span', { class: 'sep', text: '/' }), el('span', { class: 'here', text: st.area.name || '' }));
      page.append(crumb, el('h1', { class: 'title', text: 'Tarefas gravadas' }));
      if (!areaId || !st.area) {
        page.append(ui.empty({ icon: 'compass', title: 'Não encontrei esta área', text: 'Ela pode ter sido arquivada ou removida. Volte para as áreas e escolha outra.', action: { label: 'Voltar para as áreas', icon: 'left', onClick: () => ui.go('areas') } }));
        return;
      }

      /* toolbar */
      const toolbar = el('div', { class: 'toolbar' });
      const tabs = el('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Tarefas' });
      const tabBtn = (id, label) => {
        const b = el('button', { class: 'tab', type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': 'tk-list', text: label });
        b.addEventListener('click', () => { if (st.tab !== id) { st.tab = id; st.selected.clear(); paint(); } });
        b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const o = tabs.querySelector(`[role=tab]:not(#tab-${id})`); o?.focus(); o?.click(); } });
        return b;
      };
      const tabMine = tabBtn('mine', 'Minhas tarefas');
      const tabArch = tabBtn('archived', 'Arquivadas');
      tabs.append(tabMine, tabArch);
      const tools = el('div', { class: 'tools' });
      const searchBox = el('div', { class: 'search-box', hidden: true, role: 'search' });
      const searchInp = el('input', { type: 'search', placeholder: 'Pesquisar tarefas…', 'aria-label': 'Pesquisar pelo nome ou pela descrição', autocomplete: 'off' });
      const searchX = el('button', { class: 'x', type: 'button', 'aria-label': 'Fechar pesquisa', html: ui.icon('x', 'i i-sm') });
      searchBox.append(ui.iconEl('search'), searchInp, searchX);
      const searchBtn = el('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Pesquisar', title: 'Pesquisar', html: ui.icon('search') });
      const sortBtn = el('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Ordenar', title: 'Ordenar', 'aria-haspopup': 'menu', 'aria-expanded': 'false', html: ui.icon('sort') });
      const newBtn = el('button', { class: 'btn btn-primary', type: 'button', style: { marginLeft: '6px' }, html: TR.html`${ui.icon('plus')}<span>Nova tarefa</span>`,
        disabled: !!ui.readOnly?.(), title: ui.readOnly?.() ? 'Você só tem acesso para ver.' : null });
      tools.append(searchBox, searchBtn, sortBtn, newBtn);
      toolbar.append(tabs, tools);
      const selSlot = el('div');
      const list = el('div', { class: 'tk-list', id: 'tk-list', role: 'tabpanel', 'aria-live': 'polite' });
      page.append(toolbar, selSlot, list);
      list.innerHTML = String(ui.spinner('Carregando as tarefas…'));

      const openSearch = () => { st.searchOpen = true; searchBox.hidden = false; searchBtn.hidden = true; searchInp.focus(); };
      const closeSearch = () => { st.searchOpen = false; searchBox.hidden = true; searchBtn.hidden = false; if (st.q) { st.q = ''; searchInp.value = ''; paint(); } searchBtn.focus(); };
      searchBtn.addEventListener('click', openSearch);
      searchX.addEventListener('click', closeSearch);
      searchInp.addEventListener('input', TR.debounce(() => { st.q = searchInp.value.trim(); paint(); }, 120));
      searchInp.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (searchInp.value) { searchInp.value = ''; st.q = ''; paint(); } else closeSearch(); } });
      sortBtn.addEventListener('click', () => {
        ui.menu(sortBtn, SORT_OPTIONS.map((o) => (o === '-' ? '-' : {
          label: o.label,
          checked: o.toggle ? st.group : st.sort === o.id,
          onClick: () => {
            if (o.toggle) { st.group = !st.group; ls.set(LS_GROUP, st.group ? '1' : '0'); } else { st.sort = o.id; ls.set(LS_SORT, o.id); }
            paint();
          },
        })), { minWidth: 230 });
      });
      newBtn.addEventListener('click', () => newTask(areaId));

      /* data */
      async function load() {
        try {
          const [mine, arch] = await Promise.all([
            TR.data?.tasks?.list?.(areaId, { archived: false }) ?? [],
            TR.data?.tasks?.list?.(areaId, { archived: true }) ?? [],
          ]);
          st.mine = (mine || []).filter((t) => t && t.id && !t.archived);
          st.archived = (arch || []).filter((t) => t && t.id && t.archived);
        } catch (e) { console.error('[tasks] tasks.list', e); ui.toast('Não consegui carregar as tarefas agora.', { kind: 'err' }); }
        for (const id of [...st.selected]) if (!st.archived.some((t) => t.id === id)) st.selected.delete(id);
        st.loaded = true;
        if (list.isConnected) paint();
      }
      const reload = TR.debounce(() => { if (list.isConnected) load(); }, 200);
      (async () => { // names for "Gravada por …" in the tooltip (optional)
        try { for (const m of (await TR.auth?.team?.list?.()) || []) if (m?.id) st.names.set(m.id, m.name); } catch { /* not allowed or not ready */ }
      })();

      /* paint */
      function visible() {
        const src = st.tab === 'mine' ? st.mine : st.archived;
        const q = norm(st.q);
        const arr = q ? src.filter((t) => norm([t.title, t.desc2, t.descFull, t.objective, t.category].join(' ')).includes(q)) : src.slice();
        const cmp = CMP[st.sort] || CMP.updated;
        arr.sort((a, b) => (st.tab === 'mine' ? (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) : 0) || cmp(a, b));
        return arr;
      }
      function paint() {
        tabMine.setAttribute('aria-selected', String(st.tab === 'mine')); tabMine.classList.toggle('on', st.tab === 'mine');
        tabArch.setAttribute('aria-selected', String(st.tab === 'archived')); tabArch.classList.toggle('on', st.tab === 'archived');
        tabMine.tabIndex = st.tab === 'mine' ? 0 : -1; tabArch.tabIndex = st.tab === 'archived' ? 0 : -1;
        list.setAttribute('aria-labelledby', `tab-${st.tab}`);
        if (!st.loaded) return;
        ui.hideTooltip?.();
        const items = visible();
        paintSelBar(items);
        list.replaceChildren();
        if (!items.length) { list.append(emptyState()); return; }
        if (st.group) {
          const groups = new Map();
          for (const t of items) { const c = String(t.category || '').trim() || 'Outros'; if (!groups.has(c)) groups.set(c, []); groups.get(c).push(t); }
          const rank = (c) => { const i = CATEGORIES.indexOf(c); return i === -1 ? CATEGORIES.length - 1.5 : i; };
          const keys = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || coll.compare(a, b));
          for (const k of keys) {
            const g = el('section', { class: 'tk-group', 'aria-label': k });
            g.append(el('h3', {}, el('span', { text: k }), el('span', { class: 'badge', text: String(groups.get(k).length) })));
            g.append(gridOf(groups.get(k)));
            list.append(g);
          }
        } else list.append(gridOf(items));
      }
      const gridOf = (arr) => el('div', { class: 'grid-cards', role: 'list' }, ...arr.map((t) => card(t)));

      function emptyState() {
        if (st.q) return ui.empty({ icon: 'search', title: `Nada encontrado para “${st.q}”`, text: 'Tente outra palavra, ou limpe a pesquisa para ver todas.', action: { label: 'Limpar pesquisa', kind: 'default', onClick: () => { searchInp.value = ''; st.q = ''; paint(); searchInp.focus(); } } });
        if (st.tab === 'archived') return ui.empty({ icon: 'archive', title: 'Nenhuma tarefa arquivada', text: 'Quando você arquivar uma tarefa, ela vem para cá. Daqui dá para trazer de volta quando quiser.' });
        return ui.empty({ icon: 'pointer', title: 'Nenhuma tarefa gravada nesta área ainda', text: 'Grave a primeira: você mostra uma vez como se faz, e o Task REC aprende a fazer sozinho.', action: { label: 'Nova tarefa', icon: 'plus', onClick: () => newTask(areaId) } });
      }

      function paintSelBar(items) {
        selSlot.replaceChildren();
        if (st.tab !== 'archived' || !items.length) return;
        const n = st.selected.size;
        if (!n) {
          selSlot.append(el('div', { class: 'sel-hint' }, ui.iconEl('info', 'i i-sm'), el('span', { text: 'Marque as tarefas que você quer trazer de volta para Minhas tarefas.' })));
          return;
        }
        const all = items.every((t) => st.selected.has(t.id));
        const selAll = el('button', { class: 'ghostlink', type: 'button', text: all ? 'Desmarcar todas' : 'Selecionar todas' });
        selAll.addEventListener('click', () => { if (all) st.selected.clear(); else items.forEach((t) => st.selected.add(t.id)); paint(); });
        const un = el('button', { class: 'btn btn-primary btn-sm', type: 'button', html: TR.html`${ui.icon('archive')}<span>Desarquivar</span>` });
        un.addEventListener('click', () => unarchive([...st.selected], un));
        const cancel = el('button', { class: 'ghostlink', type: 'button', text: 'Cancelar' });
        cancel.addEventListener('click', () => { st.selected.clear(); paint(); });
        selSlot.append(el('div', { class: 'selbar', role: 'region', 'aria-label': 'Seleção' },
          el('b', { text: n === 1 ? '1 selecionada' : `${n} selecionadas` }), selAll, el('span', { class: 'grow' }), un, cancel));
      }

      function card(t) {
        const arch = st.tab === 'archived';
        const draft = t.status === 'draft';
        const title = t.title || 'Tarefa sem nome';
        const c = el('div', { class: 'tk' + (t.pinned && !arch ? ' pinned' : '') + (arch && st.selected.has(t.id) ? ' selected' : ''), role: 'listitem', dataset: { id: t.id } });
        const open = el('button', { class: 'open', type: 'button' });
        if (arch) {
          const chk = el('input', { type: 'checkbox', class: 'check chk', 'aria-label': `Selecionar “${title}”` });
          chk.checked = st.selected.has(t.id);
          const toggle = () => { if (st.selected.has(t.id)) st.selected.delete(t.id); else st.selected.add(t.id); paint(); };
          chk.addEventListener('change', toggle);
          open.setAttribute('aria-label', `Selecionar “${title}”`);
          open.tabIndex = -1;
          open.addEventListener('click', toggle);
          c.append(open, chk);
        } else {
          open.setAttribute('aria-label', draft ? `Continuar a gravação de “${title}”` : `Abrir a tarefa “${title}”`);
          open.addEventListener('click', () => openTask(t, areaId));
          c.append(open, el('span', { class: 'ti' + (draft ? ' draft' : ''), 'aria-hidden': 'true' }));
        }
        const tb = el('div', { class: 'tb' }, el('h4', { text: title }));
        const desc = t.desc2 || t.objective || '';
        tb.append(el('p', { class: desc ? '' : 'dim', text: desc || (draft ? 'Gravação ainda não terminada.' : 'Sem descrição ainda.') }));
        const mt = el('div', { class: 'mt' });
        const n = stepsOf(t);
        if (arch) mt.append(el('span', { text: `Arquivada em ${shortDate(t.archivedAt || t.updatedAt || t.createdAt || Date.now())}` }));
        else if (draft) mt.append(el('span', { class: 'chip warn', text: 'Rascunho' }), el('span', { text: `Começada ${TR.fmt.rel(t.createdAt || t.updatedAt) || 'agora'}` }));
        else mt.append(el('span', { text: [`Atualizada ${TR.fmt.rel(t.updatedAt || t.createdAt) || 'agora mesmo'}`, n ? `${n} ${n === 1 ? 'passo' : 'passos'}` : ''].filter(Boolean).join(' · ') }));
        if (t.demo) mt.append(el('span', { class: 'chip', text: 'Demonstração', title: 'Feita no modo de demonstração: não entra no histórico de atividades da empresa.' }));
        tb.append(mt);
        c.append(tb);
        if (!arch) {
          const acts = el('div', { class: 'acts' });
          const run = el('button', { class: 'btn btn-primary run hov', type: 'button', html: TR.html`${ui.icon(draft ? 'edit' : 'play')}<span>${draft ? 'Continuar' : 'Executar'}</span>` });
          run.addEventListener('click', (e) => { e.stopPropagation(); execute(t, areaId); });
          const more = el('button', { class: 'morebtn hov', type: 'button', 'aria-label': `Mais opções de “${title}”`, 'aria-haspopup': 'menu', html: ui.icon('more') });
          more.addEventListener('click', (e) => { e.stopPropagation(); taskMenu(more, t); });
          acts.append(run, more);
          if (t.pinned) {
            const pin = el('button', { class: 'pinb', type: 'button', title: 'Fixada no topo. Clique para desafixar.', 'aria-label': `Desafixar “${title}”`, html: ui.icon('pin') });
            pin.addEventListener('click', (e) => { e.stopPropagation(); setPin(t, false); });
            acts.append(pin);
          }
          c.append(acts);
          if (!draft) ui.tooltip(c, () => tipFor(t), { delay: 700, offsetX: 96 });
        }
        return c;
      }

      function tipFor(t) {
        const what = t.descFull || t.desc2 || t.objective;
        if (!what) return null;
        const d = el('div');
        d.append(el('h5', { text: t.title || '' }));
        const dl = el('dl');
        const row = (k, v) => { if (v) dl.append(el('dt', { text: k }), el('dd', { text: v })); };
        row('O que faz', what);
        const host = hostOf(t.startUrl || t.script?.startUrl);
        const acc = ACCESS[t.access?.kind] || '';
        row('Onde', [host, acc].filter(Boolean).join(' · '));
        const dest = t.destFolder?.path;
        row('Resultado', dest ? `${t.script?.output?.kind === 'pdf' || /\.pdf$/i.test(t.fileNamePattern || '') ? 'PDF' : 'Arquivo'} em ${dest}` : '');
        const n = stepsOf(t);
        const who = st.names.get(t.createdBy);
        row('Gravada', [who ? `por ${who}` : '', n ? `${n} ${n === 1 ? 'passo' : 'passos'}` : '', t.lastRunAt ? `executada ${TR.fmt.rel(t.lastRunAt)}` : ''].filter(Boolean).join(' · '));
        d.append(dl);
        return d;
      }

      function taskMenu(anchor, t) {
        const draft = t.status === 'draft';
        const items = draft
          ? [{ label: 'Continuar gravação', icon: 'edit', onClick: () => openTask(t, areaId) },
            { label: 'Renomear', icon: 'edit', onClick: () => rename(t) },
            '-',
            { label: 'Arquivar', icon: 'archive', onClick: () => archive(t) }]
          : [{ label: 'Executar', icon: 'play', onClick: () => execute(t, areaId) },
            { label: t.pinned ? 'Desafixar' : 'Fixar', icon: 'pin', onClick: () => setPin(t, !t.pinned) },
            { label: 'Renomear', icon: 'edit', onClick: () => rename(t) },
            { label: 'Histórico', icon: 'history', onClick: () => history(t) },
            '-',
            { label: 'Arquivar', icon: 'archive', onClick: () => archive(t) }];
        // only allowed to view: keep Executar/Histórico/Continuar, switch off what would change the task
        const ro = !!ui.readOnly?.();
        const WRITES = new Set(['Continuar gravação', 'Desafixar', 'Fixar', 'Renomear', 'Arquivar']);
        ui.menu(anchor, ro ? items.map((it) => (it !== '-' && WRITES.has(it.label) ? { ...it, disabled: true, hint: 'Você só tem acesso para ver.' } : it)) : items);
      }

      const noData = () => ui.toast('Não deu para salvar agora. Tente de novo em instantes.', { kind: 'err' });
      async function setPin(t, on) {
        if (ui.guardWrite && !ui.guardWrite()) return; // the quick pin button too: explain instead of "try again"
        if (!TR.data?.tasks?.pin) return noData();
        try { await TR.data.tasks.pin(t.id, on); ui.toast(on ? 'Tarefa fixada no topo.' : 'Tarefa desafixada.', { kind: 'ok' }); load(); } catch (e) { console.error('[tasks] pin', e); ui.toast('Não consegui fixar a tarefa. Tente de novo.', { kind: 'err' }); }
      }
      async function rename(t) {
        const v = await ui.prompt({ title: 'Renomear tarefa', label: 'Novo nome', value: t.title || '', ok: 'Salvar nome', maxLength: 120, hint: 'Eu arrumo as maiúsculas sozinho (siglas como IPTU e CNPJ continuam em maiúsculas).' });
        if (v == null) return;
        const title = TR.titleCase(v);
        if (!title || title === t.title) return;
        try {
          let ok;
          if (t.status === 'draft') { if (!TR.data?.tasks?.saveDraft) return noData(); await TR.data.tasks.saveDraft(t.id, { title }); ok = true; }
          else { if (!TR.data?.tasks?.change) return noData(); ok = await TR.data.tasks.change(t.id, { title }, { summary: `Renomeou “${t.title || ''}” para “${title}”` }); }
          if (ok !== false) { ui.toast('Nome da tarefa alterado.', { kind: 'ok' }); load(); }
        } catch (e) { console.error('[tasks] rename', e); ui.toast('Não consegui renomear a tarefa. Tente de novo.', { kind: 'err' }); }
      }
      function history(t) {
        if (TR.audit?.openVersions) return TR.audit.openVersions(t.id);
        return ui.go('history', { taskId: t.id });
      }
      async function archive(t) {
        if (!TR.data?.tasks?.archive) return noData();
        try {
          const ok = await TR.data.tasks.archive([t.id], true);
          if (ok !== false) { ui.toast('Tarefa arquivada. Ela fica na aba Arquivadas.', { kind: 'ok' }); load(); }
        } catch (e) { console.error('[tasks] archive', e); ui.toast('Não consegui arquivar a tarefa. Tente de novo.', { kind: 'err' }); }
      }
      async function unarchive(ids, btn) {
        if (!ids.length) return;
        if (!TR.data?.tasks?.archive) return noData();
        ui.busy(btn, true);
        try {
          const ok = await TR.data.tasks.archive(ids, false);
          if (ok !== false) {
            ui.toast(ids.length === 1 ? 'A tarefa voltou para Minhas tarefas.' : `${ids.length} tarefas voltaram para Minhas tarefas.`, { kind: 'ok' });
            st.selected.clear();
            await load();
          } else ui.busy(btn, false);
        } catch (e) { console.error('[tasks] unarchive', e); ui.busy(btn, false); ui.toast('Não consegui desarquivar. Tente de novo.', { kind: 'err' }); }
      }

      paint();
      await load();
      try { const off = TR.data?.tasks?.watch?.(areaId, () => reload()); if (typeof off === 'function') offs.push(off); } catch (e) { console.error('[tasks] watch', e); }
      if (TR.bus) offs.push(TR.bus.on('data:tasks', (d) => { if (!d || !d.areaId || d.areaId === areaId) reload(); }));
    },
    leave() { offs.forEach((f) => { try { f(); } catch { /* ignore */ } }); offs = []; ui.hideTooltip?.(); },
  });
})();
