-- 101: o nome com que a obra aparece nas telas, "numero do contrato curto · tipo + nome" (decisao do dono de
-- 30/11/2026), em lugar proprio. `nome_curto` continua sendo a chave do cadastro (o nome do arquivo do contrato e da
-- planilha de medicoes sai dele) e o nome que vai para fora (carta, e-mail, nome de arquivo); nada nele muda.
-- `numero_curto` e' o comeco do numero do instrumento como a pessoa o diz ("082/2025"); guardado, nao derivado, porque
-- o formato do instrumento muda de orgao para orgao. `nome_exibicao` e' o tipo e o nome ("Rodovia MT-388").
-- NULL nos dois = contrato sem nome de exibicao: a tela mostra o que mostrava (`nome_curto`, senao o instrumento).
-- So' acrescenta as colunas; nenhuma linha muda, e elas so' recebem valor por `cadastro aplicar`.
ALTER TABLE contratos ADD COLUMN numero_curto TEXT;
ALTER TABLE contratos ADD COLUMN nome_exibicao TEXT;
