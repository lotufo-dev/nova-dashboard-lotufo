-- 121: o espelho feito fora do sistema (issue #1029). So' acrescenta uma tabela; nenhuma medicao existente muda.
--
-- A medicao com o boletim recebido cujo espelho (e, as vezes, as notas) saiu por fora do sistema ficava presa no passo
-- Espelhos: so' o espelho gerado pelo sistema a levava adiante, e o passo Notas so' aceita nota com o espelho feito. O
-- registro guarda o dia em que o espelho foi feito, a justificativa, quem registrou e, se houver, o arquivo (PDF). Ele
-- leva a medicao de `boletim_recebido` a `espelho_enviado` (o passo Notas), sem gerar documento e sem envio. Nao se
-- apaga: a medicao que seguir pelo espelho do sistema depois guarda este registro como historia.
CREATE TABLE IF NOT EXISTS medicao_espelhos_fora (
    id INTEGER PRIMARY KEY,
    medicao_id INTEGER NOT NULL UNIQUE REFERENCES medicoes(id),
    feito_em TEXT NOT NULL CHECK (feito_em GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    justificativa TEXT NOT NULL,
    nome TEXT,
    arquivo TEXT,
    sha256 TEXT,
    tamanho INTEGER CHECK (tamanho IS NULL OR (typeof(tamanho) = 'integer' AND tamanho >= 0)),
    usuario_id INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK ((arquivo IS NULL) = (sha256 IS NULL) AND (arquivo IS NULL) = (nome IS NULL))
);
CREATE TRIGGER IF NOT EXISTS medicao_espelhos_fora_sem_delete BEFORE DELETE ON medicao_espelhos_fora
BEGIN
    SELECT RAISE(ABORT, 'Registro do espelho feito fora do sistema não se apaga');
END;
