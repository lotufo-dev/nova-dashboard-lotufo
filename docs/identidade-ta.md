# Identidade TA

Regras de aparência das telas na identidade TA (TailAdmin), decidida em 30/11/2026 (`docs/adr/0019`). Desde 03/12/2026
toda rota logada abre na moldura do kit (`docs/adr/0021`), sob a raiz `.ta`. A página antiga dentro dela fica na ilha
`.ta-legado` e segue `docs/identidade-visual.md`. Os valores estão no `:root` de `frontend/src/kit.css`, e este arquivo
não os repete.

Limpeza final de 04/12/2026, com as 14 telas aprovadas no kit: saíram `pecasTa.tsx`, `ta-pecas.css`, `MedicaoTa.tsx`,
`ta-medicao.css`, `ta-inicio.css`, `GraficosTa.tsx`, `iconesTa.tsx` e `Janela.tsx`. O que este arquivo diz deles é
histórico; tela nova usa as peças do kit (`pecasKit.tsx`, `docs/identidade-visual.md`).

## Raiz e folhas

- A raiz é `.ta` com `data-identidade="ta"` (`Moldura.tsx`). Toda classe da TA leva o prefixo `ta-` e a regra vale
  só sob a raiz: `.ta .ta-cartao`, nunca `.ta-cartao` solto.
- A folha da casca é `ta-casca.css`; a das peças comuns, `ta-pecas.css`. A folha de cada tela redesenhada também
  começa por `ta-` (a guarda de `pecasBase.test.tsx` lê todas as `ta-*.css`).
- **A folha das peças entra antes da folha da tela.** A tela importa `pecasTa.tsx` antes da folha dela, e a regra que
  muda uma peça tem a mesma força (`.ta .ta-…`) e vence por vir depois. Motivo: `.ta .ta-cartao` tem um recuo a partir
  de 640 px que o cartão sem recuo (a lista de Medições) só vence nessa ordem.
- A página entra em `<main class="k-conteudo">`, que já traz as margens e a largura máxima. A barra do topo não tem
  caminho: a página redesenhada traz o próprio título; a antiga, o `Caminho` acima dela (seção "Moldura").

## Variáveis

- Cor, família, tamanho de letra e raio só por `var(--ta-…)` ou `var(--k-…)`. Faltou um valor: ele nasce no `:root`
  de `kit.css`,
  com nome pelo papel, e a PR diz por quê. `literais.test.ts` reprova o literal em qualquer outro lugar.
- Tamanhos: 12, 14, 16, 18, 20, 24 e 36 px (`--ta-texto-*`; o de 20 é a linha do título da página). Cantos: 6, 8, 10,
  12 e 16 px, a pílula e o redondo (`--ta-raio-*`). Sombras: `--ta-sombra-xs`, `--ta-sombra-sm` e `--ta-sombra-fio` (a
  do cartão de lista e do botão de seta da "Ticket List" da referência, que usa preto puro a 5%).
- Cores de selo: bom (verde), ruim (vermelho) e alerta (âmbar), cada uma com fundo `-50`, texto `-600` e sombra do
  texto `-200`; neutro em cinza; informação em azul-claro (`--ta-ceu-*`, o "In Progress" da referência), para o que
  ainda não é bom nem ruim (a medição enviada). O azul `--ta-marca` é a cor de ação e do item ativo, nunca de selo de
  situação. O laranja `--ta-logo` só pinta o L do logo.
- O ícone de um cartão de número usa o tom `-500` sobre o mesmo tom a 10% (`--ta-ambar-500-10`, `--ta-marca-10`,
  `--ta-verde-500-10`). No cartão Enviadas de Medições o ícone é o azul de ação, como no protótipo aprovado: é a única
  situação pintada com ele, e o selo da mesma situação, na linha, é azul-claro.
- Letra Outfit, de 400 a 700, servida pelo app. Um tema só, o claro.

## Elementos

- Dentro de `.ta` os elementos nus são repostos (`ta-casca.css`): botão sem moldura, link sem sublinhado, título em
  Outfit 18/600, parágrafo sem medida máxima, tabela, campo e foco em contorno azul de 2 px. Peça nova da TA declara
  o que quer; o hover de botão usa `.ta .classe:hover:not(:disabled)` para vencer a reposição.
- Ícones: `IconeTa` (`iconesTa.tsx`), sempre decorativos. Ícone novo entra na tabela de traços do arquivo.
- **A fundação antiga ainda pinta `td` e `th`** com algarismo de largura fixa (`tokens.css`), e isso vale dentro de
  `.ta`. A tabela nova que quer o algarismo normal no texto declara (`.ta-med__tabela`, em `ta-medicoes.css`). A
  tabela da Início ficou como foi aprovada.
- **Peça da identidade antiga dentro de uma tela TA abre fora da raiz `.ta`** (`createPortal` em `document.body`), para
  a reposição dos elementos não a desmontar. É o caso da janela "Iniciar" de Medições, até ela ser redesenhada.

## Kit

- **O kit aprovado em 03/12/2026 é `kit.css`**: as peças com prefixo `k-` (botão, campo, aviso, abas, lista solta,
  dica, sino, avatar, menu, topo, busca, marca e as demais) e, no `:root`, todas as variáveis `--ta-*` e `--k-*`.
  `ta-tokens.css` só declara a letra Outfit.
- **O estado da peça vai no atributo nativo** (`aria-expanded`, `aria-current`, `hidden`, `disabled`) ou em
  `data-estado~=`, não em classe de estado.
- **Ordem das folhas na moldura:** `ta-tokens.css`, `ta-casca.css`, `kit.css`, `moldura.css`. A reposição dos elementos
  sob `.ta` (`ta-casca.css`) vem antes do kit e não alcança botão, link e campo com classe `k-`; título, parágrafo e
  tabela continuam repostos também nas peças. A fundação antiga (`tokens.css`) também deixa de pintar botão e campo
  com classe `k-`. Motivo: o hover da reposição e o da fundação ganhavam do hover do kit.
- **O foco dentro da ilha `.ta-legado` é o da fundação antiga.** A regra de foco da TA e a do kit deixam a ilha de fora
  no próprio seletor (`:where(:not(.ta-legado *))`); `outline: revert` voltaria ao contorno do navegador. A linha do
  `kit.css` com essa exclusão é a única diferença para o kit aprovado: ao atualizar o kit, mantê-la
  (`pecasBase.test.tsx` cobra).
- **A letra-base das telas refeitas antes do kit continua 16/1.5** (`ta-casca.css`): o `.k-pagina` (14/20) ganharia na
  raiz. A tela refeita no kit, com raiz `k-`, fica com a base do kit.
- **O que a moldura usa e o kit não desenha** fica em `moldura.css`, com prefixo `moldura-`.
- **Na tela refeita no kit, use as peças React do kit** (`pecasKit.tsx`, `mensagemFlutuante.tsx`, `arquivosKit.tsx`,
  `emitirCertidao.tsx`, `JanelaAnexo.tsx`), não as antigas (`pecasTa.tsx`, `Janela.tsx`, `Selo.tsx`, `Falha.tsx`,
  `Contador.tsx`), que ficam nas telas que ainda as usam até cada uma ser refeita. Peça que falta nasce em
  `pecasKit.tsx` (as de formulário e filtro em `pecasKitCampos.tsx`, reexportadas por `pecasKit.tsx`; as de baixar e
  enviar arquivo em `arquivosKit.tsx`), com o HTML do catálogo e só classes `k-`, e com teste de comportamento e de
  acessibilidade ao lado. Os testes passam pela `<dialog>` de verdade: `src/testesNavegador.ts` dá ao jsdom o
  `showModal`, o `close` e o Esc que ele não tem.

| Para… | Use |
|---|---|
| formulário curto, confirmação ou registro sem sair da página | `Janela` (`<dialog>` com `showModal`: foco preso, Esc fecha, o foco volta a quem abriu ou a `focoAoFechar`, quando ninguém tinha o foco, como na janela aberta por arrasto; `presa` sem X nem Esc, e reabre se o navegador a fechar por fora: é como fica toda janela enquanto grava, para o X não parecer que fecha; larguras `estreita`, `media`, `larga`, `tela-cheia`; `formulario` com corpo que rola). Vai por portal para a casca, fora da ilha `.ta-legado`. Não fecha no clique fora. Avisa `EVENTO_JANELA` ao abrir e fechar |
| completar o que está na tela (valor cheio, régua de um selo, destino de uma seta) | `Dica` em volta do gatilho; o ⓘ ao lado de um rótulo é `DicaIcone` ("Sobre …"). O Esc que esconde a dica não fecha a janela em volta |
| filtro aplicado que a pessoa tira | `Ficha` dentro de `Fichas` (o "Limpar filtros" aparece com mais de uma); `focoAoEsvaziar` diz para onde o foco vai quando a última sai (sem ele, o controle de filtro do cartão) |
| filtro que liga e desliga, com contagem | `Chip` dentro de `Chips` |
| filtrar por vários grupos de caixas | `Filtros` (botão Filtrar com quantos estão ligados e o painel com `grupos`, "Limpar filtros" e `extra`) |
| escolher um valor de uma lista curta no alto da lista | `Seletor` (`prefixo` "Farol:", `multiplo` com caixas e "Marcar todas · Limpar", `busca` para lista longa) |
| duas a quatro vistas do mesmo dado ("Gráfico \| Tabela") | `Segmentos` (não muda de página; isso é `Abas`) |
| buscar dentro da lista | `Procura` (o ✕ "Limpar a busca" volta o foco ao campo) |
| campo de formulário | `Campo` em volta do `input`/`select`/`textarea` (rótulo, `ajuda`, `erro` com `role="alert"`, `aviso`, `certo`, `variante`, `prefixo`/`sufixo`, `obrigatorio`/`opcional`) |
| os campos do formulário enquanto ele grava | `Trava` (`fechada`) em volta deles: desliga todos de uma vez e, na recusa, devolve o foco a quem o tinha |
| marcar uma opção sim/não; escolher uma de 2 a 5 à vista | `Marcar` (`misto` para "algumas"); `Escolha` (`cartao` com a frase da consequência) |
| anexar arrastando ou clicando | `Soltar` (`compacta`, `linha`); o véu da página inteira é `VeuSoltar` |
| situação de uma linha | `Selo` com `tom` (`bom`, `ruim`, `alerta`, `info`, `neutro`; o glifo vem com o tom, e o neutro nunca tem); `acao` só no farol de obra; `pequeno` na tabela; `aoClicar` no selo que filtra (`aria-pressed` sempre) |
| quanto falta para uma data; há quantos dias está parado | `Prazo` (selo, ou `texto` na linha de apoio); `Parada` (`dias`, `apoio`, `semData`, `nada`) |
| quantidade ao lado de um título ou de uma aba | `Contador`, com `rotulo` para o leitor de tela |
| alto da página (caminho, título, apoio, ações e abas) | `CabecaPagina` com `Abas` (links com `para`, ou abas de verdade com `aoEscolher`; `idBase` e `idDaAba()` dão ao painel o id da aba); substitui o `Caminho` e as abas provisórias. O "voltar" é o último trecho com link; trecho sem link é texto |
| alto de um cartão (título, contagem, apoio, ações) | `CabecaCartao` (`linha` para fichas e chips embaixo; `esticar` desce as ações no celular) |
| rótulo e valor | `Pares` (`colunas={2}`, `linha`; valor vazio vira "—") |
| número do alto da página | `CartaoNumero`; vários lado a lado em `Numeros`; `aoClicar` faz a porta que filtra, `para` a que leva a outra tela (link) |
| submenu ou cartão de prévia que abre ao passar o mouse | `useAreaSegura(painel, ativar)` (`areaSegura.ts`): o polígono de cinco pontos entre o ponteiro e os cantos do painel deixa o mouse cruzar o item vizinho a caminho do painel; muda de direção, troca na hora; parado 50 ms, ativa o item embaixo. Só mouse: teclado e toque abrem por clique. Sem atraso fixo para fechar (#1011) |
| as exceções de uma linha ou de uma página | `MaisAcoes` ("Mais ações ▾" ou o ⋯ com `soIcone`); a lista abre em `position: fixed` para a rolagem da tabela não cortar; item desligado fica nas setas com o `motivo` lido |
| lista de valores | `Tabela` com `LinhaGrupo` e `LinhaVazia`; `carregando` (aria-busy), `cabeca` (`CabecaCartao`), coluna `acao` |
| andar de ano ou de mês | `Periodo` (o valor no meio e os dois passos; o passo sem `aoIr` fica desligado) |
| lista sem item | `Vazio` (`filtro` traz "Limpar filtros") |
| a leitura de um bloco falhou | `Falha` do kit, com `aoTentar` ("Tentar novamente") |
| bloco que ainda não chegou | `Carregando` ou `Esqueleto` solto; a espera de 300 ms antes de aparecer mora na própria barra (`kit.css`) |
| lista que abriu com a resposta de antes e ainda confere | nada na tela: `useRelendo` (`memoria.ts`) põe o cinza aos 0,3 s, e a moldura escreve "Conferindo…" depois de 1 s |
| aviso de estado (não falha) | `Aviso` |
| confirmar um ato, com Desfazer quando houver volta | `useMensagem()` (`mensagemFlutuante.tsx`): 6 s; com `desfazer`, 15 s contando no botão (para com o foco dentro, não com o mouse). Empilham até 3, a mais nova embaixo; nem o Desfazer pendente nem a `permanente` somem por outra mensagem. Nada conta com a aba escondida. `tom`: `sucesso` (padrão), `info` (`.k-toast--info`, ícone azul-céu), `alerta` (`.k-toast--alerta`, âmbar, `role="alert"`), com `permanente` quando a pessoa precisa voltar para ler. `acao` põe um botão nela ("Tentar novamente"); a mensagem nova com a mesma `chave` toma o lugar da antiga, e `useRetirarMensagem()` tira a que deixou de valer. Com uma `Janela` aberta, a pilha vai para dentro dela e sobe para a camada de cima; ao abrir, a confirmação sem botão que já estava na tela sai. Na de tela cheia, a pilha fica acima do rodapé; nas outras, a que cairia por cima dele sobe. O provedor está na `Moldura`. Erro de formulário nunca vai nela |
| desfazer uma remoção | `useDesfazer()` (`mensagemFlutuante.tsx`) no `desfazer` da mensagem: "Trazendo de volta…" no clique e, no lugar dela, o fim ou o motivo. `voltou` pergunta ao servidor quando a resposta se perde; `reler` lê a tela depois de cada tentativa, com `useRelerAberta(chave, carregar)`, que relê a que está aberta agora, também para quem foi a outro passo e voltou |
| desfazer um registro que o servidor só desfaz por um prazo (o envio por fora, o anexo do ofício) | `desfazerRegistro()` (`desfazerRegistro.tsx`): "Desfazendo…" no clique; a falha aparece no passo, com `RecusaDoDesfazer`, ou no canto, com a obra, para quem já saiu dele ou tem uma janela por cima. "Tentar novamente" só enquanto o servidor aceita |
| ler a tela de novo depois de um ato | `useReleitura(titulo)` (`mensagemFlutuante.tsx`): `falhou(erro, deNovo)` diz que a tela não se atualizou, com "Tentar novamente", e `deuCerto()` tira a mensagem; sair da tela também a tira |
| o ato em forma de link (`BotaoLink`, `medicaoKit.tsx`) que demora | `ocupado` e `gerundio`, como no `Botao`: gira na largura do clique, e o vizinho não anda |
| trazer para a vista a recusa ou o andamento que nasce fora dela | `useNaVista(quando, achar)` (`naVista.ts`): só mexe na página se a resposta estiver escondida |
| a recusa de quem já saiu da página | `useAvisarQuemSaiu()`: na mensagem flutuante, "Não foi possível…" (`naoDeu`) quando o servidor recusou e "Confira se…" (`se`) quando a resposta se perdeu; com a tela aberta devolve `false`, e a recusa é dela |
| gravar com a rede que pode cair | `usePedidoConferido()` (`pedidoConferido.ts`): `conferir(pedido, entrou, fim)`. `entrou` lê o servidor e devolve o registro igual a tudo o que se mandou, e nenhum outro (`mesmoArquivo`, `mesmoOficio`, `mesmoTexto`); a tela pergunta na hora e, com o servidor fora, até ele voltar. `fim.feito` é o que a tela faz quando entrou, na hora ou depois; `fim.leva`, o corpo do pedido: outro conteúdo é a correção, e vai de verdade; `fim.formulario`, quando `feito` fecha o que se preenche; `fim.dizer` troca o motivo que está na tela, e `tomDaRecusa(motivo)` dá o tom: a tentativa que entrou é alerta, e não falha; `fim.jaEntrou` recebe o que ela gravou, para a tela dar o caminho até lá; `fim.recado` é o de quem já saiu. A correção que dá certo pergunta também pela tentativa de antes: se ela entrou, a mensagem flutuante diz que ficaram as duas |
| gravar o que nenhuma leitura mostra (a senha trocada, a análise do edital) | `useMesmoPedido()` (`pedidoConferido.ts`): sem resposta, a tela diz que não sabe, e o clique seguinte com o mesmo conteúdo repete o mesmo pedido (`X-Pedido`), que o servidor responde sem fazer de novo |
| o botão que manda o e-mail | `manda` no `Botao` (`tempoDeVer.ts`), com o e-mail que ele manda agora: no primeiro segundo de cada e-mail na tela, o clique não vale. O botão nasce no lugar do que montou o e-mail, e o segundo Enter ou o clique impaciente mandaria o que ninguém viu. No que troca de papel no mesmo lugar, `key` própria, e o foco vai para o e-mail |
| mandar um e-mail | `mandarEmail(pedir, ler)` (`emailAoOrgao.ts`), dentro do `conferir` com `duvida.saiu(ler, reler)` (`useDuvidaDoEmail()`): a conexão que cai espera o servidor dizer se o e-mail saiu; só sem ele a tela manda olhar o Outlook. `ler` diz `saiu`, `saindo`, `retido` (parou no meio: esperar não resolve) ou `nao`; saindo ou retido, `reler` lê a tela de novo, uma vez, porque é a leitura que traz o aviso do envio retido. `fim.desistiu` é o `duvida.sinal()`: quem resolve o envio por outro caminho (libera, conclui, registra por fora) chama `duvida.resolvida()`, e ninguém pergunta mais. `emailEnviado` e `envioNaoConfirmado` são as mensagens do fim |
| baixar um arquivo | `Baixar` (`arquivosKit.tsx`) no lugar do `<a>` para a rota dele, com `href` e `nome` (o que a falha diz e o de reserva): `cara` "link", "botao" (`tom`, `pequeno`) ou "icone". No clique, "Baixando…" com o girador, e a porcentagem no que demora; no fim, "Baixado: " e o nome que o servidor deu. O navegador salva um arquivo por clique: o que chega sem outro toque na página, com dois a caminho, espera no "Salvar" da mensagem. Onde "Baixando…" não cabe, o arquivo rápido só gira, sem empurrar o vizinho. A falha leva o motivo e "Tentar novamente": na mensagem flutuante ou, com `useBaixar` e uma `<FalhaAoBaixar>` montada, no lugar que a tela der (acima do cartão, no corpo da janela). O arquivo que nasce de um POST usa `useBaixar` com o botão da tela; no botão que troca de arquivo (o mês, o filtro), `useBaixar(endereço)` dá a cada um o seu andamento |
| enviar arquivo por um formulário | `useEnvioDeArquivo` (`arquivosKit.tsx`), com `envio.enviar(rota, FormData)` no lugar do `apiForm`. O botão leva `ocupado={envio.enviando}` e `gerundio={envio.texto}`: "Enviando… 40%" e, com tudo entregue, "Conferindo…" (o servidor ainda lê o arquivo). `envio.erro` é o motivo da recusa, e o arquivo escolhido só se limpa quando o envio dá certo. No formulário, `<BarraDoEnvio envio={envio}>` sempre montada, perto do botão: só aparece no que passa de 300 ms. O terceiro argumento do `enviar` é o `entrou`, e o quarto o `fim` do `usePedidoConferido`, com `reenvia` onde o servidor reconhece o arquivo que já tem (perguntar é mandar de novo) |
| anexar um arquivo que sobe assim que se escolhe | `AnexarNaHora` (o botão, com o girador e o andamento) e, embaixo, `<FichaDoEnvio calada>`, com o nome, a barra, o motivo da recusa e "Tentar novamente" com o mesmo arquivo (`desligado` enquanto outro ato da tela corre); na área de soltar um arquivo só, a `FichaDoEnvio` sozinha |
| anexar vários arquivos de uma vez | `useFilaDeEnvio` e `<FilaDoEnvio>` (`arquivosKit.tsx`): sobem um atrás do outro, os soltos no meio entram na fila, e o recusado fica com o motivo e "Tentar novamente" sem segurar os outros. `aoAcabar` é a hora de ler a tela de novo; roda outra vez se o servidor disser depois que um deles entrou. Quem sai da página lê os recusados numa mensagem só e, do que o servidor disse depois que entrou, "Documento anexado."; `dizOFim` na tela cujo `aoAcabar` já mostra a sua |
| emitir uma certidão no site do emissor | `BotaoEmitir` (`emitirCertidao.tsx`): abre o site em outra aba e copia o CNPJ, com a mensagem |
| anexar PDF de certidão ou da folha do DP, de qualquer tela | `JanelaAnexo`, com `empresaPadrao` e `tipoPedido` quando a tela já sabe a empresa e o documento; `ref.escolher()` abre a escolha (ou reabre a fila pendente) e `ref.receber(arquivos)` recebe o que foi arrastado |

## Moldura

A moldura aprovada em 03/12/2026 (`Moldura.tsx`, `menuMoldura.ts`, `Sino.tsx`, `Busca.tsx`) vale em toda rota logada.

- **Menu**: 240 px, recolhido em 90 px a partir de 1280 px (a escolha fica guardada no navegador); abaixo de 1280,
  gaveta com o X, de no máximo 85% da largura, que fecha no Esc, no véu e ao seguir um link. Oito itens sem subitens,
  a Início no alto e os grupos Operação, Gestão e Sistema; o item aceso é o da área (`itemAceso`).
- **Topo**: a busca (Ctrl K, ⌘ K ou "/"; abaixo de 1280, a lupa abre a linha da busca), o sino e o menu da conta. A
  diretoria não tem sino. O ponto vermelho no avatar avisa a conta Microsoft desconectada.
- **A moldura por último**: o sino, a conta de e-mail, a leitura das respostas e a faixa da instalação pedem os dados juntos,
  quando os da primeira tela chegaram, ou em 6 s (`depoisDaTela`, em `velocidade.ts`), e ficam fora do tempo de abertura que o
  app manda para o log (`semContar`). A janela do dia pede antes deles, com a moldura, porque abre por cima da página; se a
  pessoa já clicou, digitou ou rolou nela, a janela espera a próxima tela (`usoDaTela.ts`).
- **Sino**: lê `GET /api/sino` ao abrir e a cada 5 minutos. A falha leva ao passo onde se resolve; só a resposta do
  órgão tem o X, que a marca como vista. O clique nela só leva à página: ela conta como vista quando a primeira linha
  do texto dela aparece na tela (`useMostradas`, `useRespostas.ts`), e o aviso com mais de uma mensagem, quando todas apareceram.
- **Aviso da página**: endereço fora do perfil leva à Início com o aviso azul no alto do `main` ("Acesso restrito à
  Administração." ou "Essa página não está liberada para o seu perfil."), que fecha no X e sai ao ir para outra tela.
- **Instalação não autorizada**: a faixa vermelha do kit (`.k-faixa-instalacao`) no pé da moldura.
- **Sessão expirada**: o 401 de qualquer pedido abre a janela presa do kit por cima da página, sem desmontá-la
  (`SessaoExpirada.tsx`, `docs/adr/0022`). A tela Entrar, fora da moldura, é a `.k-entrar` do kit (`Login.tsx`), com o
  mesmo formulário da janela (`entrarComum.tsx`); o que o kit não desenha fica em `entrar.css`, prefixo `entrar-`.
- **Abertura**: enquanto a sessão é conferida, 1 s em branco e depois o girador do kit. Quem o desenha é o `index.html`, já na
  primeira pintura; a folha de estilo baixa sem segurar essa pintura (`folhaSemSegurar`, em `vite.config.ts`) e nenhuma tela
  aparece antes de ela valer (`abertura.ts`).
- **Página antiga na moldura**: o `Caminho` de hoje no alto (o título das telas de lista) e, nas áreas com mais de uma
  vista (Medições, Documentos, Financeiro, Licitações), as abas provisórias de `abasDe`, com os nomes de hoje. A tela
  refeita no kit traz o próprio cabeçalho e as abas dela, e o caminho e a fileira provisória saem dela.

## Acabamento (#1012)

Decisão do dono de 15/12/2026, pelas dicas dos vídeos (issue #1012):

- **Uma ação principal por área** (cartão, janela, alto da página): um `.k-botao--cheio`, na cor de destaque, que no kit é
  o azul de ação `--ta-marca`; as outras em contorno ou texto. O botão cheio de linha de tabela não conta.
- **Cantos concêntricos.** A caixa arredondada encostada no canto de outra leva o raio de fora menos a folga entre as
  duas (o `.k-cartao__rolagem` de 15 px dentro do cartão de 16 com borda de 1; a seta do `.k-periodo`, 6 px a 4 px do
  canto 10). Folga de metade do raio de fora ou mais deixa o de dentro livre.
- **Comemoração só no fim do ciclo.** O Recebido registrado à mão confirma com `useMensagem({ comemorar: true })`: o
  visto entra elástico e oito fagulhas saem dele uma vez, em `--duracao-festa` (`tokens.css`); nada fica na tela depois, e com menos
  movimento não aparece. Nenhum outro ato comemora.
- **Contraste**: texto a 4,5:1 sobre o fundo de verdade (3:1 no texto grande). Sobre o vermelho-50 da linha `--ruim` o
  apoio cinza-500 não passa e sobe a cinza-700. Texto desligado fica de fora (WCAG 1.4.3).
- **Sem itálico** nas folhas da TA; o título quebra em linhas equilibradas (`text-wrap: balance`, `ta-casca.css`).
- A prova (`auditoria.mjs`) acusa na tela aberta: contraste baixo, mais de uma ação principal, itálico solto, botão
  da fundação antiga (`.btn`) fora da ilha `.ta-legado` e canto não concêntrico.

## Auditoria

A prova das telas (`scripts/prova/auditoria.mjs`) escolhe a escala pela raiz: numa tela com `data-identidade="ta"`
acusa letra fora de Outfit, tamanho fora da escala acima e canto fora da escala de raios. Nas demais, nada mudou.

## Redesenho das próximas telas

O caminho que a Início percorreu em 30/11/2026, na ordem. Cada passo existe porque a falta dele custou uma rodada.

1. **Conteúdo antes da aparência.** O que a tela mostra é decidido com o dono antes de qualquer desenho. Motivo: passar
   a tela antiga para a aparência nova repete as mesmas informações na mesma posição (decisão do dono).
2. **Só o que nasce no sistema.** Número que depende de baixa no RM (recebido, a receber) fica fora da primeira tela de
   uma área; continua na página que o confere. Motivo: depende de alguém lançar depois, e a tela mostraria atraso que
   não é da obra (decisão do dono).
3. **Texto técnico e curto.** Título de bloco é substantivo ("Próximos vencimentos"); sem frase de apoio, sem
   saudação, sem linha de título com o mês. Vale `.claude/rules/texto-na-tela.md`.
4. **A referência é a página que o dono viu**, `https://react-demo.tailadmin.com/`. A demonstração gratuita e o
   repositório gratuito do TailAdmin são de uma versão anterior, com outros cinzas e outros gráficos.
5. **Medir, não imitar.** A aparência se confere por medida (estilo computado e caixa de cada elemento, com o
   Playwright) contra a referência, e depois contra o protótipo aprovado. Motivo: o primeiro protótipo, feito de olho,
   foi reprovado pelo dono à primeira comparação. Na captura de página inteira, desligar transições e animações
   antes: a margem do conteúdo sai fotografada no meio do caminho.
6. **Protótipo aprovado antes do código**, com dado fictício, fora da árvore do repositório.
7. **Na construção:** o contrato da resposta escrito antes, para servidor e tela andarem juntos; os números pela
   regra de `.claude/rules/paineis.md`; a segunda revisão independente; e a tela real medida contra o protótipo com a
   prova (`scripts/prova`), usando na resposta simulada os mesmos valores do protótipo.

O que a próxima tela encontra pronto e o que falta (estado de 30/11/2026, depois da lista de Medições, issue #923):

- **Telas redesenhadas**: a Início (`Inicio.tsx`, `ta-inicio.css`), a lista de Medições (`MedicoesLista.tsx`,
  `ta-medicoes.css`) e a página da medição. `App.tsx` as põe direto na moldura; as demais entram na ilha `.ta-legado`.
- **Peças comuns** em `pecasTa.tsx` e `ta-pecas.css`: cartão (`.ta-cartao`), selo (`SeloTa`: cinco tons, pequeno, com
  seta e com dica), contador (`.ta-conta`), abas (`AbasTa`, a baixa e a alta, com contador), botão contornado (o de
  40 px e o de 44, ao lado de campo), botão cheio da linha (`.ta-btn-cheio`), campo de busca de lista (`.ta-procura`),
  caixa de marcar (`.ta-opcao`), a base de tabela (`.ta-tabela`) e o menu de botão (`MenuTa`). Tela nova usa a peça;
  não escreve outra com a mesma função.
- **Ainda dentro de Medições**, por só ela usar: o cartão de número (`.ta-numero`), a linha do título com as setas de
  mês, a barra dos passos e o painel do filtro com caixas de marcar (`Filtro`, em `MedicoesLista.tsx`). A segunda
  tela que precisar de um deles move para as peças comuns.
- **Filtro e aba no endereço**: a aba que filtra a mesma lista vai na busca (`?situacao=`), a vista com outro
  conteúdo vai no caminho (`/medicoes/anteriores`), os filtros de várias escolhas vão na busca separados por `;`
  (`listaMedicoes.ts`). O texto da busca por nome fica só na tela.
- **Medir a tela real**: a prova tem as telas `medicoes-prototipo` e `medicoes-anteriores-prototipo`
  (`scripts/prova/telas.mjs`), com a resposta do protótipo em `simulados.mjs`. A comparação é por estilo computado e
  caixa de cada elemento, a tela real e o protótipo abertos na mesma largura; confere-se também a Início antes e
  depois de mexer numa peça comum (a medição dela não pode mudar).
- **Gráficos são SVG próprio** (`GraficosTa.tsx`: barras, meio arco e área). O ApexCharts, que o TailAdmin usa, só é
  gratuito a partir da versão 5 para empresa com faturamento anual abaixo de 2 milhões de dólares; a regra do projeto
  é não ter esse custo.
- **A moldura não tem caminho.** A tela de detalhe redesenhada traz o próprio cabeçalho com o caminho
  (`CabecaPagina`); a que ainda não foi refeita fica na ilha `.ta-legado` com o `Caminho` de hoje, que ainda escreve
  as áreas antigas de `AREAS` (`navegacao.ts`).
- **Obras e a página da obra estão no kit** (protótipo aprovado de 03/12/2026): `ObrasLista.tsx` com as contas puras
  em `obrasDados.ts` e a folha `ta-obras.css`; `ObraPagina.tsx` (lateral `ObraLado`, abas `ObraMedicoes`,
  `ObraPrazos`, `ObraContrato`) com a folha `ta-obra.css`. A página do contratante deixou de existir: o endereço dela
  abre a lista de Obras no chip do contratante (`?contratante=<chave>`). Medições e SIGA recortam pelo nome do
  contratante, o Financeiro pela chave; o link do grupo manda cada um no que a tela lê. As regras das folhas de tela
  levam o prefixo `.ta ` para ganhar das do kit, que carregam depois.
- **O que espera o dono** está em `docs/backlog.md` (linhas de 30/11/2026 sobre Medições): o quadro do mês, o nome de
  exibição da obra, os dois sentidos de "Protocolado" e de "Aprovado" e a janela "Iniciar".
