# A página da obra no kit: carta enviada por fora e resposta do órgão à prorrogação

Em 03/12/2026 o dono aprovou o protótipo da tela Obra no kit (`prototipos/obra/final-kit`) e, com ele, a lista de
Obras com o contratante como filtro. A mudança entrou na PR 937. Este registro foi escrito depois do merge, na PR de
Documentos, porque o código já apontava para ele.

Decidimos quatro coisas.

1. **A página do contratante sai.** O endereço antigo (`/obras/contratante/<chave>` e as abas dele) abre a lista de
   Obras no chip do contratante (`/obras?contratante=<chave>`). O Em aberto da obra vem em leitura própria, `GET
   /api/contratos/{id}/em-aberto`, pela mesma conta do Financeiro (`docs/adr/0023`). Até 26/12/2026 ele vinha no
   cabeçalho, e o nome da obra esperava uma conta que percorre as medições de todas as obras.
2. **A carta que saiu fora do sistema pode ser registrada** (decisão 7 do dono): pedido de prorrogação, comunicação de
   conclusão e pleito de reajuste. O registro põe o pleito em "enviado" na data informada, com o meio (e-mail,
   protocolo no órgão, SIGA/SEI), o número do protocolo e o PDF opcional. Nenhum e-mail sai. A migração 106 só
   acrescenta colunas em `pleitos`; `envio_id` fica nulo.
3. **A resposta do órgão ao pedido de prorrogação tem tabela própria** (migração 107, `prorrogacao_respostas`). O
   indeferido encerra o pedido: o aviso do prazo e o "Solicitar prorrogação" voltam. O deferido fica registrado, e o
   pedido continua à espera do termo aditivo no cadastro. "Sem efeito" anula a resposta registrada por engano. Nada se
   altera nem se apaga: corrigir é registrar outra resposta, e vale a mais recente. Não foi reaproveitada a
   `pleito_respostas` do reajuste, porque ela exige texto e não tem "deferido", e reconstruí-la mexeria nos gatilhos.
4. **As abas da obra são da própria página** (Visão geral, Medições, Prazos e reajuste, Contrato, Documentos). O que
   ainda não foi refeito no kit aparece dentro dela como ilha da identidade antiga (`.ta-legado`).

## Consequências

- O endereço antigo do contratante continua funcionando, mas sem página própria.
- Corrigir uma resposta da prorrogação é sempre registrar outra. O histórico não perde linha.
