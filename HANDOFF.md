# Task REC: handoff

This file describes where the project stands, so a new session can continue it without the original conversation. Reply to the owner in **pt-BR**, in plain words: the users are not technical.

## What it is

Task REC is a product of AIA Tech (signature: "uma solução AIA TECH"). Accounting offices in Brazil use it to record web tasks once and repeat them for one client or for a spreadsheet of clients. Typical tasks are certidões, notas fiscais and boletos.

It is a Claude artifact. People install it as a desktop app from the Claude desktop app.

- **Live artifact.** "Task REC" in the owner's Claude account: https://claude.ai/artifact/SxMMbiz3uxoajiAAqnbAz4 (slug `d22eeb0c-4d91-424c-98a4-3b22afc59e11`).
  - It is republished with `publish_files` from `dist/task-rec.html`. The capability declaration carries over.
  - Declaration: `{"desktop":{}, "db":{}, "user":{"scopes":["profile"]}, "sample":{"images":true}, "assets":{"upload":"interact"}, "dictation":{}, "downloads":true}`.
- **Owner's test install.** Company "Horizonte Contabilidade", admin "Diego".
- **Last published version:** 1.0.5 (2026-12-08).

## Layout and commands

- `src/` holds the app: one HTML file built from `js/`, `css/` and `assets/`.
- `engine/` is a local Node and Playwright engine, embedded in the HTML and written to `~/TaskREC/engine` on the PC. It speaks JSONL over stdio.
- `docs/` holds `SPEC.md`, `CONTRACTS.md`, the module reports in `reports/*.md` (including `release.md`) and `requests/STATUS.md`.
- `tests/` holds one suite per module, the fixtures (a fake Bitwarden CLI and a fake API, plus a fake prefeitura site) and `e2e/journey.test.mjs`.
- `skill/empacotar-task-rec/` is the packaging skill. It makes the client zip, the visual PDF install guide and the install prompt.

```bash
python3 build.py                       # writes dist/task-rec.html
bash tests/run-all.sh /tmp/runall      # every suite (about 15 minutes)
node tests/guide/demo.test.mjs         # one suite
python3 skill/empacotar-task-rec/scripts/empacotar.py --cliente "Nome" --html dist/task-rec.html --saida out
```

## Decisions the owner approved (keep them)

- **Logo.** Option B: TASK ● REC, with the red dot 20% smaller.
- **Sort menu.** Última atualização (default), Recém-criados, Alfabética, then a separator and the toggle "Agrupar por tipo".
- **Task page, right panel.**
  - The panel is 240 px wide.
  - It shows Arquivos modelo, Pasta de destino, POP, Tutorial animado (with a red "consome muitos tokens" warning) and Modelo de execução.
  - Modelo de execução has a fixed notice. The AI recommends the execution model and effort.
  - The composer has no "+".
- **Recording model.** Recording always uses Opus 5.5 · médio and cannot be changed.
  - The owner asked about Sonnet 5.5 · alto and has not decided.
  - The suggestion on the table: Sonnet 5.5 · alto by default; Opus only for Opção 2 (discovery), the final script and recovery during a run.
- **People and history.**
  - Each person has their own login. An admin adds and removes people.
  - Everyone sees every task.
  - The audit log records who changed what.
  - Every change asks "Tem certeza" and creates a version. A task can go back to the previous version or the original.
- **Vault (Bitwarden).**
  - "Configurar cofre" is for admins only and works as a guided chat. The AI never sees passwords.
  - Since 1.0.1 the **free plan is the default**: one shared account and one collection, "Task REC · Equipe".
  - The Teams plan gives each person their own collection.
  - The choice is stored in `vault/cfg.plan`.
- **Delivery.**
  - The master artifact lives in AIA's account.
  - Each client gets a zip plus a PDF by WhatsApp. They add the folder in Claude and paste the prompt, which installs the app in their own org.
  - Colleagues must be shared with "Pode usar" (Contributor), not Viewer.

## Changes since the 1.0.0 zip

- **1.0.1.** Vault free mode.
  - The tutorial shows the Grátis plan first.
  - A "Grátis x Teams" comparison and the question "Como a equipe vai entrar no cofre?".
  - One team collection; no invitations.
  - New test: `tests/vault/free.test.mjs`.
- **1.0.2.** A `bw sync` before listing organizations. An org created on the website after login was not found.
- **1.0.3.** When the engine creates a collection, it gives the creating account `manage: true`. Newer orgs refuse a collection that nobody can manage. The fake bw now enforces the same rule.
- **1.0.4.** Clearer text on the vault's passwords step.
- **1.0.5.** Step review after recording.
  - The list can be edited right away: a text box per step and a trash button.
  - Clicking a screenshot opens a lightbox with the step text, arrows, X and Esc.
  - "Sim, está correto" saves the edits.
  - "Quero corrigir" asks for changes in the chat.

## Open items, in order

1. **Trinks (www.trinks.com) returns "403 Forbidden"** in the Task REC browser, during the test of the task "Emissão de nota fiscal".
   - The owner sent a screenshot and will say what they want done. **Do not act before they answer.**
   - Likely cause: the site blocks automated browsers (bot protection), or blocks the engine's browser profile or user agent.
2. **Never tested for real.** A real Windows PC, real Bitwarden, real Claude answers, the dictation microphone, and an A1 certificate.
3. **SheetJS 0.20.3 is not embedded.** The download was blocked here. Put `xlsx.full.min.js` (0.20.3) in `src/vendor/` and rebuild.
4. **Ideas raised, not authorized.**
   - Voice narration during recording, linked to each step.
   - Several vaults, one per area. Estimate: 3 to 5 hours.
   - Recovery for the only admin who forgets the password.
   - A way to switch between the Grátis and Teams plans after setup.

## Owner preferences

- They have a weekly token limit. **Before any change, give a time and token estimate and wait for approval**, unless they authorize the work directly.
- They prefer the fastest change that stays reliable.
- Send files and code as zips, or push them here.
