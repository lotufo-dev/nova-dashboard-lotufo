# Em aberto numa conta só, e o Financeiro no lugar de Em aberto e Fechamento

Até 03/12/2026 o sistema tinha dois números para o dinheiro que falta entrar: o "em aberto" do Fechamento e da página
Em aberto (pela competência, pelo valor bruto da nota) e o "a receber" da Início e da lista de Obras (pelos títulos do
RM, `docs/adr/0006`). As duas páginas também separavam o que ficava à parte de jeitos diferentes: a página Em aberto
contava o anterior a 2025 só por contratante, e o Fechamento ainda punha no mês a nota que o RM tinha deixado de
informar, que o Início já tirava do total.

Ao aprovar o protótipo do Financeiro (as abas Em aberto e Fechamento numa página só), o dono decidiu que **o Em aberto
é uma conta só, a mesma em todas as telas**, e que nenhuma tela fala de atraso: sem "Pagamento em atraso", sem prazo do
órgão e sem data esperada. O tempo parado no Pagamento é só a contagem de dias úteis desde o primeiro protocolo.

Decidimos cinco coisas.

1. **A regra do Em aberto** (`fechamento.em_aberto(conn, contrato_id=None)`, a única): soma, na cota, pelo valor bruto
   da nota e no mês de competência da medição, (a) a nota protocolada não paga (a paga em parte, pelo que falta nos
   títulos), (a') o repasse sem baixa e (b) a medição protocolada sem nota vinculada, das competências de 2025 em
   diante, inclusive a de ano futuro: os anos vão de 2025 ao corrente, pelo relógio do servidor (`fechamento.anos`), e
   a competência de um ano ainda não coberto conta no total, nunca some. Fica **à parte, fora do total**, pela regra do `docs/adr/0006`: a nota de cobrança sem medição vinculada, a
   competência anterior a 2025 (nota a nota) e o que o RM deixou de informar (`diretoria.sem_atualizacao_do_rm`). A
   linha que é anterior a 2025 e também sem atualização conta como sem atualização.
2. **O Fechamento usa a mesma regra no mês.** O em aberto de cada competência é a soma das linhas do total daquela
   competência, ao centavo; o que o RM deixou de informar passa para `sem_atualizacao_centavos` do mês, e protocolado
   menos recebido continua fechando (em aberto + sem atualização). Na nota, o em aberto e o sem atualização ficam
   separados; a medição cujas únicas notas abertas são essas tem a situação própria ("Sem atualização do RM desde
   dd/mm"), o CSV do Fechamento traz a coluna "Sem atualização do RM (R$)" e a tela diz essa parte no mês e no ano.
   O Protocolado de uma competência sai de
   `fechamento.protocolado_das_competencias(conn, competencias, contratos_ids=None)`.
3. **Quem usa.** O Financeiro (as duas abas, `a_receber.py` e `fechamento.py`) e as duas exportações CSV
   (`financeiro_csv.py`) e o passo Pagamento da página da medição (`fechamento.em_aberto_por_medicao`, com o líquido dos
   títulos embaixo, "a entrar na conta"). A lista de Obras e a página da obra adotam `fechamento.em_aberto_por_obra` quando forem
   refeitas no kit, na próxima onda; até lá, o "a receber" delas (`diretoria.a_receber_na_cota`) continua como no
   `docs/adr/0006`, e a regra `paineis.md` diz isso. **Ainda fora da conta única, até a onda 2:** a lista de Obras, a
   página da obra e o a receber antigo do `/api/inicio` (o número da Início).
4. **O Pagamento nunca é crítico.** `fila_medicoes._parada` perdeu a data esperada, o prazo do órgão e a marca "além do
   prazo": no passo Pagamento, o protocolo de hoje é feito e o resto em andamento. A fila de Medições, o Resumo das
   medições e o Em aberto leem a mesma coisa. O prazo do órgão (`docs/adr/0007`) continua calculado para quem ainda o
   usa fora das telas de cobrança (a lista de Obras), sem virar alerta.
5. **Uma página Financeiro** (`/financeiro`, aba Em aberto; `/financeiro/fechamento`, aba Fechamento). Os endereços
   antigos `/a-receber`, `/fechamento`, `/fechamento/comparacao` e a aba Em aberto da página do contratante levam para
   ela, com o recorte que tinham. O par sugerido (nota sem medição × medição sem nota, na obra com exatamente uma de
   cada) é só sugestão: nada se liga sozinho (`docs/adr/0005`).

## Opções consideradas

- **Manter os dois números com dois rótulos** (o `docs/adr/0006`): a diretoria via dois valores para a mesma pergunta,
  e a diferença entre eles precisava de uma frase de explicação que o dono já tinha tirado da tela.
- **Trocar já o número da Início e da lista de Obras**: mudaria telas que esta onda não redesenha, sem o teste de cada
  uma; fica para quando elas entrarem no kit.
