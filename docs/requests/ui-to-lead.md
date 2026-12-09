# Pedido: ui → lead

## 1. Ícones que faltam no sprite (`src/assets/sprite.svg.html`)

As telas da ui usam estes ícones, que ainda não existem no sprite:

`i-gear`, `i-logout`, `i-history`, `i-edit`, `i-palette`, `i-image`, `i-trash`, `i-info`, `i-user`,
`i-shield`, `i-tag`, `i-briefcase`, `i-cart`, `i-truck`, `i-chart`, `i-building`, `i-scale`, `i-grid`, `i-right`

Por enquanto o `05-ui.js` cria cada um deles num `<svg id="tr-ui-icons">` escondido, **só quando o
sprite não tem aquele id**. Então, se você colocar no sprite um símbolo com o mesmo id, o seu ganha
e o meu nunca é criado. Nada precisa mudar no código da ui.

Estilo que usei (para combinar com os ícones do sprite): `viewBox="0 0 24 24"`, só traço
(`fill="none"`, `stroke="currentColor"`, traço 1.8, pontas e junções arredondadas, já definido
na classe `.i` do `10-base.css`).

## 2. Data no arquivamento (opcional, pedido para o nó data)

A aba "Arquivadas" mostra "Arquivada em <data>". Hoje uso `t.archivedAt || t.updatedAt`.
Se `TR.data.tasks.archive(ids, true)` gravar `archivedAt: Date.now()` (e limpar ao desarquivar),
a data fica exata sem nenhuma mudança na ui.
