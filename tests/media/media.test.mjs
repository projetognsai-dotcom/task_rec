// media node — TR.pop and TR.video in plain Chromium (no window.claude: local store + demo desk).
// Run: node tests/media/media.test.mjs        (MEDIA_FULL=1 also renders a full-length tutorial)
// Output: /tmp/tr-media/{task-rec.html, pop.html, pop.pdf, tutorial.<ext>} and screenshots in /tmp/tr-media/shots.
// Covers: annotate (rectangle + arrow + badge, emptier side, blur), POP without Claude (local text) and with
// Claude (mock 'pop.text'), demo PDF in the destination folder, task meta saved, POP code/version, viewer in a
// scoped container (no iframe), sanitizer, escaping, print PDF of the stored HTML, "Criando POP" loader, token
// warning, an ≈8 s tutorial (mock 'video.script' with screenshots as images) that plays with duration > 0 and
// sound, frames of the video, the player, cancel, music, console errors.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { serveDir } from '../harness.mjs';
import { loadPlaywright, build, step, summary, makeShots, makeTask, SAMPLE_MOCK, OUT, SHOTS, APP } from './lib.mjs';

const { chromium } = loadPlaywright();
const html = build();
const site = await serveDir(path.join(APP, 'tests', 'fixtures', 'site'));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const shots = await makeShots(browser, site.url);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'pt-BR' });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + (e.stack || e.message)));
await page.goto('file://' + html);
await page.waitForFunction(() => window.TR && TR.pop && TR.video && TR.store && TR.desk, null, { timeout: 15000 });
await page.evaluate(() => TR.store.ready);
const snap = async (name, el) => { await page.waitForTimeout(200); if (el) await el.screenshot({ path: path.join(SHOTS, name + '.png') }); else await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
const savePngFromDataUrl = (name, url) => fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(url.split(',')[1], 'base64'));

const task = await makeTask(page, shots);
const short = await makeTask(page, shots, { id: 'tmedia2', subset: ['certidoes', 'cnpj', 'emitir'] });
await page.evaluate(async ([t, s]) => {
  await TR.store.set('areas/amedia1', { name: 'Contábil', icon: 'calc', color: '#E5121B', order: 1, createdAt: Date.now() });
  await TR.store.set('tasks/' + t.id, t);
  await TR.store.set('tasks/' + s.id, s);
  await TR.store.set('cfg/app', { clientName: 'Horizonte Contabilidade', createdAt: Date.now() });
}, [task, short]);

await step('API is exposed (TR.pop / TR.video / TR.media)', async () => {
  const r = await page.evaluate(() => ({
    pop: ['create', 'open', 'annotate', 'compose', 'loader', 'code'].every((k) => typeof TR.pop[k] === 'function'),
    video: ['confirmCost', 'create', 'open', 'progressCard', 'music'].every((k) => typeof TR.video[k] === 'function'),
    demo: TR.desk.demo, iframes: document.querySelectorAll('iframe').length,
  }));
  assert.deepEqual(r, { pop: true, video: true, demo: true, iframes: 0 });
});

await step('annotate: red rectangle, arrow and numbered badge (several positions)', async () => {
  const cases = [['certidoes', 3], ['entrar', 2], ['cnpj', 6], ['emitir', 8]];
  for (const [k, n] of cases) {
    const r = await page.evaluate(async ([b64, box, n]) => {
      const bin = atob(b64); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      const out = await TR.pop.annotate(new Blob([a], { type: 'image/png' }), box, n);
      const bmp = await createImageBitmap(out); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d'); g.drawImage(bmp, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data;
      let red = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 50 && d[i + 2] < 60) red++;
      // stroke on the left edge of the box (4 px outside)
      const px = g.getImageData(Math.max(0, Math.round(box.x - 4)), Math.round(box.y + box.h / 2), 1, 1).data;
      return { type: out.type, w: c.width, h: c.height, red, edge: [px[0], px[1], px[2]], url: c.toDataURL('image/png') };
    }, [shots[k].b64, shots[k].box, n]);
    savePngFromDataUrl('annotate-' + k, r.url);
    assert.equal(r.type, 'image/png'); assert.equal(r.w, 1280); assert.equal(r.h, 800);
    assert.ok(r.red > 1500, `${k}: enough red pixels (${r.red})`);
    assert.ok(r.edge[0] > 180 && r.edge[1] < 90, `${k}: red stroke around the element ${r.edge}`);
  }
  const big = await page.evaluate(async (b64) => {
    const bin = atob(b64); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    const blob = new Blob([a], { type: 'image/png' });
    const o1 = await TR.pop.annotate(blob, { x: 5, y: 5, w: 1270, h: 790, vw: 1280, vh: 800 }, 1);
    const o2 = await TR.pop.annotate(blob, null, 12);
    const o3 = await TR.pop.annotate(blob, { x: 640, y: 400, w: 1, h: 1, vw: 1280, vh: 800 }, 4, { type: 'image/jpeg', quality: 0.8 });
    return [o1.size > 0, o2.size > 0, o3.type];
  }, shots.home.b64);
  assert.deepEqual(big, [true, true, 'image/jpeg']);
});

let progress = [];
await step('POP without Claude: local text, demo PDF in the destination folder, task meta saved', async () => {
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tmedia1');
    const host = document.createElement('div'); host.id = 'ld-host'; host.style.cssText = 'position:fixed;left:20px;top:20px;width:400px;z-index:9';
    document.body.append(host);
    const stages = [];
    const res = await TR.pop.create(t, { loader: host, onProgress: (p) => stages.push(p.stage) });
    const saved = await TR.store.get('tasks/tmedia1');
    const exists = await TR.desk.fs.exists(res.pdfPath);
    const blob = await TR.store.assetBlob(res.htmlAssetId);
    const html = await blob.text();
    return { res: { ...res, patch: undefined }, stages: [...new Set(stages)], saved: saved.pop, exists, len: html.length, hasImgs: (html.match(/<img src="data:image\/jpeg/g) || []).length, loader: host.textContent, hasSecret: html.includes('segredo123') };
  });
  progress = r.stages;
  assert.equal(r.res.code, 'POP-CTB-001');
  assert.equal(r.res.version, 1);
  assert.equal(r.res.ai, false);
  assert.match(r.res.pdfPath, /Certidões[\\/]POP - Emitir certidão negativa na prefeitura\.pdf$/);
  assert.equal(r.exists, true);
  assert.ok(r.res.htmlAssetId, 'html asset');
  assert.equal(r.res.steps, 8); assert.equal(r.res.shots, 7, 'telas marcadas (the goto step has no element)');
  assert.equal(r.saved.status, 'ready'); assert.equal(r.saved.code, 'POP-CTB-001'); assert.equal(r.saved.htmlAssetId, r.res.htmlAssetId);
  assert.equal(r.hasImgs, 8, 'one annotated screenshot per step');
  assert.equal(r.hasSecret, false, 'no secret in the document');
  assert.deepEqual(r.stages, ['steps', 'shots', 'text', 'doc', 'pdf', 'upload', 'done']);
  assert.match(r.loader, /POP criado · 8 passos · 7 telas marcadas/);
  await snap('pop-loader-done', page.locator('#ld-host'));
  await page.evaluate(() => document.getElementById('ld-host').remove());
});

await step('"Criando POP" loader (mid-way) looks like tela-13', async () => {
  await page.evaluate(() => {
    const host = document.createElement('div'); host.id = 'ld2'; host.style.cssText = 'position:fixed;left:20px;top:20px;width:420px;z-index:9;padding:16px;background:#191919';
    document.body.append(host); const l = TR.pop.loader(host); l.update({ stage: 'text' });
  });
  await snap('pop-loader', page.locator('#ld2'));
  const t = await page.locator('#ld2').textContent();
  assert.match(t, /Criando POP/); assert.match(t, /Organizando passos/); assert.match(t, /Escrevendo instruções/);
  await page.evaluate(() => document.getElementById('ld2').remove());
});

await step('POP with Claude (mock pop.text): Opus 5.5 · médio, no secret in the prompt, version 2', async () => {
  await page.evaluate(SAMPLE_MOCK);
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tmedia1');
    const res = await TR.pop.create(t, { loader: true });
    const html = await (await TR.store.assetBlob(res.htmlAssetId)).text();
    await new Promise((ok) => setTimeout(ok, 1100));
    return { ai: res.ai, version: res.version, code: res.code, log: window.__mediaMockLog.slice(), step4: html.includes('Passo 4 — Clique em “Certidões”'), def: html.includes('Definições e siglas'), hist: (html.match(/<tr><td>0[12]<\/td>/g) || []).length, modals: document.querySelectorAll('.modal-back').length };
  });
  assert.equal(r.ai, true); assert.equal(r.version, 2); assert.equal(r.code, 'POP-CTB-001');
  const call = r.log.find((x) => x.kind === 'pop.text');
  assert.ok(call); assert.equal(call.model, 'claude-opus-5-5'); assert.equal(call.effort, 'medium'); assert.equal(call.hasSecret, false); assert.equal(call.images, 0);
  assert.ok(r.step4 && r.def, 'Claude text in the document');
  assert.equal(r.hist, 2, 'revision history has versions 01 and 02');
  assert.equal(r.modals, 0, 'loader modal closed');
});

await step('POP viewer: scoped container (no iframe), tools, screenshots', async () => {
  await page.evaluate(() => TR.pop.open('tmedia1', { onRedo: () => {} }));
  await page.waitForSelector('.trp-paper .trp-doc .pd-step img', { timeout: 10000 });
  const r = await page.evaluate(() => ({
    iframes: document.querySelectorAll('iframe').length,
    tools: [...document.querySelectorAll('.trp-tools .btn span')].map((s) => s.textContent),
    steps: document.querySelectorAll('.trp-doc .pd-step').length,
    scripts: document.querySelectorAll('.trp-doc script, .trp-doc style').length,
  }));
  assert.equal(r.iframes, 0); assert.equal(r.scripts, 0); assert.equal(r.steps, 8);
  assert.deepEqual(r.tools, ['Abrir PDF', 'Mostrar na pasta', 'Imprimir', 'Baixar', 'Refazer POP', 'Fechar']);
  await snap('pop-viewer-top');
  await page.evaluate(() => { const s = document.querySelector('.trp-scroll'); const st = document.querySelectorAll('.trp-doc .pd-step')[3]; s.scrollTop = st.offsetTop - 40; });
  await snap('pop-viewer-steps');
  await page.evaluate(() => { const s = document.querySelector('.trp-scroll'); s.scrollTop = s.scrollHeight; });
  await snap('pop-viewer-end');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.trp-modal', { state: 'detached' });
});

await step('sanitizer drops scripts, handlers, foreign classes and unsafe sources; titles are escaped', async () => {
  const r = await page.evaluate(async () => {
    const bad = '<div class="trp-doc"><img src=x onerror="window.__xss=1"><script>window.__xss=2</script><p class="pd-ok evil" onclick="x">ok</p><a href="javascript:alert(1)">l</a><img src="data:image/png;base64,iVBORw0KGgo="><svg onload="window.__xss=3"></svg><iframe src="about:blank"></iframe><style>body{display:none}</style></div>';
    const el = TR.pop.sanitize(bad);
    document.body.append(el); await new Promise((r) => setTimeout(r, 200)); el.remove();
    const t = { id: 'x', title: '<img src=x onerror=alert(1)>', objective: '<b>oi</b>', steps: [{ action: 'click', desc: '<script>alert(1)</script>' }] };
    const html = await TR.pop.compose(t, { meta: { area: { name: 'Fiscal<i>' }, client: { name: '<u>Cliente</u>', logo: null }, people: { author: 'Ana' }, code: 'POP-FIS-001' } });
    return { out: el.innerHTML, xss: window.__xss || 0, escaped: html.includes('&lt;img src=x') && !html.includes('<img src=x') && html.includes('&lt;script&gt;') && !html.includes('<u>Cliente'), code: TR.pop._areaCode('Departamento Pessoal'), code2: TR.pop._areaCode('Rebeca') };
  });
  assert.equal(r.xss, 0);
  assert.ok(!/onerror|onclick|script|javascript|evil|iframe|svg|style/i.test(r.out), r.out);
  assert.match(r.out, /<p class="pd-ok">ok<\/p>/);
  assert.match(r.out, /<img src="data:image\/png;base64,/);
  assert.ok(r.escaped, 'titles and descriptions are escaped in the print document');
  assert.equal(r.code, 'DP'); assert.equal(r.code2, 'RBC');
});

await step('print document: A4 PDF of the stored HTML (same options as the engine) + screen view', async () => {
  const doc = await page.evaluate(async () => { const t = await TR.store.get('tasks/tmedia1'); return (await TR.store.assetBlob(t.pop.htmlAssetId)).text(); });
  fs.writeFileSync(path.join(OUT, 'pop.html'), doc);
  const p2 = await ctx.newPage();
  await p2.goto('file://' + path.join(OUT, 'pop.html'));
  await p2.pdf({ path: path.join(OUT, 'pop.pdf'), format: 'A4', printBackground: true, preferCSSPageSize: true });
  await p2.screenshot({ path: path.join(SHOTS, 'pop-html-screen.png') });
  await p2.close();
  const pdf = fs.readFileSync(path.join(OUT, 'pop.pdf'));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 50000, 'pdf with images');
});

await step('token warning: red, checkbox unlocks the button, Cancelar → false, Criar → true', async () => {
  let p = page.evaluate(() => TR.video.confirmCost());
  await page.waitForSelector('.trv-cost');
  await snap('video-cost', page.locator('.modal.trv-cost-modal'));
  assert.equal(await page.locator('.trv-cost .btn-danger').isDisabled(), true);
  await page.click('.trv-cost .btn:has-text("Cancelar")');
  assert.equal(await p, false);
  p = page.evaluate(() => TR.video.confirmCost());
  await page.waitForSelector('.trv-cost');
  await page.selectOption('.trv-cost select', 'corporativa');
  await page.click('.trv-ck');
  assert.equal(await page.locator('.trv-cost .btn-danger').isDisabled(), false);
  await page.click('.trv-cost .btn-danger');
  assert.equal(await p, true);
  assert.equal(await page.evaluate(() => localStorage.getItem('taskrec.video.music')), 'corporativa');
});

let vid = null;
await step('Tutorial animado ≈8 s: mock video.script with screenshots, records, plays with duration > 0 and sound', async () => {
  const run = page.evaluate(async () => {
    const t = await TR.store.get('tasks/tmedia2');
    const res = await TR.video.create(t, { targetSeconds: 8, loader: true });
    window.__vid = res.blob;
    const { blob, ...rest } = res;
    return { ...rest, patch: undefined, log: window.__mediaMockLog.filter((x) => x.kind === 'video.script') };
  });
  await page.waitForSelector('.trv-prog-preview.on', { timeout: 20000 });
  await page.waitForTimeout(3500);
  await snap('video-progress', page.locator('.modal.trv-prog-modal'));
  vid = await run;
  assert.ok(['mp4', 'webm'].includes(vid.ext), vid.ext);
  assert.ok(Math.abs(vid.durationMs - 8000) < 600, 'planned ≈8 s: ' + vid.durationMs);
  assert.ok(vid.size > 20000, 'size ' + vid.size);
  assert.match(vid.path, new RegExp(`Certidões[\\\\/]Tutorial animado - Emitir certidão negativa na prefeitura\\.${vid.ext}$`));
  assert.ok(vid.assetId, 'asset id');
  assert.equal(vid.log.length, 1); assert.equal(vid.log[0].images, 3, 'the three screenshots were sent'); assert.equal(vid.log[0].model, 'claude-opus-5-5');
  assert.equal(vid.chapters.length, 5); assert.equal(vid.chapters[2].label, 'CNPJ');
  const play = await page.evaluate(async () => {
    const v = document.createElement('video'); v.src = URL.createObjectURL(window.__vid); v.muted = true; v.playsInline = true; document.body.append(v);
    await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('decode ' + (v.error && v.error.code))); });
    const duration = v.duration;
    await v.play(); await new Promise((r) => setTimeout(r, 1800));
    const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); g.drawImage(v, 0, 0, 320, 180);
    const d = g.getImageData(0, 0, 320, 180).data; let sum = 0, sq = 0; for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; sum += l; sq += l * l; }
    const n = d.length / 4; const mean = sum / n; const sd = Math.sqrt(sq / n - mean * mean);
    const res = { duration, t: v.currentTime, mean, sd, audio: v.webkitAudioDecodedByteCount || 0, w: v.videoWidth, h: v.videoHeight };
    v.pause(); v.remove(); return res;
  });
  console.log('        video:', JSON.stringify({ ext: vid.ext, size: vid.size, ...play }));
  assert.ok(Number.isFinite(play.duration) && play.duration > 6 && play.duration < 10, 'duration ' + play.duration);
  assert.ok(play.t > 1, 'playback advances ' + play.t);
  assert.equal(play.w, 1920); assert.equal(play.h, 1080);
  assert.ok(play.sd > 8, 'frame is not blank (sd ' + play.sd + ')');
  assert.ok(play.audio > 0, 'audio track decoded');
  const b64 = await page.evaluate(async () => { const b = new Uint8Array(await window.__vid.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); });
  fs.writeFileSync(path.join(OUT, 'tutorial.' + vid.ext), Buffer.from(b64, 'base64'));
});

await step('video frames (intro, camera moves, typing, outro) — saved for review', async () => {
  const times = [0.9, 1.9, 2.6, 3.6, 4.4, 5.3, 6.1, 7.2];
  const frames = await page.evaluate(async (times) => {
    const v = document.createElement('video'); v.src = URL.createObjectURL(window.__vid); v.muted = true; document.body.append(v);
    await new Promise((r) => { v.onloadeddata = r; });
    const out = [];
    for (const t of times) {
      await new Promise((r) => { v.onseeked = r; v.currentTime = t; });
      await new Promise((r) => setTimeout(r, 60));
      const c = document.createElement('canvas'); c.width = 960; c.height = 540; c.getContext('2d').drawImage(v, 0, 0, 960, 540);
      out.push(c.toDataURL('image/jpeg', 0.85));
    }
    v.remove(); return out;
  }, times);
  frames.forEach((u, i) => fs.writeFileSync(path.join(SHOTS, `video-frame-${String(i + 1).padStart(2, '0')}-${times[i]}s.jpg`), Buffer.from(u.split(',')[1], 'base64')));
  assert.equal(frames.length, times.length);
});

await step('storyboard of a full-length plan (frames drawn by the renderer, not recorded)', async () => {
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tmedia1');
    const steps = t.steps;
    const shots = [];
    for (const s of steps) shots.push(await TR.media.image(await TR.media.blob(s.shotAssetId)));
    const plan = TR.video._.buildPlan(t, steps, null, {});
    const res = await TR.video._.prepare(plan, shots, t);
    const big = document.createElement('canvas'); big.width = 1920; big.height = 1080; const g = big.getContext('2d');
    const sheet = document.createElement('canvas'); sheet.width = 1440; sheet.height = 1080; const sg = sheet.getContext('2d');
    const sc = plan.timeline.filter((x) => x.kind === 'step');
    const at = (i, f) => sc[i].t0 + (sc[i].t1 - sc[i].t0) * f;
    const times = [1.6, at(0, 0.5), at(1, 0.3), at(1, 0.62), at(1, 0.85), at(2, 0.75), at(3, 0.5), at(5, 0.45), at(5, 0.72), at(5, 0.95), at(6, 0.6), plan.total - 1.6];
    times.forEach((tt, k) => { TR.video._.drawFrame(g, plan, res, tt); sg.drawImage(big, (k % 3) * 480, Math.floor(k / 3) * 270, 480, 270); });
    const one = (tt) => { TR.video._.drawFrame(g, plan, res, tt); return big.toDataURL('image/jpeg', 0.85); };
    return { total: plan.total, n: sc.length, sheet: sheet.toDataURL('image/jpeg', 0.85), typing: one(at(5, 0.8)), click: one(at(1, 0.62)), human: one(at(6, 0.6)) };
  });
  fs.writeFileSync(path.join(SHOTS, 'storyboard.jpg'), Buffer.from(r.sheet.split(',')[1], 'base64'));
  for (const k of ['typing', 'click', 'human']) fs.writeFileSync(path.join(SHOTS, `frame-${k}.jpg`), Buffer.from(r[k].split(',')[1], 'base64'));
  assert.ok(r.total >= 30 && r.total <= 90, 'default plan between 30 and 90 s: ' + r.total);
  assert.equal(r.n, 8);
});

await step('player: scene timeline, Baixar, Mostrar na pasta, plays', async () => {
  await page.evaluate(() => TR.video.open('tmedia2', { onRedo: () => {} }));
  await page.waitForSelector('.trv-player .trv-scn-b');
  await page.waitForFunction(() => { const v = document.querySelector('.trv-video'); return v && v.readyState >= 2 && v.currentTime > 0.3; });
  const poster = await page.evaluate(() => ({ time: document.querySelector('.trv-time').textContent, big: !document.querySelector('.trv-big').hidden }));
  assert.match(poster.time, /^0:00 \/ 0:0[78]$/, 'poster frame of the opening, clock at 0:00');
  assert.equal(poster.big, true);
  await snap('video-player-poster');
  await page.evaluate(() => { const v = document.querySelector('.trv-video'); v.muted = true; document.querySelectorAll('.trv-scn-b')[2].click(); });
  await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelector('.trv-video').pause());
  await page.waitForTimeout(200);
  const r = await page.evaluate(() => ({
    labels: [...document.querySelectorAll('.trv-scn-b')].map((b) => b.textContent),
    btns: [...document.querySelectorAll('.trv-ctr .btn span')].map((s) => s.textContent),
    time: document.querySelector('.trv-time').textContent,
    trilha: document.querySelector('.trv-trk select')?.value,
  }));
  assert.deepEqual(r.labels, ['Abertura', 'Certidões', 'CNPJ', 'Emitir', 'Final']);
  assert.equal(r.trilha, 'corporativa', 'trilha chosen in the warning');
  assert.deepEqual(r.btns, ['Mostrar na pasta', 'Baixar ' + vid.ext.toUpperCase(), 'Refazer']);
  assert.match(r.time, /0:0[2-5] \/ 0:0[78]/);
  await snap('video-player');
  await page.keyboard.press('Escape');
});

await step('Trilha in the player: re-renders with the kept script (no new Claude call), same length', async () => {
  const before = await page.evaluate(() => window.__mediaMockLog.filter((x) => x.kind === 'video.script').length);
  const kept = await page.evaluate(async () => (await TR.store.get('tasks/tmedia2')).video.script);
  assert.equal(kept.cenas.length, 3); assert.ok(kept.sig.includes('s-certidoes'));
  await page.evaluate(() => TR.video.open('tmedia2', { onRedo: () => {} }));
  await page.waitForSelector('.trv-trk select');
  await page.selectOption('.trv-trk select', 'animada');
  await page.waitForSelector('.modal .btn:has-text("Trocar trilha")');
  await snap('video-trilha-confirm');
  await page.click('.modal .btn:has-text("Trocar trilha")');
  await page.waitForSelector('.modal.trv-prog-modal');
  await page.waitForSelector('.trv-player .trv-trk select', { timeout: 40000 });
  await page.waitForTimeout(300);
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tmedia2');
    return { music: t.video.music, dur: t.video.durationMs, sel: document.querySelector('.trv-trk select').value, calls: window.__mediaMockLog.filter((x) => x.kind === 'video.script').length, players: document.querySelectorAll('.trv-player').length };
  });
  assert.equal(r.calls, before, 'no new video.script call');
  assert.equal(r.music, 'animada'); assert.equal(r.sel, 'animada'); assert.equal(r.players, 1);
  assert.ok(Math.abs(r.dur - vid.durationMs) < 300, 'same length ' + r.dur);
  await snap('video-player-2');
  await page.keyboard.press('Escape');
});

await step('cancel stops the recording and rejects with code "cancelled"', async () => {
  const r = await page.evaluate(async () => {
    const t = await TR.store.get('tasks/tmedia2');
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 2500);
    try { await TR.video.create(t, { targetSeconds: 10, signal: ctl.signal, save: false }); return 'resolved'; } catch (e) { return e.code; }
  });
  assert.equal(r, 'cancelled');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.trv-offscreen, .modal-back').length), 0);
});

await step('music: three styles render, low volume, not silent', async () => {
  const r = await page.evaluate(async () => {
    const out = {};
    for (const s of ['leve', 'corporativa', 'animada']) {
      const b = await TR.video.music(s, 10);
      const d = b.getChannelData(0); let peak = 0, sq = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sq += d[i] * d[i]; }
      out[s] = { sec: b.duration, peak, rms: Math.sqrt(sq / d.length), start: Math.abs(d[100]), end: Math.abs(d[d.length - 200]) };
    }
    return out;
  });
  for (const [k, v] of Object.entries(r)) {
    assert.ok(v.sec > 10 && v.sec < 11, k + ' length');
    assert.ok(v.peak > 0.25 && v.peak <= 0.31, k + ' peak ' + v.peak);
    assert.ok(v.rms > 0.01, k + ' rms ' + v.rms);
    assert.ok(v.start < 0.01 && v.end < 0.01, k + ' fades in/out');
  }
});

await step('webm duration fix ignores non-WebM input', async () => {
  const r = await page.evaluate(() => [TR.video._.fixWebmDuration(new Uint8Array([1, 2, 3, 4]), 1000), TR.video._.fixWebmDuration(new Uint8Array(0), 1000)]);
  assert.deepEqual(r, [null, null]);
});

if (process.env.MEDIA_FULL) {
  await step('full-length tutorial (8 steps, default timing)', async () => {
    const r = await page.evaluate(async () => {
      const t = await TR.store.get('tasks/tmedia1');
      const res = await TR.video.create(t, { loader: true, music: 'leve' });
      window.__full = res.blob; return { ext: res.ext, durationMs: res.durationMs, size: res.size, chapters: res.chapters };
    });
    console.log('        full:', JSON.stringify({ ext: r.ext, durationMs: r.durationMs, size: r.size }));
    assert.ok(r.durationMs >= 30000 && r.durationMs <= 90000, 'between 30 and 90 s');
    const b64 = await page.evaluate(async () => { const b = new Uint8Array(await window.__full.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); });
    fs.writeFileSync(path.join(OUT, 'tutorial-full.' + r.ext), Buffer.from(b64, 'base64'));
  });
}

await step('no console errors', async () => {
  const real = errors.filter((e) => !/favicon|ERR_FILE_NOT_FOUND|fonts\.googleapis|fonts\.gstatic|net::ERR/.test(e));
  assert.deepEqual(real, []);
});

await browser.close();
await site.close();
process.exit(summary());
