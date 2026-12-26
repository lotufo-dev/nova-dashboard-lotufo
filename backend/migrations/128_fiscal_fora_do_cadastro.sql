-- 128: o fiscal que saiu do arquivo do contrato deixa de valer. `cadastro aplicar` so' acrescentava em
-- `contrato_fiscais`, e o vigente e' o de `desde` mais recente: o fiscal posto na obra errada (ou o e-mail trocado por
-- engano) continuava no "A/C" da carta e no Para do e-mail depois de tirado do arquivo.
--
-- So' acrescenta a coluna: quando a linha saiu do cadastro (UTC), nula enquanto esta' nele. Nenhuma linha se apaga nem
-- muda aqui; o proximo `cadastro aplicar` marca as que o arquivo nao tem mais, e desmarca a que voltar.
ALTER TABLE contrato_fiscais ADD COLUMN fora_do_cadastro_em TEXT;
