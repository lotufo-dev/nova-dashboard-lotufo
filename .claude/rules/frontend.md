---
paths:
  - "frontend/src/**"
  - "frontend/public/**"
---

# Frontend (React 18 + Vite + TypeScript strict)

Toda rota logada abre na moldura do kit (`Moldura.tsx`, `docs/adr/0021`), sob a raiz `.ta`, que segue
`docs/identidade-ta.md`. As regras de aparência abaixo valem para a identidade antiga: a página ainda não redesenhada
e o painel antigo dentro de uma tela da TA ficam na ilha `.ta-legado` (`ta-casca.css`), onde elas continuam valendo.

O porquê de cada regra visual está em `docs/identidade-visual.md`. A referência são a Início e a página da medição,
montadas pelo dono: onde outra tela divergir delas, valem elas.

## Antes de desenhar

- **Comece pela pergunta que a tela responde** e pela informação que ela mostra. Tela nova ou redesenho parte da
  decisão do dono registrada na issue, com a imagem aprovada anexa quando existir. Ajuste pequeno segue direto.
- **Há comparação de valores entre linhas? Use tabela, não cartões.** Cartão por item esconde a coluna que a pessoa
  quer correr com o olho.
- **No celular (390 px), cartão só na lista de trabalho** (decisão do dono, #1013): fila de Medições, Avisos e
  Licitações, onde se age numa linha por vez, viram um bloco por linha (`k-tabela--blocos`). Tela de valor (A Receber,
  Fechamento, Obras) continua tabela, com a primeira coluna presa e o resto rolando dentro do cartão.
- **Tabela enxuta** (#1013): o que identifica a mesma coisa fica numa coluna (o principal em negrito, o secundário
  embaixo, em cinza); a coluna em que quase tudo é igual some e só a exceção ganha marca; a etiqueta da linha diz a
  ação ("Renovar certidão", "Cobrar o boletim"), não só o problema; a ação frequente fica à vista e a rara vai no
  `MaisAcoes`.
- **Número que aparece em duas telas tem uma definição só**, calculada no backend (`.claude/rules/paineis.md`). Se a
  conta é outra, o rótulo é outro e a diferença fica registrada (ADR ou `docs/backlog.md`).
- **Texto na tela** segue `.claude/rules/texto-na-tela.md`; os termos são os do `GLOSSARY.md`.

## Variáveis e peças

- **Cor, família, tamanho de letra e raio só por `var(--…)` de `src/tokens.css`.** Faltou um valor: ele nasce no
  `:root` de `tokens.css`, com nome pelo papel, e a PR diz por quê. `literais.test.ts` reprova cor, família e tamanho
  de letra escritos em `.css` e em estilo de `.tsx`; a auditoria da prova das telas (`scripts/prova/auditoria.mjs`)
  acusa letra fora da escala e canto arredondado.
- **`--cor-marca` (o laranja) não entra em regra de tela.** Nunca é situação nem ação; `pecasBase.test.tsx` reprova.
- **Cantos retos.** Só o avatar é redondo.
- **Use a peça de base; não escreva outra com a mesma função.** Na tela refeita no kit, as peças são as React do kit
  (`pecasKit.tsx`, `mensagemFlutuante.tsx`, `emitirCertidao.tsx`, `JanelaAnexo.tsx`), com a tabela "Para… use…" de
  `docs/identidade-ta.md` (seção Kit). Nas telas antigas, a tabela abaixo:

| Para… | Use |
|---|---|
| situação de uma linha (prazo, documento, medição) | `Selo` com `situacao`; sem situação, `Selo` neutro ou só o texto |
| o símbolo da situação solto (célula, lista) | `Glifo` (`Selo.tsx`) |
| quantidade ao lado de um título | `Contador` |
| explicar as situações que a tela usa | `LegendaCor` |
| a etapa do dinheiro de um valor ou de uma coluna (em análise, boletim, nota, protocolado, recebido, em aberto) | `MarcaEtapa`, ao lado do rótulo |
| valor melhor ou pior que antes | `Variacao`, com a referência que o servidor manda e o rótulo dela ("set", "out/25") |
| dois valores que deveriam ser iguais (aprovado × pedido) | `Diferenca`, com o corte (`abaixo`), a base e o limite que o servidor manda; o `acima` só na linha da medição, nunca na que soma |
| ritmo da obra contra o necessário | `Andamento`, com a `leitura` que o servidor manda (palavra, percentual, limites ou o motivo de a obra ficar fora da régua); a tela não compara o ritmo com o necessário. `detalhe="percentual"` é o padrão, `"valores"` escreve "R$ x/mês de R$ y" onde a tabela não tem coluna para eles, `"palavra"` onde o percentual e os valores já estão em colunas |
| quantas obras estão devagar ou em atenção | a etiqueta do tom da leitura, sem glifo (`.obras-etiqueta`); a contagem usa `andamentoDaObra` (`listaObras.ts`), a mesma régua da peça `Andamento` |
| o fluxo da medição de uma obra numa linha de tabela (feitos, o da vez, os que faltam) | `BarraDePassos`, com os passos que o servidor manda; a barra com data e clique é a da página da medição (`Passos`) |
| há quantos dias úteis uma medição está no passo da vez | `TempoParado`, com o `parada` que o servidor manda (dias, situação e, no Pagamento, o prazo do órgão); em cartão, com `frase` |
| há quanto tempo um processo do SIGA está no setor | o `Selo` da situação que o servidor leu; na tabela em que o tempo é a pergunta da tela (SIGA), a borda esquerda da linha leva a mesma cor |
| abrir um grupo de linhas ou um bloco (contratante, quem tem de agir, categoria) | o cabeçalho de grupo forte: faixa de tinta cheia com a letra clara, o nome à esquerda e a contagem à direita; o subtotal do grupo nas colunas, quando a tabela tem valores; o que está parado ou atrasado no grupo vai no `Selo`, dentro da faixa |
| onde está o dinheiro de um conjunto de medições, por etapa | o quadro por etapa (`ResumoQuadro`) e o cartão de medição (`CartaoDaMedicao`); para comparar valores entre linhas, a tabela |
| falha de leitura ou de ação | `Falha` |
| ação impedida, ou motivo de botão desligado | `CaixaAviso nivel="trava"`, com o botão desligado ao lado |
| algo venceu, diverge ou passou do limite, sem impedir | `CaixaAviso nivel="critico"` |
| pede confirmação ou atenção, e a ação segue | `CaixaAviso nivel="atencao"` |
| justificativa obrigatória | `CaixaJustificativa`, junto do botão que a exige |
| formulário ou ação fora do fluxo da página | `Janela` |
| bloco com título | painel (`.cartao`) |
| lista de valores | `.tabela` dentro de `.tabela-wrap`; valor em `.col-num` |
| escolha entre opções (filtro, ano) | `.escolha` dentro de `.escolhas`; a quantidade em `.escolha__n` |
| vistas de uma página, cada uma com endereço (abas) | `.aba` dentro de `nav.abas`, como link, com `aria-current="page"` |
| dizer onde a página está (o caminho no alto) | nada na página: a moldura desenha o `Caminho` acima da página antiga (`.moldura-legado__topo`). A página que carrega um objeto só diz o nome dele com `useNomesDoCaminho` (`nomesDoCaminho.ts`); o caminho de uma rota nova entra em `trechosDe` (`navegacao.ts`) |
| voltar para a tela de onde se veio | `VoltarOrigem` (`Topo.tsx`), só quando ela não é um trecho do caminho (`temOrigem`) |
| botão | `button`/`.btn` (40 px); `.btn--primario` para a ação principal; `.btn--pequeno` (32 px) em linha de tabela; `.btn--destrutivo` para apagar |

- **Situação: uma das quatro de `situacao.ts`** (feito, andamento, breve, critico), sempre com o glifo; ponto de cor
  sozinho não existe. Critério de qual usar: seção "Quando usar cada uma" de `docs/identidade-visual.md`. O que não
  tem situação fica em tinta, sem marca.
- **Valor que se compara não é situação: usa uma das famílias de valor** (seção "Valores" de
  `docs/identidade-visual.md`): etapa, variação, diferença, andamento ou tempo parado. O número fica em tinta e a
  família vai na marca, na etiqueta ou na barra; a referência e o limite vêm do servidor, a tela não os calcula.
  Valor de contrato, data e número de documento seguem em tinta.
- **Leitura de valor não contradiz a situação ao lado.** Na tabela que mostra o andamento e a situação da mesma
  obra, "Em dia" só aparece na obra sem aviso e sem andamento Devagar. A obra devagar e sem aviso leva o motivo do
  andamento na Situação, na etiqueta da família (sem selo e sem glifo), pela mesma régua da coluna
  (`listaObras.andamentoDaObra`). Aviso do farol ganha do andamento.
- **A moldura desenha o caminho; a página não desenha trilha própria.** Motivo: antes, a obra, a medição, o
  contratante, a empresa e o histórico do SIGA desenhavam cada uma a sua, com três marcações diferentes.

## Comportamento

- **Português** em rótulo, erro e confirmação ("Nota enviada às HH:MM."). Erro mostra o que aconteceu em palavras
  da pessoa: código interno, nome de exceção e "Failed to fetch" ficam fora da tela.
- **Remover e desfazer, sem "tem certeza?".** A remoção age no primeiro clique e a mensagem flutuante oferece o
  Desfazer de 15 s (`useMensagem` com `desfazer` e `prazoDoDesfazer`), que o servidor honra por `desfazer.JANELA`.
  Motivo: decisão do dono (#1004, #1046). Fica a confirmação só no que sai para o órgão ou o faturamento e onde se
  perde texto digitado que não volta.
- **O que se escreveu ou anexou não some sem a pessoa querer** (`rascunho.ts`). O formulário com coisa digitada declara
  `useRascunho(sujo)`, e trocar de tela ou de passo, o Voltar e o recarregar perguntam antes. A `Janela` vê sozinha o que se
  digita nela e pergunta no Esc e no X (o arquivo escolhido, só pelo `useRascunho`); no botão Cancelar, não. O e-mail ao órgão
  se guarda (`chave` do `EmailEnvio`), o da nota por todas as medições que ele leva (`rascunhoDaNota`): fecha e volta como estava,
  sem pergunta; só o Descartar pergunta. O ato que tira o e-mail de cena (enviado, registrado por fora) o esquece, senão recarregar
  pergunta à toa. O que segue na página entre as abas dela marca `"pagina"`. Janela que grava fica `presa`.
- **Quem só consulta** (diretoria) não vê botão de escrita; o 403 vira "Seu perfil só consulta esta tela…".
- **Filtro de uma mesma lista vai na busca do endereço** (`?categoria=aditivos`, `?familia=nota`), com `.escolha` e a
  quantidade em `.escolha__n`; vista diferente da tela vai no caminho (`/medicoes/quadro`), com `.aba`. A opção sem
  item continua na fileira, com zero.
- **Linha clicável com link dentro:** o clique no link leva ao destino do link e não dispara a ação da linha.
- **Página em abas: a aba vai no caminho, o filtro na busca.** A aba padrão não entra no endereço (`/fechamento`,
  `/fechamento/contratantes`); o que a pessoa escolhe dentro da aba (ano, contratante, mês) vai na busca
  (`?ano=2025`) e acompanha a troca de aba.
- **O painel da aba não repete o nome da aba como título.** O nome vai no `aria-label` da seção. Motivo: a 1440 px
  o título repetido custava 41 px por aba, e o Fechamento de doze meses passava de uma tela e meia.
- **Número que é porta continua com cara de número.** O valor que leva à página que o explica é um link sem
  sublinhado em repouso; o sublinhado aparece ao passar o mouse e ao receber o foco. Nome (obra, contratante) que é
  link fica sublinhado. Motivo: o dono aprovou a aparência dos números; a porta não pode mudá-la.
- **Voltar cai na linha em que a pessoa estava.** O roteador guarda a rolagem de cada página do histórico e a devolve no
  Voltar, no Avançar e no F5, quando a página tem altura para ela (`rota.tsx`, "O LUGAR"). A tela não rola por conta
  própria ao abrir; o endereço com âncora (`#passo-5`) segue a regra dele (`useRolarAteSecao`).
- **Link para página que ainda não tem rota vai pelo endereço escrito**, navegando pelo roteador (`irHref`), e a peça
  que cria a rota não precisa voltar à tela que aponta para ela.
- **Lista já vista abre com a resposta de antes** (`memoria.ts`): Fila, Mês, 12 meses, Obras, Início, SIGA, Financeiro e
  Documentos. A última resposta fica na aba por 5 minutos; a tela abre com ela, faz ao servidor a mesma pergunta de
  sempre e troca o que mudou. Toda gravação apaga tudo. Passou de 0,3 s conferindo, o bloco fica no cinza de relendo
  (`useRelendo`); passou de 1 s, a moldura escreve "Conferindo…" (`Conferindo`). O Exportar CSV da lista fica desligado
  até a conferência terminar (`useConferindo`); a que falha aparece, nunca atrás de um número velho. A releitura da
  lista que já está na tela (o Desfazer feito de fora) segue o mesmo caminho, pelo `useLeitura`. A página da obra e a da
  medição, onde se age, esperam o servidor. Quem recebe a resposta não a altera: copia antes de ordenar.
- **Página nova entra em seis lugares, e só neles:** o tipo `Rota`, `parseRota` e `caminhoDe` (`rota.tsx`); a área
  dela em `AREAS` e o recorte em `RECORTE_DA_PAGINA` (`navegacao.ts`) e o item ou a aba em `menuMoldura.ts`, se for do
  menu; o arquivo dela em `PEDACOS` e, para quem a abre, em `telasDe` (`sobDemanda.ts`); as leituras sem as quais ela não
  se desenha, em `LEITURAS` (`adiantar.ts`), só o que ela pede ao abrir; a linha em `App.tsx`; e a
  tela em `scripts/prova/telas.mjs`. Página nova no menu herda o recorte de uma tela que o perfil já via, ou a issue
  diz que o perfil ganhou a tela. Motivo: o teste "nenhum perfil ganhou tela com as áreas" (`navegacao.test.ts`) só
  protege se o recorte de cada página nova for declarado.
- **Largura.** A 1024 px a página não rola de lado; tabela larga rola dentro da própria caixa. Celular (390 px) é
  requisito nas telas de leitura da diretoria: Início, Obras, página da obra, Fechamento e Resumo das medições; nelas
  a lista de trabalho vira um bloco por linha e a tabela de valor rola de lado (regra do cartão, acima). As telas de operação são de computador, mas a 390 px nada se sobrepõe.
  O caminho quebra em mais linhas quando não cabe; nada nele é cortado com reticências. Abaixo de 1280 px a busca do
  topo vira a lupa, que abre a linha da busca embaixo da barra.
- **Acessibilidade mínima:** foco visível, teclado, `aria-live` em confirmação, tabela `sr-only` para gráfico. O
  glifo é decorativo: a palavra ao lado (ou um texto `sr-only`) diz a situação.
- Teste ao lado do componente (`X.test.tsx`, vitest + jsdom).

## Movimento

Sem biblioteca de animação: CSS e o que o navegador já tem. Tempo e curva só pelas variáveis de `tokens.css`;
`movimento.test.ts` reprova tempo, curva ou propriedade pesada escritos numa transição.

- **O que se usa toda hora não anima.** Fila, tabela, filtro, busca e troca de aba de uso diário trocam na hora.
  Movimento só no que é raro (mensagem flutuante, janela, gaveta) ou no que orienta (de onde veio, para onde foi).
- **Tempo pelo papel.** `--duracao-imediata` (até 40 ms) é o botão afundando no clique e `--duracao-soltar` (150 ms)
  ele voltando; `--duracao-curta` a troca de estado (cor, fundo, seta que gira); `--duracao-media` abrir e fechar
  (menu, mensagem, lista solta); `--duracao-longa` só a gaveta. Nada que segura a pessoa passa de 300 ms: o que é mais
  lento parece travado. Passam só os que não seguram nada e vieram medidos quadro a quadro dos vídeos (16/12/2026): o
  destaque da aba que desliza (`--duracao-deslizar`, 350 ms, `--curva-deslizar`), o número que conta
  (`--duracao-contar`, 900 ms: o número já está legível enquanto conta), o `<details>` que abre crescendo
  (`--duracao-crescer`, 680 ms, `--curva-crescer`; decisão do dono de 16/12/2026) e a comemoração do Recebido (`--duracao-festa`,
  600 ms, `--curva-fagulha` e `--curva-elastica`; decisão do dono de 15/12/2026, #1012).
- **Curva, nunca linear.** `--curva-entrar` no que aparece, `--curva-sair` no que some, `--curva-mover` no que já
  está na tela e muda de lugar ou de estado. `linear` só no giro contínuo (girador) e no degrau de visibilidade.
- **Interrompível: `transition` em vez de `@keyframes`** sempre que o estado pode mudar no meio (abre e fecha, passa
  e sai o mouse); a transição parte de onde está. `@keyframes` só na entrada de algo que não volta no meio, e no laço
  (girador, pulso do esqueleto).
- **Só posição, escala, opacidade e desfoque se movem** (`transform`, `opacity`, `filter`), além da troca de cor.
  Largura, altura, margem e posição (`top`, `left`) fazem a tela recalcular a cada quadro e não animam; as
  exceções (o recolher do menu do kit e o `<details>` que abre crescendo) estão listadas no teste e no `docs/backlog.md`.
- **O movimento que orienta mora na peça de base** (`movimentoQueOrienta.ts`, #1009), não na tela: o destaque que
  desliza (`useMarcaDeslizante`, já nas `Abas`, nos `Segmentos`, nos passos da medição e nas abas antigas), o número
  que conta (`NumeroQueConta`, e o `Contador` com número), a direção do passo (`useDirecao`), a janela e a lista solta
  que nascem de quem as abriu, o `<details>` que cresce e a linha que vira a página (`Link` com `continuidade`). O
  ícone que se transforma (menu vira X) fica em `--duracao-longa`, os 300 ms do vídeo.
- **Menos movimento (`prefers-reduced-motion`): nada se move.** O bloco no fim de `tokens.css` zera as durações e para
  as animações no sistema inteiro; só o girador segue, devagar. Peça nova não precisa repetir o bloco.

## Antes de abrir PR de tela

1. `cd frontend && npm test && npm run typecheck && npm run lint`.
2. `python3 scripts/prova/ponta_a_ponta.py --larguras 1440,1024,390 --capturas todas --pasta <pasta fora do repositório>`:
   abre cada tela e estado de `scripts/prova/telas.mjs` com os três perfis nas três larguras. Reprova com erro de
   console, resposta 4xx/5xx, tela em branco ou rolagem lateral. Sem opções, roda só a 1440, como a CI.
3. Leia os avisos da auditoria no fim da saída (texto cortado, fora da vista ou sobreposto, letra e canto fora da
   fundação) e olhe as capturas da tela que mudou, nas três larguras. Aviso não reprova: corrija ou explique na PR.
4. Tela ou estado que a prova não abre (janela, formulário, vazio, erro): acrescente em `scripts/prova/telas.mjs`,
   com resposta simulada de dado fictício em `simulados.mjs` se o cadastro de exemplo não chega lá.
5. Na PR, em "Suposições", cada decisão de desenho tomada sem pergunta, com o motivo.
