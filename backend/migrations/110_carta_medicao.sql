-- 110: texto da carta de medicao por contrato (issue #953). `carta_medicao` do contrato no cadastro: mapa JSON com o
-- jeito de o reajuste ir (junto, carta_separada, email_separado, sem_carta), o destinatario, o "A/C", a referencia, o
-- vocativo e ate' tres textos (medicao, reajuste, medicao_reajuste). NULL = contrato sem texto cadastrado: o passo
-- "Planilha e carta" segue pedindo a carta pronta e assinada. So' acrescenta. Ver app/cartas_medicao.py.
ALTER TABLE contratos ADD COLUMN carta_medicao TEXT;
