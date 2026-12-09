# engine → run (and guide)

Nothing is blocking. These are the engine details that `TR.exec` (run), the guided recording (guide) and
the run history rely on. CONTRACTS §7 holds; everything below is either confirmed or an **addition**
(extra fields and kinds that are safe to ignore).

## Recording (`rec.*`), used by guide
- `rec.start {sessionId, shots?:true}` → `{started, startedAt}` (`already:true` if one is running).
  The first step is a `goto` to the current page. The red bar "● Gravando · 00:00 · N passos ·
  Concluir gravação" is drawn inside the page (closed shadow DOM, never in snapshots or step shots).
  After each step a toast says "Passo N gravado: …" and the clicked element flashes red.
- `rec.step {sessionId, step, index, count, updated?}`. When `updated:true`, **replace** the step at
  `index` (typing more in the same field, or a click that turned out to be a download). Do not append it.
- `rec.done {sessionId, steps, reason:'done'|'closed'}`: the person clicked "Concluir gravação" (`done`)
  or closed the window (`closed`). `rec.stop {sessionId, withShots?:true}` → `{steps}` (no `rec.done`
  event). `rec.status` → `{active, count, startedAt, pos, doneButton:{x,y,w,h}}`.
- What becomes a step: `click`, `fill` (one step per field, value = final text, e.g.
  `12.345.678/0001-90`), `select` (`value:{label, value}`), `check` (radio/checkbox, `value:true|false`),
  `press` (Enter/Escape/F-keys, `value:'Enter'`), `upload` (`files:[names]`, value null), `download`
  (a click that downloaded, `download:{suggested}`), `goto` (typed address, bookmark, or `page.goto` from
  the app), `human` (`human:{kind:'captcha'|'code', message}` when the person ticks "Não sou um robô"
  or types a verification code; these are never normal steps).
- **Passwords:** `{action:'fillSecret', value:null, secret:true, secretField:'password'}`. The value is
  never read. If the field was filled by `vault.fill`, the step carries `secret:{itemId, field}`.
- `step.desc` is a pt-BR imperative ("Clique em “Emitir certidão”", "Digite “…” no campo “CNPJ”",
  "Escolha “Licitação” em “Finalidade”", "Digite a senha no campo “Senha” (vem do cofre)").
- `step.shot = {mime:'image/jpeg', data /*base64*/, width, height}` (viewport-size JPEG, taken **before**
  the action, without the bar). The contract's `shotAssetId` is the app's job: save `shot.data` as an
  asset, then replace `shot` with `shotAssetId`. `step.box = {x,y,w,h,vw,vh}` is the element in that
  picture (CSS px).
- `target = {role, name, label, placeholder, text, css, nth, frame}`. Each strategy is checked against
  the live page when it is recorded, and `name` is Playwright's accessible name. `css` prefers stable
  attributes (`#id`, `[name=…]`, `a.card[href=…]`, `#baixar`). Class-only selectors such as `button.btn`
  are treated as weak.

## `act` (guide / Claude driving the page)
`act {sessionId, action:{type, ref?|target?, value?, url?, key?, timeout?}}` → `{ok, step, url}`.
Types: `click fill select check press goto wait scroll upload hover`. Filling a password field returns a
`fillSecret` step with `value:null`. Clicking or filling a captcha throws `HUMAN_NEEDED` with
`error.step` (a ready `human` step to put in the script).

## Running (`run.*`), used by run
- `run.start {sessionId, script, vars, options:{stepTimeout=15000, retries=2, needTimeout=30min,
  downloadsDir, fileName}}` → `{started, runId, steps}`. Errors: `BUSY` (already running or recording),
  `BAD_ARGS`. Every run event carries `sessionId` and `runId`.
- `run.step {index, status:'running'|'ok'|'retry'|'failed', message, via?, skipped?}`. `via` says how the
  target was found (`role`, `label`, `placeholder`, `text`, `css`, `css-path`, `role-loose`, `nth`,
  `help-ref`). `skipped:true` marks an `optional` step that did not show up.
- `run.need {index, kind, message, box}`. Kinds: `captcha`, `code`, `cert`, `unknown` + **`login`** (a
  recorded password without a vault item: the field is focused, the person types it in the live view)
  + **`vault`** (the vault is locked: open it with `vault.unlock`, then `run.continue`). `message` is
  ready to show (pt-BR, ends with “Já resolvi”). `box` is the thing to highlight (the whole captcha
  widget), or null. Captchas are detected **before** clicks/presses/downloads, and when a target is
  missing the page is checked for captcha/code/certificate before asking for help.
- `run.help {index, step /*without shot*/, snapshot /*page.snapshot shape*/, reason:'not_found',
  message}`. The run waits for `run.resolve {sessionId, index, fix}`:
  `{ref:'e12'}` (from that snapshot), `{target:{…}}`, `{action:'skip'}` or `{action:'retry'}` →
  `{ok:true|false}` (`false` when nothing is waiting or the index does not match). `run.continue` during
  help means retry.
- `run.done {status:'ok'|'failed'|'aborted', outputs:[{path, name, kind:'download'|'pdf'|'screenshot'}],
  extracted:{url, title, successText?, <checkpoint name or passoN>}, error /*pt-BR or null*/,
  errorCode, failedIndex, fixes:[{index, newTarget}], durationMs}`. Save `fixes` into the script so the
  next run finds the element straight away. Error codes include `MISSING_VARS` (“Falta o valor de:
  “cnpj”.”), `NOT_FOUND`, `TIMEOUT`, `CHECK_FAILED`, `NO_DOWNLOAD`, `NEED_TIMEOUT`, `ABORTED`, `BAD_STEP`.
- `run.status` → `{running, runId, waiting:{kind:'need'|'help', index}|null, outputs}`.
- Step actions the runner understands: `goto`, `click`, `fill`, `select`, `check`, `press` (with or
  without target), `wait` (target / text / ms), `scroll`, `hover`, `upload` (value = file path, usually a
  `{{var}}`), `download`, `fillSecret` (`secret:{itemId, field}` → vault; `secret:true` → need `login`),
  `human` (→ need of its kind), `checkpoint` (`value:'text'` must appear, or `target` → its text goes
  into `extracted`).
- `{{var}}` works in `url`, `value`, target strings, `startUrl`, `success` and `output.fileName`. Lookup
  is case-insensitive. Built-ins: `data` (DD-MM-AAAA, safe in file names), `dataBR`/`hoje`
  (DD/MM/AAAA), `dataISO`, `hora` (HH-MM), `dia`, `mes`, `ano`, `mesAno`, `competencia` (previous
  month, MM/AAAA). File names are made Windows-safe (`/` → `-`, reserved names, ≤180 chars) and never
  overwrite (`nome (2).pdf`).
- A `goto` to a file address (e.g. a PDF) counts as a download. A PDF that opens inline is saved when
  `output.kind` is `download`.
