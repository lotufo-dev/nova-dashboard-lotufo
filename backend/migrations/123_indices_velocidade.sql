-- 123: dois indices de leitura (issue #1008, etapa 3). So' acrescenta indice; nenhuma linha muda.
--
-- Medido na producao em 16/12/2026 (perfil das rotas, banco aberto so' para leitura):
--   - a data do primeiro protocolo da nota (`medicoes.SQL_PRIMEIRO_PROTOCOLO`, subconsulta por medicao) varria
--     `medicao_protocolos` inteira para cada medicao: o unico indice da tabela e' o parcial da planilha. Custava de 65
--     a 150 ms a cada leitura das medicoes (`fechamento._medicoes`, `diretoria._medicoes`), lida de uma a duas vezes
--     por rota nas telas Inicio, Obras e Medicoes;
--   - os aditivos de reajuste de um contrato (`reajuste.aditivo_de_reajuste`, com o "nao corrigido por outro" em
--     subconsulta) varriam `aditivos` inteira, duas vezes aninhadas, a cada previsao lida: 60 ms por /api/diretoria.
CREATE INDEX IF NOT EXISTS ix_medicao_protocolos_medicao ON medicao_protocolos (medicao_id, etapa);
CREATE INDEX IF NOT EXISTS ix_aditivos_contrato ON aditivos (contrato_id, corrige_chave);
