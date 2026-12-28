-- O mesmo código pode acompanhar as duas metades do envio da nota, mesmo antes de o robô ler o número.
-- Assim como no primeiro vínculo, o protocolo é nulo quando o envio foi registrado por fora.
ALTER TABLE siga_processos ADD COLUMN par_medicao_id INTEGER REFERENCES medicoes(id);
ALTER TABLE siga_processos ADD COLUMN par_protocolo_id INTEGER REFERENCES protocolos(id);
CREATE UNIQUE INDEX IF NOT EXISTS siga_par_protocolo ON siga_processos(par_protocolo_id)
    WHERE par_protocolo_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS siga_par_externo ON siga_processos(par_medicao_id)
    WHERE par_protocolo_id IS NULL AND par_medicao_id IS NOT NULL;
