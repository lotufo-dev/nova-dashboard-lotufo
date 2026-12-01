# Triagem

## Hoje
Responde "o que pede decisão agora" e é a página padrão da área Licitações (`/licitacoes`). Arquivo:
`frontend/src/LicitacoesTriagem.tsx` (peças em `LicitacoesPecas.tsx`, tipos em `licitacoes.ts`).

- Faixa de números: Recomendadas a decidir, Favoritas (o número é link para as Favoritas), Novas (com "+N desde dd/mm"),
  Fontes com problema (só quando há).
- Novas por órgão: os órgãos que o dono acompanha, com a contagem.
- Linha da leitura do radar ("Última leitura do radar: 01/12 às 07:40"); leitura atrasada vira aviso no lugar.
- Bloco "Favoritas que pedem atenção": Licitação (órgão · edital com link do edital, objeto), Etapa (selos), Próximo
  prazo (data, dias úteis no selo da situação), Mudança (as não vistas), Decisão "Marcar como vista(s)".
- Bloco "Recomendadas a decidir": Nota, Licitação (com o motivo da recomendação), Tipo de obra, Local (cidade e km),
  Valor, Sessão, Decisão (Favoritar, Analisar o edital, Descartar). Descartar abre a janela do motivo; Analisar o
  edital devolve o comando para a sessão de análise, numa janela.
- Só o administrador vê a área (`ver_licitacoes`). Antes do corte (`docs/adr/0018`) as decisões são espelho do radar e
  a página não tem botão. Nada depende do RM.

## Referência
Task List (`/task-list`): grupos com título e contagem, um cartão por item com o nome à esquerda e os metadados e a
ação à direita. É a forma de uma fila que se esvazia decidindo item a item. Os números do alto são os cartões de
número do kit (os da Ticket List, já aprovados na lista de Medições). Consideradas: Inbox (decidir item a item, mas
sem lugar para valor, prazo e local) e Data Tables (sete colunas, mas a fila não é consulta).

## O protótipo
- Título e caminho; quatro cartões de número (Fontes com problema só aparece porque há uma).
- Um cartão com a barra do alto: "Novas por órgão" em pílulas com a contagem e, à direita, "Radar lido em".
- Grupo "Favoritas que pedem atenção": cada favorita com a estrela, o nome (link do edital, em outra aba), o objeto,
  as etapas em selo cinza, o próximo prazo (selo vermelho até 5 dias úteis, âmbar até 15) e as mudanças; "Marcar como
  vista(s)" só na que tem mudança não vista; a de mudança já vista fica em cinza claro.
- Grupo "Recomendadas a decidir": nota em selo azul antes do nome, objeto, motivo (12 px), tipo de obra em selo azul,
  local com a distância, valor, sessão com os dias úteis; Favoritar (botão cheio) e, no menu "…", Analisar o edital e
  Descartar.

## Diferenças da referência
- O item tem três linhas (nome e ação; objeto e motivo; metadados) em vez de uma: o nome da licitação, o objeto e os
  cinco dados não cabem numa linha de 1.010 px. Medidas do item iguais às da referência (canto 12, recuo 20, sombra
  sm, 16 entre itens, 32 entre grupos, título do grupo 16/24/500 com contagem em pílula cinza).
- Na barra do alto, no lugar das abas de filtro da referência, as pílulas de "Novas por órgão" (mesmo cinza e altura
  38 das abas).
- O botão Favoritar tem a estrela; o "…" é o da referência (28 px, cinza).
- Peças próprias (no CSS da página): o item da fila (`.tri-item`), a pílula do órgão, o selo de nota e o selo de
  etapa/tipo em pílula (os "Dev" e "Marketing" da referência).
- As janelas de Descartar (motivo) e Analisar o edital (comando para copiar) não foram desenhadas: continuam as de hoje
  até o redesenho das janelas.

## Para o dono decidir
- **Analisar o edital e Descartar no menu "…"** em vez de dois botões na linha. Hoje são três botões lado a lado; na
  forma de item não cabem com os metadados. Opções: (a) menu "…", como no protótipo, Favoritar fica à vista;
  (b) os três botões à vista, empurrando os metadados para baixo em toda largura. Recomendo (a): Favoritar é a decisão
  mais comum e as outras duas abrem janela de qualquer forma. Sem resposta, fica (a).
- **Valor comparável entre linhas**: na tabela de hoje o valor fica numa coluna; no item ele fica na linha dos
  metadados, sem alinhamento vertical. As recomendadas já vêm na ordem da nota, por isso recomendo aceitar. Sem
  resposta, fica como está no protótipo.
