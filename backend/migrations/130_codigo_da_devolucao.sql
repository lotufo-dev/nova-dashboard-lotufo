-- O codigo da recusa (5.1.1 endereco inexistente, 5.2.2 caixa cheia): so' o de endereco tira o endereco da sugestao. Vazio nas
-- devolucoes de antes, que seguem valendo como endereco errado.
ALTER TABLE medicao_planilha_devolucoes ADD COLUMN codigo TEXT;
