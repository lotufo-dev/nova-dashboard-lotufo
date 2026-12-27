# Carta da nota com âncora e conferência em segundo plano, uma por NF na MT-PAR

Em 05/12/2026 o dono decidiu, no redesenho da abertura da medição (issue #950, P20 e P39; feito na issue #956, parte
B), que a carta que vai com a nota (MT-PAR, SES e prefeituras) segue o mesmo caminho da carta da medição
(issue #953, `conferencia_cartas`): sai com a âncora da assinatura, a pessoa baixa, assina no DocuSign e
anexa o assinado, e o sistema confere em segundo plano. Na MT-PAR a carta é a da nota, e o órgão pede uma carta por
nota fiscal.

Até aqui a carta do envio da nota era uma só por protocolo, sem âncora, e o assinado era conferido na hora do anexo:
a pessoa esperava a leitura do PDF e, se ela demorasse, o anexo falhava.

Decidimos assim.

1. **Âncora da diretoria.** A carta do pacote leva a âncora `#ass-diretoria#` na linha da assinatura, como a carta da
   medição. A conferência do assinado procura a imagem da assinatura em cada âncora; o pacote montado antes desta
   mudança (sem a lista `montado_oficios`, migração 116) é conferido sem a âncora, como antes.
2. **Conferência em segundo plano, que não trava.** O anexo grava o assinado e volta na hora; as recusas que dependem
   só do arquivo (FRC vigente, notas que mudaram, termo de apostilamento) continuam na hora, porque o que sai errado
   para fora não se desfaz. A conferência das páginas, do carimbo e das âncoras roda numa thread, com a marca da
   rodada gravada no protocolo, e o resultado fica gravado: Conferindo, Conferida, Divergente ou Não conferida. Só a
   que não terminou oferece "Tentar novamente" (`POST /api/protocolos/{id}/conferir`). O envio nunca espera: a
   janela de confirmação lista, em "Carta assinada", o que a conferência apontou, a que ainda roda e a que não
   terminou, e o servidor grava essa lista com o envio (`docs/adr/0002`, emenda de 07/12/2026).
3. **Uma carta por NF na MT-PAR, no mesmo e-mail.** Com mais de uma nota no protocolo, cada nota tem a sua carta, com
   o seu número: o primeiro é o digitado, os seguintes vêm em sequência (CT-301, CT-302...). As cartas vão no mesmo
   e-mail daquele protocolo, num PDF só, na ordem carta 1 + NF 1, carta 2 + NF 2, a FRC (consórcio) depois e as
   certidões no fim. Cada carta lista só a sua nota. O assunto e o corpo citam todos os números ("301/2026 e
   302/2026"). O número já usado em outro envio avisa, um por um, sem travar. O texto da carta editado sem a lista das
   notas não monta com duas notas ou mais, porque cada carta precisa levar só a sua. Com uma nota, a carta única de
   sempre. A SES e as prefeituras continuam com uma carta por protocolo.
   A carta é por nota, não por PDF: a mesma NFS-e anexada duas vezes (impressa de novo) é uma carta só. Desde
   27/12/2026 vai atrás dela o último PDF anexado, e não os dois, quando o sistema sabe que é a mesma nota (número,
   emissor e valor iguais, sem outro município); na dúvida, seguem os dois. As cartas seguem a ordem do número da NF, não a do anexo. O número do ofício escrito no texto
   (`{oficio}`, `{oficio_barra}` ou a edição) vira o de cada carta. O nome do PDF no e-mail cita todos os números. O
   pacote montado antes da migração 116 continua com a carta única que levou.
4. **Medição e reajuste em e-mails separados.** Na MT-PAR, na SES e nas prefeituras que não juntam as naturezas, a
   medição e o reajuste já vão em protocolos separados, cada um com o seu e-mail e a sua carta. A Pref. VG (e o órgão
   com `junta_naturezas` no cadastro) junta a medição e o reajuste no mesmo e-mail e no mesmo ofício (D9). O jeito
   `email_separado` do cadastro (`carta_medicao.reajuste`) só vale onde os e-mails já são separados. No órgão que
   recebe a planilha/carta (SINFRA) e na prefeitura que junta, o cadastro recusa o jeito (use `carta_separada`), e o
   envio da planilha também recusa, se ele chegar ao banco.
5. **Consórcio na MT-PAR não foi decidido.** Nenhum contrato da MT-PAR é de consórcio hoje, e o dono não decidiu onde a
   FRC vai quando há uma carta por NF. O sistema a põe depois dos pares carta + NF e antes das certidões; se surgir um
   consórcio na MT-PAR, a ordem volta ao dono.

Consequência: a carta do envio da nota e a carta da medição dividem a mesma conferência (`conferencia_cartas`, com o
alvo da tabela) e os mesmos selos na tela. Um protocolo com duas cartas guarda os números em `montado_oficios`, e o
aviso de número repetido olha essa lista também, só enquanto o pacote vale (montado, assinado ou enviado).
A nota cancelada ou desvinculada ainda conta como nota do envio se o PDF dela continua na medição: a lista dos PDFs
(`_docs_nota`) é a mesma do envio de carta única, e tirar o PDF muda o que vai ao órgão. É a dívida já registrada
em `docs/backlog.md` (19/11/2026, PDF de nota cancelada no envio), que pede análise própria.

Emenda de 26/12/2026: o parágrafo acima deixou de valer. A nota cancelada ou desligada da medição não conta mais como
nota do envio nem ganha carta; a cancelada e refeita no RM continua contando (`docs/adr/0017`, emendas de 25/12/2026).
