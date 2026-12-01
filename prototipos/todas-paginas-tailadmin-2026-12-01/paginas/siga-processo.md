# Histórico do processo (SIGA)

## Hoje
A mesma rota do SIGA com `?processo=<id>` (`SigaPagina.tsx`, função `Historico`). Botão "‹ SIGA" de volta à categoria
de onde se veio, título "Histórico · obra · o que é", linha com número, quantidade de movimentações, período e o
estado (encerrado com motivo, sobrestado, categoria a conferir). A "Medição proposta" com "Ligar à medição" quando o
servidor sugere. Ações: Abrir no SIGA, Ver a medição, Pedir leitura, Corrigir ou Confirmar categoria (formulário),
Desfazer vínculo, Encerrar processo (com motivo) e Reabrir. Filtro por tipo (Todas, Transferências, Recebimentos,
Juntadas, Marcações, Outras, com a quantidade) e busca por setor, pessoa ou documento. Tabela Data e hora, Evento (com
o documento), De (setor · pessoa), Para; a entrada no setor atual destacada; 15 linhas e "Ver mais". A diretoria só lê.

## Referência
`/single-transaction`, a mesma da página da medição aprovada: faixa do alto com o estado e as ações, o cartão
principal com a tabela "Order Details" e o Resumo ao lado. Considerada `/inbox-details` (a mensagem com a barra de
ações): não tem tabela nem resumo. Medidas em `referencias/ref-siga-processo-1440.txt`, imagem em
`referencias/ref-siga-processo-1440.png`.

## O protótipo
- Título com a obra e o caminho "SIGA › 12ª medição".
- Faixa: "12ª medição", selo "6 dias úteis sem movimentação", o número do processo; "Abrir no SIGA" (cheio),
  "Pedir leitura" e "Mais ações" (Corrigir categoria, Desfazer vínculo com a medição, Encerrar processo).
- Cartão "Movimentações": busca, o filtro de tipo como o "Filtrar" da Ticket List (uma escolha, com a quantidade de
  cada tipo) e a tabela, com a entrada no setor atual em azul-claro. Rodapé "Mostrando 9 de 9".
- Resumo: número, categoria, obra (`#obra`), medição (`#medicao`), contratante, setor atual, com quem, no setor há,
  protocolado em e o período das movimentações.

## Diferenças da referência
- O tipo de movimentação é um botão de filtro, não seis abas: seis abas com contador não cabem no cartão de 8
  colunas a 1440 px.
- "Ver a medição" saiu dos botões: a medição é link no Resumo.
- O Resumo repete o que a linha da lista mostra (setor, com quem, tempo); a página de hoje não tem esse bloco.
- Estados que só existem às vezes (medição proposta, encerrado, sobrestado) não aparecem no exemplo. Na construção:
  a proposta como `.aviso` acima da grade com "Ligar à medição"; encerrado e sobrestado como selo na faixa.

## Para o dono decidir
- **O Resumo ao lado é novo nesta página** (os dados são os da linha da lista). Recomendo manter: quem chega por um
  aviso não viu a linha. Sem resposta, fica.
