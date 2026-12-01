# Fontes

## Hoje
Responde "o radar leu tudo hoje?". Arquivo: `frontend/src/LicitacoesFontes.tsx`; situação da fonte em
`backend/app/licitacoes.py` (`_situacao_da_fonte`: problema é crítico, aguardando é "vence em breve", o resto é lida).

- Linha da leitura do radar.
- Situação das fontes (contagem): Fonte, Situação (Lida, Aguardando, Com problema), Lidos, Hora, Observação.
- Alertas do dia (contagem de alertas): por regra do radar, as licitações que ela pegou (Licitação, Valor, Sessão).
- Conferência (contagem de pares): Motivo, Um registro, Outro registro, Decisão ("É o mesmo", "É outro"); grupo
  recolhido "Respondidos" com a resposta, quem e quando, e "Refazer".
- A lista de fontes e o liga/desliga ficam no radar (`docs/adr/0018`: nenhuma fonte desligada). Só administrador;
  antes do corte, sem botões. Nada depende do RM.

## Referência
API Keys (`/api-keys`): cartão com título de 18 px e fio cinza-100 embaixo, tabela de linhas com nome, situação em
selo e datas. É uma lista de "conexões" com estado, como as fontes. Considerada: Integrations (`/integrations`), que
foi descartada porque cada cartão é um liga/desliga, e a dashboard não liga nem desliga fonte.

## O protótipo
- Três cartões na forma da API Keys: Situação das fontes (18 fontes, uma com problema e uma aguardando), Alertas do dia
  (duas regras com faixa cinza-50 de grupo e a contagem) e Conferência (dois pares com os dois lados lado a lado,
  valor e sessão de cada um, e as duas respostas empilhadas; "Respondidos 1" recolhido com "Refazer").
- "Radar lido em" à direita do primeiro título.

## Diferenças da referência
- Sem botão de adicionar, sem chave com "Copy", sem liga/desliga e sem lixeira: não existem hoje.
- Faixa de grupo nos alertas (a referência não agrupa).
- Peças próprias: a faixa de grupo, o lado do par e o grupo recolhido "Respondidos".

## Para o dono decidir
