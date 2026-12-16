-- 122: o pedido do orgao atendido sem trocar a classificacao (issue #1017). So' acrescenta duas colunas vazias e quatro
-- tabelas; nenhuma resposta, medicao ou envio existente muda.
--
-- O pedido (resposta classificada "Pediu documento" ou "Pediu revisao") ficava aberto ate' o proximo envio do sistema
-- ao orgao naquela medicao. Agora ele tambem fecha:
--   - pela resposta com documento enviada pelo sistema na mesma conversa (`medicao_resposta_pedido_envios`, um e-mail
--     por linha, com a reserva atomica de `envio_reserva`; os arquivos anexados para ela em
--     `medicao_resposta_pedido_arquivos`);
--   - pela mensagem que a propria empresa mandou pelo Outlook na conversa lida, depois do pedido (decisao do dono de
--     16/12/2026: qualquer mensagem fecha). `medicao_mensagens_proprias` guarda so' quem, quando e o identificador:
--     o corpo nao e' gravado (docs/adr/0003);
--   - pelo "Respondi por fora" (`medicao_pedidos_fora`), com o dia e quem registrou.
-- "Reabrir" grava `reaberta_em`: so' o que veio depois dele fecha o pedido de novo. Nada disso se apaga.
ALTER TABLE medicao_respostas_orgao ADD COLUMN reaberta_em TEXT;
ALTER TABLE medicao_respostas_orgao ADD COLUMN reaberta_por INTEGER REFERENCES usuarios(id);

CREATE TABLE IF NOT EXISTS medicao_mensagens_proprias (
    id INTEGER PRIMARY KEY,
    conversa_id TEXT NOT NULL,
    mensagem_id TEXT NOT NULL UNIQUE,
    remetente TEXT NOT NULL,
    enviada_em TEXT NOT NULL,
    lida_por INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
-- a copia em Enviados do e-mail do sistema aparece na conversa e nao conta como mensagem do Outlook
CREATE INDEX IF NOT EXISTS ix_envios_mensagem_id ON envios (mensagem_id);
CREATE INDEX IF NOT EXISTS ix_medicao_mensagens_proprias_conversa ON medicao_mensagens_proprias (conversa_id, enviada_em);

CREATE TABLE IF NOT EXISTS medicao_pedidos_fora (
    id INTEGER PRIMARY KEY,
    resposta_id INTEGER NOT NULL REFERENCES medicao_respostas_orgao(id),
    respondido_em TEXT NOT NULL CHECK (respondido_em GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    usuario_id INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_medicao_pedidos_fora_resposta ON medicao_pedidos_fora (resposta_id, criado_em);
CREATE TRIGGER IF NOT EXISTS medicao_pedidos_fora_sem_delete BEFORE DELETE ON medicao_pedidos_fora
BEGIN
    SELECT RAISE(ABORT, 'Registro da resposta por fora não se apaga');
END;

CREATE TABLE IF NOT EXISTS medicao_resposta_pedido_envios (
    id INTEGER PRIMARY KEY,
    resposta_id INTEGER NOT NULL REFERENCES medicao_respostas_orgao(id),
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    envio_id INTEGER REFERENCES envios(id),
    envio_reservado_em TEXT,
    envio_reservado_por INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_medicao_resposta_pedido_aberto ON medicao_resposta_pedido_envios (resposta_id)
    WHERE envio_id IS NULL;
CREATE TRIGGER IF NOT EXISTS medicao_resposta_pedido_envios_sem_delete BEFORE DELETE ON medicao_resposta_pedido_envios
BEGIN
    SELECT RAISE(ABORT, 'Envio da resposta ao pedido não se apaga');
END;

CREATE TABLE IF NOT EXISTS medicao_resposta_pedido_arquivos (
    id INTEGER PRIMARY KEY,
    resposta_id INTEGER NOT NULL REFERENCES medicao_respostas_orgao(id),
    nome TEXT NOT NULL,
    arquivo TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    tamanho INTEGER NOT NULL CHECK (typeof(tamanho) = 'integer' AND tamanho >= 0),
    usuario_id INTEGER REFERENCES usuarios(id),
    envio_id INTEGER REFERENCES envios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_medicao_resposta_pedido_arquivos ON medicao_resposta_pedido_arquivos (resposta_id, id);
-- o arquivo ainda nao enviado sai da lista com "Tirar"; o enviado fica como historia do e-mail
CREATE TRIGGER IF NOT EXISTS medicao_resposta_pedido_arquivos_enviado_fica BEFORE DELETE ON medicao_resposta_pedido_arquivos
WHEN OLD.envio_id IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'Arquivo já enviado não se apaga');
END;
