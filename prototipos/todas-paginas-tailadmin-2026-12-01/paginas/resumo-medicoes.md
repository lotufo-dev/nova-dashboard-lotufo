# Resumo das medições

## Hoje
Responde "onde está o dinheiro do mês?" para quem lê (diretoria e demais perfis; só leitura, sem botão de escrita).
Tudo vem pronto de `GET /api/resumo-medicoes` e, na aba dos 12 meses, de `/api/resumo-medicoes/matriz`. Arquivos:
`ResumoDasMedicoes.tsx`, `ResumoQuadro.tsx`, `ResumoTabela.tsx`, `ResumoMatriz.tsx`, `resumoEtapas.ts`,
`resumoMedicoes.ts`, `matriz.ts`.

- Alto: a competência (a em trabalho é o mês anterior ao de hoje) com as setas e "Voltar à competência em trabalho";
  o link "Mês a mês no Fechamento" e "Exportar CSV". Uma linha com a base (medido na cota da Lotufo), o último
  lançamento e a última leitura do RM.
- Abas: o mês (em trabalho), "Meses anteriores" (com a contagem das medições abertas) e "Últimos 12 meses".
- Filtro por contratante (com a quantidade de cada um) e, no mês, a vista Quadro ou Tabela.
- Faixa das etapas: em análise, boletim, nota, protocolado e recebido, cada uma com valor e quantidade; o protocolado
  com o acumulado e a variação "na mesma altura" do mês anterior; o recebido com a variação; o medido do mês com a
  variação contra o mês anterior e contra o mesmo mês do ano anterior.
- Quadro: uma coluna por etapa (quantidade e valor no cabeçalho) e um cartão por medição: obra, contratante, medição
  (link), valor, tempo parado ("há N dias úteis", "desde dd/mm"), na recebida a data e os dias da nota ao recebimento,
  e a diferença do aprovado contra o pedido quando passa da tolerância.
- Tabela: uma linha por medição, uma coluna por etapa (barra e data registrada), agrupada por contratante com subtotal.
- Meses anteriores: a faixa (sem o medido) e a tabela agrupada por competência.
- Últimos 12 meses: matriz obra por competência, a célula pintada pela etapa (atrasado em vermelho com "!"), link
  para a medição.
- Embaixo, no mês: "Planilha/carta a enviar" e "Sem medição em <mês>" (com a última medição de cada obra).
- Não depende de baixa no RM para existir; o recebido vem da leitura do RM.

## Referência
`/task-kanban` (Task Kanban): o cartão grande com as abas segmentadas e contagem no alto, o filtro à direita e as
colunas com cartões. É o desenho que já existe (quadro por etapa). As células da faixa vêm da "Overview" de
`/invoices`. Considerada e descartada: `/data-tables` (só serviria à vista Tabela).
Medidas em `referencias/ref-resumo-medicoes-1440.txt`; foto em `referencias/ref-resumo-medicoes-1440.png`.

## O protótipo
- Título: a competência com as setas da lista de Medições (`.mes__setas`/`.seta-mes`); à direita o link para o
  Fechamento e "Exportar CSV".
- Um cartão (canto 16) com: as abas segmentadas (38 px, contagem azul só na aba ativa, como na referência), o filtro
  de contratante (`.filtro`, com opção única) e Quadro/Tabela; a linha da base; a faixa das etapas em células
  separadas por fio; o corpo da aba.
- Quadro: cinco colunas com fio entre elas, cabeçalho com marca de cor da etapa, nome, contagem em pílula e o valor;
  cartões de canto 12 e sombra pequena. Selo do tempo parado em cinza, âmbar ou vermelho, conforme o tom do servidor.
  A diferença do pedido é o selo de seta com a dica em reais (o da lista de Medições).
- Tabela e Meses anteriores: a tabela com cabeçalho de grupo cinza e subtotal à direita; cada etapa é uma barra de
  4 px na cor da etapa com a data embaixo (visto verde feito, relógio azul na atual).
- 12 meses: legenda das etapas e a grade de células de 44 × 28 px.
- Embaixo: dois cartões lado a lado (empilham abaixo de 768 px).
- 390 px: as colunas do quadro empilham, uma etapa embaixo da outra; a faixa em duas colunas.
- Cores das etapas (desta página): em análise #c2d6ff, boletim #9cb9ff, nota #7592ff, protocolado azul da marca,
  recebido verde, atrasado vermelho. Do azul claro ao escuro, como a matriz de hoje.

## Diferenças da referência
- Colunas com recuo de 16 (referência 24) e cartão com recuo de 16 (referência 20): são cinco colunas, não três; com o
  recuo da referência o nome da obra ficava com 130 px.
- Nome da obra no cartão em 14/500 (referência 16/500), pelo mesmo motivo.
- Valores da faixa em 18/600 (as células da "Overview" usam 32/500): seis valores em reais com centavos não cabem.
- O cabeçalho da coluna leva o valor numa segunda linha (a referência só tem nome e contagem).
- O quadro rola de lado dentro do cartão quando a coluna fica abaixo de 180 px (entre 768 e ~1000 px de área útil).
- Peças da página (prefixo `#pg-resumo-medicoes`): `.rdm-faixa`, `.rdm-quadro`/`.rdm-coluna`/`.rdm-card`,
  `.rdm-tabela`, `.rdm-mz` (matriz), `.rdm-pilula`, `.rdm-neutro` (selo cinza), `.rdm-marca` (bolinha da etapa).

## Para o dono decidir
- **Valor repetido na faixa e no cabeçalho da coluna.** Hoje a página mostra o valor e a quantidade de cada etapa duas
  vezes (faixa e coluna do quadro), e o protótipo manteve. Opções: (a) manter; (b) tirar a faixa e deixar o valor só no
  cabeçalho da coluna, com a variação do protocolado e do recebido ali; o medido do mês iria para a linha do título.
  Recomendo (b): a página fica 200 px mais curta e nada se perde. Sem resposta, fica como hoje (a).
