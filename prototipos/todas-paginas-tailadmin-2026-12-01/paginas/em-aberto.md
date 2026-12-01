# Em aberto

## Hoje
O em aberto do Fechamento nota a nota: o que está protocolado e ainda não entrou, e há quanto tempo. Rota
`/a-receber`, dados de `GET /api/a-receber`; o total é o em aberto do Fechamento e o subtotal de cada contratante é o
dele na aba "Por contratante". A tela não soma nem lê prazo. Arquivos: `AReceber.tsx`, `aReceber.css`
(`EmAbertoAParte.tsx` é a linha "fora do total" da Início e de Obras, não desta página). Depende da baixa no RM: esta
é a página que confere isso, então os valores do RM ficam aqui.

- Escolha de contratante (Todos e cada um, com a quantidade; `?contratante=<chave>`).
- Números: o total "Em aberto", o de cada ano (quando há mais de um) e, quando há, "N além do prazo do órgão".
- Tabela por contratante: cabeçalho de grupo com o nome (abre e fecha; sem filtro os grupos nascem recolhidos),
  quantas em aberto, o prazo de pagamento do órgão (ou "sem previsão de pagamento"), as além do prazo e o subtotal.
  Linhas pela data do protocolo, a mais antiga primeiro: Medição (obra, medição, competência), Nota (número; selos
  "paga em parte", "repasse sem baixa", "sem nota ligada"), Protocolo (ou "nota emitida em"), Parada há (selo do tempo
  parado com o prazo do órgão; no repasse, "órgão pagou em"), Em aberto (valor).
- À parte, fora do total: "Nota sem medição ligada" (obra, nota, emissão, valor, subtotal; selo "ligada a medição
  ainda não enviada"), o aviso de possível cobrança em dobro quando há medição sem nota e nota sem medição, e "Em
  aberto de competências anteriores a 2025".
- Com o total a receber não liberado, só a frase da trava.
- Nenhuma ação: hoje a página só lê.

## Referência
`/invoices` (Invoices): o cartão "Overview" com quatro células de número separadas por fio e a lista de faturas com as
abas segmentadas no cabeçalho e o menu de três pontos em cada linha. É a mesma pergunta (o que está faturado e não
pago). Medidas em `referencias/ref-em-aberto-1440.txt`; foto em `referencias/ref-em-aberto-1440.png`.

## O protótipo
- Título "Em aberto" com o caminho Financeiro › Em aberto.
- "Totais": quatro células, Em aberto, De 2026, De 2025 e Além do prazo do órgão ("5 medições", em vermelho quando
  há). A escolha de contratante recalcula as células.
- "Por contratante", com a base embaixo do título ("Cota da Lotufo, pelo valor bruto da nota") e a escolha de
  contratante nas abas segmentadas com contagem, como "All Invoices / Unpaid / Draft" da referência.
- A lista comum (`.lista`/`.fila`) com o cabeçalho de grupo cinza. Com "Todos", os grupos nascem recolhidos e o
  protótipo mostra SINFRA aberto, como depois de um clique. O valor em aberto fica em âmbar, como hoje.
- Menu de três pontos em cada linha: "Abrir a medição" e "Registrar recebimento à mão" (proposta, abaixo), que abre a
  janela com Data do recebimento e Motivo (pelo menos 10 caracteres; os erros aparecem junto do campo).
- "Fora do total" num cartão: o aviso, a tabela pequena (`.mini`) com subtotal e a linha das competências anteriores.
- 390 px: células em uma coluna, a tabela rola dentro do cartão (é página de operação; o Fechamento é a de leitura).

## Diferenças da referência
- Valores das células em 28/500 (referência 32/500): o total em reais com centavos não cabe em 222 px.
- A referência tem um botão primário no cartão "Overview" ("Create an Invoice"); aqui não há ação equivalente, e o
  cabeçalho fica só com o título.
- Sem busca, filtro e exportar no cabeçalho da lista: a página de hoje não os tem.
- Sem caixa de marcar na primeira coluna: não há ação em lote.
- Peças da página (prefixo `#pg-em-aberto`): `.arc-celulas` (células de número da "Overview"), `.arc-grupo` (cabeçalho
  de grupo), `.arc-pontos` com `.arc-menu__lista` (o `.menu-acoes__lista` do kit, posto na linha), `.arc-janela`
  (janela de formulário; o kit não tem).

## Para o dono decidir
- **Onde mora o "Registrar recebimento".** No redesenho da página da medição o passo Pagamento saiu, e o
  recebimento à mão (só administrador, quando o RM falha; data e motivo vão para a auditoria) ficou sem lugar. Esta
  página é a lista exata das medições que esperam o dinheiro, então o protótipo mostra a ação no menu de cada linha.
  Opções: (a) aqui, no menu da linha; (b) na página da medição, em "Mais ações", com o passo Pagamento fora;
  (c) nos dois. Recomendo (a) com (b): quem confere o RM está nesta página, e quem abre a medição também acha a ação.
  Sem resposta, o recebimento à mão continua só onde está hoje (no passo Pagamento do código atual).
