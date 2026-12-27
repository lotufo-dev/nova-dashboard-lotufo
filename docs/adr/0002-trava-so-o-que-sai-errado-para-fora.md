# O sistema trava só o que sai errado para fora e não se desfaz

O princípio escrito era "avisa e deixa seguir: nada bloqueia a operação", porque bloqueio empurra o trabalho para
fora do sistema. Na prática duas travas existem e são certas: certidão vencida no pacote que vai ao órgão, e o
segundo envio do mesmo e-mail. Decidimos que a trava vale só quando o erro sai da empresa e não tem volta; toda
outra situação avisa e segue, com confirmação da lista do que falta ou com justificativa escrita e auditada.

## Consequências

- Trava nova precisa passar pelo teste: o erro sai para fora e não se desfaz? Divergência entre nota e espelho,
  documento faltando e reajuste sem apostilamento não passam: seguem com confirmação ou justificativa.
- (Substituído pela emenda de 07/12/2026, abaixo.) No envio da nota ao órgão (decisão do dono de 01/12/2026, issue
  #925), o documento faltando segue só com justificativa escrita: o botão de envio diz o que falta e a saída é "Enviar sem ela, com justificativa". Não é
  trava, porque a saída existe; a confirmação da lista sozinha, que valia desde a #213, deixou de bastar ali.
- A validade que a trava do pacote confere pode vir da correção da pessoa na janela do anexo (decisão do dono de
  03/12/2026, tela Documentos): "Corrigir" manda o digitado com `corrigido=1`, que passa pelas mesmas conferências da
  digitação (CNPJ no texto do PDF, datas plausíveis, natureza), grava com leitura manual e deixa na auditoria o que foi
  lido e o que foi corrigido (`certidao.correcao_manual`). Certidão positiva e CNPJ fora do cadastro continuam
  recusados: corrigir não passa por cima deles.
- A trava confere a validade digitada, não só a lida (segunda revisão da frente 0a, 04/12/2026). Com texto legível
  no PDF (lido pelo pypdf, não pelo OCR), o tipo digitado tem de ser o da assinatura do texto ("O PDF é a CNDT, não a
  CND Federal"), na correção e na digitação, porque a trava não pode depender da bandeira `corrigido`. A data só
  precisa aparecer no texto quando o leitor a leu e a pessoa a trocou; a procura normaliza o texto (espaço em volta de
  `/ . -`, ponto e hífen como separador, "º" ou "o" depois do dia, ano com dois dígitos, por extenso). Data que o leitor
  não achou (o extrator quebrou "21/12/ 2026", formato que o regex não conhece) entra como digitada, com o rastro em
  `certidao.registrar` (`leitura=manual`), como no OCR, senão a certidão legítima ficaria sem saída. A validade da falência é a calculada (30 dias úteis). PDF
  lido por OCR, ou sem texto, aceita o digitado, com a auditoria. Com texto legível, o tipo que o leitor leu errado se
  conserta no regex do leitor, não na tela.
- Corrigir sem mudar nada grava como leitura automática, sem auditoria. Corrigir revoga, na mesma transação e antes da
  conferência de repetida (`certidao.marcar_estado`), a linha vigente do mesmo PDF na mesma empresa e tipo (a natureza, a
  data ou o número trocados) ou, sem ela, as de qualquer empresa e tipo (o PDF sem texto digitado no tipo ou na empresa
  errada; a ficha diz de onde ele saiu). O PDF que traz duas certidões tem uma corrigida sem perder a outra.
  Quando a digitada já está gravada igual e o PDF também vale em outro lugar (o "Salvar nas duas" clicado por engano), a
  recusa diz onde e Corrigir o tira de lá, sem mexer na que está certa.
  Isso porque não há tela de revogar e a vigente seria
  a de maior validade; os ids revogados vão no lido da auditoria. A correção que não muda nada na linha vigente
  continua repetida (409); o digitado igual ao lido só é "sem mudança" quando não há linha vigente do mesmo PDF
  diferente dele (voltar ao lido depois de uma correção errada revoga e audita). Sem `corrigido`, o mesmo PDF de novo é recusado e a janela oferece Corrigir, também na ficha
  digitada. Vale também quando o PDF está salvo em outra empresa ou outro tipo (a foto digitada na empresa errada
  continuaria valendo lá e iria no pacote dela): a recusa diz onde ele está, e a pessoa usa Corrigir, que o tira de lá,
  ou "Salvar nas duas" (`nas_duas=1`), quando o PDF traz mesmo as duas certidões. A mesma certidão (empresa,
  tipo, emissão e validade) já digitada com outro arquivo entra por "Trocar o PDF" (`trocar_pdf=1`): a recusa diz o nome
  do arquivo salvo, e a de antes é revogada na mesma transação, com a auditoria. A que o sistema leu do próprio PDF não
  se troca (o arquivo dela é o certo, e trocá-lo prenderia a carta já assinada que a leva): é repetida, e Corrigir só tira
  o PDF anexado de onde ele estava por engano. A exceção é o arquivo que sumiu da pasta de dados: o mesmo PDF volta para a
  certidão já salva, com os dados dela, e outro PDF dela entra por "Trocar o PDF". Quando a certidão entra, ou é repetida, e a que vale continua sendo outra
  (validade maior ou emissão mais nova), a ficha diz qual é; se essa outra foi digitada, pode ser o PDF errado com a data trocada, e
  "Trocar o PDF" revoga só ela, e a já salva fica como está. A anexada que já venceu, com a outra ainda válida, não oferece
  a troca: a outra é a renovação. A regra de valer a de maior validade não muda.
- A folha do DP também vai no pacote: a rota da regularidade recusa o PDF que é uma certidão (a assinatura bate e não há o cabeçalho da folha com a
  competência: a folha cita a prefeitura nas retenções) e a
  empresa escolhida que a folha não cita quando cita outra do cadastro (nome ou CNPJ). Folha que não cita empresa
  nenhuma segue com a escolha da pessoa. A escolha que troca a empresa lida fica na auditoria
  (`regularidade.correcao_manual`, com o lido e o gravado).
- (Substituído pela emenda de 07/12/2026, abaixo.) O registro do envio feito por fora com certidão vencida
  (04/12/2026, página da medição) segue com justificativa escrita, de pelo menos 10 caracteres, que vai na auditoria (`notas.envio_externo` e `protocolo.envio_confirmado`) e
  na ressalva do protocolo: o envio já aconteceu fora do sistema, então travar o registro não evita o erro, só apaga
  o rastro dele. A confirmação da lista sozinha deixou de bastar para a vencida. A trava continua no envio PELO
  sistema: lá o pacote com certidão vencida não sai.

## Emenda de 07/12/2026: a certidão vencida deixa de travar, e nenhum envio pede motivo

Decisão do dono na abertura da medição (P19, issue mãe #950, issue #956). A certidão vencida deixou de ser trava no
envio da nota pelo sistema: o pacote e o ZIP levam a certidão escolhida mesmo vencida, e o envio sai com ela. A regra
geral passa a ser que **nenhum envio pede motivo**: ao clicar em enviar, a janela de confirmação lista o que vai, o que
falta, o que vai vencido (em alerta) e a carta sem assinatura detectada; "Confirmar" envia, e o histórico grava
sozinho o que faltou e o que foi vencido.

Por quê: quem opera é quem sabe se o órgão aceita a certidão vencida naquela semana (renovação a caminho, órgão que
confere na liquidação e não no protocolo). A trava empurrava o envio para fora do sistema, onde o registro por fora
já passava com justificativa, e a justificativa escrita virava texto de cerimônia, sem informação que a lista
confirmada não tivesse. O erro que sai para fora e não se desfaz continua sendo o segundo envio do mesmo e-mail.

- **Escolha das certidões do envio** (P19): antes de montar o e-mail, o passo de envio mostra as certidões oferecidas
  (as exigidas do contrato e as outras anexadas das empresas do envio), cada uma com a emissão e a validade. Vêm
  marcadas as exigidas que existem; a pessoa desmarca qualquer uma, sem motivo, e marca outra disponível. A escolha
  fica no protocolo (`certidoes_selecao`, migração 115), guardada como o que a pessoa mudou do padrão: a exigida
  anexada depois entra marcada. Vale no pacote, no ZIP solto, na prévia e no envio. A exigida desmarcada, ou sem
  certidão nenhuma, entra no que falta. Sem a vigente, vai a vencida de validade mais recente. A escolha mudada depois
  da montagem pede montar de novo (o pacote guarda o que levou, `montado_certidoes`, e a escolha mostra isso); a
  certidão renovada depois da montagem pede montar de novo sem travar (no pacote montado antes da migração 115, que
  não guardou o que levou, o retrato se refaz pelo cadastro e a escolha se compara com ele; a revogação se data pela
  hora da auditoria ou, sem ela, pela data local, e a do mesmo dia da montagem só avisa; a exigida anexada depois tem
  aviso próprio e entra na confirmação como a que não vai, sem travar, e desmarcá-la libera); a revogada depois da montagem, nos dois
  pacotes, fica "revogada: monte de novo" e pede montar de novo, sem caixa se não há outra no lugar e com a de hoje se
  há (o PDF trocado, ou tirado da empresa errada; a correção que mantém o mesmo PDF não trava nem
  conta como renovação, porque a carta está certa: vale a data corrigida, e a que já venceu entra na lista do que vai
  vencido); a marcada que o pacote não leva pede
  montar de novo ou desmarcá-la; a mudada depois da prévia faz o envio recusar,
  como os anexos (#100), para a pessoa conferir de novo. A marcada sem o PDF na pasta de dados abre a prévia e trava
  o envio, com o nome dela, até anexar de novo ou desmarcar.
- A auditoria do envio grava a escolha (`protocolo.certidoes`), o que faltou e o que foi vencido
  (`protocolo.envio_confirmado`, com `vencidas`) e as certidões que foram, com a validade (`protocolo.enviar`).
- O registro do envio feito por fora também deixa de pedir justificativa pela certidão vencida: passa com a
  confirmação da lista, e a auditoria (`notas.envio_externo`) grava quais iam vencidas.
- Continuam pedindo o texto escrito o reajuste sem apostilamento que cubra a competência (#278) e a nota divergente do
  espelho (#562): ali o texto é o motivo de uma diferença de valor, não a confirmação de uma lista. O protocolo manual
  da medição pelo checklist (reprotocolo) segue com a justificativa que tinha.
- Continuam valendo a trava do segundo envio do mesmo e-mail e o resto desta decisão sobre a correção da certidão
  (a validade conferida, o tipo pela assinatura do texto, a revogação das linhas do mesmo PDF).

## Emenda de 16/12/2026: a planilha e carta ao órgão sem motivo, e o Para e o Cc do último envio

Sobras da #950 (P28 e P37), issue #993.

- **Planilha e carta ao órgão sem motivo** (P28). O envio da planilha e carta pelo sistema com pendência (peça que o
  órgão exige faltando, carta sem assinatura detectada) deixa de pedir a justificativa de 10
  caracteres. Ao clicar em enviar com pendência, a janela de confirmação lista o que vai e o que falta; "Confirmar e
  enviar" manda o e-mail. O servidor confere que a lista confirmada (`pendencias_previa`) é a de agora, e a lista
  diferente recusa como os anexos mudados (a tela abre a prévia de novo). A auditoria (`medicao.planilha_envio`) grava
  a lista; a coluna `justificativa` fica, sem ser exigida. Os quatro envios ficam iguais: medição ao órgão,
  complemento, espelho ao faturamento e nota ao órgão. Anexos que somam mais de 25 MB não saem: o e-mail não os leva.
  A Nova medição e a revisão avisam ao anexar, sem impedir o registro, e no envio o botão fica desligado, com a saída
  (a planilha mais leve, ou o envio por fora registrado).
- **Para e Cc do último envio** (P37). A prévia do envio parte do Para e do Cc do último e-mail que o sistema mandou
  do mesmo contrato e da mesma etapa: a planilha e carta (a primeira versão, a revisão ou o complemento, de qualquer
  medição do contrato) e cada etapa do protocolo (`protocolos.etapa`: a nota, o protocolo único, a medição assinada
  da SINFRA). Sem envio anterior pelo sistema, a sugestão do cadastro, como antes. O que a pessoa troca na prévia
  vale para o próximo envio. O envio registrado por fora não conta: dele não se sabe o Para.
- **O cadastro que mudou depois do último envio** (decidido na construção). A troca de fiscal se decide pelo que foi
  enviado, não pela data `desde` (a da portaria costuma ser anterior ao cadastro): o fiscal vigente que nunca esteve
  num envio desta etapa do contrato entra no Para, e os outros e-mails de fiscal do contrato saem do Para e do Cc.
  Vale o mesmo para o vigente que já foi num envio, se no último o cadastro dizia outro (o titular que volta depois do
  substituto, o erro corrigido): quem o deixou de fora foi o sistema. Se o vigente é o mesmo do último envio, a prévia
  segue o último envio, e o fiscal que a pessoa tirou continua fora. O fiscal que saiu do arquivo do contrato (posto na
  obra errada, e-mail trocado por engano) sai do Para e do Cc mesmo que o último envio o tenha levado, e o vigente volta ao lugar;
  o endereço que o cadastro sugere por outro motivo fica. Os outros endereços do cadastro (protocolo do órgão, cópias,
  extras do contrato) que nunca estiveram num envio desta etapa do contrato entram na lista, no lugar que o cadastro
  dá a eles (a cópia nova da obra no Cc). O cadastro não guarda a data de cada endereço, e disso vêm dois limites
  aceitos: o endereço do cadastro que a pessoa tira desde o primeiro envio volta a cada prévia, como antes; e o que
  saiu do cadastro (fora o fiscal) segue no e-mail até a pessoa tirá-lo uma vez na prévia. Por
  quê: a troca de fiscal e a cópia nova da obra não podem se perder atrás de um envio antigo, e o erro de mandar a
  quem saiu da obra é pior que o de repetir um endereço.
- **O "A/C" da carta segue a mesma ideia** (decidido na construção, 26/12/2026). O que a pessoa escreve no "A/C" vale para
  as próximas cartas do contrato até o cadastro mudar o fiscal ou o texto da obra; aí vale o do cadastro. A carta já
  montada com o "A/C" de antes é apontada no passo e na janela de envio, sem travar. Na obra com o "A/C" escrito no
  texto, a troca feita só na lista de fiscais não muda a carta: se ele, ou o que a pessoa escreveu, cita quem deixou de
  ser o fiscal, o passo e a janela pedem para conferir.

## Emenda de 23/12/2026: o apostilamento que não diz o mês final vale até o próximo reajuste

O envio da nota de reajuste pedia justificativa em toda obra da MT-PAR, com o apostilamento assinado e cadastrado: o
termo da MT-PAR diz o percentual e o início, e não o mês final, e o envio só aceitava termo com início e fim. O dono
decidiu:

- O apostilamento sem mês final cobre do início dos efeitos até o mês anterior ao próximo aniversário da data-base, no
  envio da nota e no registro do envio feito por fora. A aba Reajuste, os avisos e a diretoria já liam assim o termo
  sem meses, sem olhar o início dos efeitos.
- O termo que também não diz o início dos efeitos cobre desde o aniversário do ano dele.
- A justificativa continua pedida quando nenhum apostilamento cobre a competência: sem termo no ciclo, mês antes do
  início dos efeitos, mês fora do período que o termo diz ou data-base da medição incerta.
