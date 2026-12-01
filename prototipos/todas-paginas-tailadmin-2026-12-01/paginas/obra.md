# Obra

## Hoje

"Como está esta obra": quanto falta executar, se cabe no prazo, onde está a medição e o que pede ação. Arquivos:
`ContratoPagina.tsx` (cabeçalho, abas, lateral), `FichaObra.tsx` (números, painel Prazo, Medições agora),
`ExecucaoContrato.tsx` (linhas do tempo), `ObraAbas.tsx` (Documentos e Contrato), `Medicoes.tsx`, `IniciarProxima.tsx`,
`Protocolo.tsx`, `Prazos.tsx`, `Reajuste.tsx`, `Instrumentos.tsx`, `Cronograma.tsx`, `obra.ts`, `obra.css`.

- Cabeçalho: voltar (ao contratante ou à vista de onde veio), nome da obra, selo do estado quando não é ativo, e
  "órgão · Contrato nº · Consórcio, cota Lotufo N%".
- Números (base de execução, cota): valor vigente, medido, saldo a executar, reajuste contratado; barra do executado;
  "original · N TAs · data-base".
- Prazo: dias até o fim da execução (nível do servidor), linhas do tempo da execução e da vigência com o "Hoje", e o
  ritmo: ritmo mensal, necessário por mês, andamento e conclusão estimada com o selo.
- Abas: Medições (atalho "Nova planilha/carta da Nª medição", Em andamento, Anteriores com Exportar CSV e "Ver todas",
  Novo protocolo com várias medições), Prazos (situação do prazo, pedidos e cartas com Pedir prorrogação e o histórico,
  encerramento), Reajuste (um cartão por data-base: ciclo, pleito, apostilamento, tabela por competência, linha do
  tempo, ciclos anteriores, e os botões Enviar pleito / Reiterar / Reemitir / Registrar resposta), Documentos (pode
  protocolar a medição e o reajuste, e o que falta), Contrato (cadastro, instrumentos e cronograma).
- Lateral: Medições (em andamento e última recebida), Avisos desta obra (os 3 mais graves e "ver todos"), legenda das cores.

Engenharia e administrador editam; a diretoria vê sem os botões. Custo lançado, notas e recebimento dependem do RM.

## Referência

`/single-transaction` (`referencias/ref-obra-1440.txt`, `ref-obra-single-transaction-1440.png`), a mesma família da
página da medição já desenhada com o dono: faixa do alto com o identificador e as ações, grade de 8 e 4 colunas,
tabela pequena ("Order Details"), pares ("Customer Details"). A faixa de números e a barra vêm de `/crm`, como na lista
de Obras. Considerada: `/profile` (bom para o cadastro, mas sem lugar para tabelas e ações).

## O protótipo

- Título "082/2025 · Rodovia MT-388" e caminho Obras › SINFRA › MT-388 (os dois primeiros são links).
- Faixa: "Contrato 082/2025 | SINFRA · Consórcio, cota Lotufo 40%"; "Nova planilha/carta da 13ª medição" (cheio) e
  "Mais ações" (Novo protocolo com várias medições, Pedir prorrogação, Registrar resposta do órgão ao reajuste,
  Exportar as medições).
- Números com a barra do executado e a nota do contrato original.
- Grade: Prazo (8 colunas) ao lado de Medições e Avisos desta obra (4).
- Abas em cartão na largura toda, abaixo da grade. Feitas inteiras: Medições, Prazos, Documentos. Reajuste com o bloco
  principal (uma data-base: selo, botão, linha do ciclo, tabela por competência com total, linha do tempo; "Ciclos
  anteriores" recolhido com uma linha). Contrato com cadastro, instrumentos e a lista de versões do cronograma.
- `#obra?aba=prazos` abre uma aba pelo endereço (para a captura).

## Diferenças da referência

- As abas saíram da coluna de 8 para a largura toda: a 1440 px a coluna tem 675 px e as tabelas de Medições (6 colunas,
  3 de valor) e de Reajuste (8 colunas) rolavam de lado. Hoje elas também estão na coluna principal.
- As tabelas pequenas das abas usam 16 px de recuo (a referência, 20 px) e o cabeçalho quebra em duas linhas
  ("Previsto no apostilamento"), para a de Reajuste caber sem rolar.
- O cartão Prazo estica até a altura da lateral, para a grade não ficar com um vazio embaixo dele.
- O selo do estado da obra só aparece quando ela não está ativa, como hoje; no exemplo, ativa, a faixa fica sem selo.
- Peças novas, no CSS da página: linhas do tempo (`.lt`), lista de ofícios (`.oficios`), lista do que falta
  (`.faltas`), avisos da lateral (`.avisos-o`), medições agora (`.agora`), linha do tempo do ciclo (`.ciclo`), e as
  repetidas da lista de Obras (`.nums`, `.and`).

## Para o dono decidir

- **Ações juntas na faixa.** Hoje cada ação mora na aba dela (Nova planilha/carta e Novo protocolo em Medições, Pedir
  prorrogação em Prazos, Registrar resposta em Reajuste, Exportar CSV em Anteriores). O protótipo põe a mais usada
  ("Nova planilha/carta") no botão cheio e as outras em "Mais ações", como na página da medição; Pedir prorrogação,
  Registrar resposta e Exportar continuam também dentro das abas. Opções: (a) assim; (b) só a faixa, tirando das abas;
  (c) só as abas, sem "Mais ações". Recomendação: (a). Sem resposta, fica (a).
- **Legenda das cores** (lateral de hoje): ficou fora, pela regra do texto na tela (explica a tela, e as cores vêm com
  palavra). Recomendação: tirar. Sem resposta, fica fora.

## Ajuste da revisão (sessão principal)

Os avisos da obra saíram da coluna da direita e foram para um cartão na largura toda, abaixo do Prazo. Com eles na lateral, a coluna da direita ficava mais alta que o Prazo, e o cartão Prazo esticado sobrava vazio por dentro.
