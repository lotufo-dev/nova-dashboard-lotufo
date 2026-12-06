-- 112: envio do complemento da planilha/carta como resposta na mesma conversa (issue #954, P14). So' acrescenta uma
-- tabela; nenhuma medicao existente muda.
--
-- O complemento sao os documentos complementares anexados depois do envio da planilha/carta, que saem num e-mail
-- proprio, em resposta ao envio anterior. A reserva atomica (app/envio_reserva.py) e' um UPDATE na linha: cada
-- complemento e' uma linha, e so' pode haver uma em aberto (sem envio) por medicao, para que dois cliques
-- simultaneos disputem a mesma reserva.
CREATE TABLE IF NOT EXISTS medicao_complemento_envios (
    id INTEGER PRIMARY KEY,
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    envio_id INTEGER REFERENCES envios(id),
    envio_reservado_em TEXT,
    envio_reservado_por INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_medicao_complemento_aberto ON medicao_complemento_envios (medicao_id)
    WHERE envio_id IS NULL;
CREATE INDEX IF NOT EXISTS ix_medicao_complemento_envios_medicao ON medicao_complemento_envios (medicao_id, id);
CREATE TRIGGER IF NOT EXISTS medicao_complemento_envios_sem_delete BEFORE DELETE ON medicao_complemento_envios
BEGIN
    SELECT RAISE(ABORT, 'Envio do complemento não se apaga');
END;
