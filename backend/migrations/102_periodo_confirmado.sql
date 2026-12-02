-- 102 (issue #925, aprovada pelo dono em 01/12/2026): "Está certo assim" no aviso de periodo fora de ordem da pagina da
-- medicao. A pessoa confirma que o periodo que pula dias ou se sobrepoe ao da medicao anterior esta' certo (medicao
-- com intervalo de paralisacao, por exemplo), e o aviso some. A confirmacao vale para AQUELE periodo: guarda o inicio
-- desta medicao e o fim da anterior que a conta comparou; mudou um dos dois, o aviso volta. Evento: nao se altera nem
-- se apaga (como a diferenca aceita, migracao 073).
CREATE TABLE IF NOT EXISTS medicao_periodos_confirmados (
    id INTEGER PRIMARY KEY,
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    inicio TEXT NOT NULL,
    fim_anterior TEXT NOT NULL,
    usuario_id INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_medicao_periodos_confirmados_medicao ON medicao_periodos_confirmados (medicao_id, id);
CREATE TRIGGER IF NOT EXISTS medicao_periodos_confirmados_sem_update BEFORE UPDATE ON medicao_periodos_confirmados
BEGIN
    SELECT RAISE(ABORT, 'Período confirmado é evento: não se altera');
END;
CREATE TRIGGER IF NOT EXISTS medicao_periodos_confirmados_sem_delete BEFORE DELETE ON medicao_periodos_confirmados
BEGIN
    SELECT RAISE(ABORT, 'Período confirmado é evento: não se apaga');
END;
