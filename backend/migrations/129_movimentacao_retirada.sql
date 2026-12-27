-- 129: a movimentacao que o orgao tirou do historico do processo no SIGA. A transferencia feita por engano e cancelada pode
-- sumir da lista (ou mudar de nome), e a linha lida antes seguia contando: o processo parado aparecia como movimentado.
--
-- So' acrescenta a coluna: a hora (UTC) da leitura em que a linha deixou de vir, nula enquanto ela vem. Nenhuma linha se
-- apaga nem muda aqui; a leitura seguinte do robo marca as que o SIGA nao mostra mais, e desmarca a que voltar.
ALTER TABLE siga_movimentacoes ADD COLUMN retirada_em TEXT;
