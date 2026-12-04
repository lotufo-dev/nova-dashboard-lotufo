-- 106: carta enviada fora do sistema (pedido de prorrogacao, comunicacao de conclusao e pleito de reajuste), decisao 7
-- do dono na tela Obra (03/12/2026, `docs/adr/0027`). So' acrescenta colunas em `pleitos`; nenhuma linha muda.
--
-- O registro do envio externo poe o pleito em 'enviado' com `enviado_em` = a data informada (o desfecho conta dela,
-- como no envio pelo sistema) e guarda aqui o meio, o numero do protocolo, o PDF opcional e quem registrou. `envio_id`
-- fica nulo: nenhum e-mail saiu pelo sistema. Valores de meio: 'email', 'protocolo' (no orgao) e 'siga_sei'.
ALTER TABLE pleitos ADD COLUMN envio_externo_meio TEXT CHECK (envio_externo_meio IS NULL OR envio_externo_meio IN ('email','protocolo','siga_sei'));
ALTER TABLE pleitos ADD COLUMN envio_externo_protocolo TEXT;
ALTER TABLE pleitos ADD COLUMN envio_externo_arquivo TEXT;
ALTER TABLE pleitos ADD COLUMN envio_externo_sha256 TEXT;
ALTER TABLE pleitos ADD COLUMN envio_externo_por INTEGER REFERENCES usuarios(id);
ALTER TABLE pleitos ADD COLUMN envio_externo_registrado_em TEXT;
