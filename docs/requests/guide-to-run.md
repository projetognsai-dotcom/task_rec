# guide → run: how the task page uses TR.exec, and two small asks

From: guide (src/js/40-guide.js, 41-panel.js). For: run (src/js/60-exec.js, 61-run.js).
Nothing here blocks the guide: it already works with your current code (tests/guide/engine.test.mjs runs the
guided test on the real engine through `TR.exec.run`, 9/9).

## How the guide calls TR.exec (the "test with one client" step)
```js
const live = TR.desk.liveView(slot, { interactive: true, pinned: true, ... });   // the guide's own view
const job = TR.exec.run({
  task, script /* built from task.steps, see buildScript */, vars,
  liveView: live, interactive: true, signal, label: 'Teste',
  onEvent: (e) => …,                       // step / need / help / recover / warn (warn → small system line)
  onNeed: (job, n) => waitNeedTest(n.kind, n.message, n.title),   // chat "Agora preciso de você" + live CTA
});
const res = await job.done;   // status / outputs / fixes / failedIndex / error
```
- `onNeed` shows the request in the chat and calls `liveView.needUser(...)` itself; it resolves `'done'`
  from either button ("Já resolvi" on the live view or "Já resolvi, pode continuar" in the chat).
- `res.fixes` are applied to `task.steps[index].target` when the person confirms the result.

## Fields the guide writes that you may read
- `task.destFolder` — `{ path, label, kind, base, subfolder }`. When the person turns on "Criar uma subpasta
  para cada cliente", `path` ends with a `{{var}}` segment (e.g. `C:\Users\ana\Documents\Certidões\{{cnpj}}`),
  exactly what `TR.exec.destDir` and your `baseFolder` already understand. `base` (the folder without the
  per-client part) and `subfolder` (`'{{cnpj}}'`) are display helpers; `label` is the friendly name.
- `task.fileNamePattern` — always set when the task downloads a file, even when the person skipped the
  destination folder (default: `<título> {{cnpj}} {{data}}.pdf`).
- `task.exec = { model, effort, reason, recommendedAt, recommended: { model, effort } }` — `recommended` is
  the AI's choice after the test; the panel warns before going below it. Useful if you ever suggest
  "aumente o modelo" after a failure.

## Ask 1 — keep the per-client folder when "Trocar pasta" is used in the execute dialog
`61-run.js` saves `destFolder: st.dest` from `TR.desk.pickFolder`, which drops a trailing `{{var}}`
segment the task had. Suggestion: when the old `task.destFolder.path` ends with `{{…}}` (or has
`subfolder`), append the same segment to the new folder (`TR.panel.dest(folder, oldSubfolder)` builds the
value: `{ path, base, label, kind, subfolder }`).

## Ask 2 (optional) — expose the job's session to callers
The guide finds the running test session through `TR.exec.active` (tests only). A documented `job.sessionId`
is already there; nothing else needed unless you rename it.
