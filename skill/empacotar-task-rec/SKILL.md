---
name: empacotar-task-rec
description: Empacota o Task REC para entregar a um cliente da AIA Tech. Gera "Task REC - <Cliente>.zip", com o app já trazendo nome, logo e cor do cliente, o guia visual "COMO INSTALAR.pdf" e o "PROMPT DE INSTALAÇÃO.txt". Também deixa o PDF ao lado do zip, pronto para mandar pelo WhatsApp. Use quando pedirem "empacotar o Task REC para o cliente X", "gerar instalador do Task REC", "gerar o pacote de instalação do Task REC", "preparar o Task REC para a empresa X", "montar o zip do Task REC", "mandar o Task REC para um cliente" ou "atualizar o Task REC de um cliente".
---

# Empacotar o Task REC para um cliente

O Task REC é um artefato do Claude. Cada cliente instala o Task REC **na conta do Claude dele**, porque o
acesso total ao computador só é liberado para artefatos da própria organização. Esta skill monta o pacote
que a AIA Tech manda para o cliente. O cliente então:

1. extrai o zip;
2. abre o Claude no computador;
3. adiciona a pasta "Task REC" a uma conversa;
4. cola o texto de instalação e aperta Enter;
5. clica em "Instalar como app";
6. cria o administrador.

## O que a skill gera

Tudo fica em `<saida>/Task REC - <Cliente>/`:

```
Task REC/                          ← a pasta que vai dentro do zip
   task-rec.html                   ← o app com o preset do cliente
   COMO INSTALAR.pdf               ← guia visual com passos numerados e figuras
   PROMPT DE INSTALAÇÃO.txt        ← o texto que o cliente cola no Claude
Task REC - <Cliente>.zip           ← mandar para o cliente
COMO INSTALAR.pdf                  ← mandar junto, para ele ler antes de abrir o zip
```

O preset fica gravado em `<script type="application/json" id="taskrec-preset">`. Os campos são
`{clientName, logoDataUrl, accent, version, packagedAt}`, com `<` escapado como `<`. O resto do
`task-rec.html` sai **idêntico** ao app montado.

## Passo a passo

1. **Pergunte o que faltar**, uma coisa por vez:
   - **Nome do cliente** (obrigatório): escrito exatamente como a equipe conhece, por exemplo
     "Horizonte Contabilidade". Ele aparece no app, no guia e no nome do zip.
   - **Logo** (opcional): arquivo PNG, JPG ou SVG. De preferência PNG com fundo transparente, com uns
     600 px de largura. Imagens grandes são reduzidas sozinhas se houver Pillow. Um SVG com script é
     recusado.
   - **Cor de destaque** (opcional): `#RRGGBB`. Sem cor, o app usa o vermelho REC.
   - **Contato de suporte da AIA** (opcional): o texto vai para a página "Se algo der errado". **Nunca
     invente telefone, e-mail ou nome.** Use só o que a pessoa da AIA informar. Sem contato, o guia diz
     "fale com a AIA Tech pelo mesmo canal em que você recebeu este arquivo".
   - **Versão** (opcional): por padrão, o script lê `TR.version` do app.

2. **Garanta o app montado.** O padrão é `../../dist/task-rec.html` a partir desta skill, ou seja,
   `app/dist/task-rec.html`. Se esse arquivo não existir, rode `python3 build.py` na pasta `app/` do
   projeto, ou passe outro arquivo com `--html`. Nunca edite o `task-rec.html` à mão.

3. **Rode o empacotador** a partir da pasta da skill:
   ```bash
   python3 scripts/empacotar.py --cliente "Horizonte Contabilidade" \
       --logo "/caminho/logo.png" --cor "#0E3A63" \
       --saida "/caminho/entregas" --previa "/caminho/entregas/previa"
   ```
   - Outras opções: `--html`, `--versao`, `--contato "…"`, `--navegador caminho/do/edge-ou-chrome`
     e `--json`, que imprime um resumo legível por máquina.
   - No Cowork, use a pasta de saída da sessão (outputs) em `--saida`, para a pessoa baixar os arquivos.
   - O script confere tudo sozinho e para, com uma mensagem clara, se algo estiver errado:
     - o zip deve ter exatamente os 3 arquivos dentro de `Task REC/`;
     - o preset é lido de volta e comparado;
     - o PDF precisa ser válido;
     - o app não pode conter nada com cara de chave secreta.

4. **Olhe o guia antes de entregar.** Abra as imagens da pasta `--previa` (uma por página) ou o próprio
   PDF e confira:
   - a logo do cliente aparece bem na capa;
   - o nome do cliente está certo em todas as páginas;
   - nada aparece cortado.

   Se a logo estiver ruim (muito pequena, fundo branco num cartão branco etc.), peça outra versão e rode
   de novo. Rodar de novo na mesma `--saida` refaz os arquivos.

5. **Entregue.** Diga à pessoa da AIA onde estão `Task REC - <Cliente>.zip` e `COMO INSTALAR.pdf`, e
   ofereça a mensagem sugerida que o script imprime no final, para mandar pelo WhatsApp com os dois
   arquivos. Lembre a pessoa da AIA de reforçar com o cliente: ao compartilhar o Task REC com a equipe,
   o acesso tem de ser **Pode usar** (em inglês, *Contributor*), não **Pode ver** (*Viewer*). Quem só pode
   ver abre o app, mas não consegue salvar nada, nem criar a própria senha no primeiro acesso.

## Atualizar um cliente

Para atualizar, gere o pacote do mesmo jeito, com o app novo. O texto de instalação manda o Claude do
cliente procurar um artefato "Task REC" que já exista e publicar **nesse mesmo artefato**. Assim o link
continua o mesmo e os dados da equipe ficam onde estão. O cliente só repete os passos 1 a 4.

## Requisitos

- Python 3.8 ou mais novo (só a biblioteca padrão; o Pillow é opcional, para reduzir logos grandes).
- Para o PDF, uma destas opções:
  - **Node 18+ com Playwright** (`npm i playwright` e `npx playwright install chromium`; também usa o Edge
    ou o Chrome instalado como navegador);
  - sem Node, o script usa o **Microsoft Edge** ou o **Google Chrome** instalado em modo headless. Nesse
    caso não saem as prévias em PNG.
- O guia usa as fontes Inter e Source Serif 4 do Google Fonts. Sem internet, ele usa Segoe UI ou Arial e
  continua legível.

## Arquivos da skill

- `scripts/empacotar.py`: o empacotador (preset, texto, PDF, zip e conferência).
- `scripts/guia-pdf.mjs`: transforma o guia em PDF A4 com Playwright (`--png` salva as prévias).
- `assets/guia.html`: o guia visual em 11 páginas:
  - capa;
  - antes de começar;
  - os 6 passos;
  - equipe;
  - se algo der errado;
  - o texto de instalação.

  As ilustrações são desenhadas em HTML/CSS/SVG, e a logo `#lg-taskrec` foi copiada do sprite do app. Os
  dados entram pela etiqueta `#guia-dados` e são escritos sempre como texto. Os números vermelhos e as
  setas do mouse se posicionam sozinhos sobre os botões.
- `assets/prompt-instalacao.txt`: o modelo do texto de instalação, com os marcadores `{{CLIENTE}}`,
  `{{VERSAO}}` e `{{DATA}}`. Ele pede ao Claude do cliente para:
  - usar o `task-rec.html` sem nenhuma alteração;
  - publicar o arquivo como o artefato "Task REC";
  - declarar as capacidades `{"desktop": {}, "db": {}, "user": {"scopes": ["profile"]},
    "sample": {"images": true}, "assets": {"upload": "interact"}, "dictation": {}, "downloads": true}`;
  - responder com o link;
  - orientar a pessoa a instalar o app e a compartilhar com a equipe com o acesso **Pode usar**
    (*Contributor*), nunca **Pode ver** (*Viewer*).

## Regras

- Não altere o app além do preset, e não grave senhas, chaves ou tokens em nenhum arquivo.
- Não invente dados de contato nem promessas no guia.
- O texto para o cliente é em português do Brasil, com frases curtas e sem termos técnicos.
- Se o cliente tiver um nome com caracteres especiais (`/ : * ? " < > |`), o nome do arquivo é ajustado
  sozinho. Dentro do app e do guia, o nome aparece exatamente como foi digitado.
