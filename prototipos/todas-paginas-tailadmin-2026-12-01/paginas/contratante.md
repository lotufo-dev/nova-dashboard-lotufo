# Contratante

## Hoje

O segundo nível de Obras (`/obras/contratante/<chave>`): "como está este contratante". Arquivos:
`ContratantePagina.tsx`, `ContratanteAbas.tsx`, `abasDoContratante.ts`, `contratante.css` (e as peças de
`ObrasPecas.tsx`). Título com o nome, "cota da Lotufo" e "N obras em andamento"; uma faixa de abas com a quantidade de
linhas de cada uma e, à direita, o link para os Avisos filtrados pelo contratante.

- Obras (padrão): números do contratante (contratado com a participação na carteira, medido com %, medido no mês com a
  variação, a receber, prazo de pagamento, andamento N de M), as etiquetas do que pede atenção (com as do andamento) e
  a tabela Obra (fim da execução), Executado, Andamento (com ritmo e necessário abreviados), Medido no mês, A receber,
  Situação (o farol com o motivo; "Devagar" quando não há aviso e a obra está devagar). Rodapé "Mostrando" e "Ver todas".
- Medições: a fila da competência em trabalho, as concluídas no mês e as obras sem medição no mês.
- A receber: os números e a tabela nota a nota da página Em aberto (Medição, Nota, Protocolo, Parada há, Em aberto);
  sem o total liberado, só a trava. Depende do RM.
- Processos no SIGA: os processos vivos das obras dele (só para quem tem `ver_siga`), com o aviso dos processos sem obra.

A diretoria vê igual, com "Abrir" no lugar de "Continuar" na aba Medições.

## Referência

`/profile` (`referencias/ref-contratante-1440.txt`, `ref-contratante-profile-1440.png`): a página de um "alguém" com o
cartão de identidade (título, linha de apoio com o risco, botão à direita) e os pares rótulo/valor em colunas, que é o
que o alto do contratante é. As abas são as de linha do kit (aprovadas na página da medição) com o contador, e as
tabelas, a `.fila` do kit, como na lista de Obras (`/crm`). Considerada: `/crm` inteiro (mas seria a mesma cara da
lista, e o contratante é um detalhe).

## O protótipo

- Título "SINFRA" e o caminho Obras › SINFRA (Obras leva a `#obras`).
- Cartão Resumo: "4 obras em andamento | cota da Lotufo", botão "Avisos" (vai a `#avisos`), seis pares em três
  colunas e as etiquetas (1 em atenção, 2 devagar).
- Cartão das seções: abas Obras 4, Medições 4, A receber 4, Processos no SIGA 3, com setas do teclado; cada aba com o
  conteúdo principal dela. Obras com "Ver todas" funcionando (traz a encerrada). Medições com a barra de passos, o
  selo e "Continuar"/"Abrir" (do kit) e o bloco "Concluídas no mês". A receber com os números e a tabela nota a nota.
  SIGA com a linha dos processos sem obra e a tabela.
- As obras levam a `#obra`, as medições a `#medicao`.
- `#contratante?aba=medicoes` abre uma aba pelo endereço (para a captura).

## Diferenças da referência

- O cartão de identidade não tem foto: no lugar do nome e da foto vai o título "Resumo" com a linha de apoio (o nome já
  está no título da página).
- Os pares em três colunas (a referência usa quatro): seis números ficam em 3 + 3, não em 4 + 2.
- A tabela de Medições da aba é a da lista de Medições, resumida (Obra, Medição, Passo, Pedido, Aprovado, Situação,
  Ação); a fila de hoje agrupa por quem tem de agir e mostra o tempo parado e a diferença aprovado × pedido. A aba
  SIGA é uma tabela só, sem o painel por categoria da tela SIGA. As duas são o bloco principal; o desenho completo
  vem quando as telas Medições e SIGA estiverem fechadas.
- "Sem medição em outubro" não aparece porque, no exemplo, toda obra tem medição no mês (hoje o bloco também some vazio).

## Para o dono decidir

Nada.
