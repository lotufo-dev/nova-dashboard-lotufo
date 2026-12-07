-- 115: as certidoes escolhidas para o envio da nota (issue #956, P19 da issue #950, decisao do dono).
--
-- Antes de montar o e-mail da nota, a pessoa escolhe as certidoes que vao: vem marcadas as exigidas que existem, e ela
-- desmarca qualquer uma, sem motivo, ou marca outra disponivel. A certidao vencida pode ir, com alerta na janela de
-- confirmacao (docs/adr/0002, emenda de 07/12/2026).
-- `certidoes_selecao`: o que a pessoa mudou da escolha padrao (JSON {"fora": [exigidas desmarcadas], "dentro": [outras
-- marcadas]}, chaves "<entidade_id>:<tipo>"); a exigida anexada depois entra marcada. NULL e' a escolha padrao (as
-- exigidas disponiveis), e vale para os protocolos que ja' existem.
-- `montado_certidoes`: o que o pacote montado levou dentro do PDF (JSON, uma entrada por certidao, com a chave, o id, a
-- empresa, o tipo, a emissao e a validade), para o envio mostrar o que vai, dizer qual vai vencida e pedir montar de
-- novo quando a escolha muda ou uma certidao e' renovada depois da montagem. NULL: montado antes desta migracao, ou
-- orgao sem certidao dentro do PDF. So' acrescenta.
ALTER TABLE protocolos ADD COLUMN certidoes_selecao TEXT;
ALTER TABLE protocolos ADD COLUMN montado_certidoes TEXT;
