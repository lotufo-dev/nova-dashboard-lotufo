# SIGA

## Hoje
Responde "onde está cada processo e qual está parado há mais tempo" (`SigaPagina.tsx`, `siga.ts`, `siga.css`).
Faixa de quatro números (Processos acompanhados com a hora da última leitura; Sem movimentação há 10 dias úteis ou
mais; Andaram hoje; Não lidos na última rodada). Linha do robô ("Robô lendo agora…", "Pedido de atualização às…"),
o aviso "O monitor do SIGA não lê desde…" quando atrasa, os avisos críticos do robô, e os botões "Pedir leitura"
(quem pode pedir) e "Acompanhar processo" (quem edita cadastros; abre o formulário Categoria, Obra, Medição ou
Complemento, Link do SIGA). Categorias como escolha na URL (`?categoria=`) com a quantidade, a legenda de cor dos dias
e um painel por categoria (cabeçalho com "N processos" e o selo dos parados), do mais parado ao menos. Colunas:
Processo (obra · o que é, com link para a obra e a medição; "protocolado em"; "Não lido"; "categoria a conferir";
"medição a ligar"), Contratante, Setor (caixa de entrada, volume), Com quem, No setor há, Dias sem movimentação
(selo), Última movimentação, Tipo de movimentação e a seta. A linha abre o histórico (`?processo=`). Encerrados
recolhidos no fim (com "Reabrir" no encerrado à mão). A diretoria lê e não pede leitura nem edita. Nada depende do RM.

## Referência
`/support-tickets` (Ticket List), a mesma da lista de Medições aprovada: cartões de número, cartão da lista com
título, abas segmentadas e botões, e a tabela. Considerada `/inbox` (as categorias como pastas à esquerda): a tabela
de sete colunas não cabe no painel da direita (cerca de 820 px a 1440). Medidas em `referencias/ref-siga-1440.txt`,
imagem em `referencias/ref-siga-1440.png`.

## O protótipo
- Quatro cartões de número (o total em cinza, os parados em vermelho, andaram hoje em verde, não lidos em âmbar).
- O cartão "Processos": abas segmentadas das categorias com o contador, "Pedir leitura" (contornado, vira "Na fila"
  ao clicar) e "Acompanhar processo" (cheio, abre o formulário dentro do cartão, entre o alto e a tabela).
- A tabela com uma linha de grupo por categoria (nome, "6 processos", selo dos parados) e as linhas do mais parado
  ao menos. A linha inteira abre `#siga-processo`; a obra abre `#obra` e a medição `#medicao`.
- Um processo com "Não lido" e o texto do robô; um sobrestado (texto comum, sem selo); um sem obra (o nome ocupa
  Processo e Contratante).
- "Encerrados 4" recolhido no fim, com a situação, o motivo e "Reabrir" no encerrado à mão.

## Diferenças da referência
- Sete colunas em vez de nove: "Com quem" foi para baixo do setor e o tipo para baixo da data da última
  movimentação. Com nove, a tabela rolava de lado a 1440 px.
- O painel por categoria virou linha de grupo dentro de uma tabela só: as colunas ficam alinhadas de uma categoria
  para a outra, como a #840 pedia.
- Selo dos dias: verde "andou hoje", azul-claro abaixo de 5 dias úteis, âmbar de 5 a 9, vermelho de 10 em diante.

## Para o dono decidir
- **A legenda de cor dos dias saiu.** O número do cartão já diz "10+ dias úteis" e o selo traz os dias escritos.
  Recomendo sem legenda; sem resposta, fica sem.
- **"Com quem" e "Tipo de movimentação" deixaram de ser colunas** e viraram a segunda linha de Setor e de Última
  movimentação. Alternativa: manter as nove colunas e aceitar a rolagem lateral a 1440 px. Recomendo as sete.
