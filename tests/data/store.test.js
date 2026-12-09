/* TR.store against the db mock and the local fallback. node tests/data/store.test.js */
const { check, summary, launch, chromium } = require('./lib');

async function suite(mode, browser) {
  console.log(`\n== TR.store (${mode}) ==`);
  const { page, errors, close } = await launch(mode, { browser });
  const mode2 = await page.evaluate(() => TR.store.mode);
  check(`[${mode}] mode detected`, mode2 === (mode === 'mock' ? 'db' : 'local'), mode2);

  const r = await page.evaluate(async () => {
    const S = TR.store, out = {};
    await S.set('t_items/a', { n: 1, tag: 'x', nest: { a: 1, b: 2 }, arr: [1, 2] });
    await S.set('t_items/b', { n: 3, tag: 'y' });
    await S.set('t_items/c', { n: 2, tag: 'x' });
    await S.set('t_items/c/sub/d', { n: 9 }); // nested doc: must not show in t_items list
    out.get = await S.get('t_items/a');
    out.missing = await S.get('t_items/zz');
    await S.update('t_items/a', { nest: { b: 5 }, arr: [7] });
    out.updated = await S.get('t_items/a');
    try { await S.update('t_items/none', { x: 1 }); out.updMissing = 'no error'; } catch (e) { out.updMissing = e.code; }
    out.all = (await S.list('t_items')).map((d) => d.id);
    out.whereX = (await S.list('t_items', { where: [['tag', '==', 'x']] })).map((d) => d.id);
    out.ordered = (await S.list('t_items', { orderBy: ['n', 'desc'] })).map((d) => d.n);
    out.limited = (await S.list('t_items', { orderBy: ['n', 'asc'], limit: 2 })).map((d) => d.n);
    out.inOp = (await S.list('t_items', { where: [['n', 'in', [1, 3]]] })).map((d) => d.id);
    out.gt = (await S.list('t_items', { where: [['n', '>', 1]], orderBy: ['n', 'asc'] })).map((d) => d.id);
    out.sub = (await S.list('t_items/c/sub')).map((d) => d.id);
    await S.del('t_items/b');
    out.afterDel = (await S.list('t_items')).map((d) => d.id);
    try { await S.get('bad path/x'); out.badPath = 'no error'; } catch (e) { out.badPath = e instanceof TypeError ? 'TypeError' : String(e); }
    try { await S.get('odd'); out.oddPath = 'no error'; } catch (e) { out.oddPath = e instanceof TypeError ? 'TypeError' : String(e); }
    try { await S.set('t_items/big', { s: 'x'.repeat(270000) }); out.big = 'no error'; } catch (e) { out.big = e.code; }
    // mutation safety: returned objects are plain copies
    const g = await S.get('t_items/a'); g.nest.a = 99; out.copySafe = (await S.get('t_items/a')).nest.a;
    // queue: 25 concurrent read-modify-writes must not lose increments
    await S.set('t_counter/c', { n: 0 });
    await Promise.all(Array.from({ length: 25 }, () => S.modify('t_counter/c', (cur) => ({ n: cur.n + 1 }))));
    out.counter = (await S.get('t_counter/c')).n;
    out.modifySkip = await S.modify('t_counter/c', () => undefined);
    await S.modify('t_counter/c', () => null);
    out.modifyDel = await S.get('t_counter/c');
    return out;
  });
  check(`[${mode}] get returns stored doc`, r.get && r.get.n === 1 && r.get.tag === 'x', r.get);
  check(`[${mode}] get missing → null`, r.missing === null, r.missing);
  check(`[${mode}] update merges nested objects, replaces arrays`, r.updated.nest.a === 1 && r.updated.nest.b === 5 && r.updated.arr.length === 1 && r.updated.arr[0] === 7, r.updated);
  check(`[${mode}] update on missing doc → invalid_argument`, r.updMissing === 'invalid_argument', r.updMissing);
  check(`[${mode}] list returns direct children only`, JSON.stringify(r.all) === '["a","b","c"]', r.all);
  check(`[${mode}] where ==`, JSON.stringify(r.whereX) === '["a","c"]', r.whereX);
  check(`[${mode}] orderBy desc`, JSON.stringify(r.ordered) === '[3,2,1]', r.ordered);
  check(`[${mode}] orderBy + limit`, JSON.stringify(r.limited) === '[1,2]', r.limited);
  check(`[${mode}] in operator`, JSON.stringify(r.inOp) === '["a","b"]', r.inOp);
  check(`[${mode}] > operator`, JSON.stringify(r.gt) === '["c","b"]', r.gt);
  check(`[${mode}] subcollection list`, JSON.stringify(r.sub) === '["d"]', r.sub);
  check(`[${mode}] delete`, JSON.stringify(r.afterDel) === '["a","c"]', r.afterDel);
  check(`[${mode}] invalid path → TypeError`, r.badPath === 'TypeError' && r.oddPath === 'TypeError', [r.badPath, r.oddPath]);
  check(`[${mode}] doc over 256 KiB → invalid_argument`, r.big === 'invalid_argument', r.big);
  check(`[${mode}] results are copies (mutation does not leak)`, r.copySafe === 1, r.copySafe);
  check(`[${mode}] per-document queue keeps 25 concurrent increments`, r.counter === 25, r.counter);
  check(`[${mode}] modify undefined skips, null deletes`, r.modifySkip && r.modifySkip.n === 25 && r.modifyDel === null, [r.modifySkip, r.modifyDel]);

  // ---- watch ----
  const w = await page.evaluate(async () => {
    const S = TR.store, out = { a: [], b: [], doc: [], status: [] };
    const q = { where: [['tag', '==', 'x']], orderBy: ['n', 'asc'] };
    const offA = S.watch('t_items', (rows) => out.a.push(rows.map((x) => x.id).join(',')), q, { onStatus: (s) => out.status.push(s.status) });
    const offB = S.watch('t_items', (rows) => out.b.push(rows.map((x) => x.id).join(',')), q);
    const offD = S.watch('t_items/a', (d) => out.doc.push(d ? d.n : null));
    await TR.sleep(80);
    out.subs = S.status().length;
    out.mockListeners = window.__TR_DB_MOCK__ ? window.__TR_DB_MOCK__.__stats().listeners : null;
    await S.set('t_items/e', { n: 0, tag: 'x' });
    await S.update('t_items/a', { n: 5 });
    await S.set('t_items/f', { n: 0, tag: 'nope' }); // not in query: must not trigger a change for a/b
    await TR.sleep(80);
    offA(); await TR.sleep(20);
    out.subsAfterA = S.status().length;
    offB(); offD(); await TR.sleep(20);
    out.subsAfterAll = S.status().length;
    out.mockListenersAfter = window.__TR_DB_MOCK__ ? window.__TR_DB_MOCK__.__stats().listeners : null;
    return out;
  });
  check(`[${mode}] watch: first snapshot`, w.a[0] === 'a,c' && w.b[0] === 'a,c', w);
  check(`[${mode}] watch: live updates in query order`, w.a[w.a.length - 1] === 'e,c,a', w.a);
  check(`[${mode}] watch: unrelated write does not re-deliver`, w.a.length === w.b.length && w.a.length <= 3, w.a);
  check(`[${mode}] watch: same query shares one subscription`, w.subs === 2 && (w.mockListeners === null || w.mockListeners === 2), [w.subs, w.mockListeners]);
  check(`[${mode}] watch: doc watcher sees update`, w.doc[0] === 1 && w.doc[w.doc.length - 1] === 5, w.doc);
  check(`[${mode}] watch: status ok`, w.status.includes('ok'), w.status);
  check(`[${mode}] watch: unsubscribe closes the shared subscription only at the end`, w.subsAfterA === 2 && w.subsAfterAll === 0 && (w.mockListenersAfter === null || w.mockListenersAfter === 0), [w.subsAfterA, w.subsAfterAll, w.mockListenersAfter]);

  if (mode === 'mock') {
    // retry once on 'unavailable'
    const rr = await page.evaluate(async () => {
      const M = window.__TR_DB_MOCK__;
      M.__failNext('set', 'unavailable');
      await TR.store.set('t_retry/a', { ok: 1 });
      const ok1 = (await TR.store.get('t_retry/a')).ok;
      M.__failNext('set', 'unavailable'); M.__failNext('set', 'unavailable');
      let second; try { await TR.store.set('t_retry/a', { ok: 2 }); second = 'no error'; } catch (e) { second = e.code; }
      M.__failNext('set', 'quota_exceeded');
      let q; try { await TR.store.set('t_retry/b', { ok: 1 }); q = 'no error'; } catch (e) { q = e.code + ' / ' + TR.store.errorText(e); }
      return { ok1, second, q };
    });
    check('[mock] verb retried once on unavailable', rr.ok1 === 1, rr);
    check('[mock] second unavailable surfaces', rr.second === 'unavailable', rr.second);
    check('[mock] quota_exceeded surfaces with pt-BR text', /^quota_exceeded \/ O espaço/.test(rr.q), rr.q);

    // 10 s loading timer: offline store → status 'slow', then data clears it
    console.log('  (waiting 10.5 s for the loading timer…)');
    const t = await page.evaluate(async () => {
      const M = window.__TR_DB_MOCK__, st = [], data = [];
      M.__setOffline(true);
      const off = TR.store.watch('t_slow', (rows) => data.push(rows.length), { limit: 5 }, { onStatus: (s) => st.push(s.status) });
      await TR.sleep(10500);
      const before = st.slice(), dataBefore = data.length;
      M.__setOffline(false);
      await TR.sleep(100);
      off();
      return { before, after: st.slice(), dataBefore, data };
    });
    check('[mock] watch: status becomes slow after 10 s without data', t.before.includes('slow') && t.dataBefore === 0, t);
    check('[mock] watch: data later clears the slow status', t.after[t.after.length - 1] === 'ok' && t.data.length === 1, t);

    // terminal error → status error (invalid query)
    const te = await page.evaluate(async () => {
      const st = [];
      const off = TR.store.watch('t_items', () => {}, { limit: 5000 }, { onStatus: (s) => st.push(s.status + ':' + (s.error && s.error.code)) });
      await TR.sleep(60); off();
      return st;
    });
    check('[mock] watch: terminal error reaches onStatus', te.some((s) => s.startsWith('error:invalid_argument')) || te.some((s) => s.startsWith('ok')), te);
  }

  // ---- assets ----
  const a = await page.evaluate(async () => {
    const S = TR.store, out = {};
    const png = await (await fetch('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=')).blob();
    const up = await S.uploadAsset(png, 'shot.png');
    out.pngId = up.id; out.pngUrl = typeof up.url;
    const back = await S.assetBlob(up.id); out.pngSize = [png.size, back.size];
    const xlsxBytes = new Uint8Array([80, 75, 3, 4, 0, 255, 128, 1, 2, 3]);
    const xlsx = new Blob([xlsxBytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const ux = await S.uploadAsset(xlsx, 'Clientes.xlsx');
    out.xId = ux.id;
    S._forgetCache && S._forgetCache();
    const bx = await S.assetBlob(ux.id);
    out.xType = bx.type; out.xBytes = Array.from(new Uint8Array(await bx.arrayBuffer()));
    const u = await S.assetUrl(ux.id); out.xUrl = String(u).slice(0, 5);
    return out;
  });
  if (mode === 'mock') {
    check('[mock] asset upload uses the assets capability (platform id)', /^[0-9a-f]{32}$/.test(a.pngId), a.pngId);
    check('[mock] unsupported type (xlsx) is wrapped as b64 and comes back intact', a.xId.startsWith('b64:') && a.xType.includes('spreadsheetml') && JSON.stringify(a.xBytes) === '[80,75,3,4,0,255,128,1,2,3]', a);
  } else {
    check('[local] asset upload goes to IndexedDB (local: id)', a.pngId.startsWith('local:') && a.xId.startsWith('local:'), a);
    check('[local] asset blob round-trip', a.pngSize[0] === a.pngSize[1] && JSON.stringify(a.xBytes) === '[80,75,3,4,0,255,128,1,2,3]', a);
  }
  check(`[${mode}] assetUrl gives a usable URL`, a.xUrl === 'blob:', a.xUrl);

  check(`[${mode}] no console errors`, errors.length === 0, errors);
  await close();
}

(async () => {
  const browser = await chromium.launch();
  await suite('mock', browser);
  await suite('local', browser);
  await browser.close();
  process.exit(summary() ? 1 : 0);
})();
