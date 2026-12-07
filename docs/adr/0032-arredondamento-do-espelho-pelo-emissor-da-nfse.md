# Arredondamento do espelho pelo emissor da NFS-e, com prova pelas notas emitidas

Em 05/12/2026 o dono decidiu três coisas sobre o espelho (issue #958, decisões P21, P22 e P27 do redesenho da
abertura da medição): o gabarito do espelho é a NFS-e emitida, não a planilha antiga nem o espelho anterior; o
arredondamento sai da obra e passa a ser do emissor da NFS-e e do município, só onde o recálculo das notas reais
conferidas na produção acertar 100%; e a regra não tem data, valendo também para reemitir espelho antigo.

Até aqui cada obra declarava, tributo a tributo, se a planilha cortava ou arredondava (`docs/adr/0002`, regra por obra
em arquivo). O arredondamento veio das planilhas-motor antigas, que em geral cortam. O emissor nacional da NFS-e, que a
empresa usa em Cuiabá desde 09/2026 e nos outros municípios desde 11/2026, faz a conta dele, e a conferência da nota
acusava 1 centavo de ISS em metade das notas.

Decidimos assim.

1. **O tributo calculado pelo emissor tem a conta do emissor no motor.** É a conta que o DANFSe imprime: a dedução
   (a parte do valor fora da base, 60% de material ou 40% de mão de obra quando o ISS incide sobre o material) é o
   valor da nota vezes o percentual, arredondado no centavo; a base de cálculo é o valor menos a dedução; o tributo é
   a base vezes a alíquota, arredondado no centavo (`espelho.base_do_emissor`, `dinheiro.percentual_de`).
   `conta_emissor` no tributo diz o arredondamento das duas contas; o único provado é `abnt` (NBR 5891, o meio
   centavo exato vai ao par), e outro modo só entra com a prova de outro emissor. Sem ele, a conta continua imitando
   a planilha, ponto flutuante do Excel incluído. Em 07/12/2026 o dono decidiu que, nessas saídas, a mão de obra e o
   material do espelho são a BC e a dedução que o DANFSe imprime (a planilha cortava a mão de obra, e quem conferia
   o ISS à mão achava 1 centavo de diferença em 11 das 26 notas); o INSS continua sobre a mão de obra da planilha.
2. **Quem liga a conta é o cadastro, por empresa e município.** `emissores-nfse.yaml`, na raiz do cadastro, diz como
   cada emissor arredonda cada tributo que calcula e por qual emissor cada empresa emite em cada município, com
   `provada_por`: quantas notas conferidas, com a regra de hoje, provaram. Na carga do cadastro, a saída do espelho
   daquela empresa e daquele município recebe `conta_emissor` e a marca `nfse` (emissor e prova), que entram no sha256
   da regra. A obra fica com o rateio, os percentuais, a base e o arredondamento do que o emissor não calcula. A regra
   da obra não pode declarar `conta_emissor` (é erro no cadastro), para a conta não entrar sem prova. A linha com
   `provada_por: 0` é "sem prova": fica registrada e não muda o espelho. O município casa sem acento nem maiúscula;
   linha provada que não acerta nenhuma saída é aviso do cadastro. O arquivo só aceita o ISS (o único tributo que o
   emissor calcula), e a conta do emissor numa saída com material por percentual que não completa a mão de obra é
   erro, porque a dedução ficaria sem resposta.
3. **Só o ISS do emissor nacional foi provado.** Nas 27 NFS-e lidas e conferidas na produção até 06/12/2026, de 10
   obras, em quatro municípios, a dedução, a base e o ISS impressos batem ao centavo com o item 1 em 26; a 27ª foi
   emitida com a base de Várzea Grande de antes de 06/11/2026 e fica fora da conta (no levantamento, a dedução e a
   base dela bateram com aquela base; o teste não confere).
   O meio centavo ao par está provado por uma nota em que a base vezes 5% termina em meio centavo exato e o DANFSe
   imprime o centavo par; meio centavo para cima daria um centavo a mais. A conta da planilha acertava 10 das 26. O
   INSS e o IRRF não são calculados pelo emissor, são digitados na emissão, e variam até dentro da mesma obra no mesmo
   dia: ficam sem prova, na regra da obra. Notas do emissor municipal e das consorciadas não foram lidas na produção,
   então também ficam sem prova.
4. **O gabarito real mora no cadastro privado.** `gabaritos-espelho.yaml` traz as notas (gabarito dos tributos e da
   base impressa: ISS e BC ao centavo, INSS e IRRF até 1 centavo da regra da obra) e os espelhos reais do motor
   antigo: o valor de cada saída como gabarito do rateio e, como regressão, os campos da planilha que a regra de hoje
   ainda reproduz. `backend/tests/test_espelho_cadastro_real.py` lê esse arquivo, confere que `provada_por` é a
   contagem das notas e roda só com `DASH_CADASTRO_DIR` apontando para o cadastro real; o teste deixou de trazer
   valores reais no repositório público.
5. **Regra sem data.** Uma nota emitida antes de uma mudança de base não bate com a regra de hoje. O gabarito a
   registra com `fora: {iss: motivo}` em vez de dar data à regra.

Consequência: o sha256 da regra muda em toda obra com saída da empresa nos municípios provados, e o `cadastro aplicar`
grava as regras novas. Os espelhos já gravados não mudam. Espelho de antes da coluna de valor (migração 065) cuja
regra mudou deixa de ser lido pelas entradas, como a cada mudança de regra: a lista de medições desatualizadas cai no
valor que o espelho travou, e `espelhos.valor_no_espelho` (correção de espelho parcial, #883) passa a dizer que a regra
mudou. Nova prova (outro município, outro emissor, outra empresa) entra acrescentando a linha e as notas no cadastro,
sem código.
