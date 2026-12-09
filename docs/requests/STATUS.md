# Status of the round-1 requests (integration, round 2)

One line per item: **done** (changed now, where), **already done** (the addressee had it; where it lives),
**declined** (why). "Verified" means the integrator read both sides of the code.

## data-to-lead.md
- §1 Declare `assets: {upload: "interact"}` → **already done**: it is in the planned final declaration (SPEC brief) and in
  the install prompt `skill/empacotar-task-rec/assets/prompt-instalacao.txt` line 16 (pack-to-lead §2).
- §2 Accepted asset types (`b64:` wrapping) → **already done** in `src/js/10-store.js`; information only, nobody reads `/_blob/` directly.
- §3 `archivedAt` for ui → **already done**: `TR.data.tasks.archive` writes/clears it (`src/js/12-data.js`); ui reads it (`31-tasks.js`).

## desk-to-engine.md
- §1 ASCII-escaped stdout → **already done**: `send()` in `engine/lib/proto.mjs`.
- §2 Session ids unique per engine process → **already done**: `s<n>-<6 hex>` (`RUN_TAG`, `engine/lib/session.mjs`).
- §3 Confirmations (`view.start` idempotent, `view.frame`, frame size = viewport CSS px, `clickCount`, scroll `x/y`,
  key names, clean stop on stdin close, `step.shot` shape) → **already done**: confirmed in `engine-to-desk.md`; verified in
  `engine/lib/session.mjs` and the bridge (`src/js/20-desk.js`).

## engine-to-desk.md (information)
- Answers + events + env vars + lookup order → **already done**: verified. Every event the app listens to
  (`frame`, `page.changed`, `session.closed`, `rec.step`, `rec.done`, `run.step`, `run.need`, `run.help`, `run.done`, plus the
  bridge's own `exit`) is emitted by `engine/lib/*.mjs` with the fields the app reads.

## engine-to-run.md (information for run and guide)
- Recording (`rec.start {shots}`, `rec.step {index, updated}` → replace, `rec.done {reason}`, `rec.stop`, `step.shot` →
  asset) → **already done** in `src/js/40-guide.js` (`startRecording`/`finishRecording`).
- `act` + `HUMAN_NEEDED` with `error.step` → **already done**: the bridge keeps the engine's extra error fields; the guide's
  discovery uses `e.step` (`40-guide.js`).
- `run.start/continue/resolve/abort`, `run.step {via, skipped}`, `run.help`, `run.done {fixes, errorCode, failedIndex}`,
  need kinds `login` and `vault` → **already done** in `src/js/60-exec.js` (`vault` → `TR.vault.ensureUnlocked()` →
  `run.continue`; `login` → the person types on the live view).
- `run.need.box` (what to highlight) → **done**: `TR.desk.liveView().needUser({box})` draws a red pulsing box over the live
  view (`src/js/20-desk.js` `setMark/placeMark`, `.dk-lv-mark` in `src/css/20-desk.css`); `TR.exec` and the guide's test pass
  `box` (`60-exec.js` `askPerson`, `40-guide.js` `waitNeedTest`).

## engine-to-vault.md (information)
- `vault.login/code/unlock/lock/status`, error codes (`NEED_2FA`, `NEED_DEVICE_CODE`, `NEED_2FA_METHOD` + `methods`,
  `CODE_INVALID`, `VAULT_AUTH`, `NO_PENDING`, …), org/collection/item/API commands → **already done**: verified every
  `call('vault.*', args)` in `src/js/65-vault.js` against `engine/lib/vault.mjs` (names and fields match; `updateItem` with an
  empty password keeps the old one). `method:'apikey'` is not used by the app (optional addition).

## guide-to-run.md
- Ask 1 "Trocar pasta" keeps the per-client `{{var}}` subfolder → **done**: `src/js/61-run.js` `keepSubfolder()` (uses
  `TR.panel.dest`) and the picker opens on the folder without the `{{var}}` part (`destBaseOf()`).
- Ask 2 `job.sessionId` stays documented → **already done** (`src/js/60-exec.js` header).

## guide-to-ui.md
- §1 Toasts on top of the chat composer → **done**: `src/js/05-ui.js` `placeToasts()` lifts the toast stack just above the
  visible `.layout-chat .composer` (task page, vault); elsewhere it stays at the bottom centre.
- §2 Note on the global `.empty` class → **done**: warning added to the class list at the top of `src/css/10-base.css`.

## guide-to-vault.md
- `status()` returns `{configured: boolean, …}` → **already done** (`src/js/65-vault.js` `status`).
- `pickItem({kind})` can create an item → **already done** ("Guardar uma nova" for admins; members are told to ask the admin).

## media-to-guide.md
- POP button: `TR.pop.create(task, {loader})`, `TR.pop.open(task, {onRedo})` → **already done** (`41-panel.js`
  `createPop/openPop`; `40-guide.js` `makePop` with the tela-13 card in the chat).
- Show `res.note` → **done**: the panel now shows it as a toast after "Criar POP" / "Criar tutorial animado"
  (`41-panel.js`); the guide already showed it for the POP and now also for the tutorial (`40-guide.js` `H.done`).
- Tutorial: `confirmCost()` then `create()` in the same click, AudioContext opened inside the click → **already done**:
  `51-video.js` opens it in the "Criar tutorial animado" click of `confirmCost()` and again first thing in `create()`; the
  panel and the guide call `create()` right after `confirmCost()` with no other await in between.
- Panel labels "Ver POP · POP-CTB-001 · versão 02" / "Ver tutorial · m:ss · trilha" → **already done** (`41-panel.js`).
- Keep whole `task.pop` / `task.video` when copying a task → **already done** (no copy/duplicate feature exists; versions and
  revert keep the objects).
- Mark POP/tutorial "stale" when steps change → **declined** for now: optional in the request; the panel already shows a
  "Desatualizado" chip when `pop.status === 'stale'`, and "Refazer" recreates. Automatic marking needs a rule for which
  changes count (title? description?) — left for the next round.

## pack-to-lead.md
- §1 Preset tag `#taskrec-preset` exactly once → **already done**, now also enforced: `build.py` fails unless the built page
  has exactly one `<title>Task REC</title>`, one manifest tag, one `taskrec-preset`, valid JSON in them, and the embedded
  engine JSON round-trips without `</script`.
- §2 Final capability declaration → **already done** (matches the planned declaration exactly).
- §3 `TR.version` in `00-core.js` → **already done** (`'1.0.0'`, unchanged).

## run-to-data.md
- §1 Keep `stopped` in `normRun` → **done** (`src/js/12-data.js`; `fail` defaults to `total - ok - stopped`).
- §2 Mention it in `runSummary` → **done**: "executou para 3 clientes — 1 concluída, 2 não executados"; a single run that was
  stopped logs "executou a tarefa — parada antes de terminar".

## ui-to-lead.md
- §1 19 missing icons → **done**: real `<symbol>`s (viewBox 0 0 24 24, stroke style of the sprite) for gear, logout, history,
  edit, palette, image, trash, info, user, shield, tag, briefcase, cart, truck, chart, building, scale, grid, right in
  `src/assets/sprite.svg.html`; the fallback in `05-ui.js` is no longer injected (it only fills ids the sprite lacks).
- §2 `archivedAt` → **already done** by data (see data-to-lead §3).

## vault-to-data.md (information)
- `vault/cfg.memberLinks` / `peopleMode` additive, `email` must pass `scrub()` → **already done**: `SECRET_KEY` in
  `src/js/12-data.js` does not match `email`.
- `vaultitems/{id}` uses the Bitwarden id → **already done** (`TR.data.vaultItems.save` keeps the given id).

## vault-to-guide.md
- §1 Default `vault.chat` mock answer must not ask for account data → **done** (`tests/mocks/sample-mock.js`).
- §2 What the guide gets from `status()` / `pickItem()` → **already done** (matches guide-to-vault.md).

## Protocol cross-check (integration task)
- Every `TR.desk.engine.call(cmd, args)` in `src/js` (browser.open/close, page.goto/snapshot/screenshot, act, view.start/
  stop/frame, input.click/type/key/scroll, rec.start/stop, run.start/continue/resolve/abort, pdf.render, vault.* and
  vault.api.*) exists in `engine/engine.mjs` + `engine/lib/*.mjs` with the same argument names; the demo simulator in
  `20-desk.js` answers the same commands with the same shapes. No mismatch found.

## Found by the integration run (tests/run-all.sh on the combined build)
- `tests/data/store.test.js` failed on the fresh build ("same query shares one subscription" → `[4,4]`): the vault module
  opened its two live watches (`vault/cfg`, `vaultitems`) at page load, even on the setup/login screens → **fixed** in
  `src/js/65-vault.js`: the cache and its watches start on `auth:changed` with a signed-in person (or on the first vault call).
  (Before, the data suites tested a stale `/tmp/tr-data` build; `tests/run-all.sh` now builds once and exports `TR_HTML`.)
- `tests/vault/engine.test.mjs`: the new site password was appended to the visible "Nome da senha" field (so it reached the
  db, the audit and the DOM) → **fixed** in `src/js/05-ui.js` `ui.modal`: the delayed autofocus (next animation frame) no
  longer moves the focus when it is already inside the modal, so typing into "Senha" never lands in the first field.
- Toasts on chat pages are also centred on the composer (chat column), and re-placed on view change and window resize
  (`src/js/05-ui.js` `placeToasts`).
- `build.py` reports the real size in bytes and MB of the written file.
