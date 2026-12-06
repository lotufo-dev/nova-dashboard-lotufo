# Medições em três vistas, com o valor integral e sem atraso

Até 03/12/2026 a área de Medições tinha quatro leituras que se sobrepunham: a lista (a fila sem mês, #925), o Quadro
do mês (`/medicoes/quadro`, na casca antiga), o Resumo das medições (`/resumo-medicoes`, com as abas do mês, dos meses
anteriores e dos últimos 12 meses) e a matriz obra por competência, que tinha saído da Início. Quem procurava "em que
pé está a medição de outubro" tinha três lugares para olhar, com números calculados de jeitos diferentes. O protótipo
aprovado pelo dono em 03/12/2026 (`prototipos/medicoes`, #925) junta tudo numa página só.

Decidimos quatro coisas.

1. **Uma página, três vistas em abas**: a **Fila** (`/medicoes`), toda medição em aberto, agrupada por quem age
   (Lotufo, faturamento, órgão), a mais parada primeiro; o **Mês** (`/medicoes/mes?competencia=AAAA-MM`), as obras da
   competência por contratante, com a faixa das etapas que filtra a tabela (`?etapa=`), os subtotais e o CSV; e os
   **12 meses** (`/medicoes/12-meses`), a situação de cada obra em cada competência. O cabeçalho das colunas dos 12
   meses abre o Mês naquela competência.
2. **O Quadro do mês e o Resumo das medições saíram.** `/medicoes/quadro` e `/resumo-medicoes` abrem o Mês; o
   `?mes=` antigo vira `?competencia=`. A diretoria ganha Medições no menu e abre direto no Mês, onde lê os números sem
   botão de ato. As rotas `GET /api/resumo-medicoes*` do servidor ficam até a limpeza (`docs/backlog.md`).
3. **Valor integral.** Em toda a área de Medições o valor é o da medição inteira, como no boletim do órgão, e não a
   parte da Lotufo no consórcio. O Mês diz "valor integral, como no boletim" e leva ao Financeiro ("Mês a mês no
   Financeiro"), onde fica a parte da Lotufo. Na Nova medição, a obra em consórcio leva o selo "Consórcio · valores
   integrais", com a participação na dica.
4. **Sem atraso.** A tela não diz "em atraso" nem "o prazo do órgão venceu": o Pagamento é só leitura e a cobrança fica
   fora do sistema (revisão do fluxo pelo dono, 01/12/2026). O que a Fila e os 12 meses mostram é há quanto tempo a
   medição está parada no passo, em dias úteis, pintado pelo critério de 10 e 20 dias (âmbar e vermelho). Na
   linha do Protocolado do Mês, "Aguardando pagamento · em aberto há N dias", que é fato, e não cobrança.

## Opções consideradas

- **Manter o Resumo ao lado da lista**: dois números para o mesmo mês, com regras diferentes de valor (integral na
  lista, parte da Lotufo no Resumo).
- **Pôr o mês como filtro da Fila**: a Fila deixaria de mostrar o que está parado de meses anteriores, que é o que ela
  existe para mostrar.

## Consequências

- **A Nova medição sai da página da medição e vai para o kit** (`MedicaoNova.tsx`). A obra sem a planilha e carta lança a
  medição prevista na mesma página.
- **Revisão de 05/12/2026 (#952): a escolha da porta no lugar do "Já enviada ao órgão?".** Na obra com regra de espelho,
  a Nova medição abre perguntando por onde a medição começa, e a porta vai no endereço (`?porta=`): "Protocolar
  medição", "Registrar envio externo" (o envio feito por fora grava junto, na mesma gravação,
  `medicao_planilhas.registrar_com_envio`) e o escape "Emitir espelho direto" (a medição nova pelo espelho, sem
  planilha nem carta, com motivo opcional no histórico). Sem o passo Planilha e carta (MT-PAR, SES, prefeituras), as
  portas são "Registrar planilha e carta" e o espelho direto. Nas portas Protocolar e Envio externo, os documentos
  complementares do cadastro do órgão sobem na mesma gravação (tudo ou nada; o histórico grava o que faltou, sem
  travar), arrastados do computador para a linha do documento ou escolhidos em "Anexar". O Registrar abre uma janela
  de confirmação com o que vai e o que falta, sem pedir motivo. O "Já enviada ao órgão?" saiu: a resposta era a porta.
- **A contagem da Fila só aparece na aba Fila**: as outras vistas não leem a fila.
- **O critério de 10 e 20 dias** vale para a Fila, o Mês e os 12 meses; a aba Medições da página do contratante segue
  com o dela até ser redesenhada (`docs/backlog.md`).
