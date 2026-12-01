# Obras

## Hoje

Responde "como está a carteira e cada contratante": tudo na cota da Lotufo, de `/api/contratos` e `/api/diretoria`.
Arquivos: `Contratos.tsx` (a página e a vista Todas as obras), `ObrasContratantes.tsx`, `ObrasAndamento.tsx`,
`ObrasCarteira.tsx` (QDOP e reajustes), `ObrasPecas.tsx` (faixa de números, executado, medido no mês, etiquetas, situação),
`listaObras.ts`, `carteira.ts`, `obras.css`. Quatro vistas, cada uma com endereço:

- Por contratante (`/obras`, a entrada): números da carteira (contratado, medido com %, medido no mês com a variação
  contra o mês anterior, a receber, andamento "N de M obras devagar" e "sem leitura") e um bloco por contratante, do
  maior contratado para o menor: contratado com a participação na carteira, executado, medido no mês, a receber,
  prazo de pagamento e as etiquetas do que pede atenção (paralisadas, execução vencida, avisos críticos; sem as do
  andamento, decisão do dono de 18/11/2026). O bloco leva à página do contratante.
- Todas as obras (`/obras/todas`): totais (contratado, medido, saldo, a receber, medido no ano), reajustes esperando
  apostilamento (recolhido, com a quantidade e o total), busca, e a tabela agrupada por contratante com subtotal:
  Obra (fim da execução e situação com o motivo, só quando não está em dia), Valor vigente, Medido, Saldo a executar,
  Executado, Andamento, A receber. Rodapé "Mostrando N de M obras" e "Ver todas" (com as encerradas).
- Andamento (`/obras/andamento`): as obras com prazo a cumprir, da que mede a menor parte do necessário para a maior,
  e depois as fora da régua com o motivo: Obra, Do necessário, Andamento, Ritmo mensal, Necessário por mês, Fim da execução.
- QDOP (`/obras/qdop`): filtro pelo farol com contagem, Exportar (.xlsx), tabela no leiaute oficial com total e até
  2 motivos por obra, e no rodapé os links "terminam em 90 dias / 6 meses" e "avisos da diretoria".

A receber depende do RM (baixas) e só aparece com o total liberado. A diretoria vê a página igual (não há botão de
ação; o Exportar do QDOP é de todos).

## Referência

`/crm` (`referencias/ref-obras-1440.txt`, `ref-obras-crm-1440.png`). A lista é um painel de números com tabelas, e o
CRM tem as duas coisas: a linha de números do cartão "Statistics" (valor com o selo da variação e o rótulo embaixo),
que comporta cinco valores em reais numa linha (os três cartões de número do alto do CRM não comportam: "R$ 405.636.176,40"
em 24 px não cabe em cinco cartões), a barra de progresso do "Estimated Revenue" para o executado e a "Recent Orders"
(título, busca e tabela) para as tabelas. Os blocos por contratante usam os pares rótulo/valor do "Personal Information"
de `/profile`. Consideradas: `/products-list` (só tabela, sem lugar para os números e os blocos), `/logistics`
(cartões de número com ícone, os mesmos da lista de Medições; com valores em reais longos cabem três por linha) e
`/data-tables` (só tabela).

## O protótipo

- Título "Obras" com "cota da Lotufo" ao lado, e as quatro vistas como abas segmentadas à direita (o "Monthly /
  Quarterly / Annually" do CRM, na peça `.abas` do kit). No celular as vistas ficam em duas linhas.
- Cartão de números: muda com a vista, como hoje (carteira em Por contratante e Andamento; totais da lista em Todas as
  obras; some no QDOP, que tem total na tabela).
- Por contratante: um cartão por contratante, empilhados (o "tudo uma lista, um em cima do outro" do dono). Nome com
  a quantidade de obras, etiquetas à direita ("Em dia" quando não há), e cinco pares. O cartão inteiro é o link.
- Todas as obras: reajustes recolhidos acima (abre a tabela pequena com Total), a tabela `.lista/.fila` do kit com a
  linha do contratante em cinza-claro e o subtotal, busca funcionando e "Ver todas / Só em andamento" no rodapé.
- Andamento e QDOP: as tabelas de hoje; o filtro do farol funciona e refaz a contagem e o total.
- A barra do andamento vai até 130% do necessário, com o risco no necessário, na cor da leitura (Devagar vermelho,
  Atenção âmbar, Adiantada verde); fora da régua, o motivo escrito.
- Dá para abrir uma vista pelo endereço: `#obras?vista=todas` (para a captura).

## Diferenças da referência

- Tabelas: o recuo lateral das células é 12 px (a referência usa 24 px, o kit 16 px), menos a primeira e a última
  (24 px). Com 24 px as sete colunas de Todas as obras não cabem nos 1102 px do conteúdo a 1440 px; com 12 px cabem
  sem rolar. As barras dentro das tabelas encolhem (executado 64 px, andamento 100 px; fora da tabela, 100 e 120 px).
- As abas segmentadas são as do kit (40 px, aprovadas na lista de Medições), não as de 32 px do cartão Statistics.
- O selo da variação traz a seta e "sobre set" ao lado, em cinza (hoje a peça `Variacao` escreve o mês de comparação).
- Peças novas, no CSS da página: faixa de números (`.nums`), barra do executado (`.exec`), barra do andamento
  (`.and`), situação com motivo (`.situ`), linha de grupo da tabela (`tr.grp`), rodapé da lista (`.rodape`), cartão
  recolhido dos reajustes (`.reajustes`) e selo neutro (`.selo.neutro`, que o kit não tem). Contratante e obra repetem
  `.nums`, `.exec` e `.and` nas folhas delas; se o dono aprovar, viram peças comuns.

## Para o dono decidir

- A marca colorida da etapa "em aberto" que hoje acompanha o rótulo "A receber" (`MarcaEtapa`) ficou fora: o valor já
  vai na cor âmbar. Recomendação: deixar fora. Sem resposta, fica fora no protótipo.
