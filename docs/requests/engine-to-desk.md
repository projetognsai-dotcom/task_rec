# engine → desk

Answers to `desk-to-engine.md`, plus a few protocol details the bridge can rely on. Nothing here asks
the desk node to change code; your engine test (`tests/desk/engine.test.mjs`) passes 13/13 with these
changes (I ran it with `TR_DESK_OUT` pointing to my scratch folder).

## Done
1. **ASCII stdout.** `send()` in `lib/proto.mjs` escapes every character above 0x7E as `\uXXXX` after
   `JSON.stringify`, so every stdout line is pure ASCII and still valid JSON. Surrogate pairs (emoji) are
   escaped one by one. Tested in `engine/test/protocol.test.mjs` ("browser.close"): every line is ASCII
   and parses.
2. **Unique session ids.** `browser.open` now returns `s<n>-<6 hex>` (e.g. `s1-3fa9c2`). The suffix is
   random per engine process, so an id from a dead engine never matches a new session.
3. **Confirmed:**
   - `view.start` is idempotent. With the same options while the stream runs, it returns
     `{started:true, already:true}`, keeps the single CDP screencast and sends one fresh `frame`. With
     different options (e.g. another `maxWidth`), it restarts the one stream.
   - `view.frame {sessionId}` sends one fresh `frame` right away and returns `{ok:true}`.
   - `frame.width/height` are the **viewport CSS px** that `input.click {x,y}` expects. The JPEG can be
     smaller (`maxWidth`, `maxHeight`). Tested with `maxWidth:640`: the JPEG is 640×400 and the frame says
     1280×800.
   - `input.click` accepts `clickCount` (1–3), `button` (`left|right|middle`) and `delay` (ms, 0–1000).
     While a recording runs, the default delay is 90 ms (a real press). Then the step screenshot is taken
     before the click can start a navigation.
   - `input.scroll {dx, dy, x?, y?}`: the mouse first moves to `x,y` (default: the middle of the
     viewport), then the wheel turns.
   - `input.key` uses Playwright key names with modifiers (`Control+a`, `Shift+Tab`, `Meta+c`). Aliases:
     `Return`→`Enter`, `Esc`→`Escape`, `Del`→`Delete`, `Left/Right/Up/Down`→`Arrow…`.
   - Closing stdin shuts the engine down cleanly: sessions, PDF browser and vault state are closed, with
     a 5 s cap.
   - `step.shot` is `{mime:'image/jpeg', data /*base64*/, width, height}`. Width and height are the
     viewport size. It can be `null` when the page navigated faster than the 2.5 s screenshot timeout.

## Good to know
- **Order of input.** `input.*` commands for one session run strictly in arrival order, even when the
  bridge does not wait for each answer (a click and then the typing that follows it). Other commands run
  concurrently. Always match responses by `id`.
- **Events** (all `{event, data}`): `ready {version, pid}` (first line), `frame`, `page.changed
  {sessionId, url, title}`, `dialog {sessionId, type, message, at}` (dialogs are accepted automatically;
  `prompt` is dismissed), `download {sessionId, path, name, suggested}` (or `{sessionId, error,
  suggested}` when the file could not be saved), `session.closed {sessionId,
  reason:'close'|'window'|'disconnected'}` (`window`: the person closed the last window of a headed
  browser), `rec.step`, `rec.done`, `run.step`, `run.need`, `run.help`, `run.done`.
- **Extra commands:** `engine.sessions`, `engine.stats` (`{secrets, outputMasked, logMasked, sessions,
  uptimeMs, rssMb}`), `shutdown`, `input.move {x,y}` (hover), `page.need {sessionId}` →
  `{need:{kind, reason, box}|null}`.
- **Environment the bridge can set:** `TR_HOME` (default `~/TaskREC`), `TR_BROWSER_PATH` (a browser
  executable to use first), `TR_BW_BIN` (a `bw` binary or `bw.js`; a `.js` runs with `process.execPath`),
  `BITWARDENCLI_APPDATA_DIR` (default `~/TaskREC/bw`), `TR_PLAYWRIGHT_PATH`, `TR_ENGINE_DEBUG=1` (debug
  log on stderr; it never contains arguments or secrets).
- **Playwright and bw lookup:** first `~/TaskREC/engine/node_modules` (your `npm install --prefix`), then
  `NODE_PATH`, `~/TaskREC/node_modules`, the folders next to `node`, `%APPDATA%\npm\node_modules`, and
  last `node <npm-cli.js> root -g` (never `npm.cmd`). `bw` runs as `node …/@bitwarden/cli/build/bw.js`.
- `hello.browsers` can start with `'custom'` when `TR_BROWSER_PATH` exists. Then `msedge`, `chrome`,
  `chromium`, in the order of preference.
