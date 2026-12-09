# Report: pack node (packaging skill, SPEC §10)

AIA runs this skill in Claude Code or Cowork. It turns the built `task-rec.html` into the delivery package
for a client: a `.zip`, a visual guide in PDF and the install text. With them, the client installs
Task REC in their own Claude organization.

## Files

| File | What it does |
|---|---|
| `skill/empacotar-task-rec/SKILL.md` | Frontmatter `name` and `description` in pt-BR, with trigger phrases. The body has the steps, requirements, update flow and rules. |
| `skill/empacotar-task-rec/scripts/empacotar.py` | The packager: validates the inputs, injects the preset, writes the install text, renders the PDF, zips everything and checks the result. Uses only the Python standard library; Pillow is optional, to shrink large logos. |
| `skill/empacotar-task-rec/scripts/guia-pdf.mjs` | Renders the filled guide to an A4 PDF with Playwright. `--png` also writes one PNG per page. It falls back to Edge, then Chrome. Exit code 2 means Playwright or a browser is missing. |
| `skill/empacotar-task-rec/assets/guia.html` | The 11-page visual guide template. Data enters through `<script type="application/json" id="guia-dados">` and is always written with `textContent`. Opened directly, it shows demo data. The `#lg-taskrec`, `#lg-icon` and `#lg-aia` symbols are copied from `src/assets/sprite.svg.html`. |
| `skill/empacotar-task-rec/assets/prompt-instalacao.txt` | Template of the install prompt (pt-BR), with `{{CLIENTE}}`, `{{VERSAO}}` and `{{DATA}}`. |
| `tests/pack/pack.test.js` | The full test: 70 checks. |
| `tests/pack/make-logo-png.js`, `tests/pack/fixtures/logo-horizonte.{svg,png}` | Logo of the fictitious client "Horizonte Contabilidade". |
| `tests/pack/shots/` | `pdf-01..11.png` (the PDF rendered with pdftoppm) and `app-setup.png` (the packaged app on its first run). |
| `docs/requests/pack-to-lead.md` | Asks the lead to keep the preset tag, the capability list and `TR.version` as they are. |

## Public interface (CLI)

```
python3 skill/empacotar-task-rec/scripts/empacotar.py --cliente "Horizonte Contabilidade"
    [--html PATH]        default: <skill>/../../dist/task-rec.html, i.e. app/dist; error if missing
    [--logo PNG|JPG|SVG] [--cor #RRGGBB] [--versao X]   (default for --versao: TR.version read from the app)
    [--contato "texto"]  shown on the "Se algo der errado" page; nothing is invented when it is absent
    [--saida DIR]        default ./entregas
    [--previa DIR]       one PNG per guide page
    [--navegador EXE]    Edge/Chrome for the PDF when Node/Playwright are not available
    [--json]             prints a JSON summary on the last line
```

Output, in `<saida>/Task REC - <Cliente>/`:
- `Task REC/` with `task-rec.html`, `COMO INSTALAR.pdf` and `PROMPT DE INSTALAÇÃO.txt`;
- `Task REC - <Cliente>.zip`, which holds the folder `Task REC/` and those 3 files;
- `COMO INSTALAR.pdf`, placed next to the zip.

The preset is written into the app's existing `#taskrec-preset` tag: `{clientName, logoDataUrl, accent,
version, packagedAt}`.
- All five keys are always present. `logoDataUrl` and `accent` are `""` when not given.
- `accent` is lowercase `#rrggbb`. `packagedAt` is an ISO UTC time.
- `<`, `>`, `&`, U+2028 and U+2029 are escaped.
- After writing, the packager reads the preset back and compares it, both in the file and inside the zip.

The install text is UTF-8 with a BOM and CRLF line endings, so Notepad shows the accents correctly. It
asks the client's Claude to do the following:
- find `task-rec.html` in the added folder and use it **exactly as is**;
- check whether a "Task REC" artifact already exists. If so, republish into it, which keeps the link and
  the db. If not, publish a new artifact titled "Task REC" from the file (publish_files, as index.html);
- declare `{"desktop": {}, "db": {}, "user": {"scopes": ["profile"]}, "sample": {"images": true},
  "assets": {"upload": "interact"}, "dictation": {}, "downloads": true}`, with a one-line reason for each
  capability;
- reply in simple pt-BR with the link, plus "abra e clique em Instalar como app", "crie o administrador"
  and "compartilhe com a organização/equipe" **with the access “Pode usar” (Contributor), never “Pode ver”
  (Viewer)**: a Viewer can open Task REC but cannot save anything, not even create their own password on the
  first access (PLAT-1);
- if something fails, explain it plainly and not work around it.

The guide has 11 A4 pages:
1. **Cover.** Dark, with brand corner brackets, the client logo in a white card (or initials and name when
   there is no logo), the Task REC logo with the signature, chips (≈10 min, sem tecnologia, uma vez) and
   the 6 steps.
2. **Antes de começar.** Four requirement cards (Claude desktop app, Team/Enterprise plan, Windows 10/11
   or Mac, internet), what is in the zip, how it works in 3 boxes, and who should install.
3. **Steps 1 to 6, one page each.** Each page has a big red number, an illustration drawn in HTML/CSS/SVG
   with red numbered callouts and mouse cursors, a numbered "do this" list, a green "Deu certo quando…"
   check, and boxes for tips and "No Mac". The illustrations:
   - Windows Explorer "Extrair tudo…";
   - Start search and the Claude app with "Nova conversa";
   - "+" › "Adicionar pasta" and the folder picker;
   - Notepad with Ctrl+A/C and the Claude composer with Ctrl+V and Enter;
   - Claude's reply with the link, the Task REC banner "Instalar como app" and the confirmation;
   - the Task REC "Vamos começar" screen.
4. **Equipe.** Share with the organization at the access level **Pode usar** (a tip box explains why not
   "Pode ver"), register the team, each colleague installs, the "Preparando este computador" wizard,
   updates, where the data lives, and the first task.
5. **Se algo der errado.** Problem → fix rows (one of them: "Um colega abre o Task REC, mas nada fica
   salvo" → switch the share to "Pode usar"), then the AIA contact box.
6. **Texto de instalação.** The same text as the .txt file. The font shrinks if needed so it fits on one
   page.

Callouts and cursors are placed by JS relative to their targets (`data-at`, `data-side`), so they stay
correct when another font is used, for example Segoe UI on Windows.

## Deviations from contract / task text

- **Location of the PDF next to the zip.** Both sit inside a per-client folder,
  `<saida>/Task REC - <Cliente>/`, so packages for several clients in the same `--saida` do not collide.
  The same folder holds the staging folder `Task REC/`.
- **Optional `--versao`.** It defaults to the app's `TR.version`, or `1.0.0`. `--saida` defaults to
  `./entregas`.
- **Extra options.** `--previa`, `--navegador` and `--json`.
- **PDF fallback.** If Node or Playwright is missing, `guia-pdf.mjs` exits with code 2. `empacotar.py`
  then prints the guide with Edge or Chrome in headless mode, and adds `--no-sandbox` only when it runs as
  root on Linux.
- **Safety checks.** The packager refuses:
  - an SVG logo that contains script, event handlers or `javascript:`;
  - a file named .png or .jpg that is not really a PNG or JPEG;
  - an app missing the preset tag, the `<title>Task REC</title>` or the manifest;
  - an app containing something that looks like a secret (`sk-ant-…`, private keys, AWS, GitHub or Slack
    tokens);
  - a target `Task REC/` folder that holds files the packager did not create.

## How it was tested

`node tests/pack/pack.test.js` passes all 70 checks (count from the release run, 2026-12-04). It builds to `/tmp/tr-pack/task-rec.html` (never
`dist/`) and works in `/tmp/tr-pack/test`.
- **Packaging "Horizonte Contabilidade".** Run with a PNG logo, the colour `#0E3A63` and `--previa`.
- **Zip contents.** The test unzips the package and checks:
  - the zip holds exactly `Task REC/` and the 3 files, and the non-ASCII name has the UTF-8 flag;
  - the preset round-trips;
  - `task-rec.html` is byte-identical to the build except for the preset.
- **Install text.**
  - It has a BOM and CRLF line endings.
  - The client name is filled in and no `{{…}}` placeholder is left.
  - The capabilities line parses to the exact declaration.
  - It mentions publish_files, declare_capabilities, "mesmo artefato", Instalar como app and
    Compartilhar.
  - It contains no phone number.
- **PDF.**
  - `pdfinfo` shows 11 pages, A4.
  - `pdftotext` finds the key phrases.
  - The PDF next to the zip is identical to the one inside it.
  - pdftoppm renders 11 PNGs, and `--previa` also writes 11 PNGs.
- **Packaged app in Chromium.** Opened with file:// and no `window.claude`:
  - the title is "Task REC";
  - `TR.preset` is read;
  - the first run shows "Vamos começar" with "Nome da empresa" already filled with the client name;
  - there are no console errors.
- **Re-run and error cases.**
  - Re-running into the same folder works.
  - It refuses a folder that holds foreign files.
  - Each error case gives a clear pt-BR message: bad colour, empty client, missing html, .gif logo, SVG
    with script, fake PNG, html without the preset tag, html with a secret.
- **Tricky name.** `Cartório São José & Filhos <b>Ltda</b>: "x"/y` gets a Windows-safe file name. The
  preset escapes `<`, and the guide shows the name as literal text.
- **Default `--html`.** Checked on a copy of the skill in a temp tree: without `dist/` the packager asks
  for build.py; with `dist/task-rec.html` it uses that file.
- **Fallback PDF path.** Checked by hand with `--navegador` pointing to the Chromium binary, with an SVG
  logo and `--contato`.
- **Visual review.** I checked every PDF page as PNG, in two rounds:
  - **Round 1.** Fixed overlapping cursors and callouts and dialogs cut off at the bottom, filled empty
    space on the cover and page 2, and fixed the clipped "HTML" file icon.
  - **Round 2.** Added auto-placement, the "Deu certo quando" checks, the "how it works" flow, and the
    "where the data lives" and "first task" boxes.

  The step 6 illustration matches the real setup screen (`tests/pack/shots/app-setup.png`).

## Known gaps

- **I could not test the real install end to end.** Publishing artifacts was out of scope here. The prompt
  assumes the client's Claude desktop app (Team/Enterprise) can:
  - read the added folder;
  - use the artifact tools `publish_files`, `declare_capabilities` and `list_artifacts`.

  The platform reads a file in full before publishing it, so the client's Claude will read the
  ≈760 KB `task-rec.html`. The prompt allows this.
- **The Claude UI in the guide is generic and simplified.** This covers "Adicionar pasta", the share
  dialog and the install confirmation. The real labels may differ by version, so the guide says "o nome
  pode mudar um pouco" and lists alternatives. Someone should check it against the current Claude desktop
  app on Windows before the first real delivery.
- **Logo contrast.** On the cover the client logo sits on a white card, so a white-only logo would be
  invisible. SKILL.md tells the person to look at the previews and ask for another logo. The app header
  (dark) has the opposite risk; that belongs to the ui node.
- **PDF size.** It is about 2.2 MB, because the Google variable fonts are embedded as Type 3 and the
  shadows are rasterized. That is fine for WhatsApp. Offline, the fonts fall back to Segoe UI or Arial and
  Georgia.
- **Old Windows unzip tools.** They may ignore the UTF-8 flag and garble `PROMPT DE INSTALAÇÃO.txt`.
  Windows 10/11 "Extrair tudo" handles it.
- **The headless Edge/Chrome fallback** does not produce PNG previews.
- **Not run on a real Windows or macOS machine.** I did not run the packager or the guide there, only on
  Linux with Chromium.
