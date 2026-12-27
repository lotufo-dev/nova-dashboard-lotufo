# Documentos numa página só, com a empresa como filtro e um ZIP com uma pasta por empresa

Em 03/12/2026 o dono aprovou o protótipo de Documentos no kit (`prototipos/documentos/final-kit`, decisões em
`DECISOES-DO-DONO.md`). Antes, eram três páginas (Certidões, Regularidade mensal, Garantias; #820) e uma página
por empresa (`/documentos/<id>`).

Decidimos cinco coisas.

1. **Uma página com três abas**, cada aba no próprio endereço (`/documentos`, `/documentos/regularidade`,
   `/documentos/garantias`). **A empresa é um filtro** (`?empresa=<id>`), e não uma página. O endereço antigo da
   empresa (`/documentos/3`, `/3/regularidade`, `/3/garantia`) abre a aba correspondente com o filtro, e a página avisa
   ao leitor de tela que o endereço foi redirecionado. Os avisos de documento levam à aba do assunto, filtrada pela
   empresa. O filtro de um consórcio mostra também as consorciadas.
2. **Um ZIP só, com uma pasta por empresa** (decisão 9). A janela marca as empresas e a data ("Vigentes em", que
   começa em hoje; com uma empresa filtrada, oferece o atalho para o próximo protocolo dela). Em cada pasta vão as
   exigidas da empresa entre Federal, Estadual, Municipal, FGTS e Trabalhista, se estiverem vigentes na data. A
   Falência continua fora (decisão 10b). Antes de baixar, a janela mostra o que cada empresa leva e o que fica fora, com
   o motivo: vencida, válida só até antes da data, emitida depois dela ou sem registro. Isso vem de
   `GET /api/documentos/zip/conteudo`, que usa a mesma conta do ZIP. Se o PDF de uma empresa sumiu da pasta de dados,
   só ela fica sem pasta, e a tela diz qual arquivo anexar de novo. `GET /api/documentos/zip` passou a receber
   `entidades=1,2,3` no lugar de `entidade_id`.
3. **"Ver apólice" e "Ver comprovante" (CNO)** em Garantias (decisão 12), quando o cadastro da obra tem o arquivo:
   `GET /api/documentos/obras/{id}/apolice` e `/cno`, só leitura, pelo caminho seguro da pasta de dados. A apólice sem
   vigência no cadastro aparece pelo número.
4. **O número "Cobrança automática"** mostra quando saiu a última cobrança, com quantas certidões e para quem. Mostra
   também se a de hoje deveria ter saído e não saiu: dia útil, a partir das 9h, com certidão a renovar e sem a reserva
   do dia. Isso vem de `cobranca_certidoes.situacao`, que só lê; o envio não muda. Todos os perfis veem o destinatário
   (decisão 3). Cada empresa traz o primeiro protocolo previsto entre as obras que a exigem.
   Emenda de 26/12/2026: a reserva do dia é gravada antes de o e-mail sair, então ela sozinha não vale como cobrança
   enviada. Conta como enviada só a que tem o e-mail registrado; a reserva sem registro aparece como "Não confirmada",
   aqui, no cartão E-mails automáticos, em Envios e no sino, até a lista do dia útil seguinte. O e-mail não se repete no
   mesmo dia.
5. **A falha de carga é a peça Falha do kit**, com "Tentar novamente". Os vazios são uma linha curta no lugar da
   tabela.

## Consequências

- A validade da certidão não mudou de regra (`docs/adr/0002`). O ZIP e a prévia só leem o que já está gravado.
- A Regularidade mensal fica (decisão 10), porque algum órgão ainda exige a folha do DP.
