-- 126 (issue #1078): a carta do reajuste que foi ao orgao por fora. Na Nova medicao, "Registrar envio externo" com o
-- reajuste da mesma competencia pede a carta propria do reajuste (a que a Lotufo mandou ao orgao, assinada): ela e' o
-- documento de origem do pedido do reajuste, que congela no registro. Ela entra em `medicao_planilha_arquivos`, na
-- medicao principal (a de execucao ou de projeto) e na versao 1, com o tipo novo `reajuste_carta`, ao lado da planilha
-- de reajuste (`reajuste_xlsx`) que ja' acompanhava a principal.
--
-- O CHECK do tipo so' muda reconstruindo a tabela (criar a nova, copiar todas as linhas, apagar a antiga, renomear),
-- com foreign_keys OFF so' durante o script, pela receita da 078 e da 124. Mesmas colunas, na mesma ordem, e nenhuma
-- linha muda. Ninguem referencia esta tabela; o unico indice e' recriado igual. Ela nao tem gatilho.
--
-- Reexecutavel: a `_nova` e' apagada antes de recriar (residuo de execucao interrompida nao impede a proxima), e a
-- copia leva as linhas de qualquer CHECK. Atomica: tudo depois do PRAGMA roda numa transacao so'.
PRAGMA foreign_keys=OFF;
BEGIN;

DROP TABLE IF EXISTS medicao_planilha_arquivos_nova;
CREATE TABLE medicao_planilha_arquivos_nova (
    id INTEGER PRIMARY KEY,
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    tipo TEXT NOT NULL CHECK (tipo IN ('planilha_pdf','reajuste_xlsx','reajuste_pdf','reajuste_carta')),
    planilha_id INTEGER REFERENCES medicao_planilhas(id),
    nome TEXT NOT NULL,
    arquivo TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    tamanho INTEGER NOT NULL,
    usuario_id INTEGER REFERENCES usuarios(id),
    removido_em TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO medicao_planilha_arquivos_nova (id, medicao_id, tipo, planilha_id, nome, arquivo, sha256, tamanho,
                                            usuario_id, removido_em, criado_em)
    SELECT id, medicao_id, tipo, planilha_id, nome, arquivo, sha256, tamanho, usuario_id, removido_em, criado_em
    FROM medicao_planilha_arquivos;
DROP TABLE medicao_planilha_arquivos;
ALTER TABLE medicao_planilha_arquivos_nova RENAME TO medicao_planilha_arquivos;
CREATE INDEX IF NOT EXISTS ix_medicao_planilha_arquivos_medicao ON medicao_planilha_arquivos (medicao_id, tipo, id);

COMMIT;
PRAGMA foreign_keys=ON;
