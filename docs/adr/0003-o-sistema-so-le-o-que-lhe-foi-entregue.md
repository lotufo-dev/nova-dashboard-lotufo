# O sistema só lê o que lhe foi entregue, o que ele mesmo enviou e o RM

A primeira versão vigiava caixa de e-mail, planilhas e SharePoint e pedia que a pessoa confirmasse palpites; gerou
ruído e não entrou na rotina. A regra que a substituiu dizia "não lê e-mail nem planilha", mas o produto lê de
propósito a planilha de medição que a pessoa entrega e a resposta do órgão na conversa que o próprio sistema
enviou. Decidimos pela regra que proíbe a coisa certa: o sistema lê o que a pessoa entregou a ele, o que ele mesmo
enviou e o RM; nunca vasculha caixa de entrada, pasta ou SharePoint à procura de algo.

## Consequências

- A leitura de e-mail é só a da conversa gravada no envio, com a conta de quem enviou. Emenda de 07/12/2026
  (#957, P26, decisão do dono de 05/12): o servidor lê sozinho, a cada 10 minutos, as conversas de quem tem a conta
  conectada, sem a pessoa logada, e a resposta avisa todos que operam medições. Continua sem conta de serviço, sem
  listar a caixa de entrada e sem ler conversa que o sistema não enviou. Entram também as conversas da nota e do
  espelho (P11). A conta que a Microsoft recusa fica fora da leitura até a pessoa reconectar.
- O RM é a única fonte automática, e só confirma o que a pessoa já fez.
- Da resposta do órgão na conversa enviada, só a planilha .xlsx anexada é baixada (decisão do dono em 06/12/2026,
  #954): é a planilha revisada da medição que o órgão devolve. Quando o leitor da planilha acha nela o total da
  medição, ela vira a próxima versão sozinha ("recebida na resposta do e-mail"); quando não acha, fica guardada na
  resposta e a pessoa decide se ela vira versão. O resto dos anexos continua só com o nome, e a busca não muda: a
  mesma consulta única da conversa.
- Emenda de 09/12/2026 (#996, decisão do dono): na conversa do espelho, o PDF da resposta do faturamento também é
  baixado, pela mesma consulta única e com o teto do arquivo anexado à mão. É a nota emitida em resposta ao espelho
  que o próprio sistema enviou; ela é lida e conferida com o espelho como a nota arrastada e só segue depois do
  "Validar" do passo Notas. Só se baixa para a medição com espelho gerado ou enviado ou com a nota emitida. Nas
  outras conversas, os PDFs continuam só com o nome.
