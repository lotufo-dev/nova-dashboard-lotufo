-- 109 (Licitacoes no kit, decisao 2 do dono em 03/12/2026; docs/adr/0030): o descarte pelo motivo "Outro" guarda o
-- texto curto que a pessoa escreveu ("Qual e' o motivo?", ate' 120 caracteres). So' acrescenta uma coluna opcional;
-- nenhuma linha muda. O descarte espelhado do radar fica sem texto.
ALTER TABLE lic_descartes ADD COLUMN motivo_texto TEXT CHECK (motivo_texto IS NULL OR length(motivo_texto) <= 120);
