-- 125: certidao municipal de Varzea Grande (issue #1083). Tipo proprio, ao lado da de Cuiaba: a obra com nota emitida
-- em Varzea Grande exige a dela no pacote, e as duas nao se substituem (a vigente e' por empresa e tipo). Nasce fora
-- do padrao (aplicavel_por_padrao=0): quem a exige e' o cadastro do orgao ou do contrato (`documentos_medicao`).
-- Um tipo de mesmo nome criado a' mao (certidoes.criar_tipo, sem chave) ganha a chave, em vez de o INSERT ser
-- ignorado pelo UNIQUE (nome, jurisdicao) e o tipo ficar sem linha.
UPDATE certidao_tipos SET chave='municipal_vg', emissor='Prefeitura de Várzea Grande'
 WHERE nome='Certidão Negativa de Débitos Unificada (Prefeitura de Várzea Grande)' AND jurisdicao='municipal'
   AND chave IS NULL AND NOT EXISTS (SELECT 1 FROM certidao_tipos WHERE chave='municipal_vg');
INSERT OR IGNORE INTO certidao_tipos (nome, jurisdicao, emissor, aplicavel_por_padrao, chave, link_emissao) VALUES
 ('Certidão Negativa de Débitos Unificada (Prefeitura de Várzea Grande)', 'municipal', 'Prefeitura de Várzea Grande', 0,
  'municipal_vg', NULL);
