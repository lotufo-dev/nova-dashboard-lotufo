# Arredondamento do espelho pelo emissor da NFS-e, com prova pelas notas emitidas

Em 05/12/2026 o dono decidiu três coisas sobre o espelho (issue #958, decisões P21, P22 e P27 do redesenho da
abertura da medição): o gabarito do espelho é a NFS-e emitida, não a planilha antiga nem o espelho anterior; o
arredondamento sai da obra e passa a ser do emissor da NFS-e e do município, só onde o recálculo das notas reais
conferidas na produção acertar 100%; e a regra não tem data, valendo também para reemitir espelho antigo.

Até aqui cada obra declarava, tributo a tributo, se a planilha cortava ou arredondava (`docs/adr/0002`, regra por obra
em arquivo). O arredondamento veio das planilhas-motor antigas, que em geral cortam. O emissor nacional da NFS-e, que a
empresa usa em Cuiabá desde 09/2026 e nos outros municípios desde 11/2026, arredonda o ISS que ele mesmo calcula, e a
conferência da nota acusava 1 centavo em metade das notas.

Decidimos assim.

1. **O tributo calculado pelo emissor tem conta própria no motor.** `conta_exata: true` num tributo faz o espelho
   calcular como o emissor: valor da nota em centavos × parte da base (100%, a mão de obra ou o material, sem
   arredondar a mão de obra no meio) × alíquota, em decimal exato, com um corte ou arredondamento só
   (`dinheiro.percentual_de`). Sem a marca, a conta continua imitando a planilha, ponto flutuante do Excel incluído.
2. **Quem liga a conta é o cadastro, por empresa e município.** `emissores-nfse.yaml`, na raiz do cadastro, diz como
   cada emissor arredonda cada tributo que calcula e por qual emissor cada empresa emite em cada município, com
   `provada_por`: quantas notas conferidas provaram. Na carga do cadastro, a saída do espelho daquela empresa e daquele
   município recebe o arredondamento do emissor e a marca `nfse` (emissor e prova), que entram no sha256 da regra. A
   linha com `provada_por: 0` é "sem prova": fica registrada e não muda o espelho. A obra fica com o rateio, os
   percentuais e a base.
3. **Só o ISS do emissor nacional foi provado.** Nas 27 NFS-e lidas e conferidas na produção até 06/12/2026, de 10
   obras, em quatro municípios, o ISS bate ao centavo pela conta do item 1. O INSS e o IRRF não são calculados pelo
   emissor, são digitados na emissão, e variam até dentro da mesma obra no mesmo dia. Por isso ficam sem prova e
   continuam na regra da obra. Notas do emissor municipal e das consorciadas não foram lidas na produção, então
   também ficam sem prova.
4. **O gabarito real mora no cadastro privado.** `gabaritos-espelho.yaml` traz as notas (gabarito dos tributos: ISS ao
   centavo, INSS e IRRF até 1 centavo da regra da obra) e os espelhos reais do motor antigo, só como gabarito do
   rateio (o valor de cada saída). `backend/tests/test_espelho_cadastro_real.py` lê esse arquivo e roda só com
   `DASH_CADASTRO_DIR` apontando para o cadastro real; o teste deixou de trazer valores reais no repositório público.
5. **Regra sem data.** Uma nota emitida antes de uma mudança de base, como a do ISS de Várzea Grande em 06/11/2026, não
   bate com a regra de hoje. O gabarito a registra com `fora: {iss: motivo}` em vez de dar data à regra.

Consequência: o sha256 da regra muda em toda obra com saída da empresa nos municípios provados, e o `cadastro aplicar`
grava as regras novas. Espelho de antes da coluna de valor (migração 065) cuja regra mudou já tinha a leitura do
"travado" como reserva (`espelhos._valor_pelas_entradas`). Nova prova (outro município, outro emissor, outra
empresa) entra acrescentando a linha e as notas no cadastro, sem código.
