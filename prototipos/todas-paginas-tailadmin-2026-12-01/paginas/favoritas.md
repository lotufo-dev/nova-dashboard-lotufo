# Favoritas

## Hoje
Responde "em que etapa está cada uma e o que vence", em três vistas com endereço próprio: Lista (padrão,
`/licitacoes/favoritas`), Quadro (`/quadro`) e Calendário (`/calendario?mes=2026-12`). Arquivos:
`frontend/src/LicitacoesFavoritas.tsx`, `LicitacoesQuadro.tsx`, `LicitacoesCalendario.tsx`; abas em
`LicitacoesPecas.tsx` (`AbasDasFavoritas`); `VistaFavoritas` em `rota.tsx`.

- Lista: Licitação, Etapa (escolha com "Gravar" quando muda; a que vem do dossiê só mostra, "do dossiê"), Prazos (todos,
  com dias úteis e selo da situação), Valor, Mudanças (três e "e mais N"), Decisão "Tirar a favorita" (com
  confirmação). As encerradas ficam num grupo recolhido no fim, sem dias e sem cor.
- Quadro: uma coluna por etapa (sete, na ordem do servidor), cartões com licitação, objeto e próximo prazo; só leitura.
- Calendário: o mês em semanas de domingo a sábado, cada prazo no dia, com setas de mês e "Mês atual" quando não é o
  mês de hoje; na página estreita, a lista dos dias com prazo.
- Linha da leitura do radar nas três. Só administrador; antes do corte, sem botões. Nada depende do RM.

## Referência
Task Kanban (`/task-kanban`): a barra com as abas segmentadas no alto do cartão e as colunas por etapa com contagem,
cartões de 12 px de canto. A vista do calendário segue a Calendar (`/calendar`, medida em
`ref-favoritas-calendario-1440.txt`). A lista usa a tabela da lista de Medições do kit. Considerada: Task List (é o
par da Kanban, mas a lista de hoje não é agrupada por etapa).

## O protótipo
- Barra: abas Lista (com a contagem 8), Quadro, Calendário; à direita, "Radar lido em". A vista vai no endereço
  (`#favoritas`, `#favoritas?quadro`, `#favoritas?calendario`).
- Lista: tabela com a estrela (tirar a favorita) antes do nome, objeto, etapa (escolha ou selo "do dossiê" e os selos
  do dossiê), prazos, valor, mudanças (não vistas em negrito, vistas em cinza claro); grupo "Encerradas 2" recolhido.
- Quadro: sete colunas que descem em fileiras (4 + 3 a 1440, 3 a 1024/1280, 1 a 390), fio entre colunas, cartão com
  nome, objeto, próximo prazo e selos do dossiê; etapa vazia com "—".
- Calendário: setas de mês, "Dezembro de 2026" ao centro, dias da semana em cinza-50, células de 136 px, hoje com o
  número em círculo azul, prazo como o evento da Calendar (fundo e barra vermelhos até 5 dias úteis, âmbar até 15,
  azul-claro acima); a 390 vira a lista dos dias com prazo.

## Diferenças da referência
- "Tirar a favorita" virou a estrela antes do nome (a estrela da Inbox), com o nome no `aria-label` e a mesma
  confirmação de hoje: com a coluna Decisão, a tabela não cabia no cartão a 1280 px.
- Quadro: a referência tem três colunas lado a lado; sete etapas não cabem, então as colunas descem em fileiras
  (como hoje: "o quadro nunca rola de lado").
- Calendário sem "Add Event" e sem a escolha "Month" da referência (não existem hoje); "Mês atual" só aparece fora do
  mês de hoje, por isso não está no protótipo.
- A tabela da lista a 1024 px rola de lado dentro do cartão (como a lista de Medições).
- Peças próprias: o cartão do quadro, a coluna, o evento do calendário, a escolha de etapa (campo de 36 px).

## Para o dono decidir
- **Estrela no lugar do botão "Tirar a favorita"**. Opções: (a) a estrela, como no protótipo, a tabela cabe a 1280;
  (b) o botão de texto numa coluna, a tabela rola de lado abaixo de 1440. Recomendo (a). Sem resposta, fica (a).
