/* Task REC — TR.store: one API over the artifact `db` capability or a local fallback
 * (localStorage for documents, IndexedDB for blobs), plus assets. Owner: data node.
 * See docs/CONTRACTS.md §5 and docs/reports/data.md.
 *
 * TR.store.ready → Promise<mode> ; TR.store.mode 'db'|'local'
 * get(path) → obj|null ; set(path, obj) ; update(path, patch) (nested objects merge, arrays replace;
 *   the document must exist) ; del(path)
 * list(collPath, {where:[[f,op,v]], orderBy:[f,dir], limit}) → [{id, ...data}]
 * watch(path, cb, query?, {onStatus}?) → unsubscribe — doc or collection by segment parity.
 *   cb(data, info): data = obj|null (doc) or [{id,...}] (collection); info = {fromCache, status}.
 *   One platform subscription per path+query, shared by every watcher. Loading is time-limited:
 *   after 10 s without a confirmed snapshot the status becomes 'slow' (onStatus + bus 'store:status').
 * modify(path, fn, {lease}) → read-modify-write in the per-document write queue (fn(cur) → next |
 *   undefined to skip | null to delete). lease:true also takes a short db lease (acquire).
 * uploadAsset(blob, name) → {id, url} ; assetUrl(id) → url|Promise<url> ; assetBlob(id) → Blob ;
 *   deleteAsset(id). Ids: platform ids, 'b64:<id>' (types the platform does not accept, stored
 *   wrapped as text), 'dbb:<id>' (db mode without the assets capability: base64 in shared db docs
 *   blobs/{id} + blobs/{id}/parts/{n}, so every computer of the team can open it) or 'local:<id>'
 *   (local mode only: IndexedDB on this computer).
 * readOnly (db mode): true when user.can('data.write') is false or a write was refused for lack of
 *   permission (Viewers). Writes then reject {code:'read_only'} at once; bus 'store:readonly'.
 * Errors are {code, message} like the db capability (code 'quota_exceeded', 'invalid_argument', …);
 * TR.store.errorText(e) → pt-BR sentence ; TR.store.userMessage(e) → the app's own message for its
 * own errors (field:*, rules), errorText for everything else (never the platform's English text).
 */
(() => {
  const TR = (window.TR = window.TR || {});
  const LS_PREFIX = 'taskrec.db/';
  const MAX_DOC_BYTES = 262144; // 256 KiB platform limit
  const LOAD_TIMEOUT = 10000;
  const SEG_RE = /^[A-Za-z0-9_\-.~:@+]+$/;
  const enc = new TextEncoder();

  const err = (code, message) => ({ code, message });
  const clone = (v) => (v == null ? v : typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const sizeOf = (o) => enc.encode(JSON.stringify(o)).length;
  const mergeDeep = (base, patch) => {
    const out = isObj(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(patch || {})) out[k] = isObj(v) && isObj(out[k]) ? mergeDeep(out[k], v) : clone(v);
    return out;
  };
  /** Validates the path grammar of the db capability (so local mode catches the same bugs). */
  function checkPath(path, kind) {
    if (typeof path !== 'string' || !path) throw new TypeError(`TR.store: ${kind || ''} path must be a non-empty string`);
    const segs = path.split('/');
    if (segs.length > 16 || enc.encode(path).length > 1000) throw new TypeError(`TR.store: path too long "${path}"`);
    for (const s of segs) {
      if (!s || s === '.' || s === '..' || !SEG_RE.test(s) || enc.encode(s).length > 200) throw new TypeError(`TR.store: invalid segment "${s}" in "${path}"`);
    }
    const even = segs.length % 2 === 0;
    if (kind === 'doc' && !even) throw new TypeError(`TR.store: "${path}" is not a document path (even segments)`);
    if (kind === 'coll' && even) throw new TypeError(`TR.store: "${path}" is not a collection path (odd segments)`);
    return even ? 'doc' : 'coll';
  }
  const parentOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const idOf = (p) => p.slice(p.lastIndexOf('/') + 1);
  /** Safe id segment from any text (used for composed ids like logs/{date}_{member}). */
  const safeSeg = (s) => String(s ?? '').replace(/[^A-Za-z0-9_\-.~:@+]/g, '_').replace(/^\.{1,2}$/, '_').slice(0, 180) || '_';

  /* ------------------------------------------------------------------ query matching (local) */
  const jeq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const cmp = (a, b) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    if (typeof a === 'boolean' && typeof b === 'boolean') return (a ? 1 : 0) - (b ? 1 : 0);
    return null;
  };
  function matchOne(d, [f, op, v]) {
    if (!Object.prototype.hasOwnProperty.call(d, f)) return false;
    const x = d[f];
    switch (op) {
      case '==': return jeq(x, v);
      case '!=': return !jeq(x, v);
      case 'in': return Array.isArray(v) && v.some((y) => jeq(x, y));
      case 'not-in': return Array.isArray(v) && !v.some((y) => jeq(x, y));
      case 'array-contains': return Array.isArray(x) && x.some((y) => jeq(y, v));
      case '<': case '<=': case '>': case '>=': {
        const c = cmp(x, v); if (c === null) return false;
        return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
      }
      default: throw err('invalid_argument', `operador desconhecido ${op}`);
    }
  }
  function applyQuery(rows /* [{id, data}] */, q = {}) {
    const where = q.where || [];
    if (where.length > 10) throw err('invalid_argument', 'no máximo 10 filtros');
    let out = rows.filter((r) => where.every((w) => matchOne(r.data, w)));
    out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (q.orderBy) {
      const [f, dir] = Array.isArray(q.orderBy) ? q.orderBy : [q.orderBy, 'asc'];
      const sign = dir === 'desc' ? -1 : 1;
      out.sort((a, b) => {
        const ha = f in a.data, hb = f in b.data;
        if (!ha && !hb) return 0; if (!ha) return 1; if (!hb) return -1;
        const c = cmp(a.data[f], b.data[f]); return c === null ? 0 : sign * c;
      });
    }
    if (q.limit != null) out = out.slice(0, Math.max(1, Math.min(1000, q.limit | 0)));
    return out;
  }

  /* ------------------------------------------------------------------ db backend */
  function dbBackend(db) {
    const build = (coll, q = {}) => {
      let r = db.collection(coll);
      for (const [f, op, v] of q.where || []) r = r.where(f, op, v);
      if (q.orderBy) { const [f, dir] = Array.isArray(q.orderBy) ? q.orderBy : [q.orderBy, 'asc']; r = r.orderBy(f, dir || 'asc'); }
      if (q.limit != null) r = r.limit(Math.max(1, Math.min(1000, q.limit | 0)));
      return r;
    };
    const rowsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...clone(d.data()) }));
    return {
      mode: 'db',
      async get(p) { const s = await db.doc(p).get(); return s.exists ? clone(s.data()) : null; },
      set: (p, o) => db.doc(p).set(o),
      update: (p, o) => db.doc(p).update(o),
      del: (p) => db.doc(p).delete(),
      async list(c, q) { return rowsOf(await build(c, q).get()); },
      subscribe(p, kind, q, next, error) {
        if (kind === 'doc') return db.doc(p).onSnapshot((s) => next(s.exists ? clone(s.data()) : null, s.metadata || {}), error);
        return build(p, q).onSnapshot((s) => next(rowsOf(s), s.metadata || {}), error);
      },
      async acquire(p, o) {
        const ref = db.doc(p);
        if (typeof ref.acquire !== 'function') return { acquired: true, unsupported: true };
        return ref.acquire(o);
      },
    };
  }

  /* ------------------------------------------------------------------ local backend */
  function localBackend() {
    const cache = new Map(); // path -> JSON string
    let ls = null;
    try { ls = window.localStorage; ls.getItem('x'); } catch { ls = null; }
    if (ls) {
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k && k.startsWith(LS_PREFIX)) cache.set(k.slice(LS_PREFIX.length), ls.getItem(k));
      }
    }
    const subs = new Set();
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const read = (p) => { const s = cache.get(p); return s == null ? null : JSON.parse(s); };
    const write = (p, obj) => {
      if (obj == null) {
        cache.delete(p);
        try { ls?.removeItem(LS_PREFIX + p); } catch { /* ignore */ }
      } else {
        const s = JSON.stringify(obj);
        try { ls?.setItem(LS_PREFIX + p, s); } catch (e) {
          throw err('quota_exceeded', 'O espaço para guardar dados neste computador acabou (' + (e && e.name) + ').');
        }
        cache.set(p, s);
      }
      notify(p);
    };
    const rowsIn = (c) => {
      const rows = [];
      for (const [p, s] of cache) if (parentOf(p) === c) rows.push({ id: idOf(p), data: JSON.parse(s) });
      return rows;
    };
    function evaluate(sub) {
      if (sub.kind === 'doc') return cache.get(sub.path) ?? null;
      return JSON.stringify(applyQuery(rowsIn(sub.path), sub.q).map((r) => ({ id: r.id, ...r.data })));
    }
    function deliver(sub, force) {
      if (sub.dead) return;
      let v;
      try { v = evaluate(sub); } catch (e) { sub.dead = true; subs.delete(sub); sub.error?.(e.code ? e : err('invalid_argument', String(e))); return; }
      if (!force && v === sub.last) return;
      sub.last = v;
      sub.next(v == null ? null : JSON.parse(v), { fromCache: false, hasPendingWrites: false });
    }
    let pending = false;
    function notify() {
      if (pending) return; pending = true;
      setTimeout(() => { pending = false; for (const s of [...subs]) deliver(s); }, 0);
    }
    window.addEventListener('storage', (ev) => {
      if (!ev.key) { cache.clear(); notify(); return; }
      if (!ev.key.startsWith(LS_PREFIX)) return;
      const p = ev.key.slice(LS_PREFIX.length);
      if (ev.newValue == null) cache.delete(p); else cache.set(p, ev.newValue);
      notify(p);
    });
    return {
      mode: 'local',
      async get(p) { await tick(); return read(p); },
      async set(p, o) { await tick(); write(p, JSON.parse(JSON.stringify(o))); },
      async update(p, o) {
        await tick();
        const cur = read(p);
        if (!cur) throw err('invalid_argument', `documento não existe: ${p}`);
        const next = mergeDeep(cur, o);
        if (sizeOf(next) > MAX_DOC_BYTES) throw err('invalid_argument', 'documento maior que 256 KiB');
        write(p, next);
      },
      async del(p) { await tick(); if (cache.has(p)) write(p, null); },
      async list(c, q) { await tick(); return applyQuery(rowsIn(c), q).map((r) => ({ id: r.id, ...r.data })); },
      subscribe(p, kind, q, next, error) {
        const sub = { path: p, kind, q, next, error, last: undefined, dead: false };
        subs.add(sub);
        setTimeout(() => deliver(sub, true), 0);
        return () => { sub.dead = true; subs.delete(sub); };
      },
      async acquire() { return { acquired: true, local: true }; },
      _wipe() { for (const p of [...cache.keys()]) write(p, null); },
    };
  }

  /* ------------------------------------------------------------------ IndexedDB blobs (local assets) */
  const idb = (() => {
    let dbp = null;
    const open = () => (dbp ||= new Promise((res, rej) => {
      if (!window.indexedDB) return rej(err('unavailable', 'IndexedDB indisponível'));
      const r = indexedDB.open('taskrec', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('blobs')) r.result.createObjectStore('blobs'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(err('unavailable', 'IndexedDB: ' + (r.error && r.error.message)));
    }));
    const tx = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('blobs', mode);
        const req = fn(t.objectStore('blobs'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(err(t.error && t.error.name === 'QuotaExceededError' ? 'quota_exceeded' : 'unavailable', 'IndexedDB: ' + (t.error && t.error.message)));
      });
    };
    return {
      put: (id, rec) => tx('readwrite', (s) => s.put(rec, id)),
      get: (id) => tx('readonly', (s) => s.get(id)),
      del: (id) => tx('readwrite', (s) => s.delete(id)),
    };
  })();

  /* ------------------------------------------------------------------ store */
  const store = (TR.store = TR.store || {});
  let backend = null;
  const tabId = TR.uid ? TR.uid('tab') : 'tab' + Math.random().toString(36).slice(2);
  store.tabId = tabId;
  store.mode = null;
  store.MAX_DOC_BYTES = MAX_DOC_BYTES;
  store.sizeOf = sizeOf;
  store.clone = clone;
  store.checkPath = checkPath;
  store.safeSeg = safeSeg;
  store.mergeDeep = mergeDeep;

  const LIFECYCLE = ['not_granted', 'capability_disabled', 'capability_removed', 'transform_error'];
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(err('timeout', 'timeout')), ms))]);

  async function pickBackend() {
    let forceLocal = false;
    try { forceLocal = localStorage.getItem('taskrec.forceLocal') === '1'; } catch { /* ignore */ }
    if (!forceLocal) {
      const mock = window.__TR_DB_MOCK__;
      let db = mock && typeof mock.doc === 'function' ? mock : null;
      if (!db && TR.use) db = await TR.use('db');
      if (db && typeof db.doc === 'function') {
        // Probe once: a lifecycle code means this view cannot use db → local fallback.
        try {
          await withTimeout(db.doc('cfg/app').get(), LOAD_TIMEOUT);
        } catch (e) {
          const code = e && e.code;
          if (LIFECYCLE.includes(code) || code === 'revoked') {
            console.warn('[TR.store] db não pode ser usado aqui (' + code + '); usando dados locais.');
            return localBackend();
          }
          if (code === 'timeout') store.slowStart = true; // keep db; reads will tell
        }
        return dbBackend(db);
      }
    }
    return localBackend();
  }

  /* ---- read-only viewers: Viewers/Commenters never write shared docs (db default access) ---- */
  const READ_ONLY_TEXT = 'Você só tem acesso para ver o Task REC. Para criar, gravar ou mudar alguma coisa, peça ao administrador para compartilhar o Task REC com você com permissão para usar (e não só ver).';
  store.readOnly = false;
  store.READ_ONLY_TEXT = READ_ONLY_TEXT;
  function markReadOnly(why) {
    if (store.readOnly || store.mode !== 'db') return;
    store.readOnly = true;
    console.warn('[TR.store] só leitura neste acesso (' + why + ')');
    TR.bus?.emit('store:readonly', { readOnly: true, why });
  }
  /** user.can('data.write'): false → read-only; null/absent → not told, refused writes decide. */
  async function detectReadOnly() {
    try {
      const can = await withTimeout((async () => {
        const user = TR.use ? await TR.use('user') : null;
        return user && typeof user.can === 'function' ? user.can('data.write') : null;
      })(), 3000);
      if (can === false) markReadOnly('can');
    } catch { /* not told in time: refused writes decide */ }
  }
  const readOnlyErr = () => err('read_only', READ_ONLY_TEXT);
  // a refused write for lack of permission (the platform rejects Viewer writes as invalid_argument)
  const isRefusal = (e) => !!e && (e.code === 'permission_denied'
    || (e.code === 'invalid_argument' && /not allowed|permission|read.?only|this level/i.test(String(e.message || ''))));
  async function writeGuard(fn) {
    if (store.readOnly) throw readOnlyErr();
    try { return await fn(); } catch (e) {
      if (store.mode === 'db' && isRefusal(e)) { markReadOnly('refused'); throw readOnlyErr(); }
      throw e;
    }
  }

  store.ready = pickBackend().then(async (b) => {
    backend = b;
    store.mode = b.mode;
    if (b.mode === 'db') await detectReadOnly();
    TR.debug && TR.debug('store mode', b.mode, store.readOnly ? '(read-only)' : '');
    return b.mode;
  });
  const B = async () => { if (!backend) await store.ready; return backend; };

  /** Retry once after a short random delay when the platform says 'unavailable'. */
  async function retry(fn) {
    try { return await fn(); } catch (e) {
      if (e && (e.code === 'unavailable' || e.code === 'store_unavailable')) {
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
        return fn();
      }
      throw e;
    }
  }
  /* one write at a time per document */
  const queues = new Map();
  function enqueue(path, fn) {
    const prev = queues.get(path) || Promise.resolve();
    const p = prev.then(() => {}, () => {}).then(fn);
    queues.set(path, p);
    const clean = () => { if (queues.get(path) === p) queues.delete(path); };
    p.then(clean, clean);
    return p;
  }
  function checkBody(o) {
    if (!isObj(o)) throw err('invalid_argument', 'o documento precisa ser um objeto');
    const n = sizeOf(o);
    if (n > MAX_DOC_BYTES) throw err('invalid_argument', `documento grande demais (${Math.round(n / 1024)} KB; máximo 256 KB)`);
  }

  store.get = async (path) => { checkPath(path, 'doc'); const b = await B(); return retry(() => b.get(path)); };
  store.set = async (path, obj) => {
    checkPath(path, 'doc'); checkBody(obj);
    const b = await B();
    return writeGuard(() => enqueue(path, () => retry(() => b.set(path, obj))));
  };
  store.update = async (path, patch) => {
    checkPath(path, 'doc');
    if (!isObj(patch)) throw err('invalid_argument', 'patch precisa ser um objeto');
    const b = await B();
    return writeGuard(() => enqueue(path, () => retry(() => b.update(path, patch))));
  };
  store.del = async (path) => { checkPath(path, 'doc'); const b = await B(); return writeGuard(() => enqueue(path, () => retry(() => b.del(path)))); };
  store.list = async (collPath, q) => { checkPath(collPath, 'coll'); const b = await B(); return retry(() => b.list(collPath, q || {})); };

  /** Cooperative lease (db acquire). Waits up to ~6 s for a busy lease, then proceeds anyway. */
  async function lease(path) {
    const b = await B();
    for (let i = 0; i < 4; i++) {
      let r;
      try { r = await b.acquire(path, { holder: tabId, ttlMs: 15000 }); } catch { return; }
      if (!r || r.acquired) return;
      const wait = r.expiresAt ? Math.min(2000, Math.max(200, Date.parse(r.expiresAt) - Date.now())) : 1000;
      await new Promise((res) => setTimeout(res, wait));
    }
  }
  store.modify = async (path, fn, opts = {}) => {
    checkPath(path, 'doc');
    const b = await B();
    return enqueue(path, async () => {
      if (opts.lease) await lease(path);
      const cur = await retry(() => b.get(path));
      const next = await fn(cur == null ? null : cur);
      if (next === undefined) return cur;
      if (next === null) { await writeGuard(() => retry(() => b.del(path))); return null; }
      checkBody(next);
      await writeGuard(() => retry(() => b.set(path, next)));
      return next;
    });
  };

  /* ---- watch: one platform subscription per path+query, shared ---- */
  const subs = new Map();
  store.status = () => Array.from(subs.values()).map((s) => ({ path: s.path, status: s.status, listeners: s.listeners.size }));
  function setStatus(s, status, error) {
    if (s.status === status && !error) return;
    s.status = status; s.error = error || null;
    for (const l of s.listeners) { try { l.onStatus?.({ status, error: s.error }); } catch (e) { console.error(e); } }
    TR.bus?.emit('store:status', { path: s.path, status, error: s.error });
  }
  function openSub(s) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { if (!s.confirmed && !s.closed) setStatus(s, 'slow'); }, LOAD_TIMEOUT);
    B().then((b) => {
      if (s.closed) return;
      try {
        s.unsub = b.subscribe(s.path, s.kind, s.q, (data, meta) => {
          if (s.closed) return;
          const json = JSON.stringify(data);
          const fromCache = !!(meta && meta.fromCache);
          if (!fromCache) { s.confirmed = true; s.retries = 0; clearTimeout(s.timer); if (s.status !== 'ok') setStatus(s, 'ok'); }
          if (s.has && json === s.json) return; // same data again (e.g. a lease touched the doc)
          s.has = true; s.json = json;
          for (const l of s.listeners) emitTo(l, s, fromCache);
        }, (e) => {
          if (s.closed) return;
          clearTimeout(s.timer);
          const code = (e && e.code) || 'unavailable';
          setStatus(s, 'error', { code, message: e && e.message });
          if (code === 'unavailable' && s.retries < 6) {
            // the host stopped answering: a fresh onSnapshot is the only recovery
            const wait = [3000, 8000, 15000, 30000, 60000, 60000][s.retries++];
            s.retryTimer = setTimeout(() => { if (!s.closed) { s.confirmed = false; openSub(s); } }, wait);
          }
        });
      } catch (e) {
        setStatus(s, 'error', { code: e.code || 'invalid_argument', message: e.message || String(e) });
      }
    });
  }
  function emitTo(l, s, fromCache) {
    try { l.cb(JSON.parse(s.json), { fromCache: !!fromCache, status: s.status }); } catch (e) { console.error('[TR.store.watch]', s.path, e); }
  }
  store.watch = (path, cb, query, opts = {}) => {
    const kind = checkPath(path, null);
    const q = kind === 'coll' ? (query || {}) : null;
    const key = path + '|' + (q ? JSON.stringify(q) : '');
    let s = subs.get(key);
    if (!s) {
      s = { key, path, kind, q, listeners: new Set(), status: 'loading', confirmed: false, has: false, json: null, retries: 0, closed: false, unsub: null, timer: null };
      subs.set(key, s);
      openSub(s);
    }
    const l = { cb, onStatus: opts.onStatus };
    s.listeners.add(l);
    if (opts.onStatus) setTimeout(() => { if (s.listeners.has(l)) l.onStatus({ status: s.status, error: s.error || null }); }, 0);
    if (s.has) setTimeout(() => { if (s.listeners.has(l)) emitTo(l, s, !s.confirmed); }, 0);
    return () => {
      if (!s.listeners.delete(l)) return;
      if (!s.listeners.size) {
        s.closed = true; clearTimeout(s.timer); clearTimeout(s.retryTimer);
        try { s.unsub && s.unsub(); } catch { /* ignore */ }
        subs.delete(key);
      }
    };
  };

  /* ------------------------------------------------------------------ assets */
  const ACCEPTED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'video/mp4', 'video/webm', 'application/pdf',
    'font/woff2', 'font/woff', 'font/ttf', 'font/otf', 'text/csv', 'text/markdown', 'application/json', 'text/plain', 'text/css', 'text/javascript']);
  const TEXT = new Set(['text/csv', 'text/markdown', 'application/json', 'text/plain', 'text/css', 'text/javascript']);
  const EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', mp4: 'video/mp4',
    webm: 'video/webm', pdf: 'application/pdf', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', csv: 'text/csv', md: 'text/markdown',
    json: 'application/json', txt: 'text/plain', css: 'text/css', js: 'text/javascript', html: 'text/html', htm: 'text/html',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', zip: 'application/zip' };
  const WRAP_HEAD = 'TASKREC-B64 v1 ';
  const blobCache = new Map(); // id -> Blob (recent, this session)
  const urlCache = new Map(); // id -> url
  const remember = (id, blob) => {
    blobCache.set(id, blob);
    if (blobCache.size > 60) blobCache.delete(blobCache.keys().next().value);
  };
  function typeOf(blob, name) {
    const ext = String(name || '').split('.').pop().toLowerCase();
    const t = String(blob.type || '').split(';')[0].trim().toLowerCase();
    if (t && t !== 'application/octet-stream') {
      if (t === 'application/javascript') return 'text/javascript';
      if (t === 'application/vnd.ms-excel' && ext === 'csv') return 'text/csv';
      return t;
    }
    return EXT[ext] || 'application/octet-stream';
  }
  const b64encode = async (blob) => {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const b64decode = (s, type) => {
    const bin = atob(s); const a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return new Blob([a], { type });
  };
  async function isUtf8(blob) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer()); return true; } catch { return false; }
  }
  async function assetsCap() {
    const mock = window.__TR_ASSETS_MOCK__;
    if (mock && typeof mock.upload === 'function') return mock;
    if (store.mode === 'local' && !mock) return null; // local mode keeps blobs on this computer
    return TR.use ? TR.use('assets') : null;
  }
  /* db-backed blobs ('dbb:'): db mode without the assets capability (a Contributor where assets
   * {upload:'interact'} is not switched on). Base64 in shared docs, so the whole team can open them;
   * the head doc is written last, so a reader never sees half a file. */
  const DBB = 'dbb:';
  const DBB_CHUNK = 180 * 1024; // base64 characters per doc (well under 256 KiB with the metadata)
  const DBB_MAX_MB = 8;
  async function uploadDb(blob, name, type) {
    if (blob.size > DBB_MAX_MB * 1048576) throw Object.assign(err('too_large', `arquivo maior que ${DBB_MAX_MB} MB`), { maxMb: DBB_MAX_MB });
    const key = TR.uid ? TR.uid('a') : 'a' + Date.now().toString(36);
    const data = await b64encode(blob);
    const parts = Math.max(1, Math.ceil(data.length / DBB_CHUNK));
    for (let i = 1; i < parts; i++) await store.set(`blobs/${key}/parts/${i}`, { i, data: data.slice(i * DBB_CHUNK, (i + 1) * DBB_CHUNK) });
    await store.set('blobs/' + key, { name: String(name || '').slice(0, 200), type, size: blob.size, parts, data: data.slice(0, DBB_CHUNK), at: Date.now() });
    const id = DBB + key;
    const url = URL.createObjectURL(blob);
    urlCache.set(id, url); remember(id, blob);
    return { id, url };
  }
  const dbbKey = (id) => { const k = id.slice(DBB.length); if (!SEG_RE.test(k) || k.length > 120) throw err('not_found', 'arquivo não encontrado'); return k; };
  async function readDb(id) {
    const key = dbbKey(id);
    const head = await store.get('blobs/' + key);
    if (!head) throw err('not_found', 'arquivo não encontrado');
    let data = String(head.data || '');
    for (let i = 1; i < (head.parts || 1); i++) {
      const p = await store.get(`blobs/${key}/parts/${i}`);
      if (!p) throw err('not_found', 'parte do arquivo não encontrada');
      data += String(p.data || '');
    }
    return b64decode(data, head.type || 'application/octet-stream');
  }
  /** Where files go when the assets capability is not there: shared db docs (db mode) or this computer. */
  const uploadFallback = (blob, name, type) => (store.mode === 'db' ? uploadDb(blob, name, type) : uploadLocal(blob, name, type));
  async function uploadLocal(blob, name, type) {
    const id = 'local:' + (TR.uid ? TR.uid('b') : Date.now().toString(36));
    await idb.put(id, { blob, name: name || '', type, at: Date.now() });
    const url = URL.createObjectURL(blob);
    urlCache.set(id, url); remember(id, blob);
    return { id, url };
  }
  /** Upload a Blob/File. Returns {id, url}. Types the platform does not take (xlsx, docx…) are
   *  wrapped as base64 text ('b64:' ids) and unwrapped by assetBlob/assetUrl. */
  store.uploadAsset = async (blob, name) => {
    if (!(blob instanceof Blob) || !blob.size) throw err('invalid_request', 'arquivo vazio');
    await store.ready;
    if (store.readOnly) throw readOnlyErr();
    const type = typeOf(blob, name);
    const assets = await assetsCap();
    if (!assets) return uploadFallback(blob, name, type);
    let up = blob, upType = type, wrapped = false;
    if (!ACCEPTED.has(type) || (TEXT.has(type) && !(await isUtf8(blob)))) {
      const text = WRAP_HEAD + type + ' ' + encodeURIComponent(name || 'arquivo') + '\n' + (await b64encode(blob));
      up = new Blob([text], { type: 'text/plain' }); upType = 'text/plain'; wrapped = true;
    }
    let r;
    try {
      r = await retry(() => assets.upload(up, { type: upType }));
    } catch (e) {
      const code = e && e.code;
      if (LIFECYCLE.includes(code)) return uploadFallback(blob, name, type);
      throw e;
    }
    const id = (wrapped ? 'b64:' : '') + r.id;
    remember(id, blob);
    if (wrapped) { const url = URL.createObjectURL(blob); urlCache.set(id, url); return { id, url }; }
    if (r.url) urlCache.set(id, r.url);
    return { id, url: r.url || '/_blob/' + r.id };
  };
  const rawUrl = (pid) => {
    if (urlCache.has(pid)) return urlCache.get(pid);
    if (/^https?:$/.test(location.protocol)) return '/_blob/' + pid;
    return null;
  };
  async function rawUrlAsync(pid) {
    const u = rawUrl(pid);
    if (u) return u;
    const assets = await assetsCap();
    if (assets && typeof assets.list === 'function') {
      try {
        const r = await assets.list();
        for (const a of r.assets || []) if (a && a.id && a.url && !urlCache.has(a.id)) urlCache.set(a.id, a.url);
      } catch { /* ignore */ }
    }
    return urlCache.get(pid) || '/_blob/' + pid;
  }
  /** Display URL: a string for platform assets on the platform, otherwise a Promise<string>. */
  store.assetUrl = (id) => {
    if (!id) return '';
    if (urlCache.has(id)) return urlCache.get(id);
    if (id.startsWith('local:') || id.startsWith('b64:') || id.startsWith(DBB)) {
      return store.assetBlob(id).then((b) => { const u = URL.createObjectURL(b); urlCache.set(id, u); return u; });
    }
    return rawUrl(id) || rawUrlAsync(id);
  };
  store.assetBlob = async (id) => {
    if (!id) throw err('invalid_request', 'sem id');
    if (blobCache.has(id)) return blobCache.get(id);
    let blob;
    if (id.startsWith('local:')) {
      const rec = await idb.get(id);
      if (!rec) throw err('not_found', 'arquivo não encontrado neste computador');
      blob = rec.blob;
    } else if (id.startsWith(DBB)) {
      blob = await readDb(id);
    } else {
      const wrapped = id.startsWith('b64:');
      const pid = wrapped ? id.slice(4) : id;
      const res = await fetch(await rawUrlAsync(pid));
      if (!res.ok) throw err('not_found', 'arquivo não encontrado (' + res.status + ')');
      if (wrapped) {
        const text = await res.text();
        const nl = text.indexOf('\n');
        const head = text.slice(0, nl);
        if (!head.startsWith(WRAP_HEAD)) throw err('invalid_request', 'formato inesperado');
        const type = head.slice(WRAP_HEAD.length).split(' ')[0];
        blob = b64decode(text.slice(nl + 1).trim(), type);
      } else blob = await res.blob();
    }
    remember(id, blob);
    return blob;
  };
  /** Deletes an asset for good — only on a deliberate user action (contract of `assets`). */
  store.deleteAsset = async (id) => {
    if (!id) return false;
    blobCache.delete(id);
    const u = urlCache.get(id); if (u && u.startsWith('blob:')) URL.revokeObjectURL(u); urlCache.delete(id);
    if (id.startsWith('local:')) { await idb.del(id); return true; }
    if (id.startsWith(DBB)) {
      const key = dbbKey(id);
      const head = await store.get('blobs/' + key);
      if (!head) return false;
      for (let i = 1; i < (head.parts || 1); i++) await store.del(`blobs/${key}/parts/${i}`);
      await store.del('blobs/' + key);
      return true;
    }
    const assets = await assetsCap();
    if (!assets || typeof assets.delete !== 'function') return false;
    const r = await assets.delete(id.startsWith('b64:') ? id.slice(4) : id);
    return !!(r && r.deleted);
  };

  /* ------------------------------------------------------------------ errors in pt-BR */
  const ERR = {
    quota_exceeded: 'O espaço para guardar dados do Task REC acabou. Arquive ou apague coisas antigas e tente de novo.',
    invalid_argument: 'Não deu para salvar: a informação está grande demais ou num formato inesperado.',
    resource_exhausted: 'Muitas operações ao mesmo tempo. Espere alguns segundos e tente de novo.',
    unavailable: 'A conexão com os dados do Task REC falhou agora. Confira a internet e tente de novo em instantes.',
    revoked: 'O acesso aos dados do Task REC foi retirado nesta janela. Feche e abra o Task REC de novo.',
    not_granted: 'O Task REC não tem permissão para guardar dados aqui.',
    too_large: 'Esse arquivo é grande demais (o máximo é 20 MB).',
    unsupported_type: 'Esse tipo de arquivo não pode ser guardado.',
    quota_or_state: 'O espaço para arquivos do Task REC acabou.',
    rate_limited: 'Muitos envios seguidos. Espere um pouco e tente de novo.',
    not_found: 'Não encontramos esse arquivo.',
    timeout: 'Demorou demais para responder. Tente de novo em instantes.',
  };
  store.errorText = (e) => {
    const code = e && e.code;
    if (code === 'read_only' || (store.readOnly && (code === 'invalid_argument' || code === 'permission_denied' || code === 'not_granted'))) return READ_ONLY_TEXT;
    if (code === 'too_large' && e.maxMb) return `Esse arquivo é grande demais (o máximo é ${e.maxMb} MB).`;
    return ERR[code] || 'Algo deu errado ao guardar os dados. Tente de novo em instantes.';
  };
  // the app's own errors: their pt-BR message is meant for the person (field errors, team rules…)
  const APP_CODES = new Set(['already', 'locked', 'empty', 'inactive', 'forbidden', 'self', 'last_admin', 'auth', 'no_crypto', 'not_found']);
  /** Text for the person: the app's own message for its own errors, errorText for platform/storage
   *  errors (their message is technical English, e.g. "write not allowed at this level"). */
  store.userMessage = (e) => {
    const code = e && typeof e.code === 'string' ? e.code : '';
    if (e && e.message && (code.startsWith('field:') || APP_CODES.has(code))) return String(e.message);
    return store.errorText(e);
  };

  /** Test helper: forget the in-memory blob/URL caches (the next read goes to the storage again). */
  store._forgetCache = () => { urlCache.clear(); blobCache.clear(); };
  /** Test/support helper: wipe local-mode data on this computer (never touches db). */
  store._wipeLocal = async () => { const b = await B(); if (b.mode === 'local' && b._wipe) b._wipe(); };
})();
