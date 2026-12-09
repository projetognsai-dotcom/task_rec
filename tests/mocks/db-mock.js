/* Task REC — in-memory mock of the artifact `db` capability (runtime contract 0.2.101).
 * Owner: data node. See docs/CONTRACTS.md §5 and §10.
 *
 * Browser: load this file (e.g. page.addInitScript({ path })) and it installs
 *   window.__TR_DB_MOCK__ = createDbMock(window.__TR_DB_MOCK_OPTS__ || {})
 * unless one is already installed. TR.store uses window.__TR_DB_MOCK__ directly when present
 * (like core's __TR_SAMPLE_MOCK__), and a harness may also return it from claude.use('db').
 * Node: const { createDbMock } = require('./db-mock.js').
 *
 * Implements: doc/collection refs (path grammar → TypeError), get/set/update/delete, add,
 * where/orderBy/limit queries, onSnapshot for docs and queries (frozen snapshots, docChanges,
 * metadata), acquire leases, 256 KiB / 32-level body limit, 25 000-doc cap, 64 subscriptions.
 * Test hooks (not part of the platform API): __dump(), __load(obj), __reset(), __stats(),
 * __failNext(op, code), __setOffline(bool), __setLatency(ms).
 * Options: { latency: ms (default 0), maxDocs: 25000, maxSubs: 64, persistKey: string|null
 *   (persist to sessionStorage under that key so a reload keeps the data), pendingWrites: false
 *   (when true, listeners first get a hasPendingWrites:true snapshot, then the confirmed one),
 *   readOnly: false (a Viewer: every write rejects invalid_argument "write not allowed at this level",
 *   like the platform; __setReadOnly(bool) changes it) }
 */
(function (root) {
  'use strict';
  const SEG_RE = /^[A-Za-z0-9_\-.~:@+]+$/;
  const MAX_BYTES = 262144;
  const OPS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains'];

  const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const byteLen = (s) => (enc ? enc.encode(s).length : Buffer.byteLength(s, 'utf8'));
  const dbErr = (code, message) => ({ code, message });
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const deepFreeze = (o) => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      for (const k of Object.keys(o)) deepFreeze(o[k]);
    }
    return o;
  };
  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const depthOf = (v, d = 1) => {
    if (!v || typeof v !== 'object') return d - 1;
    let m = d;
    for (const k of Object.keys(v)) m = Math.max(m, depthOf(v[k], d + 1));
    return m;
  };
  const merge = (base, patch) => {
    const out = isPlainObject(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(patch)) {
      out[k] = isPlainObject(v) && isPlainObject(out[k]) ? merge(out[k], v) : clone(v);
    }
    return out;
  };

  function checkPath(path, kind) {
    if (typeof path !== 'string' || !path) throw new TypeError(`db: ${kind} path must be a non-empty string`);
    if (byteLen(path) > 1000) throw new TypeError('db: path longer than 1000 bytes');
    const segs = path.split('/');
    if (segs.length > 16) throw new TypeError('db: path has more than 16 segments');
    for (const s of segs) {
      if (!s) throw new TypeError(`db: empty segment in "${path}"`);
      if (s === '.' || s === '..') throw new TypeError(`db: segment "${s}" is not allowed`);
      if (!SEG_RE.test(s)) throw new TypeError(`db: segment "${s}" has characters outside letters, digits and _ - . ~ : @ +`);
      if (byteLen(s) > 200) throw new TypeError('db: segment longer than 200 bytes');
    }
    const even = segs.length % 2 === 0;
    if (kind === 'document' && !even) throw new TypeError(`db: document path needs an even number of segments, "${path}" has ${segs.length}`);
    if (kind === 'collection' && even) throw new TypeError(`db: collection path needs an odd number of segments, "${path}" has ${segs.length}`);
    return segs;
  }
  const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
  const idOf = (path) => path.slice(path.lastIndexOf('/') + 1);

  /* ---- comparison helpers (Firestore-like, simplified: same-type comparisons only) ---- */
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const cmp = (a, b) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    if (typeof a === 'boolean' && typeof b === 'boolean') return (a ? 1 : 0) - (b ? 1 : 0);
    return null;
  };
  function matches(data, [field, op, value]) {
    if (!Object.prototype.hasOwnProperty.call(data, field)) return false;
    const v = data[field];
    switch (op) {
      case '==': return eq(v, value);
      case '!=': return !eq(v, value);
      case 'in': return value.some((x) => eq(v, x));
      case 'not-in': return !value.some((x) => eq(v, x));
      case 'array-contains': return Array.isArray(v) && v.some((x) => eq(x, value));
      default: {
        const c = cmp(v, value);
        if (c === null) return false;
        return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
      }
    }
  }

  function createDbMock(opts = {}) {
    const o = { latency: 0, maxDocs: 25000, maxSubs: 64, persistKey: null, pendingWrites: false, readOnly: false, ...opts };
    /** path -> { data (frozen), version, snap (cached DocumentSnapshot) } */
    let docs = new Map();
    const leases = new Map(); // path -> {holder, expires}
    const listeners = new Set();
    const failQueue = []; // [{op, code}]
    let offline = false;
    let writes = 0;
    let reads = 0;

    const storage = (() => { try { return o.persistKey && root.sessionStorage ? root.sessionStorage : null; } catch { return null; } })();
    if (storage) {
      try {
        const saved = JSON.parse(storage.getItem(o.persistKey) || 'null');
        if (saved && typeof saved === 'object') for (const [p, d] of Object.entries(saved)) docs.set(p, { data: deepFreeze(d), version: 1 });
      } catch { /* ignore */ }
    }
    const persist = () => {
      if (!storage) return;
      try { storage.setItem(o.persistKey, JSON.stringify(dump())); } catch { /* ignore */ }
    };
    const dump = () => { const out = {}; for (const [p, d] of docs) out[p] = clone(d.data); return out; };

    const delay = () => new Promise((r) => setTimeout(r, o.latency || 0));
    const takeFail = (op) => {
      const i = failQueue.findIndex((f) => f.op === op || f.op === '*');
      if (i < 0) return null;
      return failQueue.splice(i, 1)[0];
    };
    async function gate(op) {
      await delay();
      const f = takeFail(op);
      if (f) throw dbErr(f.code, `mock: forced ${f.code} on ${op}`);
      if (offline) throw dbErr('unavailable', 'mock: offline');
      if (o.readOnly && (op === 'set' || op === 'update' || op === 'delete')) throw dbErr('invalid_argument', 'write not allowed at this level');
    }

    function makeSnap(path, entry, meta) {
      if (!entry) {
        return Object.freeze({ id: idOf(path), exists: false, data: () => undefined, metadata: Object.freeze({ fromCache: false, hasPendingWrites: false, ...meta }) });
      }
      if (!meta && entry.snap) return entry.snap;
      const data = entry.data;
      const snap = Object.freeze({ id: idOf(path), exists: true, data: () => data, metadata: Object.freeze({ fromCache: false, hasPendingWrites: false, ...meta }) });
      if (!meta) entry.snap = snap;
      return snap;
    }

    function validateBody(data) {
      if (!isPlainObject(data)) throw dbErr('invalid_argument', 'mock: document body must be a plain object');
      let json;
      try { json = JSON.stringify(data); } catch { throw dbErr('invalid_argument', 'mock: body is not JSON'); }
      if (byteLen(json) > MAX_BYTES) throw dbErr('invalid_argument', `mock: document over 256 KiB (${byteLen(json)} bytes)`);
      if (depthOf(data) > 32) throw dbErr('invalid_argument', 'mock: document deeper than 32 levels');
      return JSON.parse(json);
    }

    function write(path, data) {
      const cur = docs.get(path);
      if (!cur && data && docs.size >= o.maxDocs) throw dbErr('quota_exceeded', 'mock: documents in this artifact database are full (25000)');
      writes++;
      if (data === null) docs.delete(path);
      else docs.set(path, { data: deepFreeze(data), version: (cur ? cur.version : 0) + 1 });
      persist();
      notify(path);
    }

    /* ---- queries ---- */
    function runQuery(q) {
      if (q.filters.length > 10) throw dbErr('invalid_argument', 'mock: at most 10 filters');
      for (const [, op, v] of q.filters) {
        if (!OPS.includes(op)) throw dbErr('invalid_argument', `mock: unknown operator ${op}`);
        if ((op === 'in' || op === 'not-in') && (!Array.isArray(v) || v.length > 30)) throw dbErr('invalid_argument', `mock: ${op} needs an array of at most 30 values`);
      }
      if (q.orders.length > 1) throw dbErr('invalid_argument', 'mock: at most one orderBy');
      if (q.lim != null && (!Number.isInteger(q.lim) || q.lim < 1 || q.lim > 1000)) throw dbErr('invalid_argument', 'mock: limit must be 1-1000');
      let rows = [];
      for (const [p, e] of docs) {
        if (parentOf(p) !== q.path) continue;
        if (q.filters.every((f) => matches(e.data, f))) rows.push([p, e]);
      }
      rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      if (q.orders.length) {
        const [f, dir] = q.orders[0];
        const sign = dir === 'desc' ? -1 : 1;
        rows.sort((a, b) => {
          const ha = Object.prototype.hasOwnProperty.call(a[1].data, f), hb = Object.prototype.hasOwnProperty.call(b[1].data, f);
          if (!ha && !hb) return 0; if (!ha) return 1; if (!hb) return -1;
          const c = cmp(a[1].data[f], b[1].data[f]);
          return c === null ? 0 : sign * c;
        });
      }
      if (q.lim != null) rows = rows.slice(0, q.lim);
      return rows;
    }
    function querySnap(q, rows, prevRows, meta) {
      const docsArr = rows.map(([p, e]) => makeSnap(p, e));
      const prevIndex = new Map((prevRows || []).map(([p, e], i) => [p, { i, e }]));
      const changes = [];
      const nowPaths = new Set(rows.map(([p]) => p));
      (prevRows || []).forEach(([p, e], i) => { if (!nowPaths.has(p)) changes.push({ type: 'removed', doc: makeSnap(p, e), oldIndex: i, newIndex: -1 }); });
      rows.forEach(([p, e], i) => {
        const prev = prevIndex.get(p);
        if (!prev) changes.push({ type: 'added', doc: docsArr[i], oldIndex: -1, newIndex: i });
        else if (prev.e !== e || prev.i !== i) changes.push({ type: 'modified', doc: docsArr[i], oldIndex: prev.i, newIndex: i });
      });
      const metadata = Object.freeze({ fromCache: false, hasPendingWrites: false, ...meta });
      return Object.freeze({ docs: docsArr, size: docsArr.length, empty: docsArr.length === 0, docChanges: () => changes.slice(), metadata });
    }

    /* ---- listeners ---- */
    function notify(path) {
      for (const l of listeners) {
        if (l.kind === 'doc' ? l.path === path : parentOf(path) === l.q.path) l.dirty = true;
      }
      setTimeout(flush, o.latency || 0);
    }
    function flush() {
      if (offline) return;
      for (const l of [...listeners]) {
        if (!l.dirty || l.dead) continue;
        l.dirty = false;
        deliver(l);
      }
    }
    function deliver(l, meta) {
      try {
        if (l.kind === 'doc') {
          const e = docs.get(l.path) || null;
          if (l.delivered && l.last === e && !meta) return;
          l.last = e; l.delivered = true;
          if (o.pendingWrites && !meta && l.everDelivered) l.next(makeSnap(l.path, e, { hasPendingWrites: true }));
          l.everDelivered = true;
          l.next(makeSnap(l.path, e, meta));
        } else {
          const rows = runQuery(l.q);
          if (l.delivered && !meta && rows.length === l.lastRows.length && rows.every(([p, e], i) => l.lastRows[i][0] === p && l.lastRows[i][1] === e)) return;
          const snap = querySnap(l.q, rows, l.lastRows, meta);
          l.lastRows = rows; l.delivered = true;
          l.next(snap);
        }
      } catch (e) {
        if (e && e.code) kill(l, e); else throw e;
      }
    }
    function kill(l, e) {
      if (l.dead) return;
      l.dead = true; listeners.delete(l);
      if (l.error) l.error(e); else if (root.reportError) root.reportError(e); else console.error(e);
    }
    function subscribe(l) {
      if (listeners.size >= o.maxSubs) {
        setTimeout(() => (l.error ? l.error(dbErr('resource_exhausted', 'mock: more than 64 subscriptions')) : console.error('resource_exhausted')), 0);
        return () => {};
      }
      listeners.add(l);
      l.dirty = true;
      setTimeout(() => { if (!offline && l.dirty && !l.dead) { l.dirty = false; deliver(l); } }, o.latency || 0);
      return () => { l.dead = true; listeners.delete(l); };
    }

    /* ---- refs ---- */
    function makeQuery(path, filters = [], orders = [], lim = null) {
      const q = { path, filters, orders, lim };
      const self = {
        where(field, op, value) { return makeQuery(path, [...filters, [field, op, value]], orders, lim); },
        orderBy(field, dir = 'asc') { return makeQuery(path, filters, [...orders, [field, dir]], lim); },
        limit(n) { return makeQuery(path, filters, orders, n); },
        async get() { await gate('get'); reads++; return querySnap(q, runQuery(q), null); },
        onSnapshot(next, error) { return subscribe({ kind: 'query', q, next, error }); },
      };
      return self;
    }
    function collection(path) {
      checkPath(path, 'collection');
      const base = makeQuery(path);
      return Object.freeze({
        ...base,
        path,
        doc(id) { return docRef(path + '/' + (id == null ? autoId() : id)); },
        async add(data) { const r = docRef(path + '/' + autoId()); await r.set(data); return r; },
      });
    }
    const autoId = () => {
      const c = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      let s = ''; for (let i = 0; i < 20; i++) s += c[Math.floor(Math.random() * c.length)];
      return s;
    };
    function docRef(path) {
      checkPath(path, 'document');
      return Object.freeze({
        id: idOf(path),
        path,
        async get() { await gate('get'); reads++; return makeSnap(path, docs.get(path) || null); },
        async set(data) { const body = validateBody(data); await gate('set'); write(path, body); },
        async update(data) {
          if (!isPlainObject(data)) throw dbErr('invalid_argument', 'mock: update body must be an object');
          await gate('update');
          const cur = docs.get(path);
          if (!cur) throw dbErr('invalid_argument', `mock: update on missing document ${path}`);
          write(path, validateBody(merge(cur.data, data)));
        },
        async delete() { await gate('delete'); if (docs.has(path)) write(path, null); },
        async acquire(ao) {
          if (!ao || typeof ao.holder !== 'string' || !ao.holder) throw dbErr('invalid_argument', 'mock: acquire needs a holder');
          await gate('acquire');
          const ttl = Math.min(600000, Math.max(1000, ao.ttlMs || 30000));
          const now = Date.now();
          const cur = leases.get(path);
          if (cur && cur.expires > now && cur.holder !== ao.holder) return { acquired: false, expiresAt: new Date(cur.expires).toISOString() };
          const expires = now + ttl;
          leases.set(path, { holder: ao.holder, expires });
          if (ao.data && isPlainObject(ao.data)) {
            const e = docs.get(path);
            write(path, validateBody(merge(e ? e.data : {}, ao.data)));
          }
          const e = docs.get(path);
          return { acquired: true, version: e ? e.version : 0, expiresAt: new Date(expires).toISOString(), holder: ao.holder };
        },
        onSnapshot(next, error) { return subscribe({ kind: 'doc', path, next, error }); },
        collection(sub) { return collection(path + '/' + sub); },
      });
    }

    const api = {
      doc: (path) => docRef(path),
      collection: (path) => collection(path),
    };
    /* test hooks (non-platform) */
    Object.defineProperties(api, {
      __dump: { value: dump },
      __load: { value: (obj) => { docs = new Map(); for (const [p, d] of Object.entries(obj || {})) { checkPath(p, 'document'); docs.set(p, { data: deepFreeze(clone(d)), version: 1 }); } persist(); for (const l of listeners) l.dirty = true; setTimeout(flush, 0); } },
      __reset: { value: () => { docs = new Map(); leases.clear(); failQueue.length = 0; offline = false; persist(); for (const l of listeners) l.dirty = true; setTimeout(flush, 0); } },
      __stats: { value: () => ({ docs: docs.size, listeners: listeners.size, writes, reads, leases: leases.size }) },
      __failNext: { value: (op, code) => { failQueue.push({ op: op || '*', code: code || 'unavailable' }); } },
      __setReadOnly: { value: (on) => { o.readOnly = !!on; } },
      __setOffline: { value: (v) => { offline = !!v; if (!offline) { for (const l of listeners) if (!l.delivered) l.dirty = true; setTimeout(flush, 0); } } },
      __setLatency: { value: (ms) => { o.latency = ms | 0; } },
      __isMock: { value: true },
    });
    return Object.freeze(api);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createDbMock };
  if (typeof window !== 'undefined') {
    window.createDbMock = createDbMock;
    if (!window.__TR_DB_MOCK__) window.__TR_DB_MOCK__ = createDbMock(window.__TR_DB_MOCK_OPTS__ || {});
  }
})(typeof window !== 'undefined' ? window : globalThis);
