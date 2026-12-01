# Todas

## Hoje
Responde "existe a licitação que procuro?": a lista inteira das novas que o radar mostra hoje (`/licitacoes/todas`)
ou a das obras de grande vulto em qualquer estado (`/licitacoes/grande-vulto`), com busca, filtros e ordem no endereço.
Arquivo: `frontend/src/LicitacoesTodas.tsx`; filtros e pedido em `licitacoes.ts`; rótulos e faixas em
`backend/app/licitacoes.py`.

- Abas das vistas Todas / Grande vulto (o recorte não passa de uma para a outra).
- Linha da leitura do radar.
- Busca (órgão, edital, objeto ou município; espera parar de digitar) e nove filtros de escolha com a quantidade de cada
  opção (Tipo de obra, Modalidade, Órgão, Esfera, Valor, Distância, Situação, Decisão, Portal), Sessão de / até e Ordem
  (Padrão, Prazo, Publicação, Valor).
- Contagem ("N licitações" ou "N de M licitações" filtrando) e "Limpar os filtros".
- Tabela: Nota, Licitação, Tipo de obra, Local, Valor, Sessão, Decisão (Favorita com a etapa; Descartada com motivo e
  data e "Desfazer o descarte"; sem decisão, "Favoritar"; encerrada, "—"). É a única página que lista as descartadas.
- Só administrador; antes do corte, sem botões. Nada depende do RM.

## Referência
Products List (`/products-list`): cabeçalho do cartão com título e linha de apoio, barra com a busca à esquerda e o
Filter à direita, tabela com cabeça cinza de 12 px. É a página de consulta com busca e filtro da referência.
Considerada: Data Tables (tem "Show N entries" e ordenação por coluna, que a página de hoje não tem).

## O protótipo
- Cabeçalho: "Licitações" com a contagem embaixo (no lugar da frase de apoio da referência); à direita "Radar lido em"
  e as abas das vistas.
- Barra: busca de 320 px; "Limpar os filtros" (só filtrando), Ordem e o botão Filtrar com a contagem dos filtros
  ativos; o painel tem os nove filtros em duas colunas, cada opção com a quantidade, e as datas da sessão.
- Tabela com 23 linhas fictícias (as mesmas 23 novas da Triagem) e 5 em Grande vulto. A busca, os filtros, a ordem
  Prazo e Valor e as vistas funcionam no protótipo.

## Diferenças da referência
- Seis colunas: a Nota foi para um selo azul antes do nome (como na Triagem), e o recuo lateral das células é 16 (20 na
  primeira e na última, como a referência): com sete colunas e 20 de recuo a tabela não cabia a 1440.
- Sem caixa de marcar por linha, sem miniatura, sem "…" e sem paginação: não existem hoje.
- Ordem é um campo ao lado do Filtrar (a referência não tem ordem).
- A 1024 px a tabela rola de lado dentro do cartão (como a lista de Medições).

## Para o dono decidir
- **Paginação**. Hoje a lista mostra todas as linhas de uma vez (cerca de 1,2 mil certames nas telas, segundo o
  `docs/adr/0018`, a maior parte nas novas). A referência pagina ("Showing 1 to 7 of 20"). Opções: (a) sem paginação,
  como hoje; (b) páginas de 50 com o rodapé da referência. Recomendo (a) enquanto a busca e os filtros resolvem;
  medir depois o tamanho real da vista Todas. Sem resposta, fica (a).
