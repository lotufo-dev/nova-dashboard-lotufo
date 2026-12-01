# A obra aparece como "número curto · tipo + nome", em campo próprio

As telas mostravam a obra pelo `nome_curto` do cadastro ("MT-388", "Leblon", "Granito"). Quem não conhece a
carteira de cor não sabe, por esse nome, que obra é nem que contrato é; e o número do instrumento inteiro
("082/2025/00/00-SINFRA") é comprido demais para uma coluna.

Em 30/11/2026 o dono decidiu, olhando um protótipo de tela: **toda obra aparece como "número do contrato curto ·
tipo + nome"**, por exemplo "082/2025 · Rodovia MT-388", com o número em cinza e o tipo e o nome em destaque. Ele
viu e descartou o nome tirado do objeto do contrato e o nome sem o número.

O `nome_curto` não podia ser trocado para isso: ele é chave. O arquivo do contrato (`contratos/<slug>.yaml`) e a
planilha de medições (`medicoes/<slug>.csv`) são achados por ele, o nome gravado do processo do SIGA o leva, e ele
está em carta, e-mail e nome de arquivo já enviados. Por isso o nome da tela mora em lugar próprio:

- No cadastro, o contrato ganha `numero_curto` ("082/2025") e `nome_exibicao` ("Rodovia MT-388"), as duas chaves
  juntas ou nenhuma (migração 101). O número é escrito, não derivado: o instrumento de um órgão é
  "082/2025/00/00-SINFRA" e o de outro é "CRO.ENG.508.2025".
- No servidor, um ponto único (`app/nome_obra.py`) devolve o nome. A resposta da API leva `obra`, o nome inteiro,
  e `obra_numero`, a parte dele que a tela põe em cinza; a tela não monta o nome nem adivinha o número pelo texto
  (peça `NomeObra`).
- O contrato sem as duas chaves aparece como antes: `nome_curto`, senão o número do instrumento.

## O que não muda

- **O que sai para fora continua com o `nome_curto`**: carta, corpo e assunto de e-mail, espelho, QDOP exportado e
  nome de arquivo. A decisão foi sobre a tela; o texto que vai ao órgão não muda por ela, e a barra do número não
  cabe em nome de arquivo. Mudar o que sai é outra decisão, com exemplo na mão.
- O nome gravado do processo do SIGA, que o robô recebe e por onde a obra é achada, continua com o `nome_curto`.
- O arquivo que é cópia de uma tela segue a tela: o CSV do Resumo das medições leva o nome novo na coluna da obra.
  O relatório dos comandos de cadastro e de correção, que só a sessão lê, também.
- A busca do topo acha pela forma de antes (`nome_curto`), pelo número do contrato, inteiro ou sem o ano, e pelo nome
  novo. Os filtros de lista (Obras, janela "Iniciar", SIGA, Notas a enviar) também acham pelo `nome_curto`, que a
  resposta leva ao lado do nome.

## Consequência nas listas

As listas que estavam na ordem do `nome_curto` passam à ordem do nome inteiro, que começa pelo número do contrato.
Ordenar pelo nome em destaque e mostrar o número na frente deixaria a primeira coluna fora de ordem aos olhos.
