-- 114: carta e planilha anexadas depois, na medicao que passou do passo "Planilha e carta" sem ele ser feito pelo
-- sistema (issue #955, P32; decisao do dono de 05/12/2026). So' acrescenta uma tabela; nenhuma medicao existente muda.
--
-- A medicao criada por "Emitir espelho direto" mostra os passos anteriores como "não feito pelo sistema", abertos:
-- quem quiser anexa a carta ou a planilha depois, sem obrigacao. O anexo e' so' documento: nao vira versao da
-- planilha/carta, nao mexe no pedido nem no estado e nao vai em envio nenhum. Nao se apaga.
CREATE TABLE IF NOT EXISTS medicao_anexos_fora (
    id INTEGER PRIMARY KEY,
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    tipo TEXT NOT NULL CHECK (tipo IN ('carta', 'planilha')),
    nome TEXT NOT NULL,
    arquivo TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    tamanho INTEGER NOT NULL CHECK (typeof(tamanho) = 'integer' AND tamanho >= 0),
    usuario_id INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (medicao_id, tipo, sha256)
);
CREATE INDEX IF NOT EXISTS ix_medicao_anexos_fora_medicao ON medicao_anexos_fora (medicao_id, id);
CREATE TRIGGER IF NOT EXISTS medicao_anexos_fora_sem_delete BEFORE DELETE ON medicao_anexos_fora
BEGIN
    SELECT RAISE(ABORT, 'Anexo da medição não se apaga');
END;
