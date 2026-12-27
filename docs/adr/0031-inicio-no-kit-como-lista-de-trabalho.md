# Início no kit como lista de trabalho, montada das leituras das outras telas

Em 03/12/2026 o dono aprovou o protótipo da Início no kit (`prototipos/inicio/final-kit`, treze decisões em
`DECISOES-DO-DONO.md`). A Início da identidade TA (`docs/adr/0019`) era um painel de gráficos: medido e protocolado,
o medido por contratante, o arco das obras protocoladas, 12 meses e os vencimentos. O protótipo a troca por uma lista
de trabalho: três números no alto, "Ações pendentes", "Aguardando terceiros" e "Vencimentos".

Decidimos cinco coisas.

1. **A página lê as rotas das telas de origem, sem rota própria nova.** Os números e os vencimentos continuam de
   `GET /api/inicio/painel`; as medições (com a Lotufo, com o órgão, com o faturamento e as não iniciadas do mês) de
   `GET /api/medicoes/lista`, a Fila de Medições; os avisos de `GET /api/inicio`, com `quem_age`; os processos do SIGA
   sem medição de `GET /api/siga/a-conferir`, só para quem tem `ver_siga` e opera. Cada número fica com uma definição
   só (`.claude/rules/paineis.md`), e a falha de uma leitura mostra a falha no bloco dela sem derrubar os outros.
   Desde 08/12/2026 (issue #947) os vencimentos vêm com os avisos, em `GET /api/inicio?vencimentos=1`: os dois leem
   a fila de avisos, que é a parte cara da página, e o servidor a lia duas vezes por abertura. O painel ficou só com
   os números, que pintam primeiro.
2. **Nenhuma conta de dinheiro mudou.** O Medido abre o Fechamento do mês; o Protocolado e as obras protocoladas
   abrem o Mês das medições, onde aparece o mesmo número (`resumo_medicoes._protocolado_ate`, na mesma altura). A
   troca do Protocolado para `fechamento.protocolado_das_competencias` mexe no número e na referência da variação e
   fica para uma mudança própria, com a segunda revisão (`docs/backlog.md`).
   Desde 26/12/2026 o Protocolado também abre o Fechamento do mês, como no protótipo aprovado, e a fileira diz "Valores
   na participação da Lotufo". O Mês não mostra o mesmo número: é no valor integral (`docs/adr/0024`), e nele a medição
   recebida sai do Protocolado. O Fechamento soma também a nota emitida da obra sem o passo "Envio da nota"
   (`docs/adr/0006`), que o número da Início ainda deixa de fora: o cartão diz quanto é (`sem_envio_centavos`). As
   obras protocoladas continuam abrindo o Mês, e o cartão diz que as recebidas contam.
   O Medido sai "parcial", sem a variação, enquanto faltar o valor de alguma medição prevista para o mês (decisão do
   dono de 18/12/2026): comparar a soma pela metade com o mês anterior inteiro acusava uma queda que não houve. A regra é
   uma só para a Início e a lista de Obras (`fechamento.MedicaoDoMes`). Ficam de fora, por não terem o que medir no mês, a
   obra sem fluxo de medição, a que teve baixa, a paralisada do primeiro ao último dia dele, a em encerramento, a suspensa,
   a encerrada ou rescindida e a que só começa depois. A medição do mês já lançada, sem baixa e por enviar conta mesmo
   nessas obras; na encerrada ou rescindida, só com a planilha ou carta registrada.
3. **Cada ato leva à página onde ele se faz, já no passo.** As janelas do protótipo dentro da Início (registrar envio
   externo com Desfazer, anexar o PDF da nota, emitir certidão, registrar a resposta do pedido de prorrogação) não
   foram feitas aqui: o botão abre a medição no passo, a obra ou Documentos, onde o mesmo ato já existe. A diretoria lê
   "Próximo: <ato>" no lugar do botão, como na Fila de Medições.
4. **As partes saem das regras que já existem.** "Medições" é a linha da Fila com a Lotufo que já começou e não está
   no passo da planilha. "Planilhas e cartas" são as linhas da competência em trabalho não iniciadas ou no passo da
   planilha, com "X de Y obras enviaram" sobre as obras ativas (decisão 2); a revisão por enviar fica em "Medições",
   porque a obra já enviou. "Do faturamento" é a linha com o ato
   `anexar_nota`, que a Fila acende depois de 7 dias úteis sem nota (decisão 5). "Pedidos sem resposta" e "Outros
   processos sem movimentação" são os avisos com `quem_age = orgao` (decisão 8). "A conferir" junta os processos sem
   medição e os avisos da Lotufo que não têm lugar próprio na página. Desde 26/12/2026 o "X de Y obras enviaram" é o
   mesmo da faixa do Mês (`medicoes_mes.obras_que_enviaram`, em `planilhas` na resposta da Fila), e não o total das
   obras menos as linhas que faltam: a conta antiga dava por enviada a obra em encerramento e a que não tem o passo.
   A obra com a medição registrada que não tem o passo da planilha aparece ao lado, pelo passo da vez dela, o mesmo da
   Fila: "N esperam o boletim" (só a MT-PAR, por regra da família), "N com espelho por gerar" (Saúde e prefeituras). A
   que só começa depois da competência não entra na conta, nas linhas nem no total de obras do alto
   (`medicoes_mes.por_comecar`).
5. **Os Vencimentos ganham três abas** (Próximos 30 dias, Vencidos, 31 a 90 dias) e os filtros Assunto e
   Contratante, guardados no endereço (`?aba=`, `?assunto=`, `?contratante=`). O botão de cada linha diz o ato do
   grupo (Solicitar prorrogação, Enviar pleito, Anexar, Anexar apólice) e vai ao destino do aviso.
   Desde 27/12/2026 a tabela sai das datas, e não só dos avisos: do vencido até noventa dias à frente (`docs/adr/0008`)
   entram o fim da execução e o da vigência das obras com prazo a cobrar, cada certidão exigida e a garantia. A garantia
   vencida fica fora de propósito: é pendência de cadastro, na Administração. Antes, a
   aba "Próximos 30 dias" só mostrava a certidão a 7 ou 15 dias do fim, e a execução sumia da tabela ao vencer ou quando
   a prorrogação era pedida. Agora a data continua, a linha diz "Prorrogação pedida em …, sem resposta" (decisão 09 do
   dono, de 18/12/2026) e o botão vira "Abrir". A régua dos avisos não mudou, e a execução vencida sem pedido segue
   também em "A conferir", à vista de quem age. A contagem do Assunto é a soma das três abas. A aba mostra doze linhas
   antes de "Ver todas"; o prazo da obra aparece sempre, mesmo além da décima segunda, para as certidões do mês não o
   esconderem.

## Consequências

- A folha `ta-inicio.css` saiu. Os gráficos da Início (`GraficosTa.tsx`) perdem o único leitor e saem na limpeza
  final. O painel ainda manda `por_contratante`, `etapas` e `meses`, que a tela não lê; saem quando nenhuma outra tela os
  pedir.
- A Início abre quatro pedidos em vez de um. Cada um já existia e é lido pela tela de origem.
- As janelas do protótipo que não foram feitas ficam registradas no `docs/backlog.md`.
