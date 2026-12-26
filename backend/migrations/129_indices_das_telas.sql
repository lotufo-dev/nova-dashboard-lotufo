-- 129: seis indices de leitura (velocidade, 26/12/2026). So' acrescenta indice; nenhuma linha muda. Sem ANALYZE, de
-- proposito: com estatistica o SQLite reescolheria o plano de todas as consultas, e aqui so' mudam as de baixo.
--
-- Medido num banco inventado do tamanho da producao (22 obras, 689 medicoes), um indice de cada vez, em instrucoes do
-- processador por pedido. Cada consulta percorria a tabela inteira, quase todas varias vezes na mesma tela:
--   - a nota de cada PDF (`notas.documentos_inativos`, `protocolo._docs_nota`), 216 vezes nos envios de uma obra de
--     consorcio: um terco do pedido, e 40% do das notas a enviar;
--   - os e-mails de uma medicao (a chave de `envio_medicoes` comeca pelo envio) e os anexos deles (`planilha_envio`):
--     juntos, 47% da leitura da medicao em analise;
--   - as respostas do orgao pelo e-mail que as trouxe (`respostas_orgao._DA_MEDICAO`), uma vez por medicao da obra: 4%;
--   - a auditoria por ato e data: os envios de Administracao, o monitoramento, o sino do administrador e o ultimo
--     acesso de cada conta, de 27% a 55%, e um custo que crescia sozinho: `audit_log` ganha linha a cada gravacao;
--   - os documentos de cada espelho da obra (`espelhos._arquivos`): 15%.
CREATE INDEX IF NOT EXISTS ix_notas_fiscais_documento ON notas_fiscais (documento_id);
CREATE INDEX IF NOT EXISTS ix_envio_medicoes_medicao ON envio_medicoes (medicao_id);
CREATE INDEX IF NOT EXISTS ix_envio_anexos_envio ON envio_anexos (envio_id);
CREATE INDEX IF NOT EXISTS ix_medicao_respostas_orgao_envio ON medicao_respostas_orgao (envio_id);
CREATE INDEX IF NOT EXISTS ix_audit_log_acao ON audit_log (acao, criado_em);
CREATE INDEX IF NOT EXISTS ix_medicao_documentos_espelho ON medicao_documentos (espelho_id);
