-- 113: planilha .xlsx anexada a' resposta do orgao (issue #954, parte C; decisao do dono em 06/12/2026). So'
-- acrescenta uma tabela; nenhuma medicao existente muda.
--
-- A leitura das respostas (app/respostas_orgao.py) baixa so' o .xlsx das mensagens da conversa que o sistema enviou
-- (docs/adr/0003) e o grava aqui, pelo hash. Quando o leitor da planilha (app/leitor_planilha.py) acha o total da
-- medicao, o arquivo vira a proxima versao de `medicao_planilhas` sozinho; quando nao acha, fica aqui com o motivo,
-- e a pessoa pode usa-lo como versao pela tela. `planilha_id` e' a versao que ele virou (uma so': UNIQUE). A planilha
-- que nao foi baixada (grande demais, anexo recusado pelo Graph) fica so' com o nome e o motivo: `arquivo` e `sha256`
-- NULL, para a tela dizer por que ela nao aparece como versao.
CREATE TABLE IF NOT EXISTS medicao_resposta_planilhas (
    id INTEGER PRIMARY KEY,
    resposta_id INTEGER NOT NULL REFERENCES medicao_respostas_orgao(id),
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    nome TEXT NOT NULL,
    arquivo TEXT,
    sha256 TEXT,
    tamanho INTEGER NOT NULL CHECK (typeof(tamanho) = 'integer' AND tamanho >= 0),
    -- o total da medicao que o leitor achou (centavos), ou NULL com o motivo (do leitor, ou de nao ter baixado)
    valor_lido_centavos INTEGER CHECK (valor_lido_centavos IS NULL OR typeof(valor_lido_centavos) = 'integer'),
    motivo TEXT,
    planilha_id INTEGER UNIQUE REFERENCES medicao_planilhas(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (resposta_id, sha256)
);
CREATE INDEX IF NOT EXISTS ix_medicao_resposta_planilhas_medicao ON medicao_resposta_planilhas (medicao_id, id);
CREATE TRIGGER IF NOT EXISTS medicao_resposta_planilhas_sem_delete BEFORE DELETE ON medicao_resposta_planilhas
BEGIN
    SELECT RAISE(ABORT, 'Planilha recebida na resposta do órgão não se apaga');
END;
