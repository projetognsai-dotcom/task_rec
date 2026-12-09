/* Task REC — Tutorial animado (animated tutorial video). Owner: media.
 * Contract: docs/CONTRACTS.md §9 · SPEC §0.2, §9 · video spec in /home/user/task-rec/src/5-resto.html (#video).
 * Notes and deviations: docs/reports/media.md. Uses TR.media helpers from 50-pop.js.
 *
 * TR.video.confirmCost() → Promise<boolean>   red "Atenção: consome muitos tokens" confirmation (+ trilha choice)
 * TR.video.create(task, {onProgress, signal, loader, music, targetSeconds, reuseScript, save=true}) → Promise<{path,
 *     assetId, mime, ext, durationMs, size, chapters, music, steps, ai, script, note, warnings, patch, summary, blob}>
 *     Claude (kind 'video.script', json, step screenshots as images) writes the scenes; the video is animated by
 *     code over the real screenshots on a 1920×1080 canvas at 30 fps (eased zoom/pan/diagonal camera to each
 *     click, animated cursor + click ripple, typing letter by letter, caption pill, intro and outro) with
 *     procedural instrumental music (Web Audio), recorded with MediaRecorder: MP4 (avc1) when supported, else
 *     WebM. Saved to the destination folder as "Tutorial animado - <título>.<ext>" and uploaded as an asset.
 *     onProgress({stage, label, pct (0..1), detail})  stages: script → music → render → save → upload → done
 *     loader: Element (progress card with live preview inside it) or true (modal with "Cancelar")
 *     The caller shows the warning first (TR.video.confirmCost()).
 *     reuseScript: when the steps did not change, reuse task.video.script (Claude's scenes, kept small) — no tokens.
 * TR.video.open(task|taskId, {onRedo}) → {close}   modal player (scene timeline, Trilha, Mostrar na pasta, Baixar,
 *     Refazer). Changing "Trilha" re-renders the video with the kept script (no tokens) and saves it.
 * TR.video.progressCard(container?) → {el, preview, update(p), done(text), fail(text), remove(), onCancel}
 * TR.video.music(style, seconds) → Promise<AudioBuffer|null>   'leve' | 'corporativa' | 'animada'
 */
(() => {
  'use strict';
  const TR = (window.TR = window.TR || {});
  const M = TR.media || {};
  const VW = 1920, VH = 1080, FPS = 30, BAR = 46;
  const RED = '#E5121B';
  const F_UI = 'Inter, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
  const F_SERIF = '"Source Serif 4", "Source Serif Pro", Georgia, "Times New Roman", serif';
  const MUSIC = [{ id: 'leve', label: 'Leve' }, { id: 'corporativa', label: 'Corporativa' }, { id: 'animada', label: 'Animada' }];
  const PREF = 'taskrec.video.music';
  const err = (code, message) => (M.err ? M.err(code, message) : { code, message });
  const isCancel = (e) => !!e && (e.code === 'cancelled' || e.name === 'AbortError');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const clamp01 = (x) => clamp(x, 0, 1);
  const lerp = (a, b, k) => a + (b - a) * k;
  const seg = (t, a, b) => clamp01((t - a) / Math.max(1e-6, b - a));
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const easeOut = (x) => 1 - Math.pow(1 - x, 3);
  const getPref = () => { try { const v = localStorage.getItem(PREF); return MUSIC.some((m) => m.id === v) ? v : 'leve'; } catch { return 'leve'; } };
  const setPref = (v) => { try { localStorage.setItem(PREF, v); } catch { /* ignore */ } };
  const fmtTime = (s) => { s = Math.max(0, Math.floor(Number(s) || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  /* ================================================================== cost confirmation */
  function confirmCost() {
    return new Promise((resolve) => {
      let ok = false;
      const box = TR.el('div', { class: 'trv-cost' });
      const head = TR.el('div', { class: 'trv-cost-head' }, TR.el('span', { class: 'trv-ex', 'aria-hidden': 'true', text: '!' }), TR.el('h2', { id: 'trv-cost-t', text: 'Atenção: consome muitos tokens' }));
      const p1 = TR.el('p', { text: 'O Tutorial animado gasta bem mais do seu plano do Claude do que o POP, porque o Claude olha cada tela gravada para montar as cenas, os movimentos de câmera e as legendas.' });
      const p2 = TR.el('p', { text: 'Se o POP já atende, você pode deixar o tutorial para depois.' });
      const cbId = TR.uid ? TR.uid('trv') : 'trv-ck';
      const cb = TR.el('input', { type: 'checkbox', class: 'check', id: cbId });
      const ck = TR.el('label', { class: 'trv-ck', for: cbId }, cb, TR.el('span', { text: 'Entendi, quero criar mesmo assim' }));
      const sel = TR.el('select', { class: 'select trv-sel', 'aria-label': 'Trilha' });
      for (const m of MUSIC) sel.append(TR.el('option', { value: m.id, text: m.label }));
      sel.value = getPref();
      const mus = TR.el('label', { class: 'trv-mus' }, TR.el('span', { html: TR.ui?.icon ? TR.ui.icon('music') : '' }), TR.el('span', { text: 'Trilha' }), sel, TR.el('span', { class: 'muted', text: 'instrumental, volume baixo' }));
      const go = TR.el('button', { class: 'btn btn-danger', type: 'button', disabled: true });
      go.innerHTML = TR.html`${TR.ui?.icon ? TR.ui.icon('video') : ''}<span>Criar tutorial animado</span>`;
      const no = TR.el('button', { class: 'btn', type: 'button', text: 'Cancelar' });
      cb.addEventListener('change', () => { go.disabled = !cb.checked; });
      box.append(head, TR.el('div', { class: 'trv-cost-body' }, p1, p2, mus, ck, TR.el('div', { class: 'trv-cost-btns' }, go, no)));
      if (!TR.ui?.modal) { resolve(false); return; }
      const m = TR.ui.modal({ body: box, width: 460, cls: 'trv-cost-modal', onClose: () => resolve(ok) });
      m.el.setAttribute('aria-labelledby', 'trv-cost-t');
      go.addEventListener('click', () => { if (!cb.checked) return; ok = true; setPref(sel.value); audioCtx(); m.close('action'); });
      no.addEventListener('click', () => { ok = false; m.close('action'); });
      requestAnimationFrame(() => cb.focus());
    });
  }

  /* ================================================================== music (procedural, royalty-free) */
  const STYLES = {
    leve: { bpm: 84, prog: [[60, 64, 67, 71], [55, 59, 62, 67], [57, 60, 64, 67], [53, 57, 60, 64]], bass: [36, 31, 33, 29], kick: [0, 2], snare: [], hat: [0.5, 1.5, 2.5, 3.5], hatGain: 0.03, arp: [0, 1, 2, 3, 2, 1, 2, 3], arpStep: 0.5, arpGain: 0.05, padGain: 0.05, kickGain: 0.55 },
    corporativa: { bpm: 100, prog: [[57, 60, 64, 67], [53, 57, 60, 65], [48, 55, 60, 64], [55, 59, 62, 67]], bass: [33, 29, 36, 31], kick: [0, 1, 2, 3], snare: [1, 3], hat: [0.5, 1.5, 2.5, 3.5], hatGain: 0.035, arp: [0, 2, 1, 3, 0, 2, 1, 3], arpStep: 0.5, arpGain: 0.045, padGain: 0.045, kickGain: 0.5 },
    animada: { bpm: 116, prog: [[60, 64, 67, 72], [57, 60, 64, 69], [53, 57, 60, 65], [55, 59, 62, 67]], bass: [36, 33, 29, 31], kick: [0, 1, 2, 3], snare: [1, 3], hat: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 0], hatGain: 0.03, arp: [0, 1, 2, 3, 2, 3, 1, 2, 0, 1, 2, 3, 3, 2, 1, 0], arpStep: 0.25, arpGain: 0.04, padGain: 0.04, kickGain: 0.6 },
  };
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  async function renderMusic(style = 'leve', seconds = 30) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return null;
    const S = STYLES[style] || STYLES.leve;
    const sr = 44100, dur = Math.max(2, seconds) + 0.3;
    const ac = new OAC(2, Math.ceil(dur * sr), sr);
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -20; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.25;
    comp.connect(ac.destination);
    const fade = ac.createGain();
    const fin = Math.min(1.6, seconds / 4), fout = Math.min(2.6, seconds / 3);
    fade.gain.setValueAtTime(0, 0); fade.gain.linearRampToValueAtTime(1, fin);
    fade.gain.setValueAtTime(1, Math.max(fin, seconds - fout)); fade.gain.linearRampToValueAtTime(0, seconds);
    fade.connect(comp);
    const bus = (gain, filt, freq) => {
      const g = ac.createGain(); g.gain.value = gain;
      if (filt) { const f = ac.createBiquadFilter(); f.type = filt; f.frequency.value = freq; g.connect(f); f.connect(fade); } else g.connect(fade);
      return g;
    };
    const padBus = bus(S.padGain, 'lowpass', 1500);
    const bassBus = bus(0.16, 'lowpass', 420);
    const drumBus = bus(1);
    const arpBus = bus(S.arpGain, 'lowpass', 2800);
    const beat = 60 / S.bpm;
    { // soft echo on the arpeggio
      const d = ac.createDelay(2); d.delayTime.value = beat * 0.75;
      const fb = ac.createGain(); fb.gain.value = 0.28; const wet = ac.createGain(); wet.gain.value = 0.35;
      arpBus.connect(d); d.connect(fb); fb.connect(d); d.connect(wet); wet.connect(fade);
    }
    const noise = ac.createBuffer(1, sr, sr);
    { const ch = noise.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1; }
    const tone = (type, f, t, len, peak, dest, attack = 0.01, pan = 0) => {
      const o = ac.createOscillator(); o.type = type; o.frequency.value = f;
      const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + attack);
      g.gain.setTargetAtTime(0.0001, t + Math.max(attack, len * 0.55), len * 0.3);
      o.connect(g);
      if (pan && ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(dest); } else g.connect(dest);
      o.start(t); o.stop(t + len + 0.6);
    };
    const bar = beat * 4, bars = Math.ceil(dur / bar);
    for (let b = 0; b < bars; b++) {
      const t = b * bar, chord = S.prog[b % S.prog.length];
      chord.forEach((n, i) => { // pad: two detuned voices per note, gently spread
        tone('triangle', hz(n) * 0.9971, t, bar, 0.5, padBus, 0.6, -0.25 + i * 0.15);
        tone('sine', hz(n) * 1.0029, t, bar, 0.5, padBus, 0.7, 0.25 - i * 0.15);
      });
      const root = S.bass[b % S.bass.length];
      tone('triangle', hz(root), t, bar / 2, 0.9, bassBus, 0.02);
      tone('triangle', hz(root), t + bar / 2, bar / 2, 0.8, bassBus, 0.02);
      if (b >= 1 || style !== 'leve') {
        for (let k = 0; k * S.arpStep < 4; k++) {
          const n = chord[S.arp[k % S.arp.length] % chord.length] + 12;
          tone('triangle', hz(n), t + k * S.arpStep * beat, 0.35, 0.9, arpBus, 0.005, (k % 2 ? 0.2 : -0.2));
        }
      }
      if (b >= 1) {
        for (const k of S.kick) {
          const tt = t + k * beat;
          const o = ac.createOscillator(); o.type = 'sine';
          o.frequency.setValueAtTime(120, tt); o.frequency.exponentialRampToValueAtTime(45, tt + 0.14);
          const g = ac.createGain(); g.gain.setValueAtTime(S.kickGain, tt); g.gain.exponentialRampToValueAtTime(0.001, tt + 0.32);
          o.connect(g); g.connect(drumBus); o.start(tt); o.stop(tt + 0.4);
        }
        const hit = (tt, type, freq, q, peak, len) => {
          const s = ac.createBufferSource(); s.buffer = noise;
          const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
          const g = ac.createGain(); g.gain.setValueAtTime(peak, tt); g.gain.exponentialRampToValueAtTime(0.001, tt + len);
          s.connect(f); f.connect(g); g.connect(drumBus); s.start(tt, Math.random() * 0.5); s.stop(tt + len + 0.05);
        };
        for (const k of S.hat) hit(t + k * beat, 'highpass', 7500, 0.7, S.hatGain, 0.06);
        for (const k of S.snare) hit(t + k * beat, 'bandpass', 1800, 0.8, 0.09, 0.18);
      }
    }
    const buf = await ac.startRendering();
    let peak = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; } }
    const k = peak > 0 ? 0.3 / peak : 1; // low volume: peaks around -10 dBFS
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
    return buf;
  }
  let actx = null;
  /** Created (and resumed) during the person's click so the recording can carry sound later. */
  function audioCtx() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!actx || actx.state === 'closed') actx = new AC({ latencyHint: 'playback', sampleRate: 44100 });
      if (actx.state !== 'running') actx.resume().catch(() => {});
      return actx;
    } catch { return null; }
  }

  /* ================================================================== the script (Claude or local) */
  const CAMS = ['aproximar', 'afastar', 'deslizar', 'diagonal'];
  const scrubNums = (s) => String(s || '')
    .replace(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/g, 'o CNPJ')
    .replace(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/g, 'o CPF');
  const shorten = (s, max) => { s = String(s || '').replace(/\s+/g, ' ').trim(); if (s.length <= max) return s; const cut = s.slice(0, max - 1); const sp = cut.lastIndexOf(' '); return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–—-]+$/, '') + '…'; };
  const cap1 = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  function labelFor(s, task) {
    const map = { goto: 'Abrir site', download: 'Baixar', upload: 'Enviar', human: 'Verificação', checkpoint: 'Conferir', press: 'Tecla', wait: 'Esperar' };
    if (map[s.action]) return map[s.action];
    if (M.isSecretStep?.(s)) return 'Senha';
    const m = /\{\{\s*([\w.-]+)\s*\}\}/.exec(String(s.value || ''));
    const v = m ? (task.vars || []).find((x) => x && x.name === m[1]) : null;
    const raw = (v && (v.label || v.name)) || M.targetName?.(s) || '';
    const words = String(raw).replace(/[“”"'«»]/g, '').split(/\s+/).filter((w) => w && !/^(do|da|de|dos|das|o|a|e)$/i.test(w)).slice(0, 2).join(' ');
    return cap1(shorten(words, 16)) || 'Passo';
  }
  /** Text typed letter by letter on fill steps (never a real secret or a real CPF/CNPJ). */
  function typedText(s, task) {
    if (M.isSecretStep?.(s)) return '••••••••';
    if (s.action !== 'fill' || s.value == null || s.value === '') return '';
    const m = /^\s*\{\{\s*([\w.-]+)\s*\}\}\s*$/.exec(String(s.value));
    if (m) {
      const v = (task.vars || []).find((x) => x && x.name === m[1]) || {};
      if (v.kind === 'cnpj') return '12.345.678/0001-90';
      if (v.kind === 'cpf') return '123.456.789-09';
      if (v.kind === 'date') return TR.fmt?.date ? TR.fmt.date(Date.now()) : '01/01/2026';
      if (v.kind === 'number') return '1.234,56';
      return String(v.example || v.label || v.name || '').slice(0, 40);
    }
    return scrubNums(M.varText ? M.varText(s.value, task) : s.value).slice(0, 40);
  }
  function localScene(s, i, task, prev) {
    const box = s.box && s.box.w > 0 ? s.box : null;
    const typed = typedText(s, task);
    let camera = 'aproximar';
    if (!box) camera = 'afastar';
    else if (prev && prev.box && prev.url && prev.url === s.url) camera = i % 2 ? 'diagonal' : 'deslizar';
    else if (i % 3 === 2) camera = 'diagonal';
    let zoom = 1.8;
    if (box) { const vw = box.vw || 1280, vh = box.vh || 800; const frac = Math.max(box.w / vw, (box.h / vh) * 1.6); zoom = clamp(0.36 / Math.max(0.01, frac), 1.3, 2.4); }
    return {
      caption: shorten(scrubNums(M.stepTitle ? M.stepTitle(s, task) : s.desc || ''), 52),
      label: labelFor(s, task), camera, zoom,
      dur: clamp(4.2 + Math.min(1.6, typed.length * 0.06), 3, 8),
    };
  }
  const VIDEO_PROMPT = `Você é diretor de vídeos curtos de tutorial no estilo dos vídeos de lançamento de recursos do Claude: limpos, calmos, com a câmera que aproxima e desliza até cada clique. O vídeo é animado por código sobre as telas gravadas (nada é inventado na imagem).

Vou mandar as telas de uma tarefa gravada no Task REC (imagens, na ordem indicada) e a lista de passos. Monte o roteiro de um tutorial animado de 30 a 90 segundos, em 1920×1080, para pessoas com pouca familiaridade com tecnologia.

REGRAS
- Uma cena por passo, na mesma ordem, com o mesmo número em "passo".
- "legenda": curta (até 48 caracteres), português do Brasil, no imperativo, com o nome do botão entre aspas curvas (“Clique em “Certidões””). Nunca escreva senhas, CPFs ou CNPJs: diga "o CNPJ do cliente".
- "rotulo": 1 ou 2 palavras para a linha do tempo (ex.: "Entrar", "CNPJ").
- "camera": "aproximar" (zoom no ponto do clique), "afastar" (mostra a tela inteira), "deslizar" (desliza de lado até o ponto) ou "diagonal" (desliza na diagonal e aproxima). Varie para o vídeo não ficar repetitivo.
- "zoom": de 1.0 a 2.6. Texto pequeno ou botão pequeno pede mais zoom.
- "segundos": de 3 a 8 por cena (passos com digitação precisam de mais tempo).
- O ponto do clique de cada passo vem em "caixa" (x, y, largura, altura em pixels de uma tela de vw × vh).

Responda só com JSON:
{"titulo":"…","subtitulo":"…","cenas":[{"passo":1,"legenda":"…","rotulo":"…","camera":"aproximar","zoom":2,"segundos":5}]}

`;
  async function askScript(task, steps, shots, signal) {
    let ok = false;
    try { ok = !!(TR.ai && (await TR.ai.available())); } catch { ok = false; }
    if (!ok) return { raw: null, ai: false, note: 'Montei as cenas com as descrições gravadas (o Claude não está disponível aqui).' };
    let max = 20;
    try { const s = TR.use ? await TR.use('sample') : null; const lim = s && typeof s.limits === 'function' ? await s.limits() : null; if (lim?.images?.maxCount) max = lim.images.maxCount; } catch { /* default */ }
    const order = steps.map((s, i) => i).filter((i) => shots[i]).sort((a, b) => (steps[b].box ? 1 : 0) - (steps[a].box ? 1 : 0) || a - b).slice(0, max).sort((a, b) => a - b);
    const images = [];
    const imgOf = {};
    for (const i of order) {
      try {
        const im = shots[i]; const { w, h } = M.size(im); const k = Math.min(1, 1024 / w);
        const c = M.canvas(w * k, h * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        images.push(await M.toBlob(c, 'image/jpeg', 0.8)); imgOf[i] = images.length;
      } catch { /* skip this image */ }
    }
    const data = {
      tarefa: { titulo: M.title(task), objetivo: String(task.objective || '').slice(0, 500), site: M.hostOf(task.startUrl || task.script?.startUrl || '') },
      passos: steps.map((s, i) => {
        const o = { passo: i + 1, acao: s.action || '', descricao: scrubNums(String(s.desc || '')).slice(0, 240), alvo: M.targetName(s), imagem: imgOf[i] || null };
        if (s.box) o.caixa = { x: Math.round(s.box.x), y: Math.round(s.box.y), largura: Math.round(s.box.w), altura: Math.round(s.box.h), vw: s.box.vw || null, vh: s.box.vh || null };
        if (M.isSecretStep(s)) o.secreto = true;
        else if (s.action === 'fill' && s.value) o.digita = /\{\{/.test(String(s.value)) ? M.varText(s.value, task) : 'um texto';
        if (s.action === 'human' || s.human) o.pessoa = String(s.human?.message || 'verificação feita pela pessoa').slice(0, 160);
        return o;
      }),
    };
    try {
      const raw = await TR.ai.ask({ kind: 'video.script', json: true, images, signal, input: VIDEO_PROMPT + `IMAGENS: ${images.length} (o campo "imagem" de cada passo diz qual é a dele).\nDADOS (JSON):\n` + JSON.stringify(data, null, 1) });
      return { raw, ai: true, note: '' };
    } catch (e) {
      if (isCancel(e) || signal?.aborted) throw err('cancelled', 'Parado.');
      console.warn('[video] video.script', e?.code || e);
      return { raw: null, ai: false, note: `Montei as cenas com as descrições gravadas, porque o Claude não respondeu agora (${TR.ai?.errorText ? TR.ai.errorText(e?.code) : 'erro'}).` };
    }
  }
  /** Merges Claude's scenes with local defaults and fits the timeline. → plan */
  function buildPlan(task, steps, raw, o = {}) {
    const cenas = Array.isArray(raw?.cenas) ? raw.cenas : Array.isArray(raw?.scenes) ? raw.scenes : [];
    const scenes = [];
    steps.forEach((s, i) => {
      const loc = localScene(s, i, task, steps[i - 1]);
      const c = cenas.find((x) => x && Number(x.passo ?? x.step) === i + 1) || {};
      let caption = typeof c.legenda === 'string' ? shorten(scrubNums(c.legenda), 60) : '';
      if (!caption || (M.isSecretStep(s) && /\d{3,}/.test(caption))) caption = loc.caption;
      const label = typeof c.rotulo === 'string' && c.rotulo.trim() ? shorten(c.rotulo.trim(), 16) : loc.label;
      const camera = CAMS.includes(c.camera) ? c.camera : loc.camera;
      const zoom = clamp(Number(c.zoom) || loc.zoom, 1, 2.6);
      const dur = clamp(Number(c.segundos ?? c.seconds) || loc.dur, 2.5, 9);
      scenes.push({ i, step: s, caption, label, camera: s.box ? camera : 'afastar', zoom, dur, typed: typedText(s, task), human: s.action === 'human' || !!s.human });
    });
    let intro = 3.4, outro = 3.6;
    const sum = () => scenes.reduce((a, s) => a + s.dur, 0);
    if (o.targetSeconds) {
      const T = Math.max(4, Number(o.targetSeconds));
      intro = clamp(T * 0.16, 1.2, 3.4); outro = clamp(T * 0.18, 1.3, 3.6);
      const room = Math.max(scenes.length * 1, T - intro - outro);
      const k = room / Math.max(0.1, sum());
      scenes.forEach((s) => { s.dur *= k; });
    } else {
      let total = intro + outro + sum();
      if (total < 30 && scenes.length) { const k = Math.min(8 / Math.max(...scenes.map((s) => s.dur)), (30 - intro - outro) / sum()); scenes.forEach((s) => { s.dur *= Math.max(1, k); }); total = intro + outro + sum(); if (total < 30) { intro = 4.2; outro = 4.4; } }
      if (total > 90) { const k = (90 - intro - outro) / sum(); scenes.forEach((s) => { s.dur = Math.max(2.6, s.dur * k); }); }
    }
    let t = 0;
    const timeline = [{ kind: 'intro', t0: 0, t1: (t = intro), label: 'Abertura' }];
    for (const s of scenes) { s.kind = 'step'; s.t0 = t; s.t1 = (t += s.dur); timeline.push(s); }
    timeline.push({ kind: 'outro', t0: t, t1: (t += outro), label: 'Final' });
    return {
      title: M.title(task),
      subtitle: typeof raw?.subtitulo === 'string' ? shorten(raw.subtitulo, 90) : '',
      timeline, total: t,
      chapters: timeline.map((s) => ({ t: Math.round(s.t0 * 100) / 100, label: s.kind === 'step' ? s.label : s.label })),
    };
  }

  /* ================================================================== drawing helpers */
  function wrap(ctx, text, maxW, maxLines = 2) {
    const words = String(text || '').split(/\s+/).filter(Boolean); const lines = []; let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width <= maxW || !line) line = test; else { lines.push(line); line = w; }
    }
    if (line) lines.push(line);
    if (lines.length > maxLines) { const keep = lines.slice(0, maxLines); let last = keep[maxLines - 1]; while (last.length > 3 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1); keep[maxLines - 1] = last.replace(/\s+\S*$/, '') + '…'; return keep; }
    return lines;
  }
  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h); }
  function makeBackdrop() {
    const c = M.canvas(VW, VH); const g = c.getContext('2d');
    const lin = g.createLinearGradient(0, 0, 0, VH); lin.addColorStop(0, '#1c1c1c'); lin.addColorStop(1, '#121212');
    g.fillStyle = lin; g.fillRect(0, 0, VW, VH);
    const rad = g.createRadialGradient(VW * 0.18, VH * 0.08, 0, VW * 0.18, VH * 0.08, VW * 0.6);
    rad.addColorStop(0, 'rgba(229,18,27,.16)'); rad.addColorStop(1, 'rgba(229,18,27,0)');
    g.fillStyle = rad; g.fillRect(0, 0, VW, VH);
    const rad2 = g.createRadialGradient(VW * 0.9, VH * 1.05, 0, VW * 0.9, VH * 1.05, VW * 0.5);
    rad2.addColorStop(0, 'rgba(255,255,255,.05)'); rad2.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = rad2; g.fillRect(0, 0, VW, VH);
    g.fillStyle = 'rgba(255,255,255,.035)';
    for (let y = 30; y < VH; y += 44) for (let x = 30; x < VW; x += 44) g.fillRect(x, y, 2, 2);
    return c;
  }
  const shadowCache = new Map();
  function shadowFor(w, h) {
    const key = `${Math.round(w)}x${Math.round(h)}`;
    if (shadowCache.has(key)) return shadowCache.get(key);
    const S = 80; const c = M.canvas(w + S * 2, h + S * 2); const g = c.getContext('2d');
    g.shadowColor = 'rgba(0,0,0,.62)'; g.shadowBlur = 64; g.shadowOffsetY = 18;
    g.fillStyle = '#000'; rr(g, S, S, w, h, 18); g.fill();
    const v = { c, S }; shadowCache.set(key, v); return v;
  }
  function geom(iw, ih) {
    const maxW = 1500, maxH = 880;
    let w = maxW, h = (w * ih) / iw;
    if (h + BAR > maxH) { h = maxH - BAR; w = (h * iw) / ih; }
    const x = (VW - w) / 2, y = (VH - (h + BAR)) / 2 + 12;
    return { x, y, w, h: h + BAR, ix: x, iy: y + BAR, iw: w, ih: h, s: w / iw };
  }
  function clampCam(c, g) {
    const m = 40, hw = VW / 2 / c.z, hh = VH / 2 / c.z;
    const L = g.x - m, R = g.x + g.w + m, T = g.y - m, B = g.y + g.h + m;
    const cx = R - L <= 2 * hw ? (L + R) / 2 : clamp(c.cx, L + hw, R - hw);
    const cy = B - T <= 2 * hh ? (T + B) / 2 : clamp(c.cy, T + hh, B - hh);
    return { cx, cy, z: c.z };
  }
  const camLerp = (a, b, k) => ({ cx: lerp(a.cx, b.cx, k), cy: lerp(a.cy, b.cy, k), z: Math.exp(lerp(Math.log(a.z), Math.log(b.z), k)) });
  function camAt(keys, u, curve) {
    if (u <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      if (u <= keys[i][0]) {
        const [u0, c0] = keys[i - 1], [u1, c1] = keys[i];
        const k = ease(seg(u, u0, u1)); const c = camLerp(c0, c1, k);
        if (curve && i === 1) { const b = Math.sin(Math.PI * k) * curve; c.cx += -(c1.cy - c0.cy) * b; c.cy += (c1.cx - c0.cx) * b; }
        return c;
      }
    }
    return keys[keys.length - 1][1];
  }
  const toScreen = (cam, x, y) => ({ x: (x - cam.cx) * cam.z + VW / 2, y: (y - cam.cy) * cam.z + VH / 2 });
  function drawCursor(ctx, x, y, scale = 1, alpha = 1) {
    if (alpha <= 0) return;
    ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x, y); ctx.scale(2.3 * scale, 2.3 * scale);
    ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 1.5;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 17); ctx.lineTo(4.4, 13.1); ctx.lineTo(7.4, 19.8); ctx.lineTo(10.2, 18.6); ctx.lineTo(7.3, 12); ctx.lineTo(13, 12); ctx.closePath();
    ctx.fillStyle = '#fff'; ctx.fill(); ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.2; ctx.strokeStyle = '#111'; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.restore();
  }
  function drawRipple(ctx, x, y, k) {
    if (k <= 0 || k >= 1) return;
    const e = easeOut(k);
    ctx.save();
    ctx.globalAlpha = (1 - k) * 0.9;
    ctx.beginPath(); ctx.arc(x, y, 16 + 64 * e, 0, Math.PI * 2); ctx.fillStyle = 'rgba(229,18,27,.16)'; ctx.fill();
    ctx.lineWidth = 5; ctx.strokeStyle = RED; ctx.stroke();
    ctx.globalAlpha = (1 - k) * 0.7;
    ctx.beginPath(); ctx.arc(x, y, 10 + 28 * e, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.restore();
  }
  function svgImage(svg) {
    return new Promise((res) => {
      if (!svg) { res(null); return; }
      const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null);
      im.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
    });
  }
  /** A light "page" with the step text, for steps that have no screenshot. */
  function textShot(text, n) {
    const c = M.canvas(1280, 800); const g = c.getContext('2d');
    g.fillStyle = '#f6f7f9'; g.fillRect(0, 0, 1280, 800);
    g.fillStyle = '#e3e6ea'; g.fillRect(0, 0, 1280, 70);
    g.fillStyle = '#17324f'; g.font = `700 46px ${F_UI}`; g.textAlign = 'center';
    g.fillText(`Passo ${n}`, 640, 330);
    g.font = `500 38px ${F_UI}`; g.fillStyle = '#333';
    wrap(g, text, 1000, 3).forEach((l, i) => g.fillText(l, 640, 410 + i * 52));
    return c;
  }

  /* ================================================================== renderer */
  async function prepare(plan, shots, task) {
    const client = await M.client();
    const [logoW, clientLogo] = await Promise.all([svgImage(M.logoSvg('#ffffff')), client.logo ? M.image(client.logo) : null]);
    const res = { bg: makeBackdrop(), logoW, clientLogo, clientName: client.name, area: '', dest: task.destFolder?.label || task.destFolder?.path || '' };
    const steps = plan.timeline.filter((s) => s.kind === 'step');
    let prevCam = null, prevCur = null, prev = null;
    steps.forEach((sc, k) => {
      const img = shots[sc.i] || textShot(sc.caption, sc.i + 1);
      const { w: iw, h: ih } = M.size(img);
      const g = geom(iw, ih);
      sc.img = img; sc.g = g; sc.shadow = shadowFor(g.w, g.h);
      sc.n = sc.i + 1; sc.host = M.hostOf(sc.step.url || '') || M.hostOf(task.startUrl || '') || '';
      const r = shots[sc.i] ? M.boxPx(sc.step.box, iw, ih) : null;
      sc.box = r ? { x: g.ix + r.x * g.s, y: g.iy + r.y * g.s, w: r.w * g.s, h: r.h * g.s } : null;
      sc.fieldColor = '#ffffff';
      if (r && sc.typed) {
        try {
          const t = M.canvas(6, 6); const tg = t.getContext('2d', { willReadFrequently: true });
          tg.drawImage(img, r.x + Math.min(8, r.w / 4), r.y + r.h / 2 - 3, 6, 6, 0, 0, 6, 6);
          const d = tg.getImageData(2, 2, 1, 1).data; sc.fieldColor = `rgb(${d[0]},${d[1]},${d[2]})`;
          sc.fieldInk = (0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2]) > 140 ? '#1f2328' : '#f2f2f2';
        } catch { /* keep white */ }
      }
      const W = { cx: g.x + g.w / 2, cy: g.y + g.h / 2, z: 1 };
      const startCam = prevCam || { ...W, z: 0.94 };
      const P = sc.box ? { x: sc.box.x + sc.box.w / 2, y: sc.box.y + sc.box.h / 2 } : null;
      const fitZ = sc.box ? Math.min((VW * 0.62) / Math.max(20, sc.box.w), (VH * 0.5) / Math.max(12, sc.box.h)) : 1;
      const T = P ? clampCam({ cx: P.x, cy: P.y, z: clamp(Math.min(sc.zoom, fitZ), 1, 2.6) }, g) : W;
      const drift = { ...T, z: T.z * 1.035 };
      const arrive = clamp(1.6 / sc.dur, 0.38, 0.6);
      sc.arrive = arrive; sc.curve = 0;
      if (!P) sc.keys = [[0, startCam], [0.45, W], [1, { ...W, z: 1.05 }]];
      else if (sc.camera === 'afastar') sc.keys = [[0, startCam], [arrive, T], [Math.min(0.97, arrive + 0.12), T], [1, W]];
      else if (sc.camera === 'deslizar' && prevCam) sc.keys = [[0, startCam], [arrive, T], [1, drift]];
      else if (sc.camera === 'diagonal' && prevCam) { sc.keys = [[0, startCam], [arrive, T], [1, drift]]; sc.curve = 0.12; }
      else {
        const mid = clampCam({ cx: lerp(startCam.cx, W.cx, 0.7), cy: lerp(startCam.cy, W.cy, 0.7), z: Math.max(1, Math.min(startCam.z, 1.08)) }, g);
        sc.keys = startCam.z > 1.15 ? [[0, startCam], [arrive * 0.42, mid], [arrive, T], [1, drift]] : [[0, startCam], [arrive, T], [1, drift]];
      }
      sc.camEnd = sc.keys[sc.keys.length - 1][1];
      sc.curStart = prevCur || { x: g.x + g.w * 0.82, y: g.y + g.h + 60 };
      sc.curEnd = P || sc.curStart;
      sc.prev = prev && prev.img !== img ? prev : null;
      sc.first = k === 0; sc.last = k === steps.length - 1;
      prevCam = sc.camEnd; prevCur = sc.curEnd; prev = sc;
    });
    return res;
  }
  function drawWindow(ctx, sc, alpha, urlText) {
    if (alpha <= 0) return;
    const g = sc.g;
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.drawImage(sc.shadow.c, g.x - sc.shadow.S, g.y - sc.shadow.S);
    rr(ctx, g.x, g.y, g.w, g.h, 16); ctx.fillStyle = '#262626'; ctx.fill();
    ctx.save(); rr(ctx, g.x, g.y, g.w, g.h, 16); ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sc.img, g.ix, g.iy, g.iw, g.ih);
    ctx.fillStyle = '#262626'; ctx.fillRect(g.x, g.y, g.w, BAR);
    ctx.restore();
    ['#4a4a4a', '#4a4a4a', '#4a4a4a'].forEach((c, i) => { ctx.beginPath(); ctx.arc(g.x + 24 + i * 20, g.y + BAR / 2, 6, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); });
    rr(ctx, g.x + 100, g.y + 9, g.w - 200, BAR - 18, 14); ctx.fillStyle = '#1a1a1a'; ctx.fill();
    ctx.fillStyle = '#b5b5b5'; ctx.font = `500 16px ${F_UI}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(urlText, g.x + 122, g.y + BAR / 2 + 1);
    rr(ctx, g.x + 0.5, g.y + 0.5, g.w - 1, g.h - 1, 16); ctx.strokeStyle = 'rgba(255,255,255,.09)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
  }
  function drawCaption(ctx, kicker, text, alpha, kickColor) {
    if (alpha <= 0 || !text) return;
    ctx.save(); ctx.globalAlpha = alpha;
    let fs = 38; ctx.font = `600 ${fs}px ${F_UI}`;
    const kf = `700 26px ${F_UI}`;
    ctx.font = kf; const kw = ctx.measureText(kicker).width;
    ctx.font = `600 ${fs}px ${F_UI}`;
    let tw = ctx.measureText(text).width;
    while (tw + kw > 1500 && fs > 26) { fs -= 2; ctx.font = `600 ${fs}px ${F_UI}`; tw = ctx.measureText(text).width; }
    const padX = 34, gap = 18, h = 78; const w = Math.min(1640, padX * 2 + kw + gap + tw);
    const x = (VW - w) / 2, y = 46 - (1 - alpha) * 14;
    ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 6;
    rr(ctx, x, y, w, h, 20); ctx.fillStyle = 'rgba(20,20,20,.9)'; ctx.fill();
    ctx.shadowColor = 'transparent';
    rr(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 20); ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.stroke();
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.font = kf; ctx.fillStyle = kickColor || '#ff5a60'; ctx.fillText(kicker, x + padX, y + h / 2 + 1);
    ctx.font = `600 ${fs}px ${F_UI}`; ctx.fillStyle = '#ffffff';
    let t = text; while (ctx.measureText(t).width > w - padX * 2 - kw - gap && t.length > 4) t = t.slice(0, -2) + '…';
    ctx.fillText(t, x + padX + kw + gap, y + h / 2 + 1);
    ctx.restore();
  }
  function drawWatermark(ctx, res, alpha) {
    if (!res.logoW || alpha <= 0) return;
    const w = 170, h = (w * 216) / 846;
    ctx.save(); ctx.globalAlpha = alpha * 0.92;
    rr(ctx, VW - 44 - w - 24, VH - 44 - h - 20, w + 24, h + 20, 10); ctx.fillStyle = 'rgba(10,10,10,.7)'; ctx.fill();
    ctx.drawImage(res.logoW, VW - 44 - w - 12, VH - 44 - h - 10, w, h);
    ctx.restore();
  }
  function drawToast(ctx, title, sub, k) {
    if (k <= 0) return;
    const e = easeOut(clamp01(k));
    const w = 560, h = 104, x = 56, y = VH - 56 - h + (1 - e) * 40;
    ctx.save(); ctx.globalAlpha = e;
    ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 8;
    rr(ctx, x, y, w, h, 18); ctx.fillStyle = 'rgba(28,28,28,.96)'; ctx.fill(); ctx.shadowColor = 'transparent';
    rr(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 18); ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.stroke();
    rr(ctx, x + 22, y + 22, 60, 60, 14); ctx.fillStyle = 'rgba(60,207,134,.16)'; ctx.fill();
    ctx.strokeStyle = '#3ccf86'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(x + 38, y + 53); ctx.lineTo(x + 49, y + 64); ctx.lineTo(x + 68, y + 41); ctx.stroke();
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff'; ctx.font = `600 28px ${F_UI}`; ctx.fillText(title, x + 104, y + 46);
    ctx.fillStyle = '#a8a8a8'; ctx.font = `400 22px ${F_UI}`;
    let s = sub; while (ctx.measureText(s).width > w - 130 && s.length > 4) s = s.slice(0, -2) + '…';
    ctx.fillText(s, x + 104, y + 80);
    ctx.restore();
  }
  function drawStep(ctx, sc, tau, res) {
    const u = tau / sc.dur;
    const cam = camAt(sc.keys, u, sc.curve);
    const inA = sc.first ? easeOut(seg(tau, 0, 0.55)) : 1;
    const outA = sc.last ? 1 - seg(tau, sc.dur - 0.5, sc.dur) : 1;
    const A = inA * outA;
    const xf = sc.prev ? ease(seg(tau, 0, Math.min(0.5, sc.dur * 0.25))) : 1;
    const tc = sc.arrive * sc.dur; const tClick = tc + 0.12;
    const typing = sc.typed ? seg(tau, tClick + 0.25, tClick + 0.25 + Math.min(1.4, 0.075 * sc.typed.length)) : 0;
    const isGoto = sc.step.action === 'goto';
    const url = isGoto && sc.host ? sc.host.slice(0, Math.floor(seg(tau, 0.25, 0.25 + Math.min(1.2, 0.06 * sc.host.length)) * sc.host.length)) : sc.host;
    ctx.save();
    ctx.translate(VW / 2, VH / 2); ctx.scale(cam.z, cam.z); ctx.translate(-cam.cx, -cam.cy);
    if (sc.prev && xf < 1) drawWindow(ctx, sc.prev, A, sc.prev.host);
    drawWindow(ctx, sc, A * xf, url);
    if (sc.box && sc.typed && tau >= tClick + 0.2) { // typed text over the field
      const b = sc.box; const fs = clamp(b.h * 0.5, 9, 30);
      ctx.save(); ctx.globalAlpha = A;
      rr(ctx, b.x + 2, b.y + 2, b.w - 4, b.h - 4, 4); ctx.fillStyle = sc.fieldColor; ctx.fill(); ctx.clip();
      ctx.fillStyle = sc.fieldInk || '#1f2328'; ctx.font = `500 ${fs}px ${F_UI}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      const shown = sc.typed.slice(0, Math.floor(typing * sc.typed.length));
      ctx.fillText(shown, b.x + Math.min(12, b.w * 0.06), b.y + b.h / 2 + 1);
      if (Math.floor(tau * 2.4) % 2 === 0 || typing < 1) { const cw = ctx.measureText(shown).width; ctx.fillRect(b.x + Math.min(12, b.w * 0.06) + cw + 2, b.y + b.h / 2 - fs * 0.6, Math.max(1.5, fs * 0.08), fs * 1.2); }
      ctx.restore();
    }
    ctx.restore();
    if (sc.box) { // focus: dim the rest a little, red outline around the element
      const k = A * ease(seg(tau, tc - 0.25, tc + 0.1)) * (sc.camera === 'afastar' ? 1 - seg(u, sc.arrive + 0.12, 1) : 1);
      if (k > 0) {
        const a = toScreen(cam, sc.box.x, sc.box.y), z = cam.z;
        const p = 8; const bx = a.x - p, by = a.y - p, bw = sc.box.w * z + p * 2, bh = sc.box.h * z + p * 2;
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 0, VW, VH); if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 10); else ctx.rect(bx, by, bw, bh);
        ctx.fillStyle = `rgba(0,0,0,${0.26 * k})`; ctx.fill('evenodd');
        rr(ctx, bx, by, bw, bh, 10); ctx.lineWidth = 4; ctx.strokeStyle = `rgba(229,18,27,${k})`; ctx.stroke();
        ctx.restore();
      }
    }
    // cursor
    const cu = ease(seg(u, Math.max(0.04, sc.arrive - 0.32), sc.arrive));
    const bump = Math.sin(Math.PI * cu) * 0.12;
    const wx = lerp(sc.curStart.x, sc.curEnd.x, cu) - (sc.curEnd.y - sc.curStart.y) * bump;
    const wy = lerp(sc.curStart.y, sc.curEnd.y, cu) + (sc.curEnd.x - sc.curStart.x) * bump;
    const cp = toScreen(cam, wx, wy);
    const press = sc.box ? 1 - 0.14 * Math.sin(Math.PI * seg(tau, tClick - 0.06, tClick + 0.14)) : 1;
    if (sc.box) drawRipple(ctx, toScreen(cam, sc.curEnd.x, sc.curEnd.y).x, toScreen(cam, sc.curEnd.x, sc.curEnd.y).y, seg(tau, tClick, tClick + 0.7));
    drawCursor(ctx, cp.x, cp.y, press, A * (sc.first ? seg(tau, 0.15, 0.6) : 1));
    const capA = A * easeOut(seg(tau, 0.12, 0.5)) * (1 - seg(tau, sc.dur - 0.28, sc.dur - 0.02));
    drawCaption(ctx, sc.human ? 'Sua vez' : `Passo ${sc.n}`, sc.caption, capA, sc.human ? '#e8aa3c' : null);
    if (sc.step.action === 'download' || (sc.last && sc.step.action !== 'goto' && sc.box)) drawToast(ctx, sc.step.action === 'download' ? 'Arquivo salvo na pasta' : 'Pronto, passo concluído', res.dest || 'Pasta de destino da tarefa', seg(tau, tClick + 0.5, tClick + 1.1) * A);
    drawWatermark(ctx, res, A);
  }
  function drawIntro(ctx, plan, tau, dur, res) {
    const out = 1 - seg(tau, dur - 0.45, dur);
    const k1 = easeOut(seg(tau, 0.1, 0.8)) * out, k2 = easeOut(seg(tau, 0.35, 1)) * out, k3 = easeOut(seg(tau, 0.55, 1.25)) * out;
    ctx.save();
    // logos row
    const lh = 92, tw = res.logoW ? (lh * 846) / 216 : 0;
    let cw = 0, clientDraw = null;
    if (res.clientLogo) {
      const { w, h } = M.size(res.clientLogo); const s = Math.min(130 / h, 380 / w); cw = w * s;
      clientDraw = (x, y) => ctx.drawImage(res.clientLogo, x, y + (lh - h * s) / 2, w * s, h * s);
    } else if (res.clientName) {
      ctx.font = `600 50px ${F_UI}`; cw = Math.min(560, ctx.measureText(res.clientName).width);
      clientDraw = (x, y) => { ctx.fillStyle = '#fff'; ctx.font = `600 50px ${F_UI}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText(res.clientName, x, y + lh / 2, 560); };
    }
    const gap = clientDraw ? 70 : 0; const total = cw + (clientDraw ? gap * 2 + 2 : 0) + tw;
    let x = (VW - total) / 2; const y = 330 - (1 - k1) * 24;
    ctx.globalAlpha = k1;
    if (clientDraw) { clientDraw(x, y); x += cw + gap; ctx.fillStyle = 'rgba(255,255,255,.22)'; ctx.fillRect(x, y - 6, 2, lh + 12); x += 2 + gap; }
    if (res.logoW) ctx.drawImage(res.logoW, x, y, tw, lh);
    ctx.globalAlpha = k2; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ff5a60'; ctx.font = `700 24px ${F_UI}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = '6px';
    ctx.fillText('TUTORIAL ANIMADO', VW / 2, 540);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.globalAlpha = k3; ctx.fillStyle = '#ffffff'; ctx.font = `600 76px ${F_SERIF}`;
    const lines = wrap(ctx, plan.title, 1560, 2);
    lines.forEach((l, i) => ctx.fillText(l, VW / 2, 650 + i * 92 - (1 - k3) * 20));
    if (plan.subtitle) { ctx.fillStyle = '#a9a9a9'; ctx.font = `400 32px ${F_UI}`; ctx.fillText(shorten(plan.subtitle, 90), VW / 2, 650 + lines.length * 92 + 10); }
    ctx.restore();
  }
  function drawOutro(ctx, tau, dur, res) {
    const inA = easeOut(seg(tau, 0, 0.6)), fade = 1 - seg(tau, dur - 0.55, dur);
    const A = inA * fade;
    ctx.save(); ctx.globalAlpha = A; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff'; ctx.font = `600 104px ${F_SERIF}`; ctx.fillText('Pronto!', VW / 2, 380 - (1 - inA) * 20);
    ctx.fillStyle = '#d9d9d9'; ctx.font = `500 58px ${F_SERIF}`; ctx.fillText('Agora é só clicar em Executar', VW / 2, 480 - (1 - inA) * 16);
    const tClick = dur * 0.56; const press = 1 - 0.05 * Math.sin(Math.PI * seg(tau, tClick - 0.05, tClick + 0.2));
    const bw = 340 * press, bh = 92 * press, bx = VW / 2 - bw / 2, by = 600 + (92 - bh) / 2;
    ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 8;
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.fillStyle = '#f2f2f2'; ctx.fill(); ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#151515';
    ctx.beginPath(); const px = VW / 2 - 92 * press, py = by + bh / 2; ctx.moveTo(px - 12, py - 16); ctx.lineTo(px + 14, py); ctx.lineTo(px - 12, py + 16); ctx.closePath(); ctx.fill();
    ctx.font = `600 ${Math.round(40 * press)}px ${F_UI}`; ctx.textBaseline = 'middle'; ctx.fillText('Executar', VW / 2 + 24, py + 1);
    if (res.logoW) { const w = 250, h = (w * 216) / 846; ctx.drawImage(res.logoW, VW / 2 - w / 2, 880, w, h); }
    ctx.fillStyle = '#8a8a8a'; ctx.font = `500 22px ${F_UI}`; ctx.textBaseline = 'alphabetic'; ctx.fillText('uma solução AIA TECH', VW / 2, 990);
    ctx.restore();
    const cu = ease(seg(tau, dur * 0.18, tClick - 0.04));
    const cx = lerp(VW * 0.78, VW / 2 + 70, cu), cy = lerp(VH * 0.95, 646, cu) - Math.sin(Math.PI * cu) * 60;
    drawRipple(ctx, VW / 2 + 70, 646, seg(tau, tClick, tClick + 0.7));
    drawCursor(ctx, cx, cy, 1 - 0.14 * Math.sin(Math.PI * seg(tau, tClick - 0.06, tClick + 0.14)), A);
  }
  function drawFrame(ctx, plan, res, t) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(res.bg, 0, 0);
    const tl = plan.timeline;
    let s = tl.find((x) => t >= x.t0 && t < x.t1) || tl[tl.length - 1];
    const tau = Math.min(t, s.t1) - s.t0;
    if (s.kind === 'intro') drawIntro(ctx, plan, tau, s.t1 - s.t0, res);
    else if (s.kind === 'outro') drawOutro(ctx, tau, s.t1 - s.t0, res);
    else drawStep(ctx, s, tau, res);
    if (t >= plan.total - 0.02) { ctx.fillStyle = '#000'; ctx.globalAlpha = 1; ctx.fillRect(0, 0, VW, VH); }
  }

  /* ================================================================== recording */
  function pickMime(hasAudio, webmOnly = false) {
    const MR = window.MediaRecorder;
    if (!MR || typeof MR.isTypeSupported !== 'function') return null;
    const mp4 = hasAudio
      ? ['video/mp4;codecs="avc1.640028,mp4a.40.2"', 'video/mp4;codecs="avc1.4D4028,mp4a.40.2"', 'video/mp4;codecs="avc1.42E028,mp4a.40.2"', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs="avc1,opus"']
      : ['video/mp4;codecs="avc1.640028"', 'video/mp4;codecs="avc1.4D4028"', 'video/mp4;codecs="avc1.42E028"', 'video/mp4;codecs=avc1'];
    const webm = hasAudio ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'] : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    if (!webmOnly) for (const type of mp4) if (MR.isTypeSupported(type)) return { type, ext: 'mp4', mime: 'video/mp4' };
    for (const type of webm) if (MR.isTypeSupported(type)) return { type, ext: 'webm', mime: 'video/webm' };
    return null;
  }
  /** Writes the real duration into a MediaRecorder WebM (it has none, so players show ∞). → Uint8Array|null */
  function fixWebmDuration(input, durationMs) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    const len = b.length;
    const vlen = (x) => { for (let i = 0; i < 8; i++) if (x & (0x80 >> i)) return i + 1; return 0; };
    const readId = (p) => { if (p >= len) return null; const l = vlen(b[p]); if (!l || l > 4 || p + l > len) return null; let v = 0; for (let i = 0; i < l; i++) v = v * 256 + b[p + i]; return { id: v, len: l }; };
    const readSize = (p) => {
      if (p >= len) return null; const l = vlen(b[p]); if (!l || p + l > len) return null;
      let v = b[p] & (0xff >> l); let unknown = v === (0xff >> l);
      for (let i = 1; i < l; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xff) unknown = false; }
      return { size: unknown ? -1 : v, len: l };
    };
    const encSize = (v, width) => { const out = new Uint8Array(width); let x = v; for (let i = width - 1; i >= 0; i--) { out[i] = x % 256; x = Math.floor(x / 256); } out[0] |= 0x80 >> (width - 1); return out; };
    let p = 0;
    const h = readId(p); if (!h || h.id !== 0x1A45DFA3) return null;
    const hs = readSize(p + h.len); if (!hs || hs.size < 0) return null;
    p += h.len + hs.len + hs.size;
    const sg = readId(p); if (!sg || sg.id !== 0x18538067) return null;
    const segSizePos = p + sg.len; const segSize = readSize(segSizePos); if (!segSize) return null;
    p = segSizePos + segSize.len;
    while (p < len) {
      const e = readId(p); if (!e) return null; const es = readSize(p + e.len); if (!es) return null;
      const dataStart = p + e.len + es.len;
      if (e.id === 0x114D9B74) return null; // a SeekHead would hold offsets; leave such files alone
      if (e.id === 0x1549A966) {
        if (es.size < 0) return null;
        const end = dataStart + es.size; let q = dataStart, scale = 1e6, durPos = -1, durLen = 0;
        while (q < end) {
          const c = readId(q); if (!c) return null; const cs = readSize(q + c.len); if (!cs || cs.size < 0) return null;
          const d = q + c.len + cs.len;
          if (c.id === 0x2AD7B1) { let v = 0; for (let i = 0; i < cs.size; i++) v = v * 256 + b[d + i]; scale = v || 1e6; }
          if (c.id === 0x4489) { durPos = d; durLen = cs.size; }
          q = d + cs.size;
        }
        const value = (durationMs * 1e6) / scale;
        if (durPos >= 0) {
          const out = b.slice(); const dv = new DataView(out.buffer);
          if (durLen === 8) dv.setFloat64(durPos, value); else if (durLen === 4) dv.setFloat32(durPos, value); else return null;
          return out;
        }
        const durEl = new Uint8Array(11); durEl.set([0x44, 0x89, 0x88]); new DataView(durEl.buffer).setFloat64(3, value);
        const newSize = es.size + 11; const sizeBytes = encSize(newSize, 8);
        const out = new Uint8Array(len + e.len + 8 + newSize - (end - p));
        let o = 0;
        out.set(b.subarray(0, p), o); o += p;
        out.set(b.subarray(p, p + e.len), o); o += e.len;
        out.set(sizeBytes, o); o += 8;
        out.set(b.subarray(dataStart, end), o); o += es.size;
        out.set(durEl, o); o += 11;
        out.set(b.subarray(end), o);
        if (segSize.size >= 0) {
          const ns = segSize.size + (out.length - len);
          if (ns >= Math.pow(2, 7 * segSize.len) - 1) return null;
          out.set(encSize(ns, segSize.len), segSizePos);
        }
        return out;
      }
      if (es.size < 0) return null;
      p = dataStart + es.size;
    }
    return null;
  }
  /** Renders the plan in real time and records it. → {blob, durationMs, mime, ext, audio} */
  async function record(plan, res, o) {
    const canvas = M.canvas(VW, VH);
    canvas.className = 'trv-canvas';
    const holder = o.preview || TR.el('div', { class: 'trv-offscreen', 'aria-hidden': 'true' });
    if (!o.preview) document.body.append(holder);
    holder.append(canvas);
    const ctx = canvas.getContext('2d', { alpha: false });
    drawFrame(ctx, plan, res, 0);
    let stream;
    try { stream = canvas.captureStream(FPS); } catch (e) { holder === o.preview ? canvas.remove() : holder.remove(); throw err('record_failed', 'Este computador não consegue gravar vídeo aqui.'); }
    let src = null, hasAudio = false;
    const ac = o.audioBuffer ? audioCtx() : null;
    if (ac && o.audioBuffer) {
      if (ac.state !== 'running') await Promise.race([ac.resume().catch(() => {}), sleep(1200)]);
      if (ac.state === 'running' && ac.createMediaStreamDestination) {
        const dest = ac.createMediaStreamDestination();
        src = ac.createBufferSource(); src.buffer = o.audioBuffer; src.connect(dest);
        const tr = dest.stream.getAudioTracks()[0];
        if (tr) { stream.addTrack(tr); hasAudio = true; }
      }
    }
    const fmt = pickMime(hasAudio, !!o.webmOnly);
    const cleanup = () => { try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ } try { src?.stop(); src?.disconnect(); } catch { /* ignore */ } if (holder !== o.preview) holder.remove(); else canvas.remove(); };
    if (!fmt) { cleanup(); throw err('record_failed', 'Este computador não consegue gravar vídeo aqui.'); }
    const bps = Math.round(clamp((18 * 1048576 * 8 * 0.85) / plan.total, 2_000_000, 8_000_000));
    let rec;
    try { rec = new MediaRecorder(stream, { mimeType: fmt.type, videoBitsPerSecond: bps, audioBitsPerSecond: 128000 }); } catch { cleanup(); throw err('record_failed', 'Este computador não consegue gravar vídeo aqui.'); }
    const chunks = [];
    let failed = null;
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onerror = (e) => { failed = e?.error || e || new Error('recorder'); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start(500);
    try { src?.start(); } catch { /* ignore */ }
    const t0 = performance.now();
    let lastPct = -1;
    await new Promise((resolve) => {
      let done = false;
      const tick = () => {
        if (done) return;
        const t = (performance.now() - t0) / 1000;
        if (failed || o.signal?.aborted || t >= plan.total + 0.15) {
          done = true; drawFrame(ctx, plan, res, Math.min(t, plan.total)); resolve(); return;
        }
        drawFrame(ctx, plan, res, t);
        const pct = t / plan.total;
        if (pct - lastPct > 0.01) { lastPct = pct; o.onTick?.(pct, t); }
        schedule();
      };
      const schedule = () => {
        let fired = false;
        const go = () => { if (fired) return; fired = true; cancelAnimationFrame(raf); clearTimeout(to); tick(); };
        const raf = requestAnimationFrame(go); const to = setTimeout(go, 1000 / FPS + 4);
      };
      schedule();
    });
    try { if (rec.state !== 'inactive') rec.stop(); } catch { /* ignore */ }
    await Promise.race([stopped, sleep(4000)]);
    cleanup();
    if (o.signal?.aborted) throw err('cancelled', 'Parado.');
    if (failed) throw Object.assign(err('record_failed', 'A gravação do vídeo falhou neste computador.'), { mp4: fmt.ext === 'mp4' });
    let blob = new Blob(chunks, { type: fmt.mime });
    if (!blob.size) throw Object.assign(err('record_failed', 'A gravação do vídeo saiu vazia.'), { mp4: fmt.ext === 'mp4' });
    const durationMs = Math.round(plan.total * 1000);
    if (fmt.ext === 'webm') {
      try { const fixed = fixWebmDuration(new Uint8Array(await blob.arrayBuffer()), durationMs); if (fixed) blob = new Blob([fixed], { type: fmt.mime }); } catch (e) { console.warn('[video] duração', e); }
    }
    return { blob, durationMs, mime: fmt.mime, ext: fmt.ext, audio: hasAudio };
  }

  /* ================================================================== progress card */
  const VSTAGES = [['script', 'Escolhendo as cenas com o Claude'], ['music', 'Compondo a trilha'], ['render', 'Gravando o vídeo'], ['save', 'Salvando na pasta']];
  const VLABEL = Object.fromEntries([...VSTAGES, ['upload', 'Guardando no painel'], ['done', 'Tutorial pronto']]);
  function progressCard(container) {
    const el = TR.el('div', { class: 'trv-prog', role: 'status', 'aria-live': 'polite' });
    const spin = TR.el('span', { class: 'spinner lg', 'aria-hidden': 'true' });
    const head = TR.el('div', { class: 'trv-prog-title', html: TR.ui?.dots ? TR.ui.dots('Criando tutorial animado') : 'Criando tutorial animado…' });
    const rows = TR.el('div', { class: 'trv-prog-steps' });
    const rowEls = VSTAGES.map(([k, l]) => { const r = TR.el('span', { class: 'trv-prog-row', dataset: { k } }, TR.el('i', { 'aria-hidden': 'true', text: '✓' }), TR.el('span', { text: l })); rows.append(r); return r; });
    const bar = TR.el('div', { class: 'progress trv-prog-bar' }, TR.el('i'));
    const pct = TR.el('span', { class: 'trv-prog-pct' });
    const preview = TR.el('div', { class: 'trv-prog-preview' });
    const note = TR.el('div', { class: 'trv-prog-note', text: 'Deixe o Task REC aberto: o vídeo é gravado em tempo real, então leva mais ou menos o tempo do próprio vídeo.' });
    const cancel = TR.el('button', { class: 'btn btn-sm', type: 'button', text: 'Cancelar' });
    const api = { el, preview, onCancel: null };
    cancel.addEventListener('click', () => { cancel.disabled = true; cancel.textContent = 'Parando…'; api.onCancel?.(); });
    el.append(TR.el('div', { class: 'trv-prog-top' }, spin, TR.el('div', { class: 'trv-prog-body' }, head, rows)), preview, TR.el('div', { class: 'trv-prog-row2' }, bar, pct), TR.el('div', { class: 'trv-prog-foot' }, note, cancel));
    if (container) container.append(el);
    api.update = (p) => {
      const idx = VSTAGES.findIndex(([k]) => k === p?.stage);
      const cur = idx < 0 ? (p?.stage === 'upload' || p?.stage === 'done' ? VSTAGES.length : -1) : idx;
      if (cur >= 0) rowEls.forEach((r, i) => { r.classList.toggle('done', i < cur); r.classList.toggle('now', i === cur); });
      if (typeof p?.pct === 'number') { bar.firstChild.style.width = Math.round(p.pct * 100) + '%'; pct.textContent = Math.round(p.pct * 100) + '%'; }
      if (p?.stage === 'render') preview.classList.add('on');
      if (p?.detail && p.stage === 'render') rowEls[2].lastChild.textContent = `Gravando o vídeo · ${p.detail}`;
    };
    api.done = (text) => {
      el.classList.add('ok'); spin.replaceWith(TR.el('span', { class: 'trv-okicon', 'aria-hidden': 'true', html: TR.ui?.icon ? TR.ui.icon('check') : '✓' }));
      head.textContent = text || 'Tutorial animado pronto'; rowEls.forEach((r) => { r.classList.add('done'); r.classList.remove('now'); });
      bar.firstChild.style.width = '100%'; pct.textContent = '100%'; cancel.remove(); note.remove(); preview.classList.remove('on');
    };
    api.fail = (text) => { el.classList.add('err'); spin.remove(); head.textContent = text === 'Parado.' ? 'Criação do tutorial cancelada' : 'Não consegui criar o tutorial'; note.textContent = text === 'Parado.' ? '' : text || ''; cancel.remove(); preview.classList.remove('on'); };
    api.remove = () => el.remove();
    return api;
  }
  function progressModal(onCancel) {
    const box = TR.el('div');
    const pc = progressCard(box);
    pc.onCancel = onCancel;
    const m = TR.ui?.modal ? TR.ui.modal({ body: box, width: 560, dismissable: false, cls: 'trv-prog-modal' }) : null;
    return { ...pc, done(t) { pc.done(t); setTimeout(() => m?.close(), 1100); }, fail(t) { pc.fail(t); setTimeout(() => m?.close(), 2600); }, remove() { m?.close(); } };
  }

  /* ================================================================== create */
  const cache = new Map(); // taskId → {blob, mime}
  /** Identifies the recorded steps a script was written for. */
  const scriptSig = (steps) => steps.map((s, i) => String(s.id || i + ':' + (s.action || ''))).join('|').slice(0, 2000);
  /** Small, clean copy of Claude's script kept in task.video.script (lets "Trilha" re-render without tokens). */
  function slimScript(raw, sig) {
    const str = (v, n) => (typeof v === 'string' ? scrubNums(v).slice(0, n) : '');
    const cenas = (Array.isArray(raw?.cenas) ? raw.cenas : Array.isArray(raw?.scenes) ? raw.scenes : []).slice(0, 80).filter((c) => c && typeof c === 'object').map((c) => ({
      passo: Number(c.passo ?? c.step) || 0, legenda: str(c.legenda, 90), rotulo: str(c.rotulo, 24),
      camera: CAMS.includes(c.camera) ? c.camera : '', zoom: Number(c.zoom) || 0, segundos: Number(c.segundos ?? c.seconds) || 0,
    }));
    return { sig, titulo: str(raw?.titulo, 120), subtitulo: str(raw?.subtitulo, 120), cenas };
  }

  async function create(task, o = {}) {
    if (!task || typeof task !== 'object') throw err('invalid_request', 'Tarefa não informada.');
    audioCtx(); // still inside the person's click: lets the recording carry sound
    const ctl = new AbortController();
    const outer = o.signal;
    if (outer) { if (outer.aborted) ctl.abort(); else outer.addEventListener('abort', () => ctl.abort(), { once: true }); }
    const signal = ctl.signal;
    const ui = o.loader instanceof Element ? progressCard(o.loader) : o.loader ? progressModal(() => ctl.abort()) : null;
    if (ui && !ui.onCancel) ui.onCancel = () => ctl.abort();
    const warnings = [];
    const prog = (stage, pct, detail) => {
      const p = { stage, label: VLABEL[stage] || stage, pct: clamp01(pct), detail: detail || '' };
      try { ui?.update(p); } catch { /* ignore */ }
      try { o.onProgress?.(p); } catch (e) { console.error('[video] onProgress', e); }
    };
    try {
      const steps = M.stepsOf(task).filter((s) => !((s.action === 'wait' || s.action === 'checkpoint') && !s.shotAssetId));
      if (!steps.length) throw err('no_steps', 'Esta tarefa ainda não tem passos gravados para virar tutorial.');
      prog('script', 0.01);
      const shots = [];
      for (let i = 0; i < steps.length; i++) {
        M.checkAbort(signal);
        const b = await M.blob(steps[i].shotAssetId);
        let im = null;
        if (b) {
          try {
            im = await M.image(b);
            if (im) { const { w, h } = M.size(im); if (w > 1920 && typeof createImageBitmap === 'function') { const k = 1920 / w; const c = M.canvas(1920, h * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); im = c; } }
          } catch { im = null; }
        }
        shots.push(im);
      }
      prog('script', 0.04);
      // Same steps as last time + reuseScript (e.g. only the trilha changed): reuse Claude's script, no tokens.
      const sig = scriptSig(steps);
      const old = task.video || {};
      let raw, ai, note;
      if (o.reuseScript && old.script && old.script.sig === sig) { raw = old.script; ai = true; note = 'Reaproveitei o roteiro que o Claude já tinha escrito.'; }
      else if (o.reuseScript && old.ai === false && old.steps === steps.length) { raw = null; ai = false; note = ''; }
      else ({ raw, ai, note } = await askScript(task, steps, shots, signal));
      M.checkAbort(signal);
      const plan = buildPlan(task, steps, raw, o);
      prog('music', 0.12);
      const music = MUSIC.some((m) => m.id === o.music) ? o.music : getPref();
      let audioBuffer = null;
      if (o.music !== false) { try { audioBuffer = await renderMusic(music, plan.total); } catch (e) { console.warn('[video] música', e); warnings.push('music'); } }
      M.checkAbort(signal);
      const res = await prepare(plan, shots, task);
      prog('render', 0.15, `0:00 de ${fmtTime(plan.total)}`);
      const recOpts = {
        audioBuffer, signal, preview: ui?.preview || null,
        onTick: (pct, t) => prog('render', 0.15 + pct * 0.75, `${fmtTime(t)} de ${fmtTime(plan.total)}`),
      };
      let r;
      try { r = await record(plan, res, recOpts); } catch (e) {
        if (!(e && e.code === 'record_failed' && e.mp4) || signal.aborted) throw e;
        console.warn('[video] MP4 falhou; gravando em WebM');
        r = await record(plan, res, { ...recOpts, webmOnly: true });
      }
      if (audioBuffer && !r.audio) warnings.push('audio');
      M.checkAbort(signal);
      prog('save', 0.92);
      const title = M.safeName(M.title(task));
      const fileName = `Tutorial animado - ${title}.${r.ext}`;
      let path = null;
      const desk = await M.desk();
      if (desk) {
        const dirs = [await M.destDir(task)];
        const fallback = M.defaultDir ? await M.defaultDir() : '~/Documents/Task REC';
        if (!dirs.includes(fallback)) dirs.push(fallback);
        for (const dir of dirs) {
          try { const full = await desk.fs.ensureDir(dir); path = await desk.fs.writeBytes(desk.fs.join(full, fileName), r.blob); if (dir !== dirs[0]) warnings.push('fallback_folder'); break; } catch (e) { console.warn('[video] salvar', e?.code || e); }
        }
        if (!path) warnings.push('save_file');
      }
      prog('upload', 0.96);
      const assetId = r.blob.size < 19.5 * 1048576 ? await M.upload(r.blob, fileName, warnings) : (warnings.push('upload_too_large'), null);
      const video = { path, assetId, status: 'ready', updatedAt: Date.now(), mime: r.mime, ext: r.ext, durationMs: r.durationMs, size: r.blob.size, chapters: plan.chapters, music, steps: steps.length, ai, script: ai && raw ? slimScript(raw, sig) : null };
      const patch = { video };
      if (task.id) cache.set(task.id, { blob: r.blob, mime: r.mime, at: video.updatedAt });
      if (o.save !== false && task.id && TR.data?.tasks?.setMeta) { try { await TR.data.tasks.setMeta(task.id, patch); } catch (e) { console.warn('[video] setMeta', e); warnings.push('save'); } }
      const summary = `Tutorial animado pronto · ${fmtTime(plan.total)} · ${steps.length} ${steps.length === 1 ? 'cena' : 'cenas'}`;
      prog('done', 1);
      ui?.done(summary);
      const notes = [note];
      if (warnings.includes('save_file')) notes.push('Não consegui salvar o vídeo na pasta de destino; ele está no painel.');
      if (warnings.includes('fallback_folder')) notes.push('Não consegui usar a pasta de destino, então salvei o vídeo em Documentos › Task REC.');
      if (warnings.includes('audio')) notes.push('O vídeo saiu sem música porque o som do computador não estava liberado.');
      if (warnings.includes('upload_too_large')) notes.push('O vídeo ficou grande demais para o painel; ele abre a partir da pasta.');
      return { ...video, ai, note: notes.filter(Boolean).join(' '), warnings: [...warnings], patch, summary, blob: r.blob };
    } catch (e) {
      const er = isCancel(e) || signal.aborted ? err('cancelled', 'Parado.') : e && e.code ? e : err('video_failed', M.friendly ? M.friendly(e) : 'Algo deu errado.');
      ui?.fail(er.code === 'cancelled' ? 'Parado.' : (M.friendly ? M.friendly(er) : er.message));
      throw er;
    }
  }

  /* ================================================================== player */
  async function sourceOf(task) {
    const v = task.video || {};
    const c = task.id ? cache.get(task.id) : null;
    if (c && (!v.updatedAt || c.at === v.updatedAt)) return { url: URL.createObjectURL(c.blob), revoke: true };
    if (v.assetId && TR.store?.assetUrl) { try { const u = await TR.store.assetUrl(v.assetId); if (u) return { url: u, revoke: false }; } catch { /* next */ } }
    const desk = await M.desk();
    if (v.path && desk) { try { if (await desk.fs.exists(v.path)) { const b = await desk.fs.readBlob(v.path, v.mime || (v.ext === 'mp4' ? 'video/mp4' : 'video/webm')); return { url: URL.createObjectURL(b), revoke: true }; } } catch { /* none */ } }
    if (c) return { url: URL.createObjectURL(c.blob), revoke: true };
    return null;
  }
  async function open(taskArg, o = {}) {
    let task = taskArg;
    if (typeof task === 'string') task = TR.data?.tasks?.get ? await TR.data.tasks.get(task) : null;
    if (!task) { TR.ui?.toast?.('Não encontrei essa tarefa.', { kind: 'err' }); return null; }
    const v = task.video || {};
    const title = M.title(task);
    const ext = (v.ext || (v.mime === 'video/mp4' ? 'mp4' : 'webm')).toUpperCase();
    const video = TR.el('video', { class: 'trv-video', playsinline: true, preload: 'metadata' });
    const big = TR.el('button', { class: 'trv-big', type: 'button', autofocus: true, 'aria-label': 'Assistir', html: TR.ui?.icon ? TR.ui.icon('play') : '▶' });
    const stage = TR.el('div', { class: 'trv-stage' }, video, big);
    const fill = TR.el('i');
    const barEl = TR.el('div', { class: 'trv-bar', role: 'slider', tabindex: '0', 'aria-label': 'Posição do vídeo', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);
    const scenes = TR.el('div', { class: 'trv-scn' });
    const playBtn = TR.el('button', { class: 'trv-play', type: 'button', 'aria-label': 'Assistir', html: TR.ui?.icon ? TR.ui.icon('play') : '▶' });
    const time = TR.el('span', { class: 'trv-time', text: '0:00 / ' + fmtTime((v.durationMs || 0) / 1000) });
    const ctr = TR.el('div', { class: 'trv-ctr' }, playBtn, time, TR.el('span', { class: 'trv-grow' }));
    const player = TR.el('div', { class: 'trv-player' }, stage, TR.el('div', { class: 'trv-tl' }, barEl, scenes, ctr));
    const btn = (label, iconName, onClick, cls = '') => {
      const b = TR.el('button', { class: 'btn btn-sm ' + cls, type: 'button' });
      b.innerHTML = TR.html`${TR.ui?.icon ? TR.ui.icon(iconName) : ''}<span>${label}</span>`;
      b.addEventListener('click', async () => { if (b.disabled) return; b.disabled = true; try { await onClick(); } catch (e) { console.error('[video] action', e); TR.ui?.toast?.(M.friendly(e), { kind: 'err' }); } finally { b.disabled = false; } });
      return b;
    };
    const desk = await M.desk();
    let m = null;
    // Trilha (tela-15): re-renders with the script Claude already wrote, so it costs no tokens. Only offered
    // when that is possible (script kept in task.video.script, or the scenes were made without Claude).
    if (v.status === 'ready' && (v.script || v.ai === false)) {
      const cur = MUSIC.some((x) => x.id === v.music) ? v.music : getPref();
      const sel = TR.el('select', { class: 'select trv-sel', 'aria-label': 'Trilha do tutorial' });
      MUSIC.forEach((x) => sel.append(TR.el('option', { value: x.id, text: 'Trilha: ' + x.label.toLowerCase() })));
      sel.value = cur;
      sel.addEventListener('change', async () => {
        const next = sel.value;
        if (next === cur) return;
        const name = (MUSIC.find((x) => x.id === next) || {}).label || next;
        const ok = TR.ui?.confirm ? await TR.ui.confirm({
          title: 'Trocar a trilha do tutorial?',
          text: `O vídeo é montado de novo com a trilha ${name.toLowerCase()}. Leva mais ou menos ${fmtTime((v.durationMs || 60000) / 1000)}, o tempo do próprio vídeo.\nO roteiro do Claude é reaproveitado, então não gasta tokens.`,
          ok: 'Trocar trilha',
        }) : true;
        if (!ok) { sel.value = cur; return; }
        audioCtx(); setPref(next);
        m?.close();
        try {
          const res = await create(task, { music: next, reuseScript: true, loader: true, targetSeconds: v.durationMs > 3000 ? v.durationMs / 1000 : undefined });
          await open({ ...task, video: res.patch.video }, o);
        } catch (e) { if (e?.code !== 'cancelled') TR.ui?.toast?.(M.friendly(e), { kind: 'err' }); }
      });
      ctr.append(TR.el('span', { class: 'trv-trk', html: TR.ui?.icon ? TR.ui.icon('music') : '' }, sel));
    }
    if (v.path && desk) ctr.append(btn('Mostrar na pasta', 'folder', () => desk.fs.showInFolder(v.path)));
    ctr.append(btn(`Baixar ${ext}`, 'download', async () => {
      let blob = task.id && cache.get(task.id)?.blob;
      if (!blob && v.assetId) blob = await M.blob(v.assetId);
      if (!blob && v.path && desk) blob = await desk.fs.readBlob(v.path);
      if (!blob) { TR.ui?.toast?.('O vídeo não está disponível agora.', { kind: 'err' }); return; }
      await M.download(blob, `Tutorial animado - ${M.safeName(title)}.${ext.toLowerCase()}`);
    }, 'btn-primary'));
    let src = null;
    if (typeof o.onRedo === 'function') ctr.append(btn('Refazer', 'refresh', async () => { m?.close(); await o.onRedo(task); }));
    m = TR.ui?.modal ? TR.ui.modal({ title: `Tutorial animado · ${title}`, body: player, width: 'min(1060px, 96vw)', cls: 'trv-modal', onClose: () => { try { video.pause(); } catch { /* ignore */ } if (src?.revoke) setTimeout(() => URL.revokeObjectURL(src.url), 500); } }) : null;
    if (!m) document.body.append(player);
    let dur = (v.durationMs || 0) / 1000;
    const chapters = Array.isArray(v.chapters) && v.chapters.length ? v.chapters : [];
    const drawScenes = () => {
      scenes.replaceChildren();
      if (!chapters.length || !dur) return;
      chapters.forEach((c, i) => {
        const end = i + 1 < chapters.length ? chapters[i + 1].t : dur;
        const b = TR.el('button', { type: 'button', class: 'trv-scn-b', text: String(c.label || ''), title: `${c.label || ''} · ${fmtTime(c.t)}` });
        b.style.flexGrow = String(Math.max(0.1, end - c.t));
        b.addEventListener('click', () => { poster = false; video.currentTime = c.t + 0.05; video.play().catch(() => {}); });
        scenes.append(b);
      });
    };
    // Poster: the first frame is the dark backdrop, so show a frame of the opening (title) until play.
    let poster = false;
    video.addEventListener('loadeddata', () => {
      if (video.paused && !video.currentTime && Number.isFinite(video.duration) && video.duration > 3) { poster = true; video.currentTime = Math.min(1.8, (chapters[1]?.t || video.duration * 0.2) * 0.65); }
    }, { once: true });
    drawScenes();
    const sync = () => {
      const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : dur;
      const t = poster ? 0 : video.currentTime || 0;
      fill.style.width = d ? Math.min(100, (t / d) * 100) + '%' : '0%';
      barEl.setAttribute('aria-valuenow', String(d ? Math.round((t / d) * 100) : 0));
      time.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
      const playing = !video.paused && !video.ended;
      playBtn.innerHTML = TR.ui?.icon ? String(TR.ui.icon(playing ? 'pause' : 'play')) : playing ? '❚❚' : '▶';
      playBtn.setAttribute('aria-label', playing ? 'Pausar' : 'Assistir');
      big.hidden = playing;
      let cur = -1; chapters.forEach((c, i) => { if (t + 0.01 >= c.t) cur = i; });
      Array.from(scenes.children).forEach((b, i) => b.classList.toggle('on', i <= cur));
    };
    const toggle = () => {
      if (video.paused || video.ended) { if (poster) { poster = false; video.currentTime = 0; } video.play().catch(() => {}); } else video.pause();
    };
    big.addEventListener('click', toggle); playBtn.addEventListener('click', toggle); video.addEventListener('click', toggle);
    ['timeupdate', 'play', 'pause', 'ended', 'loadedmetadata', 'durationchange'].forEach((e) => video.addEventListener(e, sync));
    const seekTo = (clientX) => { poster = false; const r = barEl.getBoundingClientRect(); const d = Number.isFinite(video.duration) ? video.duration : dur; if (d) video.currentTime = clamp((clientX - r.left) / r.width, 0, 1) * d; };
    barEl.addEventListener('pointerdown', (e) => { seekTo(e.clientX); const mv = (ev) => seekTo(ev.clientX); const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); }; window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); });
    barEl.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') poster = false; if (e.key === 'ArrowRight') video.currentTime += 5; else if (e.key === 'ArrowLeft') video.currentTime -= 5; else if (e.key === ' ') { e.preventDefault(); toggle(); } });
    video.addEventListener('loadedmetadata', () => {
      if (!Number.isFinite(video.duration)) { const fix = () => { video.removeEventListener('timeupdate', fix); video.currentTime = 0; }; video.addEventListener('timeupdate', fix); video.currentTime = 1e101; }
      else { dur = video.duration; if (!scenes.childElementCount) drawScenes(); }
    });
    src = await sourceOf(task);
    if (!src) {
      stage.replaceChildren(TR.el('div', { class: 'trv-missing' }, TR.ui?.empty ? TR.ui.empty({ icon: 'video', title: v.status === 'ready' ? 'Não achei o vídeo' : 'O tutorial ainda não foi criado', text: v.status === 'ready' ? 'O arquivo pode ter sido movido ou apagado da pasta.' : 'Crie o Tutorial animado pelo painel da tarefa.' }) : TR.el('p', { text: 'Vídeo indisponível.' })));
    } else video.src = src.url;
    sync();
    return m || { close: () => player.remove(), el: player };
  }

  TR.video = {
    confirmCost, create, open, progressCard, music: renderMusic, MUSIC,
    _: { buildPlan, localScene, fixWebmDuration, pickMime, drawFrame, prepare, typedText },
  };
})();
