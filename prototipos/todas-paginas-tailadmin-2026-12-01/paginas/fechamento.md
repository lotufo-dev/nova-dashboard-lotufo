# Fechamento

## Hoje
O que foi medido, aprovado, protocolado e recebido em cada mês de competência de 2025 e 2026, na cota da Lotufo, e o
total em aberto. Tudo vem pronto de `GET /api/fechamento`; a tela não soma. Arquivos: `Fechamento.tsx`,
`fechamento.css`. Perfis que veem Financeiro; só leitura.

- Abas no endereço: "Mês a mês" (`/fechamento`), "2026 × 2025" (`/fechamento/comparacao`) e "Por contratante"
  (`/fechamento/contratantes`). O ano vai em `?ano=`; `?mes=2026-10` abre o mês por obra e rola até ele.
- "Cota da Lotufo", a escolha do ano e uma frase com a base ("protocolado e recebido pelo valor bruto da nota; cada
  número no mês de competência da medição").
- Cinco números do ano: Medido, Aprovado, Protocolado, Recebido e Em aberto, este com o link "nota a nota" para a
  página Em aberto.
- Avisos, só quando existem: o total a receber ainda não liberado (trava), aprovado com nota sem vínculo
  (cobertura), nota da empresa ao consórcio diferente da cota, par execução/reajuste contando por notas diferentes.
- Mês a mês: tabela Mês × as cinco colunas (marca da etapa no cabeçalho); o medido com a variação contra o mesmo mês
  do ano anterior; o aprovado com a diferença contra o pedido; o em aberto no tom âmbar. O mês abre as obras e a obra
  abre as medições (com as notas e o selo de cada uma). Linha de total do ano.
- 2026 × 2025: escolha do número (medido, aprovado, protocolado, recebido) e a tabela Mês × 2025 × 2026, com a
  variação no medido, "Até <mês>" e "Ano".
- Por contratante: as cinco colunas por contratante, com a participação no medido do ano ("48,2% do total"); o nome
  leva à página do contratante. Total do ano.
- No celular, a tabela fica com o medido e o recebido, e o mês abreviado.
- Recebido e em aberto dependem da baixa no RM.

## Referência
`/finance` (Finance): o grupo de cartões de número (fundo cinza de 6 px, cartões brancos de canto 12, ícone de 36 px
no tom da cor a 10%) e o gráfico "Cashflow Overview" (barras por mês com a legenda de bolinhas). Considerada
`/sales` (gráficos demais para uma página que hoje é tabela) e `/invoices` (ficou para Em aberto).
Medidas em `referencias/ref-fechamento-1440.txt`; foto em `referencias/ref-fechamento-1440.png`.

## O protótipo
- Título "Fechamento" com o caminho Financeiro › Fechamento.
- Abas segmentadas à esquerda e a escolha do ano (segmentada) à direita; o ano some na aba dos dois anos.
- "Totais de 2026" com a base numa linha só, embaixo ("Cota da Lotufo, pelo mês de competência da medição"), e os
  cinco cartões. O cartão Em aberto leva "Nota a nota" para `#em-aberto`.
- O aviso de cobertura (o kit `.aviso`), como exemplo do estado que existe.
- Mês a mês: a lista comum (`.lista`/`.fila`), outubro aberto por obra e a primeira obra aberta na medição, como quem
  chega pelo `?mes=2026-10`. Selo de seta verde/vermelho na variação; diferença do pedido em cinza dentro da
  tolerância e vermelha acima dela, com a dica em reais. Total do ano no rodapé cinza.
- 2026 × 2025: o gráfico de barras agrupadas (2025 azul claro, 2026 azul da marca), seguido da tabela de hoje. O número
  escolhido troca gráfico e tabela.
- Por contratante: a mesma tabela por contratante, com "% do total" sob o medido.
- 390 px: cartões em uma coluna; a tabela só com Medido e Recebido e o mês abreviado (como hoje), sem rolar de lado.

## Diferenças da referência
- Valor dos cartões em 20/500 (referência 30/500) e recuo de 16 (referência 24): totais do ano passam de
  R$ 100 milhões, com centavos, e são cinco cartões numa linha (a referência tem dois por linha).
- Os cinco cartões ficam numa linha só a partir de 1400 px; abaixo, três e dois por linha.
- O gráfico é de barras lado a lado, não empilhadas: os dois anos não se somam. Barras de 16 px (referência 21) para
  caber o par; canto 4, grade #f3f4f6 e eixo em 12 px, como na referência. Escrito em SVG próprio, redesenhado na
  largura do cartão.
- As tabelas usam a lista comum, com os valores à direita para comparar entre linhas (a lista de Medições e a
  referência alinham à esquerda).
- A frase de hoje sobre a base ("protocolado e recebido pelo valor bruto da nota; cada número no mês de competência
  da medição, não no mês do pagamento") é frase de apoio pela regra do texto na tela: ficou só a base, uma vez, sob
  o título dos totais.
- Peças da página (prefixo `#pg-fechamento`): `.fch-numeros` (grupo de cartões de número), `.fch-grafico`,
  `.fch-var` (variação sob o valor), `.fch-marca` (bolinha da etapa no cabeçalho), `.fch-abre` (abrir mês e obra).

## Para o dono decidir
- **Gráfico na aba dos dois anos.** Hoje a aba "2026 × 2025" é só a tabela; o protótipo põe acima dela o gráfico de
  barras do mesmo número (nada novo: os mesmos valores, desenhados). Opções: (a) gráfico e tabela; (b) só a tabela,
  como hoje. Recomendo (a): a comparação mês a mês salta aos olhos no gráfico, e a tabela continua para o valor exato.
  Sem resposta, fica (a) no protótipo e se decide na issue da tela.
