-- 103 (pagina da medicao, decisao do dono no prototipo de 03/12/2026): "Dar baixa" na medicao prevista, so' pela
-- administracao. A prevista que nao vai acontecer (a obra nao mediu naquela competencia) sai da Fila de Medicoes e da
-- Inicio, e a linha fica: quando (`baixa_em`, UTC do banco), quem (`baixa_por`) e o motivo (`baixa_motivo`). O evento
-- `medicao.baixa` da auditoria guarda o antes e o depois.
--
-- A baixa so' vale enquanto a medicao esta' `prevista`: toda leitura pede `estado='prevista' AND baixa_em IS NOT NULL`
-- (a medicao que segue depois volta a contar como sempre). O estado nao muda, entao o CHECK de estado (078) fica como
-- esta' e a tabela nao se reconstroi.
--
-- So' acrescenta coluna; nenhuma linha muda.
ALTER TABLE medicoes ADD COLUMN baixa_em TEXT;
ALTER TABLE medicoes ADD COLUMN baixa_por INTEGER REFERENCES usuarios(id);
ALTER TABLE medicoes ADD COLUMN baixa_motivo TEXT;
