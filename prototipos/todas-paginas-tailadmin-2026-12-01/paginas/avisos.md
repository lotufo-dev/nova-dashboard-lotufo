# Avisos

## Hoje
Responde "o que vence quando, e onde já venceu" (`AvisosPagina.tsx`, `avisos.ts`, `Alertas.tsx`, `avisosPagina.css`).
No alto, quatro contagens pelo prazo: Vencidos (com "em N obras e N empresas"), Esta semana, Este mês e Próximos 90
dias. Embaixo, abas por assunto com a quantidade (Tudo, Prazos, Reajustes, Garantias, Certidões, Medições, SIGA,
Outros; o assunto sem aviso não vira aba) e a legenda de cor. Dois blocos lado a lado: a Agenda (Esta semana, Este
mês, Próximos 90 dias, uma linha por aviso com o selo dos dias, a obra ou empresa, o fato e o assunto) e os Vencidos
por obra (tabela: obra ou empresa com os assuntos, quantos avisos e o mais antigo; a linha abre os avisos dela). Cada
aviso é um link para onde se resolve (obra, medição, empresa em Documentos, processo do SIGA). Filtros na URL:
`?familia=`, `?obra=` e `?c=` (contratante), com a faixa "nome do recorte · Todos os avisos". Todos os perfis veem o
mesmo recorte do servidor; não há botão de escrita. Nada depende do RM.

## Referência
`/task-list` (Task List): cartão único com abas segmentadas e contador no alto, grupos com título e contador, e cada
tarefa num cartão de linha com etiqueta e data com ícone de calendário. É a forma de "lista agrupada por prazo".
Consideradas: `/inbox` (lista corrida sem grupos; o painel de pastas à esquerda roubaria largura) e `/notifications`
(é a página de toasts, não de lista). Medidas em `referencias/ref-avisos-1440.txt`, imagem em
`referencias/ref-avisos-1440.png`.

## O protótipo
- Os quatro números nos cartões de número da lista de Medições (ícone vermelho no Vencidos, âmbar nas duas faixas
  de até 30 dias, cinza nos 90 dias). O Vencidos leva "em 3 obras e 1 empresa".
- O quadro da Task List: abas segmentadas por assunto com o contador (azul na escolhida, branco nas outras).
- Os grupos, nesta ordem: Vencidos por obra, Esta semana, Este mês, Próximos 90 dias. Título 16/24 com o contador na
  cor do prazo.
- Aviso a vencer: cartão de linha com o selo dos dias ("hoje", "em 2 dias"; âmbar até 30 dias, cinza depois), a obra
  (número em cinza) com o fato embaixo, a etiqueta do assunto e a data. O cartão inteiro é o link (`#obra`,
  `#medicao`, `#empresa`, `#empresa?aba=garantia`, `#siga-processo`).
- Vencido por obra: o cartão da obra com o selo do mais antigo, os assuntos embaixo e "3 avisos"; abre dentro do
  mesmo cartão os avisos dela (a 1ª obra vem aberta).

## Diferenças da referência
- O texto do aviso tem duas linhas (obra e fato): o cartão tem 74 px, não 70; recuo vertical de 16 em vez de 20.
- Entre cartões, 12 px. A referência soma 28 (vão de 12 mais margem de 16): com dezenas de vencidos na produção, a
  lista ficaria longa demais.
- Sem a alça de arrastar, a caixa de marcar, o avatar e o menu "…" da tarefa; no lugar do menu, a seta do link.
- Sem os botões "Filter & Sort" e "Add New Task": a página de hoje não tem filtro além do assunto nem cria aviso.

## Para o dono decidir
- **Os dois blocos viraram uma lista só.** Hoje a Agenda e os Vencidos ficam lado a lado; no protótipo, um quadro
  único em ordem de tempo, com os vencidos primeiro. Recomendo a lista única (é a forma da referência e lê de cima para
  baixo por urgência). Sem resposta, fica a lista única.
- **A legenda de cor saiu.** O selo já diz o tempo em palavras ("há 41 dias", "em 5 dias") e a cor segue a mesma
  regra do Início. Recomendo sem legenda. Sem resposta, fica sem.
- **O recorte por obra ou contratante** (`?obra=`, `?c=`) não aparece no protótipo; na construção, ele entra como
  uma linha acima do quadro com o nome e "Todos os avisos". Não muda nada do que existe hoje.
