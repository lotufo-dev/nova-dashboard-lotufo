-- 117: a resposta do orgao avisa todos que operam medicoes, nao so' quem enviou (issue #957, P26, decisao do dono de
-- 05/12/2026). O "visto" passa a ser de cada pessoa: uma linha por resposta e pessoa que a viu. So' acrescenta.
--
-- `medicao_respostas_orgao.vista_em` (#654) era o visto de quem enviou; fica como esta' e deixa de ser lido.
-- As respostas anteriores a esta migracao contam como vistas por todos, menos a que quem enviou ainda nao tinha visto
-- (ela continua avisando so' essa pessoa, como antes). Pessoa cadastrada depois nao recebe aviso de resposta anterior
-- ao cadastro dela (`respostas_orgao.nao_vistas`).
CREATE TABLE IF NOT EXISTS medicao_respostas_vistas (
    resposta_id INTEGER NOT NULL REFERENCES medicao_respostas_orgao(id),
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
    vista_em TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (resposta_id, usuario_id)
);

INSERT OR IGNORE INTO medicao_respostas_vistas (resposta_id, usuario_id, vista_em)
SELECT r.id, u.id, COALESCE(r.vista_em, r.criado_em)
FROM medicao_respostas_orgao r JOIN envios e ON e.id = r.envio_id CROSS JOIN usuarios u
WHERE NOT (r.vista_em IS NULL AND u.id = e.usuario_id);
