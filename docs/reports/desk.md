# Report: desk node

The desktop bridge `TR.desk` (CONTRACTS §6) does five jobs. It detects the desktop app and installs it. It prepares the computer (Node, engine files and dependencies). It runs the engine client (JSON Lines). It provides the file helpers, the folder picker and the file picker. It draws the live view. A demo simulator lets every flow run in a plain browser. `tests/harness.mjs` (CONTRACTS §10) is also part of this node.

## Files

| File | What it does |
|---|---|
| `src/js/20-desk.js` | `TR.desk`: detection, install button, permission, setup wizard, engine client, `fs`/`path` helpers, folder/file picker, live view, demo simulator (`TR.desk.sim`). The top of the file lists the API. |
| `src/css/20-desk.css` | Styles with the `.dk-` prefix: live view (pinned/sticky, 16:10, fullscreen, the "Sua vez" call to action), wizard, picker, install note. Uses only the tokens of `10-base.css`. |
| `tests/harness.mjs` | `launchApp({html, home, sampleMock, dbMock, headless, …})`. Its `window.claude` has a `desktop` backed by real Node fs/child_process through `exposeBinding`, and `~` maps to a temp HOME. It also provides db/sample mocks, in-memory assets, a user stub, and starts `tests/fixtures/serve.mjs`. Also exports `buildApp`, `serveDir`, `loadPlaywright`. |
| `tests/desk/demo.test.mjs` | Plain Chromium, no `window.claude` (demo mode): 18 checks + screenshots. |
| `tests/desk/engine.test.mjs` | Harness + **real engine** against `tests/fixtures/site`: 13 checks + screenshots. |
| `tests/desk/install.test.mjs` | Opt-in, uses the network: the real wizard with `npm install`. With `TR_DESK_PORTABLE=1` it also covers the download of portable Node from nodejs.org. |
| `docs/requests/desk-to-engine.md` | Ask the engine to ASCII-escape stdout (chunk-safe UTF-8) and to use unique session ids. Also lists protocol details the bridge relies on. |

## Public API (`TR.desk`)

Everything in CONTRACTS §6, plus extras (marked +).

- `ready → Promise<{available, platform, demo}>`, `available`, `demo`, `api`, `platform`, + `status()`.
  `available = !!(desktop.fs && desktop.childProcess)`. Demo mode applies when there is no desktop, or with `?demo` / `#demo` /
  `localStorage['taskrec.demo']='1'`. Also emits `TR.bus` `desk:ready`.
- `installButton(container) → Promise<state>`:
  - inside the installed app: renders nothing and returns `'running'`;
  - `available`: shows "Instalar como app" (`install.request()`);
  - `installed` with `install.open`: shows "Abrir o app";
  - otherwise: a one-line pt-BR note.
- `ensureAccess() → Promise<boolean>`: `full-access` state → request → modal. The modal says either "permission refused" (with an "Abrir as permissões" button → `permissions.manage()`, then a re-check) or "unavailable". Returns `true` in demo.
- `setup.check() → {node, engine, playwright, bw, browser, ready, nodePath?, nodeVersion?, nodeSource?, error?}`,
  `setup.open() → Promise<boolean>` (one wizard at a time), + `setup.ensure()`. `ensure` opens the wizard only when something is missing; `engine.call` uses it.
- Wizard "Preparando este computador":
  - one button, five friendly steps with progress: permission → Node → engine files → dependencies → final test;
  - on error: "Tentar de novo" and "Ver detalhes técnicos" (wizard log + engine stderr tail);
  - Node:
    - uses the system Node when its major version is ≥ the minimum and npm is next to it;
    - otherwise downloads the portable Node into `~/TaskREC/node`, with no admin rights:
      - Windows: `powershell -NoProfile -NonInteractive -Command Invoke-WebRequest`, then `tar.exe`, falling back to `Expand-Archive`;
      - macOS/Linux: `curl` + `tar`;
      - checks SHA-256 against `SHASUMS256.txt` (`Get-FileHash` / `shasum` / `sha256sum`);
  - engine files: the embedded `#tr-engine-files` go to `~/TaskREC/engine/`, versioned by a hash of the files + `TR.version` (`.taskrec-version`);
  - dependencies: `node <npm-cli.js> install --prefix ~/TaskREC/engine --omit=dev --ignore-scripts …`, marked in `.taskrec-deps`;
  - never spawns `.cmd`/`.bat`; no shell;
  - idempotent: a second run takes about 1 s.
- `engine.call(cmd, args, {timeout, signal}) → result`:
  - starts the engine on demand (`setup.ensure()` → spawn `node engine.mjs` with `cwd` = engine folder → `hello`);
  - request ids `r1…`, per-command timeouts, `AbortSignal`, serialized stdin writes;
  - robust line parser: lines split across chunks, `\r\n`, `Uint8Array` chunks through a streaming `TextDecoder`, non-JSON lines go to the log tail.
  `engine.on(event, cb) → off` (engine events + `status`, `exit`, `restart`), `engine.stop()`, + `engine.start()`,
  `engine.running`, `engine.info`, `engine.logTail()`. Auto-restart after an unexpected exit, only if the engine had started, at most 3 per minute, with backoff. A requested stop does not restart. Stops when the window closes (`pagehide`). Also emits `TR.bus` `engine:status`.
- `fs` (all async; `~` = home folder; platform separators): `home, join, ensureDir, writeText, writeBytes(Uint8Array|Blob),
  readText, exists, list → [{name, path, isDirectory, isFile}], openPath, showInFolder, tmpFile(name)` + `resolve, dirname, basename,
  sep, stat, isDir, appendText, readBytes, readBlob, remove, rename, copy, uniquePath, trash, appDir`. `writeBytes` falls back to base64 when the host refuses bytes.
- `path`: pure helpers that follow the platform (`C:\`, UNC `\\server\share\`, `/`). A UNC share root keeps its trailing
  backslash, like `path.win32`.
- `pickFolder({title, start}) → {path, label, kind:'local'|'rede'|'nuvem'}|null` and `pickFile({title, exts, start}) → {path, name}|null`.
  Three tabs:
  - **Este computador**: Pasta pessoal, Área de Trabalho, Documentos, Downloads, drive letters;
  - **Pasta da rede**: types `\\SERVIDOR\pasta` and validates it, mapped drives, recent list; on Mac, folders under `/Volumes`;
  - **Nuvem sincronizada**: OneDrive*, Google Drive / Meu Drive, Dropbox*, Box, iCloud, Mac CloudStorage.

  Also: breadcrumb with friendly names ("Documents" shows as "Documentos"), "Nova pasta" (name checked inside the prompt), "e N arquivos". Remembers the last folder; the file picker keeps its own.
- `liveView(container, {sessionId, interactive=true, autoStart=true, pinned, onPause, onStop, state})`:
  - `el, setStatus(text|{text, step, total, state}), needUser({kind, message, button, title}) → Promise<'done'|'cleared'|…>,
  clearNeed(), destroy()` + `setSession, setInteractive, setState(idle|opening|running|recording|waiting|paused|done|error, label),
  setProgress, setUrl, snapshotImage(), setFull(on)`;
  - frames: canvas, `object-fit: contain`, coordinates mapped to the viewport given by `frame.width/height` (letterbox-aware);
  - input: click (with `clickCount`) and wheel (`input.scroll` with dx/dy, coalesced). Keys go through a hidden textarea, so accents, IME and paste become `input.type`; special keys and Ctrl/⌘ shortcuts become `input.key`;
  - "Sua vez" bar: a big "Já resolvi" button plus "Não estou vendo" (asks for `view.frame`). Sends a desktop notification when the window is not focused;
  - "Tela cheia" (Esc leaves). When the engine dies, the view says so and `setSession` starts it again.
- Demo: `TR.desk.sim` draws "Prefeitura Exemplo" on a canvas: home, Certidões, CNPJ, Finalidade, "Não sou um robô", Emitir, a PDF download, a recording bar. It answers:
  - `hello`, `browser.*`, `view.*`, `input.*`, `page.goto/snapshot/screenshot`, `act`;
  - `rec.start/stop` with `rec.step`/`rec.done`;
  - `run.start/continue/resolve/abort` with `run.step` and **one** captcha `run.need`;
  - a renamed output (`fileName` with `{{cnpj}}`, `{{data}}` …);
  - `pdf.render`, `page.pdf`, `vault.*` (metadata only; passwords are dropped).

  The fs is in memory and imitates Windows (`C:\Users\voce`, `\\servidor\contabil`, OneDrive/Dropbox/Google Drive, `.pfx`). `TR.desk.demoScript()` returns a sample Script, and `TR.desk.sim.autoplay(sessionId)` does the sample task as a person would.
- Also: `friendlyError(e)` (pt-BR), `paths()`, `engineVersion()`, `runProc(cmd, args, {cwd, timeout})`, `b64ToBytes`, `bytesToB64`.

## Deviations from the contract

1. The minimum Node version is the engine's `engines.node` (now `>=22`), not 18. Node 18 would start but the engine refuses it. The constant follows `engine/package.json`. On a fresh computer the wizard installs Node 24 LTS (`latest-v24.x`).
2. `npm install` uses `--ignore-scripts`. With a portable Node there is no `node` on PATH, so a dependency's postinstall (`core-js`) failed with `sh: node: not found`. On Windows the scripts would also go through cmd. None of the current dependencies needs a build step.
3. `needUser` resolves with a reason string (`'done'` when "Já resolvi" is pressed) instead of `void`. Code that ignores the value is unaffected.
4. `liveView` starts the screencast itself (`autoStart: true` → `view.start`, and `view.stop` on `destroy`). Pass `autoStart: false` to manage it yourself.
5. `setup.check()` also returns `ready` and details. `setup.open()` resolves to `true`/`false`.
6. `ensureAccess()` returns `true` in demo. `fs` is all async, with more helpers than listed. `tmpFile` returns a unique path in `~/TaskREC/tmp` (folder created, file not).
7. The `kind` values of `pickFolder` are in pt-BR (`'local' | 'rede' | 'nuvem'`), as in the SPEC. Callers should use them only as labels.
8. A demo without a desktop imitates the client's Windows (or a Mac when the browser runs on one) so the screens look like the real thing.

## How it was tested

Build: `python3 build.py --out /tmp/tr-desk/task-rec.html`. All screenshots are at deviceScaleFactor 1 in `/tmp/tr-desk/shots/`, and I looked at each one.

- `node tests/desk/demo.test.mjs`: **18/18**. Plain Chromium, no `window.claude`. Covers:
  - detection;
  - path helpers;
  - JSON-lines parser (split lines, CRLF, a UTF-8 character split across byte chunks, garbage);
  - demo fs;
  - live view frames (pinned, 16:10);
  - **click forwarding** on the canvas opens "Certidões";
  - **typing** into the CNPJ field, with Backspace;
  - scroll and fullscreen;
  - recording autoplay → `rec.step` with screenshots → `rec.done`;
  - **run with one captcha `run.need` → overlay → "Já resolvi" → `run.continue` → `run.done`**, with the renamed PDF (`Certidão 12.345.678-0001-90 DD-MM-AAAA.pdf`, starts with `%PDF-`);
  - folder picker: local + Nova pasta, rede validation + `\\servidor\contabil`, Nuvem tab;
  - file picker: only `.pfx`;
  - wizard in demo, install note, no console errors.
- `node tests/desk/engine.test.mjs`: **13/13**. Harness + the real engine (Node 22, global Playwright, Chrome headless). Covers:
  - in-app detection (no install button);
  - real fs (`~`, UTF-8, Blob bytes);
  - **the wizard writes the engine files to the temp HOME and the test step starts the engine**;
  - a second run does not rewrite the files;
  - **live view frames from the real engine on the fixtures site**;
  - **a click on "Entrar" in the live view navigates the real page**;
  - typing `joão` + Backspace + Tab + a password (masked in the snapshot);
  - `needUser`;
  - real-disk picker: Nova pasta created on disk, OneDrive found;
  - **SIGKILL of the engine → the view explains, auto-restart, new session shown**;
  - `stop()` → started again on demand;
  - **closing the window kills the engine**;
  - no console errors.
- `node tests/desk/install.test.mjs` (network): **ok**. The real `npm install` of playwright-core + @bitwarden/cli into the temp HOME, then the engine test step. A second run takes about 1 s.
  `TR_DESK_PORTABLE=1` (no Node on PATH): **ok**. Downloads Node 24.23.0 from nodejs.org with curl, checks its SHA-256, extracts it to `~/TaskREC/node`, then runs `npm install`.
- Integration: the app's "Áreas" screen in plain Chromium shows the 30-home banner with the desk install note, and no errors.
- Bugs found by these tests and fixed:
  - `kindOf` depended on the open tab;
  - after an engine restart the session id is reused (`s1`), so the live view did not restart;
  - a write after `stdin.end` during `stop()` (and an uncaught EPIPE in the harness);
  - the demo form kept the old CNPJ across pages;
  - a double ripple in demo clicks;
  - the screen was letterboxed when limited by height (now it stays 16:10 and centered);
  - the npm postinstall needed `node` on PATH;
  - Nova pasta errors showed as toasts behind the prompt (now shown in the prompt itself);
  - the breadcrumb showed "Documents";
  - UNC labels had a trailing `\`.

## Known gaps

- Windows and macOS paths were not run on real machines: PowerShell `Invoke-WebRequest`, `tar.exe`/`Expand-Archive`, `Get-FileHash`, `where node`, drive letters, UNC shares, mapped drives, OneDrive/Google Drive (G:) detection, and `/Volumes` + `~/Library/CloudStorage` on Mac. The logic is covered by the demo fs (Windows rules) and by Linux runs of the same code. The portable-Node download was tested only on Linux (curl/tar).
- Behaviour of the desktop host that I could not check (the harness imitates the documented API):
  - whether `spawn` `options.env` merges with or replaces the environment (the bridge never passes `env`);
  - whether the host cuts UTF-8 across chunks (see the request to the engine);
  - whether the host kills child processes when the window closes. The bridge kills the engine on `pagehide`. A plain reload (navigation) may leave the old engine running until its stdin closes.
- Corporate proxies: PowerShell uses the default proxy credentials. npm uses its own config (`HTTPS_PROXY` / `.npmrc`). A proxy that requires a login was not tested.
- The demo simulator implements only the commands the flows use. Others fail with a friendly "não está disponível na demonstração" error (code `DEMO`).
- Notifications for "Sua vez" are sent only when the window is unfocused and the `notifications` permission is already granted. The bridge never asks for it.
