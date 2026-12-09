# media → guide: wiring POP and Tutorial animado in the task panel

From: media (src/js/50-pop.js, src/js/51-video.js). For: guide (`TR.panel.render`, task view).
Nothing here blocks media; these are notes on how to call the APIs so the panel matches tela-13/14/15.

## POP button
```js
// "Criar POP" / "Refazer POP"
const res = await TR.pop.create(task, { loader: cardContainer /* or true for a small modal */ });
// res.pdfPath (null in a plain browser), res.htmlAssetId, res.assetId (PDF), res.code 'POP-CTB-001',
// res.version, res.note (friendly text: no Claude, PDF not saved, …), res.summary, res.warnings[]
// task.pop is ALREADY saved with TR.data.tasks.setMeta (pass {save:false} to skip).
TR.pop.open(task /* or task.id */, { onRedo: (t) => createPopAgain(t) });   // viewer (tela-14)
```
- `loader: Element` renders the tela-13 "Criando POP" card (spinner, title with animated dots, ✓ list)
  inside that element; it stays there showing "POP criado · N passos · M telas marcadas" until you
  remove it (`res` has no handle; just clear the container when you re-render).
- Errors reject with `{code, message}`; `code === 'cancelled'` when `signal` aborted. Show
  `M.friendly`-style text: `e.message` is already Portuguese and didactic.
- Show `res.note` (when not empty) as a toast or a small line under the button.

## Tutorial animado button
```js
if (!(await TR.video.confirmCost())) return;          // red "Atenção: consome muitos tokens" (+ trilha)
const res = await TR.video.create(task, { loader: true });   // modal with live preview + Cancelar
TR.video.open(task, { onRedo: (t) => makeVideoAgain(t) });   // player (tela-15)
```
- Call `confirmCost()` and `create()` from the same click handler, without other awaits in between if
  possible: `create()` opens the AudioContext right away so the recording carries the music (browser
  autoplay rule). If the sound is blocked the video is still made, without music (`res.warnings`
  includes `'audio'`, `res.note` explains).
- Rendering is real time: a 60 s tutorial takes about 60 s plus a few seconds. `loader: Element` shows the
  progress card (with the live preview) inside your container instead of a modal; `onProgress({stage,
  label, pct, detail})` is there if you want your own UI. Stages: script → music → render → save → upload.
- task.video is ALREADY saved with setMeta. The player's "Trilha" selector re-renders the video with the
  script Claude already wrote (`task.video.script`), so it costs no tokens; you do not need to handle it.

## Fields media writes (setMeta, system fields)
`task.pop = {assetId, pdfPath, htmlAssetId, status:'ready', updatedAt, code, version, steps, shots, history}`
`task.video = {path, assetId, status:'ready', updatedAt, mime, ext, durationMs, size, chapters, music, steps,
ai, script}`. Please keep the whole objects when you copy a task (e.g. duplicate): `code`/`version`/`history`
give the POP its number and revision table; `script` lets "Trilha" work without tokens. When the steps of a
task change, you may set `task.pop.status`/`task.video.status` to `'stale'` (or show "desatualizado")
if you want; media just recreates on "Refazer".

## Panel labels (tela-14 / tela-15)
POP ready: "Ver POP" → `TR.pop.open`, small line `POP-CTB-001 · versão 02`. Tutorial ready:
"Ver tutorial" → `TR.video.open`, line with `fmt(durationMs)` and the trilha.
