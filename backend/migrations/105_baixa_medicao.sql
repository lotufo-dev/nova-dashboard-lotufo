-- 105 (pagina da medicao, decisao do dono no prototipo de 03/12/2026): "Dar baixa" na medicao prevista, so' pela
-- administracao. A prevista que nao vai acontecer (a obra nao mediu naquela competencia) sai da Fila de Medicoes e da
-- Inicio, e a linha fica: quando (`baixa_em`, UTC do banco), quem (`baixa_por`) e o motivo (`baixa_motivo`). O evento
-- `medicao.baixa` da auditoria guarda o antes e o depois.
--
-- A baixa so' vale enquanto a medicao esta' `prevista`: toda leitura pede `estado='prevista' AND baixa_em IS NOT NULL`
-- (a medicao que segue depois volta a contar como sempre). O estado nao muda, entao o CHECK de estado (078) fica como
-- esta' e a tabela nao se reconstroi.
--
-- Acrescenta coluna e um gatilho; nenhuma linha muda ao migrar.
ALTER TABLE medicoes ADD COLUMN baixa_em TEXT;
ALTER TABLE medicoes ADD COLUMN baixa_por INTEGER REFERENCES usuarios(id);
ALTER TABLE medicoes ADD COLUMN baixa_motivo TEXT;
-- A medicao que sai da prevista (por qualquer caminho: a planilha, o espelho, a correcao, o legado) perde a baixa na
-- linha: se ela voltar a' prevista (um desfazer), a baixa antiga nao reaparece. O registro fica no evento
-- `medicao.baixa` da auditoria. Uma reconstrucao futura da tabela `medicoes` precisa recriar este gatilho.
CREATE TRIGGER IF NOT EXISTS medicoes_baixa_sai_da_prevista AFTER UPDATE OF estado ON medicoes
WHEN OLD.estado = 'prevista' AND NEW.estado <> 'prevista' AND OLD.baixa_em IS NOT NULL
BEGIN
    UPDATE medicoes SET baixa_em = NULL, baixa_por = NULL, baixa_motivo = NULL WHERE id = NEW.id;
END;
