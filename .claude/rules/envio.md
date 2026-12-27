---
paths:
  - "backend/app/correio.py"
  - "backend/app/api_correio.py"
  - "backend/app/graph.py"
  - "backend/app/envio_reserva.py"
  - "backend/app/api_envios.py"
  - "backend/app/notas_envio.py"
  - "backend/app/api_notas_envio.py"
  - "backend/app/protocolo.py"
  - "backend/app/destinatarios.py"
  - "backend/app/oficios.py"
  - "backend/app/pleitos.py"
  - "backend/app/api_pleitos.py"
  - "backend/app/carta.py"
  - "backend/app/cobranca_certidoes.py"
  - "backend/app/respostas_orgao.py"
  - "backend/app/resposta_pedido.py"
  - "frontend/src/destinatarios.ts"
  - "frontend/src/emailAoOrgao.ts"
  - "frontend/src/EmailEnvio.tsx"
  - "frontend/src/emailSugerido.ts"
  - "frontend/src/ComporEmail.tsx"
  - "frontend/src/EnviarNota.tsx"
  - "frontend/src/EnvioNotaTa.tsx"
  - "frontend/src/RespostaAoPedido.tsx"
  - "frontend/src/LiberarEnvio.tsx"
  - "frontend/src/AvisoEnvioRetido.tsx"
  - "frontend/src/NotasAEnviar.tsx"
  - "frontend/src/FluxoOficio.tsx"
  - "frontend/src/CorrigirOficio.tsx"
---

# Envio e leitura de e-mail

- **Quem envia.** O e-mail que é ato de uma pessoa (ao faturamento, ao órgão) sai da conta Microsoft de quem
  clicou, com a assinatura gravada dela. O e-mail automático (cobrança de certidões, cópia do dono, alerta de
  segurança) sai da conta configurada para ele. Conta de serviço não existe.
- **Envio único, registrado antes de sair.** A reserva atômica vem antes da chamada ao Graph. Reserva presa não expira:
  com o e-mail que não saiu, sai por liberação com justificativa, auditada, depois de conferir os Enviados de quem
  iniciou o envio. Com o e-mail achado nos Enviados, `envio_reserva.saida` diz a saída, uma só para a mensagem, a leitura
  e a rota: o registro do envio por fora, onde ele existe, que encerra a reserva e não se desfaz
  (`envio_reserva.encerrar_por_fora`); no complemento, na resposta ao pedido, na cópia de segurança e no reenvio do
  espelho, que não têm esse registro, e na versão da planilha/carta que já tem revisão registrada (o registro por fora é o
  da versão que a tela mostra, e o da revisão espera a retida de antes se resolver), "O e-mail consta nos Enviados: encerrar"
  (`envio.encerrar` na auditoria), que conta o que o e-mail levou como enviado. O e-mail que ainda está saindo recusa todas, e
  a recusa diz até que hora esperar.
  O e-mail já registrado em `envios` cuja marca final falhou não se libera nem se registra por fora: o mesmo pedido de
  liberação conclui o registro (`envio.concluir` na auditoria), com o que o envio guardou. Por isso quem envia passa a
  `reserva` e a `marca` a `correio.enviar_e_registrar`, e a marca final mora no `marcar_enviado` do módulo, o mesmo
  para o envio que dá certo e para a conclusão (`envio_reserva._MARCAR`).
  O envio retido aparece sozinho na tela do documento (no pedido do órgão, no cartão da resposta), a partir da leitura
  (`envio_reserva.leitura`), com "Concluir
  registro" ou "Liberar o envio"; depois do erro que pode tê-lo deixado (`podeTerFicadoRetido`), a tela se lê de novo.
  O que a pessoa escreveu fica: a releitura que falha avisa em cima do que já está na tela, sem trocá-lo pela falha.
  A mensagem que manda não repetir nasce na parte visível, perto do Enviar (`useNaVista`), e na janela da planilha, da
  revisão e do complemento o envio retido se resolve dali, sem fechar o e-mail.
  Sem a resposta do envio, quem diz se o e-mail saiu é o servidor: a tela pergunta até saber (`mandarEmail`, `useDuvidaDoEmail`),
  mostra o aviso do envio retido quando é o caso, e para quando a pessoa resolve o envio por outro caminho, para não dizer o fim
  de novo nem mandar repetir.
  Falha depois do envio diz que o e-mail saiu; falha no envio fica como "envio incerto" e não se repete sozinha.
  Reenviar exige intenção explícita.
- **Espelho com o aprovado de antes.** O aprovado que mudou depois do espelho segura o envio ao faturamento (409
  `APROVADO_MUDOU`) até a pessoa gerar de novo ou confirmar o valor do espelho; a confirmação vale para o aprovado que
  ela viu. Gerar com a conferência aberta de antes de um colega gerar, enviar ou registrar outro boletim é recusado
  (409 `CONFERENCIA_MUDOU`), com quem, quando e o que mudou.
- **A última versão enviada é a vigente**: destinatários, cópias, assunto e texto seguem o último envio
  registrado; o histórico fica. A prévia ao órgão parte do Para e do Cc do último envio do mesmo contrato e da
  mesma etapa (`destinatarios.py`, #993): o fiscal vigente que nunca foi num envio da etapa, ou que não era o vigente no
  último, toma o lugar do antigo, e o endereço do cadastro que nunca foi num envio da etapa se junta (`docs/adr/0002`,
  emenda de 16/12/2026). Com o fiscal novo ainda sem e-mail no cadastro, o antigo sai do mesmo jeito, e a prévia diz quem
  saiu (`destinatarios.fiscal_sem_email`). O endereço que devolveu a planilha/carta por estar errado (`endereco_errado`,
  pelo código que diz mais no aviso inteiro, `codigo_da_devolucao`) não volta em nenhum e-mail da obra: no lugar dele
  entra o do reenvio (`destinatarios.sem_os_devolvidos`). A caixa
  cheia ou a mensagem recusada só devolve a medição para reenviar, ao mesmo endereço ou a outro, e a tela só afirma que o
  endereço existe quando a caixa respondeu (`endereco_existe`).
- **O que vai ao órgão.** O corpo é montado pela lista real de anexos. O e-mail aberto que ganha ou perde um anexo não se
  refaz: o que a pessoa escreveu fica, e só acompanha o que ela não tocou (`emailSugerido.ts`). As certidões são as escolhidas no envio
  (`certidoes_selecao`). A certidão vencida vai com alerta, sem exigir motivo por esse vencimento. A janela de confirmação
  lista o que vai, o que falta e o que vai vencido, e a auditoria grava a lista (`docs/adr/0002`, emenda de
  07/12/2026). A folha do DP de mês anterior, que vai no lugar da pedida, entra no mesmo alerta. Link de arquivo grande só dos
  hosts de `DASH_SHAREPOINT_HOSTS`; ele só chega ao órgão pelo texto, então o que a pessoa apagou do corpo o servidor põe de
  volta, e o texto que saiu fica na auditoria do envio. O nº da medição no que sai (nota, FRC, carta, assunto e nome dos
  arquivos) é o do órgão (`medicoes.no_orgao`), e o "Rev" conta só as versões que ele já recebeu.
- **Ofício** (`pleitos.py`, `FluxoOficio.tsx`): sai igual à prévia. O envio leva os anexos (nome, tamanho e conteúdo) e as
  pendências que a pessoa viu, e o servidor recusa se algum mudou, antes e depois da reserva; a prévia aberta se atualiza
  no lugar, com o e-mail escrito, e pede a justificativa outra vez. Montar e corrigir dizem a carta montada e a assinada que
  a página mostrava: com outra no servidor, 409 com quem mudou e quando. A que esta tela gravou sem receber a resposta não é
  de outra pessoa: a tela a reconhece pelo texto (ou pelos dados do pedido), e a segunda tentativa entra por cima só dela.
- **O anexo se abre antes de entrar** (`arquivos.anexo_que_abre`): o PDF, a planilha ou o zip que não abre é recusado com o
  nome do arquivo. O PDF que só passa dos tetos da leitura abriu, e segue.
- **O envio confere o que a tela mostrou**: anexos, certidões, links, pendências e quem a prévia sugeriu no Para e no Cc
  (`destinatarios.mudou_desde_a_previa`). Mudou, recusa com `ANEXOS_MUDARAM` e a prévia se lê de novo.
- **Ninguém manda o que não viu.** No primeiro segundo de cada e-mail na tela, o clique que o mandaria não vale
  (`tempoDeVer.ts`): o Enviar costuma nascer no lugar do botão que montou o e-mail.
- **Refazer o envio soma** (`notas_envio.iniciar`): juntar outra nota ou trocar o nº do ofício leva ao envio novo os
  documentos, os links e a escolha das certidões dos que ele substitui (`protocolo.herdar`). A carta já montada ou assinada
  só se descarta depois de a pessoa ler de quem ela é (409 `CARTA_PRONTA`), e fica na linha do tempo, com o PDF.
- **Carta da nota** (MT-PAR, SES, prefeituras; `docs/adr/0033`): sai com a âncora da diretoria e o assinado é
  conferido em segundo plano (`conferencia_cartas`, alvo `PROTOCOLO`); o envio não espera, e a janela lista a
  conferência em "Carta assinada". Só recusa na hora o que depende do arquivo (FRC, notas, termo). Na MT-PAR com
  mais de uma NF, uma carta por nota (não por PDF), em ordem de número, números em sequência, no mesmo e-mail:
  carta 1 + NF 1, carta 2 + NF 2, certidões no fim. `email_separado` só vale onde a carta é a da nota e o órgão não
  junta medição e reajuste.
  O nº do ofício se troca até o envio, e a carta montada com o nº de antes sai do protocolo na hora: não se baixa, não vai
  no e-mail, e a assinada dela é recusada, mesmo com a troca no meio da montagem (`protocolo.trocar_numero`).
- **Revisão descartada.** A revisão da planilha/carta registrada por engano e não enviada se descarta com motivo: entra uma
  versão igual à que o órgão tem, e nada se apaga. A descartada não conta como enviada em lugar nenhum (nº da carta, pacote do
  portal, reajuste atrasado, resposta antiga: `medicao_planilhas.descartadas`). Quem a mandou por fora ainda registra o envio,
  depois de ler quem descartou, e ela volta a ser a da medição.
- **Leitura: só a conversa que o sistema enviou** (`docs/adr/0003`), com a conta de quem enviou: a planilha/carta,
  o complemento, a nota e o espelho. O servidor lê a cada 10 minutos sem a pessoa logada (#957) e, no dia em que um espelho é enviado, a conversa dele de minuto em minuto (decisão do dono de 09/12/2026); a conta recusada
  pela Microsoft grava a recusa e sai da leitura até reconectar. A conta de quem foi desativado não é usada. A medição
  cuja conversa com o órgão, ou a do espelho com o faturamento, ninguém lê mais (`respostas_orgao.sem_leitura`, cada uma
  pelo e-mail mais novo; o complemento e a resposta ao pedido saídos em outra conversa não tiram a anterior da conferência
  enquanto ela espera resposta, a da planilha até a aprovação; a do espelho, só enquanto se espera a nota, também a que
  substitui a cancelada) avisa quem opera, na página e no sino, e a janela
  "Desativar" diz antes quantas medições dependem da pessoa. Uma consulta só lista mensagem, a da conversa gravada
  no envio; a caixa de entrada nunca é listada nem pesquisada. A resposta avisa todos que operam medições, e o visto
  é de cada pessoa. Grava remetente, data, assunto, trecho e nomes dos anexos; o corpo inteiro fica fora.
  A mensagem da própria empresa na conversa (mandada pelo Outlook) não vira resposta: grava-se só quem e quando
  (`medicao_mensagens_proprias`), e ela fecha o pedido do órgão que chegou antes dela (decisão do dono de
  16/12/2026, #1017: qualquer mensagem fecha; o "Reabrir" do cartão devolve o pedido). Na conversa do espelho, a de quem
  o enviou devolve ao faturamento a nota que não se pode validar. A cópia em Enviados do
  e-mail do próprio sistema não conta, nem o aviso automático do servidor de e-mail (`correio.aviso_automatico`), nem a
  resposta automática de ausência de um colega.
  O sistema só diz que o órgão respondeu (no sino, no alto da medição, na aba, na Fila, na linha do tempo e na janela do
  primeiro acesso) quando foi ele: alguém do domínio de um endereço do Para, ou de outro órgão público. A mensagem de um
  colega, do domínio de quem enviou, e a de outra pessoa de fora (a consorciada em cópia) avisam com o nome de quem
  escreveu, e a resposta automática de quem está fora não avisa ninguém (`respostas_orgao._GRUPO`).
  Esse aviso (não entregue, atraso) fica na medição com selo próprio e não é resposta: não se classifica, os anexos
  dele não viram versão nem nota, e o sino diz "E-mail não entregue" numa linha própria, com o
  próprio visto, sem dizer que alguém respondeu. O e-mail da nota que voltou também fica no alto da página da medição
  (`respostas_orgao.notas_devolvidas`) com todos os endereços de fora que voltaram
  desde o último envio, até haver sinal de que ela chegou ou saiu de novo (a resposta automática de ausência, a
  mensagem da consorciada em cópia e o "Registrar novo envio" clicado antes de o sistema ler que o reenvio pela conversa
  também voltou não são esse sinal); o estado da medição não muda. Só conta a devolução do e-mail da
  nota ou do reenvio dela, até 7 dias depois de cada um: a cobrança ou o encaminhamento que volta depois, e quem saiu de
  uma lista da empresa em cópia, não dizem que a nota voltou. O reenvio é a mensagem de quem enviou a nota; a de um
  colega apaga o aviso, mas não é reenvio. A devolução que só cita alguém que não estava no e-mail (uma pessoa da lista do órgão) avisa em amarelo, "para
  ao menos um destinatário": os outros podem ter recebido.
  Dos anexos, só a planilha .xlsx é baixada (#954), das mensagens achadas por essa mesma consulta, até o teto da
  planilha anexada à mão: o leitor (num processo à parte, uma por vez e com prazo: `leitor_planilha.ler_com_limite`), com o nosso nº
  da medição ou com o do órgão no nome e nas abas, acha o total da medição e ela vira a próxima versão sozinha, ou fica na resposta
  com "Usar como versão". Onde os dois nºs diferem, o nosso costuma ser o de outra medição no órgão: o total só dele não vale se a
  planilha tem algo na coluna do nº do órgão, nem se ela pode ser a dessa outra (o mês no nome do arquivo separa;
  `leitor_planilha.Desta`). A versão recebida conta como enviada (não volta ao órgão), por isso não vira versão por
  cima de revisão ainda não enviada nem de envio em andamento, e não vira sozinha quando o remetente é do domínio
  de quem enviou nem quando a resposta foi escrita antes da versão vigente, ou no dia em que
  ela saiu por fora e antes do registro (as respostas entram na ordem em que foram escritas, não na da leitura). O link do SIGA que o órgão corrige na mesma leitura vale o da mensagem mais nova que traz
  um link novo na conversa inteira, com a parte já gravada; o processo já ligado não é trocado por e-mail (o alto da página diz que o órgão mandou outro link, e a pessoa troca ou
  mantém: `respostas_orgao.outros_links`; o que um colega ou a consorciada cita não se oferece), e o que alguém tirou da medição
  (ou classificou como aditivo ou indenizatório) não volta a ela pelo link repetido ou citado. A medição que
  continua sem processo (o link estava em outra) fica com o link que o órgão mandar de novo. A planilha que não se baixa fica com o nome e o motivo, e a resposta entra de qualquer jeito.
  Na conversa do espelho, o PDF da resposta do faturamento também é baixado (#996), pela mesma consulta e com o teto
  do arquivo anexado à mão: é a nota que o faturamento emitiu. Ele passa pelo caminho da nota arrastada
  (`notas.anexar_pdf`, lido e conferido com o espelho) e espera o "Validar" do passo Notas. Só se baixa e se liga
  para a medição com espelho gerado ou enviado ou com a nota emitida; com mais de uma medição no e-mail (contadas todas
  as que ele levou, mesmo as que já saíram), a nota vai, entre as que ainda a aceitam, à que já tem a nota de mesmo
  número e da coligada do emissor ou à única que espera aquele valor exato, e fora disso fica com o motivo. A nota
  de consorciada, que não está entre as esperadas da Lotufo, vai à única medição em que a FRC ainda espera a nota
  dessa consorciada com aquele valor exato; a consorciada sem coligada no RM entra só como PDF, para a FRC, e não
  espera o "Validar"; a última nota que chega gera a FRC sozinha, se nenhuma nota espera o "Validar". O PDF
  que já estava na medição, o que não se baixa (a recusa do Graph tenta de novo nas leituras seguintes, até 3 vezes),
  o anexo que não é arquivo e o que não se reconhece ficam na resposta com o nome e o motivo, uma linha por nome, e a
  resposta entra de qualquer jeito. Na obra própria, a nota de outra empresa fica só na resposta, com o motivo, e a que
  já estava guardada por ela não vai no envio; a que a pessoa soltou em Notas avisa no passo Envio e na confirmação
  (`protocolo.notas_de_fora`). De dois PDFs da mesma nota (número, emissor e valor iguais) vai o último
  anexado (`protocolo._vias_de_antes`). A impressão que diz que a nota está cancelada tira do envio todas as vias
  dela, em qualquer medição em que estejam, e o passo Envio e a confirmação dizem que falta a nova
  (`docs/adr/0017`, emendas de 26/12/2026). A resposta já gravada dessas medições tem o PDF que falta buscado na leitura
  seguinte. Essa resposta não se classifica na Análise do órgão.
- **Nota no envio** (#996): a nota que espera o "Validar" (a da resposta, ou a de diferença acima do arredondamento)
  trava o Envio da nota no servidor e a FRC só se gera depois do "Validar"; validada, vai anexada sem motivo escrito.
  A nota de valor bruto, tomador ou município diferente do espelho não se valida: reemite-se a nota (ou, antes da
  nota emitida, gera-se o espelho de novo). A nota a mais, sem nota esperada livre no espelho, também não: a
  substituída sai pelo cancelamento no RM ou pela correção de cadastro do dono. No registro por fora, a nota que
  espera o "Validar" (o grupo 3 inclusive) entra como pendência confirmada, porque o e-mail já saiu.
- **Medição e reajuste no mesmo e-mail** (#188): onde o órgão junta, as duas metades de mesmo contrato, nº e
  competência vão juntas, e a pronta espera a outra (ou sai pelo "enviar sem a outra", com justificativa). Desde
  09/12/2026 (decisão do dono, que substitui o P01 da #951 a partir do espelho), a metade principal do reajuste é a
  execução e, sem ela, o projeto (`medicoes.outra_metade`); com execução de mesmo nº e competência, o projeto anda
  sozinho. O boletim do SMO (#625) segue valendo só para execução e reajuste.
- **Reajuste atrasado** (#966, decisão do dono de 16/12/2026): o reajuste de uma medição cuja planilha/carta já
  saiu sem ele ganha planilha/carta própria (`medicao_planilhas.registrar_reajuste_atrasado`) e sai num e-mail só
  dele, com a carta do texto `reajuste` do cadastro (sem esse texto, a carta pronta). A principal deixa de levá-lo
  na carta das revisões (`cartas_medicao.reajuste_da_medicao`). A resposta do órgão nessa conversa lê o total do
  reajuste da planilha, não o da medição.
- **Revisão e complemento na mesma conversa** (#954): saem como resposta ao último e-mail da medição que o sistema
  mandou, achado na caixa de quem clica pela mesma consulta única da leitura. Só ele vai citado: a conversa na caixa
  da pessoa também guarda mensagem interna (o pedido encaminhado a um colega, a resposta dele), e responder a ela
  levaria o texto ao órgão. Sem o e-mail do sistema nessa caixa, com a resposta recusada pelo
  Graph (4xx) ou com o Exchange pondo o rascunho em outra conversa, saem como e-mail novo, e a auditoria, a linha do
  tempo e a mensagem da tela dizem qual foi. O envio de teste redirecionado não serve de conversa, nem a resposta
  registrada sem a `reserva` na auditoria (de antes de só o e-mail do sistema ir citado), tenha ela ficado na conversa
  ou aberto outra (`correio.SO_CITA_O_SISTEMA`). O complemento leva só os documentos
  que nenhum e-mail da medição levou, e não sai se a última versão foi enviada por fora.
  O pedido do órgão que chega na conversa da nota (#1017) se responde com "Responder com documento"
  (`resposta_pedido.py`): o mesmo caminho do complemento, com tipo próprio (`resposta_pedido`), para o complemento
  seguinte não sair na conversa da nota; vai ao Para e ao Cc do último e-mail do sistema na conversa, com quem pediu
  no Para, e liga as medições do e-mail da nota.
  O assunto da revisão e do complemento é o do e-mail anterior com um "RE:" só (decisão do dono, 06/12/2026): assunto
  trocado faz o Outlook e o Gmail do órgão abrirem conversa nova. O "RevNN" e o ofício novo vão nos anexos e no texto.
- **Dev.** Ligue o simulador (`DASH_GRAPH_SIMULADOR=dados/correio-simulado`). Com `DASH_DEV=1` e sem simulador,
  todo envio é recusado (`instalacao.exigir_envio`, issue #707): no envio feito por pessoa, antes da reserva; nos
  jobs de alerta de segurança e de cobrança de certidões, a marca própria do job é gravada, a recusa vem em
  `correio.enviar_e_registrar` antes de qualquer chamada ao Graph e a marca é solta: nada sai e nada fica preso.
  O e-mail real em dev só sai com `DASH_EMAIL_REAL_EM_DEV=1`, para o teste deliberado. Sem `DASH_DEV` (produção)
  a trava não existe.
- Toda mudança aqui sai com o teste de concorrência: dois POST simultâneos resultam em 1×200 e 1×409.
