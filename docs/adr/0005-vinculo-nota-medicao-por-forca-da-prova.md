# O vínculo entre nota e medição segue a força da prova

Uma nota pode chegar ao sistema pelo PDF que a pessoa anexa ou pelo RM, e precisa ser ligada à medição que ela
fatura. Casar só pelo valor falha: na medição de 09/2026 o valor exato ligava menos da metade das notas do
histórico, com obras inteiras em zero, porque uma medição sai em várias notas e há parcelas de valor repetido.
Proibir o valor de vez também falha: toda nota que o RM enxerga antes do PDF ficaria solta e entraria no a
receber como órfã. Decidimos por uma hierarquia, do mais forte ao mais fraco:

1. **Documento:** o PDF da nota anexado na medição, confirmado pelo RM pelo número.
2. **Pedido do próprio sistema:** nota do RM com o valor exato de uma saída do espelho, na obra do centro de
   custo, emitida depois do envio do espelho, com uma medição só e uma nota só para aquele valor.
3. **Valor da medição sem espelho, dentro da obra** (três regras, decididas em 17/11/2026):
   - na obra do centro de custo da nota, o valor exato da medição, com candidata única (`centro_custo_valor`);
   - na obra do centro de custo, o par de notas do mesmo dia que soma o valor de uma medição só, quando só um par
     fecha aquela medição (`centro_custo_soma_dia`);
   - em consórcio que é uma obra só (coligada sem centro de custo cadastrado), o valor exato da medição, com
     candidata única (`valor_exato`).
4. **Nunca:** valor aproximado, valor fora da obra, e valor em carga de histórico ou em fechamento, que só ligam
   por documento.

## As duas travas valem para todo vínculo por valor

- **De data.** A medição só recebe por valor a nota emitida no dia do pedido dela ou depois. Com espelho, o pedido
  é o primeiro envio do espelho ao faturamento: o e-mail do sistema, de qualquer versão do espelho, ou o envio feito
  por fora, com a data que a pessoa registrou na versão vigente (issue #798); havendo os dois, o mais antigo. A data
  digitada vale enquanto a versão dela vale: a de versão substituída não conta. Sem espelho, é o dia do boletim do
  órgão (a nota só é emitida depois de o órgão aprovar) e, sem boletim gravado, o dia do envio da planilha/carta.
  Medição sem nenhuma dessas datas, espelho sem envio registrado e nota sem data de emissão não provam a ordem: não
  ligam por valor.
- **De nota repetida.** Havendo mais notas ativas e livres daquele valor que alcançam a medição (mesma coligada,
  cobrança ao órgão naquele contrato, emitidas depois do pedido, na obra dela) do que vagas para aquele valor,
  nenhuma liga sozinha. As vagas são as saídas do espelho daquele valor que esperam nota; na medição sem espelho,
  uma; no par do dia, as notas do próprio par.

## Sem obra, a nota fica solta

Até 17/11/2026 a saída do espelho era procurada na carteira inteira quando o centro de custo da nota não apontava
obra (a nota da própria empresa ao órgão em obra de consórcio, lançada num centro que não é de contrato nenhum). Isso
contrariava o item 4. Decidimos que, na coligada que cadastra centros de custo, a nota cujo centro não aponta obra
não liga por regra nenhuma de valor, nem concorre com a nota da obra: fica em "NFs sem medição" e a pessoa a liga
pelo PDF.

## O contrato de consórcio declara o centro de custo da própria empresa

O contrato de consórcio é de outra coligada, e a empresa lança a nota que emite pela cota dela num centro de custo
do livro dela, que não é o de contrato nenhum. Sem mais nada, a decisão acima deixaria essa nota solta todo mês, e o
recebido e o repasse do consórcio (`docs/adr/0006`) dependem desse vínculo. Decidimos que o cadastro do contrato de
consórcio declara esse centro (`centro_custo_empresa_rm`, coluna criada pela migração 090): com a declaração, a nota
da empresa naquele centro aponta aquela obra, e as regras de valor valem dentro dela, com as duas travas.

- Com espelho, vale a saída do espelho (item 2), como em toda medição nascida dele.
- Sem espelho, o valor comparado é a cota da medição (um arredondamento, o de `contratos.cota`), porque a nota da
  empresa já é a cota: valem o valor exato da cota e o par do dia que soma a cota. A nota um centavo ao lado da cota
  não liga. A fatura do próprio consórcio continua casando pelo valor cheio, na coligada dele.
  A conferência do PDF no passo Notas segue a mesma conta (27/12/2026): com o espelho feito fora do sistema, a soma das
  notas da empresa tem de dar a cota (na obra própria, o valor da medição), e não cada nota sozinha.
- Sem a declaração, a nota da empresa não liga sozinha.
- Cada centro aponta uma obra só: o `cadastro validar` recusa o mesmo centro em dois contratos, o centro que já é o
  centro de custo de uma obra própria e a chave em contrato que não é de consórcio. Se a repetição chegar ao banco por
  outro caminho, o centro não aponta obra nenhuma.

Na cópia da produção de 17/11/2026, com o centro declarado nas três obras de consórcio que têm nota da empresa ligada,
desfeitos os 27 vínculos e as medições de volta a protocoladas: o casador refez os 3 das medições nascidas do espelho,
todos pela saída; 20 são de medição do legado, que o casador não olha; e 4 são de medição sem espelho e sem data de
boletim nem de envio da planilha/carta (a trava de data). Em 26 das 27 notas o valor é a cota ao centavo; uma difere
dois centavos.

## Uma nota em mais de uma medição (17/11/2026)

Há nota que fatura duas ou mais medições. O vínculo era sempre da nota inteira e uma nota só entrava numa medição.

- A correção de cadastro liga a mesma nota a mais de uma medição com o valor de cada parte (`ligar_nf` com `valor`),
  pela prova do documento (o PDF da nota diz as medições). O vínculo de parte é marcado (`nf_alocacoes.partilhada`)
  e vale o valor gravado nele; o vínculo da nota inteira continua valendo o valor atual da nota.
- Os vínculos de parte vigentes de uma nota somam no máximo o valor dela. A nota já ligada inteira a uma medição não
  recebe parte: desfaz-se o vínculo e liga-se de novo com o valor de cada parte.
- Toda conta que usa o vínculo respeita o valor da parte: a cobertura que fecha a medição pela baixa
  (`docs/adr/0006`), o aviso de notas pagas que não cobrem, a página da medição, o protocolado e o recebido do
  Fechamento. O que é dos títulos da nota (devido, recebido, falta) reparte-se pelas partes na proporção do valor de
  cada uma, só com inteiros, e as partes somam a nota (`sincronizacao_rm.partes_da_nota`). No a receber do Início,
  a parte da medição em aberto conta pela medição; a parte de medição fechada sem pagamento provado e o resto da
  nota que nenhuma medição levou contam pelo que falta nos títulos.
- Onde a nota entra uma vez só (faturado do mês, notas protocoladas no mês), continua uma vez só.
- O casador automático e a tela não criam vínculo de parte, e a medição com espelho não o recebe: nela a nota liga
  pela saída do espelho, inteira. A nota partilhada que o RM deixa de devolver e volta a devolver não tem o vínculo
  refeito sozinha (`docs/adr/0006`): religa-se pela correção de cadastro.

## O PDF e o lançamento da mesma nota viram uma linha só (26/12/2026)

O RM que chega com o número da nota confirma a linha do PDF. O par se desencontrava quando o número só ficava certo
depois (digitado errado no RM e corrigido) ou quando o PDF entrava enquanto o lançamento era refeito: a mesma nota
ficava em duas linhas, e a medição paga seguia em aberto ou contava em dobro. Decidimos que a sincronização junta as
duas só com a prova inteira (`sincronizacao_rm.juntar_pdf_ao_lancamento`): medição viva, mesma coligada, mesmo número,
mesmo valor e um lançamento ativo só, que não está em outra medição nem com o PDF de outra nota.

- Fica a linha do RM, que tem os títulos; ela recebe o PDF, o "Validar" e a medição em que o PDF foi anexado. A linha
  do PDF não se apaga: fica como substituída, fora de toda conta, com o que ela era na auditoria (`nota.juntada`).
- O PDF que a pessoa anexa de novo na medição entra no lançamento de hoje, e as duas linhas se juntam na hora, mesmo
  com o valor diferente do RM ou com a nota lançada em dobro (o outro lançamento fica em "NFs sem medição"): foi a
  pessoa que o pôs ali.
- O PDF que o sistema não lê, solto de novo quando há o que acertar, abre outra vez o formulário de número, data e valor,
  e a nota digitada se junta na hora como a lida. Há o que acertar quando o aviso pede o PDF, quando o que se digitou
  diverge do espelho ou do RM e quando outro PDF da medição espera os dados. Sem nada disso, a tela diz que o arquivo já
  está anexado e oferece o formulário, sem abri-lo. No par medição e reajuste, o arquivo volta para a metade que já o tem.
- O número digitado pode ser o de outra nota da medição. Com outro valor, a tela recusa e diz qual PDF tem aquele número.
  Se o valor digitado é o do RM, o errado é o outro: ele perde o número, sai do envio e volta a pedir os dados. Sem o RM
  não há como saber, e a pessoa solta de novo o que está errado. Com o mesmo valor é segunda via, e o PDF que ficou sem
  nota só volta à lista do passo Notas enquanto falta nota ou PDF na medição (`notas.documentos_sem_nota`).
- No par medição e reajuste, o número errado pode pôr a nota na outra metade. O PDF certo (o que o sistema lê, ou o
  digitado com o valor do RM) a leva para a única metade que espera aquele valor, enquanto a outra não foi ao órgão.
  Acertado um PDF, a nota que estava sem lugar por causa dele também vai para a metade que a espera, sem ninguém soltá-la
  de novo (`notas._levar_a_metade_que_espera`). A que veio pela resposta do faturamento fica na medição da resposta.
- Digitado de novo com outros dados, o PDF solta a nota que tinha: a que só existe aqui muda de número com ele, e a do RM
  fica sem os dados dele (`notas._soltar_a_nota_de_antes`). Se o número de agora é o de outro PDF digitado, os dois
  trocam de número, e a tela diz qual foi o outro. Recusar mandaria acertar primeiro o outro, que precisa deste número.
- A nota que o RM ainda não trouxe fica, como o lançamento do RM, com o último PDF e os dados dele. Só a que o sistema leu
  não dá lugar à digitada na mesma medição.
- No resto nada se mexe sozinho. A versão que tirava a nota da outra medição quando o vínculo era só pelo valor foi
  descartada: ela trocava o PDF de lugar quando o número errado era o de outra nota nossa, e travava o envio de uma nota
  certa. O aviso da medição (`nota_fora_da_medicao`) diz onde a nota está e o que a pessoa faz:
  - ligada a outra medição pelo RM: o administrador desfaz o vínculo lá;
  - ligada a uma medição cancelada ou desistida, ou com o PDF anexado na outra medição: o administrador não a desfaz; a
    correção de cadastro do dono a desliga;
  - com o PDF de outra nota (o número errado era o dela): anexa-se de novo o PDF de cada uma na medição dela;
  - com o número certo e o PDF do número antigo (a nota saiu de novo e o faturamento só trocou o número no lançamento):
    anexa-se o PDF da nota de agora;
  - por outro valor no RM: confere-se o valor lá ou, se o do RM está certo, anexa-se o PDF de novo;
  - em dois lançamentos ativos: o faturamento cancela o repetido.
- O aviso vale também na medição recebida: em consórcio a fatura paga pelo órgão a recebe com a nota da empresa ainda em
  dobro, e o em aberto ficaria errado sem ninguém saber. Nela quem anexa o PDF é o administrador (`docs/adr/0006`).
- Enquanto a pessoa não age, a nota certa não trava o envio: na conferência com o espelho, a vaga é da nota cujo PDF diz
  aquele valor, e só depois da que tem aquele valor no RM. O lançamento pode estar com o valor da nota vizinha.
- Pelo mesmo motivo, o lançamento novo com a data e o valor de um PDF da obra que está noutro lançamento não liga sozinho
  pelo valor: ele pode ser a nota desse PDF, e não a de outra medição que espera o mesmo valor. Conta como ambíguo.
- Desfeito o vínculo, a sincronização seguinte junta a nota ao PDF dela, e a medição que a perdeu relê as notas que
  ficaram: a certa ocupa a vaga, e o passo Notas fecha se nada falta.
- Não junta quando o PDF está numa medição cancelada ou desistida, que não recebe nota: o lançamento fica em "NFs sem
  medição", e o PDF anexado na medição refeita o liga a ela.
- Vale também para os pares desencontrados antes desta regra, na primeira sincronização depois dela.

## Consequências

- Duas notas ativas com o mesmo valor para a mesma saída, ou para a mesma medição sem espelho, ficam soltas e a
  pessoa decide pelo PDF. É o caso da nota cancelada na prática e reemitida, que o RM mantém ativa.
- O vínculo não depende de ninguém de fora preencher campo no RM.
- Os vínculos por valor feitos na conciliação do histórico continuam e são conferidos contra o documento no
  fechamento.
- Vínculo já gravado não é desfeito por mudança de regra: as travas valem para o que o casador fizer dali em diante.
- A nota da própria empresa em obra de consórcio só liga sozinha na obra cujo cadastro declara o centro de custo
  dela. Depois do deploy que traz essa regra, o centro tem de ser declarado em cada contrato de consórcio; até lá a
  nota entra pelo PDF anexado na medição ou pela correção de cadastro.
- A medição sem espelho e sem data de boletim nem de envio da planilha/carta (lançada à mão direto no protocolo) não
  atrai nota por valor.
