# O sistema trava só o que sai errado para fora e não se desfaz

O princípio escrito era "avisa e deixa seguir: nada bloqueia a operação", porque bloqueio empurra o trabalho para
fora do sistema. Na prática duas travas existem e são certas: certidão vencida no pacote que vai ao órgão, e o
segundo envio do mesmo e-mail. Decidimos que a trava vale só quando o erro sai da empresa e não tem volta; toda
outra situação avisa e segue, com confirmação da lista do que falta ou com justificativa escrita e auditada.

## Consequências

- Trava nova precisa passar pelo teste: o erro sai para fora e não se desfaz? Divergência entre nota e espelho,
  documento faltando e reajuste sem apostilamento não passam: seguem com confirmação ou justificativa.
- No envio da nota ao órgão (decisão do dono de 01/12/2026, issue #925), o documento faltando segue só com
  justificativa escrita: o botão de envio diz o que falta e a saída é "Enviar sem ela, com justificativa". Não é
  trava, porque a saída existe; a confirmação da lista sozinha, que valia desde a #213, deixou de bastar ali.
- A validade que a trava do pacote confere pode vir da correção da pessoa na janela do anexo (decisão do dono de
  03/12/2026, tela Documentos): "Corrigir" manda o digitado com `corrigido=1`, que passa pelas mesmas conferências da
  digitação (CNPJ no texto do PDF, datas plausíveis, natureza), grava com leitura manual e deixa na auditoria o que foi
  lido e o que foi corrigido (`certidao.correcao_manual`). Certidão positiva e CNPJ fora do cadastro continuam
  recusados: corrigir não passa por cima deles.
- A trava confere a validade digitada, não só a lida (segunda revisão da frente 0a, 04/12/2026). Com texto legível
  no PDF (lido pelo pypdf, não pelo OCR), o tipo e as datas digitados têm de bater com o PDF: o tipo é o da assinatura
  do texto ("O PDF é a CNDT, não a CND Federal") e a emissão e a validade aparecem no texto, em dd/mm/aaaa ou por
  extenso; a da falência é a calculada (30 dias úteis). Vale para a correção e para a digitação, porque a trava não
  pode depender da bandeira `corrigido`. PDF lido por OCR, ou sem texto, aceita o digitado, com a auditoria. Corrigir
  sem mudar nada grava como leitura automática, sem auditoria. Corrigir o mesmo PDF já vigente para a empresa e o tipo
  revoga a anterior na mesma transação (`certidao.marcar_estado`), porque não há tela de revogar e a vigente seria a
  de maior validade; sem `corrigido`, o mesmo PDF de novo é recusado.
- A folha do DP também vai no pacote: a rota da regularidade recusa o PDF que é uma certidão (a assinatura bate) e a
  empresa escolhida que a folha não cita quando cita outra do cadastro (nome ou CNPJ). Folha que não cita empresa
  nenhuma segue com a escolha da pessoa. A escolha que troca a empresa lida fica na auditoria
  (`regularidade.correcao_manual`, com o lido e o gravado).
- O registro do envio feito por fora com certidão vencida (04/12/2026, página da medição) segue com justificativa
  escrita, de pelo menos 10 caracteres, que vai na auditoria (`notas.envio_externo` e `protocolo.envio_confirmado`) e
  na ressalva do protocolo: o envio já aconteceu fora do sistema, então travar o registro não evita o erro, só apaga
  o rastro dele. A confirmação da lista sozinha deixou de bastar para a vencida. A trava continua no envio PELO
  sistema: lá o pacote com certidão vencida não sai.
