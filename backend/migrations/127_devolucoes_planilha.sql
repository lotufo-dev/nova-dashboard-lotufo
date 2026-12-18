-- Uma tentativa devolvida sai da reserva da versao, mas continua no historico.
CREATE TABLE IF NOT EXISTS medicao_planilha_devolucoes (
    envio_id INTEGER PRIMARY KEY REFERENCES envios(id),
    planilha_id INTEGER NOT NULL REFERENCES medicao_planilhas(id),
    resposta_id INTEGER NOT NULL UNIQUE REFERENCES medicao_respostas_orgao(id),
    numero_oficio TEXT,
    justificativa TEXT,
    destinatario TEXT NOT NULL,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_devolucoes_planilha ON medicao_planilha_devolucoes (planilha_id, envio_id);
