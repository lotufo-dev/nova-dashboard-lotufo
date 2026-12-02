import { useCallback, useEffect, useRef, useState } from "react";
import type { Aviso } from "./Alertas";
import CaixaAviso from "./CaixaAviso";
import { api, mensagemDeErro } from "./api";
import { baseDosValores } from "./formato";
import Espelho, { type Referencia } from "./Espelho";
import { CartaoPlanilha, type DetalhePlanilha, NovaPlanilhaCarta, revisaoPendente, type TipoPlanilha } from "./PlanilhaCarta";
import { EtapaEnvio, useEnvios } from "./EtapaEnvio";
import EnvioNotaTa from "./EnvioNotaTa";
import { usaEnvioTa } from "./envioAnexos";
import RegistrarFora from "./RegistrarFora";
import { diaMes, PASSOS, passoDe as passoDoEstado, passoInicial, passosDa, situacaoDoPasso } from "./Passos";
import PassoAnalise, { processoDa } from "./PassoAnalise";
import PassoPagamento from "./PassoPagamento";
import { FrcConsorcio } from "./Frc";
import Janela from "./Janela";
import LiberarEnvio from "./LiberarEnvio";
import type { Usuario } from "./Login";
import type { ItemAcao } from "./MaisAcoes";
import { DA_PLANILHA, eventosDaMedicao, EXCECOES, FINAIS, metadeQueEspera, PROXIMOS, rotuloDoBloco, tituloMedicao,
         type EspelhoResumo, type MedicaoBase, type ParDaMedicao } from "./medicao";
import { AceiteDiferenca, FormBoletim, PassoBoletim } from "./Boletim";
import { FormAssinadosPorFora, FormEnviarAssinados, type SituacaoAssinados, type SoReajuste } from "./AssinadosEnvio";
import { FormAssinatura, FormDesmarcarFinal, FormEstado, FormFinal, FormProtocoloManual, FormRecebimento, FormSemAOutra, FormValor, valorEditavel, type Agir } from "./MedicaoAtos";
import type { Medicao } from "./Medicoes";
import { Notas } from "./Notas";
import { ProtocolosDaMedicao, useProtocolos } from "./Protocolo";
import { AvisoTa, DeVolta, FaixaDaMedicao, LinhaDoTempoTa, MaisAcoesTa, ObraNoCaminho, PassosTa, ResumoTa, TituloDaMedicao,
         type TrechoDoCaminho } from "./MedicaoTa";
import { ROTULO_COM_QUEM, type ComQuem } from "./filaMedicoes";
import { diasUteis } from "./listaMedicoes";
import { ROTULO_ESTADO } from "./Medicoes";
import type { PainelSiga, ProcessoSiga } from "./siga";
import { ir, type Origem, type Rota, useRota } from "./rota";
import { Link } from "./Link";
import Selo from "./Selo";
import { fmtDataHora, fmtDataPura } from "./tempo";
import { useNomesDoCaminho } from "./nomesDoCaminho";
import "./etapas.css";
import "./passos.css";
import Falha from "./Falha";
import ErroCampo from "./ErroCampo";

// Pagina da obra em medicao (issue #508, aprovada em 06/11/2026): "Nª Medição + Reajuste" numa pagina so', com o
// cabecalho (obra, medicao, mes e o valor grande), a BARRA DE PASSOS -- Planilha e carta, Analise do orgao,
// Espelhos, Notas, Envio da nota e Pagamento; a MT-PAR comeca em Analise do orgao, que nela e' o passo do boletim
// (#753) -- e so' o passo da vez aberto (os feitos
// abrem no lugar dele, com a faixa para voltar). Resumo e Linha do tempo ficam abaixo. Cada acao se faz num lugar
// so', no passo onde acontece; as listas de Medicoes, o Inicio e a obra so' levam ate' aqui (#passo-N abre o passo;
// as ancoras antigas #etapa-N continuam valendo).
// #722 (montada pelo dono em 16/11/2026): a identificacao com o valor no alto e o Resumo em faixa logo abaixo; os
// passos em abas ligadas ao painel do passo aberto; a Linha do tempo na coluna ao lado (embaixo na tela estreita).

type Cabecalho = { obra: string; obra_numero?: string | null; orgao: string; instrumento: string; percentual_lotufo_bp: number;
  // #805: a sigla do contratante e a chave da pagina dele, para o caminho do topo
  contratante?: string | null; contratante_chave?: string | null };
// #925: com quem esta' e o tempo parado, da mesma leitura da lista de Medicoes (so' na leitura de uma obra)
type LinhaAndamento = { id: number; proximo_passo: string; desde: string; com_quem?: ComQuem; parada?: { dias_uteis: number | null } | null };
type Painel = "fora" | "protocolado" | "atestado" | "recebimento" | "cancelada" | "desistida" | "final" | "desfinal" | "assinatura" | "boletim" | "diferenca" | "sozinha" | "liberar" | "assinados" | "assinados_fora" | null;

// Ancoras antigas (#notas, #espelho, #protocolo e as #etapa-N do trilho de cinco setas, que ficaram em endereco
// guardado; desde a #653 nenhum link da dashboard usa as #etapa-N) abrem o passo onde a coisa mora hoje.
const SECAO_PASSO: Record<string, number> = { espelho: 3, notas: 4, protocolo: 5, "planilha-carta": 1,
  "etapa-1": 3, "etapa-2": 3, "etapa-3": 4, "etapa-4": 5, "etapa-5": 6 };

// #712 (docs/adr/0008): a pendencia sem data da medicao que nenhum passo desta pagina mostra sozinho. Vem da fila de
// avisos do servidor (a mesma da lateral da obra), que a agenda nao mostra por nao ter data. A nota maior que a
// medicao tambem aparece no passo Envio da nota (antes do protocolo): la' a caixa daqui nao se repete. As notas pagas
// que nao cobrem a medicao (depois da #714, docs/adr/0006) sao o par dela: a medicao nao vira recebida sozinha.
// A recebida a' mao com notas que nao cobrem o valor dela (docs/adr/0006) avisa aqui: a nota que falta entra pelo PDF.
const SEM_DATA_DA_MEDICAO = ["nota_cancelada_rm", "nota_acima_da_medicao", "notas_pagas_nao_cobrem",
  "recebida_notas_nao_cobrem", "medicao_fora_de_ordem"];

// `origem` fica na assinatura (o App passa a de todas as paginas); na identidade TA o caminho no alto leva de volta.
export default function MedicaoPagina({ contratoId, medicaoId, usuario }:
    { contratoId: number; medicaoId: number; usuario: Usuario; origem: Origem | null }) {
  const podeEditar = usuario.perfil === "engenharia" || usuario.perfil === "admin";
  const { secao } = useRota();
  const [cab, setCab] = useState<Cabecalho | null>(null);
  const [medicoes, setMedicoes] = useState<Medicao[] | null>(null);
  const [andamento, setAndamento] = useState<LinhaAndamento[]>([]);
  const [espelhos, setEspelhos] = useState<EspelhoResumo[]>([]);
  // issue #289: a planilha/carta e' o 1o passo so' na obra que gera a medicao pelo espelho (regra ativa)
  const [regraAtiva, setRegraAtiva] = useState(false);
  // revisao da planilha/carta registrada e nao enviada: o espelho espera o envio dela (PR #382, rodada extra)
  // so' libera o espelho depois de o cartao confirmar que nao ha' revisao pendente (issue #384)
  // a conferencia vale so' para a medicao e o estado em que o cartao a fez: trocar um dos dois a reinicia
  const [tentativa, setTentativa] = useState(0);
  const [revisaoDe, setRevisaoDe] = useState<{ chave: string; valor: "pendente" | "livre" | "falhou" } | null>(null);
  // #460 (gate Sol, PR #528): a planilha/carta so' gerada com o envio saindo pelo sistema (ou preso) nao mostra o espelho
  const [reservaDe, setReservaDe] = useState<{ chave: string; reservado: boolean } | null>(null);
  // issue #188: a execucao e o reajuste da mesma competencia (as notas dos dois, a espera e a liberacao)
  const [par, setPar] = useState<ParDaMedicao | null>(null);
  const [erro, setErro] = useState("");
  const [feito, setFeito] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [painel, setPainel] = useState<Painel>(null);
  const [alvoRecebimento, setAlvoRecebimento] = useState<Medicao | null>(null);
  // a etapa aberta no lugar da atual (clique na seta ou ancora); null = a da vez
  const [vendo, setVendo] = useState<number | null>(null);
  const [fora, setFora] = useState(false);          // #925: "Já enviei por fora", na faixa do alto do passo Envio da nota
  // #508: no passo 2, "Gerar o espelho sem o boletim" abre o formulario do espelho embaixo da resposta do orgao
  const [semBoletim, setSemBoletim] = useState(false);
  const protocolos = useProtocolos(contratoId);
  const geracao = useRef(0);
  // Notas e FRC leem o mesmo anexo: o que um anexa, o outro recarrega
  const [versaoNotas, setVersaoNotas] = useState(0);
  const [versaoFrc, setVersaoFrc] = useState(0);
  // #508: cada leitura da lista da obra relê tambem a planilha/carta da medicao (a conferencia da revisao)
  const [leituraLista, setLeituraLista] = useState(0);
  const [pendencias, setPendencias] = useState<Aviso[]>([]);
  // #925: os processos do SIGA, para o Resumo levar ao historico do processo desta medicao (quem nao ve o SIGA fica sem)
  const [processosSiga, setProcessosSiga] = useState<ProcessoSiga[] | null>(null);
  const leituraAvisos = useRef(0);

  const m = medicoes?.find(x => x.id === medicaoId) ?? null;
  // a execucao e o reajuste do mesmo numero formam a pagina "Nª Medição + Reajuste"
  // #557: so' a metade valida forma o par (como notas_envio.par()): a cancelada ou desistida fica de fora do grupo
  // (total, pagamento, envio); desde a #925 ela se acha pela aba Medicoes da obra
  const valida = (x: Medicao) => !["cancelada", "desistida"].includes(x.estado);
  const execucao = !m || m.tipo === "projeto" ? null : m.tipo === "execucao" ? m : medicoes?.find(x => x.numero === m.numero && x.tipo === "execucao" && valida(x)) ?? null;
  const reajuste = !m || m.tipo === "projeto" ? null : m.tipo === "reajuste" ? m : medicoes?.find(x => x.numero === m.numero && x.tipo === "reajuste" && valida(x)) ?? null;
  const doPar = !!execucao && !!reajuste && valida(execucao) && valida(reajuste);
  const grupo = doPar ? [execucao, reajuste] : m ? [m] : [];
  const envios = useEnvios(grupo.map(x => x.id));

  // Tudo o que a pagina le alem dos cartoes que se leem sozinhos (espelho, notas, protocolos).
  const carregar = useCallback(async () => {
    const g = geracao.current;
    const [lista, abertas, esp, duas] = await Promise.all([
      api<Medicao[]>(`/api/contratos/${contratoId}/medicoes`),
      api<LinhaAndamento[]>(`/api/medicoes/andamento?contrato_id=${contratoId}`).catch(() => []),
      api<{ espelhos: EspelhoResumo[]; regra?: { situacao: string } | null }>(`/api/contratos/${contratoId}/espelho`)
        .catch(() => ({ espelhos: [], regra: null })),
      // sem o par a pagina fica como antes (um bloco so'): a falha aqui nao derruba a medicao
      api<ParDaMedicao>(`/api/medicoes/${medicaoId}/par`).catch(() => null),
    ]);
    if (g !== geracao.current) return;
    // #712: a fila de avisos chega a' parte: a demora ou a falha dela nao segura nem derruba a pagina. So' a leitura
    // mais nova vale: a resposta atrasada de uma recarga anterior nao traz de volta o aviso ja' resolvido
    const minha = ++leituraAvisos.current;
    void api<{ avisos?: Aviso[] }>("/api/inicio").then(d => {
      if (minha === leituraAvisos.current) setPendencias((d?.avisos ?? []).filter(a => !a.data && SEM_DATA_DA_MEDICAO.includes(a.tipo)));
    }).catch(() => {});
    setMedicoes(lista); setLeituraLista(n => n + 1); setAndamento(abertas); setEspelhos(esp.espelhos ?? []); setRegraAtiva(esp.regra?.situacao === "ativa");
    setPar(duas && Array.isArray(duas.metades) ? duas : null);
  }, [contratoId, medicaoId]);

  useEffect(() => {
    geracao.current += 1;
    const g = geracao.current;
    setCab(null); setMedicoes(null); setPar(null); setPendencias([]); setErro(""); setFeito(""); setPainel(null); setVendo(null); setSemBoletim(false);
    api<Cabecalho>(`/api/contratos/${contratoId}/cabecalho`).then(c => { if (g === geracao.current) setCab(c); }).catch(() => {});
    carregar().catch(e => { if (g === geracao.current) setErro(mensagemDeErro(e)); });
    return () => { geracao.current += 1; };
  }, [contratoId, medicaoId, carregar]);

  // A ancora (#passo-5, ou as antigas #etapa-4, #notas...) abre o passo na pagina.
  useEffect(() => {
    const n = /^passo-([1-6])$/.exec(secao);
    const alvo = n ? Number(n[1]) : SECAO_PASSO[secao];
    if (alvo) setVendo(alvo);
  }, [secao]);

  // #508: a pagina le a planilha/carta (o mesmo detalhe que o cartao le) enquanto a medicao esta' nos passos dela: o
  // passo 2 mostra o envio e o SIGA, a revisao registrada e nao enviada devolve a vez ao passo 1, e o espelho espera a
  // conferencia (#384) mesmo com o cartao fora da tela. O cartao, quando aberto, avisa tambem; a ultima leitura vale.
  const comPlanilha = !!m && (m.tipo === "execucao" || m.tipo === "projeto");
  const enviada = m?.estado === "planilha_enviada" || m?.estado === "boletim_recebido";
  const gerada = m?.estado === "planilha_gerada";
  const chaveRevisao = m ? `${m.id}:${m.estado}` : "";
  const [planilhaDe, setPlanilhaDe] = useState<{ chave: string; d: DetalhePlanilha } | null>(null);
  const lerPlanilha = comPlanilha && (enviada || gerada);
  // relida a cada leitura da lista da obra (toda acao recarrega a pagina)
  useEffect(() => {
    if (!lerPlanilha) return;
    let vivo = true;
    const chave = chaveRevisao;
    api<DetalhePlanilha>(`/api/medicoes/${medicaoId}`).then(d => {
      // detalhe sem as versoes nao confere nada: a conferencia fica com o cartao
      if (!vivo || !Array.isArray(d?.planilhas) || !d.envio_planilha) return;
      setPlanilhaDe({ chave, d });
      setRevisaoDe({ chave, valor: revisaoPendente(d) ? "pendente" : "livre" });
      setReservaDe({ chave, reservado: !!d.envio_planilha?.reserva });
    }).catch(() => { if (vivo) setRevisaoDe({ chave, valor: "falhou" }); });
    return () => { vivo = false; };
  }, [lerPlanilha, chaveRevisao, medicaoId, leituraLista, tentativa]);
  const planilha = planilhaDe?.chave === chaveRevisao ? planilhaDe.d : null;
  useEffect(() => {
    let vivo = true;
    api<PainelSiga>("/api/siga").then(p => { if (vivo) setProcessosSiga(p?.processos ?? []); }).catch(() => {});
    return () => { vivo = false; };
  }, [medicaoId, leituraLista]);

  // #627 (SINFRA): os documentos assinados vao ao orgao depois do boletim. No par, o ato e' da execucao (o PDF do
  // reajuste vai no mesmo e-mail); com a execucao fora do ato (protocolada, sem boletim), o do reajuste (revisao da
  // PR #635). O servidor diz se ha' o ato (familia, boletim, estado).
  const candidatosAssinados = (doPar && execucao && reajuste ? [execucao, reajuste] : m ? [m] : [])
    .filter(x => (x.boletins ?? []).some(b => b.tem_arquivo));
  const chaveAssinados = podeEditar ? candidatosAssinados.map(x => x.id).join(",") : "";
  // Issue #637: com a execucao e o reajuste disponiveis, a pessoa pode mandar so' o PDF do reajuste (`so`), pelo
  // ato do reajuste (PDFs grandes nao cabem juntos num e-mail).
  type AtoAssinados = { chave: string; id: number; s: SituacaoAssinados; so: SoReajuste | null };
  const [assinadosDe, setAssinadosDe] = useState<AtoAssinados | null>(null);
  useEffect(() => {
    if (!chaveAssinados) return;
    let vivo = true;
    void (async () => {
      let achado: AtoAssinados | null = null;
      for (const id of chaveAssinados.split(",").map(Number)) {
        const d = await api<{ envio_assinados?: SituacaoAssinados }>(`/api/medicoes/${id}`).catch(() => null);
        if (!d?.envio_assinados) continue;
        const s = d.envio_assinados;
        const antes = achado as AtoAssinados | null;
        if (antes?.s.disponivel) {       // o segundo candidato e' o reajuste do par
          if (s.disponivel) achado = { ...antes, so: { medicaoId: id, s } };
        } else if (!antes || s.disponivel) achado = { chave: chaveAssinados, id, s, so: null };
      }
      if (vivo && achado) setAssinadosDe(achado);
    })();
    return () => { vivo = false; };
  }, [chaveAssinados, leituraLista]);
  const doAto = chaveAssinados && assinadosDe?.chave === chaveAssinados ? assinadosDe : null;
  const assinados = doAto?.s ?? null;
  const alvoAssinados = doAto ? { id: doAto.id } : null;
  const soReajuste = doAto?.so ?? undefined;
  const revisao = revisaoDe?.chave === chaveRevisao ? revisaoDe.valor : "conferindo";

  // Titulo da aba do navegador: a obra e a medicao.
  
  useEffect(() => {
    document.title = `${cab?.obra ?? "Obra"} · ${m ? (doPar ? `${m.numero}ª Medição + Reajuste` : tituloMedicao(m)) : "Medição"} · grupolotufo`;
  }, [cab, m, doPar]);

  // Toda acao recarrega a pagina inteira (a medicao, a fila, os protocolos e os envios): o estado de uma etapa muda o
  // que falta nas outras. Devolve se a GRAVACAO foi aceita, como na tabela da obra.
  const recarregar = () => { void carregar().catch(() => {}); void protocolos.carregar(); void envios.carregar(); };
  const agir: Agir = async (fn, mensagemFeito) => {
    setErro(""); setFeito(""); setSalvando(true);
    let gravou = false;
    try {
      const resposta = await fn();
      gravou = true;
      if (mensagemFeito) setFeito(typeof mensagemFeito === "function" ? mensagemFeito(resposta) : mensagemFeito);
      await carregar();
      await protocolos.carregar();
      await envios.carregar();
    } catch (e) {
      setErro(gravou ? "Gravado, mas a página não recarregou — recarregue para ver o resultado."
        : mensagemDeErro(e));
    } finally { setSalvando(false); }
    return gravou;
  };

  const obra = cab?.obra ?? "Obra";
  const titulo = m ? (doPar ? `${m.numero}ª Medição + Reajuste` : tituloMedicao(m)) : "Medição";
  const linha = andamento.find(x => x.id === medicaoId);
  // issue #188: a metade pronta que espera a outra (orgao que junta); o passo da vez e' a espera
  const pronta = metadeQueEspera(par);
  const esperaAqui = pronta?.medicao_id === medicaoId ? pronta.espera : null;
  const aqui: Rota = { tela: "medicao", obra: contratoId, id: medicaoId };
  // #359: o aprovado mudou depois do espelho (o servidor compara com o espelho vigente): uma linha por medicao da
  // pagina, com o titulo dela no par, para a acao de uma nao esconder a da outra (rodada 2 da PR #474)
  const desatualizadas = grupo.filter(x => x.espelho_desatualizado);
  // #286: a capa do SMO divergente do cadastro. A mesma capa nos boletins da execucao e do reajuste (o par) diz a mesma
  // frase: aparece uma vez so', sem o titulo (como no Inicio); a frase de uma medicao so' leva o titulo dela no par
  const capaFrases = grupo.flatMap(x => (x.capa_divergencias ?? []).map(frase => ({ x, frase })));
  const capaAvisos = capaFrases.filter((c, i) => capaFrases.findIndex(o => o.frase === c.frase) === i)
    .map(c => grupo.length > 1 && capaFrases.filter(o => o.frase === c.frase).length === 1 ? `${tituloMedicao(c.x)}: ${c.frase}` : c.frase);

  // #508: a obra tem os passos "Planilha e carta" e "Análise do órgão" quando a planilha/carta e' o 1o passo da
  // medicao (execucao e projeto, regra de espelho ativa ou medicao que ja' nasceu dela) e vai ao orgao (nunca na MT-PAR)
  // #660: os passos da medicao vem do servidor (`passos`: a familia do orgao e a chave `passos_medicao` do cadastro
  // da obra); a conta daqui so' vale para a resposta sem o campo
  const temPassosPlanilha = !!m && (m.passos ? m.passos.includes(1) : comPlanilha && m.com_envio_planilha !== false
    && (regraAtiva || DA_PLANILHA.includes(m.estado) || !!m.planilha_enviada_em));
  const passos = m?.passos ?? passosDa(temPassosPlanilha);
  // #753: na MT-PAR o passo 2 e' o do boletim assinado pelo fiscal, sem planilha/carta enviada antes dele: a pessoa
  // arrasta o PDF e o servidor le o valor aprovado. O passo nao trava (a medicao segue sem boletim, com a pendencia).
  const passoBoletim = m?.boletim_modelo === "mtpar" && passos.includes(2) && !passos.includes(1);
  // quando o passo da vez muda (enviou, a nota chegou), a pagina acompanha: o clique num passo so' vale ate' la'.
  // A revisao registrada e nao enviada devolve a vez ao passo 1 (e' la' que ela sai).
  const atual = !m ? 0 : temPassosPlanilha && m.estado === "planilha_enviada" && revisao === "pendente" ? 1
    : passoDoEstado(m.estado, passos);
  // enquanto a conferencia da revisao nao volta, o passo da vez ainda nao esta' firme: a chegada dela nao descarta o
  // passo aberto pela ancora (#passo-2, #etapa-N do Inicio e do SIGA)
  const atualFirme = !(temPassosPlanilha && m?.estado === "planilha_enviada" && revisao === "conferindo");
  const atualAnterior = useRef<number | null>(null);
  useEffect(() => {
    if (!m || !atualFirme) return;
    if (atualAnterior.current !== null && atualAnterior.current !== atual) setVendo(null);
    atualAnterior.current = atual;
  }, [m, atual, atualFirme]);

  // O caminho ("Obras › SINFRA › MT-388 › Medições › 15ª Medição") e' da barra do topo (#814): a pagina so' diz os
  // nomes que ja' carregou. Aqui fica o "← origem", quando se chegou de uma tela que nao esta' no caminho (a fila de
  // Medicoes, o Inicio, o SIGA).
  useNomesDoCaminho({ obra: cab?.obra, medicao: m ? titulo : null,
    contratante: cab ? { nome: cab.contratante ?? cab.orgao, chave: cab.contratante_chave } : null });

  if (erro && !medicoes) {
    return (
      <><div className="ta-legado"><div className="pagina">
        <div className="form-inline">
          <Falha>Não foi possível abrir a medição: {erro}</Falha>
          <button type="button" className="btn" onClick={() => { setErro(""); void carregar().catch(e => setErro(mensagemDeErro(e))); }}>Tentar de novo</button>
        </div>
      </div></div></>
    );
  }
  if (!medicoes) {
    return <div className="ta-legado"><div className="pagina"><section className="cartao"><div className="vazio"><p>Carregando a medição…</p></div></section></div></div>;
  }
  if (!m) {
    return (
      <><div className="ta-legado"><div className="pagina">
        <section className="cartao"><div className="vazio">
          <p className="vazio__titulo">Esta medição não é desta obra</p>
          <p><Link className="link" para={{ tela: "obra", id: contratoId, aba: "medicoes" }}>Ver as medições de {obra}</Link></p>
        </div></section>
      </div></div></>
    );
  }

  const sit = (n: number) => situacaoDoPasso(n, atual);
  // passo fora da barra desta obra (ancora antiga, MT-PAR) abre o primeiro dela
  // #925: o passo futuro nao abre (a ancora para ele cai no passo da vez); so' a metade pronta do par abre o Envio
  const abrivel = (n: number) => sit(n) !== "futuro" || (n === 5 && !!pronta);
  const aberta = vendo !== null && passos.includes(vendo) && abrivel(vendo) ? vendo : passoInicial(atual, !!m.nota_emitida_em, passos);
  const metades = par?.metades.length === 2 ? par.metades : [];
  const medicaoDa = (id: number) => medicoes.find(x => x.id === id);
  // #208: o misto que ficou vigente para outra medicao (superado para esta) nao e' o espelho desta
  const espVigente = espelhos.find(e => e.situacao === "vigente" && e.medicoes.some(x => x.id === m.id && !x.superado));
  const abrir = (p: Painel) => { setErro(""); setFeito(""); setPainel(p); };
  const fechar = () => { setPainel(null); setAlvoRecebimento(null); };
  const lib = par?.metades.find(x => x.medicao_id === m.id)?.liberacao;
  // a liberacao vem da auditoria, como as edicoes de valor (mesmo formato de data): entra na linha do tempo junto delas
  const base: MedicaoBase = m;
  const comLiberacao: MedicaoBase = lib ? { ...base, edicoes_valor: [...(base.edicoes_valor ?? []), { data: lib.em,
    texto: `Envio liberado sem ${m.tipo === "execucao" ? "o reajuste" : "a medição"}${lib.por ? ` por ${lib.por}` : ""}. `
      + `Justificativa: “${lib.justificativa ?? ""}”` }] } : m;
  const eventos = eventosDaMedicao(comLiberacao, espelhos, protocolos.dados?.protocolos ?? []);
  const registrados = m.protocolos.filter(p => !p.protocolo_id);

  // Mais acoes: so' o que nao e' de uma etapa
  const preso = (envios.envios ?? []).filter(e => e.protocolo_id !== null && !!e.envio_reservado_em);
  // #290: o boletim do orgao (spec §2.1 passo 3) vem depois do envio da planilha/carta; na planilha enviada ele mora
  // no passo 2 ("Aprovou a medição", #508), nos outros estados (prevista do fluxo antigo, glosa depois do espelho, a
  // obra sem o passo 2) em Mais acoes. Com revisao registrada e nao enviada a vez volta ao passo 1 e o passo 2 nao
  // abre: o boletim (o orgao pode aprovar a versao que recebeu) volta a Mais acoes (revisor, PR #553). A assinatura
  // do DocuSign e' a do boletim: so' aparece depois dele.
  const comBoletim = (m.boletins ?? []).some(b => b.tem_arquivo);
  // #753: na MT-PAR o boletim mora sempre no passo dele (tambem o boletim novo, depois do espelho)
  const boletimNaEtapa = passoBoletim || (podeEditar && m.estado === "planilha_enviada" && temPassosPlanilha && atual === 2);
  const podeBoletim = podeEditar && !EXCECOES.includes(m.estado) && m.estado !== "planilha_gerada";
  // #286: tambem a capa do SMO divergente do cadastro, que se aceita pelo mesmo ato
  const diferencaAAceitar = comBoletim && !EXCECOES.includes(m.estado) && !m.diferenca_aceita
    && m.valor_atestado_centavos !== null && m.valor_protocolado_centavos !== null
    && (m.valor_atestado_centavos < m.valor_protocolado_centavos || (m.capa_divergencias ?? []).length > 0);
  // #925 (aprovado pelo dono em 01/12/2026): "Mais ações" fica so' com as excecoes. O boletim, a assinatura e os
  // assinados moram no passo Analise do orgao (os dois ultimos depois do boletim); so' a obra sem esse passo os acha aqui.
  // a revisao registrada e nao enviada devolve a vez ao passo 1: o passo 2 nao abre, e o boletim (o orgao pode aprovar
  // a versao que recebeu) volta para ca' (revisor, PR #553)
  const semPasso2 = !passos.includes(2) || situacaoDoPasso(2, atual) === "futuro";
  // #925: o Pagamento e' so' leitura; o recebimento a' mao (so' do admin, docs/adr/0006) e' excecao e vem para ca'
  // no par com uma metade ja' recebida a pagina pode estar no passo 7: a outra metade ainda se recebe aqui
  const recebiveis = usuario.perfil === "admin" && atual >= 6
    ? grupo.filter(x => (PROXIMOS[x.estado] ?? []).includes("recebida") || x.recebe_sem_protocolo) : [];
  const atosDoBoletim: ItemAcao[] = [
    ...(podeBoletim && !boletimNaEtapa ? [{ id: "boletim", rotulo: comBoletim ? "Registrar boletim novo" : "Registrar boletim" }] : []),
    ...(!EXCECOES.includes(m.estado) && comBoletim ? [{ id: "assinatura", rotulo: "Registrar assinatura" }] : []),
    ...(assinados?.disponivel ? [{ id: "assinados", rotulo: "Enviar documentos assinados" },
      { id: "assinados_fora", rotulo: "Registrar envio dos assinados por fora" }] : []),
  ];
  const acoes: ItemAcao[] = !podeEditar ? [] : [
    ...(m.valor_atestado_centavos !== null && valorEditavel(m, "atestado", podeEditar) ? [{ id: "atestado", rotulo: "Corrigir o valor aprovado" }] : []),
    ...(semPasso2 ? atosDoBoletim : []),
    // #288: sem o passo 2 (SES, prefeituras), o aceite da diferenca do boletim mora aqui
    ...(semPasso2 && diferencaAAceitar ? [{ id: "diferenca", rotulo: "Aceitar a diferença" }] : []),
    ...recebiveis.map(x => ({ id: `receber-${x.id}`, rotulo: `Registrar recebimento${grupo.length > 1 ? (x.tipo === "reajuste" ? " do reajuste" : " da medição") : ""}` })),
    ...(m.final !== 1 && !EXCECOES.includes(m.estado) ? [{ id: "final", rotulo: "Marcar como medição final" }] : []),
    ...(m.final === 1 ? [{ id: "desfinal", rotulo: "Desmarcar a medição final" }] : []),
    ...(PROXIMOS[m.estado] ?? []).filter(e => e !== "recebida").sort((a, b) => (a === "desistida" ? -1 : b === "desistida" ? 1 : 0)).map((e, i) =>
      ({ id: e, rotulo: e === "cancelada" ? "Cancelar a medição" : "Registrar desistência", perigo: e === "cancelada", separador: i === 0 })),
    ...(preso.length > 0 ? [{ id: "liberar", rotulo: "Liberar envio preso", separador: true }] : []),
  ];
  const escolherAcao = (id: string) => {
    const x = id.startsWith("receber-") ? grupo.find(g => g.id === Number(id.slice(8))) : null;
    if (x) { setAlvoRecebimento(x); abrir("recebimento"); return; }
    abrir(id as Painel);
  };

  // ---------------------------------------------------------------- passos
  // issue #289: a planilha/carta vem antes do espelho (execucao e projeto, na obra com regra de espelho ativa; o
  // reajuste continua pelo espelho). A prevista abre o formulario dela; registrada, o cartao dela (#508: pacote do
  // envio e e-mail ao orgao) e' o passo 1 -- na MT-PAR, sem os passos 1 e 2, fica no alto do passo 3. O espelho segue
  // a planilha enviada (com ou sem o boletim da #284) ou so' gerada, sem o envio registrado (#460, decisao do dono de
  // 07/11/2026: a operacao ainda envia ao orgao por fora; segue sem boletim, com justificativa).
  // quem so' consulta continua vendo o espelho da prevista, so' para ler (sem formulario)
  const novaPlanilha = podeEditar && regraAtiva && comPlanilha && m.estado === "prevista" && !espVigente;
  // a so' gerada espera o cartao dizer que nao ha' envio saindo; a revisao dela nao conta (nunca foi enviada)
  const geradaLivre = reservaDe?.chave === chaveRevisao && !reservaDe.reservado && revisao !== "falhou";
  // so' as medicoes com cartao esperam a conferencia dele; as outras (reajuste) seguem direto pelo espelho
  const espelhoEspera = comPlanilha && ((enviada && revisao !== "livre") || (gerada && !geradaLivre));
  // #514: o total do espelho se confere com o aprovado (o boletim) de cada medicao dele; sem aprovado, com o pedido
  const referencias: Record<number, Referencia | null> = Object.fromEntries(medicoes.map(x => [x.id,
    x.valor_atestado_centavos !== null ? { valor: x.valor_atestado_centavos, fonte: "aprovado" as const }
      : x.valor_protocolado_centavos !== null ? { valor: x.valor_protocolado_centavos, fonte: "pedido" as const } : null]));
  const formEspelho = (
    <Espelho contratoId={contratoId} podeEditar={podeEditar} aoMudar={recarregar} medicao={{ id: m.id, tipo: m.tipo }} parte="espelho" referencias={referencias}
      abrirForm={podeEditar && ["prevista", "planilha_gerada", "planilha_enviada", "boletim_recebido"].includes(m.estado) && !espVigente} inicial={{ numero: m.numero, competencia: m.competencia }} />
  );
  const blocoPlanilha = (
    <>
      {novaPlanilha && (
        <NovaPlanilhaCarta contratoId={contratoId} tipo={m.tipo as TipoPlanilha} tipoFixo inicial={{ numero: m.numero, competencia: m.competencia }}
          aoRegistrar={() => { setFeito("Planilha/carta registrada."); recarregar(); }} />
      )}
      {comPlanilha && m.estado !== "prevista" && <CartaoPlanilha key={tentativa} medicaoId={m.id} estado={m.estado} podeEditar={podeEditar} aoMudar={recarregar}
        aoRevisaoPendente={p => setRevisaoDe({ chave: chaveRevisao, valor: p === null ? "falhou" : p ? "pendente" : "livre" })}
        aoEnvioReservado={r => setReservaDe({ chave: chaveRevisao, reservado: r })} />}
      {comPlanilha && (enviada || gerada) && revisao === "falhou" && (
        <Falha>Não foi possível conferir a planilha/carta.
          <button type="button" className="btn btn--pequeno" onClick={() => { setRevisaoDe(null); setTentativa(t => t + 1); }}>Tentar de novo</button></Falha>
      )}
      {/* #753: na MT-PAR nao ha' envio da planilha/carta a registrar */}
      {gerada && !espelhoEspera && !passoBoletim && <CaixaAviso nivel="atencao">Envio da planilha/carta não registrado.</CaixaAviso>}
    </>
  );
  // passo 1: a planilha/carta; a so' gerada sem o envio registrado segue para o espelho daqui mesmo (#460)
  const corpoPasso1 = (
    <section className="med-passo" id="passo-1" aria-labelledby="passo-1-titulo">
      <div className="med-quadro__cab"><h2 className="med-quadro__titulo" id="passo-1-titulo">Planilha e carta</h2></div>
      {blocoPlanilha}
      {(gerada || (m.estado === "prevista" && !novaPlanilha)) && !espelhoEspera && formEspelho}
    </section>
  );
  // passo 2: a analise do orgao; o espelho sem o boletim (#284) continua possivel, a pedido
  // #753: na MT-PAR, a planilha/carta (que nao vai ao orgao) e o boletim de cada medicao da pagina; antes do boletim,
  // o espelho so' a pedido, como nos outros orgaos
  const corpoPasso2 = passoBoletim ? (
    <section className="med-passo" id="passo-2" aria-labelledby="passo-2-titulo">
      <div className="med-quadro__cab"><h2 className="med-quadro__titulo" id="passo-2-titulo">Análise do órgão</h2></div>
      {blocoPlanilha}
      <PassoBoletim key={grupo.map(x => x.id).join("-")} ms={grupo} podeEditar={podeEditar} salvando={salvando} agir={agir} />
      {podeEditar && ["prevista", "planilha_gerada", "planilha_enviada"].includes(m.estado) && !novaPlanilha && !espelhoEspera && !espVigente && (
        semBoletim || comBoletim ? formEspelho
          : <div><button type="button" className="botao-link" onClick={() => setSemBoletim(true)}>Gerar o espelho sem o boletim</button></div>
      )}
    </section>
  ) : (
    // #925: o painel na identidade TA (PassoAnalise); o que ainda e' da antiga fica na ilha dela
    <section className="ta-medp__painel" id="passo-2" aria-labelledby="passo-2-titulo">
      <h2 className="sr-only" id="passo-2-titulo">Análise do órgão</h2>
      <PassoAnalise m={m} planilha={planilha} podeEditar={podeEditar} salvando={salvando} agir={agir}
        aoMudarSiga={() => { setFeito("Número gravado."); recarregar(); }}
        aoRevisar={() => { setRevisaoDe(null); setPlanilhaDe(null); }} />
      {comPlanilha && enviada && revisao === "falhou" && (
        <div className="ta-legado"><Falha>Não foi possível conferir a planilha/carta.
          <button type="button" className="btn btn--pequeno" onClick={() => { setRevisaoDe(null); setTentativa(t => t + 1); }}>Tentar de novo</button></Falha></div>
      )}
      {podeEditar && m.estado === "planilha_enviada" && !espelhoEspera && !espVigente && (
        <div className="ta-legado">{semBoletim ? formEspelho
          : <div><button type="button" className="botao-link" onClick={() => setSemBoletim(true)}>Gerar o espelho sem o boletim</button></div>}</div>
      )}
    </section>
  );
  // passo 3: o espelho e o envio dele ao faturamento (as etapas 1 e 2 do trilho antigo, numa so')
  const antesDoEspelho = ["prevista", ...DA_PLANILHA].includes(m.estado);
  // #514: a tabela dos espelhos com o total conferido a' esquerda; "Enviar ao faturamento" a' direita
  const corpoPasso3 = (
    <section className="med-passo" id="passo-3" aria-labelledby="passo-3-titulo">
      <div className="med-quadro__cab">
        <h2 className="med-quadro__titulo" id="passo-3-titulo">Espelhos</h2>
        {/* a data do espelho vigente (a versao mais nova desta medicao) */}
        {!novaPlanilha && !espelhoEspera && (espVigente || m.espelho_em) && <Selo situacao="feito">Gerado em {fmtDataHora(espVigente?.criado_em ?? m.espelho_em!)}</Selo>}
      </div>
      {!temPassosPlanilha && !passoBoletim && blocoPlanilha}
      {/* depois do boletim o cartao mora no passo 1: a falha da conferencia avisa aqui, onde o espelho esperaria */}
      {temPassosPlanilha && comPlanilha && enviada && revisao === "falhou" && (
        <Falha>Não foi possível conferir a planilha/carta.
          <button type="button" className="btn btn--pequeno" onClick={() => { setRevisaoDe(null); setTentativa(t => t + 1); }}>Tentar de novo</button></Falha>
      )}
      {!novaPlanilha && !espelhoEspera && (
        <div className={antesDoEspelho ? undefined : "med-duas"}>
          <section className="cartao med-painel" aria-labelledby="espelhos-titulo">
            <h3 className="sr-only" id="espelhos-titulo">Espelhos</h3>
            {formEspelho}
          </section>
          {!antesDoEspelho && (
            <section className="cartao med-painel" aria-labelledby="faturamento-titulo">
              <h3 className="med-painel__titulo" id="faturamento-titulo">Enviar ao faturamento</h3>
              <Espelho contratoId={contratoId} podeEditar={podeEditar} aoMudar={recarregar} medicao={{ id: m.id, tipo: m.tipo }} parte="faturamento" />
            </section>
          )}
        </div>
      )}
    </section>
  );
  // docs/adr/0006 (decisao de 17/11/2026): na medicao recebida, quem administra ainda anexa o PDF da nota e desfaz
  // o vinculo (o servidor recusa os outros perfis); cancelada e desistida continuam fechadas para todos
  const notasAbertas = (mx: Medicao) => !FINAIS.includes(mx.estado) || (mx.estado === "recebida" && usuario.perfil === "admin");
  // #514: a nota de cada espelho a' esquerda (soltar os PDFs) e, em consorcio, a "Fatura do consórcio" a' direita
  const notasDe = (mx: Medicao, rotulo?: string) => (
    <div className="med-duas">
      <section className="cartao med-painel" aria-label={rotulo ? `Notas fiscais: ${rotulo}` : "Notas fiscais"}>
        <h3 className="med-painel__titulo">Notas fiscais</h3>
        <Notas medicao={mx} rotulo={rotulo} podeEditar={podeEditar && notasAbertas(mx)}
          podeDesfazer={usuario.perfil === "admin" && notasAbertas(mx)}
          aoMudar={() => { recarregar(); setVersaoFrc(v => v + 1); }} />
      </section>
      <FrcConsorcio medicaoId={mx.id} podeEditar={podeEditar && !FINAIS.includes(mx.estado)} versao={versaoFrc}
        aoMudar={() => { recarregar(); setVersaoNotas(v => v + 1); }} />
    </div>
  );
  const corpoPasso4 = (
    <section className="med-passo" id="passo-4" aria-labelledby="passo-4-titulo">
      <div className="med-quadro__cab"><h2 className="med-quadro__titulo" id="passo-4-titulo">Notas</h2></div>
      <div id="notas">
        {/* issue #188: a execucao e o reajuste da mesma competencia, um bloco para cada; a nota anexada num bloco vai
            para a medicao daquele bloco, e a FRC e' da medicao do bloco */}
        {metades.length > 0 ? (
          <div className="notas-blocos">
            {metades.map(x => {
              const mx = medicaoDa(x.medicao_id);
              return mx ? (
                <section key={`${x.medicao_id}-${versaoNotas}`} className="notas-bloco" aria-label={rotuloDoBloco(mx)}>
                  {notasDe(mx, rotuloDoBloco(mx))}
                </section>
              ) : null;
            })}
          </div>
        ) : (
          <div key={versaoNotas}>{notasDe(m)}</div>
        )}
      </div>
    </section>
  );
  const corpoPasso5 = sit(5) === "feito" ? (
    <section className="med-passo" id="passo-5" aria-labelledby="passo-5-titulo">
      <div className="med-quadro__cab"><h2 className="med-quadro__titulo" id="passo-5-titulo">Envio da nota</h2></div>
      <div className="cartao med-painel">
      {/* o historico dos envios so' depois de enviada: o nº do protocolo no orgao se registra aqui, com o comprovante */}
      <ProtocolosDaMedicao semCartao contratoId={contratoId} medicaoId={m.id} dados={protocolos.dados} erro={protocolos.erro}
        carregar={protocolos.carregar} podeEditar={podeEditar} aoMudar={() => void carregar().catch(() => {})}
        vazio={registrados.length > 0 ? "" : "Nenhum envio desta medição."}>
        {registrados.map(p => (
          <p key={`reg-${p.id}`}>
            Enviada em <span className="num">{fmtDataPura(p.data)}</span>
            {p.numero_oficio ? ` · ofício ${p.numero_oficio}` : ""}{p.numero_processo ? ` · processo ${p.numero_processo}` : ""}
            {" "}<Selo>Fora do sistema</Selo>
          </p>
        ))}
        {registrados.length > 0 && <NumeroDoOrgaoFora ms={grupo.filter(x => x.protocolos.some(p => !p.protocolo_id) && !FINAIS.includes(x.estado))} junta={!!par?.junta} podeEditar={podeEditar && !FINAIS.includes(m.estado)}
          aoMudar={() => { setFeito("Número gravado."); recarregar(); }} />}
        {/* outro protocolo feito fora (reprotocolo) numa medicao ja protocolada: confere as certidoes e pede a justificativa */}
        {podeEditar && !FINAIS.includes(m.estado) && (
          <div><button type="button" id="ato-fora" className="btn btn--pequeno" disabled={salvando} onClick={() => abrir("fora")}>Registrar protocolo feito fora</button></div>
        )}
      </ProtocolosDaMedicao>
      </div>
    </section>
  ) : (
    <section className="med-passo" id="passo-5" aria-labelledby="passo-5-titulo">
      <div className="med-quadro__cab"><h2 className="med-quadro__titulo" id="passo-5-titulo">Envio da nota</h2></div>
      <EtapaEnvio medicaoId={m.id} envios={envios.envios} erro={envios.erro} recarregarEnvios={envios.carregar} podeEditar={podeEditar}
        versaoDocs={versaoNotas + versaoFrc} aoAnexarItem={() => setVersaoFrc(v => v + 1)}
        aoMudar={aviso => { setErro(""); setFeito(aviso ?? ""); recarregar(); }}
        pronta={pronta} aoSemAOutra={() => abrir("sozinha")} />
    </section>
  );
  // o valor grande do cabecalho: o da pagina (medicao + reajuste somados no par), cheio; o passo 6 mostra o mesmo
  const valores = grupo.map(x => x.valor_protocolado_centavos).filter((v): v is number => v !== null);
  const valor = valores.length > 0 ? valores.reduce((a, b) => a + b, 0) : null;
  const corpoPasso6 = (
    <PassoPagamento grupo={grupo} junta={!!par?.junta} usuario={usuario}
      protocolos={protocolos.dados?.protocolos ?? []} aqui={aqui} percentualBp={cab?.percentual_lotufo_bp ?? null} total={valor}
      aoReceber={x => { setAlvoRecebimento(x); abrir("recebimento"); }} soLeitura />
  );

  const corpo = (n: number) => {
    if (n === 5 && sit(5) === "futuro" && pronta) return corpoPasso5;   // a saida de emergencia mora na linha do envio
    if (sit(n) === "futuro") return null;
    return [corpoPasso1, corpoPasso2, corpoPasso3, corpoPasso4, corpoPasso5, corpoPasso6][n - 1];
  };
  // a data de cada passo feito, na barra
  const ultimoBoletim = (m.boletins ?? []).filter(b => b.atestado_em).at(-1);
  const datas: Record<number, string | null> = {
    1: diaMes(m.planilha_ultimo_envio_em ?? m.planilha_enviada_em), 2: diaMes(ultimoBoletim?.atestado_em ?? m.atestado_em),
    // #798: sem e-mail do sistema, o dia do envio por fora registrado na versao vigente (a mesma definicao de
    // `medicoes._datas_dos_passos`, que o Resumo das medicoes usa)
    3: diaMes(espVigente?.envio?.enviado_em ?? espVigente?.envio_externo?.enviado_em), 4: diaMes(m.nota_emitida_em),
    // #914: o dia do PRIMEIRO protocolo, o mesmo do quadro do mes e do Resumo das medicoes
    5: diaMes(m.protocolos.map(p => p.data).sort().at(0)), 6: diaMes(m.recebida_em),
  };
  // #712: a caixa da nota maior que a medicao so' sai do alto quando o passo Envio da nota esta' aberto com a
  // `ConferenciaNotas` (EtapaEnvio) e os envios CARREGADOS trazem o aviso daquela medicao: a obra sem orgao, a falha da
  // leitura e a metade do par fora de "a enviar" nao tiram a medicao dos envios sem tirar o aviso da pagina junto
  const envioAberto = aberta === 5 && sit(5) !== "feito" && (sit(5) !== "futuro" || !!pronta);
  // #925: o envio sem carta abre no desenho novo (EnvioNotaTa), com os anexos no lugar do Resumo e da Linha do tempo
  const envioTa = envioAberto && usaEnvioTa(envios.envios);
  const registraveis = (envios.envios ?? []).filter(e => e.situacao !== "bloqueado" && e.situacao !== "esperando");
  const envioMostraAcima = (medicaoId: number | null | undefined) => envioAberto
    && (envios.envios ?? []).some(e => (e.acima_da_medicao ?? []).some(x => x.medicao_id === medicaoId));
  // #514: todo passo aberto tem estrutura propria; so' o futuro (sem corpo) fica no cartao "Libera depois do passo N"
  const proprio = sit(aberta) !== "futuro" || (aberta === 5 && !!pronta);

  // #925: a faixa do alto (o passo, com quem e ha' quanto tempo, a posicao e o proximo passo); os dias e o "com quem"
  // vem do servidor, da mesma leitura da lista de Medicoes
  const comQuem = linha?.com_quem ? ROTULO_COM_QUEM[linha.com_quem] : null;
  const diasParada = linha?.parada?.dias_uteis;
  const seloFaixa = comQuem && atual >= 1 && atual <= 6
    ? `${comQuem}${diasParada === null || diasParada === undefined ? "" : diasParada === 0 ? " desde hoje" : ` há ${diasUteis(diasParada)}`}` : null;
  const passosDaConta = passos.filter(n => n < 6);
  const proximoN = passosDaConta[passosDaConta.indexOf(atual) + 1];
  const nomeFaixa = atual === 0 ? (ROTULO_ESTADO[m.estado] ?? m.estado) : atual > 6 ? "Recebida" : PASSOS[atual - 1];
  const minuscula = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
  const detalheFaixa = atual === 0 ? null
    : atual > 6 ? (datas[6] ? `Recebida em ${datas[6]}` : null)
    : atual === 6 ? (datas[5] ? `Nota enviada em ${datas[5]}` : null)
    : `Passo ${passosDaConta.indexOf(atual) + 1} de ${passosDaConta.length}`
      + (esperaAqui ? ` · ${esperaAqui.texto}` : proximoN ? ` · próximo: ${minuscula(PASSOS[proximoN - 1])}` : "");
  const tituloTa = (doPar ? `${m.numero}ª Medição e reajuste` : tituloMedicao(m)).replace(/Medição/g, "medição");
  const caminho: TrechoDoCaminho[] = [
    { rotulo: "Obras", para: { tela: "obras" } },
    ...(cab ? [{ rotulo: cab.contratante ?? cab.orgao, para: cab.contratante_chave ? { tela: "contratante" as const, chave: cab.contratante_chave } : undefined }] : []),
    { rotulo: <ObraNoCaminho obra={obra} numero={cab?.obra_numero} />, para: { tela: "obra", id: contratoId, aba: "medicoes" }, nome: obra },
    { rotulo: tituloTa },
  ];
  // o Resumo: o periodo da planilha/carta vigente (a revisao corrige o da medicao), o pedido e o aprovado da pagina
  // (somados no par) e o processo do SIGA, que leva ao historico dele
  const vigentePlanilha = planilha?.planilhas.at(-1) ?? null;
  const periodo = { inicio: vigentePlanilha?.periodo_inicio ?? m.periodo_inicio ?? null, fim: vigentePlanilha?.periodo_fim ?? m.periodo_fim ?? null };
  const aprovados = grupo.map(x => x.valor_atestado_centavos).filter((v): v is number => v !== null);
  const aprovadoDaPagina = aprovados.length > 0 ? aprovados.reduce((x, y) => x + y, 0) : null;
  const numeroSiga = planilha?.planilha_siga?.numero ?? m.planilha_siga?.numero ?? null;
  const proc = processosSiga ? processoDa(processosSiga, m.id, numeroSiga) : null;
  const processo = proc ? { id: proc.id, numero: proc.numero ?? proc.codigo ?? `Processo ${proc.id}` } : numeroSiga ? { id: null, numero: numeroSiga } : null;
  const editarPedido = valorEditavel(m, "protocolado", podeEditar) ? (
    // no par o pedido do Resumo e' a soma: o botao diz de qual metade e' o valor que ele edita
    <button type="button" disabled={salvando} onClick={() => abrir("protocolado")}>
      {`${m.valor_protocolado_centavos === null ? "Definir" : "Editar"}${doPar ? (m.tipo === "reajuste" ? " o do reajuste" : " o da medição") : ""}`}</button>
  ) : null;
  // os atos do boletim no passo Analise do orgao: o boletim (fora do passo da vez), a assinatura e os assinados
  const atosNoPasso2 = podeEditar && !semPasso2 && atosDoBoletim.length > 0 ? (
    <div className="ta-bloco" role="group" aria-label="Atos do boletim">
      <div className="ta-bloco__cab"><h3>{comBoletim ? "Depois do boletim" : "Boletim"}</h3></div>
      <div className="ta-botoes">
        {atosDoBoletim.map(a => (
          <button key={a.id} type="button" className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" disabled={salvando}
            onClick={() => abrir(a.id as Painel)}>{a.rotulo}</button>
        ))}
      </div>
    </div>
  ) : null;
  const verPasso = (n: number) => (p: Rota, o?: Parameters<typeof ir>[1]) => { setVendo(n); ir(p, o); };
  const barraDePassos = (
    <PassosTa passos={passos} atual={atual} vendo={aberta} datas={datas} espera={!!esperaAqui}
      abre={pronta && sit(5) === "futuro" ? 5 : null} aoIr={n => setVendo(n === atual && atual !== 0 ? null : n)} />
  );

  return (
    <>
      <div className="ta-medp">
        <TituloDaMedicao titulo={tituloTa} competencia={m.competencia} caminho={caminho} />
        <FaixaDaMedicao passo={nomeFaixa} selo={seloFaixa} detalhe={detalheFaixa}>
          {envioTa && podeEditar && registraveis.length > 0 && (
            <button type="button" className="ta-btn-contorno ta-btn-contorno--campo" onClick={() => setFora(true)}>Já enviei por fora</button>
          )}
          {acoes.length > 0 && <MaisAcoesTa itens={acoes} desabilitado={salvando} aoEscolher={escolherAcao} />}
        </FaixaDaMedicao>

        {/* com uma janela aberta, o erro aparece dentro dela, perto de onde se agiu */}
        <div className="ta-legado">
          {erro && painel === null && <Falha>{erro}</Falha>}
          {/* regiao viva sempre montada: o leitor de tela so' anuncia o texto que CHEGA numa regiao ja' existente */}
          <p className={feito ? "notas__ok" : "sr-only"} role="status">{feito}</p>
        </div>

        {(() => {
          const avisosDaPagina: React.ReactNode[] = [];
          for (const x of desatualizadas) {
            const nota = x.espelho_desatualizado === "nota_emitida";
            const frase = x.espelho_desatualizado === "nao_conferido" ? "não foi possível conferir o valor do espelho antigo"
              : nota ? "o aprovado mudou depois do espelho e a nota já foi emitida" : "o aprovado mudou depois do espelho";
            const comeco = grupo.length > 1 ? `${tituloMedicao(x)}: ${frase}, ` : `${frase.charAt(0).toUpperCase()}${frase.slice(1)}: `;
            avisosDaPagina.push(
              <AvisoTa key={`desat-${x.id}`}>
                {/* abre o passo tambem quando a ancora ja' e' a dele (o efeito da secao so' roda quando ela muda) */}
                {comeco}<Link para={aqui} secao={nota ? "notas" : "espelho"} ir={verPasso(nota ? 4 : 3)}>{nota ? "ver as notas" : "gere o espelho de novo"}</Link>
              </AvisoTa>);
          }
          // #286: a capa do SMO do boletim vigente diverge do cadastro; some com o cadastro corrigido ou a diferenca aceita
          capaAvisos.forEach(frase => avisosDaPagina.push(<AvisoTa key={`capa-${frase}`}>{frase}</AvisoTa>));
          // #712: a nota cancelada no RM, a nota maior que a medicao e o periodo fora de ordem; #925: o aviso traz o ato
          pendencias.filter(a => grupo.some(x => x.id === a.medicao_id)
            && !(a.tipo === "nota_acima_da_medicao" && envioMostraAcima(a.medicao_id))).forEach((a, i) => {
            const x = grupo.find(g => g.id === a.medicao_id)!;
            const titulo = `${tituloMedicao(x)}: `;
            const msg = (a.mensagem.startsWith(titulo) ? a.mensagem.slice(titulo.length) : a.mensagem).replace(/^nota (\S+)/, "NF $1");
            const chave = `pendencia-${a.tipo}-${a.medicao_id}-${i}`;
            const nivel = a.nivel === "critico" ? "critico" : "atencao";
            if (a.tipo === "medicao_fora_de_ordem") {
              const alvo = passos.includes(1) ? 1 : 3;
              const texto = grupo.length > 1 ? `${titulo}${msg}.` : `${msg.charAt(0).toUpperCase()}${msg.slice(1)}.`;
              avisosDaPagina.push(
                <AvisoTa key={chave} titulo="Período fora de ordem" nivel={nivel} acoes={podeEditar ? <>
                  <Link className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" para={aqui} secao={`passo-${alvo}`} ir={verPasso(alvo)}>Corrigir o período</Link>
                  <button type="button" className="ta-medp__btn ta-medp__btn--texto ta-medp__btn--peq" disabled={salvando}
                    onClick={() => void agir(() => api(`/api/medicoes/${x.id}/periodo-confirmado`, { method: "POST" }), "Período confirmado.")}>Está certo assim</button>
                </> : undefined}>{texto}</AvisoTa>);
              return;
            }
            const comeco = grupo.length > 1 ? `${titulo}${msg}, ` : `${msg.charAt(0).toUpperCase()}${msg.slice(1)}: `;
            avisosDaPagina.push(
              <AvisoTa key={chave} nivel={nivel}>
                {comeco}<Link para={aqui} secao="passo-4" ir={verPasso(4)}>ver as notas</Link>
              </AvisoTa>);
          });
          // #753: a medicao da MT-PAR que seguiu sem o boletim; com o passo dele aberto, o proprio passo diz
          if (aberta !== 2) {
            grupo.filter(x => x.boletim_pendente).forEach(x => avisosDaPagina.push(
              <AvisoTa key={`boletim-${x.id}`}>
                {grupo.length > 1 ? `${tituloMedicao(x)}: boletim não anexado, ` : "Boletim não anexado: "}
                <Link para={aqui} secao="passo-2" ir={verPasso(2)}>{podeEditar ? "anexe o boletim" : "ver o passo"}</Link>
              </AvisoTa>));
          }
          // #841: o processo do SIGA desta medicao foi arquivado ou juntado: falta o protocolo novo, que se cola no passo
          // de analise (antes do protocolo) ou no do protocolo
          grupo.filter(x => x.siga_protocolo_novo).forEach(x => {
            const alvo = atual <= 2 && passos.includes(2) ? 2 : 5;
            avisosDaPagina.push(
              <AvisoTa key={`siga-novo-${x.id}`}>
                {grupo.length > 1 ? `${tituloMedicao(x)}: processo do SIGA arquivado ou juntado, ` : "Processo do SIGA arquivado ou juntado: "}
                <Link para={aqui} secao={`passo-${alvo}`} ir={verPasso(alvo)}>{podeEditar ? "cole o link do protocolo novo" : "ver o passo"}</Link>
              </AvisoTa>);
          });
          return avisosDaPagina.length > 0 ? <div className="ta-medp__avisos">{avisosDaPagina}</div> : null;
        })()}

        {envioTa && envios.envios ? (
          <EnvioNotaTa envio={envios.envios[0]} outras={envios.outros} podeEditar={podeEditar} versaoDocs={versaoNotas + versaoFrc}
            recarregarEnvios={envios.carregar} aoAnexarItem={() => setVersaoFrc(v => v + 1)}
            aoMudar={aviso => { setErro(""); setFeito(aviso ?? ""); recarregar(); }}
            pronta={pronta} aoSemAOutra={() => abrir("sozinha")} aoIrNotas={() => verPasso(4)(aqui, { secao: "passo-4" })}>
            {(email, anexos) => (
              <div className="ta-medp__grade">
                <section className="ta-cartao ta-medp__passo" aria-label="Passo da medição">
                  {barraDePassos}
                  <div className="ta-medp__corpo" id="passo-5">
                    <DeVolta vendo={aberta} atual={atual} aoVoltar={() => setVendo(null)} />
                    {email}
                  </div>
                </section>
                <div className="ta-medp__lado">{anexos}</div>
              </div>
            )}
          </EnvioNotaTa>
        ) : (
        <div className="ta-medp__grade">
          <section className="ta-cartao ta-medp__passo" aria-label="Passo da medição">
            {barraDePassos}
            <div className="ta-medp__corpo">
              <DeVolta vendo={aberta} atual={atual} aoVoltar={() => setVendo(null)} />
              {/* o painel do passo aberto; o que ainda e' da identidade antiga fica na ilha dela */}
              {proprio && (aberta === 2 && !passoBoletim
                ? <div key={aberta} className="ta-medp__corpo">{corpo(aberta)}</div>
                : <div key={aberta} className="ta-legado">{corpo(aberta)}</div>)}
              {aberta === 2 && atosNoPasso2}
            </div>
          </section>
          <div className="ta-medp__lado">
            <ResumoTa periodo={periodo} pedido={valor} aprovado={aprovadoDaPagina} processo={processo} editarPedido={editarPedido}
              base={cab ? baseDosValores(cab.percentual_lotufo_bp) : null} />
            <LinhaDoTempoTa eventos={eventos} />
          </div>
        </div>
        )}
      </div>

      {/* as janelas dos atos sao da identidade antiga: moram na ilha dela (o <dialog> fica dentro da raiz `.ta`) */}
      <div className="ta-legado">
      {fora && envioTa && (
        <RegistrarFora envios={registraveis} medicaoId={m.id} aoRecarregar={() => recarregar()} aoFechar={() => setFora(false)}
          aoFeito={aviso => { setFora(false); setErro(""); setFeito(aviso); recarregar(); }} />
      )}
      {(painel === "protocolado" || painel === "atestado") && (
        <Janela titulo={painel === "protocolado" ? "Editar o valor" : "Editar o atestado"} aoFechar={fechar}>
          <FormValor m={m} campo={painel} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {(painel === "cancelada" || painel === "desistida") && (
        <Janela titulo={painel === "cancelada" ? "Cancelar a medição" : "Registrar desistência"} aoFechar={fechar}>
          <FormEstado m={m} estado={painel} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {/* F-92: medicao final (e desfazer) por formulario, no lugar de confirm/prompt do navegador */}
      {painel === "fora" && (
        <Janela titulo="Registrar protocolo feito fora do sistema" aoFechar={fechar}>
          <FormProtocoloManual contratoId={contratoId} m={m} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "final" && (
        <Janela titulo="Marcar como medição final" aoFechar={fechar}>
          <FormFinal m={m} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "boletim" && (
        <Janela titulo="Registrar boletim" aoFechar={fechar}>
          <FormBoletim m={m} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "assinatura" && (
        <Janela titulo="Registrar assinatura" aoFechar={fechar}>
          <FormAssinatura m={m} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "assinados" && assinados && alvoAssinados && (
        <Janela titulo="Enviar documentos assinados" aoFechar={fechar}>
          <FormEnviarAssinados medicaoId={alvoAssinados.id} s={assinados} salvando={salvando} agir={agir} aoFechar={fechar}
            erro={erro} aoLiberar={recarregar} soReajuste={soReajuste} />
        </Janela>
      )}
      {painel === "assinados_fora" && assinados && alvoAssinados && (
        <Janela titulo="Registrar envio dos assinados por fora" aoFechar={fechar}>
          <FormAssinadosPorFora medicaoId={alvoAssinados.id} s={assinados} salvando={salvando} agir={agir} aoFechar={fechar}
            erro={erro} aoLiberar={recarregar} soReajuste={soReajuste} />
        </Janela>
      )}
      {painel === "diferenca" && (
        <Janela titulo="Aceitar a diferença" aoFechar={fechar}>
          <AceiteDiferenca m={m} podeEditar={podeEditar} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "desfinal" && (
        <Janela titulo="Desmarcar a medição final" aoFechar={fechar}>
          <FormDesmarcarFinal m={m} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "recebimento" && alvoRecebimento && (
        <Janela titulo="Registrar recebimento" aoFechar={fechar}>
          <FormRecebimento m={alvoRecebimento} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "sozinha" && pronta && (
        <Janela titulo={pronta.tipo === "execucao" ? "Enviar a medição sem o reajuste" : "Enviar o reajuste sem a medição"} aoFechar={fechar}>
          <FormSemAOutra pronta={pronta} salvando={salvando} agir={agir} aoFechar={fechar} erro={erro} />
        </Janela>
      )}
      {painel === "liberar" && (
        <Janela titulo="Liberar envio preso" aoFechar={fechar}>
          {preso.map(e => (
            <div key={e.chave} className="pilha">
              {preso.length > 1 && <p className="med-sub">{e.descricao}</p>}
              <LiberarEnvio tabela="protocolos" id={e.protocolo_id!} aoLiberar={recarregar} />
            </div>
          ))}
        </Janela>
      )}
      </div>
    </>
  );
}


/** O nº do protocolo no orgao de um envio registrado fora do sistema: so' se digita aqui, na etapa 4. Onde o orgao
 *  junta medicao e reajuste (SINFRA, Pref. VG) o registro cobriu as duas e o numero e' um so'; onde separa (MTPAR,
 *  SES) cada medicao tem o SIGA dela, um campo por envio registrado por fora. */
function NumeroDoOrgaoFora({ ms, junta, podeEditar, aoMudar }: { ms: Medicao[]; junta: boolean; podeEditar: boolean; aoMudar: () => void }) {
  // sem medicao que ainda aceite o numero (as do grupo ja' recebidas ou canceladas), nao ha' campo: com `junta` a
  // lista vazia virava uma unidade vazia e a pagina caia ao abrir o passo
  if (ms.length === 0) return null;
  const unidades = junta ? [ms] : ms.map(x => [x]);
  return (
    <div className="pilha">
      {unidades.map(u => <CampoNumeroOrgao key={u.map(x => x.id).join("-")} ms={u} rotulo={unidades.length > 1 ? ` · ${tituloMedicao(u[0])}` : ""}
        podeEditar={podeEditar} aoMudar={aoMudar} />)}
    </div>
  );
}

function CampoNumeroOrgao({ ms, rotulo, podeEditar, aoMudar }: { ms: Medicao[]; rotulo: string; podeEditar: boolean; aoMudar: () => void }) {
  const atual = ms[0].protocolos.filter(p => !p.protocolo_id).at(-1)?.numero_processo ?? "";
  const [numero, setNumero] = useState(atual);
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const id = `numero-orgao-fora-${ms[0].id}`;
  // O botao nao fica apagado esperando o numero (issue #11): o clique diz o que falta, junto do campo.
  const [tentou, setTentou] = useState(false);
  const erroNumero = tentou && !numero.trim() ? "Informe o número do protocolo no órgão." : undefined;
  async function salvar(ev: React.FormEvent) {
    ev.preventDefault();
    setTentou(true);
    if (!numero.trim()) { document.getElementById(id)?.focus(); return; }
    setOcupado(true); setErro("");
    const gravadas: string[] = [];
    try {
      for (const x of ms) {
        await api(`/api/notas/${x.id}/numero-orgao`, { method: "POST", body: JSON.stringify({ numero: numero.trim() }) });
        gravadas.push(tituloMedicao(x));
      }
      aoMudar();
    } catch (e) {
      setErro(gravadas.length > 0 ? `${mensagemDeErro(e)} O número já ficou na ${gravadas.join(" e na ")}; salve de novo para a outra.` : mensagemDeErro(e));
      if (gravadas.length > 0) aoMudar();   // a pagina le de novo e mostra o que ja' foi gravado
    } finally { setOcupado(false); }
  }
  return (
    <form className="form-inline" onSubmit={salvar}>
      <div className="campo">
        <label className="campo__rotulo" htmlFor={id}>Nº do protocolo no órgão{rotulo}</label>
        <input id={id} name="numero_orgao" autoComplete="off" spellCheck={false} className="entrada--media" maxLength={100}
          value={numero} disabled={!podeEditar}
          {...(erroNumero ? { "aria-invalid": true as const, "aria-describedby": `${id}-erro` } : {})}
          onChange={ev => setNumero(ev.target.value)} />
        <ErroCampo id={`${id}-erro`} erro={erroNumero} />
      </div>
      {podeEditar && <button type="submit" className="btn btn--pequeno" disabled={ocupado}>{ocupado ? "Salvando…" : "Salvar"}</button>}
      {erro && <span className="notas__diverge">{erro}</span>}
    </form>
  );
}
