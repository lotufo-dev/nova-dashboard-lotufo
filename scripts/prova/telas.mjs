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
import { avisosEmVolume, semAvisos, cabecalhoCom, cabecalhoEmDia, CUSTO_DA_OBRA, detalheDoEnvio, EM_ABERTO_DA_OBRA, notasComOutraNota, espelhoEnviadoPorFora, espelhoGerado, falha, regraComLocais, medicaoComBoletimSemEspelho,
         fichaComNecessario, inicioSimulado, listaDoPrototipo, semAvisoDePrazo, vencimentosSimulados,
         medicaoComEspelhoEnviadoPorFora, medicaoComEspelhoGerado, medicaoComExcluidosNoRm, conferenciaComBaixadas,
         medicaoComNotaDivergente, medicaoComNotaEmitida, parComNotaEmitida, medicaoComPlanilhaEnviada, detalheComVersaoRecebida, respostaComPlanilhas, comparacaoDaVersaoRecebida, medicaoDaMtpar, NOTAS_COM_DIVERGENCIA, notasAEnviar, notasComEnvioAberto,
         medicaoComNotaDaResposta, notasDaResposta, respostaDoFaturamento,
         FRC_ESPERANDO_A_CONSORCIADA, NOTAS_COMPLETAS, respostaDaConsorciada, frcPorFora,
         PDF_ILEGIVEL,
         prazosEmEncerramento, prazosParalisada, PREVIA_DO_ESPELHO, PROTOCOLO_ID, RESPOSTA_QUE_QUEBRA, resumoEmQuadro,
         SIGA_COM_NAO_LIDOS, SIGA_COM_PROCESSOS, SIGA_SO_MEDICOES } from "./simulados.mjs";
import { fechamentoEmAbas } from "./simulados.mjs";   // o Fechamento do Financeiro (docs/adr/0023)
import { monitoramentoComExclusaoRecusada, monitoramentoComRadarComProblema } from "./simulados.mjs";   // Administracao no kit

import { carteiraSimulada, filaSimulada, painelDaCarteira } from "./simulados.mjs";
import { cabecalhoDeNomeLongo, documentosDeRotuloLongo } from "./simulados.mjs";
import { cartasDaProva, detalheComPlanilhaGerada, medicaoComPlanilhaGerada } from "./simulados.mjs";   // #953, parte B
import { aReceberComNotas } from "./simulados.mjs";   // o Em aberto do Financeiro (docs/adr/0023)
import { detalheComAnexosLongos, detalheDoConsorcio, notasComAnexosLongos, notasDoConsorcio } from "./simulados.mjs";
import { comOficio } from "./simulados.mjs";   // o oficio em elaboracao da aba Prazos (25/12)
import { cadastroComTermoDeReajuste, REAJUSTE_COMPLETO } from "./simulados.mjs";   // o reajuste da obra no kit (16/12)   // #997: os anexos dentro do e-mail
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
const ENVIAR_O_OFICIO = [{ clicar: '#pedidos button:has-text("Prévia do e-mail")' }, { clicar: "#pedidos .ol-enviar" }];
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
  // com a nota ja' enviada ao orgao o "Mais acoes" nao oferece a desistencia (medicaoMaisAcoes.ts)
  desistir: m => ACEITA(m.estado, "desistida") && !(m.protocolos ?? []).length,
  receber: m => ACEITA(m.estado, "recebida") || m.recebe_sem_protocolo === true,
  "protocolo-fora": m => ["protocolada", "nf_emitida"].includes(m.estado) && (m.passos ?? [5]).includes(5),
};
const JANELA = "dialog[open] .iniciar__caixa";
// issue #805: a carteira de quatro contratantes no lugar do cadastro de exemplo (ver simulados.mjs)
const comCarteira = [
  { caminho: /^\/api\/contratos$/, corpo: carteiraSimulada },
  { caminho: /^\/api\/diretoria$/, ajustar: painelDaCarteira },
];
// o Financeiro (docs/adr/0023): o Em aberto e o Fechamento com o volume que o cadastro de exemplo nao tem
const COM_EM_ABERTO = opcoes => [{ caminho: /^\/api\/a-receber$/, corpo: aReceberComNotas(opcoes) }];
const COM_FECHAMENTO = opcoes => [{ caminho: /^\/api\/fechamento$/, corpo: fechamentoEmAbas(opcoes) }];
// issue #925: a fila de Medicoes com os valores do prototipo aprovado (ver simulados.mjs)
const comLista = [{ caminho: /^\/api\/medicoes\/lista$/, ajustar: listaDoPrototipo() }];
const comRotuloLongo = [{ caminho: /^\/api\/contratos\/\d+\/planilhas\/sugestao$/, ajustar: documentosDeRotuloLongo }];
// os vencimentos da Inicio vem com os avisos (GET /api/inicio?vencimentos=1, issue #947): a prova troca so' esse campo
const comVencimentos = opcoes => ({ caminho: /^\/api\/inicio$/, ajustar: vencimentosSimulados(opcoes) });
const maisAcoes = item => [{ clicar: '#conteudo button:has-text("Mais ações")' }, { clicar: `#conteudo [role=menuitem]:has-text("${item}")` }];
// a pagina da medicao no kit: as abas dos passos, a janela do kit e o e-mail do passo Envio da nota
const PASSOS_MED = '[role=tablist][aria-label="Passos da medição"]';
const JANELA_KIT = "dialog[open].k-janela";
const ENVIO_MED = '#passo-5 h3:has-text("E-mail ao órgão")';
const passo = nome => [{ clicar: `${PASSOS_MED} [role=tab]:has-text("${nome}")` }];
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
// issue #1084: o Gerar espelho da obra com varios locais (projeto e reajuste por local)
const comEspelhoPorLocal = [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComBoletimSemEspelho },
  { caminho: /^\/api\/contratos\/\d+\/espelho$/, ajustar: regraComLocais },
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
// issue #996: a nota que chegou pela resposta do faturamento, no passo Notas, esperando o "Validar" (ver simulados.mjs)
const comNotaDaResposta = grupo => [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComNotaDaResposta },
  { caminho: /^\/api\/medicoes\/\d+\/notas$/, corpo: notasDaResposta(grupo) },
  { caminho: /^\/api\/medicoes\/\d+\/respostas-orgao$/, corpo: respostaDoFaturamento },
];
const VALIDAR = [...passo("Notas"), { clicar: '#passo-4 button:has-text("Validar")' }];
// o arquivo que o servidor recusa: a ficha dele, com o motivo e o "Tentar novamente"
const arquivoRecusado = caminho => ({ metodo: "POST", caminho, status: 415, corpo: { detail: "O PDF está protegido por senha: salve sem a senha e anexe de novo" } });
// 10/12/2026: o passo Notas feito em obra de consorcio, com a FRC a' espera da nota da consorciada (ver simulados.mjs)
const comFrcEsperandoConsorciada = [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComNotaEmitida },
  { caminho: /^\/api\/medicoes\/\d+\/notas$/, corpo: NOTAS_COMPLETAS },
  { caminho: /^\/api\/medicoes\/\d+\/frc$/, corpo: FRC_ESPERANDO_A_CONSORCIADA },
  { caminho: /^\/api\/medicoes\/\d+\/respostas-orgao$/, corpo: respostaDaConsorciada },
];
// issue #925: o passo abre o e-mail ja' montado (sem carta); "Enviar sem ela, com justificativa" abre a justificativa
const abrirEnvio = passo("Envio da nota");
// issue #997: os anexos de nome longo dentro do e-mail, com o que falta ao lado (`completo` falso) e sem (ver simulados.mjs)
const ANEXOS_NO_EMAIL = '#passo-5 [role=group][aria-label="Anexos do e-mail"] li';
const comAnexosLongos = completo => [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComNotaEmitida },
  { caminho: /^\/api\/notas\/a-enviar$/, corpo: notasComAnexosLongos(completo) },
  { caminho: /^\/api\/notas\/envio\/\d+$/, corpo: detalheComAnexosLongos(completo) },
];
// issue #1094: as certidoes ficam numa linha; a grade (certidao x empresa) abre pelo Escolher
const ABRIR_CERTIDOES = [{ clicar: '#passo-5 button[aria-label="Escolher as certidões"]' }];
const comConsorcio = vencida => [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComNotaEmitida },
  { caminho: /^\/api\/notas\/a-enviar$/, corpo: notasDoConsorcio },
  { caminho: /^\/api\/notas\/envio\/\d+$/, corpo: detalheDoConsorcio(vencida) },
];
const comOutraNota = [...comEnvioAberto(false).filter(s => !String(s.caminho).includes("a-enviar")),
  { caminho: /^\/api\/notas\/a-enviar$/, corpo: notasComOutraNota }];
const PENDENCIAS_FORA = /^\/api\/notas\/envio-externo\/pendencias$/;
const registrarFora = [...passo("Envio da nota"), { clicar: '#passo-5 button:has-text("Registrar envio externo")' }];
// #953 (parte B): a planilha registrada e as cartas montadas pelo sistema (ver simulados.mjs)
const comCartasMontadas = [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComPlanilhaGerada },
  { caminho: /^\/api\/medicoes\/\d+$/, ajustar: detalheComPlanilhaGerada },
  { caminho: /^\/api\/medicoes\/\d+\/cartas$/, corpo: cartasDaProva },
  { caminho: /^\/api\/medicoes\/\d+\/cartas\/numero$/, corpo: { numero_oficio: "CT-405-LT-2025", na_carta: "CT/405/LT/2025", usos: [] } },
];
// #954 (parte C): a resposta do orgao com a planilha que virou a versao 2 e a que ficou com "Usar como versão"
const comVersaoRecebida = [
  { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComPlanilhaEnviada },
  { caminho: /^\/api\/medicoes\/\d+$/, ajustar: detalheComVersaoRecebida },
  { caminho: /^\/api\/medicoes\/\d+\/respostas-orgao$/, corpo: respostaComPlanilhas },
  { caminho: /^\/api\/medicoes\/\d+\/planilhas\/comparacao$/, corpo: comparacaoDaVersaoRecebida },
];
const OBRA_GRADE = ".ob-grade";
// Documentos: a aba carregada (a tabela ou o vazio; o esqueleto da carga nao tem nenhum dos dois)
const docAba = (rotulo) => `#doc-painel section[aria-label="${rotulo}"]:not([aria-busy]) :is(table, .k-vazio)`;
const DOC_CERTIDOES = docAba("Certidões");
const DOC_REGULARIDADE = docAba("Regularidade mensal");
const DOC_GARANTIAS = docAba("Garantias");
// Minha conta: a conta Microsoft simulada (o servidor de prova nao tem Microsoft 365)
const CONTA_CONECTADA = { configurado: true, conectado: true, assinatura: true, login: { estado: "nenhum", user_code: null, verification_uri: null } };
const CONTA_RECUSADA = { ...CONTA_CONECTADA, remetente_cobranca: true,
  recusa: { recusada_em: "2026-11-28T06:00:00-04:00", nao_enviados: 37, cobrancas: 34 } };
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

export const TELAS = [
  // ---- Inicio
  // a Inicio no kit (prototipo aprovado de 03/12/2026, docs/adr/0031): os numeros, Acoes pendentes, Aguardando terceiros e
  // os Vencimentos em tres abas. `comLista`: a Fila de Medicoes do prototipo, com linhas de cada um (a Lotufo, o orgao, o
  // faturamento) e as nao iniciadas do mes
  { rota: "inicio", id: "inicio", caminho: "/inicio", perfis: TODOS, espera: ".in-pagina #in-vencimentos", simular: comLista },
  { rota: "inicio", id: "inicio-erro", caminho: "/inicio", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/inicio\/painel$/) },
  // a fila de avisos que nao leu (issue #947): os numeros ficam, e a falha aparece nos dois blocos que ela alimenta
  { rota: "inicio", id: "inicio-erro-avisos", caminho: "/inicio", perfis: SO_ADMIN, espera: "#conteudo .k-numeros", erro: true,
    simular: [...falha(/^\/api\/inicio$/), ...comLista] },
  // os selos de variacao (o medido sobe, o protocolado cai) com respostas inteiras no formato do contrato (simulados.mjs)
  { rota: "inicio", id: "inicio-variacoes", caminho: "/inicio", perfis: ["diretoria"], espera: ".k-numeros .k-variacao__selo.k-selo--ruim",
    simular: [{ caminho: /^\/api\/inicio\/painel$/, corpo: inicioSimulado({ prototipo: true }) }, comVencimentos({ prototipo: true }), ...comLista] },
  // nada medido, nenhuma medicao aberta e nenhum vencimento: cada bloco diz que nao ha' nada
  { rota: "inicio", id: "inicio-vazio", caminho: "/inicio", perfis: ["diretoria"], espera: ".in-pagina .k-vazio",
    simular: [{ caminho: /^\/api\/inicio\/painel$/, corpo: inicioSimulado({ vazio: true }) }, comVencimentos({ vazio: true }),
      { caminho: /^\/api\/medicoes\/lista$/, ajustar: listaDoPrototipo({ vazia: true }) }] },
  // a aba Vencidos: o clique troca a tabela e o endereco guarda a aba
  { rota: "inicio", id: "inicio-vencimentos", caminho: "/inicio", perfis: TODOS, antes: "#in-vencimentos",
    espera: '[role=group][aria-label="Vencimentos"] button:nth-child(2)[aria-pressed=true]',
    passos: [{ clicar: '[role=group][aria-label="Vencimentos"] button:nth-child(2)' }],
    simular: [comVencimentos({ mais: 2 }), ...comLista] },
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

  // ---- Medicoes no kit (#925, docs/adr/0024): tres vistas na mesma pagina. A Fila (/medicoes) com o cadastro de exemplo
  // e com a resposta do prototipo aprovado (`-prototipo`; ver simulados.mjs); as concluidas abertas, o filtro de
  // competencia aberto, a fila vazia, a janela "Nova medição" e a falha. O Mes (/medicoes/mes) e os 12 meses
  // (/medicoes/12-meses), com o cadastro de exemplo, vazios e com falha. A diretoria le as tres vistas sem botao de ato.
  { rota: "medicoes", id: "medicoes", caminho: "/medicoes", perfis: TODOS, espera: "table[aria-label='Medições em aberto'] tbody tr" },
  { rota: "medicoes", id: "medicoes-prototipo", caminho: "/medicoes", perfis: TODOS, espera: "table[aria-label='Medições em aberto'] .k-tabela__grupo",
    simular: comLista },
  { rota: "medicoes", id: "medicoes-concluidas", caminho: "/medicoes", perfis: SO_ADMIN, antes: ".k-tabela__grupo-botao",
    espera: ".k-tabela__grupo-botao[aria-expanded=true]", simular: comLista, passos: [{ clicar: ".k-tabela__grupo-botao" }] },
  { rota: "medicoes", id: "medicoes-filtro", caminho: "/medicoes", perfis: SO_ADMIN, antes: ".med-seletor-comp .k-seletor__gatilho",
    espera: ".med-seletor-comp .k-lista-solta:not([hidden])", simular: comLista, passos: [{ clicar: ".med-seletor-comp .k-seletor__gatilho" }] },
  { rota: "medicoes", id: "medicoes-vazia", caminho: "/medicoes", perfis: SO_ADMIN, espera: "table[aria-label='Medições em aberto'] .k-vazio",
    simular: [{ caminho: /^\/api\/medicoes\/lista$/, ajustar: listaDoPrototipo({ vazia: true }) }] },
  { rota: "medicoes", id: "medicoes-nova", caminho: "/medicoes", perfis: OPERA, antes: ".med-abertura .k-botao--contorno", espera: "dialog[open].med-janela .med-janela__obras",
    passos: [{ clicar: ".med-abertura .k-botao--contorno" }] },
  { rota: "medicoes", id: "medicoes-erro", caminho: "/medicoes", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/medicoes\/lista$/) },
  { rota: "medicoes", id: "medicoes-mes", caminho: "/medicoes/mes", perfis: TODOS, espera: ".med-comp .k-periodo" },
  { rota: "medicoes", id: "medicoes-mes-vazio", caminho: "/medicoes/mes", perfis: ["diretoria"], espera: "#conteudo .k-vazio",
    simular: [{ caminho: /^\/api\/medicoes\/mes$/, ajustar: r => ({ ...r, grupos: [], encerramento: [] }) }] },
  { rota: "medicoes", id: "medicoes-mes-erro", caminho: "/medicoes/mes", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/medicoes\/mes$/) },
  // o Exportar CSV do Mes: o fim ("Baixado: …", na mensagem flutuante) e a recusa, com o motivo acima da tabela
  { rota: "medicoes", id: "medicoes-mes-csv", caminho: "/medicoes/mes", perfis: SO_ADMIN, antes: ".med-comp .k-periodo", espera: ".k-toast",
    passos: [{ clicar: '#conteudo a:has-text("Exportar CSV")' }] },
  { rota: "medicoes", id: "medicoes-mes-csv-falha", caminho: "/medicoes/mes", perfis: SO_ADMIN, antes: ".med-comp .k-periodo", espera: "#conteudo .k-falha", erro: true,
    simular: falha(/^\/api\/medicoes\/mes\.csv$/), passos: [{ clicar: '#conteudo a:has-text("Exportar CSV")' }] },
  // o endereco antigo do Resumo das medicoes abre o Mes
  { rota: "medicoes", id: "medicoes-resumo-antigo", caminho: "/resumo-medicoes", destino: "/medicoes/mes", perfis: ["diretoria"], espera: ".med-comp .k-periodo" },
  { rota: "medicoes", id: "medicoes-12-meses", caminho: "/medicoes/12-meses", perfis: TODOS, espera: ".med-m12 .k-legenda" },
  { rota: "medicoes", id: "medicoes-12-meses-vazio", caminho: "/medicoes/12-meses", perfis: ["diretoria"], espera: ".med-m12 .k-vazio",
    simular: [{ caminho: /^\/api\/medicoes\/12-meses$/, ajustar: r => ({ ...r, grupos: [] }) }] },
  { rota: "medicoes", id: "medicoes-12-meses-erro", caminho: "/medicoes/12-meses", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/medicoes\/12-meses$/) },

  // ---- Obras no kit (prototipo aprovado de 03/12/2026): uma lista so', agrupada por contratante, com os chips, a
  // faixa de numeros, os reajustes recolhidos, o ranking por andamento e o QDOP numa janela; a lista vazia e a falha.
  // As telas `-carteira` trocam o cadastro de exemplo (um orgao, duas obras) por uma carteira de quatro contratantes,
  // com obra devagar, em atencao, adiantada, paralisada e vencida
  { rota: "obras", id: "obras", caminho: "/obras", perfis: TODOS, espera: ".ob-lista .k-tabela__grupo" },
  { rota: "obras", id: "obras-carteira", caminho: "/obras", perfis: TODOS, espera: ".ob-lista .ob-andamento", simular: comCarteira },
  { rota: "obras", id: "obras-todas-carteira", caminho: "/obras?situacao=todas", perfis: TODOS, espera: ".ob-lista .ob-andamento",
    simular: comCarteira },
  { rota: "obras", id: "obras-reajustes", caminho: "/obras", perfis: ["diretoria"], antes: ".ob-reajustes__botao",
    espera: "#ob-reajustes-corpo table", simular: comCarteira, passos: [{ clicar: ".ob-reajustes__botao" }] },
  { rota: "obras", id: "obras-andamento-carteira", caminho: "/obras?ordem=andamento", perfis: TODOS, espera: ".ob-lista .ob-andamento",
    simular: comCarteira },
  { rota: "obras", id: "obras-contratante-carteira", caminho: "/obras?contratante=sinfra", perfis: ["diretoria"],
    espera: ".ob-lista .ob-andamento", simular: comCarteira },
  // o QDOP abre numa janela: no computador pelo botao, no celular pelo menu "Exportar" (o segundo passo, no computador,
  // so' clica o titulo da janela ja' aberta)
  { rota: "obras", id: "obras-qdop", caminho: "/obras", perfis: TODOS, antes: ".ob-lista", espera: "dialog[open].k-janela .ob-qdop__totais tfoot td:last-child:visible",
    passos: [{ clicar: '#conteudo .ob-acoes-largas button:has-text("Exportar QDOP"):visible, #conteudo .ob-acoes-estreitas button:visible' },
      { clicar: '[role=menuitem]:has-text("Exportar QDOP"):visible, dialog[open].k-janela h2' }] },
  // a pagina do contratante de antes abre a lista no chip dele
  { rota: "contratante", id: "contratante", caminho: "/obras/contratante/sinfra", destino: "/obras", perfis: SO_ADMIN, espera: ".ob-lista" },
  { rota: "obras", id: "obras-vazia", caminho: "/obras", perfis: SO_ADMIN, espera: ".ob-lista .k-vazio",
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
  { rota: "siga", id: "siga-nao-lidos", caminho: "/siga", perfis: OPERA, espera: ".sg-tabela .sg-selo-dica", simular: comSiga(SIGA_COM_NAO_LIDOS) },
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

  // ---- Documentos no kit (04/12/2026, prototipo documentos/final-kit; docs/adr/0028): uma pagina com tres abas
  // (Certidoes, Regularidade mensal e Garantias, cada uma no proprio endereco), o filtro da empresa na busca
  // (?empresa=N, no lugar da pagina da empresa), a janela do "Anexar PDF" (JanelaAnexo), a janela do ZIP e os vazios
  { rota: "documentos", id: "documentos", caminho: "/documentos", perfis: TODOS, espera: DOC_CERTIDOES },
  { rota: "documentos", id: "documentos-regularidade", caminho: "/documentos/regularidade", perfis: TODOS,
    espera: DOC_REGULARIDADE },
  { rota: "documentos", id: "documentos-garantias", caminho: "/documentos/garantias", perfis: TODOS, espera: DOC_GARANTIAS },
  { rota: "documentos", id: "documentos-anexar", caminho: "/documentos", perfis: OPERA, antes: DOC_CERTIDOES, espera: "dialog.anexo-janela[open] .anexo-ficha--acao .k-campo",
    simular: [{ metodo: "POST", caminho: /^\/api\/documentos\/anexar\/ler$/, corpo: PDF_ILEGIVEL }],
    passos: [{ arquivo: ['input[aria-label="Escolher PDFs para anexar"]', "certidao-de-prova.pdf"] }] },
  // o "Anexar PDF" da Regularidade e' o mesmo das Certidoes (o servidor decide pelo conteudo)
  { rota: "documentos", id: "documentos-regularidade-anexar", caminho: "/documentos/regularidade", perfis: SO_ADMIN,
    antes: DOC_REGULARIDADE, espera: "dialog.anexo-janela[open] .anexo-ficha--acao .k-campo",
    simular: [{ metodo: "POST", caminho: /^\/api\/documentos\/anexar\/ler$/, corpo: PDF_ILEGIVEL }],
    passos: [{ arquivo: ['input[aria-label="Escolher PDFs para anexar"]', "certidao-de-prova.pdf"] }] },
  { rota: "documentos", id: "documentos-zip", caminho: "/documentos", perfis: OPERA, antes: DOC_CERTIDOES, espera: "dialog.k-janela[open] .doc-zip-lista",
    passos: [{ clicar: '#doc-painel section[aria-label="Certidões"] .k-cartao__acoes button:has-text("Baixar ZIP")' }] },
  // as tres abas sem nada: uma linha curta no lugar da lista
  { rota: "documentos", id: "documentos-vazio", caminho: "/documentos", perfis: ["diretoria"], espera: '#doc-painel section[aria-label="Certidões"] .k-vazio',
    simular: [{ caminho: /^\/api\/documentos$/, corpo: DOCUMENTOS_VAZIO }] },
  { rota: "documentos", id: "documentos-regularidade-vazio", caminho: "/documentos/regularidade", perfis: ["diretoria"],
    espera: '#doc-painel section[aria-label="Regularidade mensal"] .k-vazio', simular: [{ caminho: /^\/api\/documentos$/, corpo: DOCUMENTOS_VAZIO }] },
  { rota: "documentos", id: "documentos-garantias-vazio", caminho: "/documentos/garantias", perfis: ["diretoria"],
    espera: '#doc-painel section[aria-label="Garantias"] .k-vazio', simular: [{ caminho: /^\/api\/documentos$/, corpo: DOCUMENTOS_VAZIO }] },
  { rota: "documentos", id: "documentos-erro", caminho: "/documentos", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/documentos$/) },
  // a pagina da empresa de antes abre Documentos no filtro dela (?empresa=N), na aba do endereco
  { rota: "documentos-empresa", id: "documentos-empresa", caminho: "/documentos/:empresa", destino: "/documentos", perfis: TODOS,
    espera: DOC_CERTIDOES },
  { rota: "documentos-empresa", id: "documentos-empresa-regularidade", caminho: "/documentos/:empresa/regularidade", destino: "/documentos/regularidade",
    perfis: TODOS, espera: DOC_REGULARIDADE },
  { rota: "documentos-empresa", id: "documentos-empresa-garantia", caminho: "/documentos/:empresa/garantia", destino: "/documentos/garantias",
    perfis: TODOS, espera: DOC_GARANTIAS },

  // ---- Financeiro (docs/adr/0023), aba Fechamento, do prototipo aprovado: cada estado pelo endereco, com o cadastro
  // de exemplo e com o simulado de dois anos e quatro contratantes (`fechamentoEmAbas`, ver simulados.mjs): os cinco
  // numeros e o grafico, o ano pelo periodo, o mes aberto pelo endereco, o selo das medicoes sem protocolo, as vistas
  // Comparar (com a metrica) e Por contratante, a pagina sem lancamento, a trava e a falha
  { rota: "financeiro", id: "fechamento", caminho: "/financeiro/fechamento", perfis: TODOS, espera: "#fin-painel .k-numeros--5" },
  { rota: "financeiro", id: "fechamento-valores", caminho: "/financeiro/fechamento", perfis: TODOS, espera: "#fin-painel .k-grafico",
    simular: COM_FECHAMENTO() },
  { rota: "financeiro", id: "fechamento-2025", caminho: "/financeiro/fechamento?ano=2025", perfis: ["diretoria"],
    espera: '#fin-painel [aria-label="Números de 2025"]', simular: COM_FECHAMENTO() },
  { rota: "financeiro", id: "fechamento-mes-aberto", caminho: "/financeiro/fechamento?mes=2026-08", perfis: ["diretoria"],
    espera: "#fin-painel .fin-med", simular: COM_FECHAMENTO() },
  { rota: "financeiro", id: "fechamento-sem-protocolo", caminho: "/financeiro/fechamento", perfis: ["diretoria"], antes: "#fin-painel .k-selo--botao",
    espera: "#fin-painel .fin-med", passos: [{ clicar: "#fin-painel .k-selo--botao" }], simular: COM_FECHAMENTO() },
  { rota: "financeiro", id: "fechamento-comparar", caminho: "/financeiro/fechamento?vista=comparar", perfis: TODOS,
    espera: "#fin-painel .fin-tabela-ano", simular: COM_FECHAMENTO() },
  { rota: "financeiro", id: "fechamento-comparar-recebido", caminho: "/financeiro/fechamento?vista=comparar&metrica=receb", perfis: ["diretoria"],
    espera: "#fin-painel .fin-tabela-ano", simular: COM_FECHAMENTO() },
  { rota: "financeiro", id: "fechamento-contratantes", caminho: "/financeiro/fechamento?vista=contratantes", perfis: TODOS,
    espera: "#fin-painel .k-progresso", simular: COM_FECHAMENTO() },
  { rota: "financeiro", id: "fechamento-sem-lancamento", caminho: "/financeiro/fechamento", perfis: ["diretoria"], espera: "#fin-painel .k-vazio",
    simular: COM_FECHAMENTO({ vazio: true }) },
  { rota: "financeiro", id: "fechamento-comparar-vazio", caminho: "/financeiro/fechamento?vista=comparar", perfis: ["diretoria"],
    espera: "#fin-painel .k-vazio", simular: COM_FECHAMENTO({ vazio: true }) },
  { rota: "financeiro", id: "fechamento-trava", caminho: "/financeiro/fechamento", perfis: ["diretoria"], espera: "#fin-painel .k-aviso--alerta",
    simular: COM_FECHAMENTO({ trava: true }) },
  { rota: "financeiro", id: "fechamento-erro", caminho: "/financeiro/fechamento", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/fechamento$/) },
  // os enderecos de antes abrem a aba que ficou no lugar, com a vista na busca
  { rota: "financeiro", id: "fechamento-endereco-de-antes", caminho: "/fechamento/comparacao", destino: "/financeiro/fechamento", perfis: ["diretoria"],
    espera: "#fin-painel .fin-tabela-ano", simular: COM_FECHAMENTO() },

  // ---- Ancoras
  { rota: "ancoras-docusign", id: "ancoras-docusign", caminho: "/ancoras-docusign", perfis: OPERA, espera: ".anc-pagina" },
  // as paginas lidas (no kit, 16/12/2026): a tabela, os selos e o aviso, com a leitura simulada (o pacote e' ficticio)
  { rota: "ancoras-docusign", id: "ancoras-docusign-lidas", caminho: "/ancoras-docusign", perfis: OPERA, espera: ".anc-pagina .k-tabela",
    simular: [{ caminho: /^\/api\/ancoras-docusign\/paginas$/, metodo: "POST", corpo: { paginas: [
      { pagina: 1, motivo: "nome", papeis: ["fiscal", "supervisor"], sobras: [], impressos: ["fiscal"] },
      { pagina: 2, motivo: "diario", papeis: ["fiscal", "supervisor", "executora"], sobras: [], impressos: [] },
      { pagina: 3, motivo: null, papeis: [], sobras: ["Gina Rocha"], impressos: [] },
    ] } }],
    passos: [{ arquivo: ['#conteudo input[type=file]', "pacote.pdf"] }, { preencher: ["#ancoras-fiscal", "Ana Souza"] },
      { clicar: '#conteudo button:has-text("Ver as páginas com âncora")' }] },
  // montar o PDF recusado: o motivo no cartao das paginas
  { rota: "ancoras-docusign", id: "ancoras-docusign-recusa", caminho: "/ancoras-docusign", perfis: SO_ADMIN, antes: ".anc-pagina", espera: ".anc-pagina .k-falha", erro: true,
    simular: [{ metodo: "POST", caminho: /^\/api\/ancoras-docusign\/pdf$/, status: 422,
      corpo: { detail: "Nenhuma página recebeu âncora: informe o nome de quem assina como está impresso, ou marque as páginas que recebem o rodapé." } }],
    passos: [{ arquivo: ['#conteudo input[type=file]', "13ª medição - Rodovia de Exemplo.pdf"] }, { clicar: '#conteudo button:has-text("Baixar PDF com âncoras")' }] },

  // ---- Pagina da obra: as seis abas e a falha
  { rota: "obra", id: "obra", caminho: "/obras/:obra", perfis: TODOS, espera: OBRA_GRADE },
  { rota: "obra", id: "obra-medicoes", caminho: "/obras/:obra/medicoes", perfis: TODOS, espera: OBRA_GRADE },
  // o Exportar CSV: o fim ("Baixado: …", na mensagem flutuante) e a recusa, com o motivo acima da tabela
  { rota: "obra", id: "obra-medicoes-csv", caminho: "/obras/:obra/medicoes", perfis: SO_ADMIN, antes: OBRA_GRADE, espera: ".k-toast",
    passos: [{ clicar: '#medicoes a:has-text("Exportar CSV")' }] },
  { rota: "obra", id: "obra-medicoes-csv-falha", caminho: "/obras/:obra/medicoes", perfis: SO_ADMIN, antes: OBRA_GRADE, espera: "#conteudo .k-falha", erro: true,
    simular: falha(/^\/api\/contratos\/\d+\/medicoes\.csv$/), passos: [{ clicar: '#medicoes a:has-text("Exportar CSV")' }] },
  { rota: "obra", id: "obra-prazos", caminho: "/obras/:obra/prazos", perfis: TODOS, espera: OBRA_GRADE },
  // o oficio em elaboracao: o cartao com a carta assinada, o e-mail recusado (o motivo encostado no Enviar) e o que saiu (a
  // mensagem flutuante diz para quem); e a janela que registra a carta enviada por fora
  { rota: "obra", id: "obra-oficio", caminho: "/obras/:obra/prazos", perfis: OPERA, espera: "#pedidos .checklist-pecas", simular: comOficio() },
  { rota: "obra", id: "obra-oficio-recusado", caminho: "/obras/:obra/prazos", perfis: SO_ADMIN, antes: "#pedidos .checklist-pecas",
    espera: "#pedidos .ol-janela [role=alert]", passos: ENVIAR_O_OFICIO,
    simular: comOficio({ status: 422, corpo: { detail: "Anexos acima do limite do e-mail" } }) },
  { rota: "obra", id: "obra-oficio-enviado", caminho: "/obras/:obra/prazos", perfis: SO_ADMIN, antes: "#pedidos .checklist-pecas",
    espera: ".k-toast .k-marco", passos: ENVIAR_O_OFICIO, simular: comOficio({ corpo: { envio_id: 1 } }) },
  { rota: "obra", id: "obra-registrar-carta", caminho: "/obras/:obra/prazos", perfis: SO_ADMIN, antes: "#pedidos", espera: "dialog[open] .k-form__trava",
    passos: [{ clicar: '#pedidos button:has-text("Registrar carta enviada")' }] },
  { rota: "obra", id: "obra-reajuste", caminho: "/obras/:obra/reajuste", perfis: TODOS, espera: OBRA_GRADE },
  // o cartao de cada data-base no kit, com pleito reiterado, tabela, linha do tempo e ciclo anterior apostilado (16/12)
  { rota: "obra", id: "obra-reajuste-completo", caminho: "/obras/:obra/reajuste", perfis: TODOS, espera: "#db-2024-06 table",
    simular: [{ caminho: /^\/api\/contratos\/\d+\/reajuste$/, corpo: REAJUSTE_COMPLETO },
      { caminho: /^\/api\/contratos\/\d+\/cadastro$/, ajustar: cadastroComTermoDeReajuste }] },
  { rota: "obra", id: "obra-documentos", caminho: "/obras/:obra/documentos", perfis: TODOS, espera: OBRA_GRADE },
  { rota: "obra", id: "obra-contrato", caminho: "/obras/:obra/contrato", perfis: TODOS, espera: OBRA_GRADE },
  // o Em aberto do alto vem em leitura propria: com valor (a porta do Financeiro) e sem ele, o traco no lugar do numero
  { rota: "obra", id: "obra-em-aberto", caminho: "/obras/:obra", perfis: TODOS, espera: '[aria-label="Resumo do contrato"] a.k-numero--porta',
    simular: [{ caminho: /^\/api\/contratos\/\d+\/em-aberto$/, corpo: EM_ABERTO_DA_OBRA }] },
  { rota: "obra", id: "obra-em-aberto-falha", caminho: "/obras/:obra", perfis: SO_ADMIN, espera: '[aria-label="Resumo do contrato"] .k-numero--sem-dado .k-falha', erro: true,
    simular: falha(/^\/api\/contratos\/\d+\/em-aberto$/) },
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
  { rota: "obra", id: "obra-ritmo-abaixo", caminho: "/obras/:obra", perfis: ["diretoria"], espera: ".ob-andamento .k-progresso--alerta",
    simular: comNecessario(false) },
  { rota: "obra", id: "obra-no-ritmo", caminho: "/obras/:obra", perfis: ["diretoria"], espera: ".ob-andamento .k-progresso--bom",
    simular: comNecessario(true) },
  // #822: fora da regua do andamento, o painel "Prazo" escreve o motivo (prazo no fim com a prorrogacao pedida; sem
  // medicao ha' tres competencias); o selo da conclusao estimada continua (decisao do dono de 19/11/2026)
  { rota: "obra", id: "obra-prazo-no-fim", caminho: "/obras/:obra", perfis: ["diretoria"], espera: OBRA_GRADE,
    simular: foraDaRegua({ motivo: "prazo_no_fim", prorrogacao_pedida: true }, true) },
  { rota: "obra", id: "obra-sem-medicao", caminho: "/obras/:obra", perfis: ["diretoria"], espera: OBRA_GRADE,
    simular: foraDaRegua({ motivo: "sem_medicao", sem_medicao_desde: "2026-07" }) },
  { rota: "obra", id: "obra-erro", caminho: "/obras/:obra", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/contratos\/\d+\/cabecalho$/) },

  // ---- Pagina da medicao: cada passo aberto, o menu "Mais acoes" e as janelas
  { rota: "medicao", id: "medicao", caminho: MEDICAO, perfis: TODOS, espera: PASSOS_MED },
  { rota: "medicao", id: "medicao-planilha", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: PASSOS_MED,
    passos: passo("Planilha e carta") },
  // #953 (parte B): o bloco Cartas no passo da vez (planilha registrada, nada enviado) e a janela "Montar PDF"
  { rota: "medicao", id: "medicao-planilha-cartas", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED,
    espera: 'table[aria-label="Cartas da medição"]', simular: comCartasMontadas, passos: passo("Planilha e carta") },
  { rota: "medicao", id: "medicao-planilha-montar", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    simular: comCartasMontadas, passos: [...passo("Planilha e carta"), { clicar: '#conteudo button:has-text("Montar PDF")' }] },
  // a carta assinada que o servidor recusou: a ficha com o motivo e "Tentar novamente" (nao leva `erro`: ele cobra a peca Falha)
  { rota: "medicao", id: "medicao-planilha-anexo-recusado", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED,
    espera: '#passo-1 .k-anexo-arquivo[data-estado="erro"]',
    simular: [...comCartasMontadas, { caminho: /^\/api\/medicoes\/\d+\/cartas\/[a-z_]+\/assinada$/, metodo: "POST", status: 422, corpo: { detail: "O PDF não abre" } }],
    passos: [...passo("Planilha e carta"), { clicar: '#passo-1 button:has-text("Anexar assinada")' },
      { arquivo: ['#passo-1 input[type=file][accept="application/pdf,.pdf"]', "carta assinada.pdf"] }] },
  { rota: "medicao", id: "medicao-analise", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: PASSOS_MED,
    passos: passo("Análise do órgão") },
  // #954 (parte C): as versoes com o fato e a planilha na resposta do orgao, com a janela "Usar como versão"
  { rota: "medicao", id: "medicao-planilha-versoes", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED,
    espera: 'table[aria-label="Versões da planilha e carta"]', simular: comVersaoRecebida, passos: passo("Planilha e carta") },
  { rota: "medicao", id: "medicao-comparar-versoes", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED,
    espera: 'table[aria-label="Totais da versão 1 e da versão 2"]', simular: comVersaoRecebida,
    passos: [...passo("Planilha e carta"), { clicar: 'summary:has-text("Comparar versões")' }] },
  { rota: "medicao", id: "medicao-comparar-falha", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: "#passo-1 details .k-falha", erro: true,
    simular: [...comVersaoRecebida.slice(0, 3), ...falha(/^\/api\/medicoes\/\d+\/planilhas\/comparacao$/)],
    passos: [...passo("Planilha e carta"), { clicar: 'summary:has-text("Comparar versões")' }] },
  { rota: "medicao", id: "medicao-analise-resposta", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED,
    espera: '#passo-2 ol[aria-label="Respostas por e-mail"]', simular: comVersaoRecebida, passos: passo("Análise do órgão") },
  { rota: "medicao", id: "medicao-usar-versao", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    simular: comVersaoRecebida, passos: [...passo("Análise do órgão"), { clicar: '#passo-2 button:has-text("Usar como versão")' }] },
  { rota: "medicao", id: "medicao-espelhos", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: PASSOS_MED,
    passos: passo("Espelhos") },
  { rota: "medicao", id: "medicao-notas", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: PASSOS_MED,
    passos: passo("Notas") },
  { rota: "medicao", id: "medicao-envio", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: PASSOS_MED,
    passos: passo("Envio da nota") },
  { rota: "medicao", id: "medicao-envio-resumo-siga", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED,
    espera: 'section[aria-labelledby="t-resumo"] a:has-text("ENVIO-EXEMPLO")', passos: passo("Envio da nota"),
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: (ms, reg) => ms.map(m => m.id === reg.medicao
      ? { ...m, planilha_siga: { data: "2025-04-01", numero: "PLANILHA-EXEMPLO" }, protocolos: m.protocolos.map(p => ({ ...p, numero_processo: "ENVIO-EXEMPLO" })) } : m) },
      ...comSiga(reg => ({ processos: ["PLANILHA-EXEMPLO", "ENVIO-EXEMPLO"].map((numero, i) => ({
        id: i + 1, contrato_id: reg.obra, medicao_id: reg.medicao, numero, setor: "Protocolo", dias_uteis: null,
      })) }))] },
  { rota: "medicao", id: "medicao-mais-acoes", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: "#conteudo [role=menuitem]",
    passos: [{ clicar: '#conteudo button:has-text("Mais ações")' }] },
  { rota: "medicao", id: "medicao-cancelar", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    medicaoQue: "cancelar", passos: maisAcoes("Cancelar a medição") },
  { rota: "medicao", id: "medicao-desistencia", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    medicaoQue: "desistir", passos: maisAcoes("Registrar desistência") },
  { rota: "medicao", id: "medicao-final", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    passos: maisAcoes("Marcar como medição final") },
  // o boletim mora no passo Análise do órgão: o formulário no passo da vez, ou "Registrar boletim novo" no passo feito
  { rota: "medicao", id: "medicao-boletim", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: "#passo-2 #form-boletim",
    passos: [...passo("Análise do órgão"), { clicar: '#passo-2 button:has-text("Registrar boletim novo")' }] },
  { rota: "medicao", id: "medicao-atestado", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    passos: maisAcoes("Corrigir o valor aprovado") },
  { rota: "medicao", id: "medicao-protocolo-fora", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    medicaoQue: "protocolo-fora", passos: [...passo("Envio da nota"), { clicar: '#passo-5 button:has-text("Registrar novo envio externo")' }] },
  // o passo Envio da nota no kit (o e-mail no cartao do passo, os anexos ao lado); a diretoria le
  { rota: "medicao", id: "medicao-a-enviar", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: ENVIO_MED,
    simular: comEnvioAberto(false), passos: passo("Envio da nota") },
  { rota: "medicao", id: "medicao-envio-juntar", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: '#passo-5 button:has-text("Juntar neste e-mail")',
    simular: comOutraNota, passos: passo("Envio da nota") },
  { rota: "medicao", id: "medicao-envio-anexar", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: "#conteudo details[open]",
    simular: comEnvioAberto(false), passos: [...passo("Envio da nota"), { clicar: '#conteudo summary:has-text("Anexar documento ou link do OneDrive")' }] },
  // o espelho gerado e nao enviado, e o e-mail ao faturamento aberto (assunto comprido, anexo, aviso)
  { rota: "medicao", id: "medicao-espelho-gerado", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: '#passo-3 .k-selo:has-text("Não enviado")',
    simular: comEspelhoGerado, passos: passo("Espelhos") },
  { rota: "medicao", id: "medicao-espelho-email", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    simular: comEspelhoGerado, passos: [...passo("Espelhos"), { clicar: '#passo-3 button:has-text("Enviar ao faturamento")' }] },
  // o que o orgao mandou, recusado: a ficha do arquivo embaixo dos atos do espelho
  { rota: "medicao", id: "medicao-espelho-anexo-recusado", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: '#passo-3 .k-anexo-arquivo[data-estado="erro"]',
    simular: [...comEspelhoGerado, arquivoRecusado(/^\/api\/medicoes\/\d+\/documentos$/)],
    passos: [...passo("Espelhos"), { clicar: '#passo-3 button:has-text("Anexar o que o órgão mandou")' }, { arquivo: ["#passo-3 input[name=evidencia]", "ofício do órgão nº 1234-2026, com a planilha de medição corrigida.pdf"] }] },
  // issue #1084: o Gerar espelho com os valores por local, em tabela (Medicao de projeto e Reajuste, total embaixo)
  { rota: "medicao", id: "medicao-espelho-locais", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED,
    espera: '#passo-3 table.espelho-entradas', simular: comEspelhoPorLocal, passos: passo("Espelhos") },
  // issue #798: a janela "Registrar envio externo" do espelho, e o passo depois do registro (o envio por fora e a data)
  { rota: "medicao", id: "medicao-espelho-fora", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    simular: comEspelhoGerado, passos: [...passo("Espelhos"), { clicar: '#passo-3 button:has-text("Registrar envio externo")' }] },
  { rota: "medicao", id: "medicao-espelho-enviado-fora", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED,
    espera: '#passo-3 .k-selo:has-text("fora do sistema em 21/05/2025")', simular: comEspelhoEnviadoPorFora, passos: passo("Espelhos") },
  // o e-mail ao orgao aberto no passo "Envio da nota", com a escolha das certidoes (issue #956), e a confirmacao do
  // envio com o que falta e o que vai vencido. A nota que espera o "Validar" (#996) segura a medicao no passo Notas, e
  // o Envio da nota nao abre: a tela dela e' a `medicao-nota-divergente`
  { rota: "medicao", id: "medicao-envio-email", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED,
    espera: '#passo-5 [role=group]:has-text("Certidões do envio") input[type=checkbox]',
    simular: comEnvioAberto(false), passos: [...abrirEnvio, ...ABRIR_CERTIDOES] },
  // issue #997: os anexos dentro do e-mail, de nome longo, com e sem o que falta; a diretoria le as mesmas fichas
  { rota: "medicao", id: "medicao-envio-carta-assinada", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED,
    espera: '#passo-5 button[aria-label="Remover Carta.pdf do e-mail"]', passos: abrirEnvio,
    simular: [...comEnvioAberto(false).slice(0, 2), { caminho: /^\/api\/notas\/envio\/\d+$/, corpo: reg => {
      const d = detalheDoEnvio()(reg);
      return { ...d, situacao_protocolo: "assinado", carta: { oficio: "EX", paginas: ["Carta"] },
        previa: { ...d.previa, anexos: [{ origem: "pacote", nome: "Carta.pdf", tamanho: 1024, sha256: "a".repeat(64) }] } };
    } }] },
  { rota: "medicao", id: "medicao-envio-anexos", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: ANEXOS_NO_EMAIL,
    simular: comAnexosLongos(false), passos: abrirEnvio },
  // issue #1094: o envio em consorcio, 20 certidoes de 4 empresas, com e sem a vencida
  { rota: "medicao", id: "medicao-envio-consorcio", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: ANEXOS_NO_EMAIL,
    simular: comConsorcio(true), passos: abrirEnvio },
  { rota: "medicao", id: "medicao-envio-consorcio-em-dia", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: ANEXOS_NO_EMAIL,
    simular: comConsorcio(false), passos: abrirEnvio },
  { rota: "medicao", id: "medicao-envio-consorcio-grade", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED,
    espera: '#passo-5 [role=group]:has-text("Certidões do envio") input[type=checkbox]',
    simular: comConsorcio(true), passos: [...abrirEnvio, ...ABRIR_CERTIDOES] },
  { rota: "medicao", id: "medicao-envio-anexos-completo", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: ANEXOS_NO_EMAIL,
    simular: comAnexosLongos(true), passos: abrirEnvio },
  { rota: "medicao", id: "medicao-envio-confirmar", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: `${JANELA_KIT} [aria-label="Vai vencida"]`,
    simular: comEnvioAberto(false), passos: [...abrirEnvio, { clicar: '#passo-5 button:has-text("Enviar a nota")' }] },
  // cada ato do Envio da nota responde no lugar dele: o processo gravado em edicao, o documento e a regularidade que o
  // servidor recusou, a certidao que nao foi salva (a caixa volta) e o anexo removido, com o Desfazer na mensagem
  { rota: "medicao", id: "medicao-envio-processo", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: "#passo-5 input[name=numero_orgao]",
    passos: [...passo("Envio da nota"), { clicar: '#passo-5 button[aria-label^="Trocar o processo"]' }] },
  { rota: "medicao", id: "medicao-envio-anexo-recusado", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: '#passo-5 .medicao-recolhe .k-anexo-arquivo[data-estado="erro"]',
    simular: [...comEnvioAberto(false), arquivoRecusado(/^\/api\/protocolos\/\d+\/pecas$/)],
    passos: [...abrirEnvio, { clicar: '#passo-5 summary:has-text("Anexar documento ou link do OneDrive")' },
      { arquivo: ["#passo-5 .medicao-recolhe input[type=file]", "Relatório fotográfico de abril de 2025, trecho norte da Rodovia de Exemplo.pdf"] }] },
  { rota: "medicao", id: "medicao-envio-falta-recusada", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: '#conteudo .k-lista__item .k-anexo-arquivo[data-estado="erro"]',
    simular: [...comEnvioAberto(false), arquivoRecusado(/^\/api\/documentos\/regularidades$/)],
    passos: [...abrirEnvio, { arquivo: ['#conteudo input[aria-label^="Anexar Regularidade"]', "Regularidade mensal da Construtora Alfa, competência abril de 2025.pdf"] }] },
  { rota: "medicao", id: "medicao-envio-frc-renumerada", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: '.k-toast:has-text("Antes era o nº 41")',
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoComNotaEmitida },
      { caminho: /^\/api\/notas\/a-enviar$/, corpo: frcPorFora.notas }, { caminho: /^\/api\/notas\/envio\/\d+$/, corpo: frcPorFora.detalhe },
      { metodo: "POST", caminho: /^\/api\/medicoes\/\d+\/notas$/, status: 201, corpo: frcPorFora.anexar }],
    passos: [...abrirEnvio, { arquivo: ['#conteudo input[aria-label="Anexar FRC assinada"]', "FRC assinada.pdf"] }] },
  { rota: "medicao", id: "medicao-envio-certidao-recusada", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: "#passo-5 .medicao-certidoes [role=alert]",
    simular: [...comEnvioAberto(false), { metodo: "POST", caminho: /^\/api\/notas\/envio\/\d+\/certidoes$/, status: 503, corpo: { detail: "O servidor não respondeu a tempo" } }],
    passos: [...abrirEnvio, ...ABRIR_CERTIDOES, { clicar: "#passo-5 .medicao-certidoes input[type=checkbox]" }] },
  { rota: "medicao", id: "medicao-envio-anexo-removido", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: '.k-toast button[aria-label="Desfazer"]',
    simular: [...comAnexosLongos(true), { metodo: "POST", caminho: /^\/api\/protocolos\/\d+\/pecas\/\d+\/remover$/ }],
    passos: [...abrirEnvio, { clicar: '#passo-5 .medicao-anexos button[aria-label^="Remover Diário de obra"]' }] },
  { rota: "medicao", id: "medicao-nota-divergente", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: "#passo-4 table",
    simular: comEnvioAberto(true), passos: passo("Notas") },
  // issue #996: a resposta do faturamento no passo Notas (a nota lida e o PDF nao lido) e as janelas do "Validar":
  // grupo 2 (confirmacao), grupo 3 (nao segue) e a nota a mais (sem nota esperada no espelho)
  { rota: "medicao", id: "medicao-notas-resposta", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED,
    espera: '#passo-4 [aria-label="Resposta do faturamento"]', simular: comNotaDaResposta(1), passos: passo("Notas") },
  // 10/12/2026: passo Notas feito em consorcio e a FRC esperando a nota da consorciada: a area de soltar continua
  { rota: "medicao", id: "medicao-notas-frc-consorciada", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED,
    espera: "#passo-4 .k-soltar", simular: comFrcEsperandoConsorciada, passos: passo("Notas") },
  // o PDF da nota recusado: a ficha dele com o motivo, embaixo da area de soltar
  { rota: "medicao", id: "medicao-notas-recusa", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: '#passo-4 .k-anexo-arquivo[data-estado="erro"]',
    simular: [arquivoRecusado(/^\/api\/medicoes\/\d+\/notas$/), ...comFrcEsperandoConsorciada],
    passos: [...passo("Notas"), { arquivo: ["#passo-4 .k-soltar input[type=file]", "NFS-e 812 - Engenharia Beta - 3ª medição da Rodovia de Exemplo.pdf"] }] },
  { rota: "medicao", id: "medicao-validar-grupo-2", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    simular: comNotaDaResposta(2), passos: VALIDAR },
  { rota: "medicao", id: "medicao-validar-grupo-3", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    simular: comNotaDaResposta(3), passos: VALIDAR },
  { rota: "medicao", id: "medicao-validar-nota-a-mais", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: JANELA_KIT,
    simular: comNotaDaResposta("a_mais"), passos: VALIDAR },
  { rota: "medicao", id: "medicao-envio-fora", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: "dialog[open] .k-aviso",
    simular: [...comEnvioAberto(false), { caminho: PENDENCIAS_FORA, corpo: { itens: [
      { codigo: "regularidade", mensagem: "Regularidade mensal: O DP ainda não enviou o arquivo de 04/2025." }] } }], passos: registrarFora },
  { rota: "medicao", id: "medicao-envio-fora-reajuste", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: 'dialog[open] .k-aviso:has-text("Nenhum apostilamento")',
    simular: [...comOutraNota, { caminho: MEDICOES_DA_OBRA, ajustar: parComNotaEmitida }, { caminho: PENDENCIAS_FORA, corpo: { itens: [
      { codigo: "sem_apostilamento", mensagem: "Nenhum apostilamento cobre 04/2025. A nota de reajuste não pode sair antes dele." }] } }],
    passos: [...registrarFora, { clicar: "dialog[open] fieldset input:checked" }, { clicar: 'dialog[open] label:has-text("Reajuste da")' }] },
  { rota: "medicao", id: "medicao-envio-fora-falha", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: "dialog[open] .k-falha", erro: true,
    simular: [...comEnvioAberto(false), { caminho: PENDENCIAS_FORA, status: 503, corpo: { detail: "O servidor não respondeu a tempo." } }], passos: registrarFora },
  { rota: "medicao", id: "medicao-oficio", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: '#passo-5 button:has-text("Montar o e-mail")',
    simular: comNotaAEnviar("mtpar"), passos: passo("Envio da nota") },
  { rota: "medicao", id: "medicao-recebimento", caminho: MEDICAO, perfis: SO_ADMIN, antes: PASSOS_MED, espera: JANELA_KIT,
    medicaoQue: "receber", passos: maisAcoes("Registrar recebimento") },
  // o passo do boletim da MT-PAR (#753): a pendencia na pagina, o formulario do boletim e o boletim anexado
  { rota: "medicao", id: "medicao-mtpar-sem-boletim", caminho: MEDICAO, perfis: TODOS, espera: PASSOS_MED,
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoDaMtpar() }] },
  { rota: "medicao", id: "medicao-mtpar-boletim", caminho: MEDICAO, perfis: OPERA, antes: PASSOS_MED, espera: "#passo-2 .k-soltar",
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoDaMtpar() }],
    passos: [...passo("Análise do órgão"), { clicar: '#passo-2 button:has-text("Anexar o boletim assinado")' }] },
  { rota: "medicao", id: "medicao-mtpar-anexado", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: '#passo-2 .k-selo:has-text("Anexado")',
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoDaMtpar(true) }], passos: passo("Análise do órgão") },
  // o que o RM deixou de devolver (#755): o titulo e a nota ditos como excluidos no passo Pagamento
  { rota: "medicao", id: "medicao-excluidos-rm", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: "#passo-6 table",
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoComExcluidosNoRm }], passos: passo("Pagamento") },
  { rota: "medicao", id: "medicao-erro", caminho: MEDICAO, perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/contratos\/\d+\/medicoes$/) },
  // a Nova medicao no kit (#925): a escolha da porta (#952), o formulario de cada porta (o envio externo com data, meio e
  // protocolo; o espelho direto) e a janela de confirmacao do Registrar, com os dois arquivos anexados. Os documentos
  // complementares tem rotulo longo e os arquivos, nome longo (#994): a auditoria acusa se a lista sair do cartao ou se o
  // nome na confirmacao perder o comeco
  { rota: "nova-medicao", id: "nova-medicao", caminho: "/obras/:obra/medicoes/nova", perfis: OPERA, espera: ".nm-portas" },
  { rota: "nova-medicao", id: "nova-medicao-protocolar", caminho: "/obras/:obra/medicoes/nova?porta=protocolar", perfis: OPERA, espera: ".nm-docs",
    simular: comRotuloLongo },
  { rota: "nova-medicao", id: "nova-medicao-envio", caminho: "/obras/:obra/medicoes/nova?porta=externo", perfis: OPERA, espera: "#nm-edata",
    simular: comRotuloLongo },
  { rota: "nova-medicao", id: "nova-medicao-espelho", caminho: "/obras/:obra/medicoes/nova?porta=espelho", perfis: OPERA, espera: "#nm-e-numero" },
  { rota: "nova-medicao", id: "nova-medicao-confirmar", caminho: "/obras/:obra/medicoes/nova?porta=protocolar", perfis: SO_ADMIN, antes: ".nm-docs",
    espera: "dialog[open].k-janela", simular: comRotuloLongo, passos: [{ preencher: ["#nm-valor", "600.000,00"] },
      { arquivo: ["#nm-planilha", "CT_000_LT_2026 - 4ª Medição Rodovia Exemplo Obra Própria (07_2026) planilha.pdf"] },
      { arquivo: ['.nm-docs input[type=file][id^="nm-doc-"]', "CT_000_LT_2026 - 4ª Medição Rodovia Exemplo Obra Própria (07_2026) relatório.pdf"] },
      { clicar: 'button:has-text("Registrar e abrir a medição")' }] },
  // o endereco antigo do envio (/notas/envio/:id) abre a pagina da medicao no passo "Envio da nota"; o cadastro de
  // exemplo nao tem protocolo de nota, entao o protocolo e' simulado. Depois, o estado "nao foi possivel abrir"
  { rota: "notas-envio", id: "notas-envio", caminho: `/notas/envio/${PROTOCOLO_ID}`, destino: MEDICAO, perfis: TODOS, espera: ENVIO_MED,
    simular: comEnvioAberto(false) },
  { rota: "notas-envio", id: "notas-envio-erro", caminho: "/notas/envio/1", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: [{ caminho: /^\/api\/notas\/envio\/\d+$/, status: 404, corpo: { detail: "Protocolo não encontrado" } }] },

  // ---- Administracao (prototipo aprovado de 03/12/2026): as seis abas, as janelas de Usuarios, a auditoria vazia, o
  // endereco antigo que leva a' aba de hoje e a falha
  { rota: "admin", id: "admin", caminho: "/admin", perfis: SO_ADMIN, espera: "#conteudo .ad-serv h3" },
  { rota: "admin", id: "admin-conferencia", caminho: "/admin/conferencia", perfis: SO_ADMIN, espera: "#conteudo .ad-inbox h2" },
  { rota: "admin", id: "admin-conferencia-baixadas", caminho: "/admin/conferencia?grupo=baixadas", perfis: SO_ADMIN,
    espera: "#conteudo .ad-inbox table",
    simular: [{ caminho: /^\/api\/admin\/conferencia$/, ajustar: conferenciaComBaixadas }] },
  { rota: "admin", id: "admin-reconciliacao-antiga", caminho: "/admin/reconciliacao", destino: "/admin/conferencia", perfis: SO_ADMIN,
    espera: "#conteudo .ad-inbox h2" },
  { rota: "admin", id: "admin-usuarios", caminho: "/admin/usuarios", perfis: SO_ADMIN, espera: "#conteudo table" },
  { rota: "admin", id: "admin-usuarios-redefinir", caminho: "/admin/usuarios", perfis: SO_ADMIN, antes: "#conteudo table",
    espera: "dialog[open] input[type=password]", passos: [{ clicar: '#conteudo tbody tr:nth-child(2) button[aria-label^="Ações de"]' },
                                          { clicar: '[role=menuitem]:has-text("Redefinir senha")' }] },
  { rota: "admin", id: "admin-usuarios-acessos", caminho: "/admin/usuarios", perfis: SO_ADMIN, antes: "#conteudo table",
    espera: "dialog[open]", passos: [{ clicar: '#conteudo tbody tr:nth-child(1) button[aria-label^="Ações de"]' },
                                     { clicar: '[role=menuitem]:has-text("Últimos acessos")' }] },
  { rota: "admin", id: "admin-auditoria", caminho: "/admin/auditoria", perfis: SO_ADMIN, espera: "#conteudo h2" },
  { rota: "admin", id: "admin-auditoria-vazia", caminho: "/admin/auditoria", perfis: SO_ADMIN, espera: "#conteudo .k-vazio",
    simular: [{ caminho: /^\/api\/admin\/auditoria$/, corpo: { cadeia_integra: true, ha_mais: false, total: 0, acoes: [], pessoas: [],
                                                             tem_sistema: false, eventos: [] } }] },
  { rota: "admin", id: "admin-cadastro", caminho: "/admin/cadastro", perfis: SO_ADMIN, espera: "#conteudo h2" },
  { rota: "admin", id: "admin-envios", caminho: "/admin/envios", perfis: SO_ADMIN, espera: "#conteudo .ad-inbox h2" },
  // a rodada do RM que recusou uma exclusao em massa (#755): atencao no cartao do RM, com o aviso
  { rota: "admin", id: "admin-exclusao-recusada", caminho: "/admin", perfis: SO_ADMIN, espera: "#rm .k-aviso",
    simular: [{ caminho: /^\/api\/admin\/monitoramento$/, ajustar: monitoramentoComExclusaoRecusada }] },
  { rota: "admin", id: "admin-erro", caminho: "/admin", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/admin\/monitoramento$/) },

  // ---- Minha conta no kit (04/12/2026, prototipo conta/final-kit; docs/adr/0029): os dois cartoes; a conta Microsoft
  // conectada e conferida, recusada (Precisa reconectar, com o que nao saiu), nao conectada e aguardando o codigo
  // (simuladas: o servidor de prova nao tem Microsoft 365); a janela da senha; os ultimos acessos
  { rota: "conta", id: "conta", caminho: "/conta", perfis: TODOS, espera: '#conteudo section[aria-labelledby="t-acesso"] .conta-perfil' },
  { rota: "conta", id: "conta-conectada", caminho: "/conta", perfis: OPERA, espera: "#conta-microsoft .k-selo--bom",
    simular: [{ caminho: /^\/api\/correio\/status$/, corpo: CONTA_CONECTADA },
      { metodo: "POST", caminho: /^\/api\/correio\/conferir$/, corpo: { ...CONTA_CONECTADA, conferencia: "ok", conta: "pessoa@exemplo.com.br" } }] },
  // a assinatura removida no primeiro clique, com o Desfazer na mensagem (a imagem que ele devolveria e' simulada)
  { rota: "conta", id: "conta-assinatura-removida", caminho: "/conta", perfis: SO_ADMIN, antes: "#assinatura .k-link--perigo", espera: '.k-toast button[aria-label="Desfazer"]',
    simular: [{ caminho: /^\/api\/correio\/status$/, corpo: CONTA_CONECTADA }, { caminho: /^\/api\/correio\/assinatura$/, corpo: {} },
      { metodo: "POST", caminho: /^\/api\/correio\/conferir$/, corpo: { ...CONTA_CONECTADA, conferencia: "ok", conta: "pessoa@exemplo.com.br" } },
      { metodo: "DELETE", caminho: /^\/api\/correio\/assinatura$/, corpo: { ...CONTA_CONECTADA, assinatura: false } }],
    passos: [{ clicar: "#assinatura .k-link--perigo" }] },
  { rota: "conta", id: "conta-reconectar", caminho: "/conta", perfis: OPERA, espera: "#conta-microsoft .k-selo--ruim",
    simular: [{ caminho: /^\/api\/correio\/status$/, corpo: CONTA_RECUSADA },
      { metodo: "POST", caminho: /^\/api\/correio\/conferir$/, corpo: { ...CONTA_RECUSADA, conferencia: "reconectar", conta: null } }] },
  { rota: "conta", id: "conta-nao-conectada", caminho: "/conta", perfis: OPERA, espera: "#conta-microsoft .k-selo--alerta",
    simular: [{ caminho: /^\/api\/correio\/status$/, corpo: { ...CONTA_CONECTADA, conectado: false, assinatura: false } }] },
  { rota: "conta", id: "conta-codigo", caminho: "/conta", perfis: OPERA, espera: '#conta-microsoft [aria-label="Conectar por código"]',
    simular: [{ caminho: /^\/api\/correio\/status$/, corpo: { ...CONTA_CONECTADA, conectado: false,
      login: { estado: "aguardando", user_code: "ABCD-1234", verification_uri: "https://microsoft.com/devicelogin" } } }] },
  { rota: "conta", id: "conta-senha", caminho: "/conta", perfis: TODOS, antes: "#btn-trocar-senha", espera: "dialog.k-janela[open] #form-senha",
    passos: [{ clicar: "#btn-trocar-senha" }] },
  { rota: "conta", id: "conta-acessos", caminho: "/conta", perfis: TODOS, antes: "#btn-acessos", espera: "#corpo-acessos:not([hidden]) :is(table, .k-vazio)",
    passos: [{ clicar: "#btn-acessos" }] },

  // ---- Menu em areas, caminho no alto e as rotas das paginas novas (#814)
  // Financeiro (docs/adr/0023), aba Em aberto, do prototipo aprovado: a do cadastro de exemplo; com notas (o simulado
  // `aReceberComNotas`, ver simulados.mjs); filtrada por contratante (com o par sugerido no À parte), o contratante so'
  // com o que fica a' parte, o contratante sem nada em aberto, o filtro por obra (o servidor de verdade), vindo do
  // Fechamento, mais de sete contratantes (o seletor), a pagina vazia, so' o À parte, a trava, as baixas do RM atrasadas
  // e a falha
  { rota: "financeiro", id: "em-aberto", caminho: "/financeiro", perfis: TODOS, espera: "#fin-painel #fin-t-notas" },
  { rota: "financeiro", id: "em-aberto-notas", caminho: "/financeiro", perfis: TODOS, espera: "#fin-painel tr.fin-linha", simular: COM_EM_ABERTO() },
  { rota: "financeiro", id: "em-aberto-sinfra", caminho: "/financeiro?contratante=sinfra", perfis: TODOS, espera: "#fin-painel #fin-t-parte",
    simular: COM_EM_ABERTO() },
  { rota: "financeiro", id: "em-aberto-a-parte", caminho: "/financeiro?contratante=pref-vg", perfis: ["diretoria"], espera: "#fin-painel #fin-t-parte",
    simular: COM_EM_ABERTO() },
  { rota: "financeiro", id: "em-aberto-desconhecido", caminho: "/financeiro?contratante=ses-mt", perfis: ["diretoria"], espera: "#fin-painel .k-vazio",
    simular: COM_EM_ABERTO() },
  { rota: "financeiro", id: "em-aberto-obra", caminho: "/financeiro?obra=:obra", perfis: TODOS, espera: "#fin-painel .k-filtros__resumo" },
  { rota: "financeiro", id: "em-aberto-vindo-fechamento", caminho: "/financeiro?vindo=2025", perfis: ["diretoria"], espera: "#fin-painel .fin-vindo",
    simular: COM_EM_ABERTO() },
  { rota: "financeiro", id: "em-aberto-muitos-contratantes", caminho: "/financeiro", perfis: ["diretoria"], espera: "#fin-painel .k-seletor",
    simular: COM_EM_ABERTO({ muitos: true }) },
  { rota: "financeiro", id: "em-aberto-vazio", caminho: "/financeiro", perfis: ["diretoria"], espera: "#fin-painel .k-vazio",
    simular: COM_EM_ABERTO({ vazio: true }) },
  { rota: "financeiro", id: "em-aberto-so-a-parte", caminho: "/financeiro", perfis: ["diretoria"], espera: "#fin-painel #fin-t-parte",
    simular: COM_EM_ABERTO({ soAParte: true }) },
  { rota: "financeiro", id: "em-aberto-trava", caminho: "/financeiro", perfis: ["diretoria"], espera: "#fin-painel .k-aviso--alerta",
    simular: COM_EM_ABERTO({ trava: true }) },
  { rota: "financeiro", id: "em-aberto-rm-atrasado", caminho: "/financeiro", perfis: ["diretoria"], espera: ".k-parada--alerta",
    simular: COM_EM_ABERTO({ rmAtrasado: true }) },
  { rota: "financeiro", id: "em-aberto-erro", caminho: "/financeiro", perfis: SO_ADMIN, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/a-receber$/) },
  { rota: "financeiro", id: "em-aberto-endereco-de-antes", caminho: "/a-receber?contratante=sinfra", destino: "/financeiro", perfis: ["diretoria"],
    espera: "#fin-painel #fin-t-notas" },
  { rota: "financeiro", id: "em-aberto-do-contratante", caminho: "/obras/contratante/sinfra/a-receber", destino: "/financeiro", perfis: ["diretoria"],
    espera: "#fin-painel #fin-t-notas" },
  // os enderecos de antes de Documentos: a aba na busca e "/documentos/certidoes" abrem a pagina do assunto
  { rota: "documentos", id: "documentos-endereco-de-antes", caminho: "/documentos?aba=garantias", destino: "/documentos/garantias",
    perfis: SO_ADMIN, espera: DOC_GARANTIAS },
  { rota: "documentos", id: "documentos-certidoes-por-extenso", caminho: "/documentos/certidoes", destino: "/documentos", perfis: SO_ADMIN,
    espera: DOC_CERTIDOES },
  // a aba de antes do contratante (Avisos, Medicoes, SIGA) abre a lista de Obras no chip dele
  { rota: "contratante", id: "contratante-aba", caminho: "/obras/contratante/sinfra/medicoes", destino: "/obras",
    perfis: ["diretoria"], espera: ".ob-lista" },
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
  { rota: "medicao", id: "caminho-longo", caminho: MEDICAO, perfis: TODOS, antes: PASSOS_MED, espera: ".k-caminho__lista li:nth-child(3)",
    simular: [{ caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: cabecalhoDeNomeLongo }] },
  { rota: "obra", id: "caminho-longo-obra", caminho: "/obras/:obra/prazos", perfis: ["diretoria"], antes: OBRA_GRADE,
    espera: ".k-caminho__lista li:nth-child(2)", simular: [{ caminho: /^\/api\/contratos\/\d+\/cabecalho$/, ajustar: cabecalhoDeNomeLongo }] },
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
  // a Administracao recusada nas abas Envios e Conferencia: a segunda linha diz onde ver aquilo (docs/adr/0026)
  { rota: "inicio", id: "sem-permissao-envios", caminho: "/admin/envios", destino: "/inicio", perfis: ["engenharia", "diretoria"],
    espera: "#conteudo > .k-aviso--info:not([role=status]) a" },
  { rota: "inicio", id: "sem-permissao-conferencia", caminho: "/admin/conferencia", destino: "/inicio", perfis: ["engenharia", "diretoria"],
    espera: "#conteudo > .k-aviso--info:not([role=status]) a" },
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
  { rota: "medicao", id: "medicao-841-protocolo-novo", caminho: MEDICAO, perfis: TODOS, espera: PASSOS_MED,
    simular: [{ caminho: MEDICOES_DA_OBRA, ajustar: medicaoComProtocoloNovo }] },

  // ---- Licitacoes no kit (prototipo aprovado de 03/12/2026, docs/adr/0030): uma pagina, quatro abas (Triagem,
  // Favoritas, Todas, Resultados), de quem tem `ver_licitacoes` (so' o administrador, decisao do dono de 24/11/2026).
  // Com o servidor de verdade o banco da prova nunca recebeu leitura do radar: as quatro abas abrem com o aviso "fica
  // disponível após a primeira leitura". Simulados (simulados.mjs): com dados antes e depois do corte, vazia, com a
  // leitura atrasada e com a falha de leitura; o Descartar com o "Outro…", a janela do comando (antes e depois de
  // copiar), o menu da etapa, as Encerradas abertas, o quadro e o calendario. O endereco antigo das Fontes leva ao
  // Monitoramento. A engenharia e a diretoria nao tem a area: o endereco aberto a' mao cai na entrada do perfil.
  { rota: "licitacoes", id: "licitacoes", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lc-pagina > .k-aviso--info[role=status]" },
  { rota: "licitacoes", id: "licitacoes-dados", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: "#lc-recomendadas tbody tr",
    simular: [...comTriagem(), ...comFontes()] },
  { rota: "licitacoes", id: "licitacoes-decidir", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: "#lc-recomendadas .k-tabela__acoes .k-botao--cheio",
    simular: [...comTriagem({ decide: true }), ...comFontes({ decide: true })] },
  { rota: "licitacoes", id: "licitacoes-vazia", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lc-pagina .k-vazio",
    simular: [...comTriagem({ vazia: true }), ...comFontes({ vazia: true })] },
  { rota: "licitacoes", id: "licitacoes-atrasada", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: ".lc-pagina .k-aviso--alerta",
    simular: [...comTriagem({ atrasada: true }), ...comFontes({ atrasada: true })] },
  { rota: "licitacoes", id: "licitacoes-erro", caminho: "/licitacoes", perfis: VE_LICITACOES, espera: "#conteudo [role=alert]", erro: true,
    simular: falha(/^\/api\/licitacoes\/triagem$/) },
  { rota: "licitacoes", id: "licitacoes-descartar", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: "#lc-recomendadas .k-tabela__acoes",
    espera: ".lc-solta:not([hidden]) [role=menuitem]", simular: [...comTriagem({ decide: true }), ...comFontes({ decide: true })],
    passos: [{ clicar: '#lc-recomendadas button[aria-haspopup=menu] >> nth=0' }] },
  { rota: "licitacoes", id: "licitacoes-descartar-outro", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: "#lc-recomendadas .k-tabela__acoes",
    espera: ".lc-solta[role=dialog] .lc-outro input", simular: [...comTriagem({ decide: true }), ...comFontes({ decide: true })],
    passos: [{ clicar: '#lc-recomendadas button[aria-haspopup=menu] >> nth=0' }, { clicar: '.lc-solta:not([hidden]) [role=menuitem]:has-text("Outro")' }] },
  { rota: "licitacoes", id: "licitacoes-analisar", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: "#lc-recomendadas .k-tabela__acoes",
    espera: "dialog[open] .lc-comando", simular: [...comTriagem({ decide: true }), ...comFontes({ decide: true }), comComando()],
    passos: [{ clicar: '#lc-recomendadas button:has-text("Analisar o edital") >> nth=0' }] },
  { rota: "licitacoes", id: "licitacoes-analisar-sem-link", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: "#lc-recomendadas .k-tabela__acoes",
    espera: "dialog[open] .k-aviso--alerta", simular: [...comTriagem({ decide: true }), ...comFontes({ decide: true }), comComando({ semLink: true })],
    passos: [{ clicar: '#lc-recomendadas button:has-text("Analisar o edital") >> nth=0' }] },
  // o Copiar da janela, como na producao (http): grava a analise e diz se copiou do campo de dentro da janela
  { rota: "licitacoes", id: "licitacoes-analisar-copiado", caminho: "/licitacoes", perfis: VE_LICITACOES, antes: "#lc-recomendadas .k-tabela__acoes",
    espera: 'dialog[open] .k-aviso--bom', simular: [...comTriagem({ decide: true }), ...comFontes({ decide: true }), comComando(), comAnalise()],
    emHttp: true, passos: [{ clicar: '#lc-recomendadas button:has-text("Analisar o edital") >> nth=0' }, { clicar: 'dialog[open] button:has-text("Copiar e pôr em análise")' }] },
  { rota: "licitacoes", id: "licitacoes-sem-permissao", caminho: "/licitacoes", destino: "/inicio", perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lc-pagina > .k-aviso--info[role=status]" },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-dados", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: "section[aria-label='Lista das favoritas'] tbody tr", simular: comFavoritas() },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-etapa", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    antes: "section[aria-label='Lista das favoritas'] button[aria-haspopup=menu]", espera: ".lc-solta:not([hidden]) [role=menuitemradio]",
    simular: comFavoritas({ decide: true }), passos: [{ clicar: "section[aria-label='Lista das favoritas'] button[aria-haspopup=menu] >> nth=0" }] },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-encerradas", caminho: "/licitacoes/favoritas?encerradas=1", perfis: VE_LICITACOES,
    espera: "table[aria-label='Favoritas encerradas'] tbody tr", simular: comFavoritas() },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-vazia", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lc-pagina .k-vazio", simular: comFavoritas({ vazia: true }) },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-atrasada", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: ".lc-pagina .k-aviso--alerta", simular: comFavoritas({ atrasada: true }) },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-erro", caminho: "/licitacoes/favoritas", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/favoritas$/) },
  { rota: "licitacoes-favoritas", id: "licitacoes-favoritas-sem-permissao", caminho: "/licitacoes/favoritas", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  { rota: "licitacoes-favoritas", id: "licitacoes-quadro-dados", caminho: "/licitacoes/favoritas/quadro", perfis: VE_LICITACOES,
    espera: ".k-quadro__coluna", simular: comFavoritas() },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario-dados", caminho: "/licitacoes/favoritas/calendario", perfis: VE_LICITACOES,
    espera: ".k-calendario", simular: comCalendario() },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario-vazio", caminho: "/licitacoes/favoritas/calendario", perfis: VE_LICITACOES,
    espera: "section[aria-label='Calendário dos prazos'] .k-vazio", simular: comCalendario({ vazio: true }) },
  { rota: "licitacoes-favoritas", id: "licitacoes-calendario-erro", caminho: "/licitacoes/favoritas/calendario", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/calendario$/) },
  { rota: "licitacoes-todas", id: "licitacoes-todas", caminho: "/licitacoes/todas", perfis: VE_LICITACOES, espera: ".lc-pagina > .k-aviso--info[role=status]" },
  { rota: "licitacoes-todas", id: "licitacoes-todas-dados", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: "section[aria-labelledby=lc-t-todas] tbody tr", simular: comTodas() },
  { rota: "licitacoes-todas", id: "licitacoes-todas-decidir", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: "section[aria-labelledby=lc-t-todas] .k-tabela__acoes .k-botao", simular: comTodas({ decide: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-filtrada", caminho: "/licitacoes/todas?tipo=Edifica%C3%A7%C3%A3o", perfis: VE_LICITACOES,
    espera: "section[aria-labelledby=lc-t-todas] .k-filtros__fichas", simular: comTodas({ filtrado: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-nada", caminho: "/licitacoes/todas?tipo=Ferrovia", perfis: VE_LICITACOES,
    espera: "section[aria-labelledby=lc-t-todas] .k-vazio", simular: comTodas({ nada: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-atrasada", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: ".lc-pagina .k-aviso--alerta", simular: comTodas({ vazia: true, atrasada: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-erro", caminho: "/licitacoes/todas", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/todas$/) },
  { rota: "licitacoes-todas", id: "licitacoes-grande-vulto", caminho: "/licitacoes/grande-vulto", perfis: VE_LICITACOES,
    espera: "section[aria-labelledby=lc-t-todas] tbody tr", simular: comTodas({ vista: "grande-vulto" }) },
  { rota: "licitacoes-todas", id: "licitacoes-grande-vulto-vazia", caminho: "/licitacoes/grande-vulto", perfis: VE_LICITACOES,
    espera: "section[aria-labelledby=lc-t-todas] .k-vazio", simular: comTodas({ vista: "grande-vulto", vazia: true }) },
  { rota: "licitacoes-todas", id: "licitacoes-todas-sem-permissao", caminho: "/licitacoes/todas", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: ".lc-pagina > .k-aviso--info[role=status]" },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-dados", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: "section[aria-label='Funil das licitações']", simular: comResultados() },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-vazio", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: ".lc-pagina .k-vazio", simular: comResultados({ vazio: true }) },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-atrasada", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: ".lc-pagina .k-aviso--alerta", simular: comResultados({ atrasada: true }) },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-erro", caminho: "/licitacoes/resultados", perfis: VE_LICITACOES,
    espera: "#conteudo [role=alert]", erro: true, simular: falha(/^\/api\/licitacoes\/resultados$/) },
  { rota: "licitacoes-resultados", id: "licitacoes-resultados-sem-permissao", caminho: "/licitacoes/resultados", destino: "/inicio",
    perfis: SEM_LICITACOES, espera: ".ta-inicio" },
  // o endereco antigo das Fontes: o radar mora no Monitoramento, com uma fonte com problema
  { rota: "licitacoes-fontes", id: "licitacoes-fontes", caminho: "/licitacoes/fontes", destino: "/admin", perfis: VE_LICITACOES, espera: "#radar .k-lista",
    simular: [{ caminho: /^\/api\/admin\/monitoramento$/, ajustar: monitoramentoComRadarComProblema }] },
  { rota: "admin", id: "admin-radar", caminho: "/admin", perfis: SO_ADMIN, espera: "#radar .k-lista",
    simular: [{ caminho: /^\/api\/admin\/monitoramento$/, ajustar: monitoramentoComRadarComProblema }] },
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

// ---- Criterio de encerramento do SIGA (#841): o quadro, os encerrados, o historico e a medicao (ver simulados.mjs)
import { medicaoComProtocoloNovo, SIGA_ENCERRAMENTO } from "./simulados.mjs";

// ---- A pagina do processo do SIGA (04/12/2026): o processo simulado em cada estado (ver simulados.mjs)
import { detalheComRevisaoPorEnviar, MEDICOES_DA_OBRA_NO_SIGA, processoDoSiga, processoParaBoletim } from "./simulados.mjs";
function paginaDoProcesso() {
  const PROCESSO = /^\/api\/siga\/processos\/\d+$/;
  const daObra = { caminho: /^\/api\/siga\/obras\/\d+\/medicoes$/, corpo: MEDICOES_DA_OBRA_NO_SIGA };
  const com = (id, opcoes) => [{ caminho: PROCESSO, corpo: processoDoSiga(id, opcoes) }, daObra];
  // a diretoria so' le: o servidor responde pode_atualizar falso para ela (sem Solicitar leitura)
  const daDiretoria = (id, opcoes = {}) => com(id, { ...opcoes, painel: { ...SIGA_ENCERRAMENTO, pode_atualizar: false } });
  const FAIXA = ".processo-faixa .k-titulo-bloco, .processo-faixa .k-selo";
  const registrar = 'a:has-text("Registrar boletim desta medição")';
  const boletim = [{ caminho: PROCESSO, corpo: processoParaBoletim }, daObra, { caminho: MEDICOES_DA_OBRA, ajustar: medicaoComPlanilhaEnviada }];
  const peloProcesso = { rota: "siga-processo", caminho: "/siga/processos/1", perfis: SO_ADMIN, antes: registrar,
    passos: [{ clicar: registrar }], destino: MEDICAO };
  const [principal] = processoDoSiga(1).processo.medicoes;
  const par = { extra: { protocolo_id: null, medicao_ids: [principal.id, 33], medicao_ids_sem_protocolo: [principal.id, 33],
    medicoes: [principal, { ...principal, id: 33, titulo: "Reajuste da " + principal.titulo }] } };
  const parado = { medicao: { estado: "boletim_recebido", passo: 3, passo_nome: "Espelho", com_quem: "lotufo", acao: "gerar_espelho" } };
  const arquivado = { extra: { encerrado: "arquivado", situacao_tempo: null, protocolo_novo_pendente: true,
    movimentacoes: [{ data: "2026-10-28T10:00:00-04:00", evento: "Arquivamento | processo arquivado por conclusão", tipo: "outras",
      cad_lotacao: "CCONT/ORGAO", cad_pessoa: "Beltrano", at_lotacao: "", at_pessoa: "" }] },
    medicao: { estado: "planilha_enviada", passo: 2, passo_nome: "Análise do órgão" } };
  return [
    { rota: "siga-processo", id: "siga-processo", caminho: "/siga/processos/1", perfis: OPERA, espera: FAIXA, simular: com(1) },
    { rota: "siga-processo", id: "siga-processo-boletim", caminho: "/siga/processos/1", perfis: SO_ADMIN, espera: registrar, simular: boletim },
    { ...peloProcesso, id: "siga-boletim-formulario", espera: "#form-boletim:focus-within",
      simular: [...boletim, { caminho: /^\/api\/medicoes\/\d+$/, ajustar: detalheComVersaoRecebida }] },
    { ...peloProcesso, id: "siga-boletim-revisao", espera: 'dialog[open] button:has-text("Ir à Planilha e carta")',
      simular: [...boletim, { caminho: /^\/api\/medicoes\/\d+$/, ajustar: detalheComRevisaoPorEnviar },
        { caminho: /^\/api\/medicoes\/\d+\/planilhas\/comparacao$/, corpo: comparacaoDaVersaoRecebida }] },
    { rota: "siga-processo", id: "siga-processo-par", caminho: "/siga/processos/1", perfis: SO_ADMIN, espera: FAIXA, simular: com(1, par) },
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
  comandoDaAnalise, licitacaoAnalisada, licitacoesCalendario, licitacoesFavoritas, licitacoesFontes, licitacoesResultados, licitacoesTodas, licitacoesTriagem,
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
// a janela do comando: abrir so' le (GET .../analise/comando); "Copiar e pôr em análise" grava (POST .../analise)
function comComando(opcoes) {
  return { caminho: /^\/api\/licitacoes\/\d+\/analise\/comando$/, corpo: comandoDaAnalise(opcoes) };
}
function comAnalise(opcoes) {
  return { caminho: /^\/api\/licitacoes\/\d+\/analise$/, metodo: "POST", corpo: licitacaoAnalisada(opcoes) };
}
