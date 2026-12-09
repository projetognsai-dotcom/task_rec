# desk → engine

Requests from the desk node (`src/js/20-desk.js`, the bridge that spawns and talks to `engine.mjs`).
Nothing here blocks the desk node: the bridge already works around each point. These changes would make it sturdier.

## 1. Escape non-ASCII in stdout lines (important on Windows)
The desktop `spawn` hands stdout to the page as **strings**. If the host decodes each pipe chunk on its own, a
multi-byte UTF-8 character split across two chunks turns into `�`. Words like "Certidão", "Já resolvi" and
page titles would get corrupted now and then, and a split inside a base64 frame cannot happen, but a split
inside `title`/`text` can.

Proposal in `lib/proto.mjs` `send()`: after `JSON.stringify`, escape everything above 0x7E:
```js
line = line.replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
```
The output stays valid JSON (non-ASCII only appears inside strings) and becomes pure ASCII, so chunk
boundaries never matter. The desk parser already handles lines split across chunks, `\r\n`, and
`Uint8Array` chunks (with a streaming `TextDecoder`).

## 2. Session ids unique per engine process
`browser.open` returns `s1`, `s2`, … and the counter starts again after a restart. After a crash the bridge
restarts the engine on its own, and the first new session is `s1` again, the same id as the dead one. The
live view handles this (`setSession` with the same id restarts the view), but a random suffix
(`'s' + seq + '-' + crypto.randomUUID().slice(0, 6)`) would rule out mixing events from different engine runs.

## 3. Please confirm (the bridge relies on these)
- `view.start` is **idempotent** for a session: calling it again while the screencast is running returns ok
  and does not start a second stream. The live view calls `view.start` when it mounts, and again after
  `setSession`.
- `view.frame {sessionId}` sends one fresh `frame` event right away. It is used by the "Não estou vendo"
  button.
- `frame.width/height` are the **viewport CSS pixels** that `input.click {x,y}` expects, even when the JPEG
  is scaled down by `maxWidth`. The live view maps clicks with `frame.width/height`, not with the JPEG size.
- `input.click` accepts an optional `clickCount` (1–3; double click selects a word). Ignoring it is fine.
- `input.scroll` accepts optional `x, y` (viewport px where the wheel was turned). Ignoring it is fine.
- `input.key` uses Playwright key names with modifiers: `Enter`, `Tab`, `Backspace`, `Control+a`,
  `Shift+Tab`, `Meta+c`.
- Closing stdin makes the engine shut down cleanly (`rl.on('close')`). `TR.desk.engine.stop()` ends stdin
  first, then sends SIGTERM after 2 s, then SIGKILL after 2 s more.
- `step.shot` keeps the shape `{mime, data /*base64*/, width, height}`. The demo simulator produces the same
  shape.
