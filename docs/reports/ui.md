# Relatório do nó ui

## Arquivos

| Arquivo | O que tem |
|---|---|
| `src/css/10-base.css` | Design system: tokens, fontes, shell, cabeçalho, botões, campos, cards, chips, abas, modal, menu, tooltip, toast, carregamento, vazio, `.warnbox`/`.notebox`, layout de chat (`.layout-chat` com painel de 240px, balões, composer), áreas, tarefas, configurações, foco, barras de rolagem, `prefers-reduced-motion`. O topo do arquivo lista tokens e classes. |
| `src/js/05-ui.js` | `TR.ui`: kit (ícones, logo, spinner, vazio), roteador de views, modal/confirm/prompt, toast, menu, tooltip, cor da empresa, logo da empresa, cabeçalho. |
| `src/js/30-home.js` | View `areas` (SPEC §2.2, tela-01) e view `settings` (admin). Exporta `TR.ui.areaTile`. |
| `src/js/31-tasks.js` | View `tasks` (SPEC §2.3, §0.7, tela-02/03). Exporta `TR.tasksList`. |
| `src/js/99-boot.js` | Início do app: monta o shell, espera `TR.store.ready`, `TR.auth.require()`, aplica cfg, vai para `areas`, ícone do app (256px) e aviso amigável para erros não tratados. Exporta `TR.boot`. |
| `tests/ui/lib.js` | Build em `/tmp/tr-ui/` (completo + "só ui"), abertura de páginas no Playwright, screenshots. |
| `tests/ui/stub-data.js` | Stubs de `TR.store/data/auth/desk/run/guide/audit/vault` (injetados com `page.addInitScript`, nunca em `src`). |
| `tests/ui/ui.test.js` | Suíte com stubs: admin e membro em 1280×800 e 900×700, modo demonstração, smoke do build completo. |
| `tests/ui/integration.test.js` | Integração com os módulos reais (store/data/auth/audit), sem stubs. |
| `docs/requests/ui-to-lead.md` | Ícones que faltam no sprite; `archivedAt` (opcional) para o nó data. |

## API pública (`TR.ui`)

Contrato §4, tudo implementado:

- `view(name, {render(root, params), leave()})`, `go(name, params)`, `current → {name, params}`, `back()`
- `header(root)`
- `modal({title, body, actions:[{label, kind, onClick, close}], width, onClose, dismissable}) → {el, close}`
- `confirm({title, text, ok, cancel, danger}) → Promise<boolean>`
- `prompt({title, label, value, placeholder, ok, type}) → Promise<string|null>`
- `toast(text, {kind, ms})`
- `menu(anchorEl, [{label, icon, onClick, danger, disabled, checked} | '-'])`
- `tooltip(el, text)`
- `icon(name, cls)`, `logo(cls)`, `spinner(text)`, `dots(text)`, `empty({icon, title, text, action})`

Extras (todos opcionais para quem chama):

- Views: `{beforeLeave()}` (pode devolver `false`/Promise<false> para ficar), `{header:false}` (esconde o cabeçalho), `{fill:true}` (view ocupa a altura toda, sem rolagem da página — para chat). `login` e `setup` escondem o cabeçalho sozinhas e não entram no histórico do `back()`.
- `go(name, params, {replace})`, `hasView(name)`, `clearHistory()`, `mount(app)`, `refreshHeader()`.
- `modal`: `actions[].icon`, `actions[].disabled`, `onClick` assíncrono mostra "carregando" no botão; `cls`; devolve também `{body, buttons, dismissable}`. Esc e clique fora fecham (se `dismissable`), foco preso no modal.
- `confirm`: `text` com `\n` vira parágrafos; `body` (Node) opcional; `width`.
- `prompt`: `cancel, hint, required, multiline, maxLength, width`.
- `toast`: `action:{label, onClick}`; repetidos em 1,5s são ignorados; no máximo 4 na tela.
- `menu`: itens `{header}` e `{node}`, `hint`; opções `{align, minWidth}`; âncora pode ser `{x, y}`; setas do teclado; `closeMenu()`.
- `tooltip(el, content, {delay, small, offsetX})`: `content` pode ser texto, Node ou função; devolve `off()`; `hideTooltip()`.
- Cor/logo da empresa: `DEFAULT_ACCENT`, `cfg()`, `accent()`, `applyCfg(cfg)`, `previewAccent(hex)`, `reloadCfg()`, `saveCfg(patch)`, `uploadLogo()`, `removeLogo()`.
- Utilitários: `iconEl(name, cls)` (Element), `pickFiles({accept, multiple})`, `busy(btn, on, text)`, `isAdmin()`, `member()`, `initials(name)`, `rgba(hex, a)`, `openVault()`, `loading(root, text)`, `friendlyError(e)`, `areaTile(area, cls)`.
- Evento novo no bus: `ui:view` `{name, params}` a cada troca de tela.
- `TR.tasksList = {SORT_OPTIONS, CATEGORIES, openTask(id, areaId), newTask(areaId), execute(task)}` — abre `TR.guide.open(...)` / `TR.run.openExecute(id)` quando existirem; senão cai na view `task`.
- `TR.boot = {login(), iconDataUrl(size), started}`.

## Telas

- **Cabeçalho**: à esquerda o logo da empresa (`cfg.logoAssetId` via `TR.store.assetUrl`, ou `TR.preset.logoDataUrl`); admin sem logo vê "+ Logo da empresa" (envio via `TR.store.uploadAsset`, imagem reduzida para 640px PNG); admin com logo clica nele para trocar/remover; membro vê só o nome da empresa. À direita o menu da pessoa (Equipe [admin], Histórico, Configurar cofre [admin], Configurações [admin], Sair) e o logo Task REC (`#lg-taskrec`) com a assinatura "uma solução" + `#lg-aia` + "TECH"; clicar no logo volta para Áreas.
- **Áreas**: cartões quadrados com ícone/cor, contagem de tarefas, "Atualizada há…", fixadas primeiro; "Nova área" (nome, ícone, cor, aviso de nome repetido); menu ⋯ (Renomear, Mudar ícone e cor, Fixar no topo, Arquivar área); áreas arquivadas em "Ver áreas arquivadas (N)"; aviso de modo demonstração com botão de instalar quando não é o app instalado; botão "Configurar cofre" (admin) ou chip "Cofre configurado" (membro).
- **Tarefas**: "← Áreas / <área>", abas Minhas tarefas | Arquivadas, busca (sem acento), menu de ordenação exatamente "Última atualização" (padrão), "Recém-criados", "Alfabética", separador, "Agrupar por tipo" — num único array `SORT_OPTIONS`, lembrado em `localStorage` (`taskrec.tasks.sort`, `taskrec.tasks.group`). Cartões com título, 2 linhas de descrição, "Atualizada há X · N passos", rascunhos com chip "Rascunho"; ao passar o mouse: Executar/Continuar, ⋯ e tooltip com a descrição completa (O que faz / Onde / Resultado / Gravada). Menu ⋯: Executar, Fixar, Renomear, Histórico, Arquivar. Renomear passa pelo `TR.data.tasks.change` (que pede "Tem certeza?"). Arquivadas: seleção múltipla e "Desarquivar".
- **Configurações** (só admin): nome da empresa, logo, cor de destaque (prévia ao vivo, grava ao escolher, "Voltar ao vermelho padrão"), pasta de destino padrão (`TR.desk.pickFolder`, desativado fora do app instalado).
- **Boot**: ícone do app gerado do `#lg-icon` em canvas 256px → `desktop.app.dock.setIcon` (se existir). Erros não tratados viram um toast em português (sem detalhes técnicos; o detalhe vai só para o `console.error`).

## Diferenças em relação ao contrato

1. `icon/logo/spinner/dots` devolvem `TR.raw(...)` em vez de string pura. Funcionam igual em `TR.html`, `TR.el({html})`, `innerHTML =` e concatenação (`toString()`); só falharia quem testasse `typeof x === 'string'`. Para usar como filho de `TR.el`, use `TR.ui.iconEl`.
2. `empty()` devolve um Element (o contrato não diz o tipo).
3. Sem `TR.auth` (modo demonstração) a pessoa é tratada como admin e aparece como "Demonstração".
4. Menu de área diz "Mudar ícone e cor" (texto da SPEC); o mockup dizia "Trocar ícone e cor".
5. O menu de ordenação não tem o título "Ordenar por" do mockup: segue a lista exata da SPEC §0.7.
6. A contagem no cartão de área conta só tarefas prontas; rascunhos aparecem ("N gravação em andamento") apenas quando a área não tem nenhuma pronta.
7. `cfg.defaultFolder` é gravado como `{path, label, kind}` (o que `TR.desk.pickFolder` devolver).

## Como testei

- `node tests/ui/ui.test.js` → **54/54** (stubs via `addInitScript`; admin e membro em 1280×800 e 900×700; demonstração sem auth/desk; smoke do build completo com 0 erros de console).
- `node tests/ui/integration.test.js` → **8/8** com os módulos reais: primeira configuração → Áreas, criar área, tarefa criada pelo `TR.data` aparece e renomear pede confirmação, cor salva e reaplicada após recarregar, Sair → login → Áreas, Equipe/Histórico pelo menu. 0 erros de console.
- Build só em `/tmp/tr-ui/task-rec.html` (`python3 build.py --out ...`); screenshots em `/tmp/tr-ui/shots/` — olhei todas (áreas, menus, modais, tarefas, tooltip, ordenação, agrupamento, arquivadas, configurações, menu da pessoa, telas reais de setup/login/equipe).
- Escapamento: nomes com `<b>`/`<img onerror>` aparecem como texto (teste próprio).

## Lacunas conhecidas

- O sandbox bloqueia o Google Fonts: as screenshots usam as fontes de reserva; Inter/Source Serif 4 só aparecem com internet.
- `desktop.app.dock.setIcon` não foi testado num app instalado de verdade (a geração do PNG 256px foi testada).
- O botão de instalar usa `TR.desk.installButton()` quando existe; senão um botão próprio com `desktop.install`.
- "Arquivada em" usa `archivedAt || updatedAt` (o data ainda não grava `archivedAt`; ver pedido).
- Não há arrastar-e-soltar para reordenar áreas (só "Fixar no topo").
- Na tooltip, o nome de quem gravou vem de `TR.auth.team.list()`; se isso não estiver liberado para membros, a linha mostra só passos/data.
- Ícones extras são criados pelo `05-ui.js` até entrarem no sprite (ver `docs/requests/ui-to-lead.md`).
