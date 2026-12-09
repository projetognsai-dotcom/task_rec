# media — POP and Tutorial animado

Owner: media. Files: `src/js/50-pop.js` (TR.pop + shared TR.media helpers), `src/js/51-video.js`
(TR.video), `src/css/50-media.css`, `tests/media/{lib,media.test,desktop.test}.mjs`,
`docs/requests/media-to-guide.md`.

## Public API
```
TR.pop.create(task, {onProgress, signal, loader, save=true})
  → {pdfPath, htmlAssetId, assetId, code, version, steps, shots, ai, note, warnings, patch, summary}
  stages steps → shots → text → doc → pdf → upload → done ; loader: Element (tela-13 card) | true (modal)
TR.pop.open(task|taskId, {onRedo}) → {close}           viewer (tela-14), scoped container, no iframe
TR.pop.annotate(blob, box, n, {blur, type, quality, unit}) → Promise<Blob>
TR.pop.compose(task, {sections, shots, meta, steps}) → Promise<string>   A4 print HTML, data-URI images
TR.pop.loader(container?) → {el, update(p), done(text), fail(text), remove()}
TR.pop.code(task) → Promise<'POP-CTB-001'> ; TR.pop.sanitize(html) → Element

TR.video.confirmCost() → Promise<boolean>              red "Atenção: consome muitos tokens" + trilha
TR.video.create(task, {onProgress, signal, loader, music, targetSeconds, reuseScript, save=true})
  → {path, assetId, mime, ext, durationMs, size, chapters, music, steps, ai, script, note, warnings,
     patch, summary, blob}         stages script → music → render → save → upload → done (pct 0..1)
TR.video.open(task|taskId, {onRedo}) → {close}         player (tela-15)
TR.video.progressCard(container?) ; TR.video.music(style, seconds) → AudioBuffer ; TR.video.MUSIC
```

### POP
- Text: `TR.ai.ask({kind:'pop.text', json:true})` (Opus · médio by the core defaults). Prompt in pt-BR asks
  for objective, scope, responsáveis, definições, materiais, one entry per step (título, instrução,
  resultado, atenção), resultado/registros, pontos de atenção. Secret steps go as `secreto:true` without
  value; `{{var}}` become their labels. Without Claude (or on error) a local text is built from the
  recorded steps and `res.note` says so.
- Screenshots: cropped around the element (≥ 64% of the width), ≤ 1100 px, annotated (rectangle 3–4 px
  `#E5121B` with a white halo, arrow from the emptiest side found on a busy-map of the image, diagonals
  preferred, numbered badge), JPEG data URIs. Password/CPF/CNPJ fields are pixelated.
- Document: header table (client logo or name | PROCEDIMENTO OPERACIONAL PADRÃO + title | código
  POP-<ÁREA>-NNN, versão, emissão, área, elaborado por, aprovado por blank, próxima revisão), numbered
  sections, steps as image + text grid, "Resultado esperado" box, "Sua vez" and secret notes, histórico de
  revisões, signature lines; `@page` A4 with "Página X de Y" and the code in the margin boxes.
- Code: area name → `CTB`, `FIS`, `DP`, … (table + consonant fallback); NNN = highest in the area + 1;
  kept on "Refazer" (version + 1, history row added, last 30 kept).
- Saving: HTML → `~/TaskREC/tmp/…pop.html` → engine `pdf.render` → `<destFolder>/POP - <título>.pdf`
  (fallback `~/Documents/Task REC`), temp file removed; HTML and PDF uploaded as assets (PDF only below
  19.5 MiB); `task.pop` saved with `TR.data.tasks.setMeta`.
- Viewer: modal, white page on dark background, tools column (code/version/date chip, Abrir PDF and
  Mostrar na pasta when there is a PDF and the desktop, Imprimir, Baixar, Refazer POP when `onRedo`,
  Fechar, path). The stored HTML is rebuilt through an allow-list (tags, `pd-*` classes, `data:image`
  sources only) and styled by the scoped `.trp-doc` CSS.

### Tutorial animado
- Script: `TR.ai.ask({kind:'video.script', json:true, images})` with the step screenshots (1024 px JPEG,
  limited by `sample.limits().images.maxCount`, steps with an element first). Scenes: caption, short
  label, camera (aproximar / afastar / deslizar / diagonal), zoom, seconds. CPF/CNPJ-like numbers are
  scrubbed from captions; secret steps type `••••••••`; variables type example values.
- Render: 1920×1080 canvas at 30 fps, real time: dark red backdrop, browser window with the screenshot,
  eased log-zoom camera with pans and curved diagonals, crossfade between screens, focus dim + red outline,
  cursor on an arc with click ripple, typing letter by letter with caret, caption pill ("Passo N" red,
  "Sua vez" amber for human steps), Task REC watermark, intro (client logo or name | Task REC, "TUTORIAL
  ANIMADO", title, subtitle), outro ("Pronto!", "Agora é só clicar em Executar", the Executar pill being
  clicked, "uma solução AIA TECH", fade to black). Default length 30–90 s.
- Music: procedural (OfflineAudioContext): leve 84 bpm / corporativa 100 / animada 116, soft pads, bass,
  arpeggio with echo, light kick/hat/snare, compressor, fade in/out, peak 0.3 (low volume). Mixed into the
  recording through a MediaStreamDestination.
- Recording: MediaRecorder, MP4 (avc1 + mp4a/opus) when supported, else WebM (VP9/VP8 + Opus); an MP4
  failure retries once in WebM. Bitrate sized so the file fits in an asset (≤ 8 Mbps). WebM files get
  their Duration written (EBML patch) so players show the length.
- Saving: `desk.fs.writeBytes` → `<destFolder>/Tutorial animado - <título>.<ext>` (fallback
  `~/Documents/Task REC`), asset upload when below 19.5 MiB, `task.video` saved with setMeta.
- Player: stage with big play button and an opening-frame poster, red progress bar (drag, ← →, space),
  scene labels sized by duration (click jumps), play/pause, time, **Trilha** select, Mostrar na pasta,
  Baixar MP4/WEBM, Refazer (when `onRedo`). Changing the trilha re-renders with the stored script (no
  tokens, same length) after a confirmation.

## Deviations from CONTRACTS.md §9 / §4
1. `create()` results carry more than `{pdfPath, htmlAssetId}` / `{path, assetId}` (see API) and **save
   task.pop / task.video themselves** through `TR.data.tasks.setMeta` (`{save:false}` to opt out).
2. Extra fields in `task.pop` (`code, version, steps, shots, history`) and `task.video` (`mime, ext,
   durationMs, size, chapters, music, steps, ai, script`). `script` is a small, scrubbed copy of Claude's
   scenes so the trilha can change without tokens.
3. `open()` accepts a task id too, and `{onRedo}` adds the Refazer button.
4. `TR.video.confirmCost()` is new (the red warning required by SPEC §9); the trilha can be chosen there and
   in the player (tela-15 shows it in the player).
5. `annotate()` takes options `{blur, type, quality, unit}`; PNG by default.
6. Without the desktop (plain browser): no PDF/video file; the POP lives in the panel (viewer + Baixar
   HTML) and the video is offered by "Baixar" (downloads capability inside Claude, a plain link outside).
   In demo mode the desk simulator receives the calls (fake PDF in its in-memory folders).
7. Viewer "Baixar" gives the PDF (asset) or, without it, the HTML. No Word export.

## How it was tested
- `python3 build.py --out /tmp/tr-media/task-rec.html`, then `node tests/media/media.test.mjs` (plain
  Chromium, local store + demo desk, 18/18 ok) and `node tests/media/desktop.test.mjs` (harness with the
  real engine, 5/5 ok). `MEDIA_FULL=1` also records a full-length tutorial.
- Synthetic screenshots: the fixture prefeitura site (`tests/fixtures/site`) served over HTTP, 1280×800,
  with the element boxes of an 8-step task (goto, click, fillSecret, click, click, fill `{{cnpj}}`, human
  captcha, download). A secret value is planted to prove it never reaches the prompts or the document.
- Checked: annotation pixels (red stroke at the box edge), POP without and with Claude (mock answers),
  code `POP-CTB-001`, version 2 + history, demo PDF in `~/Documents/Certidões`, sanitizer (scripts,
  handlers, foreign classes, iframes, `javascript:` dropped; titles escaped), A4 PDF via Playwright
  `page.pdf` with the engine's options, real engine PDF (A4, 4 pages, ≥ 8 embedded images, temp HTML
  removed, "Mostrar na pasta" → `shell.showItemInFolder`), token warning (button disabled until the
  checkbox; Cancelar → false; Criar → true; trilha saved), 8 s tutorial: MP4 1920×1080, duration 8.16 s,
  plays, frame not blank, audio decoded, 3 screenshots sent to Claude, chapters; storyboard of a 30–90 s
  plan drawn frame by frame; player (poster, labels, buttons, time); trilha swap (no new Claude call,
  same length); cancel (`code:'cancelled'`, nothing left on screen); the three music styles (length,
  peak ≤ 0.31, fades); no console errors.
- Screenshots looked at: `/tmp/tr-media/shots/` (annotate-*, pop-viewer-*, pop-loader*, pdf-*, desk-pdf-*,
  video-cost, video-progress, video-frame-*, storyboard, frame-typing/click/human, video-player*,
  video-trilha-confirm).

## Known gaps
- The video is recorded in real time (MediaRecorder): the person waits about the length of the video, and
  the app must stay open; a hidden/minimised window can slow requestAnimationFrame (a timer keeps frames
  going, but the browser may still throttle).
- MP4 depends on the browser: this Chromium records `video/mp4` (avc1); older builds fall back to WebM.
- Music needs the AudioContext opened during the click: `create()` must be called from the click handler
  (see media-to-guide.md). Otherwise the video comes out silent (`warnings:['audio']`).
- `@page` margin boxes ("Página X de Y") need Chromium 131+ in the engine; older ones print without them.
- Fonts: Inter / Segoe UI / Source Serif are used when installed; Google Fonts are not loaded (offline
  print), so on Windows the PDF uses Segoe UI and Georgia.
- Arrow placement uses a simple edge-density map; on very crowded screens the arrow may cross text.
- Long tasks (> 20 steps with screenshots) send at most `maxCount` images to Claude; the other scenes use
  the recorded descriptions.
- `task.pop`/`task.video` do not become "stale" by themselves when the steps change (guide may mark it).
