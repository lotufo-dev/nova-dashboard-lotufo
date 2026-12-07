-- 118: a resposta do orgao classificada com um clique (issue #957, P13, decisao do dono de 05/12/2026). So' acrescenta.
--
-- O sistema nao adivinha o sentido da resposta: quem opera escolhe pediu documento, pediu revisao, aprovou, informou
-- protocolo, nada a fazer ou outros. "Outros" leva texto livre e qualquer arquivo de resposta
-- (`medicao_resposta_arquivos`). Trocar a classificacao e' permitido: a ultima vale e cada troca fica na auditoria.
-- O pedido (documento ou revisao) fica aberto ate' o proximo envio do sistema ao orgao naquela medicao ou ate' a troca
-- da classificacao (`respostas_orgao.pedidos_abertos`), e poe a medicao "com a Lotufo" na fila.
ALTER TABLE medicao_respostas_orgao ADD COLUMN classificacao TEXT CHECK (classificacao IS NULL OR classificacao IN
    ('pediu_documento', 'pediu_revisao', 'aprovou', 'informou_protocolo', 'nada_a_fazer', 'outros'));
ALTER TABLE medicao_respostas_orgao ADD COLUMN classificacao_texto TEXT;
ALTER TABLE medicao_respostas_orgao ADD COLUMN classificada_por INTEGER REFERENCES usuarios(id);
ALTER TABLE medicao_respostas_orgao ADD COLUMN classificada_em TEXT;
-- o documento do "Outros" vigente: trocar a classificacao e voltar a "Outros" nao traz de volta o de antes (ele fica
-- gravado em medicao_resposta_arquivos e na auditoria)
ALTER TABLE medicao_respostas_orgao ADD COLUMN classificacao_arquivo_id INTEGER;

CREATE TABLE IF NOT EXISTS medicao_resposta_arquivos (
    id INTEGER PRIMARY KEY,
    resposta_id INTEGER NOT NULL REFERENCES medicao_respostas_orgao(id),
    nome TEXT NOT NULL,
    arquivo TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    tamanho INTEGER NOT NULL CHECK (typeof(tamanho) = 'integer' AND tamanho > 0),
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_medicao_resposta_arquivos_resposta ON medicao_resposta_arquivos (resposta_id, id);
CREATE TRIGGER IF NOT EXISTS medicao_resposta_arquivos_sem_delete BEFORE DELETE ON medicao_resposta_arquivos
BEGIN
    SELECT RAISE(ABORT, 'Arquivo da resposta do órgão não se apaga');
END;
