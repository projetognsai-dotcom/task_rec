/* Task REC core — namespace, utilities, Claude calls. Owner: lead. See docs/CONTRACTS.md §3. */
(() => {
  const TR = (window.TR = window.TR || {});
  TR.version = '1.0.0';

  /* ---- capabilities ---- */
  const useCache = new Map();
  TR.use = (name) => {
    if (!useCache.has(name)) {
      const c = window.claude;
      const p = c && typeof c.use === 'function'
        ? Promise.resolve().then(() => c.use(name)).catch(() => null)
        : Promise.resolve(null);
      useCache.set(name, p);
    }
    return useCache.get(name);
  };

  /* ---- escaping and DOM ---- */
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  TR.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  class Raw { constructor(s) { this.s = String(s); } toString() { return this.s; } }
  TR.raw = (s) => new Raw(s);
  const val = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(val).join('') : v == null || v === false ? '' : TR.esc(v));
  /** Tagged template: TR.html`<b>${userText}</b>` escapes values; TR.raw(trustedMarkup) passes through. */
  TR.html = (strings, ...vals) => TR.raw(strings.reduce((a, s, i) => a + s + (i < vals.length ? val(vals[i]) : ''), ''));
  TR.el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v instanceof Raw ? v.s : TR.esc(v);
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
    return e;
  };
  TR.$ = (sel, root = document) => root.querySelector(sel);
  TR.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ---- misc ---- */
  TR.now = () => Date.now();
  TR.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  TR.uid = (prefix = 'x') => {
    const a = new Uint8Array(8); crypto.getRandomValues(a);
    return prefix + Date.now().toString(36) + Array.from(a, (b) => (b % 36).toString(36)).join('');
  };
  TR.debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  TR.slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  /** Loads a script once. {integrity:'sha512-…', crossOrigin:'anonymous'} pins a CDN file: the browser refuses it when
   *  its bytes changed. A failed load is forgotten, so a later call can try again. */
  TR.loadScript = (() => {
    const loaded = new Map();
    return (url, { integrity, crossOrigin } = {}) => {
      if (!loaded.has(url)) loaded.set(url, new Promise((res, rej) => {
        const s = document.createElement('script');
        if (integrity) { s.integrity = integrity; s.crossOrigin = crossOrigin || 'anonymous'; s.referrerPolicy = 'no-referrer'; }
        else if (crossOrigin) s.crossOrigin = crossOrigin;
        s.src = url; s.onload = res;
        s.onerror = () => { loaded.delete(url); s.remove(); rej(new Error('load ' + url)); };
        document.head.append(s);
      }));
      return loaded.get(url);
    };
  })();

  /* ---- formatting (pt-BR, local time) ---- */
  const dtf = (o) => new Intl.DateTimeFormat('pt-BR', o);
  TR.fmt = {
    date: (ts) => (ts ? dtf({ day: '2-digit', month: '2-digit', year: 'numeric' }).format(ts) : ''),
    time: (ts) => (ts ? dtf({ hour: '2-digit', minute: '2-digit' }).format(ts) : ''),
    dateTime: (ts) => (ts ? dtf({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(ts) : ''),
    rel: (ts) => {
      if (!ts) return '';
      const s = Math.round((Date.now() - ts) / 1000);
      if (s < 60) return 'agora mesmo';
      const m = Math.round(s / 60); if (m < 60) return m === 1 ? 'há 1 minuto' : `há ${m} minutos`;
      const h = Math.round(m / 60); if (h < 24) return h === 1 ? 'há 1 hora' : `há ${h} horas`;
      const d = Math.round(h / 24); if (d < 30) return d === 1 ? 'ontem' : `há ${d} dias`;
      const mo = Math.round(d / 30); if (mo < 12) return mo === 1 ? 'há 1 mês' : `há ${mo} meses`;
      const y = Math.round(mo / 12); return y === 1 ? 'há 1 ano' : `há ${y} anos`;
    },
    bytes: (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1).replace('.', ',')} MB`),
    today: () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; },
  };

  /* ---- title rule: first letter upper, rest lower, acronyms kept (SPEC §0.6) ---- */
  const ACR = ['IPTU', 'ITBI', 'ISS', 'ISSQN', 'ICMS', 'IPI', 'IR', 'IRPF', 'IRPJ', 'CSLL', 'PIS', 'COFINS', 'INSS', 'FGTS', 'GPS',
    'DAS', 'DARF', 'DAE', 'DAM', 'GNRE', 'NF', 'NFE', 'NF-E', 'NFS-E', 'NFSE', 'NFC-E', 'CT-E', 'MDF-E', 'CNPJ', 'CPF', 'CND', 'CPEN', 'CRF', 'CEI', 'CNO', 'CAEPF',
    'MEI', 'SPED', 'ECD', 'ECF', 'EFD', 'DCTF', 'DCTFWEB', 'DIRF', 'RAIS', 'CAGED', 'PGDAS', 'PGDAS-D', 'DEFIS', 'DIFAL', 'ST', 'SEFAZ', 'RFB', 'PGFN', 'SRF',
    'ERP', 'PDF', 'XML', 'CSV', 'XLSX', 'TI', 'RH', 'DP', 'CEP', 'UF', 'CNAE', 'NIRE', 'JUCESP', 'JUCEES', 'OAB', 'CRC', 'CRM', 'PJ', 'PF', 'LTDA', 'SA', 'ME', 'EPP',
    'PIX', 'TED', 'DOC', 'GRU', 'GRRF', 'FAP', 'RAT', 'SST', 'ASO', 'PPP', 'LTCAT', 'CAT', 'DIPJ', 'DMED', 'DIMOB', 'REINF', 'ESOCIAL'];
  const SPECIAL = { NFE: 'NF-e', 'NF-E': 'NF-e', 'NFS-E': 'NFS-e', NFSE: 'NFS-e', 'NFC-E': 'NFC-e', 'CT-E': 'CT-e', 'MDF-E': 'MDF-e',
    DCTFWEB: 'DCTFWeb', ESOCIAL: 'eSocial', REINF: 'EFD-Reinf', 'GOV.BR': 'gov.br', PGDAS: 'PGDAS', 'PGDAS-D': 'PGDAS-D' };
  const ACRSET = new Set(ACR);
  TR.titleCase = (input) => {
    const s = String(input || '').replace(/\s+/g, ' ').trim().replace(/[.]+$/, '');
    if (!s) return '';
    let first = true;
    const letters = s.replace(/[^A-Za-zÀ-ÿ]/g, '');
    const shouting = letters.length > 6 && letters.replace(/[^A-ZÀ-Þ]/g, '').length / letters.length > 0.6;
    const STOP = new Set(['DO', 'DA', 'DE', 'DOS', 'DAS_', 'EM', 'NO', 'NA', 'NOS', 'NAS', 'OS', 'AS', 'UM', 'UMA', 'PARA', 'COM', 'POR', 'AO', 'E', 'O', 'A']);
    return s.split(' ').map((w) => {
      const core = w.replace(/^[("'“]+|[)"'”,:;!?]+$/g, '');
      const up = core.toUpperCase();
      const lead = w.slice(0, w.indexOf(core)); const tail = w.slice(w.indexOf(core) + core.length);
      let out;
      if (SPECIAL[up]) out = SPECIAL[up];
      else if (ACRSET.has(up)) out = up;
      else if (!shouting && !STOP.has(up) && core.length >= 2 && core.length <= 5 && core === up && /[A-Z]/.test(core) && !/[aeiou]{2}/i.test(core) && /^[A-Z0-9-]+$/.test(core)) out = core; // typed as acronym
      else out = core.toLowerCase();
      if (first && out) { if (out === out.toLowerCase()) out = out.charAt(0).toUpperCase() + out.slice(1); first = false; }
      return lead + out + tail;
    }).join(' ');
  };

  /* ---- event bus ---- */
  const subs = new Map();
  TR.bus = {
    on(evt, fn) { if (!subs.has(evt)) subs.set(evt, new Set()); subs.get(evt).add(fn); return () => subs.get(evt)?.delete(fn); },
    emit(evt, data) { for (const fn of subs.get(evt) || []) { try { fn(data); } catch (e) { console.error('[bus]', evt, e); } } },
  };

  /* ---- preset baked in by the packaging skill ---- */
  try { TR.preset = JSON.parse(document.getElementById('taskrec-preset')?.textContent || '{}') || {}; } catch { TR.preset = {}; }

  /* ---- models ---- */
  TR.models = [
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', tier: 'quick', rank: 1 },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', tier: 'default', rank: 2 },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', tier: 'complex', rank: 3 },
  ];
  TR.efforts = [
    { id: 'low', label: 'Baixo', rank: 1 },
    { id: 'medium', label: 'Médio', rank: 2 },
    { id: 'high', label: 'Alto', rank: 3 },
  ];
  TR.RECORD_MODEL = Object.freeze({ model: 'claude-opus-5-5', effort: 'medium', modelTier: 'complex' });
  TR.modelLabel = (id) => TR.models.find((m) => m.id === id)?.label || id || '';
  TR.effortLabel = (id) => TR.efforts.find((e) => e.id === id)?.label || id || '';
  TR.tierOf = (id) => TR.models.find((m) => m.id === id)?.tier || 'default';

  /* ---- Claude calls ---- */
  const ERR = {
    not_granted: 'O Claude não foi liberado nesta janela do Task REC. Para liberar, feche e abra o Task REC de novo e, quando ele perguntar, escolha "Permitir". Se a pergunta não aparecer, fale com o administrador.',
    sampling_disabled: 'O Claude não está disponível para esta conta agora.',
    not_declared: 'O Claude não está ligado nesta cópia do Task REC. Fale com o administrador.',
    capability_disabled: 'O Claude não está disponível nesta janela do Task REC. Feche e abra o Task REC de novo; se continuar, fale com o administrador.',
    capability_removed: 'O Claude não está disponível nesta janela do Task REC. Feche e abra o Task REC de novo; se continuar, fale com o administrador.',
    rate_limited: 'O Claude pediu uma pausa (limite de uso). Espere alguns minutos e tente de novo.',
    session_expired: 'Sua sessão do Claude expirou. Entre de novo no Claude e tente outra vez.',
    refused: 'O Claude não quis responder a esse pedido. Tente explicar de outro jeito.',
    invalid_json: 'A resposta veio num formato inesperado. Tente de novo.',
    upstream_error: 'A conexão com o Claude falhou agora. Tente de novo em instantes.',
    unavailable: 'O Claude não está disponível aqui. Abra o Task REC pelo aplicativo instalado.',
    cancelled: 'Parado.',
    prompt_too_large: 'Havia informação demais para mandar de uma vez. Vou precisar resumir.',
    image_rejected: 'Uma das imagens não pôde ser enviada.',
  };
  const RECORD_KINDS = /^(chat|objective|discover|steps|script|template|pop|video|vault|title|desc|access|template)/;
  // Permanent for the view (sample contract): never ask again, hide/disable the AI controls instead.
  const BLOCKING = new Set(['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed']);
  const block = (e) => {
    const code = e && e.code;
    if (BLOCKING.has(code) && !TR.ai.blocked) { TR.ai.blocked = code; TR.bus?.emit('ai:blocked', { code }); }
    return e;
  };
  TR.ai = {
    /** null, or the code that switched Claude off for the rest of this view (bus 'ai:blocked' {code}). */
    blocked: null,
    errorText: (code) => ERR[code] || ERR.upstream_error,
    async available() {
      if (TR.ai.blocked) return false;
      if (typeof window.__TR_SAMPLE_MOCK__ === 'function') return true;
      return !!(await TR.use('sample'));
    },
    /**
     * @param {{kind:string,input:string|Array,json?:boolean,images?:Blob[],model?:string,effort?:string,
     *  modelTier?:string,onText?:Function,signal?:AbortSignal,tools?:Array}} o
     */
    async ask(o) {
      if (!o || !o.kind) throw { code: 'invalid_request', message: 'kind required' };
      if (TR.ai.blocked) throw { code: TR.ai.blocked, message: 'Claude was switched off for this view' };
      const marker = `[[taskrec:${o.kind}]]\n`;
      let input = o.input;
      if (typeof input === 'string') input = marker + input;
      else if (Array.isArray(input) && input.length) input = [{ ...input[0], content: marker + input[0].content }, ...input.slice(1)];
      else throw { code: 'invalid_request', message: 'input required' };
      const defaults = RECORD_KINDS.test(o.kind) && !o.model ? TR.RECORD_MODEL : {};
      const opts = {};
      const model = o.model || defaults.model;
      if (model) { opts.model = model; opts.modelTier = o.modelTier || TR.tierOf(model); }
      else if (o.modelTier) opts.modelTier = o.modelTier;
      const effort = o.effort || defaults.effort; if (effort) opts.effort = effort;
      if (o.onText) opts.onText = o.onText;
      if (o.signal) opts.signal = o.signal;
      if (o.images && o.images.length) opts.images = o.images;
      if (o.tools && o.tools.length) opts.tools = o.tools; else opts.cache = false;
      const mock = window.__TR_SAMPLE_MOCK__;
      if (typeof mock === 'function') {
        let r;
        try { r = await mock(input, { ...opts, kind: o.kind, json: !!o.json }); } catch (e) { throw block(e); }
        if (o.json) return typeof r === 'string' ? JSON.parse(r) : (r && r.text !== undefined ? JSON.parse(r.text) : r);
        if (o.onText) o.onText({ text: typeof r === 'string' ? r : r.text, delta: typeof r === 'string' ? r : r.text });
        return typeof r === 'string' ? { text: r, truncated: false } : r;
      }
      const sample = await TR.use('sample');
      if (!sample) throw { code: 'unavailable', message: 'sample capability unavailable' };
      try {
        if (o.json) return await sample.json(input, opts);
        return await sample(input, opts);
      } catch (e) { throw block(e); }
    },
  };

  /* ---- tiny debug helper ---- */
  TR.debug = (...a) => { if (localStorage?.getItem?.('taskrec.debug')) console.log('[TR]', ...a); };
})();
