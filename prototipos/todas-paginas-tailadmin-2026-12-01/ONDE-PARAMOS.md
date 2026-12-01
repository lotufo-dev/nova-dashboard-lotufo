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

## Esperando o dono

- Aprovar o protótipo da página da medição.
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
