// As telas que a prova percorre (issues #701 e #702). ESTE e' o unico lugar que lista telas e perfis: a captura
// (`capturar.mjs`) e o teste de ponta a ponta da CI (`ponta_a_ponta.py`, job `ponta-a-ponta`) leem daqui.
//
// Mudou o menu, entrou ou saiu tela? Mexa so' aqui. Exemplo: o redesenho trocou "A receber" e "Carteira" pelo
// "Fechamento" (#748) e trouxe o "Resumo das medicoes" (#749): sairam as linhas `a-receber` e `carteira*` e
// entraram `fechamento`, `resumo-medicoes` e a vista QDOP da lista de Obras (`obras-qdop`).
//
// Cada tela diz:
//   rota     a tela do roteador (`frontend/src/rota.tsx`) que ela abre. Toda rota de la' precisa de uma tela aqui ou
//            de uma linha em ROTAS_FORA, com o motivo: `capturar.mjs` recusa rodar sem isso
//   id       nome curto; vira o nome do arquivo da captura e o que `--telas` aceita
//   caminho  a URL. `:obra`, `:medicao` e `:empresa` sao trocados por um registro do banco da prova: a primeira
//            obra com medicao, a primeira medicao dela e a primeira empresa com certidao exigida (ver `capturar.mjs`)
//   perfis   quem abre a tela na prova (o menu de cada perfil esta' em frontend/src/navegacao.ts)
//   espera   seletor do conteudo principal: sem ele visivel, a tela nao carregou
//   menu     so' quando o link do menu e' outro endereco que leva a esta tela (hoje nenhuma: todo item abre o proprio)
//   passos   o que fazer depois de a tela abrir, para chegar ao ESTADO a conferir (janela, formulario, aba):
//            { clicar: seletor }, { preencher: [seletor, texto] }, { escolher: [seletor do <select>, valor] } ou
//            { arquivo: [seletor do campo, nome do PDF] }. Com passos, `espera` e' o seletor do estado ja' aberto
//   simular  respostas da API trocadas so' nesta tela: { caminho: /regex do caminho/, metodo: "GET", status: 200,
//            corpo: {...} }. Serve para a tela vazia, a tela de erro e o que o cadastro de exemplo nao alcanca.
//            `corpo` pode ser funcao dos registros da prova, e `ajustar: (resposta, registros) => resposta` muda a
//            resposta verdadeira em vez de troca-la
//   erro     true quando a tela DEVE mostrar o aviso de erro (a falha foi simulada); sem ele, aviso de erro reprova
//   parou    true quando a tela DEVE cair na tela "A tela parou de responder" (a resposta simulada quebra o desenho)
//   destino  o caminho em que a tela termina, quando ela so' leva a outra (`/notas/envio/:id` abre a pagina da medicao)
//   emHttp   true abre a tela sem `navigator.clipboard`, como na producao, que roda em http (a prova roda em
//            localhost, onde o navegador o da'): para a copia que precisa funcionar sem ele
//   medicaoQue  o ato que a tela abre (chave de ATOS_DA_MEDICAO): `:obra` e `:medicao` viram a primeira medicao que
//            ainda aceita esse ato, e nao a primeira do banco (numa copia do banco ela esta' recebida e o botao nao
//            existe). Sem medicao nesse estado a tela sai como "sem registro", que nao reprova. `--medicao` manda
//
// Todo item do menu de um perfil precisa de uma tela aqui para esse perfil: a prova reprova o item sem tela.
import { avisosEmVolume, semAvisos, cabecalhoCom, cabecalhoEmDia, CUSTO_DA_OBRA, detalheDoEnvio, notasComOutraNota, espelhoEnviadoPorFora, espelhoGerado, falha,
         fechamentoComValores, fichaComNecessario, inicioSimulado, listaDoPrototipo, semAvisoDePrazo,
         medicaoComEspelhoEnviadoPorFora, medicaoComEspelhoGerado, medicaoComExcluidosNoRm, obrasComAParte, reconciliacaoComBaixados,
         medicaoComNotaDivergente, medicaoComNotaEmitida, medicaoDaMtpar, NOTAS_COM_DIVERGENCIA, notasAEnviar, notasComEnvioAberto,
         PDF_ILEGIVEL,
         prazosEmEncerramento, prazosParalisada, PREVIA_DO_ESPELHO, PROTOCOLO_ID, RESPOSTA_QUE_QUEBRA, resumoEmQuadro, RM_EXCLUSAO_RECUSADA,
         SIGA_COM_NAO_LIDOS, SIGA_COM_PROCESSOS, SIGA_SO_MEDICOES } from "./simulados.mjs";
import { fechamentoEmAbas } from "./simulados.mjs";   // #815: em linha propria, para nao mexer na lista de cima

import { carteiraSimulada, filaSimulada, painelDaCarteira } from "./simulados.mjs";
import { cabecalhoDeNomeLongo } from "./simulados.mjs";
import { aReceberComNotas } from "./simulados.mjs";   // #816: em linha propria, para nao mexer nas listas de cima
// peca "inicio" (19/11/2026, #805): a matriz obra por competencia no Resumo das medicoes
import { matrizEmVolume, matrizVazia } from "./simulados.mjs";
import { LOGIN_NO_LIMITE, LOGIN_RECUSADO } from "./simulados.mjs";   // #821: os estados do login (ESTADOS_DO_LOGIN)

export const PERFIS = ["admin", "engenharia", "diretoria"];
export const LARGURAS = [1440, 1024, 390];

// Os links do menu lateral (a moldura do kit, `frontend/src/Moldura.tsx`, em toda tela logada desde 03/12/2026): mudou a
// moldura, muda aqui.
export const MENU = ".k-casca__lateral a.k-menu__item";

const TODOS = PERFIS;
const OPERA = ["admin", "engenharia"];        // quem lanca medicao e envia e-mail
const SO_ADMIN = ["admin"];
const VE_LICITACOES = ["admin"];                // quem tem `ver_licitacoes` (backend/app/permissoes.py, #908)
const SEM_LICITACOES = ["engenharia", "diretoria"];

const MEDICAO = "/obras/:obra/medicoes/:medicao";
// A medicao que ainda aceita cada ato da pagina (`medicaoQue`), pelo mesmo criterio da pagina e do servidor:
// `PROXIMOS` de frontend/src/medicao.ts (espelho de `medicoes.TRANSICOES`) para cancelar e desistir; o recebimento
// manual (`PassoPagamento`: so' o admin) em `protocolada`, `nf_emitida` ou na que recebe sem protocolo (#743); o
// protocolo feito fora (`MedicaoPagina`, passo "Envio da nota" ja' feito) nas protocoladas, se a obra tem esse passo.
// `m` e' a linha de `/api/contratos/:id/medicoes`.
const ACEITA = (estado, destino) => ({
  prevista: ["cancelada", "desistida"], planilha_gerada: ["cancelada", "desistida"],
  planilha_enviada: ["cancelada", "desistida"], boletim_recebido: ["cancelada", "desistida"],
  espelho_gerado: ["cancelada"], espelho_enviado: ["cancelada"], nota_emitida: ["cancelada"],
  protocolada: ["recebida", "cancelada", "desistida"], nf_emitida: ["recebida", "cancelada", "desistida"],
}[estado] ?? []).includes(destino);
export const ATOS_DA_MEDICAO = {
  cancelar: m => ACEITA(m.estado, "cancelada"),
  desistir: m => ACEITA(m.estado, "desistida"),
  receber: m => ACEITA(m.estado, "recebida") || m.recebe_sem_protocolo === true,
  "protocolo-fora": m => ["protocolada", "nf_emitida"].includes(m.estado) && (m.passos ?? [5]).includes(5),
};
const JANELA = "dialog[open] .iniciar__caixa";
// issue #805: a carteira de quatro contratantes no lugar do cadastro de exemplo (ver simulados.mjs)
const comCarteira = [
  { caminho: /^\/api\/contratos$/, corpo: carteiraSimulada },
  { caminho: /^\/api\/diretoria$/, ajustar: painelDaCarteira },
  // #818: as abas da pagina dos contratantes da carteira que o cadastro de exemplo nao tem
  ...ABAS_DA_CARTEIRA,
];
// issue #805: o mes de Medicoes com medicao em cada grupo da fila (ver simulados.mjs)
const comFila = [{ caminho: /^\/api\/medicoes\/fila$/, ajustar: filaSimulada }];
// issue #925: a fila de Medicoes com os valores do prototipo aprovado (ver simulados.mjs)
const comLista = [{ caminho: /^\/api\/medicoes\/lista$/, ajustar: listaDoPrototipo() }];
const maisAcoes = item => [{ clicar: '#conteudo button:has-text("Mais ações")' }, { clicar: `#conteudo [role=menuitem]:has-text("${item}")` }];
const passo = nome => [{ clicar: `nav.ta-medp__passos button:has-text("${nome}")` }];
// a medicao com a nota emitida e o envio ao orgao por fazer (ver simulados.mjs)
const MEDICOES_DA_OBRA = /^\/api\/contratos\/\d+\/medicoes$/;
const comNotaAEnviar = familia => [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComNotaEmitida },
  { caminho: /^\/api\/notas\/a-enviar$/, corpo: notasAEnviar(familia) },
];
// o espelho gerado e ainda nao enviado ao faturamento, com a previa do e-mail (ver simulados.mjs)
const comEspelhoGerado = [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComEspelhoGerado },
  { caminho: /^\/api\/contratos\/\d+\/espelho$/, ajustar: espelhoGerado },
  { caminho: /^\/api\/espelhos\/\d+\/envio$/, corpo: PREVIA_DO_ESPELHO },
];
// issue #798: o espelho com o envio ao faturamento registrado como feito por fora
const comEspelhoEnviadoPorFora = [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComEspelhoEnviadoPorFora },
  { caminho: /^\/api\/contratos\/\d+\/espelho$/, ajustar: espelhoEnviadoPorFora },
];
// o envio da nota ja' comecado (com protocolo): a linha do envio abre o e-mail ao orgao
const comEnvioAberto = divergente => [
  { caminho: MEDICOES_DA_OBRA, ajustar: divergente ? medicaoComNotaDivergente : medicaoComNotaEmitida },
  { caminho: /^\/api\/notas\/a-enviar$/, corpo: notasComEnvioAberto(divergente) },
  { caminho: /^\/api\/notas\/envio\/\d+$/, corpo: detalheDoEnvio(divergente) },
  ...(divergente ? [{ caminho: /^\/api\/medicoes\/\d+\/notas$/, corpo: NOTAS_COM_DIVERGENCIA }] : []),
];
// issue #925: o passo abre o e-mail ja' montado (sem carta); "Enviar sem ela, com justificativa" abre a justificativa
const abrirEnvio = passo("Envio da nota");
const comOutraNota = [...comEnvioAberto(false).filter(s => !String(s.caminho).includes("a-enviar")),
  { caminho: /^\/api\/notas\/a-enviar$/, corpo: notasComOutraNota }];
const OBRA_GRADE = ".obra-grade";
// issue #803: a obra com a execucao em dia e o necessario por mes; `noRitmo` poe o ritmo acima dele
const comNecessario = noRitmo => [
  { caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: cabecalhoEmDia },
  { caminho: /^\/api\/contratos\/\d+\/ficha$/, ajustar: fichaComNecessario(noRitmo) },
  { caminho: /^\/api\/inicio$/, ajustar: semAvisoDePrazo },
];
// issue #822: a pagina da obra fora da regua do andamento: o motivo no lugar da leitura; o selo da conclusao fica (19/11).
// `noFim`: a execucao termina no mes que vem (duas competencias)
import { cabecalhoNoFim, fichaForaDaRegua } from "./simulados.mjs";
const foraDaRegua = (fora, noFim = false) => [
  { caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: noFim ? cabecalhoNoFim : cabecalhoEmDia },
  { caminho: /^\/api\/contratos\/\d+\/ficha$/, ajustar: fichaForaDaRegua(fora, noFim) },
  { caminho: /^\/api\/inicio$/, ajustar: semAvisoDePrazo },
];
// issue #805: a fila de avisos com o volume da producao (dezenas de vencidos em varias obras, um aviso de cada assunto
// pelo menos; ver simulados.mjs). O servidor recorta a fila pelo perfil, e a simulada tambem: a tela entra duas vezes
// na lista com o mesmo id, uma para quem opera (com certidao, prazo a vencer, nota e SIGA) e outra para a diretoria
const comAvisosEmVolume = tela => [
  { ...tela, perfis: OPERA, simular: [{ caminho: /^\/api\/inicio$/, ajustar: avisosEmVolume("operacao") }] },
  { ...tela, perfis: ["diretoria"], simular: [{ caminho: /^\/api\/inicio$/, ajustar: avisosEmVolume("diretoria") }] },
];

// issue #805: o SIGA com processos, que o cadastro de exemplo nao tem (ver simulados.mjs)
const comSiga = corpo => [{ caminho: /^\/api\/siga$/, corpo }];
// issue #805: o mes do Resumo das medicoes com medicao em cada etapa (ver simulados.mjs)
const comResumo = opcoes => [{ caminho: /^\/api\/resumo-medicoes$/, ajustar: resumoEmQuadro(opcoes) }];

export const TELAS = [
  // ---- Inicio
  { rota: "inicio", id: "inicio", caminho: "/inicio", perfis: TODOS, espera: ".ta-inicio .ta-grafico--area" },
  { rota: "inicio", id: "inicio-erro", caminho: "/inicio", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/inicio\/painel$/) },
  // a Inicio na identidade TA (docs/adr/0019), com respostas inteiras no formato do contrato (ver simulados.mjs): os dois
  // selos de variacao (o medido sobe, o protocolado cai), nada medido, seis vencimentos nos tres tons com um vencido, e
  // sete contratantes (cinco barras e "Outros")
  { rota: "inicio", id: "inicio-variacoes", caminho: "/inicio", perfis: ["diretoria"], espera: ".ta-metrica__linha .ta-selo--ruim",
    simular: [{ caminho: /^\/api\/inicio\/painel$/, corpo: inicioSimulado({ prototipo: true }) }] },
  { rota: "inicio", id: "inicio-vazio", caminho: "/inicio", perfis: ["diretoria"], espera: ".ta-cartao .ta-vazio",
    simular: [{ caminho: /^\/api\/inicio\/painel$/, corpo: inicioSimulado({ vazio: true }) }] },
  // oito linhas, seis na tela: "Ver todos" abre as outras duas na propria tabela
  { rota: "inicio", id: "inicio-vencimentos", caminho: "/inicio", perfis: TODOS, antes: ".ta-venc tbody tr:nth-child(6)",
    espera: ".ta-venc tbody tr:nth-child(8)", passos: [{ clicar: ".ta-botoes > button.ta-btn-contorno[aria-expanded=false]" }],
    simular: [{ caminho: /^\/api\/inicio\/painel$/, corpo: inicioSimulado({ vencimentosMais: 2 }) }] },
  { rota: "inicio", id: "inicio-outros", caminho: "/inicio", perfis: TODOS, espera: ".ta-grafico--barras svg",
    simular: [{ caminho: /^\/api\/inicio\/painel$/, corpo: inicioSimulado({ barras: 7 }) }] },
  // a ultima rede: uma resposta que a tela nao sabe desenhar derruba o desenho e aparece "A tela parou de responder"
  { rota: "inicio", id: "tela-parou", caminho: "/inicio", perfis: TODOS, espera: ".falha", parou: true,
    simular: [{ caminho: /^\/api\/inicio\/painel$/, corpo: RESPOSTA_QUE_QUEBRA }] },
  // a janela "Sessao expirada" por cima da tela (tela Entrar aprovada em 03/12/2026, docs/adr/0022): o 401 de um pedido
  // qualquer depois de entrar a abre (api.ts). Quem envia: a leitura do sino; a diretoria (sem sino): a da propria Inicio,
  // que mostra atras da janela a falha de leitura com a frase do 401 ("Sessão expirada: entre novamente para continuar.")
  { rota: "inicio", id: "sessao-expirada", caminho: "/inicio", perfis: OPERA, espera: "dialog.k-janela--presa[open] input[name=senha]",
    simular: [{ caminho: /^\/api\/sino$/, status: 401, corpo: { detail: "Sessão inválida ou expirada" } }] },
  { rota: "inicio", id: "sessao-expirada", caminho: "/inicio", perfis: ["diretoria"], espera: "dialog.k-janela--presa[open] input[name=senha]", erro: true,
    simular: [{ caminho: /^\/api\/inicio\/painel$/, status: 401, corpo: { detail: "Sessão inválida ou expirada" } }] },

  // ---- Medicoes na identidade TA, uma fila sem mes (#925): com o cadastro de exemplo e com a resposta do prototipo
  // aprovado em 01/12/2026 (`-prototipo`; ver simulados.mjs), em que a tela real e' medida contra ele. O filtro aberto,
  // as concluidas no mes abertas, a fila vazia, a janela de iniciar (o "Iniciar medicao" da obra sem medicao) e a falha.
  // A diretoria tem Medicoes no menu (moldura do kit, 03/12/2026) e le a tela sem botao de ato.
  { rota: "medicoes", id: "medicoes", caminho: "/medicoes", perfis: TODOS, espera: ".ta-med__tabela tbody tr" },
  { rota: "medicoes", id: "medicoes-prototipo", caminho: "/medicoes", perfis: TODOS, espera: ".ta-med__tabela .ta-selo--seta", simular: comLista },
  { rota: "medicoes", id: "medicoes-concluidas", caminho: "/medicoes", perfis: SO_ADMIN, antes: ".ta-med__concl button",
    espera: ".ta-med__concl button[aria-expanded=true]", simular: comLista, passos: [{ clicar: ".ta-med__concl button" }] },
  { rota: "medicoes", id: "medicoes-filtro", caminho: "/medicoes", perfis: SO_ADMIN, antes: ".ta-med__tabela .ta-selo--seta",
    espera: ".ta-filtro__painel:not([hidden]) .ta-opcao", simular: comLista, passos: [{ clicar: ".ta-filtro > button" }] },
  { rota: "medicoes", id: "medicoes-vazia", caminho: "/medicoes", perfis: SO_ADMIN, espera: ".ta-med__vazio",
    simular: [{ caminho: /^\/api\/medicoes\/lista$/, ajustar: listaDoPrototipo({ vazia: true }) }] },
  { rota: "medicoes", id: "medicoes-iniciar", caminho: "/medicoes", perfis: OPERA, antes: ".ta-med__tabela button.ta-btn-cheio", espera: JANELA,
    simular: comLista, passos: [{ clicar: ".ta-med__tabela button.ta-btn-cheio" }] },
  { rota: "medicoes", id: "medicoes-erro", caminho: "/medicoes", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/medicoes\/lista$/) },
  // ---- o quadro do mes (#643), que segue na casca antiga e espera a decisao do dono (docs/backlog.md): o cadastro de
  // exemplo e o mes simulado, com medicao em cada passo (`filaSimulada`)
  { rota: "medicoes", id: "medicoes-quadro", caminho: "/medicoes/quadro", perfis: TODOS, espera: ".medicoes__painel" },
  { rota: "medicoes", id: "medicoes-quadro-cheio", caminho: "/medicoes/quadro", perfis: TODOS, espera: ".quadro__tabela .quadro__grupo",
    simular: comFila },
  // ---- Resumo das medicoes em quadro por etapa (#805): o cadastro de exemplo, e o mes simulado (ver simulados.mjs)
  // com medicao em cada etapa, as diferencas para o pedido, as obras sem medicao e os meses anteriores, nas duas
  // vistas, na aba dos meses anteriores, com o filtro por contratante (etapas vazias) e no mes sem medicao
  { rota: "resumo-medicoes", id: "resumo-medicoes", caminho: "/resumo-medicoes", perfis: TODOS, espera: ".rdm-abas" },
  { rota: "resumo-medicoes", id: "resumo-medicoes-quadro", caminho: "/resumo-medicoes", perfis: TODOS, espera: ".rdm-quadro .rdm-cartao .diferenca",
    simular: comResumo() },
  { rota: "resumo-medicoes", id: "resumo-medicoes-tabela", caminho: "/resumo-medicoes?vista=tabela", perfis: ["diretoria"],
    espera: ".rdm-tabela--etapas .rdm-grupo", simular: comResumo() },
  { rota: "resumo-medicoes", id: "resumo-medicoes-anteriores", caminho: "/resumo-medicoes?aba=anteriores", perfis: ["diretoria"],
    espera: ".rdm-tabela--etapas .rdm-grupo", simular: comResumo() },
  { rota: "resumo-medicoes", id: "resumo-medicoes-contratante", caminho: "/resumo-medicoes?contratante=MTPAR", perfis: ["diretoria"],
    espera: ".rdm-quadro .rdm-coluna__vazia", simular: comResumo({ contratante: "MTPAR" }) },
  { rota: "resumo-medicoes", id: "resumo-medicoes-vazio", caminho: "/resumo-medicoes", perfis: ["diretoria"], espera: ".rdm-vazio",
    simular: comResumo({ vazio: true }) },
  { rota: "resumo-medicoes", id: "resumo-medicoes-erro", caminho: "/resumo-medicoes", perfis: SO_ADMIN, espera: "#conteudo [role=alert]",
    erro: true, simular: falha(/^\/api\/resumo-medicoes$/) },
  // peca "inicio" (19/11/2026, #805): a matriz obra por competencia, que saiu da Inicio, na aba "Últimos 12 meses":
  // com o cadastro de exemplo (os tres perfis, que viam a matriz na Inicio), com o volume da carteira, sem obra ativa
  // e com a leitura da matriz falhando
  { rota: "resumo-medicoes", id: "resumo-medicoes-12-meses", caminho: "/resumo-medicoes?aba=12-meses", perfis: TODOS, espera: ".rdm-matriz" },
  { rota: "resumo-medicoes", id: "resumo-medicoes-12-meses-cheia", caminho: "/resumo-medicoes?aba=12-meses", perfis: ["diretoria"],
    espera: ".rdm-matriz .rdm-matriz__celula--atrasado", simular: [{ caminho: /^\/api\/resumo-medicoes\/matriz$/, ajustar: matrizEmVolume }] },
  { rota: "resumo-medicoes", id: "resumo-medicoes-12-meses-vazia", caminho: "/resumo-medicoes?aba=12-meses", perfis: ["diretoria"],
    espera: ".rdm-matriz .rdm-vazio", simular: [{ caminho: /^\/api\/resumo-medicoes\/matriz$/, ajustar: matrizVazia }] },
  { rota: "resumo-medicoes", id: "resumo-medicoes-12-meses-erro", caminho: "/resumo-medicoes?aba=12-meses", perfis: SO_ADMIN,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/resumo-medicoes\/matriz$/) },

  // ---- Obras em niveis (#805): "Por contratante" (a entrada), "Todas as obras", "Andamento" e o QDOP; a pagina de
  // um contratante; a lista vazia e a falha. As telas `-carteira` trocam o cadastro de exemplo (um orgao, duas obras)
  // por uma carteira de quatro contratantes, com obra devagar, em atencao, adiantada, paralisada e vencida
  { rota: "obras", id: "obras", caminho: "/obras", perfis: TODOS, espera: ".obras-contratantes" },
  { rota: "obras", id: "obras-carteira", caminho: "/obras", perfis: TODOS, espera: ".obras-contratantes .obras-etiquetas .selo",
    simular: comCarteira },
  { rota: "obras", id: "obras-todas", caminho: "/obras/todas", perfis: TODOS, espera: ".obras-posicao" },
  { rota: "obras", id: "obras-todas-carteira", caminho: "/obras/todas", perfis: TODOS, espera: ".obras-posicao .andamento",
    simular: comCarteira },
  { rota: "obras", id: "obras-todas-reajustes", caminho: "/obras/todas", perfis: ["diretoria"], antes: ".obras-reajustes",
    espera: ".obras-reajustes[open] table", simular: comCarteira, passos: [{ clicar: ".obras-reajustes > summary" }] },
  { rota: "obras", id: "obras-andamento", caminho: "/obras/andamento", perfis: TODOS, espera: ".obras-painel" },
  { rota: "obras", id: "obras-andamento-carteira", caminho: "/obras/andamento", perfis: TODOS, espera: ".obras-andamento .andamento",
    simular: comCarteira },
  { rota: "obras", id: "obras-qdop", caminho: "/obras/qdop", perfis: TODOS, espera: "#conteudo .cartao" },
  // a pagina do contratante: o do cadastro de exemplo (a familia "sinfra"); da carteira simulada, um com prazo de
  // pagamento e de tudo um pouco (SINFRA, com as encerradas a' vista) e um sem prazo no sistema (MTPAR)
  { rota: "contratante", id: "contratante", caminho: "/obras/contratante/sinfra", perfis: TODOS, espera: ".obras-do-contratante" },
  { rota: "contratante", id: "contratante-carteira", caminho: "/obras/contratante/sinfra", perfis: TODOS,
    espera: ".obras-do-contratante .andamento", simular: comCarteira },
  { rota: "contratante", id: "contratante-todas", caminho: "/obras/contratante/sinfra?situacao=todas", perfis: ["diretoria"],
    espera: ".obras-do-contratante .andamento", simular: comCarteira },
  { rota: "contratante", id: "contratante-sem-prazo", caminho: "/obras/contratante/mtpar", perfis: ["diretoria"],
    espera: ".obras-do-contratante .andamento", simular: comCarteira },
  // decisao do dono de 19/11/2026: a obra com o prazo no fim e sem aviso no farol (Pref. Cuiabá, na carteira simulada)
  // diz "Prazo no fim · execução até dd/mm" na Situação, no lugar de "Em dia"
  { rota: "contratante", id: "contratante-prazo-no-fim", caminho: "/obras/contratante/pref-cuiaba", perfis: ["diretoria"],
    espera: ".obras-do-contratante .obras-situacao__prazo", simular: comCarteira },
  { rota: "contratante", id: "contratante-nao-encontrado", caminho: "/obras/contratante/nao-existe", perfis: SO_ADMIN, espera: "#conteudo .vazio" },
  { rota: "contratante", id: "contratante-erro", caminho: "/obras/contratante/sinfra", perfis: SO_ADMIN, espera: "#conteudo [role=alert]",
    erro: true, simular: falha(/^\/api\/contratos$/) },
  { rota: "obras", id: "obras-a-parte", caminho: "/obras", perfis: ["diretoria"], espera: ".em-aberto-a-parte",
    simular: [{ caminho: /^\/api\/contratos$/, ajustar: obrasComAParte }] },
  { rota: "obras", id: "obras-vazia", caminho: "/obras/todas", perfis: SO_ADMIN, espera: ".obras-painel .vazio",
    simular: [{ caminho: /^\/api\/contratos$/, corpo: [] }] },
  { rota: "obras", id: "obras-erro", caminho: "/obras", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/contratos$/) },

  // ---- Avisos (#805): a pagina propria com o cadastro de exemplo; com o volume da producao (dezenas de vencidos em
  // varias obras, todos os assuntos), fechada e com uma obra aberta; filtrada por uma obra e por um assunto (o
  // endereco de antes, `?familia=nota`, abre a aba Medicoes); vazia; a falha; e o endereco de antes, de quando os
  // Avisos abriam dentro de Obras
  { rota: "avisos", id: "avisos", caminho: "/avisos", perfis: TODOS, espera: ".avs-numeros" },
  ...comAvisosEmVolume({ rota: "avisos", id: "avisos-volume", caminho: "/avisos", espera: ".avs-vencidos" }),
  ...comAvisosEmVolume({ rota: "avisos", id: "avisos-volume-aberta", caminho: "/avisos", antes: ".avs-vencidos", espera: ".avs-vencido__itens",
    passos: [{ clicar: ".avs-vencido:nth-child(1) .avs-abre" }] }),
  ...comAvisosEmVolume({ rota: "avisos", id: "avisos-obra", caminho: "/avisos?obra=:obra", espera: ".avs-recorte + .avs-numeros" }),
  ...comAvisosEmVolume({ rota: "avisos", id: "avisos-assunto", caminho: "/avisos?familia=nota", espera: ".avs-vencidos" }),
  { rota: "avisos", id: "avisos-vazia", caminho: "/avisos", perfis: SO_ADMIN, espera: ".avs-barra + .avs-vazio",
    simular: [{ caminho: /^\/api\/inicio$/, ajustar: semAvisos }] },
  { rota: "avisos", id: "avisos-erro", caminho: "/avisos", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/inicio$/) },
  { rota: "avisos", id: "avisos-endereco-de-antes", caminho: "/obras?c=todas&avisos=1", destino: "/avisos", perfis: SO_ADMIN,
    espera: ".avs-numeros" },

  // ---- SIGA no kit (04/12/2026, prototipo siga/final-kit): sem processo (o cadastro de exemplo); com processo em cada
  // categoria e em cada faixa do tempo sem movimentacao; uma categoria; a categoria sem processo; com nao lidos; os
  // encerrados abertos; o painel Filtrar; a janela Acompanhar processo; a falha de leitura
  // o cabecalho existe com ou sem processo: a tela abre tambem sobre uma copia do banco, que tem processos
  { rota: "siga", id: "siga", caminho: "/siga", perfis: OPERA, espera: ".sg-cab h1" },
  { rota: "siga", id: "siga-acompanhar", caminho: "/siga", perfis: OPERA, antes: ".sg-cab h1", espera: 'dialog[open] .k-janela__titulo:has-text("Acompanhar processo")',
    passos: [{ clicar: '#conteudo .sg-cab button:has-text("Acompanhar processo")' }] },
  { rota: "siga", id: "siga-processos", caminho: "/siga", perfis: OPERA, espera: ".sg-tabela tr[data-id]", simular: comSiga(SIGA_COM_PROCESSOS) },
  { rota: "siga", id: "siga-categoria", caminho: "/siga?categoria=medicoes", perfis: OPERA, espera: ".sg-tabela tr[data-id]",
    simular: comSiga(SIGA_COM_PROCESSOS) },
  { rota: "siga", id: "siga-categoria-vazia", caminho: "/siga?categoria=aditivos", perfis: OPERA, espera: ".sg-tabela .k-vazio--tabela",
    simular: comSiga(SIGA_SO_MEDICOES) },
  { rota: "siga", id: "siga-nao-lidos", caminho: "/siga", perfis: OPERA, espera: ".sg-tabela .sg-motivo", simular: comSiga(SIGA_COM_NAO_LIDOS) },
  { rota: "siga", id: "siga-encerrados", caminho: "/siga", perfis: OPERA, antes: ".sg-tabela tr[data-id]", espera: "#sg-enc tr[data-id]",
    simular: comSiga(SIGA_COM_PROCESSOS), passos: [{ clicar: "button.k-tabela__grupo-botao" }] },
  { rota: "siga", id: "siga-filtrar", caminho: "/siga", perfis: OPERA, antes: ".sg-tabela tr[data-id]", espera: "#sg-painel:not([hidden])",
    simular: comSiga(SIGA_COM_PROCESSOS), passos: [{ clicar: '#conteudo button[aria-controls="sg-painel"]' }] },
  { rota: "siga", id: "siga-erro", caminho: "/siga", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/siga$/) },

  // ---- A pagina do processo (04/12/2026, prototipo processo/final-kit), com o processo do SIGA simulado (ver
  // simulados.mjs): o que andou hoje, o parado com a acao pendente da Lotufo, a medicao proposta e a janela de
  // vincular, a janela de encerrar, o encerrado a' mao, o arquivado com o protocolo novo pendente, o endereco de
  // antes (/siga?processo=N), o que nao esta' entre os acompanhados e a falha de leitura. A diretoria le sem botao.
  ...paginaDoProcesso(),

  // ---- Documentos: as tres paginas (#820: Certidoes, Regularidade mensal e Garantias, cada uma no proprio endereco e
  // no proprio item do menu; antes eram abas de "/documentos"), a janela do "Anexar PDF" (JanelaAnexo), a janela do ZIP e a empresa
  { rota: "documentos", id: "documentos", caminho: "/documentos", perfis: TODOS, espera: ".doc-certidoes .doc-corpo" },
  { rota: "documentos", id: "documentos-regularidade", caminho: "/documentos/regularidade", perfis: TODOS,
    espera: ".doc-regularidade .doc-corpo" },
  { rota: "documentos", id: "documentos-garantias", caminho: "/documentos/garantias", perfis: TODOS, espera: ".doc-garantias .doc-corpo" },
  { rota: "documentos", id: "documentos-anexar", caminho: "/documentos", perfis: OPERA, antes: ".doc-certidoes .doc-corpo", espera: "dialog.anexo-janela[open] .anexo-ficha--acao .k-campo",
    simular: [{ metodo: "POST", caminho: /^\/api\/documentos\/anexar\/ler$/, corpo: PDF_ILEGIVEL }],
    passos: [{ arquivo: ['input[aria-label="Escolher PDFs para anexar"]', "certidao-de-prova.pdf"] }] },
  // o "Anexar PDF" da Regularidade e' o mesmo das Certidoes (o servidor decide pelo conteudo)
  { rota: "documentos", id: "documentos-regularidade-anexar", caminho: "/documentos/regularidade", perfis: SO_ADMIN,
    antes: ".doc-regularidade .doc-corpo", espera: "dialog.anexo-janela[open] .anexo-ficha--acao .k-campo",
    simular: [{ metodo: "POST", caminho: /^\/api\/documentos\/anexar\/ler$/, corpo: PDF_ILEGIVEL }],
    passos: [{ arquivo: ['input[aria-label="Escolher PDFs para anexar"]', "certidao-de-prova.pdf"] }] },
  { rota: "documentos", id: "documentos-zip", caminho: "/documentos", perfis: OPERA, antes: ".doc-certidoes .doc-corpo", espera: "dialog.doc-janela[open]",
    passos: [{ clicar: ".doc-linha__zip" }] },
  // as tres paginas sem nada: uma linha curta no lugar da lista
  { rota: "documentos", id: "documentos-vazio", caminho: "/documentos", perfis: ["diretoria"], espera: ".doc-certidoes .doc-corpo .vazio",
    simular: [{ caminho: /^\/api\/documentos$/, corpo: DOCUMENTOS_VAZIO }] },
  { rota: "documentos", id: "documentos-regularidade-vazio", caminho: "/documentos/regularidade", perfis: ["diretoria"],
    espera: ".doc-regularidade .doc-corpo .vazio", simular: [{ caminho: /^\/api\/documentos$/, corpo: DOCUMENTOS_VAZIO }] },
  { rota: "documentos", id: "documentos-garantias-vazio", caminho: "/documentos/garantias", perfis: ["diretoria"],
    espera: ".doc-garantias .doc-corpo .vazio", simular: [{ caminho: /^\/api\/documentos$/, corpo: DOCUMENTOS_VAZIO }] },
  { rota: "documentos", id: "documentos-erro", caminho: "/documentos", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/documentos$/) },
  { rota: "documentos-empresa", id: "documentos-empresa", caminho: "/documentos/:empresa", perfis: TODOS, espera: ".doc-abas-cartao" },
  { rota: "documentos-empresa", id: "documentos-empresa-regularidade", caminho: "/documentos/:empresa/regularidade", perfis: TODOS,
    espera: ".doc-abas-cartao" },
  { rota: "documentos-empresa", id: "documentos-empresa-garantia", caminho: "/documentos/:empresa/garantia", perfis: TODOS,
    espera: ".doc-abas-cartao" },

  // ---- Fechamento e Ancoras
  { rota: "fechamento", id: "fechamento", caminho: "/fechamento", perfis: TODOS, espera: ".fch-numeros" },
  { rota: "fechamento", id: "fechamento-2025", caminho: "/fechamento", perfis: TODOS, antes: ".fch-numeros",
    espera: '.escolha[aria-pressed="true"]:has-text("2025")', passos: [{ clicar: '.escolha:has-text("2025")' }] },
  // as familias de valor (#805): a tabela do mes com dois anos (a variacao do medido), a diferenca entre o aprovado e
  // o pedido (so' o corte, no mes) e o em aberto; no segundo estado, tres meses abertos ate' a medicao: o corte
  // critico, o corte ao lado de um arredondamento, e o aprovado acima do pedido, que so' aparece na linha da medicao
  { rota: "fechamento", id: "fechamento-valores", caminho: "/fechamento", perfis: ["diretoria"], espera: ".fch-tabela--meses .variacao",
    simular: [{ caminho: /^\/api\/fechamento$/, corpo: fechamentoComValores }] },
  { rota: "fechamento", id: "fechamento-valores-medicao", caminho: "/fechamento", perfis: ["diretoria"], antes: ".fch-tabela--meses .variacao",
    espera: ".fch-linha--medicao", simular: [{ caminho: /^\/api\/fechamento$/, corpo: fechamentoComValores }],
    passos: ["Julho", "Agosto", "Setembro"].flatMap((mes, i) => [
      { clicar: `.fch-abre[aria-label^="${mes} de 2026"]` },
      { clicar: `.fch-abre[aria-label="Obra Exemplo, medições de 0${7 + i}/2026"]` }]) },
  { rota: "fechamento", id: "fechamento-erro", caminho: "/fechamento", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/fechamento$/) },
  // Fechamento em abas (#815): cada aba pelo endereco dela, com o cadastro de exemplo (um contratante so') e com o
  // simulado de quatro contratantes e dois anos (a variacao na comparacao, a participacao e o nome comprido); o ano
  // pelo endereco; o mes aberto pelo endereco; e a pagina sem lancamento nas tres abas
  { rota: "fechamento", id: "fechamento-comparacao", caminho: "/fechamento/comparacao", perfis: TODOS, espera: ".fch-tabela--comparacao" },
  { rota: "fechamento", id: "fechamento-contratantes", caminho: "/fechamento/contratantes?ano=2025", perfis: TODOS,
    espera: ".fch-tabela--contratantes" },   // o cadastro de exemplo so' mede em 2025: o ano vai no endereco
  { rota: "fechamento", id: "fechamento-comparacao-valores", caminho: "/fechamento/comparacao", perfis: ["diretoria"],
    espera: ".fch-tabela--comparacao .variacao", simular: [{ caminho: /^\/api\/fechamento$/, corpo: fechamentoEmAbas() }] },
  { rota: "fechamento", id: "fechamento-contratantes-valores", caminho: "/fechamento/contratantes", perfis: TODOS,
    espera: ".fch-tabela--contratantes .fch-parte", simular: [{ caminho: /^\/api\/fechamento$/, corpo: fechamentoEmAbas() }] },
  { rota: "fechamento", id: "fechamento-mes-aberto", caminho: "/fechamento?mes=2026-08", perfis: ["diretoria"],
    espera: ".fch-linha--obra", simular: [{ caminho: /^\/api\/fechamento$/, corpo: fechamentoEmAbas() }] },
  ...[["", "meses"], ["/comparacao", "comparacao"], ["/contratantes", "contratantes"]].map(([aba, nome]) => (
    { rota: "fechamento", id: `fechamento-${nome}-vazio`, caminho: `/fechamento${aba}`, perfis: ["diretoria"], espera: ".fch-painel .fch-vazio",
      simular: [{ caminho: /^\/api\/fechamento$/, corpo: fechamentoEmAbas({ vazio: true }) }] })),
  { rota: "ancoras-docusign", id: "ancoras-docusign", caminho: "/ancoras-docusign", perfis: OPERA, espera: ".anc" },

  // ---- Pagina da obra: as seis abas e a falha
  { rota: "obra", id: "obra", caminho: "/obras/:obra", perfis: TODOS, espera: ".obra-grade" },
  { rota: "obra", id: "obra-medicoes", caminho: "/obras/:obra/medicoes", perfis: TODOS, espera: ".obra-grade" },
  { rota: "obra", id: "obra-prazos", caminho: "/obras/:obra/prazos", perfis: TODOS, espera: ".obra-grade" },
  { rota: "obra", id: "obra-reajuste", caminho: "/obras/:obra/reajuste", perfis: TODOS, espera: ".obra-grade" },
  { rota: "obra", id: "obra-documentos", caminho: "/obras/:obra/documentos", perfis: TODOS, espera: ".obra-grade" },
  { rota: "obra", id: "obra-contrato", caminho: "/obras/:obra/contrato", perfis: TODOS, espera: ".obra-grade" },
  // o que a obra de exemplo nao tem: o custo lancado no RM, a paralisacao e o encerramento
  { rota: "obra", id: "obra-medicoes-custo", caminho: "/obras/:obra/medicoes", perfis: TODOS, espera: OBRA_GRADE,
    simular: [{ caminho: /^\/api\/contratos\/\d+\/custo$/, corpo: CUSTO_DA_OBRA }] },
  { rota: "obra", id: "obra-paralisada", caminho: "/obras/:obra/prazos", perfis: TODOS, espera: OBRA_GRADE,
    simular: [{ caminho: /^\/api\/contratos\/\d+\/cabecalho$/,
        ajustar: cabecalhoCom("suspenso", { status_desde: "2026-08-03", paralisada_desde: "2026-08-03" }) },
      { caminho: /^\/api\/contratos\/\d+\/prazos$/, ajustar: prazosParalisada }] },
  { rota: "obra", id: "obra-encerramento", caminho: "/obras/:obra/prazos", perfis: TODOS, espera: OBRA_GRADE,
    simular: [{ caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: cabecalhoCom("em_encerramento", { status_desde: "2026-10-01" }) },
      { caminho: /^\/api\/contratos\/\d+\/prazos$/, ajustar: prazosEmEncerramento }] },
  // a obra encerrada sem a data do encerramento no sistema: o painel "Prazo" diz so' "encerrada"
  { rota: "obra", id: "obra-encerrada", caminho: "/obras/:obra", perfis: TODOS, espera: OBRA_GRADE,
    simular: [{ caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: cabecalhoCom("encerrado", { status_desde: null }) }] },
  // #803: a obra de exemplo tem a execucao vencida e mostra "—" no necessario; aqui, a execucao em dia com o ritmo
  // abaixo do necessario (selo critico com os dias) e com o ritmo acima dele (selo "No ritmo do prazo")
  { rota: "obra", id: "obra-ritmo-abaixo", caminho: "/obras/:obra", perfis: ["diretoria"], espera: ".obra-ritmo .selo--critico",
    simular: comNecessario(false) },
  { rota: "obra", id: "obra-no-ritmo", caminho: "/obras/:obra", perfis: ["diretoria"], espera: ".obra-ritmo .selo--feito",
    simular: comNecessario(true) },
  // #822: fora da regua do andamento, o painel "Prazo" escreve o motivo (prazo no fim com a prorrogacao pedida; sem
  // medicao ha' tres competencias); o selo da conclusao estimada continua (decisao do dono de 19/11/2026)
  { rota: "obra", id: "obra-prazo-no-fim", caminho: "/obras/:obra", perfis: ["diretoria"], espera: ".obra-ritmo .selo--critico",
    simular: foraDaRegua({ motivo: "prazo_no_fim", prorrogacao_pedida: true }, true) },
  { rota: "obra", id: "obra-sem-medicao", caminho: "/obras/:obra", perfis: ["diretoria"], espera: ".obra-ritmo .andamento--fora",
    simular: foraDaRegua({ motivo: "sem_medicao", sem_medicao_desde: "2026-07" }) },
  { rota: "obra", id: "obra-erro", caminho: "/obras/:obra", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/contratos\/\d+\/cabecalho$/) },

  // ---- Pagina da medicao: cada passo aberto, o menu "Mais acoes" e as janelas
  { rota: "medicao", id: "medicao", caminho: MEDICAO, perfis: TODOS, espera: "nav.ta-medp__passos" },
  { rota: "medicao", id: "medicao-planilha", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "nav.ta-medp__passos",
    passos: passo("Planilha e carta") },
  { rota: "medicao", id: "medicao-analise", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "nav.ta-medp__passos",
    passos: passo("Análise do órgão") },
  { rota: "medicao", id: "medicao-espelhos", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "nav.ta-medp__passos",
    passos: passo("Espelhos") },
  { rota: "medicao", id: "medicao-notas", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "nav.ta-medp__passos",
    passos: passo("Notas") },
  { rota: "medicao", id: "medicao-envio", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "nav.ta-medp__passos",
    passos: passo("Envio da nota") },
  { rota: "medicao", id: "medicao-mais-acoes", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: "#conteudo [role=menuitem]",
    passos: [{ clicar: '#conteudo button:has-text("Mais ações")' }] },
  { rota: "medicao", id: "medicao-cancelar", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    medicaoQue: "cancelar", passos: maisAcoes("Cancelar a medição") },
  { rota: "medicao", id: "medicao-desistencia", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    medicaoQue: "desistir", passos: maisAcoes("Registrar desistência") },
  { rota: "medicao", id: "medicao-final", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    passos: maisAcoes("Marcar como medição final") },
  // #925: na obra com o passo Análise do órgão, o boletim mora no painel dele (fora do passo da vez, em "Atos do boletim")
  { rota: "medicao", id: "medicao-boletim", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    passos: [...passo("Análise do órgão"), { clicar: '#conteudo [role=group][aria-label="Atos do boletim"] button:has-text("Registrar boletim")' }] },
  { rota: "medicao", id: "medicao-atestado", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    passos: maisAcoes("Corrigir o valor aprovado") },
  { rota: "medicao", id: "medicao-protocolo-fora", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    medicaoQue: "protocolo-fora", passos: [...passo("Envio da nota"), { clicar: '#conteudo button:has-text("Registrar protocolo feito fora")' }] },
  // issue #925: o passo Envio da nota na identidade TA (o e-mail no cartao do passo, os anexos ao lado); a diretoria le
  { rota: "medicao", id: "medicao-a-enviar", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "#passo-5 .ta-env",
    simular: comEnvioAberto(false), passos: passo("Envio da nota") },
  { rota: "medicao", id: "medicao-envio-juntar", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: "#passo-5 .ta-env-juntar",
    simular: comOutraNota, passos: passo("Envio da nota") },
  { rota: "medicao", id: "medicao-envio-anexar", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: ".ta-env-anexar",
    simular: comEnvioAberto(false), passos: [...passo("Envio da nota"), { clicar: '#conteudo button:has-text("Anexar documento ou link do OneDrive")' }] },
  // o espelho gerado e nao enviado, e o e-mail ao faturamento aberto (assunto comprido, anexo, aviso)
  { rota: "medicao", id: "medicao-espelho-gerado", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "#passo-3 .espelho__item",
    simular: comEspelhoGerado, passos: passo("Espelhos") },
  { rota: "medicao", id: "medicao-espelho-email", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: "#passo-3 .ol-janela",
    simular: comEspelhoGerado, passos: [...passo("Espelhos"), { clicar: '#passo-3 button:has-text("Enviar ao faturamento")' }] },
  // issue #798: a janela "Já enviei por fora" do espelho, e o passo depois do registro (o envio por fora e a data)
  { rota: "medicao", id: "medicao-espelho-fora", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    simular: comEspelhoGerado, passos: [...passo("Espelhos"), { clicar: '#passo-3 button:has-text("Já enviei por fora")' }] },
  { rota: "medicao", id: "medicao-espelho-enviado-fora", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos",
    espera: '#passo-3 .selo:has-text("Enviado por fora em 21/05/2025")', simular: comEspelhoEnviadoPorFora, passos: passo("Espelhos") },
  // o e-mail ao orgao aberto no passo "Envio da nota"; com a nota divergente, a caixa de justificativa acima dele
  { rota: "medicao", id: "medicao-envio-email", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: "#passo-5 .ta-env-just",
    simular: comEnvioAberto(false), passos: [...abrirEnvio, { clicar: '#passo-5 button:has-text("com justificativa")' }] },
  { rota: "medicao", id: "medicao-nota-divergente", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "#passo-4 table",
    simular: comEnvioAberto(true), passos: passo("Notas") },
  { rota: "medicao", id: "medicao-envio-divergente", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: "#passo-5 .ta-env-just",
    simular: comEnvioAberto(true), passos: abrirEnvio },
  { rota: "medicao", id: "medicao-envio-fora", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    simular: comEnvioAberto(false), passos: [...passo("Envio da nota"), { clicar: '#conteudo .ta-medp__faixa button:has-text("Já enviei por fora")' }] },
  { rota: "medicao", id: "medicao-oficio", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: JANELA,
    simular: comNotaAEnviar("mtpar"), passos: [...passo("Envio da nota"), { clicar: '#passo-5 button:has-text("Enviar a nota")' }] },
  { rota: "medicao", id: "medicao-recebimento", caminho: MEDICAO, perfis: SO_ADMIN, antes: "nav.ta-medp__passos", espera: JANELA,
    medicaoQue: "receber", passos: maisAcoes("Registrar recebimento") },
  // o passo do boletim da MT-PAR (#753): a pendencia na pagina, o formulario do boletim e o boletim anexado
  { rota: "medicao", id: "medicao-mtpar-sem-boletim", caminho: MEDICAO, perfis: TODOS, espera: "nav.ta-medp__passos",
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoDaMtpar() }] },
  { rota: "medicao", id: "medicao-mtpar-boletim", caminho: MEDICAO, perfis: OPERA, antes: "nav.ta-medp__passos", espera: "#passo-2 .planilha__soltar",
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoDaMtpar() }], passos: passo("Análise do órgão") },
  { rota: "medicao", id: "medicao-mtpar-anexado", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "#passo-2 .orgao-faixa__dados",
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoDaMtpar(true) }], passos: passo("Análise do órgão") },
  // o que o RM deixou de devolver (#755): o titulo e a nota ditos como excluidos no passo Pagamento
  { rota: "medicao", id: "medicao-excluidos-rm", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: "#passo-6 table",
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoComExcluidosNoRm }], passos: passo("Pagamento") },
  { rota: "medicao", id: "medicao-erro", caminho: MEDICAO, perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/contratos\/\d+\/medicoes$/) },
  { rota: "nova-medicao", id: "nova-medicao", caminho: "/obras/:obra/medicoes/nova", perfis: OPERA, espera: ".ta-medp__grade" },
  // o endereco antigo do envio (/notas/envio/:id) abre a pagina da medicao no passo "Envio da nota"; o cadastro de
  // exemplo nao tem protocolo de nota, entao o protocolo e' simulado. Depois, o estado "nao foi possivel abrir"
  { rota: "notas-envio", id: "notas-envio", caminho: `/notas/envio/${PROTOCOLO_ID}`, destino: MEDICAO, perfis: TODOS, espera: "#passo-5 .ta-env",
    simular: comEnvioAberto(false) },
  { rota: "notas-envio", id: "notas-envio-erro", caminho: "/notas/envio/1", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: [{ caminho: /^\/api\/notas\/envio\/\d+$/, status: 404, corpo: { detail: "Protocolo não encontrado" } }] },

  // ---- Administracao: as cinco abas, os formularios de Usuarios, a auditoria vazia e a falha
  { rota: "admin", id: "admin", caminho: "/admin", perfis: SO_ADMIN, espera: "#conteudo h2" },
  { rota: "admin", id: "admin-reconciliacao", caminho: "/admin/reconciliacao", perfis: SO_ADMIN, espera: "#conteudo h2" },
  { rota: "admin", id: "admin-reconciliacao-baixados", caminho: "/admin/reconciliacao?categoria=baixados", perfis: SO_ADMIN,
    espera: "#conteudo table",
    simular: [{ caminho: /^\/api\/rm\/reconciliacao$/, ajustar: reconciliacaoComBaixados }] },
  { rota: "admin", id: "admin-usuarios", caminho: "/admin/usuarios", perfis: SO_ADMIN, espera: "#conteudo h2" },
  { rota: "admin", id: "admin-usuarios-redefinir", caminho: "/admin/usuarios", perfis: SO_ADMIN, antes: "#conteudo table",
    espera: "#conteudo table form", passos: [{ clicar: '#conteudo table button:has-text("Redefinir senha")' }] },
  { rota: "admin", id: "admin-usuarios-acessos", caminho: "/admin/usuarios", perfis: SO_ADMIN, antes: "#conteudo table",
    espera: "#conteudo table", passos: [{ clicar: '#conteudo table button:has-text("Últimos acessos")' }] },
  { rota: "admin", id: "admin-auditoria", caminho: "/admin/auditoria", perfis: SO_ADMIN, espera: "#conteudo h2" },
  { rota: "admin", id: "admin-auditoria-vazia", caminho: "/admin/auditoria", perfis: SO_ADMIN, espera: "#conteudo h2",
    simular: [{ caminho: /^\/api\/admin\/auditoria$/, corpo: { cadeia_integra: true, ha_mais: false, eventos: [] } }] },
  { rota: "admin", id: "admin-pendencias", caminho: "/admin/pendencias", perfis: SO_ADMIN, espera: "#conteudo h2" },
  // a rodada do RM que recusou uma exclusao em massa (#755): atencao no cartao do RM e o aviso no das rodadas
  { rota: "admin", id: "admin-exclusao-recusada", caminho: "/admin", perfis: SO_ADMIN, espera: "#conteudo .aviso",
    simular: [{ caminho: /^\/api\/rm\/status$/, corpo: RM_EXCLUSAO_RECUSADA }] },
  { rota: "admin", id: "admin-erro", caminho: "/admin", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/admin\/backup$/) },

  // ---- Minha conta
  { rota: "conta", id: "conta", caminho: "/conta", perfis: TODOS, espera: ".conta-eu" },

  // ---- Menu em areas, caminho no alto e as rotas das paginas novas (#814)
  // A receber (#816): o em aberto nota a nota. A do cadastro de exemplo; com notas (os grupos recolhidos e um aberto),
  // filtrada por contratante, o contratante sem nada em aberto, a pagina vazia, a trava e a falha (ver simulados.mjs)
  { rota: "a-receber", id: "a-receber", caminho: "/a-receber", perfis: TODOS, espera: "#conteudo .arc" },
  { rota: "a-receber", id: "a-receber-notas", caminho: "/a-receber", perfis: TODOS, espera: "#conteudo tr.arc-grupo",
    simular: [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas() }] },
  { rota: "a-receber", id: "a-receber-grupo-aberto", caminho: "/a-receber", perfis: ["diretoria"], antes: "#conteudo tr.arc-grupo",
    espera: "#conteudo .arc-a-parada", passos: [{ clicar: "#conteudo .arc-grupo__abre" }],
    simular: [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas() }] },
  { rota: "a-receber", id: "a-receber-contratante", caminho: "/a-receber?contratante=sinfra", perfis: TODOS, espera: "#conteudo .arc-a-parada",
    simular: [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas() }] },
  { rota: "a-receber", id: "a-receber-contratante-a-parte", caminho: "/a-receber?contratante=pref-vg", perfis: ["diretoria"],
    espera: "#conteudo .arc-antigo", simular: [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas() }] },
  { rota: "a-receber", id: "a-receber-contratante-vazio", caminho: "/a-receber?contratante=ses-mt", perfis: ["diretoria"],
    espera: '#conteudo .vazio a[href="/a-receber"]', simular: [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas() }] },
  { rota: "a-receber", id: "a-receber-vazia", caminho: "/a-receber", perfis: ["diretoria"], espera: "#conteudo .vazio",
    simular: [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas({ vazio: true }) }] },
  { rota: "a-receber", id: "a-receber-trava", caminho: "/a-receber", perfis: ["diretoria"], espera: "#conteudo .arc .aviso",
    simular: [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas({ trava: true }) }] },
  { rota: "a-receber", id: "a-receber-erro", caminho: "/a-receber", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/a-receber$/) },
  // os enderecos de antes de Documentos: a aba na busca e "/documentos/certidoes" abrem a pagina do assunto
  { rota: "documentos", id: "documentos-endereco-de-antes", caminho: "/documentos?aba=garantias", destino: "/documentos/garantias",
    perfis: SO_ADMIN, espera: ".doc-garantias .doc-corpo" },
  { rota: "documentos", id: "documentos-certidoes-por-extenso", caminho: "/documentos/certidoes", destino: "/documentos", perfis: SO_ADMIN,
    espera: ".doc-certidoes .doc-corpo" },
  // a aba Avisos do contratante ja' tem endereco; enquanto a pagina nao a desenha, ele abre a pagina do contratante
  { rota: "contratante", id: "contratante-aba", caminho: "/obras/contratante/sinfra/avisos", destino: "/obras/contratante/sinfra",
    perfis: ["diretoria"], espera: ".obras-do-contratante" },
  // O menu no estado que as outras telas nao mostram: o botao do menu, no alto da barra, o recolhe no computador (90 px,
  // so' os icones, com o fio entre os grupos) e abre a gaveta abaixo de 1280 px. No computador a escolha fica guardada
  // no navegador: a segunda tela desfaz o clique, e as telas seguintes voltam ao menu aberto. As duas ficam JUNTAS e
  // nesta ordem.
  { rota: "avisos", id: "menu-alternado", caminho: "/avisos", perfis: TODOS, antes: "#conteudo", espera: ".k-casca__lateral .k-menu__item",
    passos: [{ clicar: ".k-topo__barra > button.k-topo__botao" }] },
  { rota: "avisos", id: "menu-de-volta", caminho: "/avisos", perfis: TODOS, antes: "#conteudo", espera: ".k-casca__lateral .k-menu__item",
    passos: [{ clicar: ".k-topo__barra > button.k-topo__botao" }] },
  // o caminho com os cinco trechos e nomes compridos (o contratante por extenso, a obra de nome longo): a barra do
  // topo quebra em linhas em vez de cortar ou de alargar a pagina
  { rota: "medicao", id: "caminho-longo", caminho: MEDICAO, perfis: TODOS, antes: "nav.ta-medp__passos", espera: ".ta-caminho li:nth-child(4)",
    simular: [{ caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: cabecalhoDeNomeLongo }] },
  { rota: "obra", id: "caminho-longo-obra", caminho: "/obras/:obra/prazos", perfis: ["diretoria"], antes: OBRA_GRADE,
    espera: ".moldura-legado__topo .caminho li:nth-child(4)", simular: [{ caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: cabecalhoDeNomeLongo }] },
  // ---- Busca unica do topo (#819). No computador o campo esta' na barra; no celular, o botao da lupa abre o campo por
  // cima dela: o primeiro passo clica o que estiver a' vista (a lupa ou o proprio campo). Os resultados abrem por cima
  // da pagina. A diretoria entra com o servidor de verdade: o recorte do perfil e' dele (desde a #829 ela tem `ver_siga`
  // e recebe o grupo Processos; o perfil sem a permissao e' coberto pelo teste do servidor, test_api_busca.py).
  { rota: "avisos", id: "busca-fechada", caminho: "/avisos", perfis: TODOS, antes: "#conteudo", espera: ".k-topo" },
  { rota: "avisos", id: "busca-resultados", caminho: "/avisos", perfis: OPERA, antes: "#conteudo", espera: ".k-busca__opcao",
    simular: [{ caminho: /^\/api\/busca$/, corpo: BUSCA_CHEIA }], passos: abrirBusca("15") },
  { rota: "avisos", id: "busca-sem-resultado", caminho: "/avisos", perfis: OPERA, antes: "#conteudo", espera: ".k-busca__painel .k-vazio",
    simular: [{ caminho: /^\/api\/busca$/, corpo: BUSCA_VAZIA }], passos: abrirBusca("xyzw") },
  { rota: "avisos", id: "busca-diretoria", caminho: "/avisos", perfis: ["diretoria"], antes: "#conteudo", espera: ".k-busca__opcao",
    passos: abrirBusca("1") },
  // ---- Moldura do kit (03/12/2026): o sino aberto (quem envia; a diretoria nao tem sino), o menu do avatar e o endereco
  // fora do perfil (a engenharia abrindo a Administracao cai na Inicio com o aviso azul)
  { rota: "inicio", id: "sino-aberto", caminho: "/inicio", perfis: OPERA, antes: "#conteudo", espera: ".k-sino__painel:not([hidden])",
    passos: [{ clicar: ".k-topo__botao--sino" }] },
  { rota: "inicio", id: "avatar-aberto", caminho: "/inicio", perfis: TODOS, antes: "#conteudo", espera: ".k-avatar .k-lista-solta:not([hidden])",
    passos: [{ clicar: ".k-avatar__botao" }] },
  { rota: "inicio", id: "sem-permissao", caminho: "/admin", destino: "/inicio", perfis: ["engenharia"], espera: "#conteudo .k-aviso--info" },
  // ---- As abas Medicoes, A receber e Processos no SIGA da pagina do contratante (#818). Cada uma com o servidor de
  // verdade (o cadastro de exemplo: um contratante so', quase nada em cada aba) e com o recorte simulado da carteira de
  // quatro contratantes (ver simulados.mjs); a trava do a receber, o contratante so' com o que fica a' parte, a aba sem
  // linha e a falha. A aba do SIGA e' de quem tem `ver_siga` (#829: os tres perfis; a diretoria, so' para ler).
  { rota: "contratante", id: "contratante-medicoes", caminho: "/obras/contratante/sinfra/medicoes", perfis: TODOS, espera: ".ct-aba.medicoes" },
  { rota: "contratante", id: "contratante-medicoes-fila", caminho: "/obras/contratante/sinfra/medicoes", perfis: TODOS,
    espera: ".ct-aba .fila__tabela", simular: [...comCarteira, { caminho: /^\/api\/contratantes\/sinfra\/medicoes$/, ajustar: medicoesDoContratante }] },
  { rota: "contratante", id: "contratante-medicoes-vazia", caminho: "/obras/contratante/mtpar/medicoes", perfis: ["diretoria"],
    espera: ".ct-aba .medicoes__vazio", simular: comCarteira },
  { rota: "contratante", id: "contratante-medicoes-erro", caminho: "/obras/contratante/sinfra/medicoes", perfis: SO_ADMIN,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/contratantes\/sinfra\/medicoes$/) },
  { rota: "contratante", id: "contratante-a-receber", caminho: "/obras/contratante/sinfra/a-receber", perfis: TODOS, espera: ".ct-aba.arc" },
  { rota: "contratante", id: "contratante-a-receber-notas", caminho: "/obras/contratante/sinfra/a-receber", perfis: TODOS,
    espera: ".ct-aba tr.arc-grupo", simular: [...comCarteira, { caminho: /^\/api\/contratantes\/sinfra\/a-receber$/, corpo: aReceberDoContratante() }] },
  { rota: "contratante", id: "contratante-a-receber-a-parte", caminho: "/obras/contratante/pref-cuiaba/a-receber", perfis: ["diretoria"],
    espera: ".ct-aba .arc-antigo",
    simular: [...comCarteira, { caminho: /^\/api\/contratantes\/pref-cuiaba\/a-receber$/, corpo: aReceberDoContratante({ de: "pref-vg", como: ["Pref. Cuiabá", "pref-cuiaba"] }) }] },
  { rota: "contratante", id: "contratante-a-receber-trava", caminho: "/obras/contratante/sinfra/a-receber", perfis: ["diretoria"],
    espera: ".ct-aba.arc .aviso", simular: [{ caminho: /^\/api\/contratantes\/sinfra\/a-receber$/, corpo: aReceberDoContratante({ trava: true }) }] },
  { rota: "contratante", id: "contratante-siga", caminho: "/obras/contratante/sinfra/siga", perfis: OPERA, espera: ".ct-aba.siga" },
  { rota: "contratante", id: "contratante-siga-processos", caminho: "/obras/contratante/sinfra/siga", perfis: OPERA, espera: ".ct-aba .sg-grupo",
    simular: [...comCarteira, { caminho: /^\/api\/contratantes\/sinfra\/siga$/, corpo: SIGA_DO_CONTRATANTE }] },
  // #845: o contratante sem processo nas obras dele, com processo sem obra ligada na tela SIGA (a linha e o link)
  { rota: "contratante", id: "contratante-siga-sem-obra", caminho: "/obras/contratante/sinfra/siga", perfis: OPERA, espera: ".ct-aba .ct-sem-obra",
    simular: [...comCarteira, { caminho: /^\/api\/contratantes\/sinfra\/siga$/, corpo: { ...SIGA_DO_CONTRATANTE, processos: [], quantidade: 0, sem_obra: 3 } }] },
  // #829 (decisao do dono de 19/11/2026): a diretoria tem a aba do SIGA, so' para ler (a aba nao tem botao)
  { rota: "contratante", id: "contratante-siga-diretoria", caminho: "/obras/contratante/sinfra/siga", perfis: ["diretoria"],
    espera: ".ct-aba .sg-grupo", simular: [...comCarteira, { caminho: /^\/api\/contratantes\/sinfra\/siga$/, corpo: SIGA_DO_CONTRATANTE }] },

  // ---- SIGA para a diretoria, so' leitura (#829): a permissao `ver_siga` lhe da' o item do menu e a tela; os botoes
  // que gravam (acompanhar processo, solicitar leitura) nao aparecem, e o servidor os nega (403). A lista vazia (o
  // cadastro de exemplo) e a lista com processos.
  { rota: "siga", id: "siga-diretoria", caminho: "/siga", perfis: ["diretoria"], espera: ".sg-cab h1" },
  { rota: "siga", id: "siga-processos-diretoria", caminho: "/siga", perfis: ["diretoria"], espera: ".sg-tabela tr[data-id]",
    simular: comSiga({ ...SIGA_COM_PROCESSOS, pode_atualizar: false }) },   // o servidor nega o Solicitar leitura a' diretoria

  // ---- Criterio de encerramento do SIGA (#841): o quadro com o sobrestado e o "medição a ligar"; os Encerrados com o
  // juntado e o encerrado a' mao ("Reabrir" so' para quem edita); o historico com a medicao proposta e o formulario de
  // encerrar; o historico do encerrado a' mao; e a medicao com a pendencia do protocolo novo. A diretoria ve tudo sem
  // botao nenhum.
  { rota: "siga", id: "siga-841-quadro", caminho: "/siga", perfis: TODOS, espera: ".sg-tabela tr[data-id]", simular: comSiga(SIGA_ENCERRAMENTO) },
  { rota: "siga", id: "siga-841-encerrados", caminho: "/siga", perfis: TODOS, antes: ".sg-tabela tr[data-id]", espera: "#sg-enc tr[data-id]",
    simular: comSiga(SIGA_ENCERRAMENTO), passos: [{ clicar: "button.k-tabela__grupo-botao" }] },
  { rota: "medicao", id: "medicao-841-protocolo-novo", caminho: MEDICAO, perfis: TODOS, espera: "nav.ta-medp__passos",
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoComProtocoloNovo }] },

  // ---- Licitacoes (#908): a Triagem e as Favoritas, so' leitura, de quem tem `ver_licitacoes` (so' o
  // administrador, decisao do dono de 24/11/2026). Com o servidor de verdade o banco da prova nunca recebeu leitura do radar: a pagina abre com o aviso
  // "O radar ainda não entregou leitura" e as listas vazias. Simulados (ver simulados.mjs): com dados, com a leitura em
  // dia e nada a mostrar, com a leitura atrasada e com a falha de leitura; nas Favoritas, tambem as encerradas abertas.
  // A engenharia e a diretoria nao tem a area: o endereco aberto a' mao cai na entrada do perfil.
  { rota: "licitacoes", id: "licitacoes", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lic .lic-leitura .aviso" },
  { rota: "licitacoes", id: "licitacoes-dados", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lic .lic-tabela--nota",
    simular: comTriagem() },
  { rota: "licitacoes", id: "licitacoes-vazia", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lic .lic-lido",
    simular: comTriagem({ vazia: true }) },
  { rota: "licitacoes", id: "licitacoes-atrasada", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lic .lic-leitura .aviso",
    simular: comTriagem({ atrasada: true }) },
  { rota: "licitacoes", id: "licitacoes-erro", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/licitacoes\/triagem$/) },
  { rota: "licitacoes", id: "licitacoes-sem-permissao", caminho: "/licitacoes", destino: "/inicio", perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lic .lic-leitura .aviso" },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-dados", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lic .lic-tabela .lic-prazos", simular: comFavoritas() },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-encerradas", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    antes: ".lic .lic-tabela", espera: ".lic-encerradas[open] table", simular: comFavoritas(), passos: [{ clicar: ".lic-encerradas > summary" }] },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-vazia", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lic .lic-bloco .vazio", simular: comFavoritas({ vazia: true }) },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-atrasada", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lic .lic-leitura .aviso", simular: comFavoritas({ atrasada: true }) },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-erro", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/favoritas$/) },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-sem-permissao", caminho: "/licitacoes/favoritas", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },

  // ---- Licitacoes, fatia 2 da #906: decidir pela tela, o quadro, o calendario e a linha da Inicio. No banco da prova
  // o corte nao foi feito (as decisoes sao do radar): com o servidor de verdade as paginas abrem sem botao, o quadro
  // com as colunas vazias e o calendario sem prazo. Simulados (ver simulados.mjs): depois do corte, com os botoes; as
  // janelas do descarte, do comando da analise (com e sem link) e de tirar a favorita; o quadro e o calendario com
  // favoritas; e a linha das licitacoes na Inicio, em dia e com a leitura atrasada. So' o administrador tem a area.
  { rota: "licitacoes", id: "licitacoes-decidir", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lic .lic-tabela--decide .lic-acoes .btn--primario",
    simular: comTriagem({ decide: true }) },
  { rota: "licitacoes", id: "licitacoes-descartar", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: ".lic .lic-tabela--decide",
    espera: "dialog[open] input[type=radio]", simular: comTriagem({ decide: true }),
    passos: [{ clicar: '#conteudo button:has-text("Descartar")' }] },
  { rota: "licitacoes", id: "licitacoes-analisar", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: ".lic .lic-tabela--decide",
    espera: "dialog[open] .lic-comando", simular: [...comTriagem({ decide: true }), comAnalise()],
    passos: [{ clicar: '#conteudo button:has-text("Analisar o edital")' }] },
  { rota: "licitacoes", id: "licitacoes-analisar-sem-link", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: ".lic .lic-tabela--decide",
    espera: "dialog[open] .aviso", simular: [...comTriagem({ decide: true }), comAnalise({ semLink: true })],
    passos: [{ clicar: '#conteudo button:has-text("Analisar o edital")' }] },
  // o Copiar da janela, como na producao (http): so' diz "Comando copiado." se copiou do campo de dentro da janela
  { rota: "licitacoes", id: "licitacoes-analisar-copiado", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: ".lic .lic-tabela--decide",
    espera: 'dialog[open] .lic-janela__dito:has-text("Comando copiado.")', simular: [...comTriagem({ decide: true }), comAnalise()],
    emHttp: true, passos: [{ clicar: '#conteudo button:has-text("Analisar o edital")' }, { clicar: 'dialog[open] button:has-text("Copiar")' }] },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-decidir", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lic .lic-tabela--decide .lic-etapa__escolha", simular: comFavoritas({ decide: true }) },
  // a etapa escolhida e ainda nao gravada: o botao Gravar ao lado do controle
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-etapa", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    antes: ".lic .lic-tabela--decide .lic-etapa__escolha", espera: '.lic-etapa button:has-text("Gravar")', simular: comFavoritas({ decide: true }),
    passos: [{ escolher: [".lic-etapa__escolha", "proposta_enviada"] }] },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-tirar", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    antes: ".lic .lic-tabela--decide", espera: "dialog[open] .iniciar__rodape", simular: comFavoritas({ decide: true }),
    passos: [{ clicar: '#conteudo button:has-text("Tirar a favorita")' }] },
  { rota: "licitacoes-favoritas", id: "licitacoes-quadro", caminho: "/licitacoes/favoritas/quadro", perfis: VE_LICITACOES,
    espera: ".lic .lic-quadro .lic-coluna__vazia" },
  { rota: "licitacoes-favoritas", id: "licitacoes-quadro-dados", caminho: "/licitacoes/favoritas/quadro", perfis: VE_LICITACOES,
    espera: ".lic .lic-quadro .lic-cartao", simular: comFavoritas() },
  { rota: "licitacoes-favoritas", id: "licitacoes-quadro-sem-permissao", caminho: "/licitacoes/favoritas/quadro", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario", caminho: "/licitacoes/favoritas/calendario", perfis: VE_LICITACOES,
    espera: ".lic .lic-cal .vazio" },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario-dados", caminho: "/licitacoes/favoritas/calendario", perfis: VE_LICITACOES,
    espera: ".lic .lic-cal__grade .lic-dia__prazo", simular: comCalendario() },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario-vazio", caminho: "/licitacoes/favoritas/calendario", perfis: VE_LICITACOES,
    espera: ".lic .lic-cal .vazio", simular: comCalendario({ vazio: true }) },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario-erro", caminho: "/licitacoes/favoritas/calendario", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/calendario$/) },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario-sem-permissao", caminho: "/licitacoes/favoritas/calendario", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  // ---- Licitacoes, fatia 3 da #906: Todas e Grande vulto. Com o servidor de verdade, a lista vazia (o banco da prova
  // nunca recebeu leitura do radar). Simulados: com dados (antes e depois do corte), filtrada, sem resultado para o filtro,
  // vazia com a leitura atrasada e a falha de leitura; a vista de grande vulto com dados e vazia.
  { rota: "licitacoes-todas", id: "licitacoes-todas", caminho: "/licitacoes/todas", perfis: VE_LICITACOES, espera: ".lic .lic-filtros" },
  { rota: "licitacoes-todas", id: "licitacoes-todas-dados", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: ".lic .lic-tabela--nota tbody tr", simular: comTodas() },
  { rota: "licitacoes-todas", id: "licitacoes-todas-decidir", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: ".lic .lic-tabela--decide .lic-acoes .btn", simular: comTodas({ decide: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-filtrada", caminho: "/licitacoes/todas?tipo=Edifica%C3%A7%C3%A3o", perfis: VE_LICITACOES,
    espera: ".lic .lic-limpar", simular: comTodas({ filtrado: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-nada", caminho: "/licitacoes/todas?tipo=Ferrovia", perfis: VE_LICITACOES,
    espera: ".lic .lic-bloco .vazio", simular: comTodas({ nada: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-atrasada", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: ".lic .lic-leitura .aviso", simular: comTodas({ vazia: true, atrasada: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-erro", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/todas$/) },
  { rota: "licitacoes-todas", id: "licitacoes-grande-vulto", caminho: "/licitacoes/grande-vulto", perfis: VE_LICITACOES,
    espera: ".lic .lic-tabela--nota tbody tr", simular: comTodas({ vista: "grande-vulto" }) },
  { rota: "licitacoes-todas", id: "licitacoes-grande-vulto-vazia", caminho: "/licitacoes/grande-vulto", perfis: VE_LICITACOES,
    espera: ".lic .lic-bloco .vazio", simular: comTodas({ vista: "grande-vulto", vazia: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-sem-permissao", caminho: "/licitacoes/todas", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  { rota: "licitacoes-todas", id: "licitacoes-grande-vulto-sem-permissao", caminho: "/licitacoes/grande-vulto", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  // ---- Licitacoes, fatia 4 da #906: Fontes e Resultados. Com o servidor de verdade, sem leitura do radar: as tres
  // linhas curtas e o "ainda não mandou resultados". Simulados: com dados (antes e depois do corte, com os respondidos
  // abertos), vazia, falha de leitura; os resultados com o quadro.
  { rota: "licitacoes-fontes", id: "licitacoes-fontes", caminho: "/licitacoes/fontes", perfis: VE_LICITACOES, espera: ".lic .lic-bloco .vazio" },
  { rota: "licitacoes-fontes", id: "licitacoes-fontes-dados", caminho: "/licitacoes/fontes", perfis: VE_LICITACOES,
    espera: ".lic .lic-tabela--pares tbody tr", simular: comFontes() },
  { rota: "licitacoes-fontes", id: "licitacoes-fontes-decidir", caminho: "/licitacoes/fontes", perfis: VE_LICITACOES,
    antes: ".lic .lic-tabela--pares", espera: ".lic-conferidos[open] table", simular: comFontes({ decide: true }),
    passos: [{ clicar: ".lic-conferidos > summary" }] },
  { rota: "licitacoes-fontes", id: "licitacoes-fontes-atrasada", caminho: "/licitacoes/fontes", perfis: VE_LICITACOES,
    espera: ".lic .lic-leitura .aviso", simular: comFontes({ atrasada: true }) },
  { rota: "licitacoes-fontes", id: "licitacoes-fontes-vazia", caminho: "/licitacoes/fontes", perfis: VE_LICITACOES,
    espera: ".lic .lic-bloco .vazio", simular: comFontes({ vazia: true }) },
  { rota: "licitacoes-fontes", id: "licitacoes-fontes-erro", caminho: "/licitacoes/fontes", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/fontes$/) },
  { rota: "licitacoes-fontes", id: "licitacoes-fontes-sem-permissao", caminho: "/licitacoes/fontes", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: ".lic .lic-bloco .vazio" },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-dados", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: ".lic .lic-funil", simular: comResultados() },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-atrasada", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: ".lic .lic-leitura .aviso", simular: comResultados({ atrasada: true }) },
  // a Saude com o radar lido e uma fonte com problema (o cartao em critico, o tom que o servidor manda)
  { rota: "admin", id: "admin-radar", caminho: "/admin", perfis: SO_ADMIN, espera: "#conteudo h2",
    simular: [{ caminho: /^\/api\/admin\/saude$/, ajustar: corpo => ({ ...corpo,
      radar: { lido_em: new Date(Date.now() - 3600_000).toISOString(), atrasada: false, fontes_com_problema: 1, situacao: "critico" } }) }] },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-erro", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/resultados$/) },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-sem-permissao", caminho: "/licitacoes/resultados", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
];

// Rotas do roteador que a prova nao abre, cada uma com o motivo.
export const ROTAS_FORA = {
  raiz: "\"/\" e o caminho desconhecido so' levam ao Início, que ja' esta' na lista",
};

// A tela de login (antes de entrar) e' conferida a parte, uma vez por perfil: ela nao tem `#conteudo`.
export const LOGIN = { id: "login", caminho: "/", espera: "main.k-entrar form.k-entrar__bloco" };

// Resposta com erro que faz parte do funcionamento normal e por isso nao reprova a tela. Cada uma com o motivo.
// Qualquer outra resposta 4xx ou 5xx reprova (as de `simular` sao da propria tela e nao contam).
export const RESPOSTAS_ESPERADAS = [
  { metodo: "GET", caminho: /^\/api\/auth\/eu$/, status: 401, so: "login",
    motivo: "antes de entrar, a tela pergunta quem esta' logado e o servidor responde que ninguem" },
  { metodo: "GET", caminho: /^\/api\/correio\/assinatura$/, status: 404,
    motivo: "quem nao cadastrou assinatura responde 404 e o e-mail aberto mostra o aviso de que ela falta" },
];

export function telasDoPerfil(perfil) {
  return TELAS.filter(t => t.perfis.includes(perfil));
}

// ---- Tela Entrar (#821; refeita no kit em 03/12/2026, docs/adr/0022): os estados alem da tela parada. A prova abre
// cada um antes de entrar, uma vez por largura, preenche e-mail e senha de mentira e aperta "Entrar", com a resposta do
// servidor simulada.
//   id       vira o nome da captura: `login-<id>-<largura>.png`
//   simular  como nas telas; `pendurar: true` deixa o pedido sem resposta, e o botao fica em "Entrando…"; `cabecalhos`
//            vai na resposta (o Retry-After do 429)
//   espera   seletor do estado ja' na tela

const ENTRAR = /^\/api\/auth\/login$/;
const LINHA = ".k-entrar__situacao .k-campo__mensagem";
export const ESTADOS_DO_LOGIN = [
  { id: "recusa", simular: [{ metodo: "POST", caminho: ENTRAR, status: 401, corpo: LOGIN_RECUSADO }],
    espera: `.k-entrar__situacao .k-campo[data-estado=erro] .k-campo__mensagem` },
  { id: "limite", simular: [{ metodo: "POST", caminho: ENTRAR, status: 429, corpo: LOGIN_NO_LIMITE, cabecalhos: { "Retry-After": "690" } }],
    espera: LINHA },
  { id: "limite-sem-minutos", simular: [{ metodo: "POST", caminho: ENTRAR, status: 429, corpo: LOGIN_NO_LIMITE }], espera: LINHA },
  // o servidor sem resposta: a linha em ambar
  { id: "servidor", simular: [{ metodo: "POST", caminho: ENTRAR, status: 503, corpo: {} }],
    espera: `.k-entrar__situacao .k-campo[data-estado=aviso] .k-campo__mensagem` },
  // o login aceita, mas o navegador nao devolve o cookie: /api/auth/eu responde 401 depois do login
  { id: "sessao-nao-guardada", simular: [{ metodo: "POST", caminho: ENTRAR, status: 200, corpo: { nome: "Exemplo", perfil: "engenharia", csrf: "x" } },
    { metodo: "GET", caminho: /^\/api\/auth\/eu$/, status: 401, corpo: { detail: "Sessão inválida ou expirada" } }], espera: LINHA },
  { id: "espera", simular: [{ metodo: "POST", caminho: ENTRAR, pendurar: true }],
    espera: 'form.k-entrar__bloco button[type="submit"]:disabled' },
];

// ---- Documentos em tres paginas (#820): o painel vazio
import { DOCUMENTOS_VAZIO } from "./simulados.mjs";

// ---- Busca unica do topo (#819): os passos que abrem a busca e digitam a pergunta, nas tres larguras
import { BUSCA_CHEIA, BUSCA_VAZIA } from "./simulados.mjs";

function abrirBusca(texto) {
  return [{ clicar: ".k-topo__botao--busca:visible, .k-busca__campo:visible" }, { preencher: [".k-busca__campo", texto] }];
}

// ---- As abas da pagina do contratante (#818): o recorte simulado de cada aba (ver simulados.mjs)
import { ABAS_DA_CARTEIRA, aReceberDoContratante, medicoesDoContratante, SIGA_DO_CONTRATANTE } from "./simulados.mjs";

// ---- Criterio de encerramento do SIGA (#841): o quadro, os encerrados, o historico e a medicao (ver simulados.mjs)
import { medicaoComProtocoloNovo, SIGA_ENCERRAMENTO } from "./simulados.mjs";

// ---- A pagina do processo do SIGA (04/12/2026): o processo simulado em cada estado (ver simulados.mjs)
import { MEDICOES_DA_OBRA_NO_SIGA, processoDoSiga } from "./simulados.mjs";
function paginaDoProcesso() {
  const PROCESSO = /^\/api\/siga\/processos\/\d+$/;
  const daObra = { caminho: /^\/api\/siga\/obras\/\d+\/medicoes$/, corpo: MEDICOES_DA_OBRA_NO_SIGA };
  const com = (id, opcoes) => [{ caminho: PROCESSO, corpo: processoDoSiga(id, opcoes) }, daObra];
  // a diretoria so' le: o servidor responde pode_atualizar falso para ela (sem Solicitar leitura)
  const daDiretoria = (id, opcoes = {}) => com(id, { ...opcoes, painel: { ...SIGA_ENCERRAMENTO, pode_atualizar: false } });
  const FAIXA = ".processo-faixa .k-titulo-bloco, .processo-faixa .k-selo";
  const parado = { medicao: { estado: "boletim_recebido", passo: 3, passo_nome: "Espelho", com_quem: "lotufo", acao: "gerar_espelho" } };
  const arquivado = { extra: { encerrado: "arquivado", situacao_tempo: null, protocolo_novo_pendente: true,
    movimentacoes: [{ data: "2026-10-28T10:00:00-04:00", evento: "Arquivamento | processo arquivado por conclusão", tipo: "outras",
      cad_lotacao: "CCONT/ORGAO", cad_pessoa: "Beltrano", at_lotacao: "", at_pessoa: "" }] },
    medicao: { estado: "planilha_enviada", passo: 2, passo_nome: "Análise do órgão" } };
  return [
    { rota: "siga-processo", id: "siga-processo", caminho: "/siga/processos/1", perfis: OPERA, espera: FAIXA, simular: com(1) },
    { rota: "siga-processo", id: "siga-processo-diretoria", caminho: "/siga/processos/1", perfis: ["diretoria"], espera: FAIXA, simular: daDiretoria(1) },
    { rota: "siga-processo", id: "siga-processo-parado", caminho: "/siga/processos/6", perfis: OPERA, espera: FAIXA, simular: com(6, parado) },
    { rota: "siga-processo", id: "siga-processo-proposta", caminho: "/siga/processos/21", perfis: OPERA, espera: FAIXA, simular: com(21) },
    { rota: "siga-processo", id: "siga-processo-proposta-diretoria", caminho: "/siga/processos/21", perfis: ["diretoria"], espera: FAIXA,
      simular: daDiretoria(21) },
    { rota: "siga-processo", id: "siga-processo-vincular", caminho: "/siga/processos/21", perfis: OPERA, antes: FAIXA,
      espera: 'dialog[open] .k-janela__titulo:has-text("Vincular à medição")', simular: com(21),
      passos: [{ clicar: '#conteudo button:has-text("Escolher outra")' }] },
    { rota: "siga-processo", id: "siga-processo-encerrar", caminho: "/siga/processos/8", perfis: OPERA, antes: FAIXA,
      espera: 'dialog[open] .k-janela__titulo:has-text("Encerrar processo")', simular: com(8), passos: maisAcoes("Encerrar processo") },
    { rota: "siga-processo", id: "siga-processo-encerrado-a-mao", caminho: "/siga/processos/23", perfis: OPERA, espera: FAIXA, simular: com(23) },
    { rota: "siga-processo", id: "siga-processo-arquivado", caminho: "/siga/processos/8", perfis: OPERA, espera: FAIXA, simular: com(8, arquivado) },
    { rota: "siga-processo", id: "siga-processo-arquivado-diretoria", caminho: "/siga/processos/8", perfis: ["diretoria"], espera: FAIXA,
      simular: daDiretoria(8, arquivado) },
    { rota: "siga-processo", id: "siga-processo-endereco-de-antes", caminho: "/siga?processo=1", destino: "/siga/processos/1", perfis: OPERA,
      espera: FAIXA, simular: com(1) },
    { rota: "siga-processo", id: "siga-processo-nao-acompanhado", caminho: "/siga/processos/999", perfis: OPERA, espera: ".k-nao-encontrado",
      simular: [{ caminho: PROCESSO, status: 404, corpo: { detail: { mensagem: "Processo não encontrado.", acompanhados: 13 } } }] },
    { rota: "siga-processo", id: "siga-processo-erro", caminho: "/siga/processos/1", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
      simular: falha(PROCESSO) },
  ];
}

// ---- Licitacoes (#908 e fatia 2 da #906): quem tem `ver_licitacoes` e as respostas simuladas das paginas (ver simulados.mjs)
import {
  licitacaoAnalisada, licitacoesCalendario, licitacoesFavoritas, licitacoesFontes, licitacoesResultados, licitacoesTodas, licitacoesTriagem,
} from "./simulados.mjs";

function comFontes(opcoes) {
  return [{ caminho: /^\/api\/licitacoes\/fontes$/, corpo: licitacoesFontes(opcoes) }];
}
function comResultados(opcoes) {
  return [{ caminho: /^\/api\/licitacoes\/resultados$/, corpo: licitacoesResultados(opcoes) }];
}

function comTodas(opcoes) {
  return [{ caminho: /^\/api\/licitacoes\/todas$/, corpo: licitacoesTodas(opcoes) }];
}

function comTriagem(opcoes) {
  return [{ caminho: /^\/api\/licitacoes\/triagem$/, corpo: licitacoesTriagem(opcoes) }];
}
function comFavoritas(opcoes) {
  return [{ caminho: /^\/api\/licitacoes\/favoritas$/, corpo: licitacoesFavoritas(opcoes) }];
}
function comCalendario(opcoes) {
  return [{ caminho: /^\/api\/licitacoes\/calendario$/, corpo: licitacoesCalendario(opcoes) }];
}
// o pedido de analise do edital, aceito: o servidor devolve o comando (a leitura seguinte e' a Triagem simulada)
function comAnalise(opcoes) {
  return { caminho: /^\/api\/licitacoes\/\d+\/analise$/, metodo: "POST", corpo: licitacaoAnalisada(opcoes) };
}
