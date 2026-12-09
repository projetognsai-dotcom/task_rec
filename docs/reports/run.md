# Report: run node

This node does three things:
- **`TR.exec`** is the shared executor (CONTRACTS §8). It runs a task's script in the engine, shows it in a live view, and handles the moments when a person or Claude is needed. Both the guide (test run) and run use it.
- **`TR.run`** is the "Executar" dialog, the view `'run'` (Execução, SPEC §7, mockups tela-16 and tela-17), and the history of past runs.
- **Tests** for both, in demo mode and with the real engine.

## Files

| File | What it does |
|---|---|
| `src/js/60-exec.js` | `TR.exec`. It opens the browser session and the live view, then runs `run.start`. It listens to `run.step`, `run.need`, `run.help` and `run.done`. It asks the person (needUser) or Claude (`exec.recover`), checks the vault, and keeps outputs in the destination folder. It also handles abort and closes the session. |
| `src/js/61-run.js` | `TR.run`. The Executar dialog has two modes, "Para um cliente" and "Para vários clientes" (xlsx/csv). The view `'run'` holds the batch scheduler, queue, live view, summary and fix-saving. Also: the result spreadsheet, the desktop notification, and the history modal. |
| `src/css/60-run.css` | Styles with the `.rn-` prefix: dialog, run view (grid with the live view on the left and the queue on the right), summary, history. Uses only tokens and components from `10-base.css` (`.btn`, `.chip`, `.notebox`, `.field`, `.check`). |
| `tests/run/lib.mjs` | Test helpers: `step`/`shot`/`finish`, `seed` (admin, area and a ready task), `waitDone`, `routeXlsx` (cdnjs → vendored SheetJS). |
| `tests/run/demo.test.mjs` | Plain Chromium in demo mode: 14 checks, 21 screenshots. |
| `tests/run/engine.test.mjs` | `tests/harness.mjs` with the **real engine** on `tests/fixtures/site`: 7 checks, 9 screenshots. |
| `tests/run/vendor/xlsx.full.min.js` | SheetJS 0.18.5 (Apache-2.0), used only by the tests. cdnjs cannot be reached from this machine, so the tests route the cdnjs URL to this copy. The app itself still loads SheetJS from cdnjs, lazily. |
| `docs/requests/run-to-data.md` | Asks data to keep `stopped` in run records and log lines. Not blocking. |

## Public API

### `TR.exec` (CONTRACTS §8, plus extras marked +)
```js
const job = TR.exec.run({ task, script, vars, liveContainer, interactive: true, onEvent, signal,
  + liveView,        // drive an existing TR.desk.liveView (not destroyed by the job)
  + sessionId,       // reuse an open browser session (not closed by the job)
  + onNeed(job, need) → Promise<'done'|…>   // handle "a person is needed" yourself (default: liveView.needUser)
  + destDir,         // string | {path}: overrides task.destFolder; may contain {{var}} / {{cliente}}
  + label, pinned, keepOpen, keepView, headed, stepTimeout, fileName })
await job.done → { status: 'ok'|'failed'|'aborted', outputs: [{path, name, kind}], fixes: [{index, newTarget}],
                   durationMs, error /* pt-BR or null */,
                   + recoveries: [{index, via: 'ai'|'person'|'skip', reason}], errorCode, extracted, failedIndex,
                   + destDir, warning, sessionId, lastFrame /* JPEG data URL of the last frame */ }
job.abort()   + job.close() + job.resolveNeed() + job.sessionId/state/view/need/index/total
onEvent({type, job, …}): open | step {index,total,status,message,desc,via,skipped} | need {index,kind,message,help?}
                         | resume | help {index,message} | recover {index,via,reason} | warn {message} | done {result}
+ helpers: TR.exec.scriptOf(task), vars(task, values, {label}), destDir(task, {override, vars}), fileName(pattern, vars, ext),
  subst(str, vars), builtins(date), safeName(name), needsVault(task, script), applyFixes(task, fixes) → patch,
  fixSummary(task, fixes), active (Set of running jobs), _internals {recoverPrompt, readAnswer, cleanTarget}
```

How a run goes:
- **Script.** It is `task.script`. Without one, it is built from `task.steps`. In demo mode only, the demo script is used.
- **Destination.**
  - It is `destDir`, else `task.destFolder.path`, else `cfg.defaultFolder`, else `~/Documents/Task REC/<título>`.
  - A path segment with `{{var}}` becomes one folder per client, for example `…\Certidões\{{cliente}}`.
  - If the folder cannot be created (for example, a network share is offline), files go to the default folder. The warning is shown in the run view.
- **Vault.** When the script uses the vault, `TR.vault.ensureUnlocked()` is called before the browser opens. This is feature-detected, because there is no vault module yet. A `run.need` of kind `vault` calls it again, then `run.continue`.
- **Browser.** `browser.open` runs `headless`, or `headed` for an A3 certificate. It sets `downloadsDir` to the destination and adds `clientCert` for an A1 certificate.
- **Start.** `run.start` gets `options.fileName` = `fileName` option, or `task.fileNamePattern`, or `script.output.fileName`. The engine fills in `{{var}}` and `{{data}}` (dd-mm-aaaa) and makes names Windows-safe and unique. An output saved outside the destination is copied into it.
- **Needs** (captcha, code, certificate, login). The live view shows its "Sua vez" call to action. "Já resolvi" sends `run.continue`. With `interactive:false`, the run fails with `NEEDS_PERSON` instead.
- **Help** (`run.help`):
  1. Claude is asked first, up to 2 times per step. The call is `TR.ai.ask({kind:'exec.recover', json:true, model: task.exec.model || 'claude-sonnet-5-5', effort: task.exec.effort || 'low'})`.
  2. The prompt holds the task, the step, the recorded target, the page title, URL and visible text, and the list of visible elements (ref, role, name, label). It never includes field values.
  3. The answer can be `{ref}` (checked against the snapshot), `{target}` (keys whitelisted), `{action:'skip'}` or `{action:'human', message, then}`. It is sent with `run.resolve`.
  4. If Claude is unavailable, cannot tell, or answers `human`, the person is asked: "Preciso da sua ajuda neste passo". They do the step on the live view, then press "Já resolvi". The step is then skipped, or retried when Claude said `then:'retry'`.
- **End.** The browser closes. `lastFrame` keeps the last screen so the summary can show it.

### `TR.run`
- `openExecute(taskId, {mode})`: opens the "Executar tarefa" dialog. For a draft task, it shows a toast and opens the guide instead.
- view `'run'` with params `{taskId, token}`, and `TR.run.start({task, mode:'one'|'batch', rows:[{label, values}], dest, source})`. `start` opens the view without the dialog. A finished run stays tied to its token, so going "back" to it shows the result and never runs again.
- `history(taskId)`: modal "Execuções de “…”" with one expandable item per run: when, who, how many clients, result chips, duration. Each row shows its file links (open the file) and its error. Without runs, it shows an empty state.
- Helpers: `validate(kind, value, {optional}) → {ok, value, error, warn}`, `kindOf(var)`, `parseCSV(text)`, `readSheet(File)`, `matchColumns(vars, header, rows)`, `current()` (the batch on screen).
- Events: `TR.bus` `run:done {taskId, total, ok, fail}`.

## What the screens do
- **Dialog**
  - "Para um cliente": one field per `task.vars`, with checks when the field loses focus:
    - CNPJ: also the 2026 alphanumeric CNPJ. Missing leading zeros are added back. It is reformatted to 00.000.000/0000-00.
    - CPF and dates: dd/mm/aa(aa), ISO, or an Excel serial number.
    - Numbers.
    - An error blocks the run. A check digit that looks wrong is a yellow warning; a second click on "Executar agora" confirms it.
  - "Para vários clientes":
    - Pick or drop a file: .xlsx, .xls, .xlsm, .ods or .csv. CSV may use `;`, `,` or tab; text is UTF-8 or Windows-1252.
    - A title line above the header row is skipped. With several sheets, a sheet selector appears.
    - Columns are matched to variables automatically by name, synonyms and content. The chips say "achei sozinho" or "falta escolher", and every match can be changed. There is also a "Nome do cliente" column.
    - Preview of up to 200 rows with checkboxes. Rows with wrong data are red and start unchecked. Rows to check are yellow.
  - Destination: "Salvar em …" with "Trocar pasta" (`TR.desk.pickFolder`). After changing it, the checkbox "Usar sempre esta pasta nesta tarefa" saves it with `tasks.change`.
  - Access line: certificate, vault or login. Tip: "Pode continuar usando o computador…".
- **Run view**
  - Top: crumb back to the task, then the state ("Executando", "Precisa de você", "Pausada", "Parando…", "Concluída", "Terminou com erros", "Parada") and the title. Buttons: Pausar/Continuar (batch only) and Parar (asks to confirm).
  - Large live view.
  - Side: "Passo n de N" with the list of steps (single client), or "3 de 12 clientes" with 4 tiles and the queue (batch). Queue rows are: Na fila, executando "Passo n de N", precisa de você (+ "Resolver"), Concluída · file name (+ open), erro (message), Não executado.
  - A person's turn that is not on screen shows an amber line: "X precisa de você… Clique em Resolver… Enquanto isso, sigo com os próximos clientes."
- **Summary**
  - Title and counts, with how long it took.
  - Single client: the error explained, the files with "Abrir", and the last screen.
  - Batch: the list "O que deu errado".
  - "Abrir pasta" and "Abrir planilha" (the result spreadsheet).
  - "Salvar a correção na tarefa?" (after fixes by Claude): `TR.exec.applyFixes` + `tasks.change`, which shows the confirmation and creates a new version.
  - Actions: "Tentar de novo os que deram erro (N)", "Executar os que faltaram (N)", "Executar de novo" (single run that was stopped), "Nova execução", "Execuções anteriores", "Voltar para a tarefa".
  - At the end, `TR.data.runs.add` is called. It also writes the log line, so no separate `TR.audit.log` is made; that is the fallback when `runs.add` is missing.
  - A desktop notification is sent: always for a batch, and for a single run only when the window is not in focus. It is feature-detected, needs the permission to be granted, and is at most 300 characters. The dialog asks for the permission (from the click) when its state is `prompt`.
- **Leaving the view while it runs** asks "Sair da tela de execução?". "Parar e sair" stops the run; what already finished stays saved.

## Differences from the contract and the mockups
- **Needs during a batch are parked.** When a client needs the person, the next client starts in a new browser session, and the waiting one stays in the queue with "Resolver". At most 3 sessions are open at once (1 running and up to 2 waiting). A single run shows its need straight away.
- **"Pausar"** lets the client that already started finish (it can still ask for the person), then waits for "Continuar". The engine has no pause.
- **Result spreadsheet** (an addition). When the clients came from a spreadsheet, the folder also gets "<planilha> - resultado dd-mm-aaaa hh-mm" with the original columns plus "Resultado Task REC", "Arquivo" and "Observação". It is .xlsx when the input was xlsx, and CSV with `;` and a BOM otherwise.
- **`{{cliente}}`.** In a batch, the name of the row is available to the script, the file name and the folder, unless the task already has a variable with that name.
- **Run record.** `fail` counts only real errors in a batch; `stopped` is sent too (see the request to data). For a single run, `fail = total - ok`. Each row has `status: ok|fail|stopped`, its output paths and its error.
- **Result shape.** `job.done` carries more than §8: `recoveries`, `errorCode`, `extracted`, `failedIndex`, `destDir`, `warning`, `sessionId` and `lastFrame`. The `TR.exec.run` options listed above as extras are also additions. All of these are optional.
- **Draft tasks** cannot be executed from the dialog; it sends the person to the guide.

## How I tested
- **Build:** `python3 build.py --out /tmp/tr-run/task-rec.html` builds without errors. Syntax check with `new Function` on both JS files.
- **`node tests/run/demo.test.mjs`** (plain Chromium, `?demo&demoSpeed=0.25`): **14/14**, no console errors. Checks:
  - helpers: CNPJ (with leading zeros, wrong digit, alphanumeric), CPF, dates, numbers, CSV with `;` and `,`, column matching, file names;
  - dialog for one client: invalid CNPJ blocks, valid one is reformatted;
  - run with the demo captcha: "Precisa de você", then "Já resolvi", then the summary with the file `Certidão 11.222.333-0001-81 <data>.pdf` (it exists in the demo fs) and a `runs.add` record;
  - going back to the run view does not run again;
  - history;
  - CSV batch with 4 rows, the invalid one unchecked: parked needs, "Resolver", 3 files, and a result CSV with "Não selecionado" for the left-out row;
  - xlsx with a title line and two sheets, loaded lazily through the cdnjs URL: leading zero restored, sheet selector;
  - Parar, then "Executar os que faltaram (3)";
  - leaving while it runs: "Ficar aqui", then "Parar e sair";
  - history with 4 runs and an empty state;
  - Pausar/Continuar;
  - vault refused (stub `TR.vault`): nothing runs and a plain warning is shown;
  - narrow window (860 px): no horizontal scroll.
- **`node tests/run/engine.test.mjs`** (harness + real engine + fixtures site): **7/7**, no console errors. Checks:
  - one client through the 7-step CND script: the captcha need appears at step 6 and is solved by clicking the checkbox **on the live view canvas**, then "Já resolvi". The PDF lands at `~/Documents/Task REC/<título>/Certidão 11.222.333-0001-81 <data>.pdf` (starts with `%PDF-`). "Abrir pasta" calls `shell.openPath`.
  - 3-row CSV batch with destination `~/Documents/Certidões/{{cliente}}`: 3 captchas solved through "Resolver", 3 PDFs in per-client folders, a result CSV with 3 "Concluída", and `notification.show` ("… 3 concluídas.", at most 300 characters).
  - site changed (`certidao-negativa-v2.html`, button renamed): `run.help`, then one `exec.recover` (model `claude-sonnet-5-5`, effort `low`, `json:true`, marker present, no CNPJ value in the prompt), then `run.resolve {ref}`, then ok. "Salvar a correção na tarefa?" leads to the `tasks.change` confirmation and version 2 with `Gerar documento`. The next run needs no help.
  - Claude unavailable: "Preciso da sua ajuda neste passo". The person clicks "Gerar documento" on the live view, then "Já resolvi", and the run finishes. There is nothing to save afterwards.
  - no job is left running at the end.
- **Screenshots** (deviceScaleFactor 1) are in `/tmp/tr-run/shots/`, and I looked at all of them. Fixes from that review:
  - the header row is detected below a title line;
  - the "Resolver" button is no longer rebuilt on every repaint, which made clicks get lost on the real engine;
  - the count line separates red (left out) from yellow (to check);
  - the help message for the person is clearer, and it now shows in the queue as a need;
  - the history columns are aligned;
  - "Não executado" is not repeated in the history.

## Known gaps
- **The run lives in the open window.** Leaving the view (after the confirmation) or reloading the app stops it. There is no background queue and no way to resume after a restart.
- **Highlight of the captcha box.** The live view's `needUser` has no `box` option, so the engine's `run.need.box` is not highlighted in real mode. The demo simulator draws its own highlight.
- **No vault module yet.** The vault path is feature-detected and was tested only with a stub. A `run.need` of kind `vault` was not covered with the real engine.
- **Clicking "Já resolvi" without solving.** For a captcha, the engine checks again and asks again. For `human`/help steps there is no check: the step is skipped or retried.
- **SheetJS comes from cdnjs at run time** (lazy). Offline, the dialog suggests saving the spreadsheet as CSV. Only CSV/xlsx were tested; .xls and .ods go through SheetJS untested.
- **Preview limit.** The preview shows 200 rows, but all checked rows run. Rows beyond 200 are always checked unless they are invalid. There is no limit on batch size.
- **History is not paginated.** It shows up to 200 runs per task. The data layer trims old months by size.
- **Notifications in the dialog.** The permission request is skipped when its state is not `prompt` (for example, when it was refused).
