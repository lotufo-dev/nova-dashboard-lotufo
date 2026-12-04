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
