/* Task REC — views 'areas' (home) and 'settings' (owner: ui). SPEC §2.2, §2.6, tela-01. */
(() => {
  const TR = window.TR;
  const ui = TR.ui;
  const { el } = TR;

  /* ------------------------------------------------------------------ area look */
  const AREA_ICONS = ['calc', 'receipt', 'wallet', 'users', 'briefcase', 'building', 'doc', 'sheet', 'folder', 'cart', 'truck',
    'chart', 'scale', 'id', 'key', 'monitor', 'server', 'cloud', 'print', 'compass', 'initials'];
  const AREA_COLORS = [
    { c: '#f2a65a', n: 'Laranja' }, { c: '#86b9ea', n: 'Azul' }, { c: '#57d49a', n: 'Verde' }, { c: '#c39bff', n: 'Roxo' },
    { c: '#ff8f94', n: 'Vermelho' }, { c: '#ffb3d9', n: 'Rosa' }, { c: '#e8c547', n: 'Amarelo' }, { c: '#5fd0d8', n: 'Ciano' },
    { c: '#b8b8b8', n: 'Cinza' },
  ];
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  /** Suggests an icon from the area name (the person can change it). */
  const guessIcon = (name) => {
    const raw = String(name || '').trim(); const s = norm(raw);
    if (!s) return 'folder';
    if (/·/.test(raw)) return 'initials';
    if (/contab/.test(s)) return 'calc';
    if (/fiscal|nota|\bnf|tribut|impost/.test(s)) return 'receipt';
    if (/financ|banco|tesour|pagar|receber|cobranc|boleto/.test(s)) return 'wallet';
    if (/\bdp\b|\brh\b|pessoal|folha|recursos humanos/.test(s)) return 'users';
    if (/compra/.test(s)) return 'cart';
    if (/estoque|logist|almox|expedi/.test(s)) return 'truck';
    if (/juridic|legal|societ|contrato/.test(s)) return 'scale';
    if (/\bti\b|tecnolog|sistema|informatica/.test(s)) return 'monitor';
    if (/admin|diretor|geral|gerenc/.test(s)) return 'building';
    if (/comercial|venda|marketing/.test(s)) return 'chart';
    if (/cadastr/.test(s)) return 'id';
    if (/^[A-ZÀ-Ý][a-zà-ÿ]+(\s+[A-ZÀ-Ý][a-zà-ÿ]+){0,2}$/.test(raw)) return 'initials'; // looks like a person's name
    return 'folder';
  };
  const validIcon = (i) => (AREA_ICONS.includes(i) ? i : 'folder');
  const validColor = (c) => ui.validHex(c) || AREA_COLORS[0].c;
  /** The coloured square (or round initials) of an area. */
  function areaTile(a, cls = 'aic') {
    const icon = validIcon(a.icon || guessIcon(a.name));
    const color = validColor(a.color);
    const t = el('span', { class: cls + (icon === 'initials' ? ' round' : ''), 'aria-hidden': 'true' });
    t.style.background = ui.rgba(color, icon === 'initials' ? 0.2 : 0.15);
    t.style.color = color;
    if (icon === 'initials') t.textContent = ui.initials(a.name); else t.append(ui.iconEl(icon));
    return t;
  }
  TR.ui.areaTile = areaTile; // for other views (breadcrumbs, pickers)

  const cleanAreaName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /**
   * Modal to create an area or change its name/icon/colour.
   * Resolves {name, icon, color} or null.
   */
  function areaEditor({ title, ok, area = {}, withName = true, existing = [] }) {
    return new Promise((resolve) => {
      let result = null;
      const st = { name: area.name || '', icon: area.icon || '', color: validColor(area.color || AREA_COLORS[existing.length % AREA_COLORS.length].c), iconTouched: !!area.icon };
      const body = el('div', { class: 'stack' });
      const prev = el('div', { class: 'area-preview' });
      const nameId = TR.uid('an');
      const nameInp = el('input', { class: 'input', id: nameId, maxlength: '60', placeholder: 'Ex.: Contábil, Fiscal, DP / RH ou Mariana · Compras', autocomplete: 'off' });
      nameInp.value = st.name;
      const err = el('div', { class: 'err', role: 'alert' });
      const nameField = el('div', { class: 'field' }, el('label', { for: nameId, text: 'Nome da área' }), nameInp,
        el('div', { class: 'hint', text: 'Pode ser um departamento ou o nome de uma pessoa.' }), err);
      const iconGrid = el('div', { class: 'icon-grid', role: 'group', 'aria-label': 'Ícone' });
      const colorRow = el('div', { class: 'color-row', role: 'group', 'aria-label': 'Cor' });
      const paint = () => {
        const icon = st.iconTouched ? st.icon : guessIcon(st.name);
        const a = { name: st.name || 'Nova área', icon, color: st.color };
        prev.replaceChildren(areaTile(a), el('b', { class: 'ellipsis', text: st.name || 'Nova área' }));
        for (const b of iconGrid.children) {
          b.setAttribute('aria-pressed', String(b.dataset.icon === icon));
          if (b.dataset.icon === 'initials') b.textContent = ui.initials(st.name || 'Nova área');
        }
        for (const b of colorRow.children) b.setAttribute('aria-pressed', String(b.dataset.color === st.color));
      };
      for (const ic of AREA_ICONS) {
        const b = el('button', { type: 'button', dataset: { icon: ic }, title: ic === 'initials' ? 'Iniciais do nome' : null, 'aria-label': ic === 'initials' ? 'Iniciais do nome' : `Ícone ${ic}` });
        if (ic !== 'initials') b.append(ui.iconEl(ic));
        b.addEventListener('click', () => { st.icon = ic; st.iconTouched = true; paint(); });
        iconGrid.append(b);
      }
      for (const { c, n } of AREA_COLORS) {
        const b = el('button', { type: 'button', dataset: { color: c }, title: n, 'aria-label': `Cor ${n}` });
        b.style.setProperty('--sw', c);
        b.addEventListener('click', () => { st.color = c; paint(); });
        colorRow.append(b);
      }
      nameInp.addEventListener('input', () => { st.name = nameInp.value; err.textContent = ''; nameField.classList.remove('invalid'); paint(); });
      body.append(prev);
      if (withName) body.append(nameField);
      body.append(el('div', { class: 'field' }, el('div', { class: 'label', text: 'Ícone' }), iconGrid),
        el('div', { class: 'field' }, el('div', { class: 'label', text: 'Cor' }), colorRow));
      paint();
      const submit = () => {
        const name = cleanAreaName(withName ? nameInp.value : area.name);
        if (withName) {
          if (!name) { err.textContent = 'Escreva o nome da área.'; nameField.classList.add('invalid'); nameInp.focus(); return false; }
          const dup = existing.find((x) => x.id !== area.id && norm(x.name) === norm(name));
          if (dup) { err.textContent = 'Já existe uma área com esse nome. Escolha outro.'; nameField.classList.add('invalid'); nameInp.focus(); return false; }
        }
        result = { name, icon: st.iconTouched ? st.icon : guessIcon(name), color: st.color };
        return true;
      };
      const m = ui.modal({
        title, body, width: 480,
        actions: [{ label: 'Cancelar' }, { label: ok, kind: 'primary', onClick: () => submit() }],
        onClose: () => resolve(result),
      });
      nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (submit()) m.close('action'); } });
    });
  }

  /* ------------------------------------------------------------------ install / demo banner */
  async function ownInstallButton(box) {
    // fallback when TR.desk is not loaded: desktop.install straight from the platform
    const d = await TR.use('desktop');
    let state = null;
    try { state = await d?.install?.state?.(); } catch { state = null; }
    box.replaceChildren();
    if (state === 'available' || (state === 'installed' && d.install.open)) {
      const open = state === 'installed';
      const b = el('button', { class: 'btn btn-primary', type: 'button', text: open ? 'Abrir o app' : 'Instalar como app' });
      b.addEventListener('click', async () => {
        try { const r = await (open ? d.install.open() : d.install.request()); if (r === 'failed') ui.toast('Não deu certo agora. Tente de novo pelo app do Claude.', { kind: 'err' }); } catch (e) { console.error(e); }
      });
      box.append(b);
    }
  }
  async function renderBanner(slot) {
    let st = null;
    if (TR.desk?.ready) { try { st = await Promise.race([TR.desk.ready, TR.sleep(5000).then(() => null)]); } catch { st = null; } }
    let available;
    if (st) available = !!st.available && !st.demo;
    else if (TR.desk) available = !!TR.desk.available && !TR.desk.demo;
    else { const d = await TR.use('desktop'); available = !!d?.fs; }
    if (!slot.isConnected) return;
    if (available) { slot.replaceChildren(); return; }
    const btnBox = el('div', { class: 'row' });
    const b = el('div', { class: 'banner', role: 'note' },
      el('span', { class: 'bi', html: ui.icon('monitor') }),
      el('div', { class: 'bt' },
        el('b', { text: 'Para gravar e executar tarefas, abra o Task REC instalado no computador.' }),
        el('span', { text: 'Aqui você está no modo de demonstração: dá para ver como tudo funciona, mas nada é feito de verdade no computador.' })),
      btnBox);
    slot.replaceChildren(b);
    try {
      if (TR.desk?.installButton) await TR.desk.installButton(btnBox); else await ownInstallButton(btnBox);
    } catch (e) { console.error('[home] install button', e); }
  }

  /* ------------------------------------------------------------------ vault button */
  async function renderVault(slot) {
    let configured = false;
    // TR.vault knows where this mode keeps its config (demo: this browser only, never the shared db)
    try {
      const st = TR.vault?.status ? await TR.vault.status({ refresh: false }) : null;
      configured = !!(st ? st.configured : (await TR.data?.vault?.getCfg?.())?.configured);
    } catch { configured = false; }
    if (!slot?.isConnected) return;
    slot.replaceChildren();
    if (ui.isAdmin()) {
      const b = el('button', { class: 'btn', type: 'button', title: configured ? 'Cofre de senhas ligado. Clique para cuidar das senhas.' : 'Ligar o cofre de senhas da empresa (Bitwarden)' });
      b.innerHTML = TR.html`${ui.icon('lock')}<span>Configurar cofre</span>${configured ? TR.raw('<span class="chip ok" style="height:20px;margin-left:2px"><span class="dot"></span>ligado</span>') : ''}`;
      b.addEventListener('click', () => ui.openVault());
      slot.append(b);
    } else if (configured) {
      slot.append(el('span', { class: 'chip ok', title: 'As senhas dos sites ficam guardadas no cofre da empresa.', html: TR.html`${ui.icon('shield')}<span>Cofre configurado</span>` }));
    }
  }

  /* ------------------------------------------------------------------ view: areas */
  let offs = [];
  ui.view('areas', {
    async render(root) {
      offs.forEach((f) => f()); offs = [];
      const st = { showArchived: false, areas: [], stats: new Map() };
      root.innerHTML = TR.html`
        <div class="page">
          <div class="page-head">
            <div><h1 class="title">Áreas</h1><div class="sub">Escolha o seu espaço. Cada área guarda as suas tarefas gravadas.</div></div>
            <div class="actions"><span class="vault-slot row"></span>
              <button class="btn btn-primary" type="button" data-act="new" ${ui.readOnly?.() ? TR.raw('disabled title="Você só tem acesso para ver."') : ''}>${ui.icon('plus')}<span>Nova área</span></button></div>
          </div>
          <div class="ar-banner"></div>
          <div class="areas" role="list" aria-label="Áreas" aria-busy="true"></div>
          <div class="home-foot"></div>
        </div>`;
      const grid = root.querySelector('.areas');
      const foot = root.querySelector('.home-foot');
      root.querySelector('[data-act=new]').addEventListener('click', () => createArea());
      renderVault(root.querySelector('.vault-slot'));
      renderBanner(root.querySelector('.ar-banner'));
      grid.innerHTML = String(ui.spinner('Carregando as áreas…'));

      async function load() {
        let areas = [];
        try { areas = (await TR.data?.areas?.list?.()) || []; } catch (e) { console.error('[home] areas.list', e); ui.toast('Não consegui carregar as áreas agora.', { kind: 'err' }); }
        const stats = new Map();
        await Promise.all(areas.filter((a) => a && a.id).map(async (a) => {
          try {
            const ts = ((await TR.data?.tasks?.list?.(a.id, { archived: false })) || []).filter((t) => t && !t.archived);
            const ready = ts.filter((t) => t.status !== 'draft');
            stats.set(a.id, {
              n: ready.length, pinned: ready.filter((t) => t.pinned).length, drafts: ts.length - ready.length,
              last: Math.max(a.updatedAt || 0, a.createdAt || 0, ...ts.map((t) => t.updatedAt || t.createdAt || 0)),
            });
          } catch (e) { console.error('[home] tasks.list', e); }
        }));
        st.areas = areas.filter((a) => a && a.id); st.stats = stats;
        paint();
      }
      const reload = TR.debounce(() => { if (grid.isConnected) load(); }, 250);

      function paint() {
        grid.removeAttribute('aria-busy');
        const coll = new Intl.Collator('pt-BR', { sensitivity: 'base' });
        const sortFn = (a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (a.order ?? 1e9) - (b.order ?? 1e9) || coll.compare(a.name || '', b.name || '');
        const active = st.areas.filter((a) => !a.archived).sort(sortFn);
        const archived = st.areas.filter((a) => a.archived).sort(sortFn);
        const list = st.showArchived ? archived : active;
        grid.replaceChildren(...list.map((a) => card(a)));
        if (!st.showArchived && !ui.readOnly?.()) {
          const add = el('button', { class: 'ar add', type: 'button', role: 'listitem' });
          add.innerHTML = TR.html`<span class="pl">${ui.icon('plus')}</span><h4>Nova área</h4><div class="c">Um departamento ou o nome de uma pessoa</div>`;
          add.addEventListener('click', () => createArea());
          grid.append(add);
        } else if (!archived.length) {
          grid.append(el('div', { class: 'muted', text: 'Nenhuma área arquivada.' }));
        }
        foot.replaceChildren();
        if (!st.showArchived && !active.length) {
          foot.append(el('p', { class: 'muted small', style: { textAlign: 'center', maxWidth: '480px' }, text: 'Comece criando uma área. Pode ser um departamento (Contábil, Fiscal, DP) ou o nome de uma pessoa. Dentro dela ficam as tarefas gravadas.' }));
        }
        if (archived.length || st.showArchived) {
          const t = el('button', { class: 'btn btn-ghost btn-sm', type: 'button' });
          t.innerHTML = TR.html`${ui.icon(st.showArchived ? 'left' : 'archive')}<span>${st.showArchived ? 'Voltar para as áreas' : `Ver áreas arquivadas (${archived.length})`}</span>`;
          t.addEventListener('click', () => { st.showArchived = !st.showArchived; paint(); });
          foot.append(t);
        }
      }

      function card(a) {
        const s = st.stats.get(a.id) || { n: 0, pinned: 0, drafts: 0, last: a.updatedAt || a.createdAt || 0 };
        const c = el('div', { class: 'ar' + (a.archived ? ' archived' : ''), role: 'listitem', dataset: { id: a.id } });
        const open = el('button', { class: 'open', type: 'button', 'aria-label': `Abrir a área ${a.name || ''}` });
        open.addEventListener('click', () => ui.go('tasks', { areaId: a.id }));
        const more = el('button', { class: 'more', type: 'button', 'aria-label': `Mais opções da área ${a.name || ''}`, 'aria-haspopup': 'menu', html: ui.icon('more') });
        more.addEventListener('click', (e) => { e.stopPropagation(); areaMenu(more, a); });
        let count = s.n ? plural(s.n, 'tarefa gravada', 'tarefas gravadas') : (s.drafts ? `${plural(s.drafts, 'gravação', 'gravações')} em andamento` : 'Nenhuma tarefa ainda');
        if (s.n && s.pinned) count += ` · ${plural(s.pinned, 'fixada', 'fixadas')}`;
        c.append(open, areaTile(a));
        if (a.pinned) c.append(el('span', { class: 'pinmark', title: 'Fixada no topo', html: ui.icon('pin') }));
        c.append(more, el('h4', { text: a.name || 'Sem nome' }), el('div', { class: 'c', text: count }),
          el('div', { class: 'u', text: s.last ? `Atualizada ${TR.fmt.rel(s.last)}` : 'Criada agora' }));
        return c;
      }

      function areaMenu(anchor, a) {
        const ro = !!ui.readOnly?.();
        const items = (a.archived
          ? [{ label: 'Desarquivar área', icon: 'archive', onClick: () => update(a, { archived: false }, 'A área voltou para a tela inicial.') },
            { label: 'Renomear', icon: 'edit', onClick: () => rename(a) }]
          : [{ label: 'Renomear', icon: 'edit', onClick: () => rename(a) },
            { label: 'Mudar ícone e cor', icon: 'palette', onClick: () => restyle(a) },
            { label: a.pinned ? 'Desafixar' : 'Fixar no topo', icon: 'pin', onClick: () => update(a, { pinned: !a.pinned }, a.pinned ? 'Área desafixada.' : 'Área fixada no topo.') },
            '-',
            { label: 'Arquivar área', icon: 'archive', onClick: () => archive(a) }])
          .map((it) => (ro && it !== '-' ? { ...it, disabled: true, hint: 'Você só tem acesso para ver.' } : it));
        ui.menu(anchor, items);
      }
      async function update(a, patch, okText) {
        if (ui.guardWrite && !ui.guardWrite()) return;
        if (!TR.data?.areas?.update) return ui.toast('Não deu para salvar agora. Tente de novo em instantes.', { kind: 'err' });
        try { await TR.data.areas.update(a.id, patch); if (okText) ui.toast(okText, { kind: 'ok' }); load(); } catch (e) { console.error('[home] areas.update', e); ui.toast('Não consegui salvar a mudança. Tente de novo.', { kind: 'err' }); }
      }
      async function rename(a) {
        const v = await ui.prompt({ title: 'Renomear área', label: 'Novo nome', value: a.name || '', ok: 'Salvar nome', maxLength: 60 });
        if (v == null) return;
        const name = cleanAreaName(v);
        if (!name || name === a.name) return;
        if (st.areas.some((x) => x.id !== a.id && norm(x.name) === norm(name))) return ui.toast('Já existe uma área com esse nome.', { kind: 'err' });
        update(a, { name }, 'Nome da área alterado.');
      }
      async function restyle(a) {
        const r = await areaEditor({ title: 'Mudar ícone e cor', ok: 'Salvar', area: a, withName: false, existing: st.areas });
        if (r) update(a, { icon: r.icon, color: r.color }, 'Pronto, a área ganhou o novo visual.');
      }
      async function archive(a) {
        const ok = await ui.confirm({
          title: `Arquivar a área “${a.name || ''}”?`,
          text: 'Ela sai da tela inicial, mas nada é apagado: as tarefas continuam guardadas.\nPara trazer de volta, use “Ver áreas arquivadas”, no fim da página.',
          ok: 'Arquivar área',
        });
        if (ok) update(a, { archived: true, pinned: false }, 'Área arquivada.');
      }
      async function createArea() {
        if (ui.guardWrite && !ui.guardWrite()) return;
        if (!TR.data?.areas?.create) return ui.toast('Não deu para criar a área agora. Tente de novo em instantes.', { kind: 'err' });
        const r = await areaEditor({ title: 'Nova área', ok: 'Criar área', existing: st.areas });
        if (!r) return;
        try {
          const order = st.areas.reduce((m, x) => Math.max(m, x.order ?? 0), 0) + 1;
          await TR.data.areas.create({ name: r.name, icon: r.icon, color: r.color, order, pinned: false, archived: false });
          ui.toast(`Área “${r.name}” criada. Clique nela para gravar a primeira tarefa.`, { kind: 'ok' });
          st.showArchived = false;
          load();
        } catch (e) { console.error('[home] areas.create', e); ui.toast('Não consegui criar a área. Tente de novo.', { kind: 'err' }); }
      }

      await load();
      try { const off = TR.data?.areas?.watch?.(() => reload()); if (typeof off === 'function') offs.push(off); } catch (e) { console.error('[home] areas.watch', e); }
      if (TR.bus) {
        offs.push(TR.bus.on('data:areas', reload), TR.bus.on('data:tasks', reload));
        offs.push(TR.bus.on('desk:ready', () => renderBanner(root.querySelector('.ar-banner'))));
        offs.push(TR.bus.on('auth:changed', () => renderVault(root.querySelector('.vault-slot'))));
        offs.push(TR.bus.on('vault:status', () => renderVault(root.querySelector('.vault-slot'))));
      }
    },
    leave() { offs.forEach((f) => { try { f(); } catch { /* ignore */ } }); offs = []; },
  });

  /* ------------------------------------------------------------------ view: settings (admin) */
  const SWATCHES = ['#e5121b', '#ff6a00', '#e8a317', '#1f9d55', '#0f8b8d', '#2f6fde', '#6c4ad8', '#c2185b', '#6b7280'];
  ui.view('settings', {
    async render(root) {
      const page = el('div', { class: 'page narrow' });
      root.append(page);
      const crumb = el('nav', { class: 'crumb', 'aria-label': 'Caminho' });
      const back = el('button', { type: 'button', html: TR.html`${ui.icon('left')}<span>Áreas</span>` });
      back.addEventListener('click', () => ui.go('areas'));
      crumb.append(back);
      page.append(crumb, el('h1', { class: 'title', text: 'Configurações' }));
      if (!ui.isAdmin()) {
        page.append(ui.empty({ icon: 'lock', title: 'Só administradores mudam as configurações', text: 'Se precisar mudar o nome, a logo ou a cor da empresa, fale com quem administra o Task REC.', action: { label: 'Voltar para as áreas', icon: 'left', onClick: () => ui.go('areas') } }));
        return;
      }
      page.append(el('div', { class: 'sub', text: 'Ajustes da empresa. Valem para todas as pessoas da equipe, em todos os computadores.' }));
      const grid = el('div', { class: 'set-grid' });
      page.append(grid, el('p', { class: 'dim small', style: { marginTop: '22px', textAlign: 'center' }, text: `Task REC versão ${TR.version || ''}` }));
      await ui.reloadCfg();
      const cfg = () => ui.cfg();
      const section = (title, desc, body) => {
        const s = el('section', { class: 'set-card' }, el('div', {}, el('h3', { text: title }), el('div', { class: 'desc', text: desc })), body);
        grid.append(s); return s;
      };

      /* nome da empresa */
      {
        const id = TR.uid('cn');
        const inp = el('input', { class: 'input', id, maxlength: '80', placeholder: 'Ex.: Horizonte Contabilidade', autocomplete: 'organization' });
        inp.value = cfg().clientName || TR.preset?.clientName || '';
        const save = el('button', { class: 'btn btn-primary', type: 'button', text: 'Salvar nome', disabled: true });
        const field = el('div', { class: 'stack tight' }, el('label', { class: 'sr-only', for: id, text: 'Nome da empresa' }), el('div', { class: 'row' }, inp, save));
        const sync = () => { save.disabled = inp.value.trim() === (cfg().clientName || ''); };
        inp.addEventListener('input', sync);
        const doSave = async () => {
          const v = inp.value.replace(/\s+/g, ' ').trim();
          ui.busy(save, true);
          try { await ui.saveCfg({ clientName: v }); ui.toast(v ? 'Nome da empresa salvo.' : 'Nome da empresa apagado.', { kind: 'ok' }); } catch (e) { console.error(e); ui.toast('Não consegui salvar o nome. Tente de novo.', { kind: 'err' }); }
          ui.busy(save, false); sync();
        };
        save.addEventListener('click', doSave);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !save.disabled) doSave(); });
        section('Nome da empresa', 'Aparece no topo da tela e nos POPs.', field);
      }

      /* logo */
      {
        const box = el('div', { class: 'stack tight' });
        const paintLogo = async () => {
          const c = cfg();
          let src = null;
          if (c.logoAssetId && TR.store?.assetUrl) { try { src = await TR.store.assetUrl(c.logoAssetId); } catch { src = null; } }
          const preset = !src && typeof TR.preset?.logoDataUrl === 'string' && /^data:image\//.test(TR.preset.logoDataUrl) ? TR.preset.logoDataUrl : null;
          const prev = el('div', { class: 'logo-prev' + (src || preset ? ' has' : '') });
          if (src || preset) { const img = el('img', { alt: 'Logo da empresa' }); img.src = String(src || preset); prev.append(img); } else prev.textContent = 'Nenhuma logo ainda';
          const up = el('button', { class: 'btn', type: 'button', html: TR.html`${ui.icon('image')}<span>${src ? 'Trocar logo' : 'Enviar logo'}</span>` });
          up.addEventListener('click', async () => { if (await ui.uploadLogo()) paintLogo(); });
          const row = el('div', { class: 'row wrap' }, up);
          if (c.logoAssetId) {
            const rm = el('button', { class: 'btn btn-ghost', type: 'button', html: TR.html`${ui.icon('trash')}<span>Remover</span>` });
            rm.addEventListener('click', async () => { if (await ui.removeLogo()) paintLogo(); });
            row.append(rm);
          }
          box.replaceChildren(prev, row, el('div', { class: 'hint muted small', text: preset ? 'Esta logo veio pronta na implantação. Você pode trocar por outra.' : 'PNG, JPG ou SVG. De preferência com fundo transparente.' }));
        };
        await paintLogo();
        section('Logo da empresa', 'Fica no canto de cima, à esquerda, e no cabeçalho dos POPs.', box);
      }

      /* cor de destaque */
      {
        const box = el('div', { class: 'stack tight' });
        const row = el('div', { class: 'accent-row color-row', role: 'group', 'aria-label': 'Cores prontas' });
        const picker = el('input', { type: 'color', 'aria-label': 'Escolher outra cor' });
        const hex = el('input', { class: 'input input-sm mono', style: { width: '110px' }, maxlength: '7', 'aria-label': 'Código da cor', spellcheck: 'false' });
        const reset = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Voltar ao vermelho padrão' });
        let saved = ui.accent();
        const mark = (c) => {
          for (const b of row.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.color === c));
          picker.value = c; hex.value = c.toUpperCase();
          reset.hidden = c === ui.DEFAULT_ACCENT && !cfg().accent;
        };
        const commit = async (c) => {
          c = ui.validHex(c); if (!c) return;
          ui.previewAccent(c); mark(c);
          if (c === saved) return;
          try { await ui.saveCfg({ accent: c }); saved = c; ui.toast('Cor de destaque salva.', { kind: 'ok' }); } catch (e) { console.error(e); ui.previewAccent(saved); mark(saved); ui.toast('Não consegui salvar a cor. Tente de novo.', { kind: 'err' }); }
        };
        for (const c of SWATCHES) {
          const b = el('button', { type: 'button', dataset: { color: c }, title: c.toUpperCase(), 'aria-label': `Cor ${c.toUpperCase()}` });
          b.style.setProperty('--sw', c);
          b.addEventListener('click', () => commit(c));
          row.append(b);
        }
        picker.addEventListener('input', () => { ui.previewAccent(picker.value); hex.value = picker.value.toUpperCase(); });
        picker.addEventListener('change', () => commit(picker.value));
        hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(hex.value.startsWith('#') ? hex.value : '#' + hex.value); });
        hex.addEventListener('blur', () => { const v = ui.validHex(hex.value.startsWith('#') ? hex.value : '#' + hex.value); if (v) commit(v); else mark(ui.accent()); });
        reset.addEventListener('click', () => commit(ui.DEFAULT_ACCENT));
        const demo = el('div', { class: 'accent-demo' },
          el('span', { class: 'btn btn-accent btn-sm', 'aria-hidden': 'true', text: 'Exemplo' }),
          el('span', { class: 'chip accent', text: 'Destaque' }),
          el('div', { class: 'progress', style: { width: '140px' }, 'aria-hidden': 'true' }, el('i', { style: { width: '62%' } })));
        box.append(el('div', { class: 'row wrap', style: { gap: '12px' } }, row, el('div', { class: 'row' }, picker, hex)), demo, el('div', { class: 'row' }, reset));
        mark(saved);
        section('Cor de destaque', 'A cor da sua empresa nos detalhes da tela (botões de destaque, barras de progresso). O ponto vermelho do REC não muda.', box);
      }

      /* pasta de destino padrão */
      {
        const box = el('div', { class: 'stack tight' });
        const paintFolder = () => {
          const f = cfg().defaultFolder;
          const path = f && typeof f === 'object' ? f.path : (typeof f === 'string' ? f : '');
          const line = el('div', { class: 'folder-line' + (path ? '' : ' empty-f') });
          line.append(ui.iconEl(f?.kind === 'rede' ? 'server' : f?.kind === 'nuvem' ? 'cloud' : 'folder'), el('span', { class: 'grow', text: path || 'Nenhuma pasta escolhida ainda' }));
          const can = !!TR.desk?.pickFolder;
          const pick = el('button', { class: 'btn', type: 'button', disabled: !can, html: TR.html`${ui.icon('folder')}<span>${path ? 'Trocar pasta' : 'Escolher pasta'}</span>` });
          pick.addEventListener('click', async () => {
            try {
              const r = await TR.desk.pickFolder({ title: 'Pasta de destino padrão', start: path || undefined });
              if (!r || !r.path) return;
              await ui.saveCfg({ defaultFolder: { path: String(r.path), label: String(r.label || ''), kind: ['local', 'rede', 'nuvem'].includes(r.kind) ? r.kind : 'local' } });
              ui.toast('Pasta de destino padrão salva.', { kind: 'ok' }); paintFolder();
            } catch (e) { console.error('[settings] pickFolder', e); ui.toast('Não consegui abrir as pastas agora. Tente de novo.', { kind: 'err' }); }
          });
          const row = el('div', { class: 'row wrap' }, pick);
          if (path) {
            const rm = el('button', { class: 'btn btn-ghost', type: 'button', text: 'Remover' });
            rm.addEventListener('click', async () => { try { await ui.saveCfg({ defaultFolder: null }); paintFolder(); } catch (e) { console.error(e); } });
            row.append(rm);
          }
          box.replaceChildren(line, row);
          if (!can) box.append(el('div', { class: 'hint muted small', text: 'Para escolher uma pasta, abra o Task REC instalado no computador.' }));
        };
        paintFolder();
        section('Pasta de destino padrão', 'Onde as tarefas novas salvam os arquivos, se a pessoa não escolher outra. Pode ser deste computador, da rede (\\\\servidor\\pasta) ou da nuvem.', box);
      }
      // only allowed to view (the banner on top says why): nothing here can be saved
      if (ui.readOnly?.()) grid.querySelectorAll('button, input, select, textarea').forEach((x) => { x.disabled = true; });
    },
    leave() { ui.applyCfg(); }, // drop any unsaved accent preview
  });
})();
