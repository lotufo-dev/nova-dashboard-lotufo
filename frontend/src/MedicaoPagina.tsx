import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useDirecao, useMarcaDeslizante, useSaidaDoPasso } from "./movimentoQueOrienta";
import type { Aviso as AvisoDoServidor } from "./Alertas";
import { api, ApiErro, comPontoFinal, mensagemDeErro } from "./api";
import { RecusaDoDesfazer, useAoDesfazerDeFora, type TentarDesfazer } from "./desfazerRegistro";
import { semRSOrfao } from "./avisos";
import { baseDosValores, brl } from "./formato";
import { type Referencia } from "./Espelho";
import { PassoEspelhos } from "./PassoEspelhos";
import { PassoNotas } from "./PassoNotas";
import { PassoPlanilha } from "./PassoPlanilha";
import { type DetalhePlanilha, revisaoPendente, rotuloVersao } from "./PlanilhaCarta";
import { useEnvios } from "./EtapaEnvio";
import { abrirLeituraJunta, ESPERA_MAXIMA_MS } from "./leituraJunta";
import EnvioNotaTa from "./EnvioNotaTa";
import { EnvioFeito, processoDoEnvio } from "./PassoEnvio";
import RegistrarFora from "./RegistrarFora";
import { PASSOS, passoDe as passoDoEstado, passoInicial, passosDa, situacaoDoPasso } from "./Passos";
import PassoAnalise, { processoDa, RespostasPorEmail } from "./PassoAnalise";
import PassoPagamento from "./PassoPagamento";
import { JanelaAceiteDiferenca, JanelaBoletim, PassoBoletim, percentual, precisaAceite, SemBoletimPorDesconto } from "./Boletim";
import { JanelaAncoras, JanelaCancelarOuDesistir, JanelaCorrigirValor, JanelaDesmarcarFinal, JanelaFinal,
         JanelaLiberarEnvio, JanelaReajusteAtrasado, JanelaRecebimento, JanelaSemAOutra } from "./MedicaoJanelas";
import { itensMaisAcoes } from "./medicaoMaisAcoes";
import type { Usuario } from "./Login";
import { aprovadoDe, descontaNaNota, DA_PLANILHA, diferencaDoAprovado, eventosDaMedicao, EXCECOES, FINAIS, metadeQueEspera, PROXIMOS, rotuloDoBloco, tituloMedicao,
         type EspelhoResumo, type Evento, type MedicaoBase, type ParDaMedicao } from "./medicao";
import type { Agir } from "./MedicaoAtos";
import { recusaNaTela } from "./naVista";
import { ROTULO_ESTADO, type Medicao } from "./Medicoes";
import { useProtocolos } from "./Protocolo";
import type { ComQuem } from "./filaMedicoes";
import { diasUteis, type ListaMedicoes } from "./listaMedicoes";
import { fraseDoTempo } from "./parada";
import type { PainelSiga, ProcessoSiga } from "./siga";
import { confirmarSaida, esquecerRascunho, rascunhoDaNota } from "./rascunho";
import { EVENTO_RESPOSTAS_LIDAS } from "./respostasOrgao";
import { type Origem, type Rota, substituir, useRota } from "./rota";
import { Link } from "./Link";
import { fmtCompetencia, fmtData, fmtDataPura, fmtHora, fmtMesExtenso } from "./tempo";
import { useNomesDoCaminho } from "./nomesDoCaminho";
import { useMensagem, useRetirarMensagem } from "./mensagemFlutuante";
import { quandoSossegar } from "./velocidade";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { Aviso, Dica, Esqueleto, Falha, Janela, MaisAcoes, Selo } from "./pecasKit";
import { Bloco, Botao, Nota, Pares } from "./medicaoKit";

// Pagina da medicao (issue #508; refeita no kit pelo prototipo aprovado pelo dono em 03/12/2026,
// prototipos/medicao/final-kit): "Nª medição e reajuste" numa pagina so', com o cabecalho (caminho e titulo), a faixa da
// situacao (o passo, com quem esta' e ha' quanto tempo, Solicitado e Aprovado, a fila de origem e Mais acoes), os avisos,
// as abas dos passos -- Planilha e carta, Analise do orgao, Espelhos, Notas, Envio da nota e Pagamento; a MT-PAR comeca
// em Analise do orgao, que nela e' o passo do boletim (#753) -- com o painel do passo aberto, e a coluna ao lado com o
// Resumo e a Linha do tempo (no Envio da nota da vez, os anexos do e-mail no lugar do Resumo). Cada acao se faz num lugar
// so', no passo onde acontece; as listas de Medicoes, o Inicio e a obra so' levam ate' aqui (#passo-N abre o passo;
// #boletim abre a Analise com o formulario do boletim; as ancoras antigas #etapa-N continuam valendo).

type Cabecalho = { obra: string; obra_numero?: string | null; orgao: string; instrumento: string; percentual_lotufo_bp: number;
  // #805: a sigla do contratante e a chave da pagina dele, para o caminho do topo
  contratante?: string | null; contratante_chave?: string | null };
// #925: com quem esta' e o tempo parado, da mesma leitura da lista de Medicoes (so' na leitura de uma obra)
type LinhaAndamento = { id: number; obra?: string; proximo_passo: string; desde: string; com_quem?: ComQuem; acao?: string | null; nota_a_validar?: boolean; passo?: { numero: number };
  parada?: { dias_uteis: number | null; desde?: string | null; hoje: boolean } | null };
type Painel = "protocolado" | "atestado" | "recebimento" | "cancelada" | "desistida" | "final" | "desfinal" | "boletim"
  | "diferenca" | "sozinha" | "liberar" | "ancoras" | "reajuste" | "reenvio" | null;
// a posicao da medicao na fila de Medicoes (a mesma ordem da lista: grupos por quem age, linhas na ordem do servidor)
type Vizinha = { rota: Rota; nome: string };
type Fila = { posicao: number; total: number; anterior: Vizinha | null; proxima: Vizinha | null };
type LinhaFila = ListaMedicoes["grupos"][number]["linhas"][number];

// Ancoras antigas (#notas, #espelho, #protocolo e as #etapa-N do trilho de cinco setas, que ficaram em endereco
// guardado; desde a #653 nenhum link da dashboard usa as #etapa-N) abrem o passo onde a coisa mora hoje.
// "respostas" (#957): as respostas do orgao por e-mail, com o pedido a atender, ficam no passo 2; sem ele (SES, prefeituras) ou
// com ele fechado (a revisao por enviar), o alvo nao abre e a pagina fica no passo da vez, que as mostra (`passoDasRespostas`)
const SECAO_PASSO: Record<string, number> = { espelho: 3, notas: 4, protocolo: 5, "planilha-carta": 1, boletim: 2, respostas: 2,
  "etapa-1": 3, "etapa-2": 3, "etapa-3": 4, "etapa-4": 5, "etapa-5": 6 };

/** O que a chegada de uma resposta por e-mail muda na medicao, nos avisos do alto. */
const DAS_RESPOSTAS = ["orgao_respondeu_em", "terceiro_escreveu", "siga_outro_link", "nota_devolvida", "planilha_devolvida"] as const;

// #712 (docs/adr/0008): a pendencia sem data da medicao que nenhum passo desta pagina mostra sozinho. Vem da fila de
// avisos do servidor (a mesma da lateral da obra), que a agenda nao mostra por nao ter data. A nota maior que a
// medicao tambem aparece no passo Envio da nota (antes do protocolo): la' o aviso daqui nao se repete.
const SEM_DATA_DA_MEDICAO = ["nota_cancelada_rm", "nota_acima_da_medicao", "notas_pagas_nao_cobrem",
  "pagamento_antes_da_nota", "nota_fora_da_medicao", "recebida_notas_nao_cobrem", "medicao_fora_de_ordem"];
const ROTULO_PENDENCIA: Record<string, string> = { nota_cancelada_rm: "nota excluída no RM", nota_acima_da_medicao: "nota acima da medição",
  notas_pagas_nao_cobrem: "notas pagas que não cobrem a medição", recebida_notas_nao_cobrem: "notas que não cobrem a medição recebida",
  pagamento_antes_da_nota: "data de pagamento a conferir", nota_fora_da_medicao: "nota no RM fora desta medição", medicao_fora_de_ordem: "período fora de ordem" };

// o selo da faixa: a mesma leitura da lista de Medicoes (sem cor ate' 9 dias uteis, ambar de 10 a 19, vermelho de 20 em
// diante); os limites vem do servidor junto com a lista, e estes valem enquanto ela nao chega
const AGUARDANDO: Record<ComQuem, string> = { lotufo: "a Lotufo", faturamento: "o faturamento", orgao: "o órgão" };
const LIMITES_PADRAO = { dias_alerta: 10, dias_ruim: 20 };
// de onde o selo conta: o marco que pos a medicao com quem esta' (prototipo, app.js DESDE)
// os estados da metade que ainda espera a nota (o espelho saiu e a nota nao chegou)
const ESPERA_NOTA = ["espelho_gerado", "espelho_enviado"];

function desdeDoSelo(quem: ComQuem, passo: number, estado: string, notaAValidar = false): string {
  if (quem === "orgao" && passo === 6) return estado === "nota_emitida" ? "a emissão da nota" : "o envio da nota ao órgão";
  if (quem === "orgao" || estado === "planilha_enviada" && passo === 2) return "o envio da planilha ao órgão";
  if (quem === "faturamento") return "o envio do espelho ao faturamento";
  // a vez que voltou a' Lotufo (`medicoes.voltas_de_passo`): a revisao por enviar e a nota que espera o "Validar"
  if (passo === 1 && estado === "planilha_enviada") return "o registro da revisão";
  if (notaAValidar) return "a chegada da nota";
  if (estado === "planilha_gerada") return "o registro da planilha";
  // #1079: no passo Espelhos, o marco e' o do estado: com o espelho ja' feito (pelo sistema, "sem boletim" ou por fora),
  // ele, e nao o boletim que pode nem existir
  if (estado === "espelho_gerado") return "o espelho gerado";
  if (estado === "espelho_enviado") return "o espelho enviado ao faturamento";
  return ({ 3: "o registro do boletim", 5: "a última nota" } as Record<number, string>)[passo]
    ?? "o último passo feito";
}
const minuscula = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
const maiuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const dia = (iso: string | null | undefined) => (!iso ? null : /^\d{4}-\d{2}-\d{2}$/.test(iso) ? fmtDataPura(iso) : fmtData(iso));
// a releitura que falhou: depois de um ato gravado, ou sem que a pessoa tenha gravado nada
const NAO_RECARREGOU = {
  gravado: { titulo: "Salvo, mas a página não foi recarregada.", texto: "Recarregue para ver o resultado." },
  semGravar: { titulo: "A página não foi recarregada.", texto: "Recarregue para ver a situação atual." },
};
const competenciaPorExtenso = (c: string) => `${fmtMesExtenso(c)} de ${c.slice(0, 4)}`;

// o icone de cada evento da Linha do tempo, pelo que o evento diz
const ICONE_DO_EVENTO: [RegExp, NomeIconeKit][] = [
  [/recebida|pagamento/i, "dinheiro"], [/enviad|envio|protocol/i, "enviar"], [/espelho/i, "espelho"], [/nota/i, "nota"],
  [/planilha/i, "planilha"], [/boletim|atestad|aprovad/i, "documento"], [/SIGA|processo/i, "arquivo"],
];

// `origem` fica na assinatura (o App passa a de todas as paginas); o caminho no alto leva de volta.
export default function MedicaoPagina({ contratoId, medicaoId, usuario }:
    { contratoId: number; medicaoId: number; usuario: Usuario; origem: Origem | null }) {
  const podeEditar = usuario.perfil === "engenharia" || usuario.perfil === "admin";
  const admin = usuario.perfil === "admin";
  const mostrar = useMensagem(), retirar = useRetirarMensagem();
  const { secao } = useRota();
  const [cab, setCab] = useState<Cabecalho | null>(null);
  // #1079: a leitura do cabecalho que falhou (duas vezes): o caminho diz "a obra", sem o esqueleto eterno
  const [cabFalhou, setCabFalhou] = useState(false);
  const [medicoes, setMedicoes] = useState<Medicao[] | null>(null);
  const [andamento, setAndamento] = useState<LinhaAndamento[]>([]);
  const [espelhos, setEspelhos] = useState<EspelhoResumo[]>([]);
  // issue #289: a planilha/carta e' o 1o passo so' na obra que gera a medicao pelo espelho (regra ativa)
  const [regraAtiva, setRegraAtiva] = useState(false);
  // revisao da planilha/carta registrada e nao enviada: o espelho espera o envio dela (PR #382, issue #384); a
  // conferencia vale so' para a medicao e o estado em que foi feita
  const [tentativa, setTentativa] = useState(0);
  const [revisaoDe, setRevisaoDe] = useState<{ chave: string; valor: "pendente" | "livre" | "falhou" } | null>(null);
  // #460 (gate Sol, PR #528): a planilha/carta so' gerada com o envio saindo pelo sistema (ou preso) nao mostra o espelho
  const [reservaDe, setReservaDe] = useState<{ chave: string; reservado: boolean } | null>(null);
  // issue #188: a execucao e o reajuste da mesma competencia (as notas dos dois, a espera e a liberacao)
  const [par, setPar] = useState<ParDaMedicao | null>(null);
  const [erro, setErro] = useState("");
  const [tentarDesfazer, setTentarDesfazer] = useState<TentarDesfazer | null>(null);       // o Desfazer sem resposta do servidor
  const naTela = useRef(false);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);
  // quantos registros desta medicao foram desfeitos de fora do passo aberto: ele le de novo
  const [desfeitos, setDesfeitos] = useState(0);
  /** O recado do Desfazer com o passo que o ofereceu ja' fechado. Vazio, deu certo: quem voltou a' aba dele ve o passo ler
   *  de novo. `false`: a pagina tambem saiu da tela. */
  const recadoDoDesfazer = (frase: string, tentar?: TentarDesfazer) => {
    if (naTela.current) { setErro(frase); setTentarDesfazer(tentar ?? null); if (!frase) setDesfeitos(n => n + 1); }
    return naTela.current;
  };
  // a pagina nao releu: o aviso no alto pede para recarregar, e so' diz "Salvo" se algo foi gravado
  const [naoRecarregou, setNaoRecarregou] = useState<keyof typeof NAO_RECARREGOU | null>(null);
  // `gravando`: o ato esta' indo ao servidor; `relendo`: foi aceito, e a pagina ainda mostra o de antes. Ate' a releitura
  // acabar, os botoes que gravam ficam desligados (`salvando`)
  const [gravando, setGravando] = useState(false);
  const [relendo, setRelendo] = useState(false);
  const salvando = gravando || relendo;
  // so' ate' o estado novo chegar (a primeira parte da releitura): os valores do alto ficam marcados como os de antes, e o
  // passo aberto fica desligado depois do ato de uma janela, que ate' ali cobria a pagina. O ato do proprio passo nao o
  // desliga: a nota seguinte ja' pode ser anexada
  const [valorDeAntes, setValorDeAntes] = useState(false);
  const passoDesligado = relendo && valorDeAntes;
  const [painelPedido, setPainel] = useState<Painel>(null);
  const [alvoRecebimento, setAlvoRecebimento] = useState<Medicao | null>(null);
  // as medicoes do e-mail da nota que voltou: o novo envio se registra so' para elas (a outra metade pode nem ter saido)
  const [alvoReenvio, setAlvoReenvio] = useState<Medicao[]>([]);
  // o passo aberto no lugar do da vez (clique na aba ou ancora); null = o da vez
  const [vendo, setVendo] = useState<number | null>(null);
  const respostasNoPasso = useRef<number | null>(null);       // o passo em que as respostas por e-mail estao, ou abririam
  const passoNaTela = useRef<number | null>(null);       // o passo aberto, seja o da vez ou o escolhido
  const [focarBoletim, setFocarBoletim] = useState(false);
  const [avisosAbertos, setAvisosAbertos] = useState(false);
  const [tempoAberto, setTempoAberto] = useState(false);
  // A ordem da abertura. O servidor e' um processo so', e o que se pede junto divide o tempo dele: o formulario esperava pelo
  // que so' completa a pagina. No primeiro instante sai so' o que o desenho usa (as quatro leituras de `carregar`, o
  // cabecalho, o detalhe e as notas a enviar); desenhada a pagina, o passo aberto le o dele; e entao (`passoLido`) saem os
  // envios da obra, a Fila, os avisos e o SIGA.
  const temLista = medicoes !== null;
  const [passoLido, setPassoLido] = useState(false);
  useEffect(() => (temLista ? quandoSossegar(() => setPassoLido(true), ESPERA_MAXIMA_MS) : undefined), [temLista]);
  // o detalhe e o SIGA, que a pagina e o passo aberto usam os dois, saem uma vez so' na abertura (leituraJunta.ts)
  // "Tentar novamente" da abertura que falhou abre outra, que le tudo de novo
  const [abertura, setAbertura] = useState(abrirLeituraJunta);
  const { ler, fechar: fecharAbertura } = abertura;
  const lerDetalhe = useCallback((id: number) => ler<DetalhePlanilha>(`/api/medicoes/${id}`), [ler]);
  // `?obra`: os processos desta obra bastam aqui (a tela SIGA e' que le todos)
  const lerSiga = useCallback(() => ler<PainelSiga>(`/api/siga?obra=${contratoId}`), [ler, contratoId]);
  const geracao = useRef(0);
  const leituraPagina = useRef(0), releituraDoAto = useRef(0);
  const atualAnterior = useRef<number | null>(null);     // o passo da vez da ultima leitura: quando ele anda, o passo aberto se solta
  // Notas e FRC leem o mesmo anexo: o que um anexa, o outro recarrega
  const [versaoNotas, setVersaoNotas] = useState(0);
  const [versaoFrc, setVersaoFrc] = useState(0);
  // #508: cada leitura da lista da obra rele tambem a planilha/carta da medicao (a conferencia da revisao)
  const [leituraLista, setLeituraLista] = useState(0);
  // cada ato gravado rele a fila de origem: a medicao pode ter mudado de grupo (a posicao e as setas mudam junto)
  const [atos, setAtos] = useState(0);
  const [pendencias, setPendencias] = useState<AvisoDoServidor[]>([]);
  // #925: os processos do SIGA, para o Resumo levar ao historico do processo desta medicao (quem nao ve o SIGA fica sem)
  const [processosSiga, setProcessosSiga] = useState<ProcessoSiga[] | null>(null);
  const [semSiga, setSemSiga] = useState(false);
  const [linhasFila, setLinhasFila] = useState<LinhaFila[] | null>(null);
  const [filaLida, setFilaLida] = useState(false);
  const [limites, setLimites] = useState(LIMITES_PADRAO);
  const leituraAvisos = useRef(0);

  const m = medicoes?.find(x => x.id === medicaoId) ?? null;
  // o Envio da nota ja' feito, aberto pelo endereco (#passo-5), mostra os envios da obra: ali eles sao a leitura do passo
  const envioFeito = vendo === 5 && !!m?.protocolos.length;
  const protocolos = useProtocolos(contratoId, 0, { medicaoId, pronta: passoLido || envioFeito });
  // a medicao principal e o reajuste do mesmo numero formam a pagina "Nª medição e reajuste"
  // #557: so' a metade valida forma o par (como notas_envio.par()): a cancelada ou desistida fica de fora do grupo
  const valida = (x: Medicao) => !["cancelada", "desistida"].includes(x.estado);
  // #951 (segunda revisao): a outra metade e' a de mesmo nº E competencia, como no servidor
  const mesmoNumero = (x: Medicao, tipo: string) => !!m && x.numero === m.numero && x.competencia === m.competencia && x.tipo === tipo && valida(x);
  // decisao do dono de 09/12/2026 (substitui o P01 da #951): a principal do reajuste e' a execucao; sem ela, o projeto
  // (`medicoes.outra_metade`). Com execucao de mesmo nº e competencia, o projeto fica sozinho
  const comExecucao = !!medicoes?.some(x => mesmoNumero(x, "execucao"));
  const principal = !m ? null : m.tipo !== "reajuste" ? m
    : medicoes?.find(x => mesmoNumero(x, comExecucao ? "execucao" : "projeto")) ?? null;
  const reajuste = !m || (m.tipo === "projeto" && comExecucao) ? null : m.tipo === "reajuste" ? m
    : medicoes?.find(x => mesmoNumero(x, "reajuste")) ?? null;
  // no par com o projeto, o reajuste previsto sem pedido nao e' metade (como `medicoes.outra_metade`): fica no Resumo
  const previstoSemPedido = (x: Medicao) => x.estado === "prevista" && x.valor_protocolado_centavos === null;
  const doPar = !!principal && !!reajuste && valida(principal) && valida(reajuste)
    && !(principal.tipo === "projeto" && previstoSemPedido(reajuste));
  const reajusteDoProjeto = m?.tipo === "projeto" && !doPar && reajuste ? reajuste : null;
  const deProjeto = doPar && principal?.tipo === "projeto";
  const grupo = doPar ? [principal, reajuste] : m ? [m] : [];
  const envios = useEnvios(grupo.map(x => x.id));
  // A linha da fila: primeiro a desta medicao; sem ela, a da outra metade (no par cuja medicao ja' saiu da fila, a
  // linha que fica e' a do reajuste). O par em situacoes diferentes tem duas linhas: a anterior e a proxima pulam as
  // linhas desta mesma pagina, para a seta nao levar ao endereco aberto.
  const idsDaPagina = [medicaoId, ...grupo.map(x => x.id)];
  const daLinha = (l: LinhaFila, ids: number[]) => ids.some(id => l.medicao_ids.includes(id) || l.medicao_id === id);
  const iFila = !linhasFila ? -1 : (() => {
    const desta = linhasFila.findIndex(l => daLinha(l, [medicaoId]));
    return desta >= 0 ? desta : linhasFila.findIndex(l => daLinha(l, idsDaPagina));
  })();
  const vizinha = (de: number, passo: 1 | -1): Vizinha | null => {
    for (let j = de + passo; linhasFila && j >= 0 && j < linhasFila.length; j += passo) {
      const l = linhasFila[j];
      if (daLinha(l, idsDaPagina)) continue;
      if (l.medicao_id === null) return null;
      return { rota: { tela: "medicao", obra: l.contrato_id, id: l.medicao_id },
        nome: [l.obra_numero, l.obra, l.medicao].filter(Boolean).join(" · ") };
    }
    return null;
  };
  const fila: Fila | null = linhasFila && iFila >= 0
    ? { posicao: iFila + 1, total: linhasFila.length, anterior: vizinha(iFila, -1), proxima: vizinha(iFila, 1) } : null;
  // As setas chegam depois do desenho e, na tela de ate' 1366 px, abriam mais uma linha e empurravam a pagina 68 px. O lugar
  // delas ja' nasce guardado quando a medicao esta' na Fila, pela regra do servidor (`fila_medicoes.lista`): num passo antes
  // do Pagamento, ou nele com pedido do orgao a atender. Chegou a Fila, ou a leitura falhou, o lugar sai.
  const guardaFila = !filaLida && andamento.some(x => idsDaPagina.includes(x.id)
    && (x.proximo_passo !== PASSOS[5] || x.com_quem === "lotufo"));

  // Tudo o que a pagina le alem dos passos que se leem sozinhos (espelho, notas, protocolos). So' a leitura mais nova vale:
  // dois atos seguidos releem juntos, e a resposta de antes do segundo, chegando por ultimo, desfazia na tela o que ele mudou.
  const carregar = useCallback(async () => {
    const g = geracao.current, minha = ++leituraPagina.current;
    const velha = () => g !== geracao.current || minha !== leituraPagina.current;
    const lerAndamento = () => api<LinhaAndamento[]>(`/api/medicoes/andamento?contrato_id=${contratoId}`);
    const lidas = await Promise.all([
      api<Medicao[]>(`/api/contratos/${contratoId}/medicoes`),
      lerAndamento().catch(() => {
        // com quem esta' e ha' quantos dias: uma segunda tentativa, como a do cabecalho (#1079), sem segurar a pagina
        setTimeout(() => { if (!velha()) lerAndamento().then(l => { if (!velha()) setAndamento(l); }).catch(() => {}); }, 1500);
        return null;
      }),
      api<{ espelhos: EspelhoResumo[]; regra?: { situacao: string } | null }>(`/api/contratos/${contratoId}/espelho`)
        .catch(() => ({ espelhos: [], regra: null })),
      // sem o par a pagina fica como antes (um bloco so'): a falha aqui nao derruba a medicao
      api<ParDaMedicao>(`/api/medicoes/${medicaoId}/par`).catch(() => null),
    ]).catch(e => { if (velha()) return null; throw e; });
    if (!lidas || velha()) return;
    const [lista, abertas, esp, duas] = lidas;
    // a nota que ja' foi (concluido o envio retido, enviada por um colega) nao tem mais e-mail por mandar
    esquecerRascunho(rascunhoDaNota(lista.filter(x => x.estado === "protocolada" || x.estado === "recebida").map(x => x.id)));
    setMedicoes(lista); setLeituraLista(n => n + 1); if (abertas) setAndamento(abertas);
    setEspelhos(esp.espelhos ?? []); setRegraAtiva(esp.regra?.situacao === "ativa");
    setPar(duas && Array.isArray(duas.metades) ? duas : null);
  }, [contratoId, medicaoId]);

  useEffect(() => {
    geracao.current += 1;
    const g = geracao.current;
    setCab(null); setMedicoes(null); setPar(null); setPendencias([]); setErro(""); setNaoRecarregou(null); setPainel(null); setVendo(null);
    setCabFalhou(false); atualAnterior.current = null; respostasNoPasso.current = null;
    // o navegador abre seis conexoes por vez: a do cabecalho, que so' da' o nome da obra ao caminho, fica por ultimo
    carregar().catch(e => { if (g === geracao.current) setErro(mensagemDeErro(e)); });
    // o numero da medicao esta' no endereco: o detalhe sai junto com a lista, e quem o usa no primeiro desenho o recebe
    void lerDetalhe(medicaoId);
    // #1079: uma segunda tentativa antes de desistir; sem ela, a falha passageira deixava "Obras › Obra" no caminho
    const lerCab = () => api<Cabecalho>(`/api/contratos/${contratoId}/cabecalho`).then(c => { if (g === geracao.current) setCab(c); });
    lerCab().catch(() => new Promise(r => setTimeout(r, 1500)).then(() => (g === geracao.current ? lerCab() : undefined)))
      .catch(() => { if (g === geracao.current) setCabFalhou(true); });
    return () => { geracao.current += 1; };
  }, [contratoId, medicaoId, carregar, lerDetalhe]);

  // #712: a fila de avisos chega a' parte: a demora ou a falha dela nao segura nem derruba a pagina. So' a leitura
  // mais nova vale: a resposta atrasada de uma recarga anterior nao traz de volta o aviso ja' resolvido
  const lerAvisos = useCallback(async () => {
    const minha = ++leituraAvisos.current;
    const d = await api<{ avisos?: AvisoDoServidor[] }>("/api/inicio").catch(() => null);
    if (d && minha === leituraAvisos.current) setPendencias((d.avisos ?? []).filter(a => !a.data && SEM_DATA_DA_MEDICAO.includes(a.tipo)));
  }, []);
  useEffect(() => { if (passoLido) void lerAvisos(); }, [passoLido, lerAvisos]);

  // Chegou resposta com a pagina aberta: a lista das respostas se rele sozinha, e os avisos do alto tambem. So' eles mudam: o
  // passo aberto e o que se digita nele ficam como estao
  useEffect(() => {
    const reler = () => {
      const g = geracao.current;
      void api<Medicao[]>(`/api/contratos/${contratoId}/medicoes`).then(novas => {
        if (g !== geracao.current || !Array.isArray(novas)) return;
        setMedicoes(atuais => atuais && atuais.map(x => {
          const nova = novas.find(n => n.id === x.id);
          return nova ? { ...x, ...Object.fromEntries(DAS_RESPOSTAS.map(k => [k, nova[k]])) } : x;
        }));
      }).catch(() => {});       // a lista das respostas diz a falha dela
    };
    window.addEventListener(EVENTO_RESPOSTAS_LIDAS, reler);
    return () => window.removeEventListener(EVENTO_RESPOSTAS_LIDAS, reler);
  }, [contratoId]);

  // A ancora (#passo-5, #boletim, ou as antigas #etapa-4, #notas...) abre o passo na pagina; de novo a cada abertura, que
  // acima esquece o passo escolhido.
  useEffect(() => {
    const n = /^passo-([1-6])$/.exec(secao);
    // as respostas podem ja' estar no passo aberto (a obra sem a Analise): nada sai da tela
    const alvo = n ? Number(n[1]) : secao === "respostas" ? respostasNoPasso.current ?? SECAO_PASSO.respostas : SECAO_PASSO[secao];
    if (alvo && (alvo === passoNaTela.current || confirmarSaida())) setVendo(alvo);
    setFocarBoletim(secao === "boletim");
  }, [secao, medicaoId, abertura]);

  // A fila de origem (Medições › Fila): a posicao desta medicao na lista de Medicoes, com a anterior e a proxima. A falha
  // da leitura so' tira as setas.
  useEffect(() => {
    if (!passoLido) return;
    let vivo = true;
    api<ListaMedicoes>("/api/medicoes/lista").then(d => {
      if (!vivo || !d?.grupos) return;
      if (d.limites) setLimites(d.limites);
      setLinhasFila(d.grupos.flatMap(g => g.linhas).filter(l => l.medicao_id !== null));
    }).catch(() => { if (vivo) setLinhasFila(null); }).finally(() => { if (vivo) setFilaLida(true); });
    return () => { vivo = false; };
  }, [medicaoId, atos, passoLido]);

  // #508: a pagina le a planilha/carta (o mesmo detalhe que o passo 1 le) enquanto a medicao esta' nos passos dela: o
  // passo 2 mostra o envio, a revisao registrada e nao enviada devolve a vez ao passo 1, e o espelho espera a
  // conferencia (#384) mesmo com o passo 1 fora da tela. O passo 1, quando aberto, avisa tambem; a ultima leitura vale.
  const comPlanilha = !!m && (m.tipo === "execucao" || m.tipo === "projeto");
  const enviada = m?.estado === "planilha_enviada" || m?.estado === "boletim_recebido";
  const gerada = m?.estado === "planilha_gerada";
  const chaveRevisao = m ? `${m.id}:${m.estado}` : "";
  const [planilhaDe, setPlanilhaDe] = useState<{ chave: string; d: DetalhePlanilha } | null>(null);
  // Pelo link do SIGA, a conferência inclui o reajuste com planilha própria. O detalhe já saiu na abertura.
  const conferirBoletim = focarBoletim && m?.estado === "planilha_enviada" && (comPlanilha || !!m.passos?.includes(1));
  const lerPlanilha = (comPlanilha && (enviada || gerada)) || conferirBoletim;
  useEffect(() => {
    if (!lerPlanilha) return;
    let vivo = true;
    const chave = chaveRevisao;
    lerDetalhe(medicaoId).then(d => {
      if (!vivo) return;
      // #1076: sem planilha/carta registrada (a medicao antiga da carga, a atestada direto) nao ha' revisao a conferir
      if (!Array.isArray(d?.planilhas) || !d.envio_planilha) { setRevisaoDe({ chave, valor: "livre" }); return; }
      setPlanilhaDe({ chave, d });
      setRevisaoDe({ chave, valor: revisaoPendente(d) ? "pendente" : "livre" });
      setReservaDe({ chave, reservado: !!d.envio_planilha?.reserva });
    }).catch(() => { if (vivo) setRevisaoDe({ chave, valor: "falhou" }); });
    return () => { vivo = false; };
  }, [lerPlanilha, chaveRevisao, lerDetalhe, medicaoId, leituraLista, tentativa]);
  const planilha = planilhaDe?.chave === chaveRevisao ? planilhaDe.d : null;
  // #955 (P32): os passos que a medicao do espelho direto passou sem eles (a leitura do servidor, a mesma do corpo do
  // passo). Fora dos estados da planilha/carta o detalhe nao e' lido acima: le aqui
  const [naoFeitosDe, setNaoFeitosDe] = useState<{ chave: string; passos: number[] } | null>(null);
  useEffect(() => {
    if (!comPlanilha || lerPlanilha) return;
    let vivo = true;
    const chave = chaveRevisao;
    lerDetalhe(medicaoId).then(d => {
      if (vivo) setNaoFeitosDe({ chave, passos: d?.passos_nao_feitos ?? [] });
    }).catch(() => {});
    return () => { vivo = false; };
  }, [comPlanilha, lerPlanilha, chaveRevisao, lerDetalhe, medicaoId, leituraLista, tentativa]);
  const passosNaoFeitos = (lerPlanilha ? planilha?.passos_nao_feitos : naoFeitosDe?.chave === chaveRevisao ? naoFeitosDe.passos : null) ?? [];
  const revisao = revisaoDe?.chave === chaveRevisao ? revisaoDe.valor : "conferindo";

  // Titulo da aba do navegador: a obra e a medicao.
  useEffect(() => {
    document.title = `${cab?.obra ?? "Obra"} · ${m ? (doPar ? `${m.numero}ª Medição${deProjeto ? " de Projeto" : ""} + Reajuste` : tituloMedicao(m)) : "Medição"} · grupolotufo`;
  }, [cab, m, doPar, deProjeto]);

  // Toda acao recarrega a pagina inteira (a medicao, a fila, os protocolos e os envios): o estado de um passo muda o que falta
  // nos outros. Na ordem da abertura: primeiro a medicao e o envio dela, que dizem o estado novo; em seguida o que completa a
  // pagina. Com tudo pedido junto, o estado novo levava o dobro do tempo para aparecer. Rejeita se a da medicao falhar.
  const reler = async (vale: () => boolean) => {
    setValorDeAntes(true);
    try { await Promise.all([carregar(), envios.carregar()]); } finally { if (vale()) setValorDeAntes(false); }
    setAtos(n => n + 1);
    void lerAvisos();          // os avisos nao seguram o botao de quem agiu
    await protocolos.carregar();
  };
  // O caminho unico de quem pede a releitura: o ato gravado e, com `{ gravou: false }`, a recusa. Dois pedidos seguidos releem
  // juntos: so' o mais novo diz se a pagina ficou em dia. Se ele falha, a tela segue com o de antes, e o alto avisa. A promessa
  // acaba com a releitura, tenha ela falhado ou nao: o botao do passo so' volta com ela.
  const recarregar = (x?: { gravou: boolean }): Promise<void> => {
    const gravou = x?.gravou ?? true;
    const falha = gravou ? "gravado" : "semGravar";
    const minha = ++releituraDoAto.current;
    const vale = () => minha === releituraDoAto.current;
    if (gravou) retirar("recusa");        // um ato deu certo: a de antes ja' nao vale
    setNaoRecarregou(null);
    return reler(vale).then(() => { if (vale()) retirar("nao-recarregou"); }, () => {
      if (!vale()) return;
      setNaoRecarregou(falha);
      // quem agiu no meio do passo nao ve o alto da pagina
      mostrar({ titulo: NAO_RECARREGOU[falha].titulo, tom: "alerta", chave: "nao-recarregou",
        acao: { rotulo: "Recarregar a página", aoClicar: () => void recarregar({ gravou }) } });
    }).finally(() => { if (vale()) setRelendo(false); });
  };
  /** A recusa do servidor, que quem agiu ja' mostra perto do botao. Pode ser porque outra pessoa agiu antes: a pagina passa a
   *  mostrar a medicao de agora. Se a releitura tira da tela o lugar da frase (o passo andou, a janela ou a caixa deixou de
   *  existir), ela vai para a mensagem flutuante, que fica ate' a pessoa fechar. Quem clica de novo depois dela (repete o ato,
   *  fecha a janela, vai a outro passo) ja' a leu, e a frase nao volta por cima do que deu certo em seguida. `titulo`: o
   *  comeco da frase que vira o titulo da mensagem ("O espelho não foi gerado"). */
  const aoRecusar = (e: unknown, titulo?: string) => {
    if (!(e instanceof ApiErro && [404, 409, 422].includes(e.status))) return;
    const frase = mensagemDeErro(e), g = geracao.current;
    let encerrada = false;
    const agiu = (ev: Event) => {
      if (ev instanceof KeyboardEvent ? ev.key === "Escape" : (ev.target as Element | null)?.closest?.("button, a")) encerrar();
    };
    const encerrar = () => { encerrada = true; for (const ev of ["click", "keydown"]) document.removeEventListener(ev, agiu, true); };
    for (const ev of ["click", "keydown"]) document.addEventListener(ev, agiu, true);
    const conferir = () => {
      if (encerrada || g !== geracao.current || recusaNaTela(frase)) return;
      encerrar();
      mostrar({ titulo: titulo ? `${titulo}.` : comPontoFinal(frase), texto: titulo && maiuscula(frase.replace(`${titulo}: `, "")),
        tom: "alerta", permanente: true, chave: "recusa" });
    };
    // de novo 1 s depois: a planilha/carta e as notas, lidas depois da medicao, tambem mudam o passo da vez
    void recarregar({ gravou: false })
      .then(() => { setTimeout(conferir); setTimeout(() => { conferir(); encerrar(); }, 1000); });
  };
  // o registro desta medicao desfeito pela mensagem do canto; o de outra nao mexe no que se preenche aqui
  useAoDesfazerDeFora(id => { if (id !== null && idsDaPagina.includes(id)) { setDesfeitos(n => n + 1); void recarregar(); } });
  // Devolve se a GRAVACAO foi aceita, assim que o servidor confirma: a janela fecha ja' (`depois`), e a pagina se rele por tras,
  // com os botoes que gravam desligados ate' acabar. A confirmacao vai na mensagem flutuante; a recusa, perto de onde se agiu (na
  // janela aberta, ou no alto).
  const agir: Agir = async (fn, mensagemFeito, { comemorar, depois } = {}) => {
    setErro(""); setGravando(true);          // o aviso de pagina nao recarregada so' sai quando ela se rele
    let gravou = false;
    const terminar = async (resposta: unknown, aberto = true) => {
      gravou = true;
      // outro ato pode gravar antes de esta releitura acabar (o aceite da diferenca logo depois do boletim): vale a dele
      setErro(""); setRelendo(true);
      void recarregar();
      if (mensagemFeito) mostrar({ titulo: typeof mensagemFeito === "function" ? mensagemFeito(resposta) : mensagemFeito, comemorar });
      await depois?.(aberto, resposta);
    };
    try {
      const resposta = await fn({ feito: terminar, dizer: setErro });
      if (!gravou) await terminar(resposta);
    } catch (e) {
      setErro(mensagemDeErro(e));
      if (!gravou) aoRecusar(e);
    } finally { setGravando(false); }
    return gravou;
  };

  // o nome da obra vem tambem em cada medicao em andamento, que chega com o desenho: o caminho nao espera o cabecalho (o
  // nome comprido, chegando depois, abria outra linha e empurrava a pagina)
  const nomeDaObra = cab?.obra ?? andamento[0]?.obra;
  const obra = nomeDaObra ?? "Obra";
  // o nome inteiro da obra ("082/2025 · Rodovia MT-388", app/nome_obra.py): o numero ja' vem nele
  const obraTexto = obra;
  // no par, o pedido do orgao numa das metades (o reajuste que saiu num e-mail so' dele) deixa a pagina com a Lotufo
  const comPedido = (x: LinhaAndamento | undefined) => x?.acao === "atender_pedido";
  const desta = andamento.find(x => x.id === medicaoId);
  const linha = comPedido(desta) ? desta : andamento.find(x => comPedido(x) && grupo.some(g => g.id === x.id)) ?? desta;
  // issue #188: a metade pronta que espera a outra (orgao que junta); o passo da vez e' a espera
  const pronta = metadeQueEspera(par);
  const esperaAqui = pronta?.medicao_id === medicaoId ? pronta.espera : null;
  // no passo Notas, quem age e' o da metade que ainda nao tem as notas
  const daVezEmNotas = esperaAqui ? andamento.find(x => x.id === esperaAqui.medicao_id) : linha;
  // issue #1018: o envio com andamento esta' saindo agora (o passo Envio da nota mostra o andamento); retido e' o outro
  const preso = (envios.envios ?? []).filter(e => e.protocolo_id !== null && !!e.envio_reservado_em && !e.envio_andamento);
  // a janela que a releitura deixou sem objeto (outra pessoa ja' liberou, a outra metade ja' ficou pronta) nao fica marcada
  // como aberta: esconderia as recusas do alto e voltaria sozinha com o proximo envio retido
  const janelaSemObjeto = (painelPedido === "liberar" && preso.length === 0) || (painelPedido === "sozinha" && !pronta);
  useEffect(() => { if (janelaSemObjeto) { setPainel(null); setErro(""); } }, [janelaSemObjeto]);
  const aqui: Rota = { tela: "medicao", obra: contratoId, id: medicaoId };

  // #508/#660: os passos da medicao vem do servidor (`passos`); a conta daqui so' vale para a resposta sem o campo
  const temPassosPlanilha = !!m && (m.passos ? m.passos.includes(1) : comPlanilha && m.com_envio_planilha !== false
    && (regraAtiva || DA_PLANILHA.includes(m.estado) || !!m.planilha_enviada_em));
  const passos = m?.passos ?? passosDa(temPassosPlanilha);
  // #753: na MT-PAR o passo 2 e' o do boletim assinado pelo fiscal, sem planilha/carta enviada antes dele
  const passoBoletim = m?.boletim_modelo === "mtpar" && passos.includes(2) && !passos.includes(1);
  // A revisao registrada e nao enviada devolve a vez ao passo 1 (e' la' que ela sai).
  // No reajuste com planilha própria sem leitura do detalhe, vale o passo que o servidor manda na Fila.
  const revisaoDoReajuste = m?.tipo === "reajuste" && !lerPlanilha && revisao === "conferindo" && linha?.passo?.numero === 1;
  const atual = !m ? 0 : temPassosPlanilha && m.estado === "planilha_enviada" && (revisao === "pendente" || revisaoDoReajuste) ? 1
    // #996: a nota que espera o "Validar" (o PDF chegou depois de o RM fechar a nota) segura a medicao no passo Notas
    // #1014: no par, a nota da outra metade que espera o "Validar" tambem segura a pagina no passo Notas
    : m.estado === "nota_emitida" && grupo.some(x => (x.notas_a_validar ?? 0) > 0) && passos.includes(4) ? 4
    // #1072 (pedido do dono de 16/12/2026): no par que vai junto ao orgao, a metade com as notas completas fica no passo
    // Notas enquanto a outra ainda espera nota (a area de envio do par mora ali), em vez de pular para o Envio da nota
    : m.estado === "nota_emitida" && esperaAqui && passos.includes(4)
      && par?.metades.some(x => x.medicao_id !== m.id && x.faltam > 0 && ESPERA_NOTA.includes(x.estado)) ? 4
    // #1090 (item 5): o par que sai em dois e-mails (um por carta), com so' uma metade registrada: o Envio da nota segue
    // como o da vez enquanto a nota da outra metade nao saiu, e o e-mail dela continua na pagina do par
    : doPar && passos.includes(5) && m.estado === "protocolada"
      && grupo.some(x => x.id !== m.id && x.estado === "nota_emitida") ? 5
    : passoDoEstado(m.estado, passos);
  // enquanto a conferencia da revisao nao volta, o passo da vez ainda nao esta' firme: a chegada dela nao descarta o
  // passo aberto pela ancora
  const atualFirme = !(temPassosPlanilha && m?.estado === "planilha_enviada" && revisao === "conferindo");
  useEffect(() => {
    if (!m || !atualFirme) return;
    if (atualAnterior.current !== null && atualAnterior.current !== atual) setVendo(null);
    atualAnterior.current = atual;
  }, [m, atual, atualFirme]);

  // O SIGA: na Analise do orgao o passo mostra o processo, e a leitura sai com o desenho, uma so' para os dois (no Envio ja'
  // feito, ele diz o que o campo do processo aceita); nos outros passos ele so' completa o Resumo.
  const sigaAgora = passoLido || envioFeito || (temLista && (vendo ?? atual) === 2);
  useEffect(() => {
    if (!sigaAgora) return;
    let vivo = true;
    lerSiga().then(p => { if (vivo) { setProcessosSiga(p?.processos ?? []); setSemSiga(false); } })
      .catch(e => { if (vivo && e instanceof ApiErro && e.status === 403) setSemSiga(true); });
    return () => { vivo = false; };
  }, [sigaAgora, lerSiga, leituraLista]);
  // o primeiro desenho ja' pediu o que tinha de pedir (os efeitos do passo aberto rodam antes dos da pagina, e este e' o
  // ultimo dos que leem): dali em diante cada um le de novo
  useEffect(() => { if (temLista) fecharAbertura(); }, [temLista, fecharAbertura]);

  // O boletim: mora no passo Analise do orgao; so' a obra sem esse passo (ou com ele fechado pela revisao pendente) o
  // acha no Mais acoes, com o aceite da diferenca.
  const boletimNaEtapa = passoBoletim || (podeEditar && m?.estado === "planilha_enviada" && temPassosPlanilha && atual === 2);
  // a prevista da obra com o passo 1 comeca pela Nova medicao ("Iniciar esta medicao"): o boletim nao se oferece antes dela
  const podeBoletim = !!m && podeEditar && !descontaNaNota(m) && !EXCECOES.includes(m.estado) && m.estado !== "planilha_gerada"
    && !(temPassosPlanilha && m.estado === "prevista");
  const semPasso2 = !passos.includes(2) || situacaoDoPasso(2, atual) === "futuro";
  const boletimNoMenu = podeBoletim && !boletimNaEtapa && semPasso2
    && (!conferirBoletim || revisao === "livre" || revisao === "pendente");
  // #boletim na obra sem o passo 2: a janela do boletim do Mais acoes ja' aberta, enquanto a ancora nao foi consumida
  // (fechar a consome: `fechar`). Os passos que mostram o boletim consomem pelo `consumirAncora`, depois do foco.
  const painel: Painel = painelPedido ?? (focarBoletim && boletimNoMenu ? "boletim" : null);
  const consumirAncora = () => setFocarBoletim(false);

  const titulo = m ? (doPar ? `${m.numero}ª medição${deProjeto ? " de projeto" : ""} e reajuste` : tituloMedicao(m).replace(/Medição/g, "medição")) : "Medição";
  // o nº que o órgão usa, quando é outro: é o que vai na nota, na carta e nos e-mails; o do reajuste é o da medição dele
  const noOrgao = m?.numero_orgao ?? (m?.tipo === "reajuste" ? principal?.numero_orgao : null);
  useNomesDoCaminho({ obra: cab?.obra, medicao: m ? titulo : null,
    contratante: cab ? { nome: cab.contratante ?? cab.orgao, chave: cab.contratante_chave } : null });

  // o caminho do alto: Obras › contratante › obra (o "voltar" na tela estreita e' a obra)
  const caminho = (
    <nav className="k-caminho" aria-label="Caminho">
      <ol className="k-caminho__lista">
        <li className="k-caminho__trecho"><Link className="k-caminho__link" para={{ tela: "obras" }}>Obras</Link><IconeKit nome="direita" className="k-icone--16 k-caminho__seta" /></li>
        {cab && (
          <li className="k-caminho__trecho">
            {cab.contratante_chave
              ? <Link className="k-caminho__link" para={{ tela: "contratante", chave: cab.contratante_chave }}>{cab.contratante ?? cab.orgao}</Link>
              : <span className="k-caminho__link">{cab.contratante ?? cab.orgao}</span>}
            <IconeKit nome="direita" className="k-icone--16 k-caminho__seta" />
          </li>
        )}
        <li className="k-caminho__trecho k-caminho__trecho--volta">
          <IconeKit nome="esquerda" className="k-icone--16 k-caminho__voltar" />
          <Link className="k-caminho__link" para={{ tela: "obra", id: contratoId, aba: "medicoes" }}>
            {nomeDaObra ? obraTexto : cabFalhou ? "Voltar para a obra" : <><Esqueleto forma="rotulo" /><span className="k-so-leitor">A obra</span></>}</Link>
        </li>
      </ol>
    </nav>
  );
  const cabecalho = (texto: string, complemento?: string | null) => (
    <div className="k-cabeca-pagina">
      {caminho}
      <div className="k-cabeca-pagina__linha"><div className="k-cabeca-pagina__textos">
        <h1 className="k-titulo-pagina">{texto}{complemento && <> <span className="k-cabeca-pagina__complemento">· {complemento}</span></>}</h1>
      </div></div>
    </div>
  );

  if (erro && !medicoes) {
    return (
      <div className="medicao-pagina">
        {cabecalho("Medição")}
        <section aria-label="Erro ao abrir">
          <div className="k-falha k-falha--corpo" role="alert">
            <IconeKit nome="semrede" className="k-falha__icone" />
            <h2 className="k-falha__titulo">Não foi possível abrir a medição</h2>
            <p className="k-falha__texto">{erro} Os dados não foram alterados.</p>
            <div className="k-falha__acao">
              <Botao tom="contorno" pequeno onClick={() => { setAbertura(abrirLeituraJunta()); void envios.carregar(); }}>Tentar novamente</Botao>
              <Link className="k-link" para={{ tela: "medicoes" }}>Voltar para Medições</Link>
            </div>
          </div>
        </section>
      </div>
    );
  }
  if (!medicoes) return <EsqueletoDaMedicao />;
  if (!m) {
    return (
      <div className="medicao-pagina">
        {cabecalho("Medição")}
        <div className="k-cartao"><div className="k-nao-encontrado">
          <h2 className="k-nao-encontrado__titulo">Esta medição não existe ou não é desta obra</h2>
          {/* sem o cabecalho (a leitura dele falhou ou nao voltou), a obra nao tem nome: "esta obra", nunca "Obra" */}
          <p className="k-nao-encontrado__texto">O endereço aponta para uma medição que não pertence a {cab ? obraTexto : "esta obra"}. Ela pode ter sido excluída ou o link pertence a outra obra.</p>
          <div className="k-nao-encontrado__acoes">
            <Link className="k-botao k-botao--contorno" para={{ tela: "obra", id: contratoId, aba: "medicoes" }}>{cab ? `Ver as medições de ${cab.obra_numero ?? obra}` : "Ver as medições da obra"}</Link>
          </div>
        </div></div>
      </div>
    );
  }

  const sit = (n: number) => situacaoDoPasso(n, atual);
  // a planilha/carta so' gerada sem o envio registrado espera o passo 1 dizer que nao ha' envio saindo
  const geradaLivre = reservaDe?.chave === chaveRevisao && !reservaDe.reservado && revisao !== "falhou";
  // so' as medicoes com planilha esperam a conferencia dela; as outras (reajuste) seguem direto pelo espelho. #1076: a
  // revisao so' fica pendente antes do boletim (revisaoPendente); depois dele o espelho nao espera a leitura da planilha
  const esperaRevisao = lerPlanilha && m.estado === "planilha_enviada";
  const espelhoEspera = (esperaRevisao && revisao !== "livre") || (comPlanilha && gerada && !geradaLivre);
  // passo fora da barra desta obra (ancora antiga, MT-PAR) abre o primeiro dela. O passo futuro nao abre (a ancora
  // para ele cai no passo da vez); abrem a metade pronta do par no Envio e, para quem grava, os Espelhos antes do
  // boletim (o espelho sem o boletim, a excecao com justificativa; na MT-PAR tambem: o passo do boletim nao trava, #753)
  const abrivel = (n: number) => sit(n) !== "futuro" || (n === 5 && !!pronta)
    || (n === 3 && atual === 2 && podeEditar && !espelhoEspera);
  const daVez = passoInicial(atual, !!m.nota_emitida_em, passos);
  const aberta = vendo !== null && passos.includes(vendo) && abrivel(vendo) ? vendo : daVez;
  passoNaTela.current = aberta;
  // as respostas por e-mail do orgao: no passo 2 (a Analise e, na MT-PAR, o do boletim); sem ele, ou com ele fechado, no passo da
  // vez. Na obra sem o passo 2, tambem no Envio e no Pagamento, que sao os da conversa da nota
  const passoDasRespostas = passos.includes(2) && abrivel(2) ? 2 : daVez;
  const naAnalise = passoDasRespostas === 2 && !passoBoletim;       // a Analise as traz no proprio corpo
  const respostas = !naAnalise && (aberta === passoDasRespostas || (!passos.includes(2) && aberta >= 5)) && (
    <RespostasPorEmail medicoes={grupo} siga={processosSiga && { processos: processosSiga }} podeEditar={podeEditar} aoMudar={recarregar} />
  );
  respostasNoPasso.current = respostas ? aberta : passoDasRespostas;
  const metades = par?.metades.length === 2 ? par.metades : [];
  const medicaoDa = (id: number) => medicoes.find(x => x.id === id);
  // #208: o misto que ficou vigente para outra medicao (superado para esta) nao e' o espelho desta
  const espVigente = espelhos.find(e => e.situacao === "vigente" && e.medicoes.some(x => x.id === m.id && !x.superado));
  const abrir = (p: Painel) => { setErro(""); setPainel(p); };
  const fechar = () => { setPainel(null); setAlvoRecebimento(null); setErro(""); setFocarBoletim(false); };
  const lib = par?.metades.find(x => x.medicao_id === m.id)?.liberacao;
  // a liberacao vem da auditoria, como as edicoes de valor (mesmo formato de data): entra na linha do tempo junto delas
  const base: MedicaoBase = m;
  const comLiberacao: MedicaoBase = lib ? { ...base, edicoes_valor: [...(base.edicoes_valor ?? []), { data: lib.em,
    texto: `Envio liberado sem ${m.tipo !== "reajuste" ? "o reajuste" : "a medição"}${lib.por ? ` por ${lib.por}` : ""}. `
      + `Justificativa: “${lib.justificativa ?? ""}”` }] } : m;
  const eventos = eventosDaMedicao(comLiberacao, espelhos, protocolos.dados?.protocolos ?? []);

  // Mais acoes: so' as excecoes (prototipo, itensMenu); o boletim, so' na obra sem o passo dele (`boletimNoMenu`)
  const comBoletim = (m.boletins ?? []).some(b => b.tem_arquivo);
  // #925: o Pagamento e' so' leitura; o recebimento a' mao (so' do admin, docs/adr/0006) e' excecao e vem para ca'
  const recebiveis = admin && atual >= 6
    ? grupo.filter(x => (PROXIMOS[x.estado] ?? []).includes("recebida") || x.recebe_sem_protocolo) : [];
  const itensMenu = itensMaisAcoes({
    m, grupo, podeEditar, admin, recebiveis,
    boletim: boletimNoMenu ? (comBoletim ? "novo" : "primeiro") : null,
    aceitarDiferenca: semPasso2 && precisaAceite(m),
    envioRetido: preso.length > 0, envioJaSaiu: !!preso[0]?.envio_ja_saiu,
    semPassoPlanilha: !passos.includes(1),
  }, id => {
    const x = id.startsWith("receber-") ? grupo.find(g => g.id === Number(id.slice(8))) : null;
    if (x) { setAlvoRecebimento(x); abrir("recebimento"); return; }
    abrir(id as Painel);
  });

  // ---------------------------------------------------------------- passos
  // #514: o total do espelho se confere com o aprovado (o boletim) de cada medicao dele; sem aprovado, com o pedido. O
  // reajuste de pedido negativo nao tem boletim: confere sempre com o pedido
  const referencias: Record<number, Referencia | null> = Object.fromEntries(medicoes.map(x => {
    const doBoletim = descontaNaNota(x) ? null : aprovadoDe(x);
    return [x.id, doBoletim !== null ? { valor: doBoletim, fonte: "aprovado" as const }
      : x.valor_protocolado_centavos !== null ? { valor: x.valor_protocolado_centavos, fonte: "pedido" as const } : null];
  }));
  const nomeAtual = atual >= 1 && atual <= 6 ? PASSOS[atual - 1] : null;
  // o passo aberto sai da tela, com o que se preencheu nele: pergunta antes (o e-mail nao, que fica guardado). O escolhido na pagina
  // tira a ancora do endereco, sem criar historico: com ela, o link do sino (ou o "Atender pedido") para o mesmo passo seria o
  // endereco em que ja' se esta' e nao faria nada
  const trocarPasso = (n: number | null) => {
    if ((n ?? daVez) !== aberta && !confirmarSaida()) return;
    setVendo(n);
    if (window.location.hash) substituir(aqui, { secao: "" });
  };
  const irAtual = () => trocarPasso(null);
  const feitoDe = (n: number) => sit(n) === "feito" && atual !== 0;
  const falhaConferencia = lerPlanilha && revisao === "falhou" && (
    <Falha aoTentar={() => { setRevisaoDe(null); setTentativa(t => t + 1); }}>Não foi possível conferir a planilha/carta.</Falha>
  );
  const passoPlanilha = (
    <PassoPlanilha key={tentativa} m={m} lerDetalhe={lerDetalhe} contratoId={contratoId} titulo={titulo} obra={obraTexto} podeEditar={podeEditar} admin={admin}
      atual={feitoDe(1) ? nomeAtual : null} aoIrAtual={irAtual} aoMudar={recarregar}
      aoRecusar={aoRecusar} aoRevisaoPendente={p => setRevisaoDe({ chave: chaveRevisao, valor: p === null ? "falhou" : p ? "pendente" : "livre" })}
      aoEnvioReservado={r => setReservaDe({ chave: chaveRevisao, reservado: r })}
      aoFalharDesfazer={recadoDoDesfazer} desfeitos={desfeitos} />
  );
  // na MT-PAR a planilha/carta registrada (que nao vai ao orgao) aparece so' para ler, no alto do passo do boletim
  const vigentePlanilha = planilha?.planilhas.at(-1) ?? null;
  const planilhaMtpar = vigentePlanilha && (
    <Bloco titulo="Planilha registrada">
      <Pares itens={[["Versão", rotuloVersao(vigentePlanilha.versao)],
        ["Período", periodoTexto(vigentePlanilha.periodo_inicio, vigentePlanilha.periodo_fim) ?? "—"]]} />
    </Bloco>
  );
  const passoEspelhos = <>
    {/* sem isto, nada dizia por que o reajuste nao tem "Registrar boletim" na obra sem o passo da Analise */}
    {podeEditar && !espVigente && grupo.some(descontaNaNota) && <SemBoletimPorDesconto />}
    <PassoEspelhos contratoId={contratoId} podeEditar={podeEditar} aoMudar={recarregar} aoRecusar={aoRecusar}
      medicao={{ id: m.id, tipo: m.tipo, estado: m.estado, espelhoFora: m.espelho_fora ?? null }}
      alcanceFora={grupo.filter(x => x.estado === "boletim_recebido").map(x => tituloMedicao(x))}
      referencias={referencias} inicial={{ numero: m.numero, competencia: m.competencia }}
      abrirForm={podeEditar && ["prevista", "planilha_gerada", "planilha_enviada", "boletim_recebido"].includes(m.estado) && !espVigente}
      feito={feitoDe(3)} atual={nomeAtual} aoIrAtual={irAtual}
      obra={obraTexto} tomador={cab ? { orgao: cab.orgao, instrumento: cab.instrumento, medicao: titulo } : null}
      aoFalharDesfazer={recadoDoDesfazer} desfeitos={desfeitos} />
  </>;
  // docs/adr/0006: na medicao recebida, quem administra ainda anexa o PDF da nota e desfaz o vinculo
  const notasAbertas = (mx: Medicao) => !FINAIS.includes(mx.estado) || (mx.estado === "recebida" && admin);
  const comSiga = processosSiga !== null && (processosSiga.some(p => p.contrato_id === contratoId)
    || !!(planilha?.planilha_siga?.numero ?? m.planilha_siga?.numero));
  const valores = grupo.map(x => x.valor_protocolado_centavos).filter((v): v is number => v !== null);
  const valor = valores.length > 0 ? valores.reduce((a, b) => a + b, 0) : null;

  const semValor = m.encerrada_por_zero;
  const corpo = (n: number): ReactNode => {
    if (semValor && n >= 3) return <Aviso tom="info" titulo="Não se aplica">O órgão aprovou R$ 0,00. A medição foi encerrada sem cobrança.</Aviso>;
    if (n === 1) return passoPlanilha;
    if (n === 2) {
      if (passoBoletim) {
        return <>{planilhaMtpar}<PassoBoletim ms={grupo} podeEditar={podeEditar}
          feito={feitoDe(2)} atual={nomeAtual} aoIrAtual={irAtual} focar={focarBoletim} aoFocar={consumirAncora} aoMudar={recarregar} aoRecusar={aoRecusar} /></>;
      }
      // A revisão pode devolver a vez à Planilha e carta. Só use a âncora depois de conferir.
      if (conferirBoletim && revisao === "falhou") return falhaConferencia;
      return <>{falhaConferencia}<PassoAnalise m={m} par={grupo} planilha={planilha} podeEditar={podeEditar} feito={feitoDe(2)} naoFeito={passosNaoFeitos.includes(2)} atual={nomeAtual}
        conferindoRevisao={conferirBoletim && revisao === "conferindo"}
        aoIrAtual={irAtual} focarBoletim={focarBoletim} aoFocar={consumirAncora} comSiga={!semSiga} lerSiga={lerSiga} aoMudar={recarregar} aoRecusar={aoRecusar}
        aoRevisar={() => { setRevisaoDe(null); setPlanilhaDe(null); recarregar(); }} /></>;
    }
    if (n === 3) {
      return <>
        {/* a obra sem os passos 1 e 2 (e fora da MT-PAR) ve a planilha/carta no alto dos Espelhos */}
        {comPlanilha && !temPassosPlanilha && !passoBoletim && m.estado !== "prevista" && passoPlanilha}
        {temPassosPlanilha && (esperaRevisao || gerada) && falhaConferencia}
        {espelhoEspera ? (revisao !== "falhou" && <Nota>O espelho espera o envio da planilha e carta ao órgão.</Nota>) : passoEspelhos}
      </>;
    }
    if (n === 4) {
      return (
        <PassoNotas versaoNotas={versaoNotas} versaoFrc={versaoFrc}
          metades={(metades.length ? metades.map(x => medicaoDa(x.medicao_id)).filter((x): x is Medicao => !!x) : [m]).map(mx => ({
            medicao: mx, rotulo: metades.length ? rotuloDoBloco(mx) : undefined,
            podeEditar: podeEditar && notasAbertas(mx), podeDesfazer: admin && notasAbertas(mx),
            podeEditarFrc: podeEditar && !FINAIS.includes(mx.estado) }))}
          aoMudarNotas={x => { void recarregar(x); setVersaoFrc(v => v + 1); }}
          aoRecusar={aoRecusar}
          aoMudarFrc={x => { void recarregar(x); setVersaoNotas(v => v + 1); }}
          feito={feitoDe(4)} feitoEm={dia(m.nota_emitida_em)} atual={nomeAtual} aoIrAtual={irAtual}
          diasParado={atual === 4 ? linha?.parada?.dias_uteis : null} comALotufo={atual === 4 && daVezEmNotas?.com_quem === "lotufo"} />
      );
    }
    if (n === 5 && sit(5) === "feito") {
      return <EnvioFeito m={m} grupo={grupo} processos={processosSiga} junta={!!par?.junta} contratoId={contratoId} protocolos={protocolos.dados?.protocolos ?? null}
        erroProtocolos={protocolos.erro} aoLerProtocolos={protocolos.carregar} podeEditar={podeEditar} comSiga={comSiga} atual={atual !== 0 ? nomeAtual : null} aoIrAtual={irAtual} aoMudar={() => void recarregar()} />;
    }
    if (n === 6) {
      // #1090 (item 5): enquanto uma metade ainda espera o envio da nota, o Pagamento e' so' o da que ja' saiu
      const saidas = grupo.filter(x => x.estado !== "nota_emitida" || !passos.includes(5));
      return <PassoPagamento grupo={saidas.length > 0 ? saidas : grupo} medicaoId={m.id} protocolos={protocolos.dados?.protocolos ?? []} percentualBp={cab?.percentual_lotufo_bp ?? null} total={valor} />;
    }
    return null;
  };

  // a data de cada passo feito (o nome lido da aba)
  const ultimoBoletim = (m.boletins ?? []).filter(b => b.atestado_em).at(-1);
  const datas: Record<number, string | null> = {
    1: dia(m.planilha_ultimo_envio_em ?? m.planilha_enviada_em), 2: dia(ultimoBoletim?.atestado_em ?? m.atestado_em),
    // #798: sem e-mail do sistema, o dia do envio por fora registrado na versao vigente
    3: dia(espVigente?.envio?.enviado_em ?? espVigente?.envio_externo?.enviado_em), 4: dia(m.nota_emitida_em),
    // #914: o dia do PRIMEIRO protocolo, o mesmo do quadro do mes e do Resumo das medicoes
    5: dia(m.protocolos.map(p => p.data).sort().at(0)), 6: dia(m.recebida_em),
  };
  // #925: o Envio da nota da vez abre com o e-mail no corpo e os anexos no lugar do Resumo
  const envioAberto = aberta === 5 && sit(5) !== "feito" && (sit(5) !== "futuro" || !!pronta);
  const envioMostraAcima = (id: number | null | undefined) => envioAberto
    && (envios.envios ?? []).some(e => (e.acima_da_medicao ?? []).some(x => x.medicao_id === id));

  // ---------------------------------------------------------------- faixa
  const quem = linha?.com_quem ?? null;
  const diasParada = linha?.parada?.dias_uteis ?? null;
  const passosDaConta = passos.filter(n => n < 6);
  const proximoN = passosDaConta[passosDaConta.indexOf(atual) + 1];
  const encerrada = EXCECOES.includes(m.estado);
  // a encerrada (cancelada, desistida) parou no primeiro passo sem data (prototipo: "Cancelada no passo Análise do órgão")
  const passoParado = passosDaConta.find(n => !datas[n]) ?? 6;
  const nomeFaixa = semValor ? "Encerrada sem valor" : encerrada ? PASSOS[passoParado - 1] : atual > 6 ? "Recebida" : atual === 0 ? (ROTULO_ESTADO[m.estado] ?? m.estado) : PASSOS[atual - 1];
  const desdeTxt = quem && linha?.parada?.desde && !linha.parada.hoje && !m.baixa_em
    ? `Desde ${fmtDataPura(linha.parada.desde.slice(0, 10))} (${desdeDoSelo(quem, atual, m.estado, linha.nota_a_validar)})` : null;
  let fimFaixa: string | null;
  if (m.baixa_em) fimFaixa = `Baixa registrada em ${dia(m.baixa_em)}${m.baixa_por_nome ? ` por ${m.baixa_por_nome}` : ""} · fora da Fila de Medições e da Início`;
  else if (encerrada) fimFaixa = `${ROTULO_ESTADO[m.estado] ?? m.estado} no passo ${PASSOS[passoParado - 1]}`;
  else if (semValor) fimFaixa = datas[6] ? `Encerrada em ${datas[6]}` : null;
  else if (atual > 6) fimFaixa = datas[6] ? `Recebida em ${datas[6]}` : null;
  else if (atual === 6) fimFaixa = datas[5] ? `Nota enviada em ${datas[5]}` : null;
  else if (atual >= 1) {
    const pos = `Passo ${passosDaConta.indexOf(atual) + 1} de ${passosDaConta.length}`
      + (esperaAqui ? ` · ${esperaAqui.texto}` : ` · próximo: ${proximoN ? PASSOS[proximoN - 1] : "Pagamento"}`);
    fimFaixa = desdeTxt ? `${desdeTxt} · ${pos}` : pos;
  } else fimFaixa = null;
  let seloFaixa: ReactNode = null;
  if (m.baixa_em) {
    seloFaixa = (
      <Dica texto={`Motivo: ${m.baixa_motivo ?? "—"}`} posicao="baixo">
        <span className="k-selo k-selo--neutro" tabIndex={0}>Baixa em {dia(m.baixa_em)}</span>
      </Dica>
    );
  } else if (encerrada) {
    seloFaixa = <span className="k-selo k-selo--neutro">{ROTULO_ESTADO[m.estado]}</span>;
  } else if (quem && atual >= 1 && atual <= 6) {
    const tom = atual === 6 || diasParada === null ? "neutro" : diasParada >= limites.dias_ruim ? "ruim" : diasParada >= limites.dias_alerta ? "alerta" : "neutro";
    const texto = `Aguardando ${AGUARDANDO[quem]}`
      + (linha?.parada && diasParada !== null ? ` ${fraseDoTempo(linha.parada)}` : "");
    const leitor = tom === "ruim" ? `, atrasada: ${limites.dias_ruim} dias úteis ou mais` : tom === "alerta" ? `, atenção: de ${limites.dias_alerta} a ${limites.dias_ruim - 1} dias úteis` : "";
    const criterio = atual === 6 ? "No Pagamento, o selo fica sem cor."
      : `Mesmo critério da lista de Medições: até ${limites.dias_alerta - 1} dias úteis sem cor, de ${limites.dias_alerta} a ${limites.dias_ruim - 1} âmbar (atenção), ${limites.dias_ruim} ou mais vermelho (atrasada).`;
    seloFaixa = (
      <Dica texto={`Conta em dias úteis desde ${desdeDoSelo(quem, atual, m.estado, linha?.nota_a_validar)}. ${criterio}`} posicao="baixo">
        <span className={`k-selo k-selo--${tom}${tom !== "neutro" ? " k-selo--glifo" : ""}`} tabIndex={0}>
          {tom !== "neutro" && <IconeKit nome={`selo-${tom}`} />}{texto}{leitor && <span className="k-so-leitor">{leitor}</span>}
        </span>
      </Dica>
    );
  }
  // Solicitado e Aprovado da pagina (somados no par; a dica diz quanto e' de cada metade) e a diferenca entre eles
  const aprovados = grupo.map(aprovadoDe).filter((v): v is number => v !== null);
  const aprovado = aprovados.length === grupo.length && aprovados.length > 0 ? aprovados.reduce((x, y) => x + y, 0) : null;
  const notaEnviada = grupo.some(x => x.protocolos.length > 0);
  const aceita = grupo.find(x => x.diferenca_aceita)?.diferenca_aceita ?? null;
  // a de cada medicao, pelo aprovado que a tela mostra e sem o arredondamento do orgao, e so' depois somada
  const diferencaDe = (x: Medicao) => diferencaDoAprovado({ ...x, valor_atestado_centavos: aprovadoDe(x) });
  const diferenca = valor !== null && aprovado !== null ? grupo.reduce((s, x) => s + (diferencaDe(x) ?? 0), 0) || null : null;
  // o que o reajuste desconta nao tem boletim nem aceite: a diferenca que pede acao e' a do aprovado gravado
  const pedeAceite = grupo.some(x => !!diferencaDoAprovado(x) && !descontaNaNota(x));
  const difRuim = pedeAceite && diferenca !== null && valor !== null && valor !== 0 && Math.abs(diferenca / valor) > 0.005 && !notaEnviada;
  const seloDif = diferenca === null ? null : aceita ? <Selo pequeno>aceita</Selo>
    : comBoletim && pedeAceite && diferenca < 0 ? <Selo tom={difRuim ? "ruim" : "neutro"} pequeno>não aceita</Selo> : null;
  const dicaPar = (valorDe: (x: Medicao) => number | null) => {
    const [a, b] = doPar && principal && reajuste ? [valorDe(principal), valorDe(reajuste)] : [null, null];
    return a !== null && b !== null ? `${deProjeto ? "projeto" : "medição"} ${brl(a)} · reajuste ${brl(b)}` : null;
  };
  const moeda = (v: number | null, dica: string | null) => v === null ? <span className="k-vazio-valor">—</span>
    : dica ? <Dica texto={dica} posicao="baixo"><span className="k-moeda" tabIndex={0}>{brl(v)}</span></Dica> : <span className="k-moeda">{brl(v)}</span>;
  const setaFila = (v: Vizinha | null, lado: "esquerda" | "direita", rot: string) => (
    <Dica texto={v ? `${rot}: ${v.nome}` : `${lado === "direita" ? "Última" : "Primeira"} da fila`} posicao="baixo" alinhar="fim">
      {v ? (
        <Link className="k-botao k-botao--contorno k-botao--pequeno k-botao--icone k-anterior-proxima__seta" para={v.rota} aria-label={`${rot}: ${v.nome}`}>
          <IconeKit nome={lado} />
        </Link>
      ) : (
        <button type="button" className="k-botao k-botao--contorno k-botao--pequeno k-botao--icone k-anterior-proxima__seta" aria-disabled="true" aria-label={`${rot}: não há`}>
          <IconeKit nome={lado} />
        </button>
      )}
    </Dica>
  );
  const faixa = (
    <section className="k-cartao" aria-label="Situação da medição">
      <div className="k-pilha k-pilha--linha k-pilha--separada k-pilha--6">
        <div className="k-pilha k-pilha--1">
          <span className="k-etapa k-etapa--faixa"><span className="k-etapa__passo">{nomeFaixa}</span>{seloFaixa}</span>
          {fimFaixa && <p className="k-apoio">{fimFaixa}</p>}
        </div>
        <dl className="k-total" data-estado={valorDeAntes ? "relendo" : undefined} aria-busy={valorDeAntes || undefined}>
          <div className="k-total__linha">
            <dt className="k-total__rotulo">Solicitado</dt><dd className="k-total__valor">{moeda(valor, dicaPar(x => x.valor_protocolado_centavos))}</dd>
            {doPar && <dd className="k-total__nota">{deProjeto ? "projeto" : "medição"} + reajuste</dd>}
          </div>
          <div className="k-total__linha">
            <dt className="k-total__rotulo">Aprovado</dt><dd className="k-total__valor">{moeda(aprovado, dicaPar(aprovadoDe))}</dd>
            {diferenca !== null && valor !== null && (
              <dd className={`k-total__diferenca${difRuim ? " k-total__diferenca--ruim" : ""}`}>
                ({brl(diferenca)} · {percentual(diferenca, valor)}){seloDif && <> {seloDif}</>}
              </dd>
            )}
          </div>
        </dl>
        {(fila || guardaFila || itensMenu.length > 0) && (
          <div className="k-pilha k-pilha--linha k-pilha--3">
            {guardaFila && <LugarDasSetas />}
            {fila && (
              <div className="k-anterior-proxima" role="group" aria-label={`Fila de origem: Medições › Fila, ${fila.posicao} de ${fila.total}`}>
                <span className="k-anterior-proxima__posicao">{fila.posicao} de {fila.total} · Fila</span>
                <span className="k-anterior-proxima__setas">{setaFila(fila.anterior, "esquerda", "Anterior")}{setaFila(fila.proxima, "direita", "Próxima")}</span>
              </div>
            )}
            {itensMenu.length > 0 && <MaisAcoes itens={itensMenu} desligado={salvando} />}
          </div>
        )}
      </div>
    </section>
  );

  // ---------------------------------------------------------------- avisos (os criticos primeiro; tres a' vista)
  type AvisoPagina = { chave: string; tom: "ruim" | "alerta" | "info"; nome: string; texto: ReactNode; acoes?: ReactNode };
  const avisos: AvisoPagina[] = [];
  const botaoPasso = (n: number, texto: string, cheio = false, secao = `passo-${n}`) => (
    <Link className={`k-botao k-botao--pequeno ${cheio ? "k-botao--cheio" : "k-botao--contorno"}`} para={aqui} secao={secao}
      ir={secao === "respostas" ? undefined : () => trocarPasso(n)}>{texto}</Link>
  );
  if (preso.length > 0 && podeEditar) {
    const hora = fmtHora(preso[0].envio_reservado_em!);     // o carimbo do banco, em UTC (tempo.ts)
    avisos.push({ chave: "preso", tom: "ruim", nome: "envio retido",
      texto: preso[0].envio_ja_saiu ?? `O envio do e-mail ao órgão foi iniciado às ${hora} e não foi concluído.`,
      acoes: <Botao tom="contorno" pequeno onClick={() => abrir("liberar")}>{preso[0].envio_ja_saiu ? "Concluir registro" : "Liberar o envio"}</Botao> });
  }
  pendencias.filter(a => grupo.some(x => x.id === a.medicao_id)
    && !(a.tipo === "nota_acima_da_medicao" && envioMostraAcima(a.medicao_id))).forEach((a, i) => {
    const x = grupo.find(g => g.id === a.medicao_id)!;
    const prefixo = `${tituloMedicao(x)}: `;
    const msg = (a.mensagem.startsWith(prefixo) ? a.mensagem.slice(prefixo.length) : a.mensagem).replace(/^nota (\S+)/, "Nota $1");
    const frase = grupo.length > 1 ? `${prefixo}${msg}.` : `${maiuscula(msg)}.`;
    const chave = `pendencia-${a.tipo}-${a.medicao_id}-${i}`;
    if (a.tipo === "medicao_fora_de_ordem") {
      const alvo = passos.includes(1) ? 1 : 3;
      avisos.push({ chave, tom: a.nivel === "critico" ? "ruim" : "alerta", nome: ROTULO_PENDENCIA[a.tipo], texto: frase,
        acoes: podeEditar ? <>{botaoPasso(alvo, "Corrigir o período")}
          <Botao tom="contorno" pequeno disabled={salvando}
            onClick={() => void agir(() => api(`/api/medicoes/${x.id}/periodo-confirmado`, { method: "POST" }), "Período confirmado.")}>Confirmar período</Botao></> : undefined });
      return;
    }
    avisos.push({ chave, tom: a.nivel === "critico" ? "ruim" : "alerta", nome: ROTULO_PENDENCIA[a.tipo] ?? "pendência", texto: frase,
      acoes: botaoPasso(4, ["nota_acima_da_medicao", "pagamento_antes_da_nota", "nota_fora_da_medicao"].includes(a.tipo) || !podeEditar ? "Ver as notas"
        : a.tipo === "nota_cancelada_rm" ? "Anexar o PDF da nota nova" : "Anexar o PDF da nota que falta") });
  });
  // #359: o aprovado mudou depois do espelho (o servidor compara com o espelho vigente)
  for (const x of grupo.filter(g => g.espelho_desatualizado)) {
    const nota = x.espelho_desatualizado === "nota_emitida";
    const frase = x.espelho_desatualizado === "nao_conferido" ? "não foi possível conferir o valor do espelho antigo"
      : nota ? "o aprovado mudou depois do espelho e a nota já foi emitida" : "o aprovado mudou depois do espelho";
    avisos.push({ chave: `desat-${x.id}`, tom: "alerta", nome: "espelho desatualizado",
      texto: grupo.length > 1 ? `${tituloMedicao(x)}: ${frase}.` : `${maiuscula(frase)}.`,
      acoes: botaoPasso(nota ? 4 : 3, nota ? "Ver as notas" : podeEditar ? "Gerar o espelho de novo" : "Ver o passo") });
  }
  // o boletim vigente e' de outra obra: a capa dele nao se compara com o cadastro, e a frase diz de que contrato ela e'
  grupo.filter(x => x.capa_outra_obra).forEach(x => avisos.push({ chave: `outra-obra-${x.id}`, tom: "alerta", nome: "boletim de outra obra",
    texto: grupo.length > 1 ? `${tituloMedicao(x)}: ${minuscula(x.capa_outra_obra!)}.` : `${x.capa_outra_obra}.`,
    acoes: aberta !== 2 ? botaoPasso(2, "Ver o boletim") : undefined }));
  // #286: a capa do SMO do boletim vigente diverge do cadastro; a mesma frase no par aparece uma vez so'
  const capaFrases = grupo.flatMap(x => (x.capa_divergencias ?? []).map(frase => ({ x, frase })));
  capaFrases.filter((c, i) => capaFrases.findIndex(o => o.frase === c.frase) === i).forEach(c => {
    const so = grupo.length > 1 && capaFrases.filter(o => o.frase === c.frase).length === 1;
    avisos.push({ chave: `capa-${c.frase}`, tom: "alerta", nome: "capa do boletim diferente do cadastro",
      texto: so ? `${tituloMedicao(c.x)}: ${c.frase}` : c.frase });
  });
  // #753: a medicao da MT-PAR que seguiu sem o boletim; com o passo dele aberto, o proprio passo diz
  if (aberta !== 2) {
    grupo.filter(x => x.boletim_pendente).forEach(x => avisos.push({ chave: `boletim-${x.id}`, tom: "alerta", nome: "boletim faltando",
      texto: grupo.length > 1 ? `Boletim ${x.tipo === "reajuste" ? "do" : "da"} ${minuscula(tituloMedicao(x))} não anexado.` : "Boletim não anexado.",
      acoes: botaoPasso(2, podeEditar ? "Anexar o boletim" : "Ver o passo") }));
  }
  // #841: o processo do SIGA desta medicao foi arquivado ou juntado (o servidor so' acende sem outro processo em
  // andamento e antes do recebimento): o link do protocolo novo se cola na Analise (antes da nota) ou no Envio
  grupo.filter(x => x.siga_protocolo_novo).forEach(x => {
    const alvo = atual <= 2 && passos.includes(2) ? 2 : 5;
    avisos.push({ chave: `siga-novo-${x.id}`, tom: "alerta", nome: "processo do SIGA arquivado",
      texto: grupo.length > 1 ? `${tituloMedicao(x)}: o processo do SIGA foi arquivado ou juntado.` : "O processo do SIGA foi arquivado ou juntado.",
      acoes: botaoPasso(alvo, podeEditar ? "Informar o protocolo novo" : "Ver o passo") });
  });
  // o e-mail da nota voltou: a pagina segue "Aguardando o órgão", e o sino some no clique. O par que foi no mesmo e-mail diz uma vez
  grupo.filter((x, i) => x.nota_devolvida && grupo.findIndex(o => o.nota_devolvida?.envio_id === x.nota_devolvida!.envio_id) === i).forEach(x => {
    const { envio_id, para, parcial } = x.nota_devolvida!;
    const deste = grupo.filter(o => o.nota_devolvida?.envio_id === envio_id);
    const daNota = deste.length < grupo.length ? `da nota ${x.tipo === "reajuste" ? "do" : "da"} ${minuscula(tituloMedicao(x))}` : "da nota";
    avisos.push({ chave: `nota-devolvida-${envio_id}`, tom: parcial ? "alerta" : "ruim", nome: "e-mail da nota não entregue",
      texto: `O e-mail ${daNota} ${para ? `para ${para} ` : ""}voltou sem entrega${parcial && !para ? " para ao menos um destinatário" : ""}.`,
      acoes: <>{botaoPasso(passoDasRespostas, "Ver a mensagem", false, "respostas")}
        {podeEditar && <Botao tom="contorno" pequeno onClick={() => { setAlvoReenvio(deste); abrir("reenvio"); }}>Registrar novo envio</Botao>}</> });
  });
  // a planilha/carta mandada a mais de um endereco: algum pode ter recebido, e a medicao nao volta sozinha
  grupo.filter(x => x.planilha_devolvida).forEach(x => {
    const { envio_id, para, parcial } = x.planilha_devolvida!;
    avisos.push({ chave: `planilha-devolvida-${envio_id}`, tom: parcial ? "alerta" : "ruim", nome: "e-mail da planilha não entregue",
      texto: `O e-mail da planilha ${para ? `para ${para} ` : ""}voltou sem entrega${parcial && !para ? " para ao menos um destinatário" : ""}.${podeEditar ? " Encaminhe-o pelo Outlook a quem não recebeu." : ""}`,
      acoes: botaoPasso(passoDasRespostas, "Ver a mensagem", false, "respostas") });
  });
  // o orgao mandou outro link do SIGA depois do que ja' estava ligado: o sistema nao troca sozinho (o e-mail pode citar um antigo)
  grupo.filter(x => x.siga_outro_link).forEach(x => {
    const { link, em } = x.siga_outro_link!;
    avisos.push({ chave: `siga-outro-${x.id}`, tom: "alerta", nome: "outro link do SIGA",
      texto: `${grupo.length > 1 ? `${tituloMedicao(x)}: o` : "O"} órgão mandou outro link do SIGA em ${dia(em)}. Continua valendo o processo de antes.`,
      acoes: <>
        <a className="k-botao k-botao--contorno k-botao--pequeno" href={link} target="_blank" rel="noreferrer"><IconeKit nome="externo" />Abrir o novo</a>
        {podeEditar && <Botao tom="contorno" pequeno disabled={salvando} onClick={() => void agir(() => api(`/api/siga/medicoes/${x.id}/link`,
          { method: "POST", body: JSON.stringify({ link }) }), "Processo do SIGA trocado pelo que o órgão mandou.")}>Trocar pelo novo</Botao>}
        {podeEditar && <Botao tom="contorno" pequeno disabled={salvando} onClick={() => void agir(() => api(`/api/medicoes/${x.id}/siga-link-mantido`,
          { method: "POST", body: JSON.stringify({ link }) }), "Processo do SIGA mantido.")}>Manter o de antes</Botao>}
      </> });
  });
  // o orgao respondeu e ninguem classificou: o alto da pagina diz, mesmo com o sino dispensado
  const respondeu = grupo.map(x => x.orgao_respondeu_em).filter((x): x is string => !!x).sort().at(-1) ?? null;
  if (respondeu) {
    avisos.push({ chave: "orgao-respondeu", tom: "alerta", nome: "resposta do órgão por classificar", texto: `O órgão respondeu em ${dia(respondeu)}.`,
      acoes: botaoPasso(passoDasRespostas, "Ver a resposta", false, "respostas") });
  }
  const terceiro = grupo.map(x => x.terceiro_escreveu).filter(x => !!x).sort((a, b) => a.em.localeCompare(b.em)).at(-1);
  if (terceiro) {
    avisos.push({ chave: "terceiro-escreveu", tom: "info", nome: `mensagem de ${terceiro.quem}`, texto: `${terceiro.quem} escreveu na conversa com o órgão em ${dia(terceiro.em)}.`,
      acoes: botaoPasso(passoDasRespostas, "Ver a mensagem", false, "respostas") });
  }
  // a resposta por e-mail so' entra pela conta de quem enviou: com ela parada, quem opera precisa olhar por outro caminho.
  // No par, a mesma conta vira um aviso so'
  if (podeEditar) {
    const paradas = grupo.flatMap(x => x.respostas_sem_leitura ?? []);
    paradas.filter((p, i) => paradas.findIndex(o => o.nome === p.nome && o.motivo === p.motivo && o.de === p.de) === i).forEach(({ nome, motivo, de }) => {
      const orgao = de === "orgao";
      avisos.push({ chave: `sem-leitura-${de}-${nome}-${motivo}`, tom: "ruim", nome: orgao ? "respostas do órgão sem leitura" : "resposta ao espelho sem leitura",
        texto: `${orgao ? "As respostas do órgão por e-mail não estão" : "A resposta do faturamento ao espelho não está"} entrando no sistema: ${motivo === "desativada"
          ? `a conta de ${nome}, que enviou o e-mail, foi desativada. Confira no Outlook de quem está em cópia.`
          : `a conta Microsoft de ${nome}, que enviou o e-mail, está desconectada. Confira no Outlook de quem está em cópia ou peça que a conta seja reconectada em Minha conta.`}` });
    });
  }
  avisos.sort((a, b) => (a.tom === "ruim" ? 0 : 1) - (b.tom === "ruim" ? 0 : 1));
  const avisosVistos = avisosAbertos ? avisos : avisos.slice(0, 3);
  const resto = avisos.slice(avisosVistos.length);
  const juntar = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l[l.length - 1]}` : l[0]);
  const criticos = resto.filter(a => a.tom === "ruim"), atencao = resto.filter(a => a.tom !== "ruim");
  const quais = [criticos.length ? `${criticos.length} ${criticos.length > 1 ? "críticos" : "crítico"}: ${juntar(criticos.map(a => a.nome))}` : "",
    atencao.length ? `${atencao.length} de atenção: ${juntar(atencao.map(a => a.nome))}` : ""].filter(Boolean).join("; ");
  const blocoAvisos = avisos.length > 0 && (
    <section className="k-pilha k-pilha--3" aria-label="Avisos da medição">
      {avisosVistos.map(a => <Aviso key={a.chave} tom={a.tom} linha={!a.acoes} papel={a.tom === "ruim" ? "alert" : "status"} acoes={a.acoes}>{a.texto}</Aviso>)}
      {resto.length > 0 && (
        <p className="k-texto k-texto--pequeno">
          <button type="button" className="k-link" onClick={() => setAvisosAbertos(true)}>Ver todos ({avisos.length})</button>{" "}
          <span className="k-texto-fraco">· mais {quais}</span>
        </p>
      )}
    </section>
  );

  // ---------------------------------------------------------------- abas, Resumo e Linha do tempo
  const abas = (
    <FaixaDosPassos aberto={aberta}>
      <ol className="k-passos__lista" role="tablist" aria-label="Passos da medição">
        {passos.map((n, i) => {
          const s = sit(n);
          const fechado = !abrivel(n);
          // #955 (P32): a medicao que passou da Planilha e carta ou da Analise sem elas (espelho direto): sem o visto,
          // "não feito pelo sistema"; o passo segue abrindo, para o anexo opcional depois
          const naoFeito = s === "feito" && passosNaoFeitos.includes(n);
          const dispensado = semValor && n >= 3;
          const feito = s === "feito" && (atual !== 0 || !!datas[n]) && !naoFeito && !dispensado;
          const espera = !!esperaAqui && s === "atual";
          const nome = PASSOS[n - 1];
          const comResposta = !!respondeu && n === passoDasRespostas;
          const aba = (
            <button type="button" role="tab" className="k-passos__aba" aria-selected={n === aberta} aria-controls="corpo-passo"
              aria-disabled={fechado || undefined} aria-current={s === "atual" && !espera ? "step" : undefined}
              aria-description={comResposta ? "Resposta do órgão por classificar" : undefined}
              aria-label={dispensado ? `${nome}, não se aplica` : feito ? `${nome}, feito${datas[n] ? ` em ${datas[n]}` : ""}` : naoFeito ? `${nome}, não feito pelo sistema`
                : espera ? `${nome}: aguardando a outra metade` : undefined}
              onClick={() => { if (!fechado) trocarPasso(n === atual && atual !== 0 ? null : n); }}>
              {feito ? <IconeKit nome="visto" className="k-passos__visto" />
                : espera ? <IconeKit nome="alerta" className="k-passos__espera" />
                : s === "atual" ? <span className="k-passos__marca" aria-hidden="true" /> : null}
              <span>{nome}</span>
              {comResposta && <IconeKit nome="balao" className="k-icone--16" />}
            </button>
          );
          const anterior = PASSOS[(passos[i - 1] ?? n) - 1];
          return (
            <li key={n} className={`k-passos__item${n === 6 ? " k-passos__item--leitura" : ""}`} role="presentation">
              {fechado ? <Dica texto={`Disponível após ${anterior}`} posicao="baixo">{aba}</Dica> : aba}
            </li>
          );
        })}
      </ol>
    </FaixaDosPassos>
  );
  // No Resumo vale o processo do Envio da nota, mesmo quando o da planilha continua em acompanhamento.
  const envio = processoDoEnvio(m, protocolos.dados?.protocolos ?? null, processosSiga);
  const numeroSiga = envio?.numero ?? planilha?.planilha_siga?.numero ?? m.planilha_siga?.numero ?? null;
  const proc = processosSiga && processoDa(processosSiga, m.id, numeroSiga, envio);
  const periodo = periodoTexto(vigentePlanilha?.periodo_inicio ?? m.periodo_inicio ?? null, vigentePlanilha?.periodo_fim ?? m.periodo_fim ?? null);
  const baseValores = cab ? baseDosValores(cab.percentual_lotufo_bp) : null;
  const resumo = (
    <section className="k-cartao" aria-labelledby="t-resumo">
      <header className="k-cartao__cabeca"><div className="k-cartao__titulos">
        <div className="k-cartao__titulo-linha"><h2 className="k-titulo-cartao" id="t-resumo">Resumo</h2></div>
        {baseValores && <p className="k-apoio">Valores integrais do consórcio</p>}
      </div></header>
      <div className="k-cartao__corpo">
        <dl className="k-pares k-pares--linha">
          <div className="k-pares__par"><dt className="k-pares__rotulo">Período</dt><dd className="k-pares__valor">{periodo ?? <span className="k-vazio-valor">—</span>}</dd></div>
          {diferenca !== null && valor !== null && (
            <div className="k-pares__par"><dt className="k-pares__rotulo">Diferença</dt><dd className="k-pares__valor">
              <span className={`k-num${difRuim ? " k-num--negativo" : ""}`}>{brl(diferenca)} · {percentual(diferenca, valor)}</span>
              {aceita ? <> <Dica texto={`Motivo: ${aceita.justificativa}`} alinhar="fim"><span className="k-selo k-selo--neutro k-selo--pequeno" tabIndex={0}>aceita</span></Dica></>
                : seloDif && <> {seloDif}</>}
            </dd></div>
          )}
          {processosSiga !== null && (comSiga || proc) && (
            <div className="k-pares__par"><dt className="k-pares__rotulo">Processo no SIGA</dt><dd className="k-pares__valor">
              {proc ? <>
                <Link className="k-link" para={{ tela: "siga" }} busca={{ processo: String(proc.id) }}>{proc.numero ?? proc.codigo ?? `Processo ${proc.id}`}</Link><br />
                <span className="k-texto k-texto--pequeno k-texto-fraco">{proc.setor}{proc.encerrado ? " · encerrado" : proc.dias_uteis !== null ? ` · no setor atual há ${diasUteis(proc.dias_uteis)}` : ""}</span>
              </> : envio?.codigo ?? numeroSiga ?? <span className="k-vazio-valor">—</span>}
            </dd></div>
          )}
          {reajusteDoProjeto && (
            <div className="k-pares__par"><dt className="k-pares__rotulo">Reajuste</dt><dd className="k-pares__valor">
              <Link className="k-link" para={{ tela: "medicao", obra: contratoId, id: reajusteDoProjeto.id }}>
                {reajusteDoProjeto.valor_protocolado_centavos !== null ? brl(reajusteDoProjeto.valor_protocolado_centavos) : `${reajusteDoProjeto.numero}ª de reajuste`}
              </Link>
              {reajusteDoProjeto.data_base_mes ? ` · data-base ${fmtCompetencia(reajusteDoProjeto.data_base_mes)}` : ""}
            </dd></div>
          )}
          {m.final === 1 && <div className="k-pares__par"><dt className="k-pares__rotulo">Medição final</dt><dd className="k-pares__valor"><Selo tom="info" pequeno>Medição final</Selo></dd></div>}
        </dl>
      </div>
    </section>
  );
  const linhaDoTempo = <LinhaDoTempo eventos={eventos} aberto={tempoAberto} aoAbrir={() => setTempoAberto(true)} />;
  const topo = (naoRecarregou || (erro && painel === null)) && <>
    {naoRecarregou && (
      <Aviso tom="alerta" titulo={NAO_RECARREGOU[naoRecarregou].titulo}
        acoes={<Botao tom="contorno" pequeno onClick={() => void recarregar({ gravou: naoRecarregou === "gravado" })}>Recarregar a página</Botao>}>
        {NAO_RECARREGOU[naoRecarregou].texto}
      </Aviso>
    )}
    {erro && painel === null && <RecusaDoDesfazer frase={erro} tentar={tentarDesfazer} />}
  </>;
  const grade = (corpoDoPasso: ReactNode, lado: ReactNode) => (
    <div className="k-grade k-grade--principal">
      <section className="k-cartao k-grade__principal" aria-label="Passos">
        {abas}
        <PainelDoPasso aberta={aberta} posicao={passos.indexOf(aberta)} desligado={passoDesligado}>{corpoDoPasso}</PainelDoPasso>
      </section>
      <aside className="k-grade__lado k-pilha k-pilha--6">{lado}{linhaDoTempo}</aside>
    </div>
  );

  return (
    <div className="medicao-pagina">
      {cabecalho(titulo, [noOrgao && noOrgao !== m.numero ? `${noOrgao}ª no órgão` : null,
        m.competencia ? `competência ${competenciaPorExtenso(m.competencia)}` : null].filter(Boolean).join(" · ") || null)}
      <div className="k-pilha k-pilha--6">
        {faixa}
        {topo}
        {blocoAvisos}
        {envioAberto ? (
          <EnvioNotaTa envios={envios.envios} erro={envios.erro} medicaoId={m.id} outras={envios.outros} podeEditar={podeEditar}
            versaoDocs={versaoNotas + versaoFrc} recarregarEnvios={envios.carregar} aoAnexarItem={() => setVersaoFrc(v => v + 1)}
            aoMudar={aviso => { setErro(""); if (aviso) mostrar(typeof aviso === "string" ? { titulo: aviso } : aviso); return recarregar(); }}
            pronta={pronta} aoSemAOutra={() => abrir("sozinha")} aoIrNotas={() => trocarPasso(4)} comSiga={comSiga}>
            {(email, anexos) => grade(<>{email}{respostas}</>, anexos ? <fieldset className="k-form__trava" disabled={passoDesligado}>{anexos}</fieldset> : resumo)}
          </EnvioNotaTa>
        ) : grade(<>{corpo(aberta)}{respostas}</>, resumo)}
      </div>

      {/* as janelas dos atos (Mais acoes): a Janela do kit vai por portal para a casca */}
      {(painel === "protocolado" || painel === "atestado") && (
        <JanelaCorrigirValor m={m} campo={painel} metades={doPar ? grupo : undefined} titulo={titulo} obra={obraTexto}
          salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
      )}
      {(painel === "cancelada" || painel === "desistida") && (
        <JanelaCancelarOuDesistir m={m} estado={painel} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
      )}
      {painel === "final" && <JanelaFinal m={m} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />}
      {painel === "desfinal" && <JanelaDesmarcarFinal m={m} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />}
      {/* a revisao por enviar impede o boletim: diz antes de a pessoa preencher, com o caminho */}
      {painel === "boletim" && revisao === "pendente" && (
        <Janela titulo="Registrar boletim" largura="media" aoFechar={fechar} texto={`${obraTexto} · ${titulo}`}
          pe={<><Botao onClick={fechar}>Fechar</Botao><Botao tom="cheio" onClick={() => { fechar(); trocarPasso(1); }}>Ir à Planilha e carta</Botao></>}>
          <Aviso tom="alerta">{`A ${vigentePlanilha ? rotuloVersao(vigentePlanilha.versao).toLowerCase() : "revisão"} da planilha foi registrada e não foi ao órgão. Envie-a ou, se foi engano, volte à versão enviada.`}</Aviso>
        </Janela>
      )}
      {painel === "boletim" && revisao !== "pendente" && <JanelaBoletim m={m} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />}
      {painel === "diferenca" && <JanelaAceiteDiferenca m={m} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />}
      {painel === "recebimento" && alvoRecebimento && (
        <JanelaRecebimento m={alvoRecebimento} doPar={doPar} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
      )}
      {painel === "sozinha" && pronta && (
        <JanelaSemAOutra pronta={pronta} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
      )}
      {painel === "liberar" && preso.length > 0 && (
        <JanelaLiberarEnvio titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro}
          envios={preso.map(e => ({ tabela: "protocolos" as const, id: e.protocolo_id!, quem: e.reservado_por, jaSaiu: e.envio_ja_saiu, descricao: preso.length > 1 ? e.descricao : undefined }))} />
      )}
      {painel === "reenvio" && (
        <RegistrarFora reprotocolo={{ contratoId, medicoes: alvoReenvio, medicaoId: m.id }} comSiga={comSiga}
          aoRecarregar={recarregar} aoFechar={fechar} aoFeito={() => { fechar(); recarregar(); }} />
      )}
      {painel === "ancoras" && <JanelaAncoras aoFechar={fechar} />}
      {painel === "reajuste" && (
        <JanelaReajusteAtrasado m={m} contratoId={contratoId} titulo={titulo} obra={obraTexto} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
      )}
    </div>
  );
}

/** "01/10 a 31/10/2026": o ano so' no fim quando os dois estao no mesmo ano. */
function periodoTexto(inicio: string | null, fim: string | null): string | null {
  const ini = inicio ? fmtDataPura(inicio.slice(0, 10)) : null, f = fim ? fmtDataPura(fim.slice(0, 10)) : null;
  if (!ini || !f) return null;
  return `${ini.slice(6) === f.slice(6) ? ini.slice(0, 5) : ini} a ${f}`;
}

/** O lugar das setas da Fila enquanto ela nao chega: a mesma forma, invisivel e fora do teclado e do leitor de tela. */
function LugarDasSetas() {
  return (
    <div className="k-anterior-proxima" aria-hidden="true" style={{ visibility: "hidden" }}>
      <span className="k-anterior-proxima__posicao">00 de 00 · Fila</span>
      <span className="k-anterior-proxima__setas">
        {(["esquerda", "direita"] as const).map(lado => (
          <span key={lado} className="k-botao k-botao--contorno k-botao--pequeno k-botao--icone k-anterior-proxima__seta"><IconeKit nome={lado} /></span>
        ))}
      </span>
    </div>
  );
}

/** A Linha do tempo (.k-linha-tempo), do mais recente para o mais antigo: seis a' vista e "Ver todos (N)". */
function LinhaDoTempo({ eventos, aberto, aoAbrir }: { eventos: Evento[]; aberto: boolean; aoAbrir: () => void }) {
  const lista = [...eventos].reverse();
  const vistos = aberto ? lista : lista.slice(0, 6);
  return (
    <section className="k-cartao" aria-labelledby="t-tempo">
      <header className="k-cartao__cabeca"><div className="k-cartao__titulos">
        <div className="k-cartao__titulo-linha"><h2 className="k-titulo-cartao" id="t-tempo">Linha do tempo</h2></div>
      </div></header>
      <div className="k-cartao__corpo">
        {lista.length === 0 ? <p className="k-linha-tempo__vazio">—</p> : <>
          <ol className="k-linha-tempo">
            {vistos.map((e, i) => {
              const icone = ICONE_DO_EVENTO.find(([re]) => re.test(e.texto))?.[1] ?? "feito";
              return (
                <li key={i} className="k-linha-tempo__item">
                  <span className="k-linha-tempo__marca"><span className="k-linha-tempo__bola"><span className="k-linha-tempo__miolo"><IconeKit nome={icone} /></span></span><span className="k-linha-tempo__fio" /></span>
                  <div className="k-linha-tempo__texto">
                    <div className="k-linha-tempo__linha">
                      <p className="k-linha-tempo__evento">{semRSOrfao(e.texto)}</p>
                      <time className="k-linha-tempo__quando" dateTime={e.data}>{dia(e.data)?.slice(0, 10)}</time>
                    </div>
                    {e.detalhe && <p className="k-linha-tempo__detalhe">{`“${e.detalhe}”`}</p>}
                    {e.href && <p className="k-linha-tempo__detalhe"><a className="k-link" href={e.href} target="_blank" rel="noopener noreferrer">{e.rotulo ?? "Ver o boletim"}</a></p>}
                  </div>
                </li>
              );
            })}
          </ol>
          {lista.length > 6 && !aberto && (
            <div className="k-linha-tempo__pe"><button type="button" className="k-link" onClick={aoAbrir}>Ver todos ({lista.length})</button></div>
          )}
        </>}
      </div>
    </section>
  );
}

/** A pagina em esqueleto enquanto a medicao nao chega (prototipo, esqueleto()). */
function EsqueletoDaMedicao() {
  return (
    <div className="medicao-pagina" aria-busy="true">
      <p className="k-so-leitor" role="status">Carregando a medição…</p>
      <div className="k-cabeca-pagina">
        <nav className="k-caminho" aria-label="Caminho"><ol className="k-caminho__lista">
          <li className="k-caminho__trecho"><Link className="k-caminho__link" para={{ tela: "obras" }}>Obras</Link><IconeKit nome="direita" className="k-icone--16 k-caminho__seta" /></li>
        </ol></nav>
        <Esqueleto forma="titulo" />
      </div>
      <div className="k-pilha k-pilha--6">
        <section className="k-cartao"><div className="k-pilha k-pilha--linha k-pilha--separada k-pilha--6">
          <div className="k-pilha k-pilha--1"><Esqueleto forma="titulo" /><Esqueleto forma="rotulo" /></div>
          <div className="k-pilha k-pilha--1"><Esqueleto forma="numero" /><Esqueleto forma="numero" /></div>
          <div className="k-pilha k-pilha--linha k-pilha--3"><Esqueleto forma="selo" /><Esqueleto forma="botao" /></div>
        </div></section>
        <div className="k-grade k-grade--principal">
          <section className="k-cartao k-grade__principal"><div className="k-pilha k-pilha--4">
            <div className="k-pilha k-pilha--linha k-pilha--4">{[1, 2, 3, 4, 5].map(i => <Esqueleto key={i} forma="selo" />)}</div>
            <Esqueleto forma="medio" /><Esqueleto forma="icone" /><Esqueleto forma="longo" /><Esqueleto forma="longo" /><Esqueleto forma="botao" />
          </div></section>
          <aside className="k-grade__lado k-pilha k-pilha--6">
            <section className="k-cartao"><Esqueleto forma="titulo" /><Esqueleto forma="longo" /><Esqueleto forma="medio" /><Esqueleto forma="medio" /></section>
            <section className="k-cartao"><Esqueleto forma="titulo" />
              <ul className="k-esqueleto-lista">{[1, 2, 3].map(i => (
                <li key={i} className="k-esqueleto-lista__item"><Esqueleto forma="redondo" /><span className="k-esqueleto-lista__textos"><Esqueleto forma="medio" /><Esqueleto forma="curto" /></span></li>
              ))}</ul>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}

/** A fileira dos passos (.k-passos): so' rola de lado quando os passos nao cabem (data-estado="rola"). Cabendo, nao e'
 *  caixa de rolagem: antes ela era sempre (overflow-x: auto), o navegador a deixava rolar tambem na vertical por causa da
 *  dica do passo fechado, que abre por baixo, e a roda do mouse ou a busca da pagina subiam os nomes para fora da vista
 *  (06/12/2026). A conta usa a borda do ultimo passo, nao o scrollWidth, que contaria a dica. */
/** O corpo do passo aberto (#1009): o passo que vem depois entra pela direita, o de antes pela esquerda
 *  ([data-direcao], kit.css). Ao abrir a pagina, parado. `desligado`: nada nele age (a trava do kit). */
function PainelDoPasso({ aberta, posicao, desligado, children }: { aberta: number; posicao: number; desligado: boolean; children: ReactNode }) {
  const direcao = useDirecao(posicao);
  const atual = useRef<HTMLDivElement>(null);
  const saindo = useRef<HTMLDivElement>(null);
  // o corpo velho sai para o outro lado enquanto o novo entra (#1004): sai no __saindo, por cima do novo
  useSaidaDoPasso(atual, saindo, aberta, direcao);
  return (
    <div className="k-passos__palco">
      <div key={aberta} ref={atual} className="k-passos__painel k-pilha k-pilha--6" id="corpo-passo" role="tabpanel" aria-label={PASSOS[aberta - 1]}
        data-direcao={direcao}>
        <fieldset className="k-form__trava" disabled={desligado}>
          <div id={`passo-${aberta}`} className="k-pilha k-pilha--6">{children}</div>
        </fieldset>
      </div>
      <div ref={saindo} className="k-passos__saindo" aria-hidden="true" />
    </div>
  );
}

/** `aberto`: o passo aberto, para o sublinhado deslizar ate' ele (#1009). */
export function FaixaDosPassos({ aberto, children }: { aberto?: number; children: ReactNode }) {
  const faixa = useRef<HTMLDivElement>(null);
  const lista = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { lista.current = faixa.current?.firstElementChild as HTMLElement | null; });
  useMarcaDeslizante(lista, aberto);
  const [rola, setRola] = useState(false);
  const medir = useCallback(() => {
    const el = faixa.current;
    const lista = el?.firstElementChild as HTMLElement | null;
    const ultimo = lista?.lastElementChild as HTMLElement | null;
    if (!el || !lista || !ultimo) return;
    const r = ultimo.getBoundingClientRect().right - lista.getBoundingClientRect().left > el.clientWidth + 1;
    setRola(a => (a === r ? a : r));
  }, []);
  // a cada desenho (passo que vira feito ganha o visto, o seguinte a marca): antes da pintura, sem piscar vazando
  useLayoutEffect(medir);
  // a fileira e cada passo mudando de largura sem novo desenho (janela, fonte que chega depois)
  useEffect(() => {
    const el = faixa.current;
    window.addEventListener("resize", medir);
    void document.fonts?.ready.then(medir);
    // jsdom (testes) nao tem ResizeObserver: la' a medicao a cada desenho basta
    if (!el || typeof ResizeObserver === "undefined") return () => window.removeEventListener("resize", medir);
    const observador = new ResizeObserver(medir);
    observador.observe(el);
    for (const item of Array.from(el.querySelectorAll("li"))) observador.observe(item);
    return () => { observador.disconnect(); window.removeEventListener("resize", medir); };
  }, [medir]);
  return <div ref={faixa} className="k-passos" data-estado={rola ? "rola" : undefined}>{children}</div>;
}
