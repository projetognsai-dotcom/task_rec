# Task REC — product spec (Phase 1, approved 2026-12-04)

Task REC ("REC" = Recorder) is a **skill recorder for people with little familiarity with technology**,
built by AIA Tech ("uma solução AIA Tech"). A person shows (or lets Claude discover) once how a task is
done on a web site or web system (prefeitura certificates, web ERP functions, NF entry, boletos, stock…),
Task REC checks it, tests it, documents it as a POP and from then on executes it whenever someone presses
**Executar**, for one client or many (spreadsheet). Desktop ERP automation is Phase 2 (out of scope).

Everything the user sees is **Brazilian Portuguese**, written like a patient teacher holding the person's
hand: short sentences, "você", one question at a time, concrete examples, never jargon (no "script",
"token", "CLI", "API" in user copy unless explained). Buttons say exactly what happens.

It is a **Claude artifact** (single HTML page) that each client installs as a **desktop app** from the
Claude desktop app (Windows first; macOS should work). It uses the artifact capabilities `desktop`
(full-access, notifications), `db`, `user`, `sample` (with images), `assets`, `dictation`, `downloads`.
Visual reference: the approved mockups in `/home/user/task-rec/telas/*.png` (tela-01 … tela-17, logo in
00-logo.png) and their HTML sources in `/home/user/task-rec/src/3-telas-a.html`, `4-telas-b.html`
(CSS in `src/1-head.html`, look for `.scr` mock styles). Read `/home/user/task-rec/src/5-resto.html` for
the approved guide prompt draft, POP rules and video spec. **Approved changes since the mockups are listed
in §0 and override the pictures.**

## 0. Changes approved after the mockups (override the PNGs)
1. Logo = **option B**: `TASK ● REC` with the red dot between the words, dot 20% smaller (already in the
   sprite as `#lg-taskrec`). Signature "uma solução AIA TECH" small, right-aligned under it.
2. The video button is named **"Tutorial animado"** (not "Vídeo guia"), separate from POP, with the red
   warning that it consumes many tokens ("Consome muitos tokens").
3. Task page right panel: **4/5 of the mockup width** (mockup 300px → **240px**). Panel sections:
   "Arquivos modelo" (+), **"Pasta de destino"** (+ "Adicionar pasta de destino"), "POP",
   "Tutorial animado", and at the **bottom** the **"Modelo de execução"** box (see §6).
4. The **"+" button inside the composer is removed** (files and folder are added from the right panel).
   The composer keeps text + microphone (dictation) + send.
5. **No model/effort selector while recording.** Recording always uses **Opus 5.5, effort medium**
   (`claude-opus-5-5`, `medium`). A tiny muted label may say "Gravação: Opus 5.5 · médio".
6. Title rule: first letter uppercase, rest lowercase, **except acronyms** (IPTU, NF, ISS, CNPJ…) —
   approved.
7. Sort menu = exactly Claude Projects' menu (screenshot received): **"Última atualização"** (default,
   checkmark), **"Recém-criados"**, **"Alfabética"**, a separator, then the toggle **"Agrupar por tipo"**
   (checkmark when on). "Agrupar por tipo" groups the cards under small headings by `task.category`
   (short pt-BR label chosen by Claude when the task is finalised, e.g. "Certidões", "Notas fiscais",
   "Boletos e guias", "Impostos", "Folha e DP", "Cadastros", "Estoque", "Relatórios", "Outros"). Keep the
   options in ONE array constant. Sort choice + grouping are remembered per computer (localStorage).
8. Batch execution (many clients from a spreadsheet) is **in Phase 1**.
9. **Login + team + audit log** (new, §4). Everyone logged in sees all areas/tasks; login exists so every
   change is attributed. Admin adds/removes people. Every task change asks for confirmation. The history
   log shows who changed what and can **revert to the previous version or to the original**.
10. **Cofre (Bitwarden)** (new, §8): a "Configurar cofre" button on the home screen, admin only, opens a
    guided, didactic conversation that connects the company's Bitwarden; the admin enters the passwords
    and ticks which member may use each one. When a task needs a login, Task REC takes it from the vault
    and types it into the site **without Claude ever seeing it**.
11. **Deployment** (new, §10): the master artifact lives in AIA's account; a **packaging skill** produces a
    .zip + a very visual PDF install guide that AIA sends to the client (e.g. by WhatsApp). The client
    opens any Claude conversation, adds the extracted folder, pastes one prompt, presses Enter, and Claude
    installs Task REC in the client's own Claude organization.

## 1. Brand and look
- Dark theme like Claude's Projects page: background `#191919`, cards `#202020`, hover `#272727`,
  inputs `#2c2c2c`, lines `#2f2f2f`, text `#ececec`, muted `#9b9b9b`, dim `#6f6f6f`, REC red `#E5121B`.
  Page titles in a serif like Claude's ("Source Serif 4"), UI in "Inter". Primary buttons white with
  near-black text (like Claude). Colors customizable per client (accent) in Configurações.
- Header (every screen after login): top-left **client logo slot** (empty dashed box "+ Logo da empresa"
  — admin clicks to upload; or preset by AIA), top-right **Task REC logo** (`#lg-taskrec`, white letters,
  red dot) with "uma solução AIA TECH" signature underneath; user menu (avatar initials + name) with
  Equipe (admin), Histórico, Configurar cofre (admin), Configurações (admin), Sair.
- App icon: `#lg-icon` drawn to a 256px canvas and passed to `desktop.app.dock.setIcon`.
- Window title (`<title>`): "Task REC".

## 2. Screens
1. **Login** (§4). First run (no team yet): "Vamos começar" — company name, admin name, user, department,
   password ×2.
2. **Áreas** (home): big squares for departments or people (e.g. Contábil, Fiscal, DP, "Rebeca"), each with
   icon, colour, task count; ⋯ menu: Renomear, Mudar ícone e cor, Fixar/Desafixar, Arquivar; "+ Nova área"
   square. Header row has the **"Configurar cofre"** button (admin only; for others it shows "Cofre
   configurado" status or is hidden). Clicking an area opens Tarefas gravadas.
3. **Tarefas gravadas** (Claude Projects clone): back link "← Áreas", serif title "Tarefas gravadas"
   (+ area name), search magnifier, sort button (menu of §0.7), "+ Nova tarefa" (white). Tabs
   "Minhas tarefas" | "Arquivadas". Cards grid: title, 2-line description written by Claude (CSS line
   clamp), hover tooltip with the full description, pin icon on pinned ones (pinned first), "Atualizada há
   X". Card hover shows "▶ Executar" and ⋯ (Executar, Fixar, Renomear, Histórico, Arquivar). Arquivadas:
   same cards with checkboxes for multi-select and a bar "N selecionadas · Desarquivar".
4. **Tarefa** (new or existing): Claude-chat-like page: thread in the centre, composer at bottom, right
   panel 240px (§0.3). New task starts the guided flow (§5). Existing task shows a summary card (objetivo,
   passos, dados que mudam, acesso), a big "▶ Executar" button, and the chat for asking changes.
   Live browser view, when active, is **pinned at the top of the thread, as large as the column allows**
   (16:10), with a status line and, when the person must act, a highlighted call to action and a
   "Já resolvi" button; clicks/keys on it go to the real browser (to solve a CAPTCHA, type a code…).
5. **Executar** dialog → **Execução** screen (§7).
6. **Equipe** (admin), **Histórico** (§4), **Cofre** (admin, §8), **Configurações** (admin: company name,
   logo, accent colour, default destination folder).

## 3. Platform behaviour
- Inside the installed desktop app (`desktop.fs` present) everything works. Elsewhere (browser, artifact
  panel, our test container with no desktop) the page must still render and be navigable: show a calm
  banner "Para gravar e executar tarefas, abra o Task REC instalado no computador" with the Install/Open
  button from `desktop.install`, and a **demo mode** where the engine is simulated so the flow can be seen.
- First run on a computer: a setup wizard "Preparando este computador" (one button, progress bar) that
  asks the full-access permission and installs what the engine needs (portable Node, Playwright core,
  Bitwarden CLI) into `~/TaskREC/`. Uses the installed Microsoft Edge (or Chrome); no admin rights needed.

## 4. Login, team, audit, versions
- Each person logs in with **usuário + senha** (stored as salted PBKDF2 hash — never plain). Session is
  remembered on that computer (localStorage) until "Sair" or 12 h of inactivity.
- Roles: **Administrador** (manages team, cofre, settings) and **Membro**. First user is admin. Admin can
  add (nome, usuário, departamento, papel, senha provisória), edit, deactivate/remove, reset password.
  There must always be at least one active admin.
- Everyone sees all areas and tasks.
- **Every change to a ready task** (rename, edit steps/description, folder, templates, model, archive,
  revert…) shows a confirmation ("Tem certeza que quer alterar esta tarefa?" with a one-line summary of
  the change) before saving; saving creates a **new version** and a **log entry**.
- **Histórico**: list of log entries (quando, quem, o quê, tarefa) with filters (pessoa, área/tarefa,
  período). Per task: versions list (n, when, who, summary) with **"Voltar para esta versão"** and
  **"Voltar à versão original"** (version 1), both with confirmation; reverting creates a new version.

## 5. Guided recording flow (Nova tarefa)
Claude speaks as the teacher. Scripted copy for fixed questions (cheap and consistent); Claude
(Opus 5.5 · medium) only where intelligence is needed. The person can type a question at any time; Claude
answers in context and the pending question is shown again.
1. Welcome + big button **"● Iniciar gravação de tarefa"**.
2. **Título**: ask; normalise with the title rule (§0.6, done locally); show "Ficou assim: …" with
   [Está certo] [Corrigir].
3. **Objetivo**: "Para que serve essa tarefa? O que você quer ter no final?" Claude restates it in one
   sentence ("Deixa eu ver se entendi: …") and extracts a site address if mentioned; [Isso mesmo]
   [Não é bem isso].
4. **Two options**, each a card with a small illustration and a "Ver como funciona" mini-tutorial
   (3 illustrated panels):
   - **Opção 1 — "Eu mostro como faz"**: button **"● Gravar tarefa"**. Task REC opens the browser; the
     person does the task once; a red bar at the top of the site says "● Gravando — Concluir gravação".
     Steps appear live in the chat (number, thumbnail, one-line description). Typed passwords are never
     recorded (marked as "senha — vem do cofre").
   - **Opção 2 — "O Claude descobre sozinho"**: the person gives the address (and the objective already
     known); Claude navigates by itself. The live view is pinned at the top; when a CAPTCHA, a code or a
     certificate appears, Claude asks the person to act there and press "Já resolvi". Logins: use a vault
     credential, or the person types it on the live view (Claude never sees the value).
5. **Conferir passos**: Claude turns the raw actions into clean numbered steps (thumbnail + description)
   and detects the **data that changes each time** (e.g. CNPJ → "CNPJ do cliente"); "Está correto?"
   [Sim, está correto] [Quero corrigir] (corrections in the chat or by editing/removing a step).
6. **Como executar depois**: short explanation with illustration (one client or many with a spreadsheet).
7. **Pasta de destino**: "Quer que eu salve o resultado numa pasta?" [Sim] [Não] → folder picker
   (this computer, network `\\servidor\pasta`, cloud folders such as OneDrive/Google Drive/Dropbox) and a
   file-name pattern suggestion. Also reachable from the panel.
8. **Arquivos modelo**: "Essa tarefa usa algum arquivo modelo (planilha, documento)?" [Sim, vou enviar]
   [Não usa] → upload (panel "+"), then "Deixa eu ver se entendi: …" summary of how it is used.
9. **Acesso**: if the site needs login / gov.br / digital certificate, guide it: certificado A1 (file .pfx
   on the computer + its password from the vault), A3 (token: "uma janela do Windows vai pedir o PIN —
   você digita"), gov.br (CPF/senha from the vault; the verification code is asked to the person when it
   comes), login comum (vault). If the vault is not configured: offer "digitar na hora" and suggest the
   admin configures it.
10. **Teste**: "Agora vou fazer um teste." button **"▶ Iniciar execução"**; runs the script with the live
    view pinned on top; asks the person for what is needed.
11. **Conferir resultado**: shows the result (file/screen) — "Está certo?" [Está certo] [Algo deu
    errado] (→ explain → fix → test again).
12. **Preparar para rodar**: Claude writes the final script, the 2-line and full descriptions, and
    **recommends the execution model + effort** (§6). Loader "Preparando a tarefa para rodar rápido…".
13. **POP**: loader **"Criando POP"** with animated dots → POP saved in the panel and in the destination
    folder.
14. Done: "Pronto! A tarefa … está gravada." [▶ Executar agora] [Voltar para as tarefas]. Mention the
    optional Tutorial animado (red token warning).
The task becomes `ready`; version 1 (= original) and the log entry "Criou a tarefa" are saved.

## 6. Model policy (token economy)
- Recording/creation: always `claude-opus-5-5` · `medium` (not selectable).
- After the test, Claude analyses the final script and picks the **cheapest model+effort that still runs
  it reliably**, weighing three pillars: **confiabilidade (fidelity), velocidade, economia de tokens**.
  Execution is mostly a deterministic replay by the local engine; Claude is called only to verify
  checkpoints and to recover when the site changed, so most tasks fit Haiku 5.5 or Sonnet 5.5 at low
  effort. The recommendation (model, effort, one-line reason) is saved in the task and shown at the bottom
  of the right panel in **"Modelo de execução"**: two selects (Haiku 5.5 / Sonnet 5.5 / Opus 5.5 ·
  Baixo / Médio / Alto) and a notice box (style like the red token warning, but neutral/amber):
  > **Escolhido pela IA** para rodar esta tarefa com confiança, rapidez e economia.
  > Não diminua. Só aumente se a tarefa falhar.
  Lowering below the recommendation asks for confirmation with a warning; any change is a task change
  (confirm + version + log).

## 7. Execution
- "▶ Executar" (card hover, task page, ⋯ menu) opens the **Executar** dialog: "Para um cliente" (form with
  the task's variables) or "Para vários clientes" (upload .xlsx/.csv, automatic column→variable matching
  the person can adjust, preview of rows). Destination folder shown (change allowed).
- **Execução** screen: live view large on top, queue below (one row per client: aguardando, executando,
  concluída, erro, precisa de você), progress "3 de 12", Pausar/Parar. When the person is needed: the row
  and the live view light up with a plain instruction and "Já resolvi". Finish: summary (concluídas, com
  erro), "Abrir pasta", "Tentar de novo os que deram erro". Runs are stored and logged.
- Recovery: if a step fails (site changed), Claude (task's model/effort) is shown that step and the page
  structure and proposes the new target; the run continues. After the run Task REC offers "Salvar a
  correção na tarefa?" (a task change → confirm + version).
- Outputs: downloaded files go to the destination folder with the file-name pattern
  (e.g. `Certidão IPTU {{cnpj}} {{data}}.pdf`); pages can also be saved as PDF or screenshot.

## 8. Cofre (Bitwarden)
- Home → "Configurar cofre" (admin only) opens a guided conversation (same chat look as recording):
  1. What Bitwarden is (a digital safe for passwords) and **why it is safe**: end-to-end encryption
     (AES-256), zero-knowledge (only who knows the master password can open; not even Bitwarden sees the
     passwords), open source and independently audited; and in Task REC: **the AI never sees the
     passwords** — Task REC takes each password from the safe and types it straight into the site; it is
     never shown, never sent to Claude, never written in conversations, history, logs, POPs or videos.
  2. "A empresa já tem conta no Bitwarden?" → if not, step-by-step to create it and an organization
     (Teams plan for more than 2 people; Free organizations allow 2) with links.
  3. Connect: secure form (not the chat) for e-mail, master password, 2-step code if asked → Task REC
     logs the Bitwarden CLI in on this computer.
  4. Choose the organization; Task REC creates one collection per team member ("Task REC · Nome").
     Optional: organization API key (Admin Console → Configurações → Informações da organização → Chave de
     API) lets Task REC invite members and give each access to their collection automatically; without it,
     show illustrated steps for doing it in the Admin Console.
  5. Add passwords: form "Nova senha" (nome, site, usuário, senha, tipo: login / gov.br / certificado A1)
     and checkboxes "Quem pode usar" (members). Then a **matrix** (senhas × membros) of checkboxes to
     change access at any time; edit and remove with confirmation.
- Each person, the first time a task needs the vault on their computer, opens it once ("Abrir o cofre":
  e-mail + senha mestra; later only the senha mestra). The unlocked session lives only in memory while
  the app is open.
- Only metadata (name, site, Bitwarden item id, which members) is stored in Task REC; never secrets.

## 9. POP and Tutorial animado
- **POP** follows official SOP practice: header (logo cliente, título, código POP-AREA-NNN, versão, data,
  elaborado por, aprovado por blank), Objetivo, Aplicação/escopo, Responsáveis, Materiais/acessos
  (sistemas, certificado, arquivos modelo), Procedimento (numbered steps, each with the screenshot, a **red
  rectangle** around the element, a **red arrow** and number pointing to it, and a short imperative
  description), Resultado esperado, Pontos de atenção/erros comuns, Histórico de revisões. Saved as PDF in
  the destination folder ("POP - <título>.pdf") and kept in the panel.
- **Tutorial animado** (optional, red warning "Consome muitos tokens"): 30–90 s, 1920×1080 video in the
  style of Claude feature launch videos: opening with client logo + Task REC, one scene per step over the
  real screenshots, camera **zoom in/out, pans and diagonal moves** to each click, animated cursor and
  click ripple, typing appearing letter by letter, short captions, closing "Pronto! Agora é só clicar em
  Executar". Instrumental music (generated, royalty-free), low volume. Animated by code over the
  screenshots (no generative video). Saved to the folder (MP4 where supported, else WebM) and playable in
  the panel.

## 10. Deployment
- Master artifact published in AIA's Claude account (demo/use). For a client, the packaging skill builds
  `Task REC - <Cliente>.zip` containing the single-file app (`task-rec.html`, with the client's preset
  name/logo/colour baked in), `COMO INSTALAR.pdf` and `PROMPT DE INSTALAÇÃO.txt`, plus the PDF alongside.
- Install guide: minimum steps, big numbered illustrations, "pegando na mão": 1) baixe o arquivo e
  extraia; 2) abra o Claude no computador e comece uma conversa; 3) adicione a pasta "Task REC";
  4) copie o texto do guia, cole e aperte Enter; 5) clique em "Instalar como app"; 6) abra o Task REC e
  crie o administrador. Requirements: Claude desktop app, Team or Enterprise plan, Windows 10/11 (or macOS).
- Publishing inside the client's own organization is required: full access to the computer is only
  allowed for artifacts of the person's own organization.
