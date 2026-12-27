import { useRascunho } from "./rascunho";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import CampoCompetencia from "./CampoCompetencia";
import EspelhoEntradas from "./EspelhoEntradas";
import { api, ApiErro, mensagemDeErro } from "./api";
import { desfazerRegistro, RecusaDoDesfazer, type TentarDesfazer } from "./desfazerRegistro";
import { Baixar, BarraDoEnvio, FichaDoEnvio, useEnvioDeArquivo } from "./arquivosKit";
import { envioNaoConfirmado, mandarEmail, motivoDoEnvio, useDuvidaDoEmail, type DuvidaDoEmail, type SituacaoDoEmail } from "./emailAoOrgao";
import { larDoEspelho, tituloMedicao } from "./medicao";
import { brl, fmtTamanho } from "./formato";
import { Link } from "./Link";
import type { EspelhoFora, Medicao } from "./Medicoes";
// data-hora no fuso de Cuiaba (tempo.ts), e nao no do navegador; competencia em MM/AAAA
import { fmtCompetencia as competenciaBR, fmtData, fmtDataHora as dataHoraBR, fmtDataPura as dataBR, hojeLocal } from "./tempo";
import AvisoEnvioRetido, { encerraORetido, type EnvioReservadoLido } from "./AvisoEnvioRetido";
import { Girador } from "./iconesKit";
import LiberarEnvio, { envioReservado, type Reserva } from "./LiberarEnvio";
import { Aviso, Carregando, Falha, Janela, Selo, Trava, Vazio } from "./pecasKit";
import { desfazerAte, prazoDoDesfazer, useMensagem, useRetirarMensagem } from "./mensagemFlutuante";
import { useNaVista } from "./naVista";
import { mesmoArquivo, mesmoTexto, usePedidoConferido } from "./pedidoConferido";
import { Arquivo, Botao, BotaoLink, CaixaForm, Campo, EsperaLeitura, FeitoEm, Grade, LinhaLista, Lista, Nota,
         Recolhe, Recusa, Rodape, Traco } from "./medicaoKit";

// Espelho de NF (spec §3 passos 1-2), no passo Espelhos da pagina da medicao, no kit (prototipo aprovado em 03/12/2026,
// final-kit/passos.js pEspelhos e janelas.js 'faturamento' e 'espelho-fora'). A pessoa confere os valores da regra da obra;
// o sistema calcula uma linha por nota, gera os .docx e manda o e-mail ao faturamento pela conta de quem clicou, ou registra
// o envio feito fora do sistema (com Desfazer de 15 s na mensagem flutuante).

export type Entrada = { chave: string; rotulo: string; natureza: string };
type Regra = { situacao: "prova" | "ativa"; entradas: Entrada[]; saidas: number };
export type Saida = {
  chave: string; natureza: string; rotulo: string; emissor: string; municipio: string;
  valor: number; mo: number | null; material: number | null; inss: number | null; iss: number | null;
  irrf: number | null; ibs: number | null; cbs: number | null; liquido: number; nome_arquivo?: string;
};
// #284: `sem_boletim` = a medicao ja' existia antes do espelho e nao tem o boletim do orgao (so' segue com
// justificativa); `travados` = o valor que veio da medicao (aprovado do boletim, senao pedido)
export type Previa = { saidas: Saida[]; medicoes: { tipo: string; valor_centavos: number; existente: string | null; sem_boletim?: boolean }[];
  avisos: string[]; periodo: string;
  /** o que a conferencia mostrou (`espelhos._conferido`): volta na geracao, que recusa se ja' mudou (409 CONFERENCIA_MUDOU) */
  conferido?: unknown;
  /** as entradas da conta, com as que vieram da medicao no lugar dos campos vazios: sao as que o espelho guarda (centavos) */
  entradas?: Record<string, number>;
  travados?: { tipo: string; valor_centavos: number; fonte: "boletim" | "atestado" | "pedido"; opcional: boolean; sem_boletim: boolean;
    /** #955 (P16): o valor no espelho menos o travado, quando a pessoa digitou outro (nao trava); null = igual ou fora */
    diferenca_centavos?: number | null }[] };
// de onde veio o valor travado: o aprovado do boletim, o atestado digitado (vale como aprovado) ou o solicitado
const ORIGEM_TRAVADO: Record<string, string> = { boletim: "aprovado do boletim", atestado: "aprovado", pedido: "solicitado" };
export const MIN_JUSTIFICATIVA_SEM_BOLETIM = 10;    // espelhos.MIN_JUSTIFICATIVA_SEM_BOLETIM
const TETO_OBSERVACAO_EXTERNO = 500;         // espelhos.TETO_OBSERVACAO_EXTERNO
export const MIN_JUSTIFICATIVA_FORA = 10;    // espelho_fora.MIN_JUSTIFICATIVA
const TETO_JUSTIFICATIVA_FORA = 500;         // espelho_fora.TETO_JUSTIFICATIVA
const ESTADOS_ESPELHO = ["espelho_gerado", "espelho_enviado"];
// "Gerar novamente" so' ate' a emissao da nota (prototipo: "disponível até a emissão da nota")
const ANTES_DA_NOTA = ["prevista", "planilha_gerada", "planilha_enviada", "boletim_recebido", ...ESTADOS_ESPELHO];
const passouDaNota = (estado: string | undefined) => !!estado && !ANTES_DA_NOTA.includes(estado);
type ArquivoEspelho = { documento_id: number; saida: string; nome: string; tamanho: number };
type Envio = { id: number; remetente: string; para: string[]; copia: string[]; assunto: string; enviado_em: string };
// #798: o envio ao faturamento feito por fora, registrado na versao (o dia informado, sem hora)
type EnvioExterno = { enviado_em: string; observacao: string | null; registrado_em: string; registrado_por_nome: string | null };
type EspelhoDetalhe = {
  id: number; numero: number; competencia: string; versao: number; situacao: "vigente" | "substituido";
  entradas: Record<string, number>; periodo_inicio: string | null; periodo_fim: string | null;
  criado_em: string; criado_por_nome: string | null; motivo: string | null; saidas: Saida[];
  medicoes: { id: number; tipo: string; estado: string; superado?: boolean }[]; arquivos: ArquivoEspelho[]; envio: Envio | null;
  envio_externo?: EnvioExterno | null;
  /** o envio ao faturamento reservado e nao concluido (preso, ou que saiu sem o registro final) */
  reserva?: EnvioReservadoLido | null;
};
type PreviaEnvio = { para: string[]; copia: string[]; assunto: string; corpo: string;
  anexos: { nome: string; tamanho: number }[]; total: number; limite: number; avisos: string[]; aprovado_mudou?: MudouNoEnvio[] };
/** O aprovado de agora de uma medicao do espelho que sai com o de antes (`espelhos.aprovado_mudou`). */
type MudouNoEnvio = { medicao_id: number; medicao: string; aprovado_centavos: number; espelho_centavos: number };
type Mensagem = { para: string[]; copia: string[]; cco: string[]; assunto: string; corpo: string };
/** O 409 de quem confirma o que ja' mudou: a conferencia de antes (`gerar`) ou o aprovado de antes (`enviar`). */
export const conferenciaMudou = (e: unknown): e is ApiErro => e instanceof ApiErro && e.status === 409 && e.corpo?.codigo === "CONFERENCIA_MUDOU";
/** O registro do envio externo: o evento dele, que o Desfazer manda de volta, e se ele ainda se desfaz. */
type EnvioRegistrado = { desfaz?: boolean; envio_auditoria_id?: number };
/** A medicao que o espelho feito fora levou a Notas. */
type Seguiu = { id: number; tipo: string; numero: number };

/** O aprovado mudou depois do espelho (`espelhos.desatualizadas`): o de agora e o valor que o espelho leva (null no antigo). */
type AprovadoMudou = { aprovado_centavos: number; espelho_centavos: number | null };
const TIPO_DA_NATUREZA: Record<string, string> = { medicao: "execucao", projeto: "projeto", reajuste: "reajuste" };   // espelho.TIPO_POR_NATUREZA

const TIPO: Record<string, string> = { execucao: "execução", reajuste: "reajuste", projeto: "projeto" };

function paraCompetencia(mmaaaa: string): string {
  // "05/2026" -> "2026-05"; o input type=month ja entrega "2026-05"
  const m = mmaaaa.match(/^(\d{2})\/(\d{4})$/);
  return m ? `${m[2]}-${m[1]}` : mmaaaa;
}
// primeiro e ultimo dia do mes da competencia ("2026-02" -> ["2026-02-01", "2026-02-28"])
function mesCivil(comp: string): [string, string] {
  const m = comp.match(/^(\d{4})-(\d{2})$/);
  if (!m) return ["", ""];
  const ultimo = new Date(Number(m[1]), Number(m[2]), 0).getDate();
  return [`${m[1]}-${m[2]}-01`, `${m[1]}-${m[2]}-${String(ultimo).padStart(2, "0")}`];
}
// a tabela do espelho vem em reais sem o "R$" (o cabecalho diz "Valor (R$)"), como no prototipo
const reais = (c: number | null) => (c === null ? "—" : brl(c).replace(/R\$\s?/, ""));
const empresa = (s: Saida) => s.emissor.charAt(0).toUpperCase() + s.emissor.slice(1);
const temIbsCbs = (s: Saida[]) => s.some(x => x.ibs !== null || x.cbs !== null);

/** O valor de referencia de cada medicao para o total do espelho (#514): o aprovado do boletim, senao o pedido. */
export type Referencia = { valor: number; fonte: "aprovado" | "pedido" };

export type PropsEspelho = {
  contratoId: number; podeEditar: boolean;
  /** gravado: a pagina se le de novo */
  aoMudar: () => void;
  /** a recusa que o passo ja' mostra, porque a medicao mudou (o colega gerou ou enviou antes): a pagina se le de novo e, se
   *  isso tira o passo da tela, a frase vai para a mensagem flutuante, com este titulo */
  aoRecusar?: (e: unknown, titulo: string) => void;
  /** a pagina se le de novo sem que nada tenha sido gravado aqui (o aprovado que mudou por fora) */
  aoReler?: () => void;
  /** `estado` e `espelhoFora` (#1029): a medicao com o boletim recebido, ainda sem espelho, pode registrar o espelho
   *  feito fora do sistema; o registro feito aparece no passo. */
  medicao: { id: number; tipo: string; estado?: string; espelhoFora?: EspelhoFora | null };
  /** #1029: as medicoes da pagina que o espelho feito fora leva a Notas (a medicao e o par com o boletim recebido) */
  alcanceFora?: string[];
  /** Abre ja' no formulario (medicao prevista ou com boletim, sem espelho vigente). */
  abrirForm?: boolean;
  /** Numero e competencia da medicao prevista, para o formulario abrir preenchido. */
  inicial?: { numero: number; competencia: string };
  /** #514: por medicao, o valor com que o total do espelho se confere ("Igual ao aprovado"). */
  referencias?: Record<number, Referencia | null>;
  /** Antes do kit a pagina montava o espelho em duas partes; hoje o passo e' um so' (aceito para nao quebrar quem chama). */
  parte?: "espelho" | "faturamento";
  /** Passo feito (aberto depois da vez): o "Feito em …" no alto, com "Ir ao passo atual (…)". */
  feito?: boolean; atual?: string | null; aoIrAtual?: () => void;
  /** `obra`: o nome dela, no recado para quem ja' saiu da pagina. O orgao (e o contrato) no quadro "Tomador" do espelho. */
  obra?: string;
  tomador?: { orgao: string; instrumento?: string | null; medicao?: string | null } | null;
  /** O Desfazer do envio externo recusado depois de a pagina ter saido do passo (a medicao ja' foi para Notas): a frase
   *  vai para quem chama mostrar onde a pessoa esta' (`false`: a pagina tambem saiu). Com o passo aberto, aparece nele. */
  aoFalharDesfazer?: (frase: string, tentar?: TentarDesfazer) => boolean;
  /** quantos registros desta medicao foram desfeitos de fora do passo: ele le de novo, sem perder o que se digita */
  desfeitos?: number;
};

type Passo = { tipo: "lista" } | { tipo: "form" } | { tipo: "previa"; previa: Previa };
type JanelaAberta = { tipo: "faturamento"; espelho: EspelhoDetalhe; previa: PreviaEnvio } | { tipo: "fora"; espelho: EspelhoDetalhe }
  | { tipo: "espelho-fora" } | null;

export default function Espelho({ contratoId, podeEditar, aoMudar, aoRecusar, aoReler, medicao, abrirForm: abrirLogo, inicial, referencias,
  feito, atual, aoIrAtual, tomador, obra, aoFalharDesfazer, alcanceFora, desfeitos = 0 }: PropsEspelho) {
  const mensagem = useMensagem(), retirar = useRetirarMensagem(), duvida = useDuvidaDoEmail(), conferirPedido = usePedidoConferido();
  const [regra, setRegra] = useState<Regra | null | undefined>(undefined);
  const [espelhos, setEspelhos] = useState<EspelhoDetalhe[]>([]);
  // o periodo da medicao desta pagina (a planilha vigente dela), que pode cobrir mais de um mes
  const [periodoDaMedicao, setPeriodoDaMedicao] = useState<[string, string] | null>(null);
  const [aprovadoMudou, setAprovadoMudou] = useState<Record<number, AprovadoMudou>>({});
  const [avisosDoForm, setAvisosDoForm] = useState<string[]>([]);      // o que mudou desde a versao de que o formulario partiu
  const [passo, setPasso] = useState<Passo>({ tipo: "lista" });
  const [form, setForm] = useState<{ numero: string; competencia: string; entradas: Record<string, string>; motivo: string;
    periodoInicio: string; periodoFim: string }>(
    { numero: "", competencia: "", entradas: {}, motivo: "", periodoInicio: "", periodoFim: "" });
  const [erroCarga, setErroCarga] = useState("");
  const [tentando, setTentando] = useState(false);
  // a recusa do servidor perto de onde se agiu: no formulario, na conferencia, no `espelho` do botao ou no alto do passo.
  // `tentar`: o Desfazer sem resposta do servidor
  const [{ texto: recusa, espelho: recusado, tentar }, guardarRecusa] = useState<{ texto: string; espelho?: number; tentar?: TentarDesfazer }>({ texto: "" });
  const setRecusa = (texto: string, espelho?: number, tentar?: TentarDesfazer) => guardarRecusa({ texto, espelho, tentar });
  // #284: "seguir sem boletim" da medicao que ja' existia antes do espelho
  const [justificativa, setJustificativa] = useState("");
  const [erroJustificativa, setErroJustificativa] = useState<string | undefined>(undefined);
  const [janela, setJanela] = useState<JanelaAberta>(null);
  const [tentouForm, setTentouForm] = useState(false);   // o formulario tem noValidate: os erros aparecem depois do clique
  const [ocupado, setOcupado] = useState<null | "conferir" | "gerar" | "envio">(null);
  const anexo = useEnvioDeArquivo();                     // o que o orgao mandou
  const geracao = useRef(0);
  const montado = useRef(true);
  const evidencia = useRef<HTMLInputElement>(null);
  const [alvoEvidencia, setAlvoEvidencia] = useState<EspelhoDetalhe | null>(null);
  const baseForm = useRef(JSON.stringify(form));   // o formulario como abriu: so' conta como rascunho o que mudou
  useRascunho(passo.tipo !== "lista" && JSON.stringify(form) !== baseForm.current);
  useEffect(() => { montado.current = true; return () => { montado.current = false; }; }, []);

  const carregar = async () => {
    const g = geracao.current;
    const r = await api<{ regra: Regra | null; espelhos: EspelhoDetalhe[]; periodos?: Record<number, [string, string]>;
      aprovado_mudou?: Record<number, AprovadoMudou> }>(`/api/contratos/${contratoId}/espelho`);
    if (g !== geracao.current) return;
    setRegra(r.regra); setEspelhos(r.espelhos); setPeriodoDaMedicao(r.periodos?.[medicao.id] ?? null);
    setAprovadoMudou(r.aprovado_mudou ?? {}); setErroCarga("");
    return r;
  };
  /** O periodo com que o formulario abre: o da medicao, na competencia dela; sem ele (ou noutra competencia), o mes inteiro. */
  const periodoDe = (competencia: string, daMedicao = periodoDaMedicao) => (daMedicao && competencia === inicial?.competencia ? daMedicao : mesCivil(competencia));

  useEffect(() => {
    geracao.current += 1;
    const g = geracao.current;
    setRegra(undefined); setEspelhos([]); setPasso({ tipo: "lista" }); setErroCarga(""); setRecusa(""); setJanela(null);
    carregar()
      .then(r => {
        // quem so' consulta nao ganha o formulario aberto: o servidor recusaria a geracao (gate Sol, PR #528)
        if (!abrirLogo || !podeEditar || r?.regra?.situacao !== "ativa" || g !== geracao.current) return;
        // medicao prevista (do cronograma): o formulario abre com o numero e a competencia dela
        if (inicial) {
          const [pi, pf] = periodoDe(inicial.competencia, r.periodos?.[medicao.id] ?? null);
          const novo = { numero: String(inicial.numero), competencia: inicial.competencia, entradas: {}, motivo: "", periodoInicio: pi, periodoFim: pf };
          baseForm.current = JSON.stringify(novo);
          setForm(novo);
        }
        setPasso({ tipo: "form" });
      })
      .catch(e => { if (g === geracao.current) setErroCarga(mensagemDeErro(e)); });
    return () => { geracao.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contratoId]);

  useEffect(() => {
    if (desfeitos) void carregar().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desfeitos]);

  // a recusa e o arquivo que sobe nascem embaixo do espelho, que e' comprido: vem para a vista de quem clicou (a do alto do
  // passo vem sozinha: `RecusaDoDesfazer`)
  const noEspelho = useRef<HTMLDivElement>(null);
  useNaVista(passo.tipo === "lista" && recusado !== undefined && recusa, () => noEspelho.current);
  useNaVista(!!anexo.aVista || anexo.erro, () => evidencia.current?.nextElementSibling);       // a ficha, logo depois do campo de arquivo

  if (regra === undefined && !erroCarga) return <Carregando rotulo="Carregando o espelho…" />;
  if (regra === undefined) {
    // sem saber a regra, a tela nao oferece nada: o servidor decide
    return (
      <Falha titulo="Não foi possível ler o espelho." tentando={tentando}
        aoTentar={() => { setTentando(true); void carregar().catch(e => setErroCarga(mensagemDeErro(e))).finally(() => setTentando(false)); }}>
        {erroCarga}
      </Falha>
    );
  }
  // #1029: o espelho feito fora do sistema (a medicao com o boletim recebido, sem espelho do sistema)
  const podeFora = podeEditar && medicao.estado === "boletim_recebido" && !medicao.espelhoFora;
  const abrirFora = () => { setRecusa(""); setJanela({ tipo: "espelho-fora" }); };
  const espelhoForaRegistrado = (seguiram: Seguiu[], naTela: boolean) => {
    if (naTela) setJanela(null);
    baseForm.current = JSON.stringify(form);    // o formulario do espelho deixa de ser rascunho: o passo esta' feito
    setPasso({ tipo: "lista" });
    mensagem({ titulo: "Espelho feito fora do sistema registrado.",
      texto: seguiram.length > 0 ? `Em Notas: ${seguiram.map(x => tituloMedicao(x)).join(" e ")}.` : undefined });
    aoMudar();
  };
  const registroFora = medicao.espelhoFora && (
    <>
      {feito && <FeitoEm data={dataBR(medicao.espelhoFora.feito_em)} extra=" · espelho feito fora do sistema" atual={atual} aoIrAtual={aoIrAtual} />}
      <Nota>Espelho feito fora do sistema em {dataBR(medicao.espelhoFora.feito_em)}
        {medicao.espelhoFora.usuario ? `, registrado por ${medicao.espelhoFora.usuario}` : ""}: “{medicao.espelhoFora.justificativa}”.</Nota>
      <ArquivoDoEspelhoFora medicaoId={medicao.id} registro={medicao.espelhoFora} podeEditar={podeEditar} aoMudar={aoMudar} />
    </>
  );
  const janelaFora = janela?.tipo === "espelho-fora" && (
    <JanelaEspelhoFora medicaoId={medicao.id} alcance={alcanceFora ?? []} aoFechar={() => setJanela(null)} aoRegistrar={espelhoForaRegistrado} />
  );
  const botaoFora = podeFora && <Botao pequeno icone="lapis" onClick={abrirFora}>Espelho feito fora do sistema</Botao>;
  if (!regra || regra.situacao !== "ativa") {
    // a obra sem regra de espelho ativa (fluxo antigo): o "Gerar espelho" seria recusado; o espelho feito fora destrava
    return registroFora ? <div className="k-pilha k-pilha--3">{registroFora}</div>
      : <>{recusa && <Recusa>{recusa}</Recusa>}<Vazio acoes={botaoFora || undefined}>Nenhum espelho.</Vazio>{janelaFora}</>;
  }
  const entradas = regra.entradas;

  // "Gerar novamente" parte dos valores da versao vigente (centavos -> "1.234,56"): quem corrige um
  // campo nao redigita os outros nem zera uma natureza sem querer. A medicao cujo aprovado mudou depois do espelho parte
  // do aprovado de agora: com mais de um campo, eles ficam vazios para a pessoa dividir. A que ja' teve a nota emitida nao
  // entra na versao nova: o campo dela abre vazio, e o espelho dela fica como esta'.
  const brlPuro = (c: number) => brl(c).replace(/^R\$\s?/, "");
  const abrirForm = (base?: EspelhoDetalhe, mudou = aprovadoMudou) => {
    setRecusa("");
    const [pi, pf] = base?.periodo_inicio && base.periodo_fim ? [base.periodo_inicio, base.periodo_fim]
      : periodoDe(base ? base.competencia : inicial?.competencia ?? "");
    const camposDe = (tipo: string) => entradas.filter(e => TIPO_DA_NATUREZA[e.natureza] === tipo);
    const saiu = new Set((base?.medicoes ?? []).filter(m => passouDaNota(m.estado)).map(m => m.tipo));
    const mudadas = (base?.medicoes ?? []).filter(m => !m.superado && !saiu.has(m.tipo) && mudou[m.id] && camposDe(m.tipo).length > 0);
    const deAgora = Object.fromEntries(mudadas.flatMap(m => camposDe(m.tipo).map((e, _, campos) =>
      [e.chave, campos.length === 1 ? brlPuro(mudou[m.id].aprovado_centavos) : ""])));
    setAvisosDoForm(mudadas.map(m => {
      const { aprovado_centavos: agora, espelho_centavos: antes } = mudou[m.id];
      const qual = mudadas.length > 1 || base!.medicoes.length > 1 ? ` (${TIPO[m.tipo] ?? m.tipo})` : "";
      return `O aprovado mudou depois do espelho${qual}: ${antes === null ? "" : `ele leva ${brl(antes)}, e `}o aprovado agora é ${brl(agora)}.`
        + (camposDe(m.tipo).length > 1 ? " Divida o valor entre os campos." : "");
    }));
    const novo = { numero: base ? String(base.numero) : inicial ? String(inicial.numero) : "",
      competencia: base ? base.competencia : inicial?.competencia ?? "",
      entradas: Object.fromEntries(entradas.map(e => {
        const c = saiu.has(TIPO_DA_NATUREZA[e.natureza]) ? 0 : base?.entradas?.[e.chave];
        return [e.chave, deAgora[e.chave] ?? (c ? brlPuro(c) : "")];
      })), motivo: "", periodoInicio: pi, periodoFim: pf };
    baseForm.current = JSON.stringify(novo);
    setForm(novo); setTentouForm(false);
    setPasso({ tipo: "form" });
  };

  const corpoEspelho = () => {
    const comp = paraCompetencia(form.competencia);
    const [mi, mf] = mesCivil(comp);
    // so' manda o periodo quando ele nao e' o mes inteiro da competencia
    const proprio = (form.periodoInicio || form.periodoFim) && (form.periodoInicio !== mi || form.periodoFim !== mf);
    return {
      numero: Number(form.numero), competencia: comp, entradas: form.entradas,
      ...(form.motivo.trim() ? { motivo: form.motivo.trim() } : {}),
      ...(proprio ? { periodo_inicio: form.periodoInicio, periodo_fim: form.periodoFim } : {}),
    };
  };

  const erroNumero = tentouForm && !/^\d{1,3}$/.test(form.numero.trim()) ? "Informe o nº da medição (até 3 algarismos)." : undefined;
  const erroCompetencia = tentouForm && !/^\d{4}-\d{2}$/.test(paraCompetencia(form.competencia)) ? "Informe a competência (MM/AAAA)." : undefined;
  const conferir = async () => {
    setTentouForm(true);
    // o que nao vai ao servidor: numero e competencia, e o valor colado em formato invalido (o CampoValor ja' diz o erro)
    const invalido = !/^\d{1,3}$/.test(form.numero.trim()) ? "esp-numero" : !/^\d{4}-\d{2}$/.test(paraCompetencia(form.competencia)) ? "esp-competencia"
      : entradas.map(en => `esp-${en.chave}`).find(id => (document.getElementById(id) as HTMLInputElement | null)?.checkValidity() === false);
    if (invalido) { document.getElementById(invalido)?.focus(); return; }
    setRecusa(""); setJustificativa(""); setErroJustificativa(undefined); setOcupado("conferir");
    try {
      const p = await api<Previa>(`/api/contratos/${contratoId}/espelho/previa`, {
        method: "POST", body: JSON.stringify(corpoEspelho()) });
      setPasso({ tipo: "previa", previa: p });
    } catch (e) { setRecusa(mensagemDeErro(e)); } finally { setOcupado(null); }
  };

  const gerar = async () => {
    const semBoletim = passo.tipo === "previa" && passo.previa.medicoes.some(m => m.sem_boletim);
    if (semBoletim && justificativa.trim().length < MIN_JUSTIFICATIVA_SEM_BOLETIM) {
      setErroJustificativa(`Informe a justificativa (ao menos ${MIN_JUSTIFICATIVA_SEM_BOLETIM} caracteres).`);
      document.getElementById("esp-sem-boletim")?.focus();
      return;
    }
    setRecusa(""); setErroJustificativa(undefined); setOcupado("gerar");
    const url = `/api/contratos/${contratoId}/espelho`, corpo = corpoEspelho(), previa = passo.tipo === "previa" ? passo.previa : null;
    const leva = JSON.stringify({ ...corpo, ...(previa?.conferido ? { conferido: previa.conferido } : {}),
      ...(semBoletim ? { justificativa_sem_boletim: justificativa.trim() } : {}) });
    // a versao que nao estava na lista, com o que a conferencia mostrou: e' a deste clique
    const antes = new Set(espelhos.map(e => e.id)), usadas = previa?.entradas;
    const entrou = async () => {
      const x = (await api<{ espelhos: EspelhoDetalhe[] }>(url)).espelhos.find(e => !antes.has(e.id) && e.situacao === "vigente" && e.numero === corpo.numero
        && e.competencia === corpo.competencia && (e.periodo_inicio ?? form.periodoInicio) === form.periodoInicio && (e.periodo_fim ?? form.periodoFim) === form.periodoFim
        && !!usadas && entradas.every(en => (e.entradas[en.chave] ?? 0) === (usadas[en.chave] ?? 0)));
      return x && { espelho_id: x.id };
    };
    try {
      await conferirPedido<{ espelho_id: number }>(() => api<{ espelho_id: number }>(url, { method: "POST", body: leva }).catch(async (e: unknown) => {
        // o navegador repete sozinho o pedido cuja conexao caiu: a recusa do segundo pode ser o primeiro, que entrou
        const x = conferenciaMudou(e) && await entrou().catch(() => null);
        if (x) return x;
        throw e;
      }), entrou, {
        ato: "gerar", leva, formulario: true, dizer: setRecusa,
        recado: () => ({ naoDeu: `O espelho nº ${form.numero} não foi gerado`, se: `se o espelho nº ${form.numero} foi gerado`, onde: obra }),
        feito: async (_r, naTela) => {
          if (naTela) baseForm.current = JSON.stringify(form);       // gravado: nada mais a perder
          mensagem({ titulo: `Espelho nº ${form.numero} gerado.`, texto: naTela ? undefined : obra });
          await carregar().catch(() => {});
          if (naTela) setPasso({ tipo: "lista" });
          aoMudar();
        },
      });
    } catch (e) {
      setRecusa(mensagemDeErro(e));
      // a conferencia desta tela nao vale mais: volta ao formulario, com o digitado, e a pagina se le de novo
      if (conferenciaMudou(e)) { setPasso({ tipo: "form" }); void carregar().catch(() => {}); aoRecusar?.(e, "O espelho não foi gerado"); }
    } finally { setOcupado(null); }
  };

  const abrirEnvio = async (esp: EspelhoDetalhe) => {
    setRecusa(""); setOcupado("envio");
    try {
      const p = await api<PreviaEnvio>(`/api/espelhos/${esp.id}/envio`);
      setJanela({ tipo: "faturamento", espelho: esp, previa: p });
    } catch (e) { setRecusa(mensagemDeErro(e), esp.id); } finally { setOcupado(null); }
  };

  /** Da janela do envio, com o aprovado mudado: le o de agora e abre o formulario com ele. */
  const gerarDaJanela = async (esp: EspelhoDetalhe) => {
    setJanela(null);
    try {
      const r = await carregar();
      if (r) abrirForm(r.espelhos.find(e => e.id === esp.id) ?? esp, r.aprovado_mudou ?? {});
    } catch (e) { setRecusa(mensagemDeErro(e), esp.id); }
    aoReler?.();
  };

  // #1006: o fim da tarefa e' um marco (o visto com o anel) e diz o que saiu e para quem
  const enviado = (anexos: number, para: string[], naTela: boolean) => {
    if (naTela) setJanela(null);
    void carregar().catch(() => {});
    const arquivos = anexos > 0 ? `, com ${anexos === 1 ? "1 arquivo" : `${anexos} arquivos`} .docx` : "";
    mensagem({ titulo: "E-mail enviado ao faturamento.", texto: `Para ${para.join(", ")}${arquivos}.`, marco: true });
    aoMudar();
  };

  // #798: o Desfazer da mensagem flutuante (15 s). A recusa (passou o prazo, outro ato depois) aparece no passo, nunca na
  // mensagem; com a pagina ja' em Notas, vai para quem chama.
  // `envioId`: o evento que o registro devolveu; o servidor desfaz esse, e nao o que outra pessoa registrou no meio
  const desfazerFora = (esp: EspelhoDetalhe, ate: number, envioId?: number) => desfazerRegistro({
    oQue: "o registro do envio", ate, onde: [obra, tomador?.medicao ?? tituloMedicao({ numero: esp.numero, tipo: medicao.tipo })].filter(Boolean).join(", "),
    medicaoId: medicao.id, mostrar: mensagem, retirar, feito: { titulo: "Registro do envio desfeito." },
    pedir: () => api(`/api/espelhos/${esp.id}/envio-externo/desfazer`, { method: "POST",
      ...(envioId ? { body: JSON.stringify({ envio_auditoria_id: envioId }) } : {}) }),
    jaDesfeito: async () => {
      const lido = (await api<{ espelhos: EspelhoDetalhe[] }>(`/api/contratos/${contratoId}/espelho`)).espelhos.find(e => e.id === esp.id);
      return !!lido && !lido.envio_externo;
    },
    aoFalhar: (...falha) => {
      if (!montado.current) return aoFalharDesfazer?.(...falha) ?? false;
      setRecusa(falha[0], undefined, falha[1]);
      return true;
    },
    aoDesfazer: () => {
      if (montado.current) { setRecusa(""); void carregar().catch(() => {}); }
      const naTela = montado.current || (aoFalharDesfazer?.("") ?? false);
      aoMudar();
      return naTela;
    },
  });

  // #798: o envio feito por fora ficou registrado (nenhum e-mail sai)
  const foraRegistrado = (esp: EspelhoDetalhe, r: EnvioRegistrado | undefined, prazo: number, naTela: boolean) => {
    if (naTela) setJanela(null);
    setRecusa(""); duvida.resolvida();
    void carregar().catch(() => {});
    // o registro que encerrou o envio retido (ou que ja' levou a medicao a' nota emitida) nao se desfaz: sem o botao
    mensagem({ titulo: "Envio registrado.",
      ...(r?.desfaz === false ? {} : desfazerAte(prazo, () => void desfazerFora(esp, prazo, r?.envio_auditoria_id))) });
    aoMudar();
  };

  // Evidencia do orgao (spec §3 passo 1, opcional): o PDF que o orgao mandou vai para a medicao
  // da pagina; fora dela, para a casa do espelho (execucao viva). Nunca para uma medicao superada (#212).
  const anexarEvidencia = async (arquivo: File) => {
    const esp = alvoEvidencia;
    if (!esp) return;
    const alvo = esp.medicoes.some(m => m.id === medicao.id && !m.superado) ? medicao.id : larDoEspelho(esp);
    const med = esp.medicoes.find(m => m.id === alvo);
    if (!med) { setRecusa("Este espelho não tem medição em vigor para receber o anexo.", esp.id); return; }
    setRecusa("");
    const fd = new FormData();
    fd.append("arquivo", arquivo);
    await anexo.enviar<{ repetido: boolean }>(`/api/medicoes/${med.id}/documentos`, fd, undefined, { reenvia: r => ({ ...r, repetido: false }), feito: r => {
      mensagem(r.repetido ? { titulo: "Arquivo já anexado.", texto: `${arquivo.name} já estava anexado a esta medição.` }
        : { titulo: "Evidência do órgão anexada.", texto: `${arquivo.name} em: ${tituloMedicao({ numero: esp.numero, tipo: med.tipo })}.` });
      aoMudar();
    } }).catch(() => {});      // o motivo fica na ficha do arquivo
  };
  const escolherEvidencia = (esp: EspelhoDetalhe) => { setAlvoEvidencia(esp); evidencia.current?.click(); };

  // #208: espelho com versao mais nova para esta medicao (superado) nao aparece nela
  const daMedicao = espelhos.filter(e => e.medicoes.some(x => x.id === medicao.id && !x.superado));
  // na medicao, o espelho mora na de execucao da competencia: as outras mostram o link para ela
  const deOutra = daMedicao.filter(e => e.situacao === "vigente" && larDoEspelho(e) !== medicao.id);
  const vigentes = daMedicao.filter(e => e.situacao === "vigente" && !deOutra.includes(e));
  const substituidos = daMedicao.filter(e => e.situacao === "substituido" && larDoEspelho(e) === medicao.id);
  /** A versao que substituiu `esp` nesta medicao: a seguinte dela. A numeracao e' do nº da medicao, e a execucao e o projeto de
   *  mesmo nº a dividem. */
  const seguinteDe = (esp: EspelhoDetalhe) => espelhos.filter(e => e.versao > esp.versao && e.medicoes.some(x => x.id === medicao.id))
    .map(e => e.versao).sort((a, b) => a - b)[0] as number | undefined;
  const principal = vigentes[0];
  /** Ate' a emissao da nota o espelho se gera de novo. */
  const seGera = (esp: EspelhoDetalhe) => {
    const estado = (esp.medicoes.find(x => x.id === medicao.id) ?? esp.medicoes.find(x => x.id === larDoEspelho(esp)))?.estado;
    return !passouDaNota(estado);
  };
  const dataEnvio = principal?.envio ? fmtData(principal.envio.enviado_em)
    : principal?.envio_externo ? dataBR(principal.envio_externo.enviado_em) : null;

  return (
    <>
      {feito && dataEnvio && <FeitoEm data={dataEnvio} atual={atual} aoIrAtual={aoIrAtual} />}
      {passo.tipo === "lista" && recusa && recusado === undefined && <RecusaDoDesfazer frase={recusa} tentar={tentar ?? null} />}

      {passo.tipo === "form" && (
        <CaixaForm titulo="Gerar espelho" aoEnviar={() => void conferir()}
          pe={<>
            {(vigentes.length > 0 || !abrirLogo) && <Botao onClick={() => { setRecusa(""); setPasso({ tipo: "lista" }); }}>Voltar para Espelhos</Botao>}
            {podeFora && vigentes.length === 0 && <Botao icone="lapis" onClick={abrirFora}>Espelho feito fora do sistema</Botao>}
            <Botao tom="cheio" type="submit" ocupado={ocupado === "conferir"}>Conferir antes de gerar</Botao>
          </>}>
          <Grade n={4}>
            <Campo rotulo="Nº da medição" id="esp-numero" obrigatorio erro={erroNumero}>
              <input id="esp-numero" name="numero" autoComplete="off" spellCheck={false} className="k-campo__entrada k-num" required inputMode="numeric"
                pattern="[0-9]{1,3}" value={form.numero}
                aria-invalid={erroNumero ? true : undefined} aria-describedby={erroNumero ? "esp-numero-erro" : undefined} onChange={e => setForm({ ...form, numero: e.target.value })} />
            </Campo>
            <Campo rotulo="Competência" id="esp-competencia" obrigatorio erro={erroCompetencia}>
              <CampoCompetencia id="esp-competencia" name="competencia" className="k-campo__entrada" value={form.competencia}
                onChange={v => {
                  // trocar a competencia volta o periodo ao dela: um periodo proprio da competencia anterior nao
                  // pode seguir calado para a nova
                  const [ni, nf] = periodoDe(v);
                  setForm({ ...form, competencia: v, periodoInicio: ni, periodoFim: nf });
                }} />
            </Campo>
            <Campo rotulo="Período de" id="esp-periodo-ini">
              <input id="esp-periodo-ini" name="periodo_inicio" autoComplete="off" type="date" className="k-campo__entrada" value={form.periodoInicio}
                onChange={e => setForm({ ...form, periodoInicio: e.target.value })} />
            </Campo>
            <Campo rotulo="até" id="esp-periodo-fim">
              <input id="esp-periodo-fim" name="periodo_fim" autoComplete="off" type="date" className="k-campo__entrada" value={form.periodoFim}
                onChange={e => setForm({ ...form, periodoFim: e.target.value })} />
            </Campo>
          </Grade>
          {avisosDoForm.map(a => <Aviso tom="alerta" key={a}>{a}</Aviso>)}
          {/* #1084: os valores por natureza (Medição, Reajuste), com titulo; com varios locais, em tabela */}
          <EspelhoEntradas entradas={entradas} tipoMedicao={medicao.tipo} valores={form.entradas}
            aoMudar={(chave, v) => setForm(f => ({ ...f, entradas: { ...f.entradas, [chave]: v } }))} />
          {recusa && <Recusa>{recusa}</Recusa>}
        </CaixaForm>
      )}

      {passo.tipo === "previa" && (() => {
        const p = passo.previa;
        const semBoletim = p.medicoes.filter(m => m.sem_boletim);
        const novaVersao = p.medicoes.some(m => m.existente && ESTADOS_ESPELHO.includes(m.existente));
        const todosDoBoletim = (p.travados ?? []).length > 0
          && (p.travados ?? []).every(t => t.fonte === "boletim" && (t.diferenca_centavos ?? null) === null);
        const total = p.medicoes.reduce((t, m) => t + m.valor_centavos, 0);
        return (
          <CaixaForm titulo="Conferir antes de gerar" sub={todosDoBoletim ? "Todos os valores vieram do boletim" : undefined}
            pe={<>
              <Botao onClick={() => { setRecusa(""); setPasso({ tipo: "form" }); }}>Voltar para o formulário</Botao>
              <Botao tom="cheio" ocupado={ocupado === "gerar"} onClick={() => void gerar()}>{novaVersao ? "Gerar novamente" : "Gerar espelho"}</Botao>
            </>}>
            <dl className="k-total k-total--lista medicao-total-curto">
              <div className="k-total__linha"><dt className="k-total__rotulo">Período no espelho</dt><dd className="k-total__valor">{p.periodo}</dd></div>
              {p.medicoes.map(m => {
                // #284: o valor parte da medicao (aprovado do boletim, senao solicitado); #955 (P16): o digitado diferente
                // nao trava, a diferenca aparece ao lado
                const trav = p.travados?.find(t => t.tipo === m.tipo);
                const dif = trav?.diferenca_centavos ?? null;
                const origem = trav ? ORIGEM_TRAVADO[trav.fonte] ?? "solicitado" : "";
                return (
                  <Fragment key={m.tipo}>
                    <div className="k-total__linha">
                      <dt className="k-total__rotulo">Medição {form.numero} de {TIPO[m.tipo] ?? m.tipo}{trav && dif === null ? ` (${origem})` : ""}
                        {m.existente && ESTADOS_ESPELHO.includes(m.existente) && <> <Selo pequeno tom="alerta">Versão nova</Selo></>}</dt>
                      <dd className="k-total__valor">{brl(m.valor_centavos)}</dd>
                    </div>
                    {trav && dif !== null && (
                      <div className={`k-total__linha${dif < 0 ? " k-total__linha--negativo" : ""}`}>
                        <dt className="k-total__rotulo">Diferença para o {origem} ({brl(trav.valor_centavos)})</dt>
                        <dd className="k-total__valor">{dif > 0 ? "+" : ""}{brl(dif)}</dd>
                      </div>
                    )}
                  </Fragment>
                );
              })}
              {p.medicoes.length > 1 && (
                <div className="k-total__linha k-total__linha--resultado"><dt className="k-total__rotulo">Total</dt><dd className="k-total__valor">{brl(total)}</dd></div>
              )}
            </dl>
            <Extrato saidas={p.saidas} />
            {p.avisos.map(a => <Aviso tom="alerta" key={a}>{a}</Aviso>)}
            {semBoletim.length > 0 && (
              <>
                <Aviso tom="alerta">Sem o boletim do órgão: {semBoletim.map(m => `Medição ${form.numero} de ${TIPO[m.tipo] ?? m.tipo}`).join(" e ")}.</Aviso>
                <Campo rotulo="Justificativa para seguir sem boletim" id="esp-sem-boletim" obrigatorio tipo="area" erro={erroJustificativa}
                  ajuda={`${MIN_JUSTIFICATIVA_SEM_BOLETIM} caracteres ou mais`}>
                  <textarea id="esp-sem-boletim" name="justificativa_sem_boletim" className="k-campo__entrada" maxLength={500} value={justificativa}
                    placeholder="Motivo para gerar o espelho antes do boletim…"
                    {...(erroJustificativa ? { "aria-invalid": true as const, "aria-describedby": "esp-sem-boletim-erro" } : {})}
                    onChange={e => { setJustificativa(e.target.value); setErroJustificativa(undefined); }} />
                </Campo>
              </>
            )}
            {novaVersao && (
              <Campo rotulo="Motivo da nova versão (opcional)" id="esp-motivo">
                <input id="esp-motivo" name="motivo" autoComplete="off" className="k-campo__entrada" maxLength={500} value={form.motivo}
                  onChange={e => setForm({ ...form, motivo: e.target.value })} />
              </Campo>
            )}
            {recusa && <Recusa>{recusa}</Recusa>}
          </CaixaForm>
        );
      })()}

      {passo.tipo === "lista" && deOutra.map(esp => {
        const lar = esp.medicoes.find(x => x.id === larDoEspelho(esp));
        // com a nota da casa emitida, la' nao se gera mais: as que ficaram se geram daqui
        const daqui = podeEditar && lar && passouDaNota(lar.estado) && seGera(esp);
        return lar ? (
          <p className="k-texto" key={esp.id}>
            <Link className="k-link" para={{ tela: "medicao", obra: contratoId, id: lar.id }} secao="espelho">
              Abrir o espelho na {tituloMedicao({ numero: esp.numero, tipo: lar.tipo })}
            </Link>
            {daqui && <>{" · "}<BotaoLink onClick={() => abrirForm(esp)}>Gerar novamente</BotaoLink></>}
          </p>
        ) : null;
      })}

      {passo.tipo === "lista" && vigentes.length === 0 && deOutra.length === 0 && registroFora}
      {/* o feito por fora nao fecha a porta do espelho do sistema, enquanto a nota nao saiu */}
      {passo.tipo === "lista" && vigentes.length === 0 && deOutra.length === 0 && medicao.espelhoFora && podeEditar && regra?.situacao === "ativa" && medicao.estado === "espelho_enviado" && (
        <div><Botao pequeno onClick={() => abrirForm()}>Gerar espelho pelo sistema</Botao></div>
      )}
      {passo.tipo === "lista" && vigentes.length === 0 && deOutra.length === 0 && !medicao.espelhoFora && (podeEditar
        ? <Vazio acoes={<>{botaoFora}<Botao tom="cheio" pequeno onClick={() => abrirForm()}>Gerar espelho</Botao></>}>Nenhum espelho.</Vazio>
        : <><EsperaLeitura texto="Aguardando o espelho da engenharia" /><Traco /></>)}

      {passo.tipo === "lista" && vigentes.map(esp => {
        // #212: com uma das medicoes ja' em espelho mais novo, este fica so' para leitura (o servidor recusa
        // o envio, e gerar de novo partiria dos valores antigos da superada)
        const superadas = esp.medicoes.filter(m => m.superado);
        const soLeitura = superadas.length > 0;
        // #798: enviado pelo sistema, enviado por fora (o dia informado) ou ainda nao enviado
        const foiEnviado = !!esp.envio || !!esp.envio_externo;
        const regeravel = podeEditar && !soLeitura && seGera(esp);
        const gerarNovamente = regeravel && <BotaoLink onClick={() => abrirForm(esp)}>Gerar novamente</BotaoLink>;
        const subindo = anexo.enviando && alvoEvidencia?.id === esp.id;
        const anexar = podeEditar && (
          <BotaoLink icone={subindo ? undefined : "clipe"} aria-busy={subindo || undefined} aria-disabled={anexo.enviando || undefined}
            onClick={() => { if (!anexo.enviando) escolherEvidencia(esp); }}>{subindo ? <><Girador className="k-icone--16" />{anexo.texto}</> : "Anexar o que o órgão mandou (PDF)"}</BotaoLink>
        );
        const soltos = esp.arquivos.filter(a => !esp.saidas.some(x => x.chave === a.saida));
        return (
          <article className="k-pilha k-pilha--3" key={esp.id} aria-label={`Espelho nº ${esp.numero}`}>
            {podeEditar && esp.reserva && (
              <AvisoEnvioRetido envio={esp.reserva} obra={`Espelho nº ${esp.numero}`} titulo={`versão ${esp.versao}`}
                aoResolver={() => { duvida.resolvida(); void carregar().catch(() => {}); aoMudar(); }} />
            )}
            <CartaoEspelho esp={esp} referencias={referencias} tomador={tomador} />
            {esp.envio_externo && (
              <Nota>Registrado{esp.envio_externo.registrado_por_nome ? ` por ${esp.envio_externo.registrado_por_nome}` : ""}
                {esp.envio_externo.observacao ? `: “${esp.envio_externo.observacao}”.` : "."}</Nota>
            )}
            {soltos.length > 0 && (
              <Lista>
                {soltos.map(a => (
                  <LinhaLista key={a.documento_id} icone="documento" titulo={a.nome} apoio={fmtTamanho(a.tamanho)}
                    acao={<Baixar icone href={`/api/espelhos/${esp.id}/arquivos/${a.documento_id}`} nome={a.nome}
                      aria-label={`Baixar ${a.nome}`}>Baixar</Baixar>} />
                ))}
              </Lista>
            )}
            {superadas.map(m => (
              <Nota key={m.id}>
                {/* sem artigo antes do titulo: "Reajuste da 10ª Medicao" e' masculino, as outras femininas */}
                Este espelho fica só para leitura: já existe espelho mais novo para{" "}
                <Link className="k-link" para={{ tela: "medicao", obra: contratoId, id: m.id }} secao="espelho">{tituloMedicao({ numero: esp.numero, tipo: m.tipo })}</Link>.
              </Nota>
            ))}
            {/* nao enviado: os dois atos de envio lado a lado, do mesmo tamanho (o externo a' esquerda, com o lapis) */}
            {podeEditar && !soLeitura && !foiEnviado && !esp.reserva?.ja_saiu && (
              <Rodape lado={<>{gerarNovamente}{regeravel && <> <span className="k-texto k-texto--pequeno k-texto-fraco">disponível até a emissão da nota</span></>}
                {anexar && <>{regeravel ? " · " : ""}{anexar}</>}</>}>
                <Botao igual icone="lapis" disabled={ocupado !== null} onClick={() => { setRecusa(""); setJanela({ tipo: "fora", espelho: esp }); }}>Registrar envio externo</Botao>
                <Botao tom="cheio" igual icone="correio" ocupado={ocupado === "envio"} onClick={() => void abrirEnvio(esp)}>Enviar ao faturamento</Botao>
              </Rodape>
            )}
            {/* enviado (ou so' leitura): os atos que sobram, em link */}
            {podeEditar && (soLeitura || foiEnviado) && (
              <div className="k-botao-lista">
                {!soLeitura && (
                  <BotaoLink aria-busy={ocupado === "envio" || undefined} aria-disabled={ocupado !== null || undefined}
                    onClick={() => { if (ocupado === null) void abrirEnvio(esp); }}>{ocupado === "envio" ? <><Girador className="k-icone--16" />Abrindo…</> : "Reenviar"}</BotaoLink>
                )}
                {gerarNovamente}
                {anexar}
              </div>
            )}
            {recusa && recusado === esp.id && <div ref={noEspelho}><Recusa>{recusa}</Recusa></div>}
          </article>
        );
      })}

      {podeEditar && <input ref={evidencia} type="file" name="evidencia" accept="application/pdf" hidden
        aria-label={`Anexar evidência do órgão à medição ${principal?.numero ?? ""}`.trim()}
        onChange={ev => { const f = ev.currentTarget.files?.[0]; ev.currentTarget.value = ""; if (f) void anexarEvidencia(f); }} />}
      {/* tambem com o formulario do espelho aberto: o PDF continua subindo, e a recusa dele so' tem este lugar */}
      {podeEditar && <FichaDoEnvio envio={anexo} aoTentar={f => void anexarEvidencia(f)} />}

      {passo.tipo === "lista" && substituidos.length > 0 && (
        <Recolhe titulo={`Versões anteriores (${substituidos.length})`}>
          <Lista>
            {substituidos.map(e => {
              const arquivo = e.arquivos[0];
              return (
                <LinhaLista key={e.id} icone="documento" titulo={`Versão ${e.versao} · gerada em ${dataHoraBR(e.criado_em)}`}
                  // o motivo de gerar de novo fica gravado na versao que saiu
                  apoio={e.motivo ? `Motivo${seguinteDe(e) ? ` da versão ${seguinteDe(e)}` : ""}: ${e.motivo}` : `Nº ${e.numero} · ${competenciaBR(e.competencia)}`}
                  acao={arquivo ? <Baixar href={`/api/espelhos/${e.id}/arquivos/${arquivo.documento_id}`} nome={arquivo.nome}
                    aria-label={`Baixar a versão ${e.versao} (.docx)`}>.docx</Baixar> : undefined} />
              );
            })}
          </Lista>
        </Recolhe>
      )}

      {janelaFora}
      {janela?.tipo === "fora" && (
        <JanelaEnvioExterno key={janela.espelho.id} contratoId={contratoId} espelho={janela.espelho} aoFechar={() => setJanela(null)}
          aoRegistrar={(r, prazo, naTela) => foraRegistrado(janela.espelho, r, prazo, naTela)}
          aoMudou={e => { void carregar().catch(() => {}); aoRecusar?.(e, "O envio não foi registrado"); }} />
      )}
      {janela?.tipo === "faturamento" && (
        <JanelaFaturamento key={janela.espelho.id} contratoId={contratoId} espelho={janela.espelho} previa={janela.previa} duvida={duvida}
          aoFechar={() => setJanela(null)} aoGerar={seGera(janela.espelho) ? () => void gerarDaJanela(janela.espelho) : undefined}
          aoEnviar={(para, naTela) => enviado(janela.previa.anexos.length, para, naTela)} aoReler={() => void carregar().catch(() => {})}
          aoConcluir={frase => { setJanela(null); mensagem({ titulo: frase }); void carregar().catch(() => {}); aoMudar(); }} />
      )}
    </>
  );
}

/** O espelho como pre-nota (Single Invoice do kit): a cabeca com a versao e o selo do envio, emitente e tomador, uma linha
 *  por nota com os impostos e o .docx dela, e o pe' com o periodo e o total conferido com o aprovado (#514). */
function CartaoEspelho({ esp, referencias, tomador }: { esp: EspelhoDetalhe; referencias?: Record<number, Referencia | null>;
  tomador?: PropsEspelho["tomador"] }) {
  const total = esp.saidas.reduce((t, x) => t + x.valor, 0);
  // o que se confere e' o valor das medicoes no espelho (as entradas, sempre cheias), nao a soma das notas: no
  // consorcio que emite so' a cota as notas somam a cota e o aprovado e' cheio (code-review)
  const doEspelho = Object.values(esp.entradas ?? {}).reduce((t, v) => t + (Number(v) || 0), 0);
  const refs = esp.medicoes.filter(x => !x.superado).map(x => referencias?.[x.id] ?? null);
  const conferivel = refs.length > 0 && refs.every((r): r is Referencia => r !== null);
  const referencia = conferivel ? refs.reduce((t, r) => t + (r?.valor ?? 0), 0) : null;
  // tres casos (gate Sol, PR #555): tudo aprovado, tudo solicitado, ou o misto (execucao aprovada + reajuste solicitado)
  const fontes = new Set(refs.map(r => r?.fonte));
  const misto = fontes.size > 1, aprovado = !misto && fontes.has("aprovado");
  const rotuloRef = misto ? "Referência (aprovado + solicitado)" : aprovado ? "Aprovado no boletim" : "Solicitado";
  const igual = misto ? "Igual à referência" : aprovado ? "Igual ao aprovado" : "Igual ao solicitado";
  const diferente = misto ? "Diferente da referência" : aprovado ? "Diferente do aprovado" : "Diferente do solicitado";
  const cota = total !== doEspelho;     // consorcio que emite so' a cota: duas linhas, a conferencia na do valor da medicao
  const ibs = temIbsCbs(esp.saidas);
  const emitentes = [...new Set(esp.saidas.map(empresa))];
  const seloEnvio = esp.envio ? <Selo pequeno tom="bom">Enviado ao faturamento em {fmtData(esp.envio.enviado_em)}</Selo>
    : esp.envio_externo ? <Selo pequeno tom="bom">Entregue ao faturamento fora do sistema em {dataBR(esp.envio_externo.enviado_em)}</Selo>
    : <Selo pequeno tom="alerta">{esp.reserva?.ja_saiu ? "Falta concluir o registro" : "Não enviado"}</Selo>;
  const num = (rotulo: string, v: number | null, forte?: boolean) => (
    <td className="k-tabela__num" data-rotulo={rotulo}>{forte ? <strong>{reais(v)}</strong> : reais(v)}</td>
  );
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-label={`Espelho nº ${esp.numero}`}>
      <header className="k-cartao__cabeca medicao-espelho__cabeca medicao-selos-quebram">
        <p className="k-texto"><strong>Espelho nº {esp.numero}</strong> · versão {esp.versao} · gerado em {dataHoraBR(esp.criado_em)}
          {esp.criado_por_nome ? ` por ${esp.criado_por_nome}` : ""}</p>
        {seloEnvio}
      </header>
      {(emitentes.length > 0 || tomador) && (
        <div className="medicao-espelho__partes">
          <dl className={`k-pares${tomador ? " k-pares--2" : ""}`}>
            <div className="k-pares__par"><dt className="k-pares__rotulo">Emitente</dt><dd className="k-pares__valor">{emitentes.join(", ")}</dd></div>
            {tomador && (
              <div className="k-pares__par"><dt className="k-pares__rotulo">Tomador</dt><dd className="k-pares__valor">{tomador.orgao}
                {(tomador.instrumento || tomador.medicao) && <><br /><span className="k-texto k-texto--pequeno k-texto-fraco">
                  {[tomador.instrumento ? `Contrato ${tomador.instrumento}` : null, tomador.medicao].filter(Boolean).join(" · ")}</span></>}</dd></div>
            )}
          </dl>
        </div>
      )}
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--compacta k-tabela--blocos medicao-tabela--justa" aria-label={`Notas do espelho nº ${esp.numero}`}>
          <thead className="k-tabela__cabeca">
            <tr>
              <th scope="col">Nota (natureza · empresa · município)</th>
              <th scope="col" className="k-tabela__num">Valor (R$)</th><th scope="col" className="k-tabela__num">INSS</th>
              <th scope="col" className="k-tabela__num">ISS</th><th scope="col" className="k-tabela__num">IRRF</th>
              {ibs && <><th scope="col" className="k-tabela__num">IBS</th><th scope="col" className="k-tabela__num">CBS</th></>}
              <th scope="col" className="k-tabela__num">Líquido</th>
              <th scope="col" className="k-tabela__acao">.docx</th>
            </tr>
          </thead>
          <tbody>
            {esp.saidas.map(x => {
              const arq = esp.arquivos.find(a => a.saida === x.chave);
              return (
                <tr className="k-tabela__linha" key={x.chave}>
                  <th scope="row"><span className="k-tabela__titulo">{x.rotulo} · {empresa(x)}</span><span className="k-tabela__sub">{x.municipio}</span></th>
                  {num("Valor", x.valor)}{num("INSS", x.inss)}{num("ISS", x.iss)}{num("IRRF", x.irrf)}
                  {ibs && <>{num("IBS", x.ibs)}{num("CBS", x.cbs)}</>}
                  {num("Líquido", x.liquido, true)}
                  <td className="k-tabela__acao" data-rotulo=".docx">{arq
                    ? <Baixar cara="icone" href={`/api/espelhos/${esp.id}/arquivos/${arq.documento_id}`} nome={arq.nome}
                        aria-label={`Baixar o espelho ${arq.nome}`} title="Baixar o espelho (.docx)" />
                    : <Traco />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <footer className="k-cartao__pe medicao-espelho__pe k-pilha k-pilha--linha k-pilha--separada">
        <dl className="k-total k-total--lista">
          <div className="k-total__linha"><dt className="k-total__rotulo">Período no espelho</dt>
            <dd className="k-total__valor">{esp.periodo_inicio && esp.periodo_fim ? `${dataBR(esp.periodo_inicio)} a ${dataBR(esp.periodo_fim)}` : competenciaBR(esp.competencia)}</dd></div>
        </dl>
        <dl className="k-total k-total--lista" aria-label="Total do espelho">
          <div className="k-total__linha"><dt className="k-total__rotulo">{cota ? "Total das notas" : "Total"}</dt><dd className="k-total__valor">{brl(total)}</dd></div>
          {cota && <div className="k-total__linha"><dt className="k-total__rotulo">Valor da medição</dt><dd className="k-total__valor">{brl(doEspelho)}</dd></div>}
          {referencia !== null && <>
            <div className="k-total__linha"><dt className="k-total__rotulo">{rotuloRef}</dt><dd className="k-total__valor">{brl(referencia)}</dd></div>
            <div className="k-total__linha k-total__linha--resultado"><dt className="k-total__rotulo"><span className="k-so-leitor">Conferência</span></dt>
              <dd className="k-total__valor">{referencia === doEspelho ? <Selo pequeno tom="bom">{igual}</Selo> : <Selo pequeno tom="ruim">{diferente}</Selo>}</dd></div>
          </>}
        </dl>
      </footer>
    </section>
  );
}

/** #722: a conferencia como extrato -- uma coluna por nota (a saida) e uma linha por valor, o liquido fechando a conta. Com
 *  muitas notas, a tabela rola dentro da caixa. */
export function Extrato({ saidas }: { saidas: Saida[] }) {
  const linhas: { rotulo: string; valor: (s: Saida) => number | null; forte?: boolean }[] = [
    { rotulo: "Valor", valor: s => s.valor, forte: true },
    { rotulo: "Mão de obra", valor: s => s.mo }, { rotulo: "Material", valor: s => s.material },
    { rotulo: "INSS", valor: s => s.inss }, { rotulo: "ISS", valor: s => s.iss }, { rotulo: "IRRF", valor: s => s.irrf },
    ...(temIbsCbs(saidas) ? [{ rotulo: "IBS", valor: (s: Saida) => s.ibs }, { rotulo: "CBS", valor: (s: Saida) => s.cbs }] : []),
    { rotulo: "Líquido", valor: s => s.liquido, forte: true },
  ];
  return (
    <div className="k-cartao k-cartao--sem-recuo">
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--compacta" aria-label="Notas do espelho">
          <thead className="k-tabela__cabeca">
            <tr><th scope="col"><span className="k-so-leitor">Campo</span></th>
              {saidas.map(s => <th key={s.chave} scope="col" className="k-tabela__num">{s.rotulo} · {empresa(s)}<br /><span className="k-texto-fraco">{s.municipio}</span></th>)}</tr>
          </thead>
          <tbody>
            {linhas.map(l => (
              <tr className="k-tabela__linha" key={l.rotulo}>
                <th scope="row">{l.forte ? <strong>{l.rotulo}</strong> : l.rotulo}</th>
                {saidas.map(s => <td key={s.chave} className="k-tabela__num">{l.forte ? <strong>{brl(l.valor(s))}</strong> : brl(l.valor(s))}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** O espelho da obra como o servidor o tem agora: diz se o que se mandou entrou. */
const espelhoAgora = async (contratoId: number, id: number) =>
  (await api<{ espelhos: EspelhoDetalhe[] }>(`/api/contratos/${contratoId}/espelho`)).espelhos.find(x => x.id === id);

/** "Registrar envio externo do espelho" (#798): a data do envio ao faturamento e, se quiser, uma observacao. Nenhum e-mail sai. */
function JanelaEnvioExterno({ contratoId, espelho, aoFechar, aoRegistrar, aoMudou }: {
  contratoId: number; espelho: EspelhoDetalhe; aoFechar: () => void;
  /** gravado (quem chama fecha a janela, se `naTela`); `prazo`: ate' quando da' para desfazer */
  aoRegistrar: (r: EnvioRegistrado | undefined, prazo: number, naTela: boolean) => void;
  /** outra pessoa acabou de registrar ou de enviar: o passo atras da janela mostra o que ja' vale */
  aoMudou: (recusa: unknown) => void;
}) {
  const hoje = hojeLocal();
  const [data, setData] = useState(hoje);
  const [obs, setObs] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [tentou, setTentou] = useState(false);
  const conferir = usePedidoConferido();
  const erroData = tentou && !data ? "Informe a data do envio." : tentou && data > hoje ? "Não aceita data futura." : undefined;
  async function registrar() {
    setTentou(true);
    if (!data || data > hoje) { document.getElementById("esp-fora-data")?.focus(); return; }
    const observacao = obs.trim(), leva = JSON.stringify({ enviado_em: data, ...(observacao ? { observacao } : {}) }), prazo = prazoDoDesfazer();
    setOcupado(true); setErro("");
    try {
      await conferir<EnvioRegistrado>(() => api(`/api/espelhos/${espelho.id}/envio-externo`, { method: "POST", body: leva }), async () => {
        const x = await espelhoAgora(contratoId, espelho.id), fora = x?.envio_externo;
        if (!fora || fora.enviado_em.slice(0, 10) !== data || !mesmoTexto(observacao, fora.observacao)) return null;
        // o que a resposta diria: o que encerrou o envio retido, ou ja' levou a medicao a' nota emitida, nao se desfaz
        const antes = new Map(espelho.medicoes.map(m => [m.id, m.estado]));
        return { desfaz: !espelho.reserva && x.medicoes.every(m => [antes.get(m.id), "espelho_enviado"].includes(m.estado)) };
      }, {
        leva, formulario: true, dizer: setErro, feito: (r, naTela) => aoRegistrar(r, prazo, naTela),
        recado: () => ({ naoDeu: "Não foi possível registrar o envio externo do espelho", se: "se o envio externo do espelho foi registrado",
          onde: `Espelho nº ${espelho.numero}` }),
      });
    } catch (e) {
      if (e instanceof ApiErro && e.status === 409) aoMudou(e);
      setErro(mensagemDeErro(e));
    } finally { setOcupado(false); }
  }
  return (
    <Janela titulo="Registrar envio externo do espelho" texto={`Espelho nº ${espelho.numero} · versão ${espelho.versao}`} largura="media" formulario
      presa={ocupado} aoFechar={aoFechar}
      pe={<>
        <Botao onClick={aoFechar} disabled={ocupado}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={ocupado} onClick={() => void registrar()}>Registrar</Botao>
      </>}>
      <div className="k-form k-pilha k-pilha--4">
        {espelho.reserva && <Aviso tom="alerta">{encerraORetido(espelho.reserva)}</Aviso>}
        <Trava fechada={ocupado}><Grade n={2}>
          <Campo rotulo="Data do envio" id="esp-fora-data" obrigatorio erro={erroData} ajuda={data === hoje ? "Hoje; não aceita data futura" : "Não aceita data futura"}>
            <input id="esp-fora-data" name="enviado_em" type="date" required className="k-campo__entrada" value={data} max={hoje}
              aria-invalid={erroData ? true : undefined} aria-describedby={erroData ? "esp-fora-data-erro" : undefined}
              onChange={e => setData(e.target.value)} />
          </Campo>
          <div />
          <Campo rotulo="Observação" id="esp-fora-obs" tipo="area" largo ajuda={`Opcional, até ${TETO_OBSERVACAO_EXTERNO} caracteres; aparece na Linha do tempo`}>
            <textarea id="esp-fora-obs" name="observacao" className="k-campo__entrada" maxLength={TETO_OBSERVACAO_EXTERNO} value={obs}
              placeholder="Ex.: entregue em mãos ao faturamento…" onChange={e => setObs(e.target.value)} />
          </Campo>
        </Grade></Trava>
        {erro && <Recusa>{erro}</Recusa>}
      </div>
    </Janela>
  );
}

/** O PDF do espelho feito fora: baixar e, para quem edita, trocar o errado (ou anexar o que faltou). O registro em si nao
 *  se desfaz; o arquivo de antes fica guardado, com a troca na linha do tempo. */
function ArquivoDoEspelhoFora({ medicaoId, registro, podeEditar, aoMudar }: {
  medicaoId: number; registro: EspelhoFora; podeEditar: boolean; aoMudar: () => void;
}) {
  const mensagem = useMensagem();
  const envio = useEnvioDeArquivo();
  const entrada = useRef<HTMLInputElement>(null);
  const url = `/api/medicoes/${medicaoId}/espelho-fora/arquivo`;
  async function trocar(arquivo: File) {
    const fd = new FormData();
    fd.append("arquivo", arquivo);
    await envio.enviar<{ repetido: boolean }>(url, fd, undefined, { reenvia: r => ({ ...r, repetido: false }), feito: r => {
      mensagem(r.repetido ? { titulo: "Este já é o arquivo do espelho.", texto: arquivo.name }
        : registro.nome ? { titulo: "Arquivo do espelho trocado.", texto: `${arquivo.name} no lugar de ${registro.nome}.` }
        : { titulo: "Arquivo do espelho anexado.", texto: arquivo.name });
      aoMudar();
    } }).catch(() => {});      // o motivo fica na ficha do arquivo
  }
  const botao = podeEditar && (
    <BotaoLink icone={registro.nome || envio.enviando ? undefined : "clipe"} aria-busy={envio.enviando || undefined} aria-disabled={envio.enviando || undefined}
      onClick={() => { if (!envio.enviando) entrada.current?.click(); }}>{envio.enviando ? <><Girador className="k-icone--16" />{envio.texto}</>
        : registro.nome ? "Trocar o arquivo" : "Anexar o arquivo do espelho (PDF)"}</BotaoLink>
  );
  return (
    <>
      {registro.nome ? (
        <Arquivo nome={registro.nome} detalhe={registro.tamanho != null ? fmtTamanho(registro.tamanho) : undefined}
          acoes={<><Baixar icone href={url} nome={registro.nome} aria-label={`Baixar ${registro.nome}`}>Baixar</Baixar>{botao}</>} />
      ) : botao && <div>{botao}</div>}
      {podeEditar && (
        <>
          <input ref={entrada} type="file" name="arquivo" accept="application/pdf,.pdf" hidden aria-label="Arquivo do espelho feito fora do sistema"
            onChange={ev => { const f = ev.currentTarget.files?.[0]; ev.currentTarget.value = ""; if (f) void trocar(f); }} />
          <FichaDoEnvio envio={envio} aoTentar={f => void trocar(f)} />
        </>
      )}
    </>
  );
}

/** "Espelho feito fora do sistema" (#1029): o dia, a justificativa e, se houver, o PDF. Nenhum documento e' gerado e
 *  nada e' enviado; a medicao (e o par com o boletim recebido) passa a Notas. */
function JanelaEspelhoFora({ medicaoId, alcance, aoFechar, aoRegistrar }: {
  medicaoId: number; alcance: string[]; aoFechar: () => void;
  /** gravado: as medicoes que passaram a Notas (quem chama fecha a janela, se `naTela`) */
  aoRegistrar: (seguiram: Seguiu[], naTela: boolean) => void;
}) {
  const hoje = hojeLocal();
  const [data, setData] = useState("");
  const [texto, setTexto] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const envio = useEnvioDeArquivo({ oQue: "o espelho feito fora do sistema", ...(!arquivo && { antes: "Registrando…", depois: "Registrando…" }) });
  const [tentou, setTentou] = useState(false);
  const erroData = tentou && !data ? "Informe a data do espelho." : tentou && data > hoje ? "Não aceita data futura." : undefined;
  const erroTexto = tentou && texto.trim().length < MIN_JUSTIFICATIVA_FORA
    ? `Informe a justificativa (ao menos ${MIN_JUSTIFICATIVA_FORA} caracteres).` : undefined;
  async function registrar() {
    setTentou(true);
    if (!data || data > hoje) { document.getElementById("esp-externo-data")?.focus(); return; }
    if (texto.trim().length < MIN_JUSTIFICATIVA_FORA) { document.getElementById("esp-externo-just")?.focus(); return; }
    const fd = new FormData();
    fd.append("feito_em", data);
    fd.append("justificativa", texto.trim());
    if (arquivo) fd.append("arquivo", arquivo);
    const entrou = async () => {
      const x = (await api<Medicao>(`/api/medicoes/${medicaoId}`)).espelho_fora;
      return x?.feito_em.slice(0, 10) === data && mesmoTexto(texto, x.justificativa) && await mesmoArquivo(arquivo, { nome: x.nome, tamanho: x.tamanho }) ? {} : null;
    };
    await envio.enviar<{ medicoes?: Seguiu[] }>(`/api/medicoes/${medicaoId}/espelho-fora`, fd, entrou, {
      formulario: true, feito: (r, naTela) => aoRegistrar(r.medicoes ?? [], naTela),
    }).catch(() => {});       // o motivo esta' em envio.erro
  }
  return (
    <Janela titulo="Espelho feito fora do sistema" largura="media" formulario presa={envio.enviando} aoFechar={aoFechar}
      texto={alcance.length > 0 ? `Passa a Notas: ${alcance.join(" e ")}` : undefined}
      pe={<>
        <Botao onClick={aoFechar} disabled={envio.enviando}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={envio.enviando} gerundio={envio.texto} onClick={() => void registrar()}>Registrar</Botao>
      </>}>
      <div className="k-form k-pilha k-pilha--4">
        <Trava fechada={envio.enviando}><Grade n={2}>
          <Campo rotulo="Data do espelho" id="esp-externo-data" obrigatorio erro={erroData}>
            <input id="esp-externo-data" name="feito_em" type="date" required className="k-campo__entrada" value={data} max={hoje}
              aria-invalid={erroData ? true : undefined} aria-describedby={erroData ? "esp-externo-data-erro" : undefined}
              onChange={e => setData(e.target.value)} />
          </Campo>
          <Campo rotulo="Arquivo do espelho (PDF)" id="esp-externo-arquivo">
            <input id="esp-externo-arquivo" name="arquivo" type="file" accept="application/pdf,.pdf" className="k-campo__entrada"
              onChange={e => setArquivo(e.target.files?.[0] ?? null)} />
          </Campo>
          <Campo rotulo="Justificativa" id="esp-externo-just" obrigatorio tipo="area" largo erro={erroTexto}
            ajuda={`${MIN_JUSTIFICATIVA_FORA} caracteres ou mais`}>
            <textarea id="esp-externo-just" name="justificativa" className="k-campo__entrada" maxLength={TETO_JUSTIFICATIVA_FORA} value={texto}
              placeholder="Ex.: espelho e notas emitidos antes de a medição entrar no sistema…"
              aria-invalid={erroTexto ? true : undefined} aria-describedby={erroTexto ? "esp-externo-just-erro" : undefined}
              onChange={e => setTexto(e.target.value)} />
          </Campo>
        </Grade></Trava>
        <BarraDoEnvio envio={envio} />
        {envio.erro && <Recusa>{envio.erro}</Recusa>}
      </div>
    </Janela>
  );
}

const EMAIL = /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]{2,}$/;
const enderecos = (t: string) => t.split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean);

/** "Enviar ao faturamento": o e-mail com os .docx do espelho, pela conta de quem clica (janela larga do kit). A versao ja'
 *  enviada (pelo sistema ou por fora) so' vai de novo com a confirmacao marcada (S8, 10/10/2026); o 409 ESPELHO_JA_ENVIADO
 *  de quem tinha a tela aberta quando outro acabou de enviar tambem mostra a confirmacao. O envio preso (409
 *  ENVIO_RESERVADO) mostra a liberacao. O aprovado que mudou depois do espelho, antes ou durante a janela aberta (409
 *  APROVADO_MUDOU), avisa, oferece gerar de novo e so' manda o valor de antes com a confirmacao do aprovado de agora.
 *  Depois de qualquer recusa ou erro o passo se le de novo, atras da janela: o e-mail que saiu sem o registro final, ou que
 *  nao se sabe se saiu, aparece nele com o aviso do envio retido. */
function JanelaFaturamento({ contratoId, espelho, previa, duvida, aoFechar, aoGerar, aoEnviar, aoReler, aoConcluir }: {
  contratoId: number; espelho: EspelhoDetalhe; previa: PreviaEnvio; duvida: DuvidaDoEmail; aoFechar: () => void; aoGerar?: () => void;
  /** saiu (quem chama fecha a janela, se `naTela`) */
  aoEnviar: (para: string[], naTela: boolean) => void; aoReler: () => void;
  /** o e-mail ja' tinha saido e o registro foi concluido daqui: a janela nao tem mais o que enviar */
  aoConcluir: (frase: string) => void;
}) {
  const base = useId();
  const conferir = usePedidoConferido();
  const inicial = { para: previa.para.join(", "), copia: previa.copia.join(", "), cco: "", assunto: previa.assunto, corpo: previa.corpo };
  const [m, setM] = useState(inicial);
  const [remetente, setRemetente] = useState<string | null>(null);
  const [reenviar, setReenviar] = useState(false);
  const [jaEnviado, setJaEnviado] = useState(false);
  const [mudou, setMudou] = useState(previa.aprovado_mudou ?? []);
  const [comValorDeAntes, setComValorDeAntes] = useState(false);
  const [reservado, setReservado] = useState<Reserva | null>(null);
  const [erro, setErro] = useState("");
  const respostaDoEnvio = useRef<HTMLDivElement>(null);
  useNaVista(erro, () => respostaDoEnvio.current);     // no fim do corpo, que rola, com o Enviar no rodape'
  const [tentou, setTentou] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  useRascunho(JSON.stringify(m) !== JSON.stringify(inicial));   // e-mail editado e ainda nao enviado
  useEffect(() => {
    let vivo = true;
    Promise.resolve().then(() => api<{ remetente: string | null }>("/api/correio/remetente"))
      .then(r => { if (vivo) setRemetente(r?.remetente ?? null); }).catch(() => {});
    return () => { vivo = false; };
  }, []);
  const para = enderecos(m.para), copia = enderecos(m.copia), cco = enderecos(m.cco);
  const invalido = (l: string[]) => l.find(e => !EMAIL.test(e));
  const erroPara = !tentou ? undefined : para.length === 0 ? "Informe ao menos um destinatário." : invalido(para) ? `Endereço inválido: ${invalido(para)}` : undefined;
  const erroCopia = tentou && invalido(copia) ? `Endereço inválido: ${invalido(copia)}` : undefined;
  const erroCco = tentou && invalido(cco) ? `Endereço inválido: ${invalido(cco)}` : undefined;
  const erroAssunto = tentou && !m.assunto.trim() ? "Informe o assunto." : undefined;
  const pedeReenvio = !!espelho.envio || !!espelho.envio_externo || jaEnviado;

  async function enviar() {
    setTentou(true);
    const primeiro = (para.length === 0 || invalido(para)) ? "para" : invalido(copia) ? "copia" : invalido(cco) ? "cco" : !m.assunto.trim() ? "assunto" : null;
    if (primeiro) { document.getElementById(`${base}-${primeiro}`)?.focus(); return; }
    setErro(""); setReservado(null); setOcupado(true);
    const msg: Mensagem = { para, copia, cco, assunto: m.assunto.trim(), corpo: m.corpo };
    const leva = JSON.stringify({ ...msg, ...(reenviar ? { reenviar: true } : {}),
      ...(mudou.length && comValorDeAntes ? { aprovado_visto: Object.fromEntries(mudou.map(x => [x.medicao_id, x.aprovado_centavos])) } : {}) });
    const ler = async (): Promise<SituacaoDoEmail> => {
      const x = await espelhoAgora(contratoId, espelho.id);
      return x?.envio && x.envio.id !== espelho.envio?.id ? "saiu" : x?.reserva?.ja_saiu ? "retido" : x?.reserva ? "saindo" : "nao";
    };
    try {
      await conferir<object>(() => mandarEmail(() => api<object>(`/api/espelhos/${espelho.id}/enviar`, { method: "POST", body: leva }), ler), duvida.saiu(ler, aoReler), {
        leva, desistiu: duvida.sinal(), dizer: setErro, recado: () => e => envioNaoConfirmado(e, `o espelho nº ${espelho.numero}`),
        feito: (_r, naTela) => {
          setM(inicial);          // enviado: o e-mail deixa de ser rascunho antes de a janela sair
          aoEnviar(para, naTela);
        },
      });
    } catch (e) {
      setErro(motivoDoEnvio(e));
      if (envioReservado(e)) setReservado(e.corpo);
      if (e instanceof ApiErro && e.status === 409 && e.corpo?.codigo === "ESPELHO_JA_ENVIADO") setJaEnviado(true);
      if (e instanceof ApiErro && e.status === 409 && e.corpo?.codigo === "APROVADO_MUDOU") {
        // os valores ficam no aviso do alto; junto do botao, o que fazer
        setErro("O e-mail não foi enviado: o aprovado mudou. Gere o espelho de novo ou confirme o envio com o valor do espelho.");
        setMudou(e.corpo.aprovado_mudou); setComValorDeAntes(false);
      }
      aoReler();
    } finally { setOcupado(false); }
  }
  const campo = (c: "para" | "copia" | "cco", rotulo: string, erroCampo?: string) => (
    <Campo rotulo={rotulo} id={`${base}-${c}`} obrigatorio={c === "para"} erro={erroCampo}>
      <input id={`${base}-${c}`} name={c} autoComplete="off" spellCheck={false} className="k-campo__entrada" value={m[c]}
        placeholder={c === "para" ? "nome@exemplo.com.br" : undefined}
        aria-invalid={erroCampo ? true : undefined} aria-describedby={erroCampo ? `${base}-${c}-erro` : undefined}
        onChange={e => setM({ ...m, [c]: e.target.value })} />
    </Campo>
  );
  return (
    <Janela titulo="Enviar ao faturamento" largura="larga" formulario aoFechar={aoFechar}
      texto={`Espelho nº ${espelho.numero} · versão ${espelho.versao} · ${previa.anexos.length === 1 ? "1 arquivo" : `${previa.anexos.length} arquivos`} .docx`}
      pe={<>
        <Botao onClick={aoFechar}>Descartar</Botao>
        <Botao tom="cheio" icone="correio" ocupado={ocupado} gerundio="Enviando…" onClick={() => void enviar()}>Enviar</Botao>
      </>}>
      <div className="k-form k-pilha k-pilha--4">
        <Aviso tom="info">O e-mail é enviado pela sua conta. A medição passa a Notas (responsável: faturamento).</Aviso>
        {previa.avisos.map(a => <Aviso tom="alerta" key={a}>{a}</Aviso>)}
        {mudou.length > 0 && (
          <Aviso tom="alerta" titulo="O aprovado mudou depois do espelho." acoes={aoGerar && <Botao pequeno disabled={ocupado} onClick={aoGerar}>Gerar novamente</Botao>}>
            {mudou.map(x => `${mudou.length > 1 ? `${x.medicao}: o` : "O"} espelho leva ${brl(x.espelho_centavos)}, e o aprovado agora é ${brl(x.aprovado_centavos)}.`).join(" ")}
          </Aviso>
        )}
        <Grade n={2}>
          <Campo rotulo="De" id={`${base}-de`}>
            <input id={`${base}-de`} className="k-campo__entrada" readOnly value={remetente ?? "sua conta Microsoft"} />
          </Campo>
          {campo("para", "Para", erroPara)}
          {campo("copia", "Cc", erroCopia)}
          {campo("cco", "Cco", erroCco)}
          <Campo rotulo="Assunto" id={`${base}-assunto`} obrigatorio largo erro={erroAssunto}>
            <input id={`${base}-assunto`} name="assunto" autoComplete="off" maxLength={300} className="k-campo__entrada" value={m.assunto}
              aria-invalid={erroAssunto ? true : undefined} aria-describedby={erroAssunto ? `${base}-assunto-erro` : undefined}
              onChange={e => setM({ ...m, assunto: e.target.value.replace(/[\r\n]+/g, " ") })} />
          </Campo>
        </Grade>
        {previa.anexos.length > 0 && (
          <div className="k-pilha k-pilha--2" aria-label="Anexos" role="group">
            {previa.anexos.map(a => <Arquivo key={a.nome} tipo="doc" nome={a.nome} detalhe={fmtTamanho(a.tamanho)} />)}
          </div>
        )}
        <Campo rotulo="Corpo" id={`${base}-corpo`} tipo="area">
          <textarea id={`${base}-corpo`} name="corpo" className="k-campo__entrada" rows={6} value={m.corpo}
            onChange={e => setM({ ...m, corpo: e.target.value })} />
        </Campo>
        {pedeReenvio && (
          <label className="k-marcar">
            <input className="k-marcar__caixa" type="checkbox" checked={reenviar} onChange={ev => setReenviar(ev.target.checked)} />
            <span className="k-marcar__texto">Confirmo o reenvio desta versão</span>
          </label>
        )}
        {mudou.length > 0 && (
          <label className="k-marcar">
            <input className="k-marcar__caixa" type="checkbox" checked={comValorDeAntes} onChange={ev => setComValorDeAntes(ev.target.checked)} />
            <span className="k-marcar__texto">Confirmo o envio com o valor do espelho, diferente do aprovado</span>
          </label>
        )}
        {(erro || reservado) && (
          <div ref={respostaDoEnvio} className="k-pilha k-pilha--4">
            {/* do e-mail que ja' saiu, a frase vem com o botao de concluir, logo abaixo */}
            {erro && !reservado?.ja_saiu && <Recusa>{erro}</Recusa>}
            {/* a liberacao do envio preso continua a peca da identidade antiga (usada por outras telas), na ilha dela */}
            {reservado && <div className="ta-legado"><LiberarEnvio tabela="espelhos" id={espelho.id} reserva={reservado}
              aoLiberar={concluido => { setErro(""); if (concluido) aoConcluir(concluido); else aoReler(); }} /></div>}
          </div>
        )}
      </div>
    </Janela>
  );
}

