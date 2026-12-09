-- 120: a nota (PDF) da resposta do faturamento ao e-mail do espelho e o "Validar" do passo Notas (issue #996, decisao
-- do dono de 09/12/2026). So' acrescenta.
--
-- O PDF anexado a uma resposta da conversa do e-mail do espelho e' baixado pela mesma consulta da leitura e passa pelo
-- caminho do PDF arrastado (`notas.anexar_pdf`). Cada PDF da resposta vira uma linha aqui: o documento e a nota que
-- ele virou, ou o motivo de nao ter virado (grande demais, nao baixou, nao e' nota). A nota que veio por aqui espera o
-- "Validar" (`notas.a_validar`).
CREATE TABLE IF NOT EXISTS medicao_resposta_notas (
    id INTEGER PRIMARY KEY,
    resposta_id INTEGER NOT NULL REFERENCES medicao_respostas_orgao(id),
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    nome TEXT NOT NULL,
    documento_id INTEGER REFERENCES medicao_documentos(id),
    nota_id INTEGER REFERENCES notas_fiscais(id),
    motivo TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
-- um PDF (pelo nome) por resposta: a leitura repetida ou concorrente nao duplica a linha
CREATE UNIQUE INDEX IF NOT EXISTS ux_medicao_resposta_notas_nome ON medicao_resposta_notas (resposta_id, nome);
CREATE INDEX IF NOT EXISTS ix_medicao_resposta_notas_nota ON medicao_resposta_notas (nota_id);
CREATE TRIGGER IF NOT EXISTS medicao_resposta_notas_sem_delete BEFORE DELETE ON medicao_resposta_notas
BEGIN
    SELECT RAISE(ABORT, 'Nota da resposta do faturamento não se apaga');
END;

-- Quem validou a nota no passo Notas, e quando. A justificativa escrita da nota divergente (`justificativa`) deixou
-- de ser pedida e fica como historico.
ALTER TABLE notas_fiscais ADD COLUMN validada_em TEXT;
ALTER TABLE notas_fiscais ADD COLUMN validada_por INTEGER REFERENCES usuarios(id);
