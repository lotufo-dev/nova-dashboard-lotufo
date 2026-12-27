# Licitações no kit em quatro abas, com a decisão gravada na hora e o Desfazer na faixa

Em 03/12/2026 o dono aprovou o protótipo de Licitações no kit (`prototipos/licitacoes/final-kit`, quinze decisões em
`DECISOES-DO-DONO.md`). Até então a área tinha cinco abas provisórias no alto da página antiga (Triagem, Favoritas,
Todas, Resultados e Fontes), e cada decisão abria uma janela de confirmação.

Decidimos oito coisas.

1. **Uma página, quatro abas** (Triagem, Favoritas, Todas, Resultados), cada uma no próprio endereço, com o mesmo
   alto: o título, a hora da última leitura do radar e, quando há, as fontes com problema, que levam a
   Administração › Monitoramento. As Fontes deixaram de ser página: o estado de cada fonte já está no cartão do radar
   do Monitoramento (`docs/adr/0026`), e os alertas do dia e a conferência dos pares foram para a Triagem. O endereço
   antigo (`/licitacoes/fontes`) leva o administrador ao Monitoramento.
2. **Decisão grava na hora e se desfaz pela faixa** (decisões 1 e 2): favoritar, descartar, mudar a etapa, responder
   um par e pôr em análise gravam no clique, e a faixa do alto diz o que se fez, com Desfazer. O Desfazer é uma
   decisão nova no servidor (tirar a favorita, desfazer o descarte, voltar a etapa, refazer o par,
   `POST /api/licitacoes/{id}/analise/desfazer`); nada se apaga (`.claude/rules/licitacoes.md`). Ele não passa por cima
   de uma etapa mais nova, gravada em outra janela: é recusado, e a faixa diz a etapa que vale. A troca pelo menu
   manda a etapa que a página mostrava, e na página atrasada também é recusada: sem isso, o Desfazer dela voltaria a
   uma etapa que já não valia. O mesmo vale para "Copiar e pôr em análise", que tiraria a etapa nova sem dizer. Só "Remover dos favoritos" pede confirmação, porque tira a licitação de todas as listas.
3. **Analisar o edital só grava no botão da janela** (decisão 1): abrir a janela lê o comando
   (`GET .../analise/comando`) sem gravar; "Copiar e pôr em análise" grava (favorita na etapa Em análise) e devolve o
   que valia antes, para o Desfazer. O Desfazer só tira a favorita que a própria análise criou, por quem desfaz e
   sem outra troca de etapa depois; a descartada não se analisa (desfaz-se o descarte antes). O botão existe na Triagem, em Todas e, na favorita em Acompanhando, no menu ⋯ das
   Favoritas.
4. **O descarte por "Outro" leva um texto curto e opcional** (decisão 2; migração 109, `lic_descartes.motivo_texto`,
   até 120 caracteres). A faixa e Todas mostram "Outro: <texto>".
5. **Alertas do dia viram selo na linha** (decisão 3): a linha pega por uma regra ganha o selo da regra, e o bloco
   "Alertas do dia" lista só a sobra, sem favorita, descarte nem recomendada em aberto. O servidor manda as duas
   coisas (`chaves` e `linhas` de cada alerta).
6. **Encerrada encerra, e Vencida passa a Ganha** (decisões 6 e 7): Perdida, Desistida e Encerrada levam a favorita
   para "Encerradas (n)", fora do Quadro, da Triagem e do calendário. Cada etapa diz se é final (`final`). O código
   da etapa continua `vencida`; muda o rótulo.
7. **Todas aceita vários valores por filtro** ("tipo=Rodovia|Ponte") e o recorte "Novas desde" que vem da Triagem
   (`?desde=`). A lista principal é Mato Grosso; Grande vulto é o outro recorte (decisão 9).
8. **Resultados mostram o período que o radar manda** (decisão 10, `periodo` opcional em `POST /api/radar/resultados`)
   e dizem "Ganhas".

## Consequências

- A tela não pede confirmação antes de gravar: o erro de clique se corrige pelo Desfazer, enquanto a faixa está na
  tela. Trocar de aba tira a faixa.
- O nome e o link da sessão de análise (decisão 14) vêm do cadastro geral (`sessao_analise` em `geral.yaml`); sem a
  chave, a janela usa o texto genérico.
- A decisão de esconder Licitações do menu antes da primeira leitura do radar e de levar o endereço ao Monitoramento
  (`#sem-leitura` do protótipo) não entrou: a página mostra a mesma frase no lugar das abas. Está em `docs/backlog.md`.
