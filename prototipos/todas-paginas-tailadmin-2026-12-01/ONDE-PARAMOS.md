# Onde paramos (01/12/2026)

Redesenho de todas as telas na identidade TailAdmin. Tudo aqui é protótipo com dado fictício; nada disso está no
código do produto.

## O que existe

- Início: ramo `claude/inicio-tailadmin` (código da tela, no GitHub, sem PR).
- Lista de Medições: ramo `claude/medicoes-tailadmin-27d534` (rota `GET /api/medicoes/lista` e a tela, sobre o ramo
  da Início, sem PR). Especificação aprovada na issue 923.
- Página da medição: protótipo em `prototipos/medicao-pagina-tailadmin-2026-11-30/`, referência Single Transaction,
  cinco passos (o passo Pagamento saiu por decisão do dono). Aguarda aprovação.
- As outras 24 telas: protótipo nesta pasta (`prototipo/index.html`, troca de página pelo menu ou por `#id`). A
  referência de cada uma foi escolhida na sessão por delegação do dono, que pode trocar. A análise de cada tela está
  em `paginas/<id>.md`; como montar e conferir está em `KIT.md`.
- Ficam só na máquina, fora do git: `capturas/`, `referencias/` (páginas medidas do TailAdmin) e o protótipo v4 da
  lista de Medições com objetos de contrato reais (`prototipos/medicoes-tailadmin-2026-11-30/`).

## Fluxo das Medições revisto (01/12/2026, à noite)

O dono pediu uma análise crítica do fluxo da área Medições que ignorasse as regras e decisões dele. Ela foi feita por
uma sessão sem contexto e conferida contra as telas. Ele viu o antes e o depois de quatro telas e aprovou todas.

- **Lista de Medições**: vira uma fila sem mês, agrupada por quem age (Lotufo, faturamento, órgão), com a coluna
  "Parada há" e a mais parada primeiro. Só a Lotufo tem botão, com o nome do ato. Saem os três cartões, a coluna
  Situação e a aba Meses anteriores; as concluídas ficam numa linha recolhida; "Protocolado" vira "Pedido". Isso
  substitui as três situações Pendente/Enviada/Aprovada da issue 923. Protótipo: `../medicoes-revisto-2026-12-01/lista.html`.
- **Página da medição**: o título é a medição, e o caminho leva à obra. "Registrar boletim" e "Registrar pedido de
  revisão" ficam no painel do passo. "Mais ações" fica só com exceções; DocuSign e assinados vêm depois do boletim.
  O aviso traz o ato que resolve. O Resumo mostra só período, pedido, aprovado e processo SIGA (link). Os passos
  futuros não abrem, e **Pagamento volta como último passo, só para leitura**. Protótipo:
  `../medicoes-revisto-2026-12-01/medicao.html`. O `#medicao` desta pasta e o protótipo de
  `medicao-pagina-tailadmin-2026-11-30/` ficam como versão anterior.
- **Envio da nota** (`#envio-nota`): é o passo 5 da medição. Uma lista só de anexos, com "Anexar" na linha; o texto do
  e-mail cita só o que vai anexado; o botão fica travado dizendo o que falta, com "Enviar sem ela, com justificativa"
  como saída.
- **Nova medição** (`#nova-medicao`): sem a barra de passos; período a partir do dia seguinte ao fim da anterior;
  "Nº no órgão" sob demanda; data-base do contrato; "Saldo a executar".

As análises `paginas/envio-nota.md` e `paginas/nova-medicao.md` descrevem a versão anterior.

## Esperando o dono

- Aprovar o protótipo da página da medição: feito em 01/12, na versão revista (acima).
- Ver as 24 telas e dizer o que muda em cada uma.
- Onde fica "Registrar recebimento" sem o passo Pagamento. Proposta: menu da linha na Em aberto e "Mais ações" da
  medição.
- Envio da nota como página própria (proposta) ou dentro do passo, como hoje.
- Resumo das medições: tirar a faixa de valores que repete o cabeçalho das colunas (proposta).
- Quadro do mês: redesenhar ou apagar.
- "Protocolado" e "Aprovado" com dois sentidos cada.
- Ver a lista de Medições com dado real.

## Próximo passo do trabalho

Com as telas aprovadas, levar ao código uma por vez, a partir do ramo da lista de Medições, depois de trazer o master
para ele (os campos `numero_curto` e `nome_exibicao` da PR 924 fazem o número do contrato aparecer em cinza).
