# Task REC — release report

Release engineer's report for the build delivered on 2026-12-04. It covers what the app does, how this build
was tested, what happened to every review finding, and what still needs a real Windows PC, a real Bitwarden
account or the real Claude to confirm.

## What the app does

Task REC ("REC" = Recorder) is a skill recorder for people who are not comfortable with technology. It is a
Claude artifact (one HTML page) that each office installs as a desktop app from the Claude desktop app.
All user copy is short, warm, didactic Brazilian Portuguese.

- **Recording (guide).** A person shows once how a web task is done (Opção 1: "Eu mostro como faz"), or gives
  the site and the goal and lets Claude find the path (Opção 2: "O Claude descobre sozinho"). The guide
  cleans the steps, asks which data change per client, tests the task in a real browser and marks it ready.
- **POP and tutorial.** It writes a POP (Procedimento Operacional Padrão) with annotated screenshots as PDF,
  and optionally an animated tutorial video.
- **Run.** Any member presses **Executar** for one client or a whole spreadsheet. A local engine
  (Node + Playwright, shipped inside the page and installed on first use) drives Edge or Chrome on the
  computer, with a live view. Files go to the task's folder; the history keeps each run.
- **Password vault.** Logins come from the office's Bitwarden vault. Task REC keeps only metadata. The engine
  types the password only on the item's own site, and Claude never sees a password.
- **Team and audit.** An admin creates the team. Every change to a task is confirmed, versioned and written
  to the activity log.
- **Demo.** Without the desktop app everything runs on a built-in simulator. Demo runs and the demo vault stay
  in the window or browser, and demo-made tasks never reach the activity log.

## Build

- `python3 build.py` → `dist/task-rec.html` (see "Official output" below for the checks).
- SheetJS: build.py embeds `src/vendor/xlsx.full.min.js` when present and refuses versions older than 0.20.3.
  The file is **not** in this release: `cdn.sheetjs.com` is blocked by this environment's proxy (HTTP 403),
  so the app still uses cdnjs 0.18.5, pinned with SRI, with the prototype-pollution guard
  (`TR.run.safeParse`). See Known gaps.

## How it was tested

The final source was tested with `tests/run-all.sh /tmp/tr-final/runall2` (build + every suite, e2e included),
2026-12-04. Every suite passed:

| Suite | Result | Checks | Time |
|---|---|---|---|
| `build.py` | ok | build for the data suites | 0 s |
| `tests/data/data.test.js` | pass | 46/46 | 6 s |
| `tests/ui/integration.test.js` | pass | 8/8 | 8 s |
| `tests/data/fixes.test.js` | pass | 32/32 | 9 s |
| `tests/ui/fixes.test.js` | pass | 12/12 | 13 s |
| `tests/data/store.test.js` | pass | 64/64 | 16 s |
| `tests/vault/paths.test.mjs` | pass | 9/9 | 20 s |
| `tests/pack/pack.test.js` | pass | 70/70 | 20 s |
| `tests/vault/demo.test.mjs` | pass | 20/20 | 32 s |
| `tests/desk/demo.test.mjs` | pass | 19/19 | 33 s |
| `tests/media/media.test.mjs` | pass | 18/18 | 37 s |
| `tests/run/demo.test.mjs` | pass | 15/15 | 41 s |
| `tests/data/ui.test.js` | pass | 74/74 | 44 s |
| `tests/ui/ui.test.js` | pass | 54/54 | 48 s |
| `tests/guide/demo.test.mjs` | pass | 34/34 | 56 s |
| `tests/desk/engine.test.mjs` | pass | 14/14 | 17 s |
| `tests/run/engine.test.mjs` | pass | 8/8 | 60 s |
| `tests/guide/engine.test.mjs` | pass | 9/9 | 24 s |
| `tests/vault/engine.test.mjs` | pass | 9/9 | 14 s |
| `tests/media/desktop.test.mjs` | pass | 8/8 | 12 s |
| `engine/test/run-all.mjs` | pass | 58/58 (node:test) | 60 s |
| `tests/e2e/journey.test.mjs` | pass | 40/40 | 69 s |

Other runs on the same source, outside run-all:
- `engine/test/run-all.mjs` on its own (before the live-view frame change; the run-all row above is the final source): 58/58.
- `tests/vault/engine.test.mjs` on its own, three times in a row: 9/9 each time. At baseline it failed 7 of 9
  (fake-bw lost update, fixed).
- `tests/desk/engine.test.mjs` on its own, three times after the live-view fix: 14/14 each time. Before the
  fix it failed the crash/restart check in 2 of 4 runs.
- `tests/ui/fixes.test.js` with the 3 new PLAT-10/PLAT-2 checks: 12/12. Screenshots `fix-guide-aioff`,
  `fix-guide-ro-ready` and `fix-guide-ro-draft` were looked at.
- `build.py` SheetJS rule: a 0.18.5 file in `src/vendor/` is refused (below 0.20.3); with the minimum
  lowered it is embedded as `<script id="tr-xlsx">` and `window.XLSX` is ready before the app scripts.
- Syntax check (`node --check`) of every `src/js/*.js`, `engine/lib/*.mjs` and the changed tests.

## Review findings — outcome

31 findings came out of the review. Four fixer groups (shell, motor, gravação, cofre) fixed 25 directly. Six
needed changes in other groups' files ("handoff"); the release engineer applied those here, so all 31 are
now fixed, with the limits noted.

| Id | Problem | Outcome |
|---|---|---|
| UX-1 | Toasts on chat pages covered the composer and answer buttons. | Fixed (shell). On chat pages a toast sits at the top of the conversation, one at a time. |
| UX-2 | The ready-task summary printed "null" for missing parts. | Fixed (gravação). |
| UX-3 | The composer hint mentioned the microphone even when dictation was not available. | Fixed (gravação). |
| UX-4 | The summary showed the raw folder path ("Documents"). | Fixed (gravação). It shows the picker label or "Documentos". |
| UX-5 | The header's right block drew a stray divider line (class clash with `.hr`). | Fixed (shell). |
| UX-6 | The task search showed two clear buttons (browser + app). | Fixed (shell). |
| PLAT-1 | The install guide did not say which share level to use; colleagues left on "Pode ver" cannot save. | Fixed (cofre). Guide PDF, install text, SKILL.md and the packager say "Pode usar" (Contributor), not "Pode ver" (Viewer). |
| PLAT-2 | A Viewer's writes failed with raw errors all over the app. | Fixed (shell + release). Store/shell detect read-only and refuse writes in pt-BR. Release: guide, panel, run and vault turn off record/save/composer/"Gravar de novo"/vault settings, show `READ_ONLY_TEXT`, a Viewer's run stays in the window ("Só nesta janela"). |
| PLAT-3 | Opened in the browser without the desktop app, nothing told the person to install it. | Fixed (shell). Install card on setup, login and first access. |
| PLAT-4 | The demo vault wrote its config/items to the shared db and the audit log. | Fixed (cofre). Demo vault data stays in the browser. Release: areas chip and run labels read it from `TR.vault`. |
| PLAT-5 | Without the assets capability, uploaded files were readable only in the uploader's browser. | Fixed (shell). Files go to shared db docs in parts (max 8 MB). |
| PLAT-6 | Default folders ignored OneDrive's "Documents" redirection on Windows. | Fixed (motor + release). `TR.desk.knownFolders()`; release: POP and tutorial default folder use it too. |
| PLAT-7 | Demo runs and demo-made tasks were saved to the shared db and audit log. | Fixed (motor + release). Demo runs stay in the window ("Simulação"); release: demo-made tasks get `demo:true` ("Demonstração") and never reach the activity log; e2e A18 already updated. |
| PLAT-8 | "Imprimir" used window.print, which the platform refuses. | Fixed (gravação). Desktop print API, download fallback inside Claude. |
| PLAT-9 | Platform English error text reached the person. | Fixed (shell + release). `store.userMessage`; release: guide, panel and POP toasts use `TR.ui.friendlyError`. |
| PLAT-10 | After Claude was refused, screens kept inviting the person to try again (loop / nothing happens). | Fixed (shell + release). `TR.ai.blocked` + `ai:blocked`; release: guide (composer in edit chat, Opção 2, free chat, flow errors → "Continuar"), panel note, vault chat (ready answers, reason once). |
| PLAT-11 | A temporary "unavailable" desktop permission was treated as final. | Fixed (motor). Retries ~4 s, then a modal with "Tentar de novo". |
| E2E-1 | The run dialog's count line printed "null". | Fixed (motor). |
| E2E-2 | Header divider (same cause as UX-5). | Fixed (shell). |
| E2E-3 | The live view was too small while the person had to act. | Fixed (gravação). Grows to 592×370 at 1280×800. |
| E2E-4 | Card links produced long step text. | Fixed (motor). Optional display-only `target.short` ("Clique em “Certidões”"). |
| E2E-5 | Stale toasts followed the person to the next screen / next user. | Fixed (shell). |
| SEC-1 | A vault password could be typed into any site or any field. | Fixed (motor + release). Engine checks the item's site and the field kind (`VAULT_ORIGIN`, `VAULT_FIELD`); release: the item form explains the site rule under the field. |
| SEC-2 | Passwords typed in the guide chat reached the history and Claude. | Fixed (gravação). `redactSecrets`. The optional shared detector (`TR.secrets.redact`) was not done (see gaps). |
| SEC-3 | Discovery followed instructions written on web pages (prompt injection), incl. `file:` URLs. | Fixed (gravação + release). Guide checks Claude's actions; release: engine refuses non-web URLs (`BAD_ARGS`/`BAD_URL`), the run's recovery prompt marks page text as site content. |
| SEC-4 | The organization API key could be sent to a server named in the shared config. | Fixed (cofre + release). App sends only bw's own server; release: engine refuses any other server (`API_SERVER_MISMATCH`). |
| SEC-5 | SheetJS loaded from a CDN without integrity, old version with known flaws. | Fixed with a gap (motor + release). SRI pin + prototype-pollution guard in run and guide, `TR.loadScript` integrity option, build.py vendor rule (≥ 0.20.3). The 0.20.3 file itself could not be fetched here (proxy 403), so the release still uses cdnjs 0.18.5 behind the guard. |
| CON-1 | Password steps were not linked to the vault item, so runs asked for a login. | Fixed (gravação + release). New tasks linked in the guide; release: `TR.exec.linkSecrets` links old tasks when the script is built. |
| CON-2 | The POP and tutorial went into a per-client `{{var}}` folder. | Fixed (gravação). |
| CON-3 | An A1 certificate without the vault always failed. | Fixed (motor). Password asked at run time in a secure modal, up to 3 tries, never stored. |
| CON-4 | "Gravar de novo" replaced the POP before the new version was confirmed. | Fixed (gravação). POP is staged and committed only after confirmation. |

## What the release engineer changed

Every handoff was checked against the code before it was applied. The only one that was already done was the
e2e A18 change: the gravação fixer had already updated it.

- **Guide (`src/js/40-guide.js`).**
  - View-only access: answer buttons, composer, recording and "Gravar de novo" are off, and the page shows
    `READ_ONLY_TEXT`. A draft opened view-only is shown as it is, not continued, and nothing is written to it.
    Executar stays on.
  - Claude switched off: the reason is shown once. Opção 2 is off and the edit chat of a ready task is off.
    Free questions and flow errors say "continue without Claude" ("Continuar") instead of "Tentar de novo".
  - Error toasts go through `TR.ui.friendlyError`.
  - Tasks created in the demo while the shared db is in use get `demo:true`.
  - SheetJS for templates goes through `TR.run.loadXlsx` and `TR.run.safeParse`.
- **Data (`src/js/12-data.js`, `src/js/31-tasks.js`).** A `demo:true` task never writes to the activity log.
  The list shows a "Demonstração" chip on it.
- **Panel (`src/js/41-panel.js`, `src/css/40-guide.css`).**
  - View-only note at the top, with write controls off.
  - A note in "Modelo de execução" when Claude is off.
  - Friendly error toasts.
- **Run / exec (`src/js/61-run.js`, `src/js/60-exec.js`).**
  - A Viewer's run is kept in the window ("Só nesta janela") and never shown as failed.
  - `exec.linkSecrets` links old password steps to the vault item.
  - The recovery prompt marks page text as site content.
  - Vault labels are read from `TR.vault.items()`.
- **Vault (`src/js/65-vault.js`).**
  - View-only admin: an explanation, and only "Como funciona" and "Voltar". Nothing reaches Bitwarden.
  - Claude off: the reason is shown once, then only ready-made answers.
  - Site hint in the password form (SEC-1).
- **POP / tutorial (`src/js/50-pop.js`, `src/js/51-video.js`).** Default folder = real Documents (OneDrive
  aware) + "Task REC". Store errors become pt-BR.
- **Areas (`src/js/30-home.js`).** The "ligado" chip follows `TR.vault.status()` (it works in demo too).
- **Core (`src/js/00-core.js`, `src/js/05-ui.js`).** `TR.loadScript(url, {integrity, crossOrigin})` and
  `TR.ui.friendlyError`.
- **Engine.**
  - `page.goto` and `act goto` accept only http(s) and `about:blank`.
  - The runner refuses a non-web `goto`/`startUrl` with `BAD_URL`.
  - `vault.api.connect` sends the organization key only to bw's own server (`API_SERVER_MISMATCH`).
  - The live view sends one fresh frame on each page load. This fixes a flaky "engine crash → restart" desk
    check that failed 2 times in 4: after a restart, the view could start during the navigation and miss
    the only paint of a static page.
- **Build (`build.py`).** The SheetJS vendor rule (embed `src/vendor/xlsx.full.min.js` ≥ 0.20.3).
- **Tests.**
  - The fake `bw` keeps its state consistent across concurrent calls. A lock and a merge fix lost updates:
    the vault engine suite failed 7 of 9 checks at baseline because `bw status` wrote back a stale
    `serverUrl`.
  - Engine tests now cover the non-web URL refusal and the server mismatch.
  - `tests/ui/fixes.test.js` gained 3 checks: guide and panel with Claude off, view-only on a ready task, and
    a view-only draft.
- **Docs.**
  - `docs/CONTRACTS.md`: `target.short`; `certPassphrase` and the cert helpers; CERT_ERROR reasons; new error
    codes; `loadScript` options; `linkSecrets`; the SheetJS rule; `ai:blocked`, `store:readonly` and the
    demo rules.
  - `docs/reports/vault.md` and `docs/reports/pack.md`: demo data in the browser, 70 pack checks, "Pode usar".

## Visual check (plain Chromium, 1280×800, deviceScaleFactor 1)

The final build was clicked through: setup → areas → Nova área → tasks → Nova tarefa (guide) → title
confirmed (panel with the new draft) → tasks list → Executar dialog → Configurar cofre. All 9 screenshots
were looked at, and the app logged **0 console errors and 0 warnings**. Extra screenshots, also looked at:
- the guide with Claude switched off;
- the guide view-only (ready task and draft);
- the vault view-only (one-off check, demo flag forced off).

## Official output

`python3 build.py` wrote `dist/task-rec.html`. It is the same as the tested build except for the `tr-build` stamp.
- Size: **1,316,191 bytes (1.26 MB)**.
- `<!DOCTYPE html>` is the very first thing in the file.
- Exactly one `<title>Task REC</title>`. Two other `<title>` strings sit inside JavaScript (a desk regex and
  the POP template), not in the page head.
- The `claude-artifacts-manifest` tag is present (1).
- The `taskrec-preset` tag appears exactly once.
- SheetJS is not embedded (no `src/vendor/xlsx.full.min.js`, see Known gaps).

### Packaging skill (one run)

```
python3 skill/empacotar-task-rec/scripts/empacotar.py --html dist/task-rec.html \
  --cliente "Horizonte Contabilidade" --logo tests/pack/fixtures/logo-horizonte.png --cor "#0E3A63" \
  --saida /tmp/tr-final/pacote
```

The logo is the skill tests' fixture (`tests/pack/fixtures/logo-horizonte.png`). The run printed "Pronto!" and
wrote `Task REC - Horizonte Contabilidade/`:
- **`Task REC - Horizonte Contabilidade.zip`** (1.8 MB), which holds `Task REC/task-rec.html`,
  `Task REC/COMO INSTALAR.pdf` and `Task REC/PROMPT DE INSTALAÇÃO.txt`.
- **`COMO INSTALAR.pdf`** (2.2 MB, 11 pages).
- Preset: cliente=Horizonte Contabilidade, logo=sim, cor=#0e3a63, versão=1.0.0.

Checks on the package:
- The HTML in the zip starts with `<!DOCTYPE html>`, with one title and one preset tag.
- The install text holds the capability declaration below, and it parses to exactly the same object.

All 11 PDF pages were rendered to PNG and looked at:
- cover with the client logo;
- "Antes de começar";
- steps 1–6, each with its figure, numbered callouts, "Deu certo quando" and the Mac note;
- "Pronto! Agora, a sua equipe", with the "Pode usar" warning;
- "Se algo der errado";
- the install text page.

Nothing is cut off or overlapping, and the text is pt-BR throughout.

## Known gaps (need a real Windows PC, real Bitwarden or real Claude)

- **Real Windows PC.**
  - Desktop install, the portable Node download, PowerShell, `tar.exe`, drive letters, UNC shares and
    OneDrive/Google Drive folders. `knownFolders()` reads Documents/Desktop through PowerShell; on a
    OneDrive-redirected PC this is covered only by the demo fs and stubs.
  - Recording in Edge/Chrome on Windows, the desktop print dialog, notifications, and the A1 certificate
    with a real .pfx in Edge.
- **Real Bitwarden.**
  - Every vault test uses the fake `bw` CLI and a fake Public API.
  - Not exercised: real login with two-step methods (`NEED_2FA_METHOD` is not simulated), self-hosted or EU
    servers, the organization key against the real API, and the manual "Confirmar" step for invited
    members.
  - The match rules for `VAULT_ORIGIN` follow Bitwarden's documented URI match types. They were not checked
    against real items with custom rules.
- **Real Claude.**
  - Every Claude answer in the tests comes from the scripted mock: discovery, step cleaning, POP text,
    video script, the vault chat and exec recovery.
  - The real `not_granted` / `capability_*` refusals are simulated by throwing the codes.
  - Dictation is tested only with a fake.
- **Platform.**
  - The real share levels ("Pode usar" vs "Pode ver") and `user.can('data.write')` were tested with the db
    mock only.
  - Storing assets in the db when the assets capability is missing was tested against the mock db.
- **SheetJS 0.20.3 not embedded.** `cdn.sheetjs.com` is blocked by this environment's proxy (HTTP 403). It
  was not retried or routed around. Until someone puts the 0.20.3 file in `src/vendor/xlsx.full.min.js` and
  rebuilds, the app uses cdnjs 0.18.5 (SRI pinned), and spreadsheets are parsed inside the
  prototype-pollution guard.
- **Not done (optional handoff, SEC-2).** One shared secret detector (`TR.secrets.redact`) for the guide and
  the vault chat. Both detectors work and are tested separately, but their rules differ a little.
- **Viewer + demo.** A Viewer in the demo can still "configure" the demo vault, because the demo keeps that
  data in the browser and never writes to the shared db. This is intended.

## Capability declaration

Declare exactly:

```json
{"desktop":{}, "db":{}, "user":{"scopes":["profile"]}, "sample":{"images":true}, "assets":{"upload":"interact"}, "dictation":{}, "downloads":true}
```

No artifact was published, declared or deleted by the release engineer. The packaged install text asks the
client's Claude to publish and declare this.

