/* Task REC — right panel of the task page (owner: guide). Contract: docs/CONTRACTS.md §9, SPEC §0.3, §6.
 *
 * TR.panel.render(container, task|null, opts) → api
 *   opts: { onChange(patch, task)   after a successful save (task = saved task or null)
 *           onAddTemplate(file)      the guide reads the file and saves it (optional; default: upload + save)
 *           onCreatePop(task)        optional override for "Criar POP"
 *           onCreateVideo(task)      optional override for "Criar tutorial animado"
 *           onExpand()               the compact rail was clicked (the page may close the live view layout) }
 *   api: { el, update(task), highlight(section, {badge}), setBusy(section, on, text), setCompact(on), destroy() }
 *   sections: 'templates' | 'dest' | 'pop' | 'video' | 'exec'
 * Helpers: TR.panel.saveTask(task, patch, summary, {confirmed}), friendlyPattern(p), EXEC_NOTE, EXEC_WAIT,
 *   dest(folder, '{{var}}'|'') → {path (base + {{var}} segment), base, label, kind, subfolder}, destBase(destFolder).
 * Saving rule: a draft task is saved with TR.data.tasks.saveDraft (no confirmation); a ready task goes
 * through TR.data.tasks.change (confirmation + new version + log). POP/video status are system fields.
 * "Modelo de execução": two selects (TR.models × TR.efforts) + the fixed notice; disabled with
 * "Definido pela IA depois do teste" until task.exec exists; lowering below exec.recommended warns first.
 */
(() => {
  'use strict';
  const TR = (window.TR = window.TR || {});
  const el = (...a) => TR.el(...a);
  const icon = (n) => (TR.ui?.icon ? TR.ui.icon(n) : TR.raw(''));
  const toast = (t, o) => { try { TR.ui?.toast?.(t, o); } catch { /* ui missing */ } };
  const EXEC_NOTE_B = 'Escolhido pela IA';
  const EXEC_NOTE = ' para rodar esta tarefa com confiança, rapidez e economia. Não diminua. Só aumente se a tarefa falhar.';
  const EXEC_WAIT = 'Definido pela IA depois do teste';
  /** A Viewer (TR.store.readOnly): the task can be looked at and executed, never changed (PLAT-2). */
  const ro = () => !!(TR.ui?.readOnly ? TR.ui.readOnly() : TR.store?.readOnly);
  const RO_SHORT = 'Você só tem acesso para ver: nada aqui pode ser mudado.';
  const errText = (e, fallback) => (TR.ui?.friendlyError ? TR.ui.friendlyError(e, fallback) : fallback);

  const fileKind = (t) => {
    const n = String(t?.name || '').toLowerCase();
    const ty = String(t?.type || '').toLowerCase();
    if (/\.(xlsx|xls|xlsm|ods)$/.test(n) || /sheet|excel/.test(ty)) return { tag: 'XLS', cls: 'xls' };
    if (/\.csv$/.test(n) || /csv/.test(ty)) return { tag: 'CSV', cls: 'xls' };
    if (/\.(docx?|odt|rtf)$/.test(n) || /word/.test(ty)) return { tag: 'DOC', cls: 'doc' };
    if (/\.pdf$/.test(n) || /pdf/.test(ty)) return { tag: 'PDF', cls: 'pdf' };
    if (/\.(txt)$/.test(n) || /^text\//.test(ty)) return { tag: 'TXT', cls: 'txt' };
    if (/\.(png|jpe?g|gif|webp)$/.test(n) || /^image\//.test(ty)) return { tag: 'IMG', cls: 'img' };
    return { tag: 'ARQ', cls: 'txt' };
  };
  const rankOf = (list, id) => list.find((x) => x.id === id)?.rank || 0;
  const models = () => (Array.isArray(TR.models) && TR.models.length ? TR.models : [{ id: 'claude-haiku-5-5', label: 'Haiku 5.5', rank: 1 }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', rank: 2 }, { id: 'claude-opus-5-5', label: 'Opus 5.5', rank: 3 }]);
  const efforts = () => (Array.isArray(TR.efforts) && TR.efforts.length ? TR.efforts : [{ id: 'low', label: 'Baixo', rank: 1 }, { id: 'medium', label: 'Médio', rank: 2 }, { id: 'high', label: 'Alto', rank: 3 }]);
  const label = (list, id) => list.find((x) => x.id === id)?.label || id || '';

  /** Destination folder value. The per-client subfolder is a {{var}} segment at the end of `path` (what TR.exec and the run
   *  screen understand); `base` / `label` keep the folder the person chose, for display. */
  function destBase(d) {
    if (!d) return '';
    if (d.base) return d.base;
    const p = String(d.path || '');
    if (!/\{\{/.test(p)) return p;
    const parts = p.split(/([\\/]+)/);
    const i = parts.findIndex((x) => /\{\{/.test(x));
    return parts.slice(0, i).join('').replace(/[\\/]+$/, '') || p;
  }
  function dest(folder, subVar) {
    if (!folder) return null;
    const base = destBase(folder);
    const sub = subVar ? (/^\{\{/.test(subVar) ? subVar : `{{${subVar}}}`) : '';
    let path = base;
    if (sub) {
      const P = TR.desk?.path;
      if (P?.join) { try { path = P.join(base, sub); } catch { path = ''; } }
      if (!path || path === base) path = base.replace(/[\\/]+$/, '') + (/^[a-zA-Z]:|^\\\\|\\/.test(base) && !base.includes('/') ? '\\' : '/') + sub;
    }
    const label = folder.label && folder.label !== folder.path && !/\{\{/.test(folder.label) ? folder.label : base;
    return { path, base, label, kind: folder.kind || 'local', subfolder: sub };
  }

  /** Save a patch with the right semantics for the task's status. Resolves the saved task or null (cancelled). */
  async function saveTask(task, patch, summary, o = {}) {
    if (!task?.id || !TR.data?.tasks) return null;
    if (task.status === 'ready') {
      const ok = await TR.data.tasks.change(task.id, patch, { ...(summary ? { summary } : {}), ...(o.confirmed ? { confirm: false } : {}) });
      return ok ? await TR.data.tasks.get(task.id) : null;
    }
    return (await TR.data.tasks.saveDraft(task.id, patch)) || (await TR.data.tasks.get(task.id));
  }

  function render(container, taskIn, opts = {}) {
    let task = taskIn || null;
    let compact = false;
    let destroyed = false;
    const busy = { templates: '', dest: '', pop: '', video: '', exec: '' };
    const hi = new Map(); // section → timeout
    const root = el('aside', { class: 'panel pn', 'aria-label': 'Arquivos da tarefa' });
    if (container) container.append(root);

    const afterSave = (patch, saved) => {
      if (saved) task = saved;
      paint();
      try { opts.onChange?.(patch, saved || null); } catch (e) { console.error('[panel] onChange', e); }
    };
    const canEdit = () => !!task?.id && !ro();
    const deskOk = () => !!(TR.desk && (TR.desk.available || TR.desk.demo));

    /* ---------------- sections ---------------- */
    function card(section, ic, title, add, ...body) {
      const head = el('div', { class: 'panel-card-head' }, el('span', { class: 'pn-ic', html: icon(ic) }), el('span', { class: 'pn-title', text: title }));
      if (hi.has(section)) head.append(el('span', { class: 'pn-new', text: 'novo' }));
      if (add) head.append(add);
      return el('section', { class: 'panel-card pn-card' + (hi.has(section) ? ' highlight' : ''), dataset: { section } }, head, ...body);
    }
    const chip = (text, cls = '') => el('span', { class: 'pn-st ' + cls, text });

    function templatesCard() {
      const list = Array.isArray(task?.templates) ? task.templates.filter(Boolean) : [];
      const add = el('button', { class: 'add', type: 'button', title: 'Adicionar arquivo modelo', 'aria-label': 'Adicionar arquivo modelo', html: icon('plus'), disabled: !canEdit() || !!busy.templates });
      add.addEventListener('click', () => addTemplate());
      const body = [];
      if (busy.templates) body.push(el('div', { class: 'pn-busy', html: TR.ui?.spinner ? TR.ui.spinner(busy.templates) : '' }));
      if (!list.length) {
        body.push(el('p', { text: 'Planilhas, modelos de Word ou outros arquivos que a tarefa usa ou preenche.' }));
        if (!busy.templates) body.push(chip(canEdit() ? 'Nenhum arquivo ainda' : ro() ? 'Nenhum arquivo' : 'Dê um nome à tarefa primeiro'));
      }
      for (const t of list) {
        const k = fileKind(t);
        const rm = el('button', { class: 'pn-x', type: 'button', title: 'Tirar este arquivo', 'aria-label': `Tirar ${t.name || 'arquivo'}`, html: icon('x'), disabled: !canEdit() });
        rm.addEventListener('click', () => removeTemplate(t));
        const row = el('div', { class: 'pn-file' }, el('span', { class: 'pn-ft ' + k.cls, text: k.tag }), el('span', { class: 'pn-fn ellipsis', text: t.name || 'Arquivo', title: t.name || '' }), rm);
        body.push(row);
        if (t.summary) body.push(el('p', { class: 'pn-sum', text: t.summary }));
      }
      return card('templates', 'sheet', 'Arquivos modelo', add, ...body);
    }

    function destCard() {
      const d = task?.destFolder;
      const body = [];
      if (busy.dest) body.push(el('div', { class: 'pn-busy', html: TR.ui?.spinner ? TR.ui.spinner(busy.dest) : '' }));
      if (d && d.path) {
        const shown = destBase(d);
        body.push(el('div', { class: 'pn-path', title: shown }, el('span', { class: 'pn-pi', html: icon(d.kind === 'rede' ? 'server' : d.kind === 'nuvem' ? 'cloud' : 'folder') }), el('span', { class: 'ellipsis mono', text: shown })));
        const extra = [];
        if (d.subfolder || /\{\{/.test(d.path)) extra.push(`Uma subpasta para cada cliente (${friendlyPattern(d.subfolder || String(d.path).match(/\{\{[^}]+\}\}/)?.[0] || '')}).`);
        if (task.fileNamePattern) extra.push('Nome do arquivo: ' + friendlyPattern(task.fileNamePattern));
        if (extra.length) body.push(el('p', { class: 'pn-sum', text: extra.join(' ') }));
        const change = el('button', { class: 'pn-link', type: 'button', text: 'Trocar pasta', disabled: !canEdit() || !deskOk() });
        change.addEventListener('click', () => pickDest());
        const rm = el('button', { class: 'pn-link', type: 'button', text: 'Tirar', disabled: !canEdit() });
        rm.addEventListener('click', () => removeDest());
        body.push(el('div', { class: 'pn-links' }, change, rm));
      } else {
        body.push(el('p', { text: 'Onde o Task REC guarda os arquivos que a tarefa baixa ou cria.' }));
        const b = el('button', { class: 'btn btn-sm pn-addbtn', type: 'button', html: TR.html`${icon('plus')}<span>Adicionar pasta de destino</span>`, disabled: !canEdit() || !deskOk() });
        b.addEventListener('click', () => pickDest());
        body.push(b);
        if (!deskOk()) body.push(el('p', { class: 'pn-hint', text: 'Escolher pasta só funciona no Task REC instalado no computador.' }));
      }
      return card('dest', 'folder', 'Pasta de destino', null, ...body);
    }

    function popCard() {
      const pop = task?.pop || {};
      const steps = Array.isArray(task?.steps) ? task.steps.length : 0;
      const body = [];
      if (busy.pop) {
        body.push(el('div', { class: 'pn-busy', html: TR.ui?.dots ? TR.ui.dots(busy.pop) : busy.pop }));
      } else if (pop.status === 'ready') {
        const code = pop.code || 'POP';
        const ver = pop.version ? ` · versão ${String(pop.version).padStart(2, '0')}` : '';
        const open = el('button', { class: 'pn-file pn-open', type: 'button', title: 'Abrir o POP' }, el('span', { class: 'pn-ft pdf', text: 'POP' }),
          el('span', { class: 'pn-fn' }, el('b', { class: 'pn-fb', text: 'Ver POP' }), el('small', { class: 'pn-fs ellipsis', text: code + ver })));
        open.addEventListener('click', () => openPop());
        body.push(open);
        if (pop.status === 'stale') body.push(chip('Desatualizado: os passos mudaram', 'warn'));
        body.push(el('p', { class: 'pn-sum', text: `${pop.steps || steps || ''}${pop.steps || steps ? ' passos com as telas marcadas. ' : ''}Clique para abrir, baixar em PDF ou imprimir.` }));
      } else {
        body.push(el('p', { text: 'Procedimento Operacional Padrão, com as telas marcadas. Fica pronto no fim da gravação.' }));
        if (task?.status === 'ready') {
          const b = el('button', { class: 'btn btn-sm', type: 'button', html: TR.html`${icon('doc')}<span>Criar POP</span>`, disabled: !TR.pop?.create || ro(), title: ro() ? RO_SHORT : null });
          b.addEventListener('click', () => createPop());
          body.push(b);
        } else body.push(chip(steps ? 'Aguardando teste' : 'Aguardando gravação'));
      }
      return card('pop', 'doc', 'POP', null, ...body);
    }

    function videoCard() {
      const v = task?.video || {};
      const body = [];
      if (busy.video) body.push(el('div', { class: 'pn-busy', html: TR.ui?.dots ? TR.ui.dots(busy.video) : busy.video }));
      else if (v.status === 'ready') {
        const secs = Math.round((v.durationMs || 0) / 1000);
        const dur = secs ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : '';
        const open = el('button', { class: 'pn-file pn-open', type: 'button', title: 'Assistir o tutorial animado' }, el('span', { class: 'pn-ft vid', html: icon('play') }),
          el('span', { class: 'pn-fn' }, el('b', { class: 'pn-fb', text: 'Ver tutorial' }), dur || v.music ? el('small', { class: 'pn-fs ellipsis', text: [dur, v.music ? `trilha ${v.music}` : ''].filter(Boolean).join(' · ') }) : null));
        open.addEventListener('click', () => { try { TR.video?.open?.(task, { onRedo: () => createVideo() }); } catch (e) { console.error('[panel] video.open', e); } });
        body.push(open);
      } else body.push(el('p', { text: 'Vídeo curto que mostra a tarefa sendo feita, com música. Opcional.' }));
      body.push(el('div', { class: 'warnbox inline pn-warn', html: TR.html`${icon('alert')}<span>Consome muitos tokens</span>` }));
      if (!busy.video && v.status !== 'ready') {
        const ready = task?.status === 'ready' && !!TR.video?.create && !ro();
        const b = el('button', { class: 'btn btn-sm pn-vbtn', type: 'button', html: TR.html`${icon('video')}<span>Criar tutorial animado</span>`, disabled: !ready });
        b.addEventListener('click', () => createVideo());
        body.push(b);
        if (task?.status !== 'ready') body.push(el('p', { class: 'pn-hint', text: 'Fica disponível quando a tarefa estiver pronta.' }));
      }
      return card('video', 'video', 'Tutorial animado', null, ...body);
    }

    function execCard() {
      const ex = task?.exec && task.exec.model ? task.exec : null;
      const rec = ex ? (ex.recommended && ex.recommended.model ? ex.recommended : { model: ex.model, effort: ex.effort }) : null;
      const selM = el('select', { class: 'select input-sm', 'aria-label': 'Modelo', disabled: !ex || !!busy.exec || ro() });
      const selE = el('select', { class: 'select input-sm', 'aria-label': 'Esforço', disabled: !ex || !!busy.exec || ro() });
      for (const m of models()) selM.append(el('option', { value: m.id, text: m.label }));
      for (const e of efforts()) selE.append(el('option', { value: e.id, text: e.label }));
      if (ex) { selM.value = ex.model; selE.value = ex.effort || 'low'; }
      else { selM.prepend(el('option', { value: '', text: 'Modelo' })); selE.prepend(el('option', { value: '', text: 'Esforço' })); selM.value = ''; selE.value = ''; }
      const onSel = () => changeExec(selM, selE, ex, rec);
      selM.addEventListener('change', onSel);
      selE.addEventListener('change', onSel);
      const body = [el('div', { class: 'pn-sels' }, selM, selE)];
      if (ex) {
        const note = el('div', { class: 'notebox pn-note', title: ex.reason ? 'Por quê: ' + ex.reason : '' }, el('b', { text: EXEC_NOTE_B }), document.createTextNode(EXEC_NOTE));
        body.push(note);
      } else body.push(el('p', { class: 'pn-hint pn-wait', text: EXEC_WAIT }));
      // Claude switched off for this view (permanent): the run still works, it just cannot ask for help on a failed step
      if (TR.ai?.blocked) body.push(el('p', { class: 'pn-hint pn-aioff', text: 'O Claude está desligado aqui: se um passo não der certo, a execução para e avisa você.' }));
      const c = card('exec', 'gear', 'Modelo de execução', null, ...body);
      c.classList.add('pn-exec');
      return c;
    }

    /* ---------------- compact rail ---------------- */
    function rail() {
      const items = [['templates', 'sheet', 'Arquivos modelo'], ['dest', 'folder', 'Pasta de destino'], ['pop', 'doc', 'POP'], ['video', 'video', 'Tutorial animado'], ['exec', 'gear', 'Modelo de execução']];
      return el('div', { class: 'pn-rail' }, ...items.map(([s, ic, t]) => {
        const b = el('button', { class: 'pn-rb' + (hi.has(s) ? ' on' : ''), type: 'button', title: t, 'aria-label': t, html: icon(ic) });
        b.addEventListener('click', () => { try { opts.onExpand?.(s); } catch { /* ignore */ } api.setCompact(false); });
        return b;
      }));
    }

    function paint() {
      if (destroyed) return;
      root.classList.toggle('pn-compact', compact);
      if (compact) { root.replaceChildren(rail()); return; }
      // (native replaceChildren would print "null" for the optional note: filter it out)
      root.replaceChildren(...[
        el('h2', { class: 'panel-title', text: 'Arquivos da tarefa' }),
        ro() ? el('p', { class: 'pn-ro', role: 'note', title: TR.store?.READ_ONLY_TEXT || '', html: TR.html`${icon('info')}<span>${RO_SHORT}</span>` }) : null,
        templatesCard(), destCard(), popCard(), videoCard(),
        el('div', { class: 'spacer' }),
        execCard(),
      ].filter(Boolean));
    }

    /* ---------------- actions ---------------- */
    async function addTemplate() {
      if (!canEdit()) return;
      const files = await (TR.ui?.pickFiles ? TR.ui.pickFiles({ accept: '.xlsx,.xls,.xlsm,.ods,.csv,.txt,.docx,.doc,.odt,.pdf', multiple: false }) : Promise.resolve([]));
      const file = files && files[0];
      if (!file) return;
      if (typeof opts.onAddTemplate === 'function') {
        api.setBusy('templates', true, 'Lendo o arquivo…');
        try { await opts.onAddTemplate(file); } catch (e) { console.error('[panel] onAddTemplate', e); toast(errText(e, 'Não consegui guardar esse arquivo. Tente de novo.'), { kind: 'err' }); }
        finally { api.setBusy('templates', false); }
        return;
      }
      api.setBusy('templates', true, 'Guardando o arquivo…');
      try {
        const up = await TR.store.uploadAsset(file, file.name);
        const rec = { name: file.name, assetId: up.id, size: file.size, type: file.type || '', summary: '' };
        const patch = { templates: [...(task.templates || []), rec] };
        const saved = await saveTask(task, patch, 'adicionou arquivo modelo');
        if (saved) { highlightNow('templates'); afterSave(patch, saved); }
      } catch (e) { console.error('[panel] upload', e); toast(TR.store?.userMessage ? TR.store.userMessage(e) : 'Não consegui guardar esse arquivo.', { kind: 'err' }); }
      finally { api.setBusy('templates', false); }
    }
    async function removeTemplate(t) {
      const patch = { templates: (task.templates || []).filter((x) => x !== t && !(x.assetId && x.assetId === t.assetId && x.name === t.name)) };
      if (task.status !== 'ready') {
        const ok = await (TR.ui?.confirm ? TR.ui.confirm({ title: 'Tirar este arquivo?', text: `O arquivo “${t.name || 'sem nome'}” sai da tarefa.`, ok: 'Tirar', danger: true }) : Promise.resolve(true));
        if (!ok) return;
      }
      const saved = await saveTask(task, patch, 'removeu arquivo modelo');
      if (saved) afterSave(patch, saved);
    }
    async function pickDest() {
      if (!canEdit() || !TR.desk?.pickFolder) return;
      const r = await TR.desk.pickFolder({ title: 'Onde salvar o resultado da tarefa?', start: destBase(task.destFolder) || undefined });
      if (!r || !r.path) return;
      const patch = { destFolder: dest({ path: r.path, label: r.label || r.path, kind: r.kind || 'local' }, task.destFolder?.subfolder || '') };
      const saved = await saveTask(task, patch);
      if (saved) { highlightNow('dest'); afterSave(patch, saved); }
    }
    async function removeDest() {
      const patch = { destFolder: null };
      const saved = await saveTask(task, patch);
      if (saved) afterSave(patch, saved);
    }
    function openPop() {
      if (!TR.pop?.open) { toast('O POP ainda não pode ser aberto nesta versão.', { kind: 'info' }); return; }
      try { TR.pop.open(task, { onRedo: () => createPop() }); } catch (e) { console.error('[panel] pop.open', e); }
    }
    async function createPop() {
      if (typeof opts.onCreatePop === 'function') return opts.onCreatePop(task);
      if (!TR.pop?.create || busy.pop) return;
      api.setBusy('pop', true, 'Criando POP');
      try {
        const res = await TR.pop.create(task, { loader: true });
        task = (await TR.data.tasks.get(task.id)) || task; highlightNow('pop'); afterSave({}, task);
        if (res?.note) toast(res.note, { kind: 'info', ms: 6000 });
      }
      catch (e) { if (e?.code !== 'cancelled') toast(TR.pop?.friendly ? TR.pop.friendly(e) : errText(e, 'Não consegui criar o POP agora. Tente de novo.'), { kind: 'err' }); }
      finally { api.setBusy('pop', false); }
    }
    async function createVideo() {
      if (typeof opts.onCreateVideo === 'function') return opts.onCreateVideo(task);
      if (!TR.video?.create || busy.video || task?.status !== 'ready') return;
      const ok = TR.video.confirmCost ? await TR.video.confirmCost() : true;
      if (!ok) return;
      api.setBusy('video', true, 'Criando o tutorial');
      try {
        const res = await TR.video.create(task, { loader: true });
        task = (await TR.data.tasks.get(task.id)) || task; highlightNow('video'); afterSave({}, task);
        if (res?.note) toast(res.note, { kind: 'info', ms: 6000 });
      }
      catch (e) { if (e?.code !== 'cancelled') toast(errText(e, 'Não consegui criar o tutorial agora. Tente de novo.'), { kind: 'err' }); }
      finally { api.setBusy('video', false); }
    }
    async function changeExec(selM, selE, ex, rec) {
      if (!ex || !task?.id) return;
      const model = selM.value, effort = selE.value;
      if (model === ex.model && effort === ex.effort) return;
      const M = models(), E = efforts();
      const lower = rankOf(M, model) < rankOf(M, rec.model) || rankOf(E, effort) < rankOf(E, rec.effort);
      const back = () => { selM.value = ex.model; selE.value = ex.effort; };
      if (lower && TR.ui?.confirm) {
        const ok = await TR.ui.confirm({
          title: 'Diminuir o modelo de execução?',
          text: `A IA escolheu ${label(M, rec.model)} · esforço ${label(E, rec.effort).toLowerCase()} para esta tarefa rodar com confiança.\nCom menos do que isso, a tarefa pode falhar quando o site mudar um pouco.${task.status === 'ready' ? ' A mudança cria uma versão nova da tarefa.' : ''} Quer diminuir mesmo assim?`,
          ok: 'Diminuir mesmo assim', cancel: 'Manter o da IA', danger: true,
        });
        if (!ok) { back(); return; }
      }
      const confirmed = lower && !!TR.ui?.confirm;
      const patch = { exec: { ...ex, model, effort, recommended: ex.recommended || { model: rec.model, effort: rec.effort }, changedAt: Date.now() } };
      api.setBusy('exec', true);
      try {
        const saved = await saveTask(task, patch, `mudou o modelo de execução para ${label(M, model)} · ${label(E, effort).toLowerCase()}`, { confirmed });
        if (saved) afterSave(patch, saved); else back();
      } catch (e) { console.error('[panel] exec', e); back(); toast(errText(e, 'Não consegui salvar a mudança. Tente de novo.'), { kind: 'err' }); }
      finally { api.setBusy('exec', false); }
    }
    function highlightNow(section, ms = 9000) {
      clearTimeout(hi.get(section));
      hi.set(section, setTimeout(() => { hi.delete(section); paint(); }, ms));
      paint();
    }

    const api = {
      el: root,
      get task() { return task; },
      update(t) { task = t || task; paint(); },
      highlight(section, o = {}) { highlightNow(section, o.ms || 9000); },
      setBusy(section, on, text = '') { if (!(section in busy)) return; busy[section] = on ? (text || 'Um momento…') : ''; paint(); },
      setCompact(on) { compact = !!on; paint(); },
      get compact() { return compact; },
      destroy() { destroyed = true; for (const t of hi.values()) clearTimeout(t); hi.clear(); root.remove(); },
    };
    // a Viewer learned on a refused write: switch the panel to view-only at once
    const offRo = TR.bus?.on ? TR.bus.on('store:readonly', () => { if (!destroyed) paint(); }) : null;
    const offAi = TR.bus?.on ? TR.bus.on('ai:blocked', () => { if (!destroyed) paint(); }) : null;
    const destroy0 = api.destroy;
    api.destroy = () => { try { offRo?.(); offAi?.(); } catch { /* ignore */ } destroy0(); };
    paint();
    return api;
  }

  /** "{{cnpj}} {{data}}.pdf" → "{cnpj} {data}.pdf" (what the person sees and edits). */
  function friendlyPattern(p) { return String(p || '').replace(/\{\{\s*([^}]+?)\s*\}\}/g, '{$1}'); }

  TR.panel = { render, saveTask, friendlyPattern, dest, destBase, EXEC_NOTE: EXEC_NOTE_B + EXEC_NOTE, EXEC_WAIT };
})();
