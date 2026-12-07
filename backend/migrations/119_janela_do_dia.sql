-- 119: a janela do primeiro acesso do dia (issue #957, P18, decisao do dono de 05/12/2026). So' acrescenta.
--
-- Guarda, por pessoa, o instante (UTC) do ultimo acesso que a janela contou. No primeiro acesso de um dia (fuso de
-- Cuiaba), a janela mostra o que entrou em "Acoes pendentes" desde esse instante; o acesso passa a contar dali.
-- Sem linha (a primeira vez da pessoa), nada se mostra: so' se grava o instante.
CREATE TABLE IF NOT EXISTS janela_do_dia (
    usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id),
    ultimo_acesso_em TEXT NOT NULL
);
