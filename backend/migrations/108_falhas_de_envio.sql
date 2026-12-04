-- 108 (Minha conta, decisoes 1 e 4 do dono em 03/12/2026; docs/adr/0029): o que a conta Microsoft recusou e o envio que
-- nao saiu por isso. Tabelas novas, so' acrescentam: nada existente muda.
--
-- conta_microsoft_recusas: a Microsoft recusou o refresh token da pessoa (`invalid_grant`). Uma linha por pessoa, com a
-- data da PRIMEIRA recusa ("Interrompido em"), ate' a conta voltar a funcionar (envio que sai, conferencia boa ou
-- conexao nova), quando a linha sai. Alimenta o ponto do avatar, o sino e a Inicio (`falhas_envio.situacao`).
CREATE TABLE IF NOT EXISTS conta_microsoft_recusas (
    usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id),
    recusada_em TEXT NOT NULL DEFAULT (datetime('now'))
);

-- envios_falhos: o e-mail que com certeza nao saiu (o Graph recusou antes do envio). Um por objeto (`tipo` + `chave`): a
-- cobranca de certidoes que tenta a cada 10 minutos soma `tentativas` na mesma linha do dia. `resolvido_em` marca quando
-- o mesmo objeto saiu depois (ou, na cobranca, quando uma rodada seguinte saiu). Nada aqui guarda token ou segredo:
-- `detalhe` e' a mensagem da falha, a mesma que a tela mostra.
CREATE TABLE IF NOT EXISTS envios_falhos (
    id INTEGER PRIMARY KEY,
    usuario_id INTEGER REFERENCES usuarios(id),
    tipo TEXT NOT NULL,
    chave TEXT NOT NULL,
    assunto TEXT,
    motivo TEXT NOT NULL CHECK (motivo IN ('reconectar', 'erro')),
    detalhe TEXT,
    contrato_id INTEGER,
    medicao_id INTEGER,
    objeto_id INTEGER,
    tentativas INTEGER NOT NULL DEFAULT 1,
    primeira_em TEXT NOT NULL DEFAULT (datetime('now')),
    ultima_em TEXT NOT NULL DEFAULT (datetime('now')),
    resolvido_em TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_envios_falhos_aberto ON envios_falhos (tipo, chave) WHERE resolvido_em IS NULL;
CREATE INDEX IF NOT EXISTS ix_envios_falhos_usuario ON envios_falhos (usuario_id, resolvido_em);
