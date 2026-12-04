-- 107: resposta do orgao ao pedido de prorrogacao (decisao do dono de 03/12/2026, pedidos comuns, tela Obra;
-- `docs/adr/0027`). So' acrescenta (uma tabela, um indice e dois gatilhos).
--
-- Tabela propria, e nao a `pleito_respostas` (075) reconstruida: a do reajuste exige texto de 10 caracteres e nao tem
-- 'deferido' no CHECK, e reconstrui-la mexeria nos dois gatilhos e nas respostas ja' gravadas do reajuste. Aqui o texto
-- e o documento sao opcionais (a janela os pede como opcionais).
-- 'indeferido' encerra o pedido (`prazos._pedido_em_curso` deixa de ve-lo: volta o aviso do prazo e o "Solicitar
-- prorrogacao"); 'deferido' fica registrado e o pedido continua esperando o termo aditivo no cadastro; 'sem_efeito'
-- anula a resposta registrada por engano. Evento: nunca se altera nem se apaga; a correcao e' resposta nova que aponta
-- a corrigida em `corrige_resposta_id`, e vale a mais recente.
CREATE TABLE IF NOT EXISTS prorrogacao_respostas (
    id INTEGER PRIMARY KEY,
    pleito_id INTEGER NOT NULL REFERENCES pleitos(id),
    resultado TEXT NOT NULL CHECK (resultado IN ('indeferido','deferido','sem_efeito')),
    data TEXT NOT NULL CHECK (data GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
    documento TEXT,
    texto TEXT,
    corrige_resposta_id INTEGER REFERENCES prorrogacao_respostas(id),
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_prorrogacao_respostas_pleito ON prorrogacao_respostas (pleito_id, id);

CREATE TRIGGER IF NOT EXISTS prorrogacao_respostas_sem_update BEFORE UPDATE ON prorrogacao_respostas
BEGIN
    SELECT RAISE(ABORT, 'Resposta do órgão ao pedido de prorrogação é evento: não se altera (registre uma nova)');
END;
CREATE TRIGGER IF NOT EXISTS prorrogacao_respostas_sem_delete BEFORE DELETE ON prorrogacao_respostas
BEGIN
    SELECT RAISE(ABORT, 'Resposta do órgão ao pedido de prorrogação é evento: não se apaga');
END;
