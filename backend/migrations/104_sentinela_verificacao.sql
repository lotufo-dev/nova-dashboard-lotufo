-- 104 (Administracao > Monitoramento, decisao 4 do dono em 03/12/2026): a hora da ultima verificacao da sentinela,
-- para o cartao Seguranca avisar quando ela parar (mais de 15 minutos sem verificar, tres rodadas perdidas). Tabela
-- propria de uma linha: a `sentinela_ponto` (migracao 063) tem gatilhos conferidos pela seguranca e nao muda. A
-- rodada regrava a linha a cada 5 minutos, na mesma transacao do ponto e dos achados.
CREATE TABLE IF NOT EXISTS sentinela_verificacao (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    verificado_em TEXT NOT NULL
);
