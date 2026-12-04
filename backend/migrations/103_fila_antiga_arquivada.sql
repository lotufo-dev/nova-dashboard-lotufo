-- 103 (Administracao > Conferencia com o RM, decisao 6 do dono em 03/12/2026): o dono arquiva de uma vez a fila
-- antiga de sugestoes (as medicoes detectadas e as notas sugeridas que a deteccao deixou pendentes ate' o corte da 027,
-- na tabela `arquivo_sugestoes`). Arquivar nao altera nem apaga nada daquela tabela, que fica como esta' (regra das
-- tabelas `arquivo_`): grava aqui quando, quem e quantas eram, e o grupo temporario "Detectadas a conferir" deixa de
-- aparecer. Uma linha so' (id = 1): a fila se arquiva uma vez. A linha e' evento: nao se altera nem se apaga.
CREATE TABLE IF NOT EXISTS fila_antiga_arquivada (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    arquivada_em TEXT NOT NULL DEFAULT (datetime('now')),
    usuario_id INTEGER REFERENCES usuarios(id),
    medicoes INTEGER NOT NULL CHECK (medicoes >= 0),
    notas INTEGER NOT NULL CHECK (notas >= 0)
);
CREATE TRIGGER IF NOT EXISTS fila_antiga_arquivada_sem_update BEFORE UPDATE ON fila_antiga_arquivada
BEGIN
    SELECT RAISE(ABORT, 'Fila antiga arquivada é evento: não se altera');
END;
CREATE TRIGGER IF NOT EXISTS fila_antiga_arquivada_sem_delete BEFORE DELETE ON fila_antiga_arquivada
BEGIN
    SELECT RAISE(ABORT, 'Fila antiga arquivada é evento: não se apaga');
END;
