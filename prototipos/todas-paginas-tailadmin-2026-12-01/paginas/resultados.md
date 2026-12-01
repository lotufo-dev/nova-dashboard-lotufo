# Resultados

## Hoje
Responde "como fomos nas que participamos?". O quadro é do radar (ele lê os dossiês, que a produção não tem) e a
dashboard guarda o último. Arquivo: `frontend/src/LicitacoesResultados.tsx`; formatos em `licitacoes.ts`.

- Linha da leitura do radar; "Quadro da leitura de dd/mm às hh:mm" só quando o quadro é de uma leitura anterior.
- Funil (rótulos e números do radar) em faixa de números.
- Por tipo de obra e Por modalidade, lado a lado: Participadas, Vencidas, Taxa.
- Perdas: Licitação, Motivo, Data.
- Descontos: Licitação (selo "Vencida" na que vencemos), Desconto da empresa, Desconto do vencedor.
- Sem quadro: "O radar ainda não mandou resultados." Só administrador; nada depende do RM.

## Referência
Basic Tables (`/basic-tables`): cartões com título de 16 px, corpo com fio em cima e a tabela numa caixa com fio e canto
12. A página é feita de quatro tabelas pequenas, e essa é a forma da referência para isso. O funil usa os cartões de
número do kit. Considerada: Data Tables (busca e paginação que estas tabelas pequenas não pedem).

## O protótipo
- Quatro cartões de número do funil (Favoritadas, Analisadas, Participadas, Vencidas; o último com ícone verde).
- Por tipo de obra e Por modalidade lado a lado a partir de 1280 px; números alinhados à direita, taxa em tinta forte.
- Perdas e Descontos em largura inteira; "Vencida" em selo verde.

## Diferenças da referência
- Números alinhados à direita (a referência não tem coluna numérica para comparar).
- Sem avatar e sem selo de situação por linha, exceto "Vencida".
- A linha "Quadro da leitura de…" não aparece porque o quadro do protótipo é da última leitura; quando aparecer, é texto
  de 12 px no alto, como o "Radar lido em" das outras páginas.

## Para o dono decidir
