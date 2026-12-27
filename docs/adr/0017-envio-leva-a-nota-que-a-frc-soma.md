# Na obra de consórcio, o envio ao órgão leva a nota que a FRC soma

Quando uma consorciada emite uma nota no lugar de outra que já estava anexada à medição, a dashboard resolvia só
metade do caso. A FRC já tinha a regra: para cada saída do espelho vigente vale o último PDF anexado da mesma
empresa e município, e o que sobra aparece à parte. O envio ao órgão não tinha regra nenhuma: mandava todos os PDFs
de nota da medição. A nota antiga ia no pacote, nos anexos soltos do e-mail e na lista de números da carta, ao lado
de uma FRC que não a somava (#873, achado em 19/11/2026 pela revisão da ronda).

Decidimos que o envio usa a regra da FRC. Na obra de consórcio com espelho vigente que espera notas, vai ao órgão
o PDF de nota que a FRC soma. Fica fora o PDF que o sistema sabe que não é nota da FRC:

- a nota substituída: o PDF lido que sobra, de empresa e município cuja nota esperada já é atendida por outro PDF
  (o último anexado). Vale mesmo com outra nota ainda em falta;
- com todas as notas esperadas atendidas, tudo o que sobra: o PDF lido que não atende nenhuma e o que a leitura não
  entendeu (rascunho, leiaute desconhecido).

Enquanto falta nota esperada, o PDF que sobra sem ser substituído (CNPJ que o cadastro não liga à empresa,
município lido diferente do espelho) e o não lido podem ser a nota que falta, e continuam indo. A segunda revisão
da PR mostrou que tirar toda sobra nesse momento faria o e-mail sair com uma nota a menos do que saía antes.

A nota que fica fora não é apagada nem marcada: continua em `medicao_documentos`, com a auditoria do anexo, e a
tela da FRC continua mostrando que ela não corresponde a nenhuma nota esperada.

A regra mora em `frc.fora_do_envio`, e `protocolo._docs_nota` é a única lista de onde saem o PDF único, os anexos
soltos, os números da carta, o corpo do e-mail e o passo de envio da tela.

Onde as notas vão dentro do PDF único, o pacote montado passa a guardar os PDFs de nota que levou
(`protocolos.montado_notas`, migração 096), como já guardava a FRC assinada. Na obra de consórcio, se a lista que
vai ao órgão muda depois da montagem, o envio e o anexo do assinado ficam bloqueados até montar de novo; a lista é
conferida de novo depois da reserva do envio, antes do e-mail. Sem isso, o pacote montado antes da troca saía com a
nota antiga quando a FRC assinada ainda não estava anexada, e a tela listava as notas de agora para um PDF que
tinha as de antes.

## Opções consideradas

- **Um ato "nota substituída" na tela**, com motivo e auditoria, que marcaria o documento e o tiraria da FRC, do
  envio e da contagem. Rejeitado como regra do envio por três motivos. Quem opera teria de lembrar de mais um
  clique, e o esquecimento é justamente o caso em que a nota antiga sai para fora, que não se desfaz. Seriam duas
  fontes para a mesma pergunta (a marca e a regra da FRC), e elas poderiam discordar: documento marcado que a FRC
  ainda soma, ou o contrário. E pediria uma marca no documento e tela nova para dizer o que o sistema já sabe pela
  ordem dos anexos.
- **Estender a regra à obra própria**, tratando o último PDF da própria empresa por município como o vigente.
  Rejeitado: na obra própria quem diz que a nota vale é o vínculo (`docs/adr/0005`) e o RM, não a ordem dos anexos.
  A nota da própria empresa trocada sai da conta pelo cancelamento no RM ou pela operação `desconsiderar_nf` da
  correção de cadastro, que já aceita `substituida_por`.

## Consequências

- **O envio e a FRC não discordam mais quando a FRC está completa.** O que a FRC assinada lista é o que vai.
- **Não há ato a fazer nem dado a corrigir.** Medição que já tinha nota sobrando passa a mandar só a vigente assim
  que o código novo entra.
- **O pacote montado guarda as notas que levou, mas só a obra de consórcio bloqueia por elas.** Na obra própria o
  pacote continua valendo como foi montado: lá todo PDF de nota anexado vai, não há como tirar um anexado por
  engano, e o bloqueio só teria saída levando-o junto. A nota anexada depois de montar numa obra própria continua
  fora do pacote sem aviso, como antes; fica no `docs/backlog.md`.
- **O pacote montado antes da migração 096 não diz o que levou.** Ele só pede para montar de novo quando alguma
  nota da medição já não vai ao órgão, que é o caso em que pode ter a nota antiga dentro. Os demais seguem valendo.
- **"Vale o último anexado" não tem volta pela tela.** Anexar por engano uma nota da mesma empresa e município
  depois da certa faz a errada valer, e arrastar de novo o PDF certo não muda a ordem (o mesmo arquivo não entra
  duas vezes). Isso já era assim na FRC; agora vale também para o envio. Fica no `docs/backlog.md`.
- **A obra própria continua mandando todos os PDFs de nota anexados**, inclusive o de nota cancelada ou
  desconsiderada. É outro defeito, com outra fonte de verdade, e está no `docs/backlog.md`. Exceção de 26/12/2026: a
  nota de outra empresa que chegou pela resposta do faturamento (a do subempreiteiro, para controle) não vai, inclusive
  a que já estava guardada na medição. A que a pessoa anexou à mão continua indo.
- **A nota que a própria impressão mostra cancelada não vai** (26/12/2026), nem ela nem as outras vias da mesma nota, em
  obra própria ou de consórcio, mesmo que a impressão tenha caído em outra medição (aí, com o mesmo valor: cada
  prefeitura numera as suas, e o número volta noutra nota): a nota da consorciada não está no RM, e a impressão é a
  única fonte. Na obra própria ela segue ligada até o RM registrar o cancelamento, e o envio diz
  que falta a nova. O passo Notas diz o mesmo: ela não se valida nem fecha o passo, e a vez é do faturamento. Só a do portal
  nacional diz a situação. Nas outras, a via que chega depois da FRC não derruba a assinada (é a mesma nota). Se a nota que vai
  chegou em mais de uma via, antes ou depois da FRC, a confirmação do envio pede para conferir se ela não foi cancelada;
  gerar a FRC de novo, ou com o número da assinada, não tira o aviso.
- **Duas saídas da mesma empresa no mesmo município não são distinguidas.** O `checklist` da FRC casa por
  município antes do valor; com duas saídas assim, a troca de uma nota pode deixar de fora a nota válida da outra.
  O cadastro de exemplo não tem esse caso; fica no `docs/backlog.md`.
- **A tela do envio não diz qual PDF ficou de fora.** Isso aparece só no quadro da FRC, no passo da nota.

## Emendas de 25/12/2026

Com elas, deixam de valer as consequências acima que dizem que a obra própria manda todos os PDFs de nota anexados, que
nela não há como tirar um anexado por engano e que só a obra de consórcio bloqueia o pacote montado.

- **A nota desligada da medição sai do envio e da FRC.** O vínculo desfeito à mão (`desligar_nf` da correção de
  cadastro) diz que a nota é de outra medição, então o PDF dela deixa de ir ao órgão com esta, na obra própria e na de
  consórcio (`notas.documentos_desligados`). O PDF continua na medição, como histórico, e volta ao envio se o vínculo
  for refeito. A correção diz, no ensaio e na gravação, qual PDF saiu do envio.
- **O PDF de nota cancelada, desconsiderada ou excluída no RM não vai ao órgão, salvo se o lançamento foi refeito.**
  Cancelar o lançamento não é cancelar a nota (`docs/adr/0015`): com lançamento ativo da mesma empresa, número e
  valor (o do lançamento antigo ou o lido do PDF; a data e a série podem ter sido o erro corrigido), a nota é a mesma.
  Lançada em dobro, ela segue por um dos lançamentos. O número é o que o PDF mostra: o do lançamento pode ter sido
  corrigido depois de ele pegar o PDF da nota vizinha. O vínculo pelo documento (`docs/adr/0005`) segue com o PDF: na
  mesma sincronização, os dois passam ao lançamento novo, com a conferência e o "Validar"
  (`notas.passar_pdf_ao_lancamento_novo`). Por isso a nota de outra medição, solta por engano, continua travando o
  envio, e só a correção de cadastro a desliga. O PDF só vale com o lançamento novo ligado à mesma medição. Não passam o
  vínculo desfeito à mão, o que já está em outra medição (lá a tela pede o arquivo) nem, onde nada travaria uma nota a
  mais (medição sem espelho ou já protocolada), o que não tem mais lugar porque outra nota cobre a medição.
  A nota partilhada tem um PDF em cada medição e sai do envio de todas; lançada de novo, volta quando a correção de
  cadastro a religa.
- **O PDF da nota que saiu de novo com outro número não vai junto com o da nova.** Quando o faturamento só troca o número
  no lançamento, o antigo some do RM sem cancelamento. Na obra própria com espelho, o PDF cujo número não é o de nenhuma
  nota ativa sai do envio assim que cada nota esperada tem o seu PDF. Faltando nota ou PDF ele segue, porque pode ser o
  que falta (`notas._de_numero_antigo`).
- **O PDF de nota sem número, nem lido nem digitado, não vai ao órgão, e o envio diz qual ficou de fora.** O passo
  "Envio da nota" e a janela de confirmação listam o arquivo pelo nome (`protocolo.notas_sem_leitura`), e o e-mail só
  sai com a confirmação. Digitados o número, a data e o valor no passo Notas, ele vai; no consórcio isso só vale para a
  nota da própria empresa, e a de outra consorciada precisa do PDF que o sistema lê. O PDF que a FRC completa dispensa
  continua fora sem aviso.
- **A nota ligada à medição cujo PDF não vai é dita no envio.** Com o PDF de uma nota no e-mail e o de outra faltando, o
  passo e a janela dizem o número da que falta (`protocolo.notas_sem_o_pdf`), e o e-mail só sai com a confirmação. Na
  obra de consórcio vale só para a nota da própria empresa; a que a FRC trocou por outra continua fora sem aviso.
- **A nota que entra depois de montar pede montar de novo em qualquer obra.** Onde a nota vai dentro da carta assinada, a
  tela listava a nota digitada, anexada ou refeita no RM depois da montagem, e o PDF saía sem ela. O envio e o anexo do
  assinado agora esperam montar de novo (`protocolo.notas_do_pacote_mudaram`), como já era no consórcio. Na obra própria
  outra impressão de uma nota que já está na carta não exige nova assinatura. A nota da própria empresa anexada por engano
  sai pela correção de cadastro. A de empresa fora do contrato não tem vínculo a desfazer: sai em "Tirar das notas", no
  passo Notas (`notas.tirar_documento_de_fora`, com o Desfazer das outras remoções), ou solta em "Anexar o que o órgão
  mandou". Tirada a que entrou depois de montar, o pacote volta a valer como estava. Enquanto ninguém a tira, ela vai ao
  órgão, como antes, e o motivo da trava diz qual é o PDF. Dispensar a nova montagem por causa dela foi rejeitado: a tela
  a listaria sem ela estar na carta.
  A que a resposta do faturamento guardou na obra própria não vai (exceção acima) e não aparece para ser tirada.
