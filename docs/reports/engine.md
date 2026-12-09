# Report: engine node

The local Node engine of Task REC (CONTRACTS §7) is `node engine.mjs`, which speaks JSON Lines on
stdin/stdout and logs to stderr. It drives Edge/Chrome through Playwright: sessions, live view, input,
snapshots, `act`, recording, replaying scripts and PDF. It also drives the Bitwarden vault through the
official CLI and the organization Public API. **No secret value ever leaves the process.** The leak test
proves it, and the engine's own counter shows the masking safety net was never needed.

**Result: 57/57 engine tests** (`node engine/test/run-all.mjs`, about 60 s). The desk node's
`tests/desk/engine.test.mjs` passes 13/13 against this engine. The build to
`/tmp/tr-engine/task-rec.html` embeds the 12 engine files.

## Files

| File | What it holds |
|---|---|
| `engine/engine.mjs` | Entry point: command table, JSON Lines loop, `ready` event, `hello`/`ping`/`engine.sessions`/`engine.stats`/`shutdown`, input ordering per session, clean shutdown (stdin closed, SIGTERM) |
| `engine/lib/proto.mjs` | `send`/`emit`/`log`, errors (`err`, `toProtoError` → friendly pt-BR), **secret masking** (`addSecret`, `scrubStr`, masking counters), stdout escaped to pure ASCII |
| `engine/lib/util.mjs` | Windows-safe file names, `uniquePath`, `ensureDir` (safe mkdir -p), `{{var}}` + built-ins, pt-BR step descriptions and toasts |
| `engine/lib/browsers.mjs` | Playwright lookup (import `playwright-core` → `createRequire` → `NODE_PATH`/global roots → `node npm-cli.js root -g`), browser detection and launch (`TR_BROWSER_PATH` → channel → msedge → chrome → bundled chromium) |
| `engine/lib/pagelib.mjs` | In-page library `window.__tr` (CSP-safe, injected with `addInitScript`): roles/accessible names, stable CSS, snapshot with `data-tr-ref`, masking of password values, captcha/code/certificate detection, recorder (event capture + red bar "● Gravando · Concluir gravação", toast, flash) |
| `engine/lib/session.mjs` | Sessions (`browser.open/close`, client certificate), pages/popups, dialogs, downloads, CDP screencast live view (≤ 8 fps), `input.*`, `page.goto` |
| `engine/lib/dom.mjs` | Target strategies and resolution with fallbacks (role+name → label → placeholder → text → css → weak css/loose/nth), `describeLocator` (robust target verified on the live page), smart fill/select/check, `page.snapshot`, `page.screenshot`, `page.need`, `act` |
| `engine/lib/recorder.mjs` | `rec.start/stop/status`: events → Steps (target, box, screenshot taken before the action), fill merging, downloads, typed navigations, `rec.step` / `rec.done` |
| `engine/lib/runner.mjs` | `run.start/continue/resolve/abort/status`: replay with vars, retries, `run.need`, `run.help`, downloads with name pattern, outputs, success checks, `fixes` |
| `engine/lib/pdf.mjs` | `pdf.render` (HTML file → A4 PDF), `page.pdf` (headless directly, headed through an MHTML snapshot) |
| `engine/lib/vault.mjs` | `vault.*` through `bw` (interactive login with 2FA/new-device codes, `--passwordenv`, stdin for item JSON) and `vault.api.*` (Public API with fetch, US/EU/self-hosted) |
| `engine/package.json` | `task-rec-engine` 1.0.0, `type: module`, `engines.node >=22`, pinned `playwright-core 1.65.2`, `@bitwarden/cli 2026.11.1`, `npm test` |
| `engine/test/helpers.mjs` | Spawns the engine (temporary `TR_HOME`, fake `bw`), JSON Lines client, `waitEvent`, snapshot/click helpers, `jpegSize` |
| `engine/test/protocol.test.mjs` | hello/errors, sessions, live view (size, ≤ 8 fps, idempotent, `view.frame`, scaled JPEG), `input.*` (also fire-and-forget order), snapshot, screenshot, `act`, downloads, ERP form, dialogs, `page.need`, ASCII stdout |
| `engine/test/recorder.test.mjs` | Recording driven like a person through the live-view input: goto, clicks, CNPJ typing, select by keyboard, captcha → `human`, submit, download, login (password never captured), typed URL, radio/checkbox, "Concluir gravação" → `rec.done`, `rec.stop` |
| `engine/test/runner.test.mjs` | Full run with vars + captcha need + continue + download named by pattern; human step, BUSY, abort; help → resolve `{ref}` + `fixes`; weak CSS fallback; `{target}` fix, skip, optional, checkpoint, screenshot output; PDF output; failed success check; missing vars; retries; code need; login need; goto to a file; validation |
| `engine/test/pdf.test.mjs` | `pdf.render` (A4, landscape, text), friendly errors, `page.pdf` headless and headed (starts Xvfb when there is no display) |
| `engine/test/vault.test.mjs` | Every `vault.*` and `vault.api.*` command with the fake `bw` and the fake Public API, `vault.fill`, run with a vault password, locked vault → `run.need vault`, 2FA, new-device code, personal API key, regions, bw missing |
| `engine/test/cert.test.mjs` | e-CNPJ A1: openssl-generated CA/server/client `.pfx` with a passphrase, HTTPS server that requires a client certificate; passphrase given or from the vault; wrong passphrase; `page.need` → `cert` |
| `engine/test/leak.test.mjs` | **Leak test** (see below), plus the masking net itself |
| `engine/test/unit.test.mjs` | File names, `uniquePath`/`ensureDir`, vars and built-ins, descriptions, browser choice order |
| `engine/test/run-all.mjs` | Runs all suites one after another (`TR_SHOTS_DIR` keeps the pictures for the visual check) |
| `tests/fixtures/site/` | Fake "Prefeitura Municipal de Exemplo" (home with cards, certidões, Certidão negativa form with CNPJ mask + fake "Não sou um robô" + "Emitir certidão", result with "Baixar certidão", v2 with a renamed button, login, two-step code page, panel) and "ERP Web Exemplo" (NF form, radio/checkbox/date/select/textarea, table with delete confirm, CSV export by blob) |
| `tests/fixtures/serve.mjs` | Static server + `/api/login`, `/__state`, `/baixar/certidao.pdf` (attachment), `/visualizar/certidao.pdf` (inline), `?delay=`; `export start()`, CLI `node serve.mjs [port]` |
| `tests/fixtures/fake-bw.mjs` | Fake Bitwarden CLI (2026.11 behaviour): status/config/login (password, `--apikey`, 2FA and new-device prompts on stderr)/logout/unlock/lock/sync/list/get/create/edit/delete/encode; logs argv of every call |
| `tests/fixtures/fake-bw-api.mjs` | Fake Bitwarden identity + Public API (`/connect/token`, `/public/members` GET/POST/GET id/PUT id) |
| `docs/requests/engine-to-desk.md` | Answers to `desk-to-engine.md` (all three done) + events, env vars, lookup order |
| `docs/requests/engine-to-run.md` | Recording, `act` and run protocol details for the run and guide nodes |
| `docs/requests/engine-to-vault.md` | `vault.*` details, login flows, error codes, Public API |

## Public API (protocol)
All of CONTRACTS §7 is implemented. Details are in the three `docs/requests/engine-to-*.md` files.
- Process and core: `ready` event first; `hello`, `ping`, `shutdown`, `engine.sessions`, `engine.stats`.
- Browser: `browser.open {mode, channel?, viewport, downloadsDir, clientCert?:{pfxPath|certPath+keyPath,
  passphrase|passphraseItemId, origin}, locale?, timezoneId?, ignoreHTTPSErrors?}` →
  `{sessionId, browser, mode, viewport}`; `browser.close`.
- Live view and input: `view.start/stop/frame`, event `frame {sessionId, jpeg, width, height, url,
  title}`; `input.click/move/type/key/scroll`.
- Page: `page.goto` → `{url, title}`, `page.snapshot`, `page.screenshot {ref?, fullPage?, crop?}`,
  `page.need`, `page.pdf`, `act`.
- Recording: `rec.start/stop/status`, events `rec.step`, `rec.done`.
- Running: `run.start/continue/resolve/abort/status`, events `run.step`, `run.need`, `run.help`,
  `run.done`.
- PDF: `pdf.render`.
- Vault: `vault.status/login/code/unlock/lock/logout/sync/orgs/collections/createCollection/members/
  items/createItem/updateItem/deleteItem/setItemCollections/fill` and
  `vault.api.connect/disconnect/status/members/invite/setMemberCollections`.
- Other events: `page.changed`, `dialog`, `download`, `session.closed`.

## Deviations from CONTRACTS (all additive or explained)
1. **`step.shot` instead of `shotAssetId`.** The engine has no access to the store. It returns
   `shot:{mime, data /*base64 JPEG*/, width, height}`, and the app saves it as an asset. `null` when
   the page navigated within the 2.5 s screenshot limit.
2. **Recorded password:** `{action:'fillSecret', value:null, secret:true, secretField}`. `secret:true`
   means "a secret, no vault item chosen yet". When the field was filled by `vault.fill`, it is
   `secret:{itemId, field}` as in the contract.
3. **`run.need` kinds:** besides `captcha|code|cert|unknown`, also `login` and `vault`, plus a `box` to
   highlight.
4. **`run.done`** also has `errorCode`, `failedIndex`, `fixes:[{index,newTarget}]` and `durationMs`.
   `outputs[]` has `kind`. `error` is a pt-BR sentence or null.
5. **`rec.step`** carries `index`, `count` and `updated` (when `updated:true`, replace the step at
   `index`). **`run.step`** carries `via` and `skipped`. **`run.help`** carries `reason` and `message`.
6. **Session ids** look like `s1-3fa9c2` (desk request: unique across engine restarts).
7. **stdout is pure ASCII** (non-ASCII escaped as `\uXXXX`; desk request about split UTF-8 chunks).
8. **Item secrets go to `bw create/edit` through the child's stdin** (base64 JSON), not env vars. The
   CLI takes the item only from argv or stdin, and stdin is not visible in the process list. Master
   password, unlock and API keys use env vars (`--passwordenv`, `BW_CLIENTID/SECRET`).
9. **Extra commands:** `ping`, `shutdown`, `engine.sessions`, `engine.stats`, `view.frame`,
   `input.move`, `page.need`, `vault.code`, `vault.logout`, `vault.api.status`, `vault.api.disconnect`.
   Extra args: `vault.login {method:'apikey', clientId, clientSecret}`, `vault.createCollection
   {memberIds}`, `vault.items {collectionId}`.
10. `hello` also returns `arch`, `playwright`, `pid` and `home`. `browsers` may start with `'custom'`
    (`TR_BROWSER_PATH`).
11. **Dialogs** (alert/confirm) are accepted automatically and reported as a `dialog` event. A `prompt`
    is dismissed.
12. **Concurrency:** commands run concurrently (match by `id`). `input.*` for one session runs in
    arrival order. Only one run or recording at a time per session (`BUSY`).
13. CSS selectors made only of classes (`button.btn`) count as **weak** targets: they are tried only
    after 40% of the step timeout, like positional paths. A renamed button is still found by its
    recorded CSS, but only after the strong strategies had their chance.

## How it was tested (for real)
- Everything runs against real Chrome (headless, and headed under Xvfb) through Playwright 1.63 (the
  global copy here), on the fixtures site served locally. `deviceScaleFactor` is 1.
- **Visual check.** I looked at these pictures:
  - the page with the recording bar and the toast "Passo 1 gravado: abriu o endereço";
  - step screenshots from headless and headed recording (clean, without the bar, CNPJ masked by the
    site);
  - a live-view frame;
  - the login page after `vault.fill` (password drawn as dots);
  - the POP PDF rendered by `pdf.render` (A4, red numbers, backgrounds, accents);
  - the headed `page.pdf` (MHTML path keeps the styling).
  All looked right. The bar covers part of the site header at the top center; it has a ↓ button to
  move it to the bottom.
- **Recording driven programmatically**, exactly as a person on the live view: `input.click`,
  `input.type`, `input.key` at viewport coordinates (`recorder.test.mjs`), headless and headed
  (`TR_HEADED=1 xvfb-run …`).
- **Full run** with `{{cnpj}}`. The captcha need is detected before "Emitir certidão"; the test ticks the
  box through `input.click`, then `run.continue`. The download is saved as
  `Certidão 12.345.678-0001-90 DD-MM-AAAA.pdf`, then `… (2).pdf` on the second run.
- **help/resolve:** on the v2 page the button was renamed. `run.help` brings the snapshot, the test
  answers with the ref of "Gerar documento", and `fixes` reports the new target.
- **Vault:** fake `bw` (same flags, prompts, stdout/stderr split and exit codes as the real CLI). I
  checked the real `@bitwarden/cli` package (bin `build/bw.js`, version 2026.11.1) and
  `playwright-core@1.65.2` on npm.
- **Certificates:** generated with openssl. The HTTPS server requires and verifies the client
  certificate.
- **Leak test:** one engine with the debug log on goes through master password (wrong/right), a 2FA
  code, unlock, item create/update with passwords, `vault.fill`, snapshot/act/screenshot on the filled
  page, a recording where the person types a password, a run filling from the vault, a run waiting for
  a typed password, a run with a deleted item, personal and organization API keys, the API access
  token, and errors. It then searches all stdout (raw and decoded), all stderr and the argv of every
  `bw` call for every secret, including the session keys from the fake state and the server's tokens.
  None found. `engine.stats` shows `outputMasked: 0` and `logMasked: 0`: nothing even tried to emit a
  secret. The masking net is tested separately.
- The embedded copy, taken from the built HTML and written to a fresh folder, starts and opens Chrome.
  So does the desk node's engine test.

## Known gaps
- **Real Bitwarden** (cloud, EU, self-hosted) and the real CLI's interactive prompts were not exercised:
  Bitwarden hosts are blocked from this machine. Prompt detection matches the CLI's English texts
  ("Two-step login code", "New device verification required", "Two-step login method"). If Bitwarden
  rewords them, the code prompt would wait until the 2-minute timeout. The personal API key login
  (`method:'apikey'`) avoids prompts.
- **Windows/macOS and Microsoft Edge not tested here** (Linux sandbox with Chrome and Chromium). The
  install paths for Edge and Chrome, `%APPDATA%\npm` and `npm-cli.js` lookup follow the documented
  locations.
- Tested with Playwright 1.63 (global). The pinned 1.65.2 was installed and smoke-tested by the desk
  node's install test (`docs/reports/desk.md`), not by this suite.
- **Captcha detection is heuristic:** reCAPTCHA/hCaptcha/Turnstile iframes and their response fields,
  "Não sou um robô" checkboxes, captcha images with an empty text field. Only the fake was tested. The
  engine never tries to solve one.
- The recorder does not record: typing in `contenteditable` editors (it listens to `change`),
  drag-and-drop, right-click, hover-only menus. Uploads record only the file names; the run needs a
  path (`{{var}}`). A step screenshot can be `null` on very fast navigations.
- No persistent browser profile: each `browser.open` is a fresh context (no cookies kept between runs).
- Headed `page.pdf` goes through an MHTML snapshot. Canvas and cross-origin iframe contents may be
  missing from the PDF (headless `page.pdf` is exact).
- Closed shadow roots and cross-origin iframes beyond the first 8 frames are not in snapshots.
- Error responses for unexpected failures carry `detail` (first line of the technical message, masked)
  for "Ver detalhes técnicos". It is never shown as the main message.
