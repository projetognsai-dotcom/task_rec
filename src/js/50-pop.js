/* Task REC — POP (Procedimento Operacional Padrão). Owner: media.
 * Contract: docs/CONTRACTS.md §9 · SPEC §9 · POP rules in /home/user/task-rec/src/5-resto.html (#pop).
 * Notes and deviations: docs/reports/media.md.
 *
 * TR.pop.create(task, {onProgress, signal, loader, save=true}) → Promise<{pdfPath, htmlAssetId, assetId,
 *     code, version, steps, shots, ai, note, warnings, patch, summary}>
 *     onProgress({stage, label, index, total})  stages: steps → shots → text → doc → pdf → upload → done
 *     loader: an Element (renders the "Criando POP" card inside it) or true (small modal while it works)
 *     save: writes result.patch with TR.data.tasks.setMeta(task.id, patch) (system field, no confirmation)
 *     defer: nothing is written yet (no PDF in the folder, no setMeta): the result carries commit() → Promise<result>,
 *            which writes the PDF and saves the patch later (a re-recording that the person may still cancel)
 * TR.pop.open(task|taskId, {onRedo}) → {close}      modal viewer: body rendered in a scoped container
 *     (sanitised copy of the stored HTML, never an iframe), "Abrir PDF" / "Mostrar na pasta" when possible
 * TR.pop.annotate(blob, box, n, {blur, type, quality, unit}) → Promise<Blob>   3–4 px #E5121B rectangle around
 *     the element, red arrow from the emptier side, numbered red badge. box = step.box {x,y,w,h,vw,vh}.
 *     unit scales the marks (default: image width / 1280); the POP crops use a larger one (printed smaller).
 * TR.pop.compose(task, {sections, shots, meta}) → Promise<string>   the A4 print document (data-URI images)
 * TR.pop.loader(container?) → {el, update(progress), done(text), fail(text), remove()}
 * TR.pop.code(task) → Promise<'POP-CTB-007'>
 * TR.media.*  helpers shared with 51-video.js (images, files, logos, client info, downloads).
 */
(() => {
  'use strict';
  const TR = (window.TR = window.TR || {});
  const M = (TR.media = TR.media || {});
  const esc = (s) => TR.esc(s);
  const RED = '#E5121B';

  /* ================================================================== shared media helpers */
  M.err = (code, message, extra) => Object.assign({ code, message }, extra || {});
  M.checkAbort = (signal) => { if (signal && signal.aborted) throw M.err('cancelled', 'Parado.'); };
  M.isCancel = (e) => !!e && (e.code === 'cancelled' || e.name === 'AbortError');
  /** File-name safe on Windows, macOS and Linux (keeps accents). */
  M.safeName = (s, max = 110) => {
    let x = String(s ?? '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(x)) x = '_' + x;
    return x.slice(0, max).trim() || 'Tarefa';
  };
  M.title = (task) => String(task?.title || '').trim() || 'Tarefa sem nome';
  M.blob = async (assetId) => {
    if (!assetId || !TR.store?.assetBlob) return null;
    try { return await TR.store.assetBlob(assetId); } catch (e) { console.warn('[media] imagem não encontrada', assetId, e?.message || e); return null; }
  };
  M.dataUrlToBlob = (u) => {
    const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(String(u || ''));
    if (!m) return null;
    try {
      const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
      const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      return new Blob([a], { type: m[1] });
    } catch { return null; }
  };
  M.blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  /** Blob → ImageBitmap (or <img>) ; null when it does not decode. */
  M.image = async (blob) => {
    if (!blob) return null;
    try { if (typeof createImageBitmap === 'function') return await createImageBitmap(blob); } catch { /* try <img> */ }
    return new Promise((res) => {
      const u = URL.createObjectURL(blob); const im = new Image();
      im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(u), 2000); };
      im.onerror = () => { URL.revokeObjectURL(u); res(null); };
      im.src = u;
    });
  };
  M.size = (img) => ({ w: img.naturalWidth || img.videoWidth || img.width, h: img.naturalHeight || img.videoHeight || img.height });
  M.canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  M.toBlob = (c, type = 'image/png', q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(M.err('image_failed', 'Não consegui gerar a imagem.'))), type, q));
  /** step.box (viewport CSS px + vw/vh) → rectangle in image pixels, clamped; null when unusable. */
  M.boxPx = (box, W, H) => {
    if (!box || ![box.x, box.y, box.w, box.h].every((v) => Number.isFinite(Number(v)))) return null;
    const sx = W / (Number(box.vw) > 0 ? Number(box.vw) : W);
    const sy = Number(box.vh) > 0 ? H / Number(box.vh) : sx;
    let x = Number(box.x) * sx, y = Number(box.y) * sy, w = Number(box.w) * sx, h = Number(box.h) * sy;
    if (w < 2 || h < 2) { x -= 12; y -= 12; w = 24; h = 24; }
    const x0 = Math.max(0, Math.min(W - 2, x)), y0 = Math.max(0, Math.min(H - 2, y));
    const x1 = Math.max(x0 + 2, Math.min(W, x + w)), y1 = Math.max(y0 + 2, Math.min(H, y + h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  /** TR.desk when files can be written (installed app or demo simulator), else null. */
  M.desk = async () => {
    const d = TR.desk;
    if (!d || !d.ready || !d.fs) return null;
    try { const r = await d.ready; return (r && (r.available || r.demo)) || d.available || d.demo ? d : null; } catch { return null; }
  };
  M.cfg = async () => {
    try { if (TR.data?.cfg?.get) return (await TR.data.cfg.get()) || {}; } catch { /* fall back */ }
    try { return (TR.ui?.cfg && TR.ui.cfg()) || {}; } catch { return {}; }
  };
  /** {name, logo: Blob|null} of the client company (cfg logo or the preset baked in by the packaging skill). */
  M.client = async () => {
    const cfg = await M.cfg();
    const name = String(cfg.clientName || TR.preset?.clientName || '').trim();
    let logo = cfg.logoAssetId ? await M.blob(cfg.logoAssetId) : null;
    if (!logo && /^data:image\//.test(String(TR.preset?.logoDataUrl || ''))) logo = M.dataUrlToBlob(TR.preset.logoDataUrl);
    return { name, logo, cfg };
  };
  /** <Documentos>/Task REC, where Documentos is the person's real folder: OneDrive folder backup moves it to
   *  "OneDrive - <Empresa>\Documentos" on many office computers (TR.desk.knownFolders). Falls back to ~/Documents. */
  M.defaultDir = async () => {
    let docs = null;
    try { docs = (await TR.desk?.knownFolders?.())?.documents || null; } catch { docs = null; }
    docs = docs || '~/Documents';
    try { if (TR.desk?.path?.join) return TR.desk.path.join(docs, 'Task REC'); } catch { /* below */ }
    return docs.replace(/[\\/]+$/, '') + '/Task REC';
  };
  /** Destination folder for files of this task: task folder → default folder → <Documentos>/Task REC.
   *  The POP and the tutorial belong to the task, not to one client: a per-client "{{var}}" subfolder is left out. */
  M.destDir = async (task) => {
    const f = task?.destFolder;
    const p = f ? (TR.panel?.destBase ? TR.panel.destBase(f) : String(f.base || f.path || '').split(/[\\/]+(?=[^\\/]*\{\{)/)[0]) : '';
    if (p && !/\{\{/.test(p)) return p;
    const cfg = await M.cfg();
    const d = cfg.defaultFolder && (typeof cfg.defaultFolder === 'string' ? cfg.defaultFolder : cfg.defaultFolder.path);
    return d || (await M.defaultDir());
  };
  M.memberName = (id) => {
    if (!id) return '';
    try { const n = TR.auth?.memberName ? TR.auth.memberName(id) : ''; return /saiu da equipe|^O Task REC$/.test(n) ? '' : n; } catch { return ''; }
  };
  M.me = () => { try { return TR.auth?.current ? TR.auth.current() : null; } catch { return null; } };
  /** Task REC logo (#lg-taskrec) as standalone SVG markup, letters in `color`, red dot. */
  M.logoSvg = (color = '#111111') => {
    const sym = document.getElementById('lg-taskrec');
    if (!sym) return '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${sym.getAttribute('viewBox') || '0 0 846 216'}" color="${color}" fill="none">${sym.innerHTML}</svg>`;
  };
  M.logoDataUrl = (color) => { const s = M.logoSvg(color); return s ? 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(s))) : ''; };
  /** Offers a file to the person: `downloads` capability inside Claude, plain link elsewhere. */
  M.download = async (data, filename) => {
    const dl = TR.use ? await TR.use('downloads') : null;
    if (dl && typeof dl.save === 'function') {
      try { await dl.save({ filename, data }); return true; } catch (e) {
        if (e && e.code === 'declined') return false;
        TR.ui?.toast?.(e && e.code === 'rejected_extension' ? 'Este tipo de arquivo não pode ser baixado aqui.' : 'Não consegui baixar o arquivo agora.', { kind: 'err' });
        return false;
      }
    }
    if (window.claude) { TR.ui?.toast?.('Baixar arquivos não está disponível aqui. Abra o Task REC instalado no computador.', { kind: 'info' }); return false; }
    const blob = data instanceof Blob ? data : new Blob([data]);
    const u = URL.createObjectURL(blob);
    const a = TR.el('a', { href: u, download: filename, style: { display: 'none' } });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
    return true;
  };
  /** Uploads a Blob as an asset; null (and a warning) when it does not fit or the store refuses. */
  M.upload = async (blob, name, warnings) => {
    if (!blob || !TR.store?.uploadAsset) return null;
    try { return (await TR.store.uploadAsset(blob, name)).id; } catch (e) {
      console.warn('[media] upload', name, e?.code || e?.message || e);
      warnings?.push(e && e.code === 'too_large' ? 'upload_too_large' : 'upload');
      return null;
    }
  };
  M.friendly = (e) => {
    if (!e) return 'Algo deu errado. Tente de novo.';
    if (e.code === 'cancelled') return 'Parado.';
    // saving to the office's data (a Viewer's write, quota, too large…): the store's pt-BR explanation (PLAT-2/PLAT-9)
    if (typeof e.code === 'string' && /^(read_only|permission_denied|quota_exceeded|invalid_argument|resource_exhausted|revoked|too_large|unsupported_type|quota_or_state|store_unavailable)$/.test(e.code) && TR.store?.userMessage) return TR.store.userMessage(e);
    if (e.message && /[ãõçáéíóúê]|\bnão\b/i.test(e.message) && !/^[A-Z_]{3,}/.test(e.message)) return e.message;
    if (TR.ai?.errorText && e.code && !/^[A-Z]/.test(e.code)) return TR.ai.errorText(e.code);
    if (TR.desk?.friendlyError) return TR.desk.friendlyError(e);
    return 'Algo deu errado. Tente de novo.';
  };
  const today = () => TR.fmt?.date ? TR.fmt.date(Date.now()) : new Date().toLocaleDateString('pt-BR');
  const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
  M.hostOf = hostOf;

  /** Steps that go into the POP / video (cleaned steps; script steps when the task has none). */
  M.stepsOf = (task) => {
    const st = Array.isArray(task?.steps) && task.steps.length ? task.steps : Array.isArray(task?.script?.steps) ? task.script.steps : [];
    return st.filter((s) => s && typeof s === 'object' && !(s.action === 'wait' && !s.desc && !s.shotAssetId));
  };
  /** True when the step types or shows something that must not appear in the documents. */
  M.isSecretStep = (s) => !!(s && (s.secret || s.action === 'fillSecret' || /password|senha/i.test(`${s.target?.type || ''} ${s.target?.label || ''} ${s.target?.name || ''}`)));
  M.isSensitiveStep = (s, task) => {
    if (M.isSecretStep(s)) return true;
    const m = /\{\{\s*([\w.-]+)\s*\}\}/.exec(String(s?.value || ''));
    if (!m) return false;
    const v = (task?.vars || []).find((x) => x && x.name === m[1]);
    return !!v && ['cpf', 'cnpj'].includes(v.kind);
  };
  /** "{{cnpj}}" → "o CNPJ do cliente" (label of the variable). */
  M.varText = (value, task) => String(value ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, n) => {
    const v = (task?.vars || []).find((x) => x && x.name === n);
    return v?.label ? v.label : n;
  });
  M.targetName = (s) => String(s?.target?.name || s?.target?.label || s?.target?.text || s?.target?.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  /** Imperative sentence for a step without description (pt-BR). */
  M.stepTitle = (s, task) => {
    const d = String(s?.desc || '').trim();
    if (d) return d.charAt(0).toUpperCase() + d.slice(1);
    const n = M.targetName(s); const q = n ? `“${n}”` : 'no lugar indicado';
    switch (s?.action) {
      case 'goto': return `Abra o site ${hostOf(s.url) || s.url || ''}`.trim();
      case 'click': return `Clique em ${q}`;
      case 'fill': return `Preencha ${q}` + (s.value ? ` com ${/\{\{/.test(s.value) ? M.varText(s.value, task) : '“' + String(s.value).slice(0, 40) + '”'}` : '');
      case 'fillSecret': return `Preencha ${q} com a senha (vem do cofre)`;
      case 'select': return `Escolha ${s.value ? '“' + M.varText(s.value, task) + '”' : 'a opção'} em ${q}`;
      case 'check': return `Marque ${q}`;
      case 'press': return `Aperte a tecla ${s.key || s.value || 'Enter'}`;
      case 'download': return `Baixe o arquivo em ${q}`;
      case 'upload': return `Envie o arquivo em ${q}`;
      case 'human': return s.human?.message || 'Faça a verificação pedida pelo site';
      case 'checkpoint': return 'Confira se a página certa abriu';
      default: return 'Siga para o próximo passo';
    }
  };
  const ACCESS_LABEL = { none: '', login: 'Login com usuário e senha (a senha fica no cofre; o Task REC digita sozinho)', govbr: 'Conta gov.br (CPF e senha no cofre; o código de verificação é pedido na hora)', 'cert-a1': 'Certificado digital A1 (arquivo .pfx neste computador; a senha fica no cofre)', 'cert-a3': 'Certificado digital A3 (token ou cartão; o Windows pede o PIN e você digita)' };
  M.accessLabel = (a) => ACCESS_LABEL[a?.kind] || '';

  /* ================================================================== annotation */
  const busyGrid = (canvas) => {
    const W = canvas.width, H = canvas.height;
    const gw = 120, gh = Math.max(2, Math.round(gw * H / W));
    const c = M.canvas(gw, gh); const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(canvas, 0, 0, gw, gh);
    let d; try { d = g.getImageData(0, 0, gw, gh).data; } catch { return null; }
    const L = new Float32Array(gw * gh);
    for (let i = 0; i < gw * gh; i++) L[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
    const B = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const i = y * gw + x; const l = L[i];
      const r = x + 1 < gw ? L[i + 1] : l, dn = y + 1 < gh ? L[i + gw] : l, lf = x > 0 ? L[i - 1] : l, up = y > 0 ? L[i - gw] : l;
      B[i] = Math.min(1, (Math.abs(l - r) + Math.abs(l - dn) + Math.abs(l - lf) + Math.abs(l - up)) * 1.6);
    }
    return { at(px, py) {
      const x = Math.max(0, Math.min(gw - 1, Math.floor(px / W * gw))), y = Math.max(0, Math.min(gh - 1, Math.floor(py / H * gh)));
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) { s += B[yy * gw + xx]; n++; } }
      return s / n;
    } };
  };
  const DIRS = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
  /** Picks where the badge goes: the emptiest side with room. → {ax, ay, tx, ty, dx, dy} | null */
  function placeArrow(canvas, r, u) {
    const W = canvas.width, H = canvas.height;
    const grid = busyGrid(canvas);
    const R = 17 * u, margin = R + 6 * u;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    let best = null;
    for (const lenK of [1, 0.65, 0.4]) {
      const L = Math.max(60 * u, Math.min(150 * u, Math.min(W, H) * 0.17)) * lenK;
      for (const [dxr, dyr] of DIRS) {
        const n = Math.hypot(dxr, dyr); const dx = dxr / n, dy = dyr / n;
        const ax = dxr > 0 ? r.x + r.w : dxr < 0 ? r.x : cx;
        const ay = dyr > 0 ? r.y + r.h : dyr < 0 ? r.y : cy;
        const tx = ax + dx * L, ty = ay + dy * L;
        if (tx < margin || ty < margin || tx > W - margin || ty > H - margin) continue;
        let cost = 0;
        if (grid) {
          for (let k = 2; k <= 10; k++) cost += grid.at(ax + dx * L * k / 10, ay + dy * L * k / 10) / 9;
          const pts = [[0, 0], [R, 0], [-R, 0], [0, R], [0, -R]];
          cost += pts.reduce((s, [ox, oy]) => s + grid.at(tx + ox, ty + oy), 0) / pts.length * 1.4;
        }
        if (dxr === 0 || dyr === 0) cost += 0.05; // diagonals read better (approved mockup)
        if (dyr < 0) cost += 0.02;
        if (!best || cost < best.cost) best = { cost, ax, ay, tx, ty, dx, dy };
      }
      if (best) return best;
    }
    return null;
  }
  function roundRectPath(ctx, x, y, w, h, rad) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, rad); else ctx.rect(x, y, w, h);
  }
  function obscure(ctx, r) {
    const x = Math.round(r.x + 2), y = Math.round(r.y + 2), w = Math.round(r.w - 4), h = Math.round(r.h - 4);
    if (w < 4 || h < 4) return;
    const s = Math.max(4, Math.round(Math.min(w, h) / 3));
    const t = M.canvas(Math.max(1, Math.round(w / s)), Math.max(1, Math.round(h / s)));
    const g = t.getContext('2d'); g.drawImage(ctx.canvas, x, y, w, h, 0, 0, t.width, t.height);
    ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(t, 0, 0, t.width, t.height, x, y, w, h); ctx.restore();
  }
  /** Draws rectangle + arrow + badge on a canvas that already holds the screenshot. r = image px. */
  function drawAnnotation(canvas, r, n, o = {}) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    // o.unit: scale of the marks (1 = a 1280 px screenshot shown at full size); the POP crops pass a larger unit
    // because they are printed at ~half width.
    const u = o.unit > 0 ? Math.min(3, o.unit) : Math.max(0.7, Math.min(2.4, W / 1280));
    const label = String(n ?? '');
    if (!r) { // no element: badge in the top-left corner
      badge(ctx, 30 * u, 30 * u, 17 * u, label, u);
      return canvas;
    }
    if (o.blur) obscure(ctx, r);
    const lw = Math.max(3, Math.min(8, Math.round(3.5 * u)));
    const pad = 4 * u;
    const big = r.w * r.h > W * H * 0.5;
    const R = { x: Math.max(lw / 2, r.x - pad), y: Math.max(lw / 2, r.y - pad) };
    R.w = Math.min(W - lw / 2, r.x + r.w + pad) - R.x; R.h = Math.min(H - lw / 2, r.y + r.h + pad) - R.y;
    ctx.save();
    ctx.lineJoin = 'round';
    roundRectPath(ctx, R.x, R.y, R.w, R.h, 6 * u); ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = lw + 3 * u; ctx.stroke();
    roundRectPath(ctx, R.x, R.y, R.w, R.h, 6 * u); ctx.strokeStyle = RED; ctx.lineWidth = lw; ctx.stroke();
    ctx.restore();
    const p = big ? null : placeArrow(canvas, R, u);
    if (!p) { badge(ctx, Math.min(W - 20 * u, R.x + 22 * u), Math.min(H - 20 * u, R.y + 22 * u), 17 * u, label, u); return canvas; }
    const gap = 5 * u, Rb = 17 * u;
    const hx = p.ax + p.dx * gap, hy = p.ay + p.dy * gap; // arrow tip (near the rectangle)
    const sx = p.tx - p.dx * (Rb + 2 * u), sy = p.ty - p.dy * (Rb + 2 * u); // arrow start (at the badge)
    const head = 16 * u, hw = 9 * u;
    const bx = hx + p.dx * head, by = hy + p.dy * head; // base of the head
    const px = -p.dy, py = p.dx;
    const shaft = (color, width) => { ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(bx, by); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.stroke(); };
    const tip = (color, grow) => {
      ctx.beginPath();
      ctx.moveTo(hx - p.dx * grow, hy - p.dy * grow);
      ctx.lineTo(bx + px * (hw + grow) + p.dx * grow * 0.5, by + py * (hw + grow) + p.dy * grow * 0.5);
      ctx.lineTo(bx - px * (hw + grow) + p.dx * grow * 0.5, by - py * (hw + grow) + p.dy * grow * 0.5);
      ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    };
    ctx.save();
    shaft('rgba(255,255,255,.92)', 4.5 * u + 3 * u); tip('rgba(255,255,255,.92)', 2.2 * u);
    shaft(RED, 4.5 * u); tip(RED, 0);
    ctx.restore();
    badge(ctx, p.tx, p.ty, Rb, label, u);
    return canvas;
  }
  function badge(ctx, x, y, R, label, u) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = 6 * u; ctx.shadowOffsetY = 2 * u;
    ctx.beginPath(); ctx.arc(x, y, R + 2.5 * u, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.fillStyle = RED; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const fs = Math.round(R * (label.length > 2 ? 0.8 : label.length > 1 ? 1 : 1.12));
    ctx.font = `700 ${fs}px Inter, "Segoe UI", Roboto, Arial, sans-serif`;
    ctx.fillText(label, x, y + 0.5 * u);
    ctx.restore();
  }
  /** Public: annotated copy of a screenshot (PNG unless {type}). */
  async function annotate(blob, box, n, o = {}) {
    const img = await M.image(blob);
    if (!img) throw M.err('image_failed', 'Não consegui abrir a imagem do passo.');
    const { w, h } = M.size(img);
    const c = M.canvas(w, h); c.getContext('2d').drawImage(img, 0, 0);
    drawAnnotation(c, M.boxPx(box, w, h), n, o);
    return M.toBlob(c, o.type || 'image/png', o.quality);
  }
  /** Crops the screenshot around the element ("recortada no que interessa"), then annotates. → canvas */
  async function shotFor(blob, step, n, task) {
    const img = await M.image(blob);
    if (!img) return null;
    const { w: W, h: H } = M.size(img);
    const r = M.boxPx(step.box, W, H);
    let cx = 0, cy = 0, cw = W, ch = H;
    if (r && W >= 700) {
      cw = Math.min(W, Math.max(W * 0.64, r.w * 2.2));
      ch = Math.min(H, cw * H / W);
      if (r.h * 1.5 > ch) { ch = Math.min(H, r.h * 1.6); cw = Math.min(W, ch * W / H); }
      cx = Math.max(0, Math.min(W - cw, r.x + r.w / 2 - cw / 2));
      cy = Math.max(0, Math.min(H - ch, r.y + r.h / 2 - ch / 2));
    }
    const scale = Math.min(1, 1100 / cw);
    const c = M.canvas(cw * scale, ch * scale);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(img, cx, cy, cw, ch, 0, 0, c.width, c.height);
    const rr = r ? { x: (r.x - cx) * scale, y: (r.y - cy) * scale, w: r.w * scale, h: r.h * scale } : null;
    // shown at ~56% of the A4 text width (≈ 420 css px): marks sized for that, not for the source pixels
    drawAnnotation(c, rr, n, { blur: M.isSensitiveStep(step, task), unit: Math.max(0.9, c.width / 620) });
    return c;
  }

  /* ================================================================== POP code, area, people */
  const AREA_CODES = { contabil: 'CTB', contabilidade: 'CTB', fiscal: 'FIS', dp: 'DP', 'departamento-pessoal': 'DP', pessoal: 'DP', rh: 'RH',
    'recursos-humanos': 'RH', financeiro: 'FIN', administrativo: 'ADM', juridico: 'JUR', comercial: 'COM', compras: 'CMP', estoque: 'EST',
    societario: 'SOC', legalizacao: 'LEG', tributario: 'TRB', faturamento: 'FAT', ti: 'TI', vendas: 'VEN', logistica: 'LOG', diretoria: 'DIR',
    atendimento: 'ATD', cobranca: 'COB', 'contas-a-pagar': 'CAP', 'contas-a-receber': 'CAR', geral: 'GER' };
  const STOPW = new Set(['de', 'do', 'da', 'dos', 'das', 'e', 'em', 'a', 'o']);
  const areaCode = (name) => {
    const s = TR.slug ? TR.slug(name) : String(name || '').toLowerCase();
    if (!s) return 'GER';
    if (AREA_CODES[s]) return AREA_CODES[s];
    const words = s.split('-').filter((w) => w && !STOPW.has(w));
    if (words.length >= 2) return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
    const w = (words[0] || s).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cons = w[0] + w.slice(1).replace(/[AEIOU]/g, '');
    return (cons.length >= 3 ? cons : w).slice(0, 3) || 'GER';
  };
  async function areaOf(task) {
    if (!task?.areaId) return null;
    try { if (TR.data?.areas?.get) return await TR.data.areas.get(task.areaId); } catch { /* next */ }
    try { if (TR.store?.get) return await TR.store.get('areas/' + task.areaId); } catch { /* none */ }
    return null;
  }
  async function popCode(task, area) {
    if (typeof task?.pop?.code === 'string' && /^POP-[A-Z0-9]{1,6}-\d{1,5}$/.test(task.pop.code)) return task.pop.code;
    const a = area === undefined ? await areaOf(task) : area;
    const prefix = `POP-${areaCode(a?.name || '')}-`;
    let max = 0;
    if (task?.areaId && TR.data?.tasks?.list) {
      for (const opt of [{}, { archived: true }]) {
        try {
          for (const t of (await TR.data.tasks.list(task.areaId, opt)) || []) {
            const m = t && t.id !== task.id && typeof t.pop?.code === 'string' && t.pop.code.startsWith(prefix) ? /(\d+)$/.exec(t.pop.code) : null;
            if (m) max = Math.max(max, Number(m[1]));
          }
        } catch { /* ignore */ }
      }
    }
    return prefix + String(max + 1).padStart(3, '0');
  }

  /* ================================================================== text (Claude or local) */
  const POP_PROMPT = `Você escreve POPs (Procedimento Operacional Padrão) em português do Brasil para o Task REC, um sistema que grava e executa tarefas em sites. Quem lê tem pouca familiaridade com tecnologia: escreva como um professor paciente.

REGRAS
- Frases curtas, palavras do dia a dia. Termo técnico só com explicação entre parênteses.
- Instruções no imperativo ("Clique em…", "Digite…", "Escolha…"), com o nome do botão ou campo entre aspas curvas (“ ”).
- Use só o que está nos dados. Não invente passos, sistemas, pessoas nem dados.
- Nunca escreva senhas, PINs, códigos nem valores de exemplo de CPF ou CNPJ. Quando o passo usa um dado que muda a cada vez, diga o nome do dado (por exemplo "o CNPJ do cliente").
- Passos marcados "secreto" usam a senha guardada no cofre: diga que o Task REC digita sozinho e que ninguém precisa ver a senha.
- Passos marcados "pessoa" são feitos pela pessoa (CAPTCHA, código, token): explique o que ela faz e que depois clica em “Já resolvi”.
- "titulo" de cada passo: a instrução curta (até 70 caracteres). "instrucao": 1 ou 2 frases dizendo onde fica e o que fazer. "resultado": o que a pessoa vê quando deu certo. "atencao": só se houver um cuidado real, senão "".
- Mantenha exatamente um item em "passos" para cada passo dos dados, na mesma ordem e com o mesmo "n".

Responda só com JSON neste formato:
{"objetivo":"…","aplicacao":"…","responsaveis":{"executa":"…","acompanha":"…","aprova":"…"},"definicoes":[{"termo":"CND","significado":"…"}],"materiais":["…"],"passos":[{"n":1,"titulo":"…","instrucao":"…","resultado":"…","atencao":""}],"resultado":"…","registros":"…","atencao":["…"]}

DADOS DA TAREFA (JSON):
`;
  function promptData(task, area, steps) {
    const vars = (task.vars || []).filter(Boolean).map((v) => ({ nome: v.name, rotulo: v.label || v.name, tipo: v.kind || 'text' }));
    return {
      titulo: M.title(task),
      objetivo: String(task.objective || '').slice(0, 800),
      descricao: String(task.descFull || task.desc2 || '').slice(0, 1200),
      area: area?.name || '',
      site: task.startUrl || task.script?.startUrl || '',
      forma: task.method === 'descobrir' ? 'O Claude descobriu sozinho' : 'A pessoa mostrou como faz',
      acesso: M.accessLabel(task.access) || 'Sem login',
      dadosQueMudam: vars,
      arquivosModelo: (task.templates || []).filter(Boolean).map((t) => ({ nome: t.name, resumo: String(t.summary || '').slice(0, 300) })),
      pastaDeDestino: task.destFolder ? (task.destFolder.label || task.destFolder.path || '') : '',
      nomeDoArquivo: task.fileNamePattern || task.script?.output?.fileName || '',
      saida: task.script?.output?.kind || '',
      passos: steps.map((s, i) => {
        const secret = M.isSecretStep(s);
        const o = { n: i + 1, acao: s.action || '', descricao: String(s.desc || '').slice(0, 300), alvo: M.targetName(s), site: hostOf(s.url) };
        if (secret) o.secreto = true;
        else if (s.value != null && s.value !== '') o.valor = /\{\{/.test(String(s.value)) ? M.varText(s.value, task) : String(s.value).slice(0, 80);
        if (s.action === 'human' || s.human) { o.pessoa = true; o.oQueAPessoaFaz = String(s.human?.message || '').slice(0, 200); }
        if (s.optional) o.opcional = true;
        return o;
      }),
    };
  }
  const str = (v, max = 1200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const list = (v, max = 14) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : x && (x.texto || x.text || x.item || x.descricao)) || '').map((x) => str(String(x), 400)).filter(Boolean).slice(0, max) : []);
  function localSections(task, area, steps, people) {
    const host = hostOf(task.startUrl || task.script?.startUrl || '');
    const mats = [];
    if (host) mats.push(`Acesso ao site ${host}`);
    const acc = M.accessLabel(task.access); if (acc) mats.push(acc);
    for (const t of task.templates || []) if (t?.name) mats.push(`Arquivo modelo “${t.name}”` + (t.summary ? ` — ${str(t.summary, 160)}` : ''));
    if (task.destFolder) mats.push(`Acesso à pasta de destino ${task.destFolder.label || task.destFolder.path}`);
    const vars = (task.vars || []).filter((v) => v && (v.label || v.name));
    if (vars.length) mats.push('Dados de cada execução: ' + vars.map((v) => v.label || v.name).join(', '));
    const out = task.fileNamePattern || task.script?.output?.fileName;
    return {
      objetivo: str(task.objective) || str(task.descFull) || `Fazer a tarefa “${M.title(task)}” sempre do mesmo jeito, com o Task REC.`,
      aplicacao: [area?.name ? `Área ${area.name}.` : '', host ? `Site ${host}.` : '', 'Vale para cada vez que a tarefa for executada, para um cliente ou para vários.'].filter(Boolean).join(' '),
      responsaveis: { executa: 'Task REC (automático), com a pessoa quando o site pedir uma verificação', acompanha: people.author || 'Quem executa a tarefa', aprova: '' },
      definicoes: [],
      materiais: mats,
      passos: steps.map((s) => ({ titulo: M.stepTitle(s, task), instrucao: '', resultado: '', atencao: '' })),
      resultado: out ? `O arquivo fica salvo ${task.destFolder ? 'em ' + (task.destFolder.label || task.destFolder.path) : 'na pasta escolhida'}, com o nome “${M.varText(out, task)}”.` : 'A tarefa termina com o resultado mostrado no último passo.',
      registros: 'Cada execução fica registrada no Task REC (quem executou, quando e o resultado).',
      atencao: [
        'Se o site pedir CAPTCHA, código ou certificado, o Task REC chama você: resolva na tela ao vivo e clique em “Já resolvi”.',
        'Se o site mudar e um passo não for encontrado, o Task REC tenta achar o caminho sozinho. Se não conseguir, avise quem gravou a tarefa para regravar só aquele passo.',
        'Senhas nunca aparecem neste documento: elas ficam no cofre e o Task REC digita sozinho.',
      ],
    };
  }
  function mergeSections(raw, local, steps) {
    const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const rs = s.responsaveis && typeof s.responsaveis === 'object' ? s.responsaveis : {};
    const ai = Array.isArray(s.passos) ? s.passos.filter((p) => p && typeof p === 'object') : [];
    return {
      objetivo: str(s.objetivo) || local.objetivo,
      aplicacao: str(s.aplicacao) || local.aplicacao,
      responsaveis: { executa: str(rs.executa, 200) || local.responsaveis.executa, acompanha: str(rs.acompanha, 200) || local.responsaveis.acompanha, aprova: str(rs.aprova, 200) },
      definicoes: (Array.isArray(s.definicoes) ? s.definicoes : []).map((d) => d && ({ termo: str(d.termo, 40), significado: str(d.significado, 300) })).filter((d) => d && d.termo && d.significado).slice(0, 12),
      materiais: list(s.materiais).length ? list(s.materiais) : local.materiais,
      passos: steps.map((_, i) => {
        const a = ai.find((p) => Number(p.n) === i + 1) || ai[i] || {};
        return { titulo: str(a.titulo, 160) || local.passos[i].titulo, instrucao: str(a.instrucao, 700), resultado: str(a.resultado, 400), atencao: str(a.atencao, 400) };
      }),
      resultado: str(s.resultado) || local.resultado,
      registros: str(s.registros) || local.registros,
      atencao: list(s.atencao).length ? list(s.atencao) : local.atencao,
    };
  }
  async function writeSections(task, area, steps, people, signal) {
    const local = localSections(task, area, steps, people);
    let ok = false;
    try { ok = !!(TR.ai && (await TR.ai.available())); } catch { ok = false; }
    if (!ok) return { sections: local, ai: false, note: 'Escrevi o POP com as descrições gravadas (o Claude não está disponível aqui).' };
    try {
      const raw = await TR.ai.ask({ kind: 'pop.text', json: true, input: POP_PROMPT + JSON.stringify(promptData(task, area, steps), null, 1), signal });
      return { sections: mergeSections(raw, local, steps), ai: true, note: '' };
    } catch (e) {
      if (M.isCancel(e) || signal?.aborted) throw M.err('cancelled', 'Parado.');
      console.warn('[pop] pop.text', e?.code || e);
      return { sections: local, ai: false, note: `Escrevi o POP com as descrições gravadas, porque o Claude não respondeu agora (${TR.ai?.errorText ? TR.ai.errorText(e?.code) : 'erro'})` };
    }
  }

  /* ================================================================== the document */
  const DOC_CSS = `
.trp-doc{color:#1d1d1f;background:#fff;font:10pt/1.5 Inter,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;text-align:left}
.trp-doc *{box-sizing:border-box}
.trp-doc .pd-brand{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;margin:0 0 8px;color:#777;font-size:7.5pt;letter-spacing:.02em}
.trp-doc .pd-brand img{height:20px;width:auto;display:block}
.trp-doc .pd-brand span{display:block;text-align:right;margin-top:2px}
.trp-doc table{border-collapse:collapse;width:100%}
.trp-doc .pd-head{margin:0 0 16px;table-layout:fixed}
.trp-doc .pd-head td{border:1px solid #2b2b2b;padding:7px 10px;vertical-align:middle;font-size:9pt;line-height:1.35}
.trp-doc .pd-head .pd-logo{width:25%;text-align:center}
.trp-doc .pd-logo img{max-width:100%;max-height:56px;object-fit:contain;display:inline-block;vertical-align:middle}
.trp-doc .pd-logo b{display:block;font-size:10.5pt;line-height:1.25}
.trp-doc .pd-kind{text-align:center;font-weight:700;font-size:10pt;letter-spacing:.02em}
.trp-doc .pd-title{text-align:center;font-weight:700;font-size:12.5pt;line-height:1.3}
.trp-doc .pd-meta{width:28%}
.trp-doc .pd-meta b{font-weight:700}
.trp-doc h2{font-size:11pt;line-height:1.3;margin:15px 0 4px;font-weight:700;color:#111;break-after:avoid;page-break-after:avoid}
.trp-doc p{margin:0 0 6px}
.trp-doc ul{margin:2px 0 6px;padding-left:18px}
.trp-doc li{margin:1px 0}
.trp-doc .pd-grid{font-size:9pt;margin:4px 0 6px}
.trp-doc .pd-grid th,.trp-doc .pd-grid td{border:1px solid #b9b9b9;padding:5px 8px;text-align:left;vertical-align:top}
.trp-doc .pd-grid th{background:#f2f2f2;font-weight:600;width:22%}
.trp-doc .pd-grid.pd-hist th{width:auto}
.trp-doc .pd-step{display:grid;grid-template-columns:56% 1fr;gap:16px;margin:8px 0 16px;break-inside:avoid;page-break-inside:avoid;align-items:start}
.trp-doc .pd-step.pd-noimg{grid-template-columns:1fr}
.trp-doc .pd-shot{border:1px solid #d3d3d3;border-radius:4px;overflow:hidden;background:#f4f4f4;margin:0}
.trp-doc .pd-shot img{display:block;width:100%;height:auto}
.trp-doc .pd-sttl{font-weight:700;font-size:10.5pt;line-height:1.35;margin:0 0 4px;color:#111}
.trp-doc .pd-ins{margin:0 0 4px}
.trp-doc .pd-ok{background:#edf6ef;border-left:3px solid #1f7a46;padding:5px 9px;margin-top:7px;font-size:9pt}
.trp-doc .pd-note{border-left:3px solid #d99a1e;background:#fff7e6;padding:5px 9px;margin-top:7px;font-size:9pt}
.trp-doc .pd-safe{border-left:3px solid #555;background:#f3f3f3;padding:5px 9px;margin-top:7px;font-size:9pt}
.trp-doc .pd-att{color:#5f5f5f;font-size:8.8pt;margin-top:6px}
.trp-doc .pd-sign{display:grid;grid-template-columns:1fr 1fr 1fr;gap:18px;margin-top:30px;break-inside:avoid;page-break-inside:avoid}
.trp-doc .pd-sign div{border-top:1px solid #333;padding-top:4px;font-size:8.5pt;color:#444}
.trp-doc .pd-foot{margin-top:18px;padding-top:6px;border-top:1px solid #ddd;color:#888;font-size:7.5pt;display:flex;justify-content:space-between;gap:10px}
.trp-doc .pd-muted{color:#777}
`;
  const ensureDocCss = () => {
    if (document.getElementById('trp-doc-css')) return;
    document.head.append(TR.el('style', { id: 'trp-doc-css', text: DOC_CSS }));
  };
  const nextRevision = () => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };
  const vv = (n) => String(n || 1).padStart(2, '0');

  /** Builds the print document. shots[i] = data URL (or null) for steps[i]. */
  async function compose(task, o = {}) {
    const steps = o.steps || M.stepsOf(task);
    const meta = o.meta || {};
    const area = meta.area === undefined ? await areaOf(task) : meta.area;
    const client = meta.client || (await M.client());
    const people = meta.people || { author: M.memberName(task.createdBy) || M.me()?.name || '' };
    const sections = o.sections || localSections(task, area, steps, people);
    const code = meta.code || (await popCode(task, area));
    const version = meta.version || 1;
    const date = meta.date || today();
    const history = Array.isArray(meta.history) && meta.history.length ? meta.history : [{ v: version, at: Date.now(), by: people.author || 'Task REC', what: 'Emissão inicial' }];
    const shots = o.shots || [];
    const logoUrl = client.logo ? await M.blobToDataUrl(client.logo).catch(() => '') : '';
    const taskRec = M.logoDataUrl('#111111');
    const title = M.title(task);
    const n = { i: 0 }; const h = (t) => `<h2>${++n.i}. ${esc(t)}</h2>`;
    const lis = (arr) => `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    const rs = sections.responsaveis || {};
    const parts = [];
    parts.push(`<div class="pd-brand"><span>${logoUrl ? esc(client.name || '') : '' /* without a logo the name is already in the header */}</span><div>${taskRec ? `<img src="${taskRec}" alt="Task REC">` : '<b>Task REC</b>'}<span>Documento gerado pelo Task REC</span></div></div>`);
    parts.push(`<table class="pd-head"><tbody>
<tr><td class="pd-logo" rowspan="2">${logoUrl ? `<img src="${logoUrl}" alt="${esc(client.name || 'Logo da empresa')}">` : `<b>${esc(client.name || 'Empresa')}</b>`}</td><td class="pd-kind">PROCEDIMENTO OPERACIONAL PADRÃO</td><td class="pd-meta">Código: <b>${esc(code)}</b></td></tr>
<tr><td class="pd-title">${esc(title)}</td><td class="pd-meta">Versão ${esc(vv(version))} · Emissão ${esc(date)}<br><span class="pd-muted">${esc(area?.name ? 'Área: ' + area.name : '')}</span></td></tr>
<tr><td colspan="2">Elaborado por: ${esc(people.author ? people.author + ' com o Task REC' : 'Task REC')} · Aprovado por: <span class="pd-muted">______________________</span></td><td class="pd-meta">Próxima revisão: ${esc(nextRevision())}</td></tr>
</tbody></table>`);
    parts.push(h('Objetivo') + `<p>${esc(sections.objetivo)}</p>`);
    parts.push(h('Campo de aplicação') + `<p>${esc(sections.aplicacao)}</p>`);
    parts.push(h('Responsáveis') + `<table class="pd-grid"><tbody><tr><th>Executa</th><td>${esc(rs.executa || '')}</td></tr><tr><th>Acompanha</th><td>${esc(rs.acompanha || '')}</td></tr><tr><th>Aprova</th><td>${esc(rs.aprova || '') || '&nbsp;'}</td></tr></tbody></table>`);
    if (sections.definicoes?.length) parts.push(h('Definições e siglas') + `<table class="pd-grid"><tbody>${sections.definicoes.map((d) => `<tr><th>${esc(d.termo)}</th><td>${esc(d.significado)}</td></tr>`).join('')}</tbody></table>`);
    parts.push(h('Pré-requisitos e materiais') + (sections.materiais?.length ? lis(sections.materiais) : '<p>Nenhum material especial.</p>'));
    const stepHtml = steps.map((s, i) => {
      const p = sections.passos?.[i] || { titulo: M.stepTitle(s, task) };
      const img = shots[i];
      const notes = [];
      if (p.instrucao) notes.push(`<p class="pd-ins">${esc(p.instrucao)}</p>`);
      if (p.resultado) notes.push(`<div class="pd-ok"><b>Resultado esperado:</b> ${esc(p.resultado)}</div>`);
      if (s.action === 'human' || s.human) notes.push(`<div class="pd-note"><b>Este passo é com você:</b> ${esc(s.human?.message || 'faça a verificação que o site pedir')} Depois clique em “Já resolvi”.</div>`);
      if (M.isSecretStep(s)) notes.push('<div class="pd-safe"><b>Senha:</b> vem do cofre. O Task REC digita sozinho; ninguém precisa ver nem anotar a senha.</div>');
      if (p.atencao) notes.push(`<div class="pd-att"><b>Atenção:</b> ${esc(p.atencao)}</div>`);
      return `<div class="pd-step${img ? '' : ' pd-noimg'}">${img ? `<figure class="pd-shot"><img src="${img}" alt="Tela do passo ${i + 1}"></figure>` : ''}<div><div class="pd-sttl">Passo ${i + 1} — ${esc(p.titulo)}</div>${notes.join('')}</div></div>`;
    }).join('');
    parts.push(h('Descrição das atividades') + (steps.length ? stepHtml : '<p>Os passos ainda não foram gravados.</p>'));
    parts.push(h('Pontos de atenção e o que fazer se der erro') + lis(sections.atencao || []));
    parts.push(h('Resultado esperado e registros') + `<p>${esc(sections.resultado)}</p>${sections.registros ? `<p>${esc(sections.registros)}</p>` : ''}`);
    parts.push(h('Histórico de revisões') + `<table class="pd-grid pd-hist"><thead><tr><th>Versão</th><th>Data</th><th>O que mudou</th><th>Por</th></tr></thead><tbody>${history.map((x) => `<tr><td>${esc(vv(x.v))}</td><td>${esc(x.at ? (TR.fmt?.date ? TR.fmt.date(x.at) : '') : '')}</td><td>${esc(x.what || '')}</td><td>${esc(x.by || '')}</td></tr>`).join('')}</tbody></table>`
      + '<div class="pd-sign"><div>Elaborado por</div><div>Aprovado por</div><div>Data da aprovação</div></div>');
    parts.push(`<div class="pd-foot"><span>${esc(code)} · versão ${esc(vv(version))} · ${esc(title)}</span><span>Task REC · uma solução AIA TECH</span></div>`);
    const foot = `${code} · versão ${vv(version)}`.replace(/[^\p{L}\p{N} ·.\-]/gu, ''); // goes inside CSS content:""
    return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(`POP - ${title}`)}</title>
<meta name="generator" content="Task REC ${esc(TR.version || '')}">
<style>
@page{size:A4;margin:14mm 13mm 16mm;@bottom-right{content:"Página " counter(page) " de " counter(pages);font:8pt Inter,"Segoe UI",Arial,sans-serif;color:#777}@bottom-left{content:"${foot}";font:8pt Inter,"Segoe UI",Arial,sans-serif;color:#777}}
html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media screen{body{background:#e9e9e9}.trp-doc{max-width:820px;margin:24px auto;padding:30px 36px;box-shadow:0 2px 14px rgba(0,0,0,.15)}}
${DOC_CSS}
</style></head>
<body><div class="trp-doc">
${parts.join('\n')}
</div></body></html>`;
  }

  /* ================================================================== loader ("Criando POP") */
  const STAGES = [
    ['steps', 'Organizando passos'],
    ['shots', 'Marcando as telas'],
    ['text', 'Escrevendo instruções'],
    ['doc', 'Montando o documento'],
    ['pdf', 'Salvando o PDF'],
  ];
  const STAGE_LABEL = Object.fromEntries([...STAGES, ['upload', 'Guardando no painel'], ['done', 'POP pronto']]);
  function loader(container) {
    const el = TR.el('div', { class: 'trp-loader', role: 'status', 'aria-live': 'polite' });
    const spin = TR.el('span', { class: 'spinner lg', 'aria-hidden': 'true' });
    const head = TR.el('div', { class: 'trp-ld-title', html: TR.ui?.dots ? TR.ui.dots('Criando POP') : TR.html`Criando POP<span class="dots"><i></i><i></i><i></i></span>` });
    const ul = TR.el('div', { class: 'trp-ld-steps' });
    const rows = STAGES.map(([k, label]) => { const r = TR.el('span', { class: 'trp-ld-row', dataset: { k } }, TR.el('i', { class: 'trp-ld-ck', 'aria-hidden': 'true', text: '✓' }), TR.el('span', { text: label })); ul.append(r); return r; });
    const sub = TR.el('div', { class: 'trp-ld-sub' });
    el.append(spin, TR.el('div', { class: 'trp-ld-body' }, head, ul, sub));
    if (container) container.append(el);
    const api = {
      el,
      update(p) {
        const idx = STAGES.findIndex(([k]) => k === p?.stage);
        const cur = idx < 0 ? (p?.stage === 'upload' || p?.stage === 'done' ? STAGES.length : -1) : idx;
        if (cur >= 0) rows.forEach((r, i) => { r.classList.toggle('done', i < cur); r.classList.toggle('now', i === cur); });
        sub.textContent = p?.detail || '';
      },
      done(text) {
        el.classList.add('ok');
        rows.forEach((r) => { r.classList.add('done'); r.classList.remove('now'); });
        spin.replaceWith(TR.el('span', { class: 'trp-ld-okicon', 'aria-hidden': 'true', html: TR.ui?.icon ? TR.ui.icon('check') : '✓' }));
        head.textContent = text || 'POP criado';
        sub.textContent = '';
      },
      fail(text) {
        el.classList.add('err');
        spin.remove();
        head.textContent = 'Não consegui criar o POP';
        sub.textContent = text || '';
      },
      remove() { el.remove(); },
    };
    return api;
  }
  function loaderModal() {
    const box = TR.el('div');
    const ld = loader(box);
    const m = TR.ui?.modal ? TR.ui.modal({ body: box, width: 380, dismissable: false, cls: 'trp-ld-modal' }) : null;
    return { ...ld, done(t) { ld.done(t); setTimeout(() => m?.close(), 900); }, fail(t) { ld.fail(t); setTimeout(() => m?.close(), 2400); }, remove() { m?.close(); } };
  }

  /* ================================================================== create */
  const cache = new Map(); // taskId → {html, version, pdfPath}
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

  async function savePdf(task, html, warnings, signal) {
    const desk = await M.desk();
    if (!desk) return null;
    const title = M.safeName(M.title(task));
    let tmp = null;
    try {
      tmp = await desk.fs.tmpFile('pop.html');
      await desk.fs.writeText(tmp, html);
      M.checkAbort(signal);
      const dirs = [await M.destDir(task)];
      const fallback = await M.defaultDir();
      if (!dirs.includes(fallback)) dirs.push(fallback);
      let lastErr = null;
      for (const dir of dirs) {
        try {
          const full = await desk.fs.ensureDir(dir);
          const pdfPath = desk.fs.join(full, `POP - ${title}.pdf`);
          const r = await desk.engine.call('pdf.render', { htmlPath: tmp, pdfPath }, { timeout: 180000, signal });
          if (dir !== dirs[0]) warnings.push('pdf_fallback_folder');
          return (r && r.pdfPath) || pdfPath;
        } catch (e) {
          if (M.isCancel(e) || signal?.aborted) throw M.err('cancelled', 'Parado.');
          lastErr = e;
          if (e && /SETUP|NO_ACCESS|UNAVAILABLE|ENGINE/.test(String(e.code || ''))) break; // the folder is not the problem
        }
      }
      throw lastErr || M.err('pdf_failed', 'Não consegui salvar o PDF.');
    } catch (e) {
      if (M.isCancel(e)) throw e;
      console.warn('[pop] pdf', e?.code || e?.message || e);
      warnings.push('pdf');
      warnings.pdfError = M.friendly(e);
      return null;
    } finally {
      if (tmp) desk.fs.remove(tmp).catch(() => {});
    }
  }

  async function create(taskIn, o = {}) {
    if (!taskIn || typeof taskIn !== 'object') throw M.err('invalid_request', 'Tarefa não informada.');
    const signal = o.signal;
    const ld = o.loader instanceof Element ? loader(o.loader) : o.loader ? loaderModal() : null;
    const total = STAGES.length + 1;
    const prog = (stage, extra = {}) => {
      const p = { stage, label: STAGE_LABEL[stage] || stage, index: Math.max(0, STAGES.findIndex(([k]) => k === stage)), total, ...extra };
      try { ld?.update(p); } catch { /* ignore */ }
      try { o.onProgress?.(p); } catch (e) { console.error('[pop] onProgress', e); }
    };
    const warnings = [];
    try {
      const task = clone(taskIn);
      prog('steps');
      const steps = M.stepsOf(task);
      const [area, client] = await Promise.all([areaOf(task), M.client()]);
      const code = await popCode(task, area);
      const author = M.memberName(task.createdBy) || M.me()?.name || '';
      const people = { author };
      const version = (Number(task.pop?.version) || 0) + 1;
      const prevHist = Array.isArray(task.pop?.history) ? task.pop.history.filter(Boolean) : [];
      const history = [...prevHist, { v: version, at: Date.now(), by: M.me()?.name || author || 'Task REC', what: version === 1 ? 'Emissão inicial' : 'Revisão: POP refeito com a tarefa atualizada' }].slice(-30);
      M.checkAbort(signal);

      prog('shots', { detail: steps.length ? `0 de ${steps.length}` : '' });
      const shots = [];
      let marked = 0;
      for (let i = 0; i < steps.length; i++) {
        M.checkAbort(signal);
        const b = await M.blob(steps[i].shotAssetId);
        let url = null;
        if (b) {
          try { const c = await shotFor(b, steps[i], i + 1, task); if (c) { url = c.toDataURL('image/jpeg', 0.88); if (steps[i].box) marked++; } } catch (e) { console.warn('[pop] shot', i + 1, e); }
        }
        shots.push(url);
        prog('shots', { detail: `${i + 1} de ${steps.length}` });
      }

      prog('text');
      const { sections, ai, note } = await writeSections(task, area, steps, people, signal);
      M.checkAbort(signal);

      prog('doc');
      const html = await compose(task, { steps, sections, shots, meta: { area, client, people, code, version, history } });
      M.checkAbort(signal);

      const defer = !!o.defer;
      prog('pdf');
      const pdfPath = defer ? null : await savePdf(task, html, warnings, signal);
      M.checkAbort(signal);

      prog('upload');
      const name = `POP - ${M.safeName(M.title(task))}`;
      const htmlAssetId = await M.upload(new Blob([html], { type: 'text/html' }), name + '.html', warnings);
      const pdfAsset = async (p, w) => {
        if (!p) return null;
        try {
          const desk = await M.desk();
          const pdf = desk ? await desk.fs.readBlob(p, 'application/pdf') : null;
          if (pdf && pdf.size > 0 && pdf.size < 19.5 * 1048576) return await M.upload(pdf, name + '.pdf', w);
        } catch (e) { console.warn('[pop] pdf asset', e?.message || e); }
        return null;
      };
      const assetId = await pdfAsset(pdfPath, warnings);
      const pop = { assetId, pdfPath, htmlAssetId, status: 'ready', updatedAt: Date.now(), code, version, steps: steps.length, shots: marked, history };
      const patch = { pop };
      const saveMeta = async (p, w) => {
        if (!taskIn.id || !TR.data?.tasks?.setMeta) return;
        try { await TR.data.tasks.setMeta(taskIn.id, p); } catch (e) { console.warn('[pop] setMeta', e?.code || e); w.push('save'); }
      };
      if (taskIn.id && !defer) cache.set(taskIn.id, { html, version, pdfPath });
      if (o.save !== false && !defer) await saveMeta(patch, warnings);
      const done = `POP criado · ${steps.length} ${steps.length === 1 ? 'passo' : 'passos'} · ${marked} ${marked === 1 ? 'tela marcada' : 'telas marcadas'}`;
      prog('done', { detail: done });
      ld?.done(done);
      const noteOf = (w) => {
        const notes = [note];
        if (w.includes('pdf')) notes.push(`O PDF não foi salvo na pasta${w.pdfError ? ': ' + w.pdfError : '.'} O POP está no painel.`);
        else if (w.includes('pdf_fallback_folder')) notes.push('Não consegui usar a pasta de destino, então salvei o PDF em Documentos › Task REC.');
        return notes.filter(Boolean).join(' ');
      };
      const result = { pdfPath, htmlAssetId, assetId, code, version, steps: steps.length, shots: marked, ai, note: noteOf(warnings), warnings: [...warnings], patch, summary: done };
      if (defer) {
        result.commit = async () => {
          const w = [...warnings];
          const p2 = await savePdf(task, html, w);
          const pop2 = { ...pop, pdfPath: p2, assetId: await pdfAsset(p2, w), updatedAt: Date.now() };
          if (taskIn.id) cache.set(taskIn.id, { html, version, pdfPath: p2 });
          await saveMeta({ pop: pop2 }, w);
          return { ...result, pdfPath: p2, assetId: pop2.assetId, patch: { pop: pop2 }, note: noteOf(w), warnings: [...w], commit: undefined };
        };
      }
      return result;
    } catch (e) {
      const err = M.isCancel(e) ? M.err('cancelled', 'Parado.') : e && e.code ? e : M.err('pop_failed', M.friendly(e));
      ld?.fail(err.code === 'cancelled' ? 'Parado.' : M.friendly(err));
      throw err;
    }
  }

  /* ================================================================== viewer */
  const OK_TAGS = new Set(['DIV', 'SECTION', 'HEADER', 'FOOTER', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'H1', 'H2', 'H3', 'H4', 'P', 'UL', 'OL', 'LI', 'B', 'STRONG', 'EM', 'I', 'SPAN', 'SMALL', 'BR', 'HR', 'IMG', 'FIGURE', 'FIGCAPTION']);
  const SAFE_SRC = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,[a-z0-9+/=\s]+$/i;
  /** Rebuilds the stored document with an allowlist (tags, classes pd-*, data-image sources): nothing runs. */
  function sanitize(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    const root = doc.querySelector('.trp-doc') || doc.body;
    const out = document.createElement('div');
    out.className = 'trp-doc';
    const walk = (src, dst, depth) => {
      if (depth > 40) return;
      for (const n of src.childNodes) {
        if (n.nodeType === 3) { dst.append(document.createTextNode(n.nodeValue)); continue; }
        if (n.nodeType !== 1) continue;
        const tag = n.tagName.toUpperCase();
        if (!OK_TAGS.has(tag)) { if (!/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|LINK|META|BASE|TEMPLATE|SVG|MATH|FORM|INPUT|BUTTON|TEXTAREA|SELECT)$/.test(tag)) walk(n, dst, depth + 1); continue; }
        const e = document.createElement(tag.toLowerCase());
        const cls = String(n.getAttribute('class') || '').split(/\s+/).filter((c) => /^pd-[a-z0-9-]+$/.test(c));
        if (cls.length) e.className = cls.join(' ');
        for (const a of ['colspan', 'rowspan']) { const v = n.getAttribute(a); if (v && /^\d{1,2}$/.test(v)) e.setAttribute(a, v); }
        if (tag === 'IMG') {
          const s = String(n.getAttribute('src') || '');
          if (!SAFE_SRC.test(s)) continue;
          e.setAttribute('src', s); e.setAttribute('alt', String(n.getAttribute('alt') || '').slice(0, 120)); e.setAttribute('loading', 'lazy');
        }
        dst.append(e);
        walk(n, e, depth + 1);
      }
    };
    walk(root, out, 0);
    return out;
  }
  async function loadHtml(task) {
    const c = task.id ? cache.get(task.id) : null;
    if (c && (!task.pop?.version || c.version === task.pop.version)) return c.html;
    if (task.pop?.htmlAssetId) {
      const b = await M.blob(task.pop.htmlAssetId);
      if (b) return b.text();
    }
    return c ? c.html : null;
  }
  /** Prints the POP. The artifact frame refuses window.print(): in the installed app the desktop window prints (system
   *  dialog); in a plain browser window.print() works; elsewhere inside Claude the person gets the file to print. */
  async function printDoc(docEl, title, fallback) {
    const win = TR.desk?.api?.window;
    const desk = typeof win?.print === 'function';
    if (!desk && window.claude) {
      TR.ui?.toast?.('Aqui não dá para imprimir direto. Vou baixar o POP: abra o arquivo e imprima por ele.', { kind: 'info', ms: 6000 });
      return fallback ? fallback() : undefined;
    }
    const host = TR.el('div', { class: 'trp-print-host' });
    host.append(docEl.cloneNode(true));
    const st = TR.el('style', { text: '@page{size:A4;margin:14mm 13mm 16mm}' });
    document.head.append(st); document.body.append(host);
    document.documentElement.classList.add('trp-printing');
    const prevTitle = document.title; document.title = title;
    let cleaned = false;
    const clean = () => { if (cleaned) return; cleaned = true; document.documentElement.classList.remove('trp-printing'); host.remove(); st.remove(); document.title = prevTitle; window.removeEventListener('afterprint', clean); };
    window.addEventListener('afterprint', clean);
    try {
      if (desk) await win.print(); // resolves after the system print dialog closes
      else { window.print(); await new Promise((r) => setTimeout(r, 1500)); }
    } catch (e) {
      const busy = /^(EBUSY|ENOTSUP|ECANCELED)/.test(String(e?.message || e?.code || ''));
      TR.ui?.toast?.(busy ? 'A impressão não abriu agora. Clique na janela do Task REC e aperte Imprimir de novo.' : 'Não consegui abrir a impressão aqui.', { kind: 'err' });
    } finally { clean(); }
  }
  async function open(taskArg, o = {}) {
    let task = taskArg;
    if (typeof task === 'string') task = TR.data?.tasks?.get ? await TR.data.tasks.get(task) : null;
    if (!task) { TR.ui?.toast?.('Não encontrei essa tarefa.', { kind: 'err' }); return null; }
    ensureDocCss();
    const pop = task.pop || {};
    const title = M.title(task);
    const paper = TR.el('div', { class: 'trp-paper' }, TR.el('div', { class: 'trp-paper-wait', html: TR.ui?.spinner ? TR.ui.spinner('Abrindo o POP…') : 'Abrindo o POP…' }));
    const scroll = TR.el('div', { class: 'trp-scroll', tabindex: '0', autofocus: true, 'aria-label': 'Documento do POP' }, paper);
    const tools = TR.el('aside', { class: 'trp-tools', 'aria-label': 'Ações do POP' });
    const view = TR.el('div', { class: 'trp-view' }, scroll, tools);
    let m = null;
    const btn = (label, iconName, onClick, cls = '') => {
      const b = TR.el('button', { class: 'btn trp-tool ' + cls, type: 'button' });
      b.innerHTML = TR.html`${TR.ui?.icon ? TR.ui.icon(iconName) : ''}<span>${label}</span>`;
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        try { await onClick(); } catch (e) { console.error('[pop] action', e); TR.ui?.toast?.(M.friendly(e), { kind: 'err' }); } finally { b.disabled = false; }
      });
      return b;
    };
    tools.append(TR.el('div', { class: 'trp-chip' }, TR.el('b', { text: pop.code || 'POP' }), TR.el('span', { text: pop.version ? `versão ${vv(pop.version)}` : 'ainda não criado' }), pop.updatedAt ? TR.el('span', { class: 'muted', text: TR.fmt?.date ? TR.fmt.date(pop.updatedAt) : '' }) : null));
    const desk = await M.desk();
    if (pop.pdfPath && desk) {
      tools.append(btn('Abrir PDF', 'doc', async () => {
        if (!(await desk.fs.exists(pop.pdfPath))) { TR.ui?.toast?.('Não achei o PDF na pasta. Ele pode ter sido movido ou apagado.', { kind: 'err' }); return; }
        await desk.fs.openPath(pop.pdfPath);
      }, 'btn-primary'));
      tools.append(btn('Mostrar na pasta', 'folder', () => desk.fs.showInFolder(pop.pdfPath)));
    }
    let docEl = null;
    const download = async () => {
      const name = `POP - ${M.safeName(title)}`;
      const pdf = pop.assetId ? await M.blob(pop.assetId) : null;
      if (pdf) return M.download(pdf, name + '.pdf');
      const html = await loadHtml(task);
      if (html) return M.download(new Blob([html], { type: 'text/html' }), name + '.html');
      TR.ui?.toast?.('O POP ainda não está pronto para baixar.', { kind: 'info' });
    };
    tools.append(btn('Imprimir', 'print', async () => { if (docEl) await printDoc(docEl, `POP - ${title}`, download); }));
    tools.append(btn('Baixar', 'download', download));
    if (typeof o.onRedo === 'function') tools.append(btn(pop.status === 'ready' ? 'Refazer POP' : 'Criar POP', 'refresh', async () => { m?.close(); await o.onRedo(task); }));
    tools.append(TR.el('div', { class: 'trp-grow' }));
    tools.append(btn('Fechar', 'x', () => m?.close(), 'btn-ghost'));
    if (pop.pdfPath) tools.append(TR.el('div', { class: 'trp-path', title: pop.pdfPath, text: pop.pdfPath }));

    m = TR.ui?.modal ? TR.ui.modal({ body: view, width: 'min(1140px, 96vw)', cls: 'trp-modal' }) : null;
    if (!m) document.body.append(view);
    let html = null;
    try { html = await loadHtml(task); } catch (e) { console.warn('[pop] load', e); }
    if (html) {
      docEl = sanitize(html);
      paper.replaceChildren(docEl);
    } else {
      paper.classList.add('empty');
      paper.replaceChildren(TR.ui?.empty ? TR.ui.empty({ icon: 'doc', title: pop.status === 'ready' ? 'Não consegui abrir o POP' : 'O POP ainda não foi criado', text: pop.status === 'ready' ? 'O documento não está disponível neste computador agora.' + (pop.pdfPath ? ' Tente "Abrir PDF".' : '') : 'Ele fica pronto no fim da gravação, depois do teste.' }) : TR.el('p', { text: 'O POP ainda não foi criado.' }));
    }
    return m || { close: () => view.remove(), el: view };
  }

  TR.pop = { create, open, annotate, compose, loader, code: (t) => popCode(t), sanitize, friendly: (e) => M.friendly(e), _areaCode: areaCode, _drawAnnotation: drawAnnotation, DOC_CSS };
})();
