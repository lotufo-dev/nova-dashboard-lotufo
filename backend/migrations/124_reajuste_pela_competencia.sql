-- 124 (issue #959): o reajuste de mesmo nº se distingue pela competencia. A medicao de reajuste se liga a' principal
-- pelo nº e pela competencia (`medicoes.outra_metade`, `_par_do_boletim`, cartas, congelamento, protocolo), mas o UNIQUE
-- (contrato_id, numero, tipo) deixava um reajuste so' por nº: com o Projeto e a Execucao da mesma obra em series de
-- nº proprias, o reajuste nº N do Projeto de 03/2026 recusava o reajuste nº N da Execucao de 11/2026, sem saida pela
-- tela. Daqui em diante:
--   - execucao e projeto: um por contrato, nº e tipo, como antes (`medicoes_numero_tipo`);
--   - reajuste: um por contrato, nº e competencia (`medicoes_reajuste_numero_competencia`).
-- Cancelada e desistida continuam ocupando a chave (o banco nao apaga medicao), como no UNIQUE de antes.
--
-- O UNIQUE da tabela so' sai reconstruindo `medicoes`, pela receita da 042 e da 078 (criar a nova, copiar, apagar a
-- antiga, renomear), com foreign_keys OFF so' durante o script: as filhas referenciam `medicoes` pelo NOME e voltam a
-- valer quando a nova assume o nome. Mesmas colunas, na mesma ordem e com os mesmos CHECK; nenhuma linha muda de valor
-- nem de estado. O DROP TABLE nao dispara o gatilho de DELETE (o SQLite nao roda gatilho no DELETE implicito do DROP);
-- os dois gatilhos da tabela (087 e 105) sao recriados no fim, iguais.
--
-- Reexecutavel: a `_nova` e' apagada antes de recriar (residuo de execucao interrompida nao impede a proxima).
-- Atomica: tudo depois do PRAGMA roda numa transacao so'; se o processo cair entre o DROP e o RENAME, nada fica
-- gravado e `medicoes` continua inteira.
PRAGMA foreign_keys=OFF;
BEGIN;

DROP TABLE IF EXISTS medicoes_nova;
CREATE TABLE medicoes_nova (
    id INTEGER PRIMARY KEY,
    contrato_id INTEGER NOT NULL REFERENCES contratos(id),
    numero INTEGER NOT NULL CHECK (numero >= 1),
    tipo TEXT NOT NULL CHECK (tipo IN ('execucao','projeto','reajuste')),
    competencia TEXT NOT NULL CHECK (competencia GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
    estado TEXT NOT NULL DEFAULT 'prevista'
        CHECK (estado IN ('prevista','planilha_gerada','planilha_enviada','boletim_recebido',
                          'espelho_gerado','espelho_enviado','nota_emitida',
                          'protocolada','nf_emitida','recebida','cancelada','desistida')),
    valor_protocolado_centavos INTEGER CHECK (valor_protocolado_centavos >= 0 OR tipo = 'reajuste'),
    valor_protocolado_origem TEXT CHECK (valor_protocolado_origem IN ('detectado','aceito','manual','espelho')),
    valor_atestado_centavos INTEGER CHECK (valor_atestado_centavos >= 0 OR tipo = 'reajuste'),
    valor_atestado_origem TEXT CHECK (valor_atestado_origem IN ('detectado','aceito','manual')),
    motivo_represamento TEXT,
    congelada INTEGER NOT NULL DEFAULT 0,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    atestado_em TEXT,
    nf_emitida_em TEXT,
    recebida_em TEXT,
    espelho_em TEXT,
    espelho_origem TEXT CHECK (espelho_origem IN ('detectado','aceito','manual')),
    nota_emitida_em TEXT,
    final INTEGER NOT NULL DEFAULT 0,
    final_em TEXT,
    envio_origem TEXT CHECK (envio_origem IN ('sistema','externo')),
    envio_externo_em TEXT,
    envio_externo_obs TEXT,
    periodo_inicio TEXT,
    periodo_fim TEXT,
    planilha_enviada_em TEXT,
    planilha_envio_origem TEXT CHECK (planilha_envio_origem IN ('sistema','externo')),
    numero_orgao INTEGER CHECK (numero_orgao IS NULL OR (typeof(numero_orgao) = 'integer' AND numero_orgao >= 1)),
    data_base_mes TEXT,
    ciclo INTEGER,
    baixa_em TEXT,
    baixa_por INTEGER REFERENCES usuarios(id),
    baixa_motivo TEXT
);
INSERT INTO medicoes_nova (id, contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos,
    valor_protocolado_origem, valor_atestado_centavos, valor_atestado_origem, motivo_represamento,
    congelada, criado_em, atestado_em, nf_emitida_em, recebida_em, espelho_em, espelho_origem,
    nota_emitida_em, final, final_em, envio_origem, envio_externo_em, envio_externo_obs,
    periodo_inicio, periodo_fim, planilha_enviada_em, planilha_envio_origem, numero_orgao,
    data_base_mes, ciclo, baixa_em, baixa_por, baixa_motivo)
  SELECT id, contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos,
    valor_protocolado_origem, valor_atestado_centavos, valor_atestado_origem, motivo_represamento,
    congelada, criado_em, atestado_em, nf_emitida_em, recebida_em, espelho_em, espelho_origem,
    nota_emitida_em, final, final_em, envio_origem, envio_externo_em, envio_externo_obs,
    periodo_inicio, periodo_fim, planilha_enviada_em, planilha_envio_origem, numero_orgao,
    data_base_mes, ciclo, baixa_em, baixa_por, baixa_motivo
  FROM medicoes;
DROP TABLE medicoes;
ALTER TABLE medicoes_nova RENAME TO medicoes;

CREATE UNIQUE INDEX medicoes_numero_tipo ON medicoes (contrato_id, numero, tipo) WHERE tipo <> 'reajuste';
-- os parciais nao servem a' busca por `tipo=?` (o SQLite nao prova o WHERE deles): o indice do UNIQUE antigo volta,
-- sem unicidade, para a busca por contrato, nº e tipo nao virar varredura da tabela
CREATE INDEX medicoes_contrato_numero_tipo ON medicoes (contrato_id, numero, tipo);
CREATE UNIQUE INDEX medicoes_reajuste_numero_competencia ON medicoes (contrato_id, numero, competencia)
    WHERE tipo = 'reajuste';

CREATE TRIGGER medicoes_sem_delete BEFORE DELETE ON medicoes
BEGIN
    SELECT RAISE(ABORT, 'Medição não se apaga');
END;
CREATE TRIGGER medicoes_baixa_sai_da_prevista AFTER UPDATE OF estado ON medicoes
WHEN OLD.estado = 'prevista' AND NEW.estado <> 'prevista' AND OLD.baixa_em IS NOT NULL
BEGIN
    UPDATE medicoes SET baixa_em = NULL, baixa_por = NULL, baixa_motivo = NULL WHERE id = NEW.id;
END;

COMMIT;
PRAGMA foreign_keys=ON;
