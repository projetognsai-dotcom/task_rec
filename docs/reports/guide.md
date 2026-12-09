# Report: guide node

This node builds the **task page**: the view `'task'` that `TR.guide.open` opens. It covers SPEC §2.4, §5 and §6
and the mockups tela-04 to tela-14.
- **New task.** A chat guides the person through recording. There are two options: "Eu mostro como faz"
  (Opção 1, recording) and "Deixa que o Claude descobre" (Opção 2, discovery). After that come the clean
  steps, the destination folder and file name, template files, access, a test with one client, the
  execution model chosen by the AI, the POP, and then "pronto".
- **Ready task.** The page shows a summary card and a big "▶ Executar" button (`TR.run.openExecute`).
  The person can ask for changes in the chat ("task.edit" → patch card → `TR.data.tasks.change`). The
  recording conversation is folded away.
- **Right panel** (`TR.panel`, 41-panel.js). It holds Arquivos modelo, Pasta de destino, POP, Tutorial animado
  and Modelo de execução. The Modelo de execução notice is exactly *"Escolhido pela IA para rodar esta tarefa
  com confiança, rapidez e economia. Não diminua. Só aumente se a tarefa falhar."*

## Files

| File | What it does |
|---|---|
| `src/js/40-guide.js` | `TR.guide` and the view `'task'`. It contains the scripted guided flow and the calls to Claude through `TR.ai`, always with `TR.RECORD_MODEL` (Opus 5.5 · médio). It also covers recording (`rec.start/stop` and live steps), discovery (a `discover.step` loop on page snapshots plus screenshots), `steps.clean`, `template.read` (CSV/TXT, and xlsx/xls/ods through SheetJS loaded lazily from cdnjs), and the test through `TR.exec.run` (with a small built-in runner as fallback). Finally: `script.final` with the execution-model rubric, the POP through `TR.pop.create`, the ready page, the `task.edit` patches, and the composer (no "+"; mic through `TR.use('dictation')`; the note "Gravação: Opus 5.5 · médio"). |
| `src/js/41-panel.js` | `TR.panel.render`, the right panel. It also has the helpers `saveTask`, `friendlyPattern`, `dest`, `destBase`, `EXEC_NOTE` and `EXEC_WAIT`. |
| `src/css/40-guide.css` | Styles with the `.gd-` prefix (chat, cards, live slot, summary) and the `.pn-` prefix (panel). It uses tokens and components from `10-base.css`. |
| `tests/mocks/sample-mock.js` | A scripted `window.claude` for tests. It covers every kind the guide uses (`objective`, `discover.step` driven by the snapshot lines, `steps.clean`, `template.read`, `script.final`, `chat`, `task.edit`, `exec.recover`, `pop.text`, and others). It has extras: `register`, `calls`, `delay` and `fail`. |
| `tests/guide/lib.mjs` | Test helpers: build, open the app, setup, choose/send/waitStage/waitText, shots, and failure capture (the shot plus the `TR.guide.state()` and the last chat text). |
| `tests/guide/demo.test.mjs` | Plain Chromium in demo mode (`?demo`): 28 checks in 3 suites (`rec`, `disc`, `resume`). |
| `tests/guide/engine.test.mjs` | `tests/harness.mjs` with the **real engine** on `tests/fixtures/site`, headed under Xvfb: 9 checks. |
| `docs/requests/guide-to-run.md` | How the guide calls `TR.exec`, plus two small asks. "Trocar pasta" drops the `{{var}}` subfolder; `job.sessionId` should stay documented. |
| `docs/requests/guide-to-ui.md` | The toast covers the composer's send button. A note on the global `.empty` class. |
| `docs/requests/guide-to-vault.md` | What the guide calls on `TR.vault`: `status().configured`, and `pickItem({kind})` with kind login, govbr or cert-a1. The picker should also be able to create an item. |

## Public API

```js
TR.guide.open(taskId | null, { areaId })   // → TR.ui.go('task', {taskId, areaId}); null = new task
TR.guide.state()   // read-only: {taskId, stage, mode:'new'|'ready', proc:'record'|'discover'|'test'|null,
                   //             session, steps, msgs, access, status} | null
TR.guide.send(text)                         // same as typing in the composer (tests, dictation)
TR.guide.PERSONA, rich(text) → Node, extractText(file) → text, findUrl(text), localExec(task), buildScript(task)
// view 'task': { fill: true, render, beforeLeave (asks before leaving a recording/discovery/test), leave }

const api = TR.panel.render(container, task | null, { onChange, onAddTemplate, onCreatePop, onCreateVideo, onExpand });
// api: { el, task, update(task), highlight(section, {badge}), setBusy(section, on, text), setCompact(on), compact, destroy() }
TR.panel.saveTask(task, patch, summary, { confirmed })  // draft → saveDraft; ready → tasks.change (confirm + version)
TR.panel.friendlyPattern('CND {{cnpj}} {{data}}.pdf')   // → 'CND {cnpj} {data}.pdf'
TR.panel.dest(folder, '{{cnpj}}' | '')   // → {path: base + '{{cnpj}}' segment, base, label, kind, subfolder}
TR.panel.destBase(task.destFolder)        // the folder without the per-client segment
TR.panel.EXEC_NOTE, TR.panel.EXEC_WAIT
```

The guide saves these task fields: `title`, `objective`, `startUrl`, `method`, `steps` (with `vars`), `templates`,
`destFolder`, `fileNamePattern`, `access` (`{kind, vaultItemId, certPath?, note?}`, never a value), `script`,
`desc2`, `descFull` and `category`, plus `exec` (`{model, effort, reason, recommendedAt, recommended}`).
The chat is saved in `TR.data.chats`.

## Deviations (and why)

- **`destFolder` per client.** When the person turns on "Criar uma subpasta para cada cliente", `path` ends with
  a `{{var}}` segment, which is what `TR.exec.destDir` already understands. `base` and `subfolder` are display
  helpers.
- **`fileNamePattern` is always set when the task downloads a file**, even if the person skipped the
  destination step (default: `<título> {{cnpj}} {{data}}.pdf`). Without it, the real engine kept the site's
  file name.
- **`exec.recommended` and `exec.recommendedAt`** keep the AI's choice. The panel warns only when the person goes
  **below** it, with a single dialog: the warning is the confirmation, and it says that a ready task gets a
  new version. Raising the model asks once, through `tasks.change`.
- **Recording in demo mode** runs headless, with the in-app live view. With the real engine, the recording
  opens a headed browser window, as SPEC asks, and the chat follows the steps live.
- **The test uses `TR.exec.run`** with the guide's own live view and `onNeed`, so the "Agora preciso de você"
  message shows in the chat and a CTA shows on the live view. If `TR.exec` is missing, a small built-in
  runner (`miniRun`) does the same steps.
- **Snapshot lines sent to Claude mark checkboxes `[marcado]` / `[desmarcado]`.** Without this, discovery
  kept clicking a captcha that was already solved, because the real engine sends `checked` as a boolean.
- **Saving the chat.** Saves are debounced, with a 1.5 s cap, and flushed on `pagehide`. Answers typed
  instead of a button click mark that question as answered.
- **Changes on a ready task.** The guide now calls `tasks.change` directly, with a summary, instead of
  `saveDraft`, which warned and converted the call. If the person cancels the confirmation, nothing
  happens: no "Recebi…" message and no new version.
- **Composer, per SPEC.** It has no "+" and no model selects, and shows a fixed recording note. The mockups
  show older variants. "Tutorial animado" replaces the mockups' "Vídeo guia".

## How it was tested

```bash
python3 build.py --out /tmp/tr-guide/task-rec.html
node tests/guide/demo.test.mjs            # 28/28 ok  (suites: rec 17, disc 7, resume 4; or pass one name)
node tests/guide/engine.test.mjs          # 9/9 ok    (re-runs itself under xvfb-run when there is no DISPLAY)
```

- **demo `rec` suite.** It covers:
  - welcome (no "+", the recording note, the panel order) and title normalisation;
  - the objective, the options and the tutorial, the recording with live steps, cleaned steps, and editing
    a step;
  - the destination with a subfolder and file name, and a CSV template;
  - the summary, then a test with the captcha "Sua vez" → "Já resolvi" and the file renamed;
  - the exec model and the POP, then finalize; raising and lowering the model;
  - the ready page after a reload, a change by chat (patch → version), and the history;
  - an **.xlsx from the panel "+" read with SheetJS**: cancelling the confirmation changes nothing, and
    confirming creates a new version, reads the rows and columns, and adds "Recebi o arquivo pelo painel";
  - "Executar tarefa" opens `.rn-modal`, and there are no console errors.
- **demo `disc` suite.** Opção 2 with the live view pinned. Claude asks for the CNPJ, the captcha goes to the
  person, and discovery stops at the download. The rest of the flow runs up to "pronto".
- **demo `resume` suite.** Without Claude, the guide falls back to local text and Opção 2 points to Opção 1. A
  reload in the middle shows "Continuando de onde você parou". Leaving during a recording asks first.
- **engine suite (real engine, fixtures site).** It covers:
  - Opção 1 recorded in a headed Chromium: clicks, typing and keys through the engine's input commands;
  - the cleaned steps (`{{cnpj}}`, the human captcha step, screenshots kept);
  - the test through `TR.exec`, with the captcha solved on the job's session; the PDF is saved as
    `Documents/Task REC/<título>/Emitir CND … <cnpj> <dd-mm-aaaa>.pdf`;
  - exec recommended, the POP ready, and the task ready;
  - Opção 2 discovery on the real engine;
  - no console errors, and no secret in the engine log.
- **Screenshots.** They are in `/tmp/tr-guide/shots`. They were compared with tela-04, -07, -13 and -14.

## Known gaps

- **Access step.** The step that picks a vault item for a login, gov.br or a certificate is not tested end to
  end, because `src/js/65-vault.js` was not there. The guide uses feature detection; see guide-to-vault.md.
- **Dictation.** The mic (`TR.use('dictation')`) is wired but not tested; the module was not available.
- **Recording on Windows.** The headed recording was checked only on Linux/Xvfb. Windows paths are joined with
  `TR.desk.path.join`, with a separator fallback. Only demo mode exercises them: the demo desk uses
  `C:\Users\…` folders, and the test checks the `\{{cnpj}}` segment.
- **Real Claude.** Every test uses the scripted mock. The prompts are written for Opus 5.5 · médio, but the
  quality of real answers was not measured.
- **Untested flows.** "Gravar de novo" on a ready task (a shadow draft that becomes one change at the end)
  and "Criar tutorial animado" from the panel are not tested end to end.
- **Other modules.**
  - The toast covers the composer's send button for a few seconds after setup. This is a ui issue; see
    the request.
  - The run dialog's "Trocar pasta" drops the per-client `{{var}}` subfolder. This is a run issue; see
    the request.
