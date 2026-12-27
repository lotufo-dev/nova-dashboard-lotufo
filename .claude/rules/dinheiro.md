---
paths:
  - "backend/app/dinheiro.py"
  - "backend/app/contratos.py"
  - "backend/app/paineis.py"
  - "backend/app/diretoria.py"
  - "backend/app/api_diretoria.py"
  - "backend/app/ficha_obra.py"
  - "backend/app/medicoes_mes.py"
  - "backend/app/resumo_medicoes.py"
  - "backend/app/fila_medicoes.py"
  - "backend/app/carga_medicoes.py"
  - "backend/app/correcao_medicoes.py"
  - "backend/app/medicoes.py"
  - "backend/app/api_medicoes.py"
  - "backend/app/notas*.py"
  - "backend/app/api_notas*.py"
  - "backend/app/espelho*.py"
  - "backend/app/protocolo.py"
  - "backend/app/api_protocolos.py"
  - "backend/app/reajuste.py"
  - "backend/app/aditivos.py"
  - "backend/app/frc.py"
  - "backend/app/qdop.py"
  - "backend/app/conciliacao.py"
  - "backend/app/sincronizacao_rm.py"
  - "backend/app/inicio.py"
  - "backend/app/fechamento.py"
  - "backend/app/a_receber.py"
  - "backend/app/financeiro_csv.py"
  - "frontend/src/Medic*.tsx"
  - "frontend/src/medicao.ts"
  - "frontend/src/listaMedicoes.ts"
  - "frontend/src/ObraMedicoes.tsx"
  - "frontend/src/FinanceiroFechamento.tsx"
  - "frontend/src/financeiroDados.ts"
  - "frontend/src/ObrasQdop.tsx"
  - "frontend/src/PassoPagamento.tsx"
  - "frontend/src/Notas*.tsx"
  - "frontend/src/Espelho.tsx"
  - "frontend/src/Protocolo.tsx"
  - "frontend/src/formato.ts"
---

# Dinheiro, medição e histórico

Os termos (pedido, aprovado, faturado, medido, cota, valor cheio, vínculo) estão no `GLOSSARY.md`.

- **Centavos inteiros.** Só `app/dinheiro.py` arredonda, uma vez, no fim.
- **Cheio e cota.** A medição guarda o valor cheio; a cota é derivada na leitura. O contrato também guarda o cheio (valor original e aditivos), com o percentual da cota ao lado (#1022).
- **Reajuste que desconta.** A soma ou a tela que lê o aprovado usa `medicoes.SQL_APROVADO` (com o pedido na falta dele,
  `SQL_VALOR`; na tela, `aprovadoDe`), e a que compara a execução com a nota, `medicoes.valor_do_par`. O aprovado gravado não tem
  o desconto do espelho: só serve para corrigi-lo e para o aceite da diferença.
- **Valor congela, correção é evento.** O pedido congela no envio da planilha/carta e o valor protocolado congela
  no protocolo. Corrigir é registrar um evento novo, nunca sobrescrever. O valor que veio do espelho muda gerando
  o espelho de novo; depois do protocolo, por reapresentação.
- **Nada financeiro se apaga.** A auditoria só acrescenta e grava quem fez; sem usuário, "pelo sistema".
- **Fontes de valor.** O documento assinado manda; a nota fiscal desempata; a planilha é insumo.
- **Vínculo nota ↔ medição** segue a força da prova (`docs/adr/0005`): o documento antes do valor; valor só
  exato, dentro da obra, com medição candidata única; pela saída do espelho, só nota emitida depois do envio do
  espelho e sem outra nota ativa de mesmo valor; nunca por campo preenchido por terceiros no RM, nem em carga de
  histórico ou em fechamento.
- **Recebimento** vem da baixa no RM; à mão, só o administrador, com motivo (`docs/adr/0006`).
- **O servidor valida** a transição de estado e o valor; a tela só reflete.
- **Data digitada** passa por `tempo.conferir_data_digitada`: recusa a futura, a de ano impossível (o campo do navegador lê
  "26" como o ano 26) e a anterior ao fato que a antecede. O envio da nota conta da emissão mais antiga entre todas as
  notas da medição, a cancelada inclusive (`medicoes.primeiro_envio_da_nota`): pode ter sido o da nota depois refeita. O
  recebimento à mão conta da nota ligada hoje, e não da antiga (`medicoes.limite_do_recebimento`, `docs/adr/0006`); sem
  ela, do mesmo limite do envio. O envio conta do início do período quando não há nota, quando a emissão foi digitada à mão
  (o dia errado nela barraria a data certa) e em obra de consórcio, onde a nota da empresa pode sair depois de o órgão
  pagar. Do início do período contam também a própria emissão digitada, o protocolo da correção e os da linha nova da
  carga. A planilha/carta e o boletim de antes dele só avisam, na tela e no relatório da carga e da correção.
- Teste de dinheiro leva caso de centavo ímpar e de rateio com resíduo.
