import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, apiForm, mensagemDeErro, RecusaDaTela, SEM_CONEXAO, semResposta, type ProgressoDoEnvio } from "./api";
import { BarraDoEnvio, textoDoProgresso, useSemPiscar } from "./arquivosKit";
import CampoValor from "./CampoValor";
import { conferenciaMudou, Extrato, MIN_JUSTIFICATIVA_SEM_BOLETIM, type Entrada, type Previa } from "./Espelho";
import { competenciaDaTela, competenciaParaTela, mascaraCompetencia } from "./CampoCompetencia";
import type { BaseSugerida, SugestaoReajuste } from "./CampoReajuste";
import { brl, digitosParaBrl, fmtTamanho } from "./formato";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { Link } from "./Link";
import { compLonga } from "./listaMedicoes";
import { acompanhaOArquivo, EXT_LIDA, LENDO_AINDA, notaDoLido, TETO_PLANILHA_XLSX, useLeitura, type Lido } from "./leituraPlanilha";
import type { Usuario } from "./Login";
import { Botao } from "./medicaoKit";
import { useMensagem } from "./mensagemFlutuante";
import { useNaVista } from "./naVista";
import { useNomesDoCaminho } from "./nomesDoCaminho";
import { DocumentosDaAbertura, type GrupoDocumentos } from "./documentosAbertura";
import { AnuncioCarga, Aviso, CabecaPagina, Campo, Dica, Esqueleto, Falha, Janela, Trava, Vazio, type TrechoCaminho } from "./pecasKit";
import { JA_ENTROU, mesmoArquivo, tomDaRecusa, usePedidoConferido, type Entrou } from "./pedidoConferido";
import { useRascunho } from "./rascunho";
import { avisoDoEmail, centavosDoTexto, mesCivil, type Registrada, type TipoPlanilha } from "./PlanilhaCarta";
import { ir, medicaoDaBusca, parseRota, trocarBusca, type Busca, type Origem, type Rota } from "./rota";
import { anoImpossivel, DATA_MINIMA, fmtCompetencia, fmtDataPura, hojeLocal } from "./tempo";
import { coladoRecusado } from "./valorColado";
import "./medicaoNova.css";

// A Nova medicao no kit (#925, prototipo final aprovado pelo dono em 03/12/2026, prototipos/nova-medicao/final-kit):
// a medicao que ainda nao existe. Na obra com regra de espelho ativa, a primeira tela e' a escolha da porta (#952,
// decisao do dono em 05/12/2026, `?porta=`): "Protocolar medicao", "Registrar envio externo" (o envio por fora grava
// junto, na mesma transacao: `medicao_planilhas.registrar_com_envio`) e o escape "Emitir espelho direto"; sem o passo
// Planilha e carta (MT-PAR, SES, prefeituras), "Registrar planilha" (a carta e' opcional, #953) e o espelho direto. O formulario vem
// preenchido pela medicao anterior (`/planilhas/sugestao`), com os documentos complementares do cadastro, e o Saldo e o
// Contrato ficam ao lado. Os avisos (`/planilhas/avisos`) nao impedem o registro; as recusas sao do servidor. A obra
// sem a regra lanca a medicao a mao (prevista), na mesma pagina. A diretoria nao registra.

type Cabecalho = {
  obra: string; obra_numero?: string | null; orgao: string; contratante?: string | null; contratante_chave?: string | null;
  percentual_lotufo_bp: number; execucao_fim?: string | null; dias_execucao?: number | null; status?: string | null;
  sem_fluxo_medicao?: boolean; passos_medicao?: number[];
};
type Anterior = { medicao_id: number; numero: number; competencia: string; periodo_inicio: string | null; periodo_fim: string | null; pedido_centavos: number | null };
/** Um documento complementar do cadastro do orgao (`planilha_envio.documentos_da_abertura`), na ordem: o que vai no
 *  oficio por ultimo. */
type DocumentoDoCadastro = { tipo: string; rotulo: string; exigida: boolean; no_oficio: boolean;
  /** #953: a peca e' a propria planilha impressa (o PDF da planilha a leva): nao se anexa nem falta */
  na_planilha?: boolean };
type Sugestao = {
  tipo: TipoPlanilha; numero: number; numero_orgao: number | null; competencia: string; periodo_inicio: string; periodo_fim: string;
  anterior: Anterior | null; acumulado_anterior_centavos: number; saldo_centavos: number | null; documentos?: DocumentoDoCadastro[];
  /** #953 (`cartas_medicao.na_abertura`): o contrato tem o texto da carta cadastrado (o sistema monta o PDF) e uma das
   *  cartas leva o reajuste (pede o PDF da planilha de reajuste) */
  carta_montada?: boolean; reajuste_na_carta?: boolean;
  /** #1078 (`cartas_medicao.carta_propria_do_reajuste`): o reajuste enviado por fora tem carta propria, pedida no registro */
  carta_do_reajuste?: boolean;
  /** quantos bytes o e-mail da planilha/carta leva; null onde ela nao sai por e-mail (`planilha_envio.limite_do_email`) */
  limite_do_email?: number | null;
};
/** Por onde a medicao comeca (#952). */
export type Porta = "protocolar" | "externo" | "registrar" | "espelho";
type PortaPlanilha = Exclude<Porta, "espelho">;
const PORTAS: Record<Porta, { titulo: string; texto: string; icone: NomeIconeKit; escape?: boolean }> = {
  protocolar: { titulo: "Protocolar medição", icone: "enviar",
    texto: "Planilha e documentos complementares. Cria a medição em Planilha e carta, onde a carta é assinada e o e-mail ao protocolo sai pelo sistema." },
  externo: { titulo: "Registrar envio externo", icone: "visto", texto: "A planilha já foi ao órgão por fora. Cria a medição em Análise do órgão." },
  // #953 (Q8): onde a planilha nao vai ao orgao a carta e' a da nota e so' existe depois: aqui ela e' opcional
  registrar: { titulo: "Registrar planilha", icone: "planilha", texto: "Planilha da medição; a carta, se já tiver. Cria a medição no primeiro passo desta obra." },
  espelho: { titulo: "Emitir espelho direto", icone: "espelho", escape: true, texto: "Sem planilha nem carta. Cria a medição pelo espelho, com o valor digitado." },
};
/** O que o servidor confere enquanto a pessoa preenche (`medicao_planilhas.avisos_da_tela` e o saldo deste nº). */
type Conferencia = {
  chave: string; avisos: string[]; numero_existente: { medicao_id: number; estado: string; rotulo: string } | null;
  prevista_de_outra_competencia: { medicao_id: number; numero: number; competencia: string } | null;
  obra: { situacao: string | null; desde: string | null }; prazo_execucao: string | null; anterior: Anterior | null;
  acumulado_anterior_centavos: number | null; saldo_centavos: number | null;
};
type Meio = "" | "E-mail" | "SIGA" | "Protocolo no balcão" | "Outro";
const MEIOS: Meio[] = ["E-mail", "SIGA", "Protocolo no balcão", "Outro"];
const NAO_IMPEDE = "Não impede o registro.";
const DATA = /^\d{4}-\d{2}-\d{2}$/;
const COMP = /^\d{4}-(0[1-9]|1[0-2])$/;
/** O que falta na competencia digitada: o formato, ou o ano ("12/0026", que o servidor recusava com o nome do campo do programa). */
const faltaNaCompetencia = (c: string) => (COMP.test(c) ? anoImpossivel(`${c}-01`) : "Competência no formato MM/AAAA, ex.: 11/2026");
const ord = (n: number | string) => `${n}ª`;
/** "13ª medição", "2ª medição de Projeto", "4ª medição de reajuste". */
const nomeDaNova = (numero: string, tipo: string) => `${ord(numero)} medição${tipo === "projeto" ? " de Projeto" : tipo === "reajuste" ? " de reajuste" : ""}`;
/** O texto colado no "Nº do protocolo ou link do SIGA" que e' link (a mesma regra de `medicao_planilhas.e_link`). */
const eLink = (t: string) => { const s = t.trim().toLowerCase(); return s.includes("://") || s.startsWith("www."); };

// ------------------------------------------------------------------------------------------------- pecas do campo

// os mesmos icones do Campo do kit (pecasKitCampos), para o que ele nao cobre: o periodo (varias mensagens), os arquivos
// e a resposta do envio
const ICONE_MSG: Record<"erro" | "aviso", NomeIconeKit> = { erro: "erro", aviso: "alerta" };
/** A mensagem embaixo do campo (.k-campo__mensagem); a cor vem do data-estado do .k-campo. */
function Mensagem({ id, tipo = "erro", children }: { id?: string; tipo?: "erro" | "aviso"; children: ReactNode }) {
  return <p className="k-campo__mensagem" id={id} role={tipo === "erro" ? "alert" : undefined}><IconeKit nome={ICONE_MSG[tipo]} className="k-icone--14" />{children}</p>;
}
const Ajuda = ({ id, children }: { id?: string; children: ReactNode }) => <p className="k-campo__ajuda" id={id}>{children}</p>;
const Traco = () => <span className="k-vazio-valor">—</span>;
const Moeda = ({ c }: { c: number }) => <span className="k-moeda">{brl(c)}</span>;

/** A competencia MM/AAAA (o valor e' "AAAA-MM"). */
function CampoCompetenciaKit({ id, valor, aoMudar, aoDigitar, erro, desligado, rotulo = "Competência" }: {
  id: string; valor: string; aoMudar: (v: string) => void; erro?: string; desligado?: boolean; rotulo?: string;
  /** o texto como digitado ("02/202" inclusive), no lugar de `aoMudar` */
  aoDigitar?: (texto: string) => void;
}) {
  const [digitado, setTexto] = useState(competenciaParaTela(valor));
  // o valor que mudou por fora (a sugestao, a troca do tipo) vale na mesma pintura; o digitado pela metade fica
  const texto = competenciaDaTela(digitado) === valor ? digitado : competenciaParaTela(valor);
  return (
    <Campo rotulo={rotulo} variante="competencia" icone="calendario" erro={erro}>
      <input id={id} name="competencia" inputMode="numeric" placeholder="MM/AAAA…" maxLength={7} autoComplete="off" spellCheck={false} value={texto}
        disabled={desligado} onChange={ev => { const t = mascaraCompetencia(ev.target.value); setTexto(t); if (aoDigitar) aoDigitar(t); else aoMudar(competenciaDaTela(t)); }} />
    </Campo>
  );
}

// ---------------------------------------------------------------------------------------------- reajuste junto

// incompleta: a data-base digitada pela metade (#951), recusada no Registrar em vez de sumir
type Reajuste = { valor: string; dataBase: string; incompleta?: boolean; justificativa?: string };
/** Centavos com sinal -> o texto do campo ("1.234,56" ou "-1.234,56"). */
function centavosParaCampo(c: number): string {
  const t = digitosParaBrl(String(Math.abs(c)));
  return c < 0 ? `-${t}` : t;
}
function sugeridoDaBase(s: SugestaoReajuste, dataBase: string): string {
  const b = s.bases.find(x => x.data_base_mes === dataBase);
  return b?.valor_centavos == null ? "" : centavosParaCampo(b.valor_centavos);
}
const ESCOLHA_A_DATA_BASE = "Escolha a data-base do reajuste.";      // `reajuste.ESCOLHA_A_DATA_BASE`
const faltaDataBase = (sug: SugestaoReajuste | null, valor: Reajuste) => (sug?.bases.length ?? 0) > 1 && !valor.dataBase;
const rotuloBase = (b: BaseSugerida) => (b.aplica_a ? `${fmtCompetencia(b.data_base_mes)} · ${b.aplica_a}` : fmtCompetencia(b.data_base_mes));

/** A sugestao de reajuste da competencia e do nº (`/reajuste/sugestao`): sem base, o reajuste nao aparece, fora o
 *  contrato com reajuste e sem data-base no cadastro (#951, `data_base_digitavel`: a data-base e' digitada). Trocar a
 *  chave tira do campo o que o sistema pos; o digitado para uma medicao nao vai para outra, mas o digitado enquanto o nº
 *  ou a competencia ainda chegavam (`chegando`) fica: e' da medicao que chegar.
 *  `preencher` (#1078): o lancamento a' mao poe o sugerido no campo que a pessoa nao digitou; o reajuste junto da planilha/carta nao (o campo
 *  vem vazio, com o calculado ao lado: o valor sem documento nao entra sem a pessoa digitar). */
function useReajuste(contratoId: number, competencia: string, numero: string, ativo: boolean, valor: Reajuste, aoMudar: (r: Reajuste) => void,
  { tipo = "", preencher = true, chegando = false }: { tipo?: string; preencher?: boolean; chegando?: boolean } = {}) {
  const [sug, setSug] = useState<SugestaoReajuste | null>(null);
  // a medicao que o nº e a competencia dizem; vazia enquanto falta um deles
  const chave = !chegando && COMP.test(competencia) && /^\d{1,3}$/.test(numero) ? `${tipo}|${competencia}|${numero}` : "";
  const doSistema = useRef<string[]>([]);   // os valores que a ultima sugestao podia pôr no campo
  const digitadoPara = useRef("");          // a chave na hora em que a pessoa digitou o valor que esta' no campo
  const atual = useRef({ valor, aoMudar, chave });
  useEffect(() => { atual.current = { valor, aoMudar, chave }; });
  useEffect(() => { digitadoPara.current = valor.valor ? atual.current.chave : ""; }, [valor.valor]);
  useEffect(() => {
    let vivo = true;
    const zerar = () => {
      const { valor: v, chave: agora } = atual.current;
      const fica = ativo && !!v.valor && !doSistema.current.includes(v.valor)
        && (!agora || !digitadoPara.current || digitadoPara.current === agora);
      if ((v.valor && !fica) || v.dataBase) atual.current.aoMudar({ valor: fica ? v.valor : "", dataBase: "" });
    };
    setSug(null);
    zerar();
    if (!ativo || !COMP.test(competencia)) return () => { vivo = false; };
    const num = /^\d{1,3}$/.test(numero) ? `&numero=${numero}` : "";
    const doTipo = tipo ? `&tipo=${tipo}` : "";
    const t = setTimeout(() => {
      api<SugestaoReajuste>(`/api/contratos/${contratoId}/reajuste/sugestao?competencia=${competencia}${num}${doTipo}`)
        .then(r => {
          if (!vivo) return;
          const s = { ...r, bases: r.bases ?? [] };
          setSug(s);
          doSistema.current = [...s.bases, ...(s.pedido_da_prevista ? [s.pedido_da_prevista] : [])]
            .flatMap(b => (b.valor_centavos == null ? [] : [centavosParaCampo(b.valor_centavos)]));
          // o que o sistema pos saiu no comeco desta leitura: o que ha' no campo agora a pessoa digitou, e fica
          const digitado = atual.current.valor.valor;
          if (s.bases.length === 0) {
            // #951: sem data-base no cadastro, o pedido que a prevista desse nº ja' tem vem no campo (nada vai sem a
            // pessoa ver)
            const p = s.data_base_digitavel ? s.pedido_da_prevista : null;
            if (p) atual.current.aoMudar({ valor: digitado || (preencher ? centavosParaCampo(p.valor_centavos) : ""), dataBase: p.data_base_mes ?? "" });
            return;
          }
          // com duas datas-base e nenhuma (ou as duas) com previsao, o servidor nao escolhe, e a tela tambem nao
          const dataBase = s.data_base_mes ?? (s.bases.length === 1 ? s.bases[0].data_base_mes : "");
          atual.current.aoMudar({ dataBase, valor: digitado || (preencher ? sugeridoDaBase(s, dataBase) : "") });
        })
        .catch(() => { if (vivo) setSug(null); });
    }, 250);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, competencia, numero, ativo, tipo, preencher]);
  // o digitado antes de a chave chegar passa a ser da que chegou
  useEffect(() => { if (chave && !digitadoPara.current) digitadoPara.current = chave; }, [chave]);
  return sug;
}

/** O reajuste calculado para a data-base escolhida (#1078): o sugerido do cadastro, que so' entra no campo pelo clique. */
function calculadoDe(sug: SugestaoReajuste | null, valor: Reajuste): { centavos: number; texto: string } | null {
  if (!sug) return null;
  const base = sug.bases.find(b => b.data_base_mes === valor.dataBase);
  if (base?.valor_centavos != null) {
    const de = base.origem_texto ? `, ${base.origem_texto}` : "";
    return { centavos: base.valor_centavos, texto: `Calculado: ${brl(base.valor_centavos)}, data-base ${fmtCompetencia(base.data_base_mes)}${de}.` };
  }
  const p = sug.bases.length === 0 && sug.data_base_digitavel ? sug.pedido_da_prevista : null;
  return p ? { centavos: p.valor_centavos, texto: `Pedido já registrado na prevista: ${brl(p.valor_centavos)}.` } : null;
}

function SecaoReajuste({ sug, valor, aoMudar, numero, desligado, erroValor, erroDataBase, erroJustificativa, lido }: {
  sug: SugestaoReajuste; valor: Reajuste; aoMudar: (r: Reajuste) => void; numero: string; desligado?: boolean; erroValor?: string; erroDataBase?: string;
  erroJustificativa?: string; lido?: Lido;
}) {
  const base = sug.bases.find(b => b.data_base_mes === valor.dataBase);
  const centavos = valorComSinal(valor.valor);
  const daPlanilha = notaDoLido(lido, centavos);
  const calculado = calculadoDe(sug, valor);
  // o calculado de uma data-base nao segue para a outra; o que a pessoa digitou, ou a planilha disse, fica
  const daOutra = !!calculado && centavos === calculado.centavos && lido?.valor_centavos !== centavos;
  // #1078: o calculado fica ao lado, como dica; o campo so' o recebe pelo "Usar o calculado"
  const usar = calculado && centavos !== calculado.centavos && !desligado
    ? <> <button type="button" className="k-link" onClick={() => aoMudar({ ...valor, valor: centavosParaCampo(calculado.centavos), justificativa: "" })}>Usar o calculado</button></>
    : null;
  const dica = base?.aviso ? `${base.aviso.charAt(0).toUpperCase()}${base.aviso.slice(1)}${base.aviso.endsWith(".") ? "" : "."}` : calculado?.texto ?? null;
  const ajuda = daPlanilha?.tipo === "ajuda" ? daPlanilha.texto : dica ? <>{dica}{usar}</> : undefined;
  const pedeJustificativa = justificativaDoReajuste(sug, valor);
  // a frase e' texto corrido: o corretor do navegador vale aqui (o campo nao e' de codigo nem de numero)
  const justificativa = valor.justificativa ?? "";
  const justificar = (t: string) => aoMudar({ ...valor, justificativa: t });
  return (
    <div className="k-form__secao">
      <h3 className="k-form__secao-titulo">Reajuste da mesma competência</h3>
      <div className="k-form__grade k-form__grade--2">
        <Campo rotulo="Reajuste" variante="reais" prefixo="R$" erro={erroValor} aviso={daPlanilha?.tipo === "aviso" ? daPlanilha.texto : undefined}
          ajuda={ajuda}>
          <CampoValor id="nm-reajuste" name="reajuste" value={valor.valor} comSinal onChange={v => aoMudar({ ...valor, valor: v })} />
        </Campo>
        {sug.bases.length === 0 && (
          <CampoCompetenciaKit id="nm-data-base" rotulo="Data-base" valor={valor.dataBase} desligado={desligado} erro={erroDataBase}
            aoMudar={d => aoMudar({ ...valor, dataBase: d })} aoDigitar={t => aoMudar({ ...valor, dataBase: competenciaDaTela(t), incompleta: t !== "" && !competenciaDaTela(t) })} />
        )}
        {sug.bases.length > 1 && (
          <Campo rotulo="Data-base" variante="lista" erro={erroDataBase} ajuda="Alterar a data-base altera o valor calculado.">
            <select id="nm-data-base" value={valor.dataBase} disabled={desligado}
              onChange={ev => aoMudar({ ...valor, dataBase: ev.target.value, ...(daOutra ? { valor: "", justificativa: "" } : {}) })}>
              {!valor.dataBase && <option value="">Escolha…</option>}
              {sug.bases.map(b => <option key={b.data_base_mes} value={b.data_base_mes}>{rotuloBase(b)}</option>)}
            </select>
          </Campo>
        )}
        {pedeJustificativa && (
          <Campo rotulo="Justificativa do valor" className="k-form__largo" erro={erroJustificativa}
            ajuda={`O valor difere do calculado (${brl(pedeJustificativa)}). Ex.: valor da carta de reajuste enviada ao órgão.`}>
            <input id="nm-reajuste-just" name="reajuste_justificativa" maxLength={500} autoComplete="off" value={justificativa} disabled={desligado}
              onChange={ev => justificar(ev.target.value)} />
          </Campo>
        )}
      </div>
      <p className="k-form__nota">
        {centavos ? <>Registra em conjunto a <b>{ord(numero)} medição de reajuste</b>, de {brl(centavos)}. Deixe em branco para não registrar o reajuste agora.</>
          : "Sem valor, a medição de reajuste não é registrada agora."}
      </p>
    </div>
  );
}
/** #1078 (`medicao_planilhas._conferir_reajuste`): o reajuste digitado diferente do calculado da data-base pede a
 *  justificativa. Devolve o calculado quando pede; senao null. O zero e' "nao tem reajuste": nada se registra. */
function justificativaDoReajuste(sug: SugestaoReajuste | null, valor: Reajuste): number | null {
  const centavos = valorComSinal(valor.valor);
  const b = sug?.bases.find(x => x.data_base_mes === valor.dataBase);
  return centavos && b?.valor_centavos != null && centavos !== b.valor_centavos ? b.valor_centavos : null;
}
/** "1.234,56" ou "-1.234,56" -> centavos com sinal; vazio -> null. */
function valorComSinal(t: string): number | null {
  const c = centavosDoTexto(t);
  return c === null ? null : t.trim().startsWith("-") ? -c : c;
}

// ------------------------------------------------------------------------------------------------- o registro

/** As frases do registro; `nome`: a medicao, na hora do clique ("13ª medição de Projeto"). */
const falasDaMedicao = (nome: string) => ({ recusou: "O servidor recusou o registro", naoDeu: `A ${nome} não foi registrada`,
  se: `se a ${nome} foi registrada`, feito: `${nome} registrada` });
const falasDoEspelho = (numero: string) => ({ recusou: "O servidor recusou o espelho", naoDeu: `O espelho da ${ord(numero)} medição não foi gerado`,
  se: `se o espelho da ${ord(numero)} medição foi gerado`, feito: `Espelho da ${ord(numero)} medição gerado` });

/** `abrir`: o que a tentativa de antes gravou tem pagina. `escolher`: o arquivo que mudou no computador nao serve mais. */
type RecusaDoRegistro = { titulo: string; motivo: string; abrir?: () => void; escolher?: boolean };

/** O registro que abre a pagina da medicao, e a recusa dele no alto do formulario (`lugar`). A resposta que se perde nao diz que o
 *  servidor recusou. Quem saiu enquanto gravava fica onde esta', com o que digita la': o fim, ou a recusa, vai na mensagem
 *  flutuante, com a obra, e espera ser lido. */
function useRegistro(falas: ReturnType<typeof falasDaMedicao>, obra: string) {
  const conferir = usePedidoConferido(), mostrar = useMensagem();
  const [recusa, setRecusa] = useState<RecusaDoRegistro | null>(null);
  const lugar = useRef<HTMLFormElement>(null);
  const abrir = useRef<(() => void) | undefined>(undefined);       // a pagina do que a tentativa de antes gravou
  function recusar(e: unknown) {
    const motivo = mensagemDeErro(e);
    // o titulo fala so' deste clique: a tentativa de antes pode ter registrado
    if (e instanceof RecusaDaTela) setRecusa({ titulo: "O registro não foi enviado", motivo, abrir: abrir.current, escolher: true });
    else if (!semResposta(e)) setRecusa({ titulo: falas.recusou, motivo, abrir: abrir.current });
    else setRecusa(motivo === SEM_CONEXAO ? { titulo: falas.naoDeu, motivo } : { titulo: `Não foi possível confirmar ${falas.se}`, motivo: SEM_CONEXAO });
  }
  /** Devolve a recusa, ou `null` se gravou. `destino`: a pagina que se abre para quem ainda esta' nesta. */
  async function gravar<T>(pedido: () => Promise<T>, entrou: Entrou<T>, leva: string | FormData, destino: (r: T) => Rota | Promise<Rota>): Promise<unknown> {
    setRecusa(null);
    abrir.current = undefined;
    try {
      await conferir(pedido, entrou, { leva, formulario: true, lugar: lugar.current, recado: () => ({ naoDeu: falas.naoDeu, se: falas.se, onde: obra }),
        feito: async r => {
          const para = await destino(r);
          if (lugar.current) ir(para, { forcar: true });
          else mostrar({ titulo: `${falas.feito}.`, texto: `${obra}.`, permanente: true,
            acao: { rotulo: para.tela === "medicao" ? "Abrir a medição" : "Abrir a obra", aoClicar: () => ir(para) } });
        },
        jaEntrou: r => { abrir.current = () => void Promise.resolve(destino(r)).then(para => ir(para, { forcar: true })); },
        dizer: motivo => setRecusa(motivo ? { titulo: motivo === JA_ENTROU ? falas.feito : falas.naoDeu, motivo, abrir: abrir.current } : null) });
      return null;
    } catch (e) { recusar(e); return e; }
  }
  return { recusa, lugar, gravar, recusar, limpar: () => setRecusa(null) };
}

function RecusaNoAlto({ recusa, mantidos }: { recusa: RecusaDoRegistro | null; mantidos: string }) {
  const alerta = useRef<HTMLDivElement>(null);
  useNaVista(recusa, () => alerta.current);
  return recusa && (
    <div className="nm-o-alerta" ref={alerta}>
      <Aviso tom={tomDaRecusa(recusa.motivo)} papel="alert" titulo={recusa.titulo}
        acoes={recusa.abrir && <Botao pequeno onClick={recusa.abrir}>Abrir a medição</Botao>}>{recusa.motivo.replace(/\.?$/, ".")}{!recusa.escolher && ` ${mantidos}`}</Aviso>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- cartoes ao lado

function CartaoSaldo({ tipo, numero, acumulado, saldo, pedido, reajuste, carregando }: {
  tipo: TipoPlanilha; numero: string; acumulado: number | null; saldo: number | null; pedido: number | null; reajuste: number | null; carregando: boolean;
}) {
  const nOk = /^\d{1,3}$/.test(numero) && Number(numero) >= 1;
  const linha = (rotulo: string, valor: ReactNode, classe = "", nota?: ReactNode) => (
    <div className={`k-total__linha${classe}`}><dt className="k-total__rotulo">{rotulo}</dt><dd className="k-total__valor">{valor}{nota}</dd></div>
  );
  if (tipo === "projeto" && !carregando) {
    return (
      <section className="k-cartao nm-o-saldo" aria-labelledby="nm-t-saldo">
        <div className="k-cartao__cabeca"><div className="k-cartao__titulos">
          <h2 className="k-titulo-cartao" id="nm-t-saldo">Saldo a executar</h2>{nOk && <p className="k-apoio">{ord(numero)} de Projeto</p>}
        </div></div>
        <div className="k-pilha k-pilha--3">
          <dl className="k-total k-total--lista">{linha("Acumulado anterior", acumulado === null ? <Traco /> : <Moeda c={acumulado} />)}</dl>
          <p className="k-apoio k-apoio--pequeno">Medição de projeto: não há saldo contra o valor do contrato.</p>
        </div>
      </section>
    );
  }
  const depois = saldo !== null && pedido !== null ? saldo - pedido : null;
  const neg = depois !== null && depois < 0 && !carregando;
  return (
    <section className="k-cartao nm-o-saldo" aria-labelledby="nm-t-saldo">
      <div className="k-cartao__cabeca"><div className="k-cartao__titulos">
        <h2 className="k-titulo-cartao" id="nm-t-saldo">Saldo a executar</h2>{!carregando && nOk && <p className="k-apoio">pela {ord(numero)} medição</p>}
      </div></div>
      <div className="k-pilha k-pilha--3">
        <dl className="k-total k-total--lista" aria-live="polite" data-estado={carregando ? "carregando" : undefined} aria-busy={carregando || undefined}>
          {linha("Acumulado anterior", acumulado === null || !nOk ? <Traco /> : <Moeda c={acumulado} />)}
          {linha("Saldo antes desta medição", saldo === null || !nOk ? <Traco /> : <Moeda c={saldo} />)}
          {linha("Valor solicitado", pedido ? <Moeda c={pedido} /> : <Traco />)}
          {linha("Saldo após esta medição", depois === null || !nOk ? <Traco /> : <Moeda c={depois} />,
            ` k-total__linha--resultado${neg ? " k-total__linha--negativo" : ""}`,
            neg ? <span className="k-total__nota">ultrapassa o saldo em <Moeda c={-depois!} /></span> : undefined)}
        </dl>
        {!carregando && reajuste ? (
          <p className="k-apoio k-apoio--pequeno">O reajuste registrado em conjunto, de {brl(reajuste)}, fica fora desta conta: ele não abate o saldo da execução.</p>
        ) : null}
      </div>
    </section>
  );
}

function CartaoContrato({ contratoId, cab, anterior, projeto, bases, carregando, idTitulo = "nm-t-contrato" }: {
  contratoId: number; cab: Cabecalho | null; projeto: boolean; bases: BaseSugerida[]; carregando: boolean;
  /** `null`: o servidor disse que nao ha' anterior; `undefined`: ainda nao se sabe (lendo, ou a leitura falhou) */
  anterior: Anterior | null | undefined;
  /** o espelho direto, montado ao lado do formulario da planilha, tem o seu */
  idTitulo?: string;
}) {
  if (!cab) {
    return (
      <section className="k-cartao nm-o-contrato" aria-busy="true" aria-label="Carregando o contrato">
        <Esqueleto forma="titulo" />{[1, 2, 3].map(i => <Esqueleto key={i} forma="longo" />)}
      </section>
    );
  }
  const vencido = cab.dias_execucao !== null && cab.dias_execucao !== undefined && cab.dias_execucao < 0 ? -cab.dias_execucao : 0;
  const per = (a: Anterior) => {
    const ini = a.periodo_inicio ? fmtDataPura(a.periodo_inicio).slice(0, 5) : null;
    const fim = a.periodo_fim ? fmtDataPura(a.periodo_fim) : null;
    return [ini && fim ? `${ini} a ${fim}` : null, a.pedido_centavos !== null ? `solicitado ${brl(a.pedido_centavos)}` : null].filter(Boolean).join(" · ");
  };
  return (
    <section className="k-cartao nm-o-contrato" aria-labelledby={idTitulo}>
      <div className="k-cartao__cabeca"><div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id={idTitulo}>Contrato</h2></div></div>
      <dl className="k-pares">
        <div className="k-pares__par">
          <dt className="k-pares__rotulo">Medição anterior</dt>
          {carregando ? <dd className="k-pares__valor"><Esqueleto forma="medio" /></dd> : anterior ? (
            <>
              <dd className="k-pares__valor">
                <Link className="k-link k-link--icone" para={{ tela: "medicao", obra: contratoId, id: anterior.medicao_id }} ir={ir} target="_blank" rel="noopener"
                  title="Abre numa aba nova">{ord(anterior.numero)}{projeto ? " de Projeto" : ""} · {compLonga(anterior.competencia)}<IconeKit nome="externo" className="k-icone--14" /></Link>
              </dd>
              {per(anterior) && <dd className="k-pares__valor"><span className="k-apoio k-apoio--pequeno k-num">{per(anterior)}</span></dd>}
            </>
          ) : <dd className="k-pares__valor">{anterior === null ? `Primeira medição${projeto ? " de Projeto" : ""} desta obra` : <Traco />}</dd>}
        </div>
        {bases.length > 0 && (
          <div className="k-pares__par">
            <dt className="k-pares__rotulo">Data-base</dt>
            {bases.map(b => <dd key={b.data_base_mes} className="k-pares__valor">{rotuloBase(b)}</dd>)}
          </div>
        )}
        <div className="k-pares__par">
          <dt className="k-pares__rotulo">Prazo de execução</dt>
          <dd className="k-pares__valor k-num">
            {cab.execucao_fim ? `até ${fmtDataPura(cab.execucao_fim.slice(0, 10))}` : <Traco />}
            {vencido > 0 && <> <span className="k-selo k-selo--ruim k-selo--pequeno">Venceu há {vencido} {vencido === 1 ? "dia" : "dias"}</span></>}
          </dd>
        </div>
      </dl>
    </section>
  );
}

// --------------------------------------------------------------------------------------------- avisos da pagina

function AvisoDaObra({ obra }: { obra: Conferencia["obra"] | undefined }) {
  if (!obra?.situacao) return null;
  const desde = obra.desde ? fmtDataPura(obra.desde.slice(0, 10)) : null;
  const [titulo, texto] = obra.situacao === "suspenso" ? [`Obra suspensa${desde ? ` desde ${desde}` : ""}`, "O registro continua liberado."]
    : obra.situacao === "em_encerramento" ? [`Obra em encerramento${desde ? ` desde ${desde}` : ""}`, "O registro continua liberado."]
    : [`Obra encerrada${desde ? ` em ${desde}` : ""}.`, "Confira antes de registrar uma medição."];
  return <Aviso tom="alerta" titulo={titulo} papel="status">{texto}</Aviso>;
}

// ------------------------------------------------------------------------------------------------ formulario

type Erros = Partial<Record<"numero" | "competencia" | "periodo" | "valor" | "reajusteValor" | "reajusteDataBase" | "reajusteJust" | "oficio" | "planilha"
  | "reajusteCarta" | "eData" | "eMeio" | "eQual", string>>;
const ORDEM: [keyof Erros, string][] = [["numero", "nm-numero"], ["competencia", "nm-competencia"], ["periodo", "nm-inicio"], ["valor", "nm-valor"],
  ["reajusteValor", "nm-reajuste"], ["reajusteDataBase", "nm-data-base"], ["reajusteJust", "nm-reajuste-just"],
  ["oficio", "nm-oficio-anexar"], ["planilha", "nm-planilha-anexar"], ["reajusteCarta", "nm-reajuste-carta-anexar"],
  ["eData", "nm-edata"], ["eMeio", "nm-meio"], ["eQual", "nm-qual"]];
// a Carta e a Planilha sao linhas da mesma lista dos documentos complementares (arrastar ou clicar)
const CARTA = { chave: "oficio", id: "nm-oficio", rotulo: "Carta de Ofício assinada (PDF)", exts: ["pdf"] };
const PLANILHA = { chave: "planilha", id: "nm-planilha", rotulo: "Planilha (.xlsx ou PDF)", exts: ["xlsx", "pdf"] };
const EXTS_COMPLEMENTAR = ["pdf", "xlsx"];   // `api_medicoes.peca_validada`
// #1020: os tetos do servidor, conferidos ao anexar: a recusa vem com o arquivo e o tamanho, nao so' no fim do registro
const MB = 1024 * 1024;
const TETO_OFICIO = 40 * MB;       // `pdfs.TETO_BYTES_PACOTE`: o mesmo do "Anexar assinada" do passo
const TETO_PLANILHA = 25 * MB;     // `api_medicoes.TETO_PLANILHA`: a planilha em PDF
const TETO_REGISTRO = 44 * MB;
const TETO_COMPLEMENTARES = 40 * MB;   // `api_medicoes.TETO_DOCUMENTOS_NA_ABERTURA`, somados     // `limites.TETO_MULTIPART` menos a folga do multipart (`assinados_envio.TETO_REGISTRO`)
const SEM_MEMORIA = "Anexe a planilha em PDF ou uma versão sem as abas de memória.";
const PDF_GRANDE = `Anexe a planilha em .xlsx (até ${TETO_PLANILHA_XLSX / MB} MB) ou um PDF menor.`;
// #953 (Q5, Q9): os arquivos da planilha que entram nas cartas (`cartas_medicao.ARQUIVOS`), opcionais na abertura
const PLANILHA_PDF = { chave: "planilha_pdf", id: "nm-planilha-pdf", rotulo: "PDF da planilha", exts: ["pdf"] };
const REAJUSTE_XLSX = { chave: "reajuste_xlsx", id: "nm-reajuste-xlsx", rotulo: "Planilha de reajuste (.xlsx)", exts: ["xlsx"] };
const REAJUSTE_PDF = { chave: "reajuste_pdf", id: "nm-reajuste-pdf", rotulo: "PDF da planilha de reajuste", exts: ["pdf"] };
// #1078: no envio externo, a carta propria do reajuste (a que foi ao orgao) e a planilha dele
const CARTA_REAJUSTE = { chave: "reajuste_carta", id: "nm-reajuste-carta", rotulo: "Carta do reajuste assinada (PDF)", exts: ["pdf"] };
const PLANILHA_REAJUSTE = { ...REAJUSTE_XLSX, rotulo: "Planilha do reajuste (.xlsx)" };
/** A chave da linha -> o campo do estado (os documentos complementares ficam em `docs`). */
const CAMPO_DO_ARQUIVO = { oficio: "oficio", planilha: "planilha", planilha_pdf: "planilhaPdf", reajuste_xlsx: "reajusteXlsx", reajuste_pdf: "reajustePdf",
  reajuste_carta: "reajusteCarta" } as const;
const ehArquivo = (chave: string): chave is keyof typeof CAMPO_DO_ARQUIVO => Object.hasOwn(CAMPO_DO_ARQUIVO, chave);

/** A data do cabecalho Date de um .eml, no dia de Cuiaba; sem ela, nula. */
async function dataDoEml(f: File): Promise<string | null> {
  try {
    const cabeca = (await f.slice(0, 65536).text()).split(/\r?\n\r?\n/)[0];
    const m = /^Date:\s*(.+)$/im.exec(cabeca);
    const d = m ? new Date(m[1].trim()) : null;
    if (!d || Number.isNaN(d.getTime())) return null;
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    return DATA.test(p) ? p : null;
  } catch { return null; }
}

/** A versao 1 da medicao, como o servidor a guarda (`sha256`: a carta de oficio). */
type PrimeiraVersao = { versao: number; periodo_inicio: string; periodo_fim: string; valor_pedido_centavos: number; sha256?: string | null; sha256_planilha?: string | null };

type Estado = {
  tipo: TipoPlanilha; numero: string; numeroOrgao: string; comNumeroOrgao: boolean; competencia: string; inicio: string; fim: string;
  valor: string; reajuste: Reajuste; oficio: File | null; planilha: File | null;
  /** #953: o PDF exportado do Excel, a planilha de reajuste em arquivo separado e o PDF dela */
  planilhaPdf: File | null; reajusteXlsx: File | null; reajustePdf: File | null;
  /** #1078: a carta do reajuste que foi ao orgao por fora */
  reajusteCarta: File | null;
  /** os documentos complementares anexados, pelo tipo do cadastro */
  docs: Record<string, File | null>;
  eData: string; eDataDoEml: string; eMeio: Meio; eQual: string; eProt: string; eEml: File | null; meioPeloLink: boolean;
};

function FormularioPlanilha({ contratoId, cab, inicial, tipoInicial, porta, visivel = true, aoTrocar, aoSujar, aoCancelar, aoTitulo }: {
  contratoId: number; cab: Cabecalho; inicial: { numero?: number; competencia?: string }; tipoInicial?: TipoPlanilha;
  porta: PortaPlanilha;
  /** escondido enquanto a pessoa volta a' escolha: o preenchido fica para a porta que ela escolher de novo */
  visivel?: boolean; aoTrocar: () => void;
  aoSujar: (texto: string | null) => void; aoCancelar: () => void; aoTitulo: (t: { titulo: string; complemento: string | null }) => void;
}) {
  const [tipoPedido, setTipoPedido] = useState<TipoPlanilha | null>(tipoInicial ?? null);
  const [trocouTipo, setTrocouTipo] = useState(false);
  const [sug, setSug] = useState<Sugestao | null>(null);
  const [erroSug, setErroSug] = useState("");
  const [vez, setVez] = useState(0);
  const [s, setS] = useState<Estado>({ tipo: tipoInicial ?? "execucao", numero: "", numeroOrgao: "", comNumeroOrgao: false, competencia: "", inicio: "",
    fim: "", valor: "", reajuste: { valor: "", dataBase: "" }, oficio: null, planilha: null, planilhaPdf: null, reajusteXlsx: null, reajustePdf: null, reajusteCarta: null, docs: {}, eData: "", eDataDoEml: "", eMeio: "",
    eQual: "", eProt: "", eEml: null, meioPeloLink: false });
  const [conf, setConf] = useState<Conferencia | null>(null);
  const [tentou, setTentou] = useState(false);
  const [registrando, setRegistrando] = useState(false);
  // #1078: o quanto ja' subiu dos arquivos, enquanto registra
  const [progresso, setProgresso] = useState<ProgressoDoEnvio | null>(null);
  const { lugar, ...registro } = useRegistro(falasDaMedicao(nomeDaNova(s.numero, s.tipo)), cab.obra);
  const [conferido, setConferido] = useState<number | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  // a outra porta comeca sem os erros e a recusa desta (o preenchido fica)
  const [portaDosErros, setPortaDosErros] = useState(porta);
  if (portaDosErros !== porta) { setPortaDosErros(porta); setTentou(false); registro.limpar(); }
  const muda = (p: Partial<Estado>) => setS(x => ({ ...x, ...p }));
  const envioNaObra = (cab.passos_medicao ?? [1]).includes(1);
  // o nº do endereco e' de uma serie: trocado o Tipo, ele sai, com o mes que veio junto (a prevista dessa serie). O mes que
  // veio sozinho e' o que a pessoa escolheu na Fila, e vale para qualquer Tipo
  const inicialNumero = trocouTipo ? undefined : inicial.numero;
  const inicialComp = trocouTipo && inicial.numero !== undefined ? undefined : inicial.competencia;

  // a sugestao do tipo (e da competencia que veio da Fila ou da janela Iniciar processo)
  useEffect(() => {
    let vivo = true;
    const q = new URLSearchParams();
    if (tipoPedido) q.set("tipo", tipoPedido);
    if (inicialComp) q.set("competencia", inicialComp);
    setErroSug("");
    api<Sugestao>(`/api/contratos/${contratoId}/planilhas/sugestao${q.size ? `?${q}` : ""}`)
      .then(r => {
        if (!vivo) return;
        setSug(r);
        const numero = String(inicialNumero ?? r.numero);
        const orgao = r.numero_orgao !== null && Number(numero) === r.numero ? String(r.numero_orgao) : "";
        setS(x => ({ ...x, tipo: r.tipo, numero, numeroOrgao: orgao, comNumeroOrgao: !!orgao && orgao !== numero,
          competencia: r.competencia, inicio: r.periodo_inicio, fim: r.periodo_fim }));
      })
      .catch(e => { if (vivo) setErroSug(mensagemDeErro(e)); });
    return () => { vivo = false; };
  }, [contratoId, tipoPedido, inicialNumero, inicialComp, vez]);

  // a conferencia do servidor (300 ms depois da ultima mudanca)
  const chave = `${s.tipo}|${s.numero}|${s.competencia}`;
  useEffect(() => {
    if (!/^\d{1,3}$/.test(s.numero) || !COMP.test(s.competencia) || !DATA.test(s.inicio)) { setConf(null); return; }
    let vivo = true;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ tipo: s.tipo, numero: s.numero, competencia: s.competencia, periodo_inicio: s.inicio });
      if (DATA.test(s.fim)) q.set("periodo_fim", s.fim);
      api<Omit<Conferencia, "chave">>(`/api/contratos/${contratoId}/planilhas/avisos?${q}`)
        .then(r => { if (vivo) setConf({ ...r, chave: `${s.tipo}|${s.numero}|${s.competencia}`, avisos: r.avisos ?? [] }); })
        .catch(() => { if (vivo) setConf(null); });         // aviso nao impede: sem a leitura, nada aparece
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, s.tipo, s.numero, s.competencia, s.inicio, s.fim]);

  // #951 (P01): o reajuste da mesma competencia acompanha a planilha/carta de execucao e a de projeto
  const reajSug = useReajuste(contratoId, s.competencia, s.numero, !!sug, s.reajuste, r => muda({ reajuste: r }), { tipo: s.tipo, preencher: false });
  const comReajuste = !!reajSug && (reajSug.bases.length > 0 || !!reajSug.data_base_digitavel);
  const lendo = !sug || sug.tipo !== s.tipo;
  const confDoNumero = conf && conf.chave === chave ? conf : null;
  const nOk = /^\d{1,3}$/.test(s.numero) && Number(s.numero) >= 1;
  const doSugerido = sug && String(sug.numero) === s.numero && sug.tipo === s.tipo;
  // o nº no orgao sugerido vale mesmo com o campo escondido, enquanto o nº da medicao for o sugerido
  const noOrgao = s.comNumeroOrgao || doSugerido ? s.numeroOrgao.trim() : "";
  const anterior = confDoNumero ? confDoNumero.anterior : doSugerido ? sug!.anterior : undefined;
  // #995: o acumulado da execucao depende da competencia (o projeto entra pela competencia): o da sugestao so' na dela
  const daSugestao = doSugerido && sug!.competencia === s.competencia;
  const acumulado = confDoNumero ? confDoNumero.acumulado_anterior_centavos : daSugestao ? sug!.acumulado_anterior_centavos : null;
  const saldo = confDoNumero ? confDoNumero.saldo_centavos : daSugestao ? sug!.saldo_centavos : null;
  const pedido = centavosDoTexto(s.valor);
  // zero e' "nao tem": como o campo vazio, nao registra a medicao de reajuste
  const reajuste = (comReajuste && valorComSinal(s.reajuste.valor)) || null;
  const comEnvio = envioNaObra && porta === "externo";
  const cartaOpcional = porta === "registrar";
  // #953 (Q4): no Protocolar a carta nao se anexa: o sistema a monta (ou, sem texto cadastrado, ela se anexa) no passo
  const comCarta = porta !== "protocolar";
  const oficio = comCarta ? s.oficio : null;
  // #953 (Q5, Q9, Q10): os arquivos que entram nas cartas montadas pelo sistema, so' no Protocolar
  const montada = porta === "protocolar" && !!sug?.carta_montada;
  const medicaoDeReajuste = reajuste !== null && !!s.reajuste.valor;
  // #1078: no envio externo, com o reajuste preenchido, a planilha do reajuste e a carta dele (onde ela e' propria)
  const reajusteFora = comEnvio && comReajuste && medicaoDeReajuste;
  const linhaCartaReajuste = reajusteFora && sug?.carta_do_reajuste !== false;
  const linhaReajuste = (porta === "protocolar" && comReajuste) || reajusteFora;
  const linhaReajustePdf = porta === "protocolar" && linhaReajuste && montada && !!sug?.reajuste_na_carta;
  const cartaReajuste = linhaCartaReajuste ? s.reajusteCarta : null;
  const daPlanilha: { linha: typeof PLANILHA_PDF; arquivo: File }[] = [
    ...(montada && s.planilhaPdf ? [{ linha: PLANILHA_PDF, arquivo: s.planilhaPdf }] : []),
    ...(linhaReajuste && medicaoDeReajuste && s.reajusteXlsx ? [{ linha: REAJUSTE_XLSX, arquivo: s.reajusteXlsx }] : []),
    ...(linhaReajustePdf && medicaoDeReajuste && s.reajustePdf ? [{ linha: REAJUSTE_PDF, arquivo: s.reajustePdf }] : []),
    ...(cartaReajuste ? [{ linha: CARTA_REAJUSTE, arquivo: cartaReajuste }] : []),
  ];
  // os documentos complementares do cadastro: so' nas portas com o passo Planilha e carta; o que vai no oficio se
  // anexa onde o sistema monta a carta (Q10)
  const complementares = porta !== "registrar" ? sug?.documentos ?? [] : [];
  const naCarta = (d: DocumentoDoCadastro) => d.no_oficio && montada && !d.na_planilha;
  const anexaveis = complementares.filter(d => !d.no_oficio || naCarta(d));
  const anexados = anexaveis.filter(d => s.docs[d.tipo]);

  // #952: a planilha anexada preenche o valor e o reajuste que a pessoa nao digitou (o digitado sempre vale)
  const paraLer = [s.planilha, linhaReajuste ? s.reajusteXlsx : null].filter((f): f is File => !!f);
  const { leitura, lendo: lendoPlanilha } = useLeitura(contratoId, paraLer, { numero: s.numero, numeroOrgao: noOrgao, competencia: COMP.test(s.competencia) ? s.competencia : undefined }, s.valor);
  const preenchido = useRef<{ valor: string; reajuste: string }>({ valor: "", reajuste: "" });
  // enquanto le a planilha nova, sem planilha lida (o arquivo saiu, virou PDF) ou com a leitura que nao preencheu, o valor
  // que o leitor pos sai do campo: o campo nao fica com o valor de um arquivo que ja' nao vale
  useEffect(() => {
    const p: Partial<Estado> = {};
    const seguir = (campo: "valor" | "reajuste", noCampo: string, lido: number | null | undefined): string => {
      if (!acompanhaOArquivo(noCampo, preenchido.current[campo])) return noCampo;
      // zero nao preenche: "0,00" registraria uma medicao de reajuste de R$ 0
      return (preenchido.current[campo] = lido && lido > 0 ? centavosParaCampo(lido) : "");
    };
    const valor = seguir("valor", s.valor, leitura?.medicao.valor_centavos);
    if (valor !== s.valor) p.valor = valor;
    if (comReajuste) {
      // #1078: o calculado nao entra no campo; so' o lido da planilha (documento) preenche o que a pessoa nao digitou
      const rj = seguir("reajuste", s.reajuste.valor, leitura?.reajuste.valor_centavos);
      if (rj !== s.reajuste.valor) p.reajuste = { ...s.reajuste, valor: rj };
    }
    if (Object.keys(p).length) muda(p);
  }, [leitura, reajSug, comReajuste]);    // eslint-disable-line react-hooks/exhaustive-deps
  const notaValor = notaDoLido(leitura?.medicao, pedido);
  // #1019: a planilha nao lida pelo mesmo motivo nos dois valores avisa uma vez, no valor da medicao
  const mesmoMotivo = !!leitura && leitura.medicao.valor_centavos === null && leitura.reajuste.valor_centavos === null
    && leitura.medicao.motivo === leitura.reajuste.motivo;
  const lidoReajuste = mesmoMotivo ? undefined : leitura?.reajuste;

  // o titulo da pagina: "12ª medição e reajuste · nova, competência novembro de 2026"
  useEffect(() => {
    if (!visivel) return;
    if (lendo || !nOk || !COMP.test(s.competencia)) { aoTitulo({ titulo: "Nova medição", complemento: null }); return; }
    const r = reajuste ? " e reajuste" : "";
    aoTitulo({ titulo: `${ord(s.numero)} medição${s.tipo === "projeto" ? " de Projeto" : ""}${r}`, complemento: `· nova, competência ${compLonga(s.competencia)}` });
  }, [visivel, lendo, nOk, s.numero, s.tipo, s.competencia, reajuste, aoTitulo]);

  // o que se perde ao sair (a janela de descartar cita so' o que foi preenchido)
  const sujo = (() => {
    if (!sug) return null;
    const itens: [string, "m" | "f", number][] = [];
    if (pedido) itens.push([`o valor digitado (${brl(pedido)})`, "m", 1]);
    if (oficio && s.planilha) itens.push(["o ofício e a planilha anexados", "m", 2]);
    else if (oficio) itens.push(["o ofício anexado", "m", 1]);
    else if (s.planilha) itens.push(["a planilha anexada", "f", 1]);
    if (montada && s.planilhaPdf) itens.push(["o PDF da planilha anexado", "m", 1]);
    if (linhaReajuste && s.reajusteXlsx) itens.push(["a planilha de reajuste anexada", "f", 1]);
    if (linhaReajustePdf && s.reajustePdf) itens.push(["o PDF da planilha de reajuste anexado", "m", 1]);
    if (cartaReajuste) itens.push(["a carta do reajuste anexada", "f", 1]);
    if (anexados.length) itens.push([anexados.length === 1 ? "o documento complementar anexado" : "os documentos complementares anexados", "m", anexados.length]);
    if (comEnvio && (s.eData || s.eMeio || s.eProt.trim() || s.eEml)) itens.push(["os dados do envio", "m", 2]);
    if (s.tipo !== sug.tipo || s.numero !== String(inicialNumero ?? sug.numero) || s.competencia !== sug.competencia || s.inicio !== sug.periodo_inicio || s.fim !== sug.periodo_fim) {
      itens.push(["as mudanças na sugestão", "f", 2]);
    }
    if (!itens.length) return null;
    const lista = itens.length === 1 ? itens[0][0] : `${itens.slice(0, -1).map(i => i[0]).join(", ")} e ${itens[itens.length - 1][0]}`;
    const plural = itens.length > 1 || itens[0][2] > 1;
    const fem = itens.every(i => i[1] === "f");
    return `${lista.charAt(0).toUpperCase()}${lista.slice(1)} não ${plural ? "serão" : "será"} ${fem ? "guardada" : "guardado"}${plural ? "s" : ""}.`;
  })();
  useEffect(() => { aoSujar(sujo); }, [sujo, aoSujar]);

  // avisos do valor: o saldo passado e o valor muito abaixo do anterior (quem digita so' os reais grava cem vezes menos)
  let avisoValor: ReactNode = null;
  if (s.tipo === "execucao" && pedido && nOk && saldo !== null && pedido > saldo) {
    avisoValor = <>O valor solicitado ultrapassa o saldo a executar em {brl(pedido - saldo)}. {NAO_IMPEDE}</>;
  }
  const baixo = s.tipo === "execucao" && !!pedido && !!anterior?.pedido_centavos && pedido * 10 < anterior.pedido_centavos;
  if (!avisoValor && baixo) {
    avisoValor = <>O valor solicitado é inferior a 10% do solicitado na {ord(anterior!.numero)} medição ({brl(anterior!.pedido_centavos)}). Confira os
      centavos: os dígitos entram pela direita, e {brl(pedido)} é o valor que será enviado ao órgão.{conferido === pedido
        ? " Se o valor estiver correto, clique novamente em Registrar e abrir a medição." : ""}</>;
  }

  function tamanhos(): Erros {
    const e: Erros = {};
    const acima = (f: File, teto: number, de: string) => `${f.name} tem ${fmtTamanho(f.size)}, acima de ${teto / MB} MB, o limite ${de}.`;
    const tetoPlanilha = s.planilha && EXT_LIDA.test(s.planilha.name) ? TETO_PLANILHA_XLSX : TETO_PLANILHA;
    if (s.planilha && s.planilha.size > tetoPlanilha) {
      e.planilha = `${acima(s.planilha, tetoPlanilha, "da planilha")} ${tetoPlanilha === TETO_PLANILHA ? PDF_GRANDE : SEM_MEMORIA}`;
    }
    if (oficio && oficio.size > TETO_OFICIO) e.oficio = acima(oficio, TETO_OFICIO, "da carta");
    const eml = comEnvio && s.eMeio === "E-mail" ? s.eEml : null;
    const soma = [oficio, s.planilha, eml, ...daPlanilha.map(d => d.arquivo), ...anexados.map(d => s.docs[d.tipo])]
      .reduce((t, f) => t + (f?.size ?? 0), 0);
    if (soma > TETO_REGISTRO && !e.planilha) {
      e.planilha = `Os arquivos anexados somam ${fmtTamanho(soma)}, acima de ${TETO_REGISTRO / MB} MB, o limite de um registro. ${SEM_MEMORIA}`;
    }
    return e;
  }
  /** Os outros anexos acima do teto, pela chave do campo: a planilha de reajuste (40 MB) e os complementares somados
   *  (40 MB; o erro vai no maior deles) */
  function outrosGrandes(): Record<string, string> {
    const r: Record<string, string> = {};
    const xlsx = linhaReajuste ? s.reajusteXlsx : null;
    if (xlsx && xlsx.size > TETO_PLANILHA_XLSX) {
      r[REAJUSTE_XLSX.chave] = `${xlsx.name} tem ${fmtTamanho(xlsx.size)}, acima de ${TETO_PLANILHA_XLSX / MB} MB, o limite da planilha. ${SEM_MEMORIA}`;
    }
    const docs = anexados.map(d => ({ tipo: d.tipo, f: s.docs[d.tipo]! }));
    const soma = docs.reduce((t, d) => t + d.f.size, 0);
    if (soma > TETO_COMPLEMENTARES) {
      const maior = docs.reduce((a, b) => (b.f.size > a.f.size ? b : a));
      r[maior.tipo] = `Os documentos complementares somam ${fmtTamanho(soma)}, acima de ${TETO_COMPLEMENTARES / MB} MB. `
        + "Reduza ou deixe de fora o maior.";
    }
    return r;
  }
  const grandes = outrosGrandes();
  // o que passa do e-mail se diz ja' ao anexar, e nao depois de a carta voltar assinada
  const noEmail = comEnvio ? 0 : [oficio, s.planilha, ...daPlanilha.map(d => d.arquivo), ...anexados.map(d => s.docs[d.tipo])]
    .reduce((t, f) => t + (f?.size ?? 0), 0);
  const avisoEmail = avisoDoEmail(noEmail, sug?.limite_do_email);

  function validar(): Erros {
    const e: Erros = tamanhos();
    if (!nOk || Number(s.numero) > 999) e.numero = "Informe o nº da medição (de 1 a 999).";
    e.competencia = faltaNaCompetencia(s.competencia);
    if (!DATA.test(s.inicio) || !DATA.test(s.fim)) e.periodo = "Informe o início e o fim do período.";
    else if (s.inicio > s.fim) e.periodo = "O início do período é depois do fim.";
    else e.periodo = anoImpossivel(s.inicio) ?? anoImpossivel(s.fim);
    if (!pedido) e.valor = lendoPlanilha ? LENDO_AINDA : "Informe o valor solicitado.";
    // #953 (Q9): a planilha de reajuste vai com a medicao de reajuste; sem o valor, nao ha' com o que ir
    if (linhaReajuste && !medicaoDeReajuste && (s.reajusteXlsx || (linhaReajustePdf && s.reajustePdf))) {
      e.reajusteValor = "Informe o reajuste: a planilha de reajuste anexada vai com ele.";
    }
    if (reajuste !== null && s.reajuste.incompleta) e.reajusteDataBase = "Data-base no formato MM/AAAA, ex.: 04/2025";
    if (medicaoDeReajuste && faltaDataBase(reajSug, s.reajuste)) e.reajusteDataBase = ESCOLHA_A_DATA_BASE;
    // #1078 (`medicao_planilhas._conferir_reajuste`): o valor diferente do calculado vai com a justificativa
    if (medicaoDeReajuste && justificativaDoReajuste(reajSug, s.reajuste) !== null
      && (s.reajuste.justificativa ?? "").trim().length < MIN_JUSTIFICATIVA_REAJUSTE) {
      e.reajusteJust = `Escreva por que o reajuste difere do calculado, com ${MIN_JUSTIFICATIVA_REAJUSTE} caracteres ou mais.`;
    }
    if (!s.oficio && !cartaOpcional && comEnvio) e.oficio = "Anexe a carta de ofício assinada.";   // #953 parte B
    if (!s.planilha) e.planilha = "Anexe a planilha.";
    if (linhaCartaReajuste && !s.reajusteCarta) e.reajusteCarta = "Anexe a carta do reajuste assinada: o reajuste enviado por fora vai com ela.";
    if (comEnvio) {
      if (!s.eData) e.eData = "Informe a data do envio.";
      else if (!DATA.test(s.eData)) e.eData = "Data no formato dd/mm/aaaa.";
      else if (s.eData > hojeLocal()) e.eData = "A data do envio não pode ser futura.";
      else e.eData = anoImpossivel(s.eData);
      if (!s.eMeio) e.eMeio = "Informe o meio do envio.";
      if (s.eMeio === "Outro" && !s.eQual.trim()) e.eQual = "Informe o meio utilizado.";
    }
    return e;
  }
  // depois da primeira tentativa, o erro acompanha a digitacao (e some quando o campo fica certo)
  // o tamanho acima do teto aparece ja' ao anexar (#1020)
  const erros: Erros = tentou ? validar() : tamanhos();

  // o Registrar confere o formulario e abre a janela de confirmacao (o que vai e o que falta); o Confirmar grava
  function registrar() {
    setTentou(true);
    const e = validar();
    const primeiro = ORDEM.find(([k]) => e[k]);
    if (primeiro) { document.getElementById(primeiro[1])?.focus(); return; }
    if (coladoRecusado("nm-valor", "nm-reajuste")) return;
    const grande = Object.keys(grandes)[0];
    if (grande) { document.getElementById(`${grande === REAJUSTE_XLSX.chave ? REAJUSTE_XLSX.id : `nm-doc-${grande}`}-anexar`)?.focus(); return; }
    if (lendo) return;
    // o primeiro clique com o valor muito baixo nao grava: volta ao campo e pede a conferencia
    if (baixo && conferido !== pedido) { setConferido(pedido); document.getElementById("nm-valor")?.focus(); return; }
    setConfirmando(true);
  }

  async function gravar() {
    setRegistrando(true);
    const fd = new FormData();
    fd.append("numero", s.numero);
    fd.append("tipo", s.tipo);
    fd.append("competencia", s.competencia);
    fd.append("periodo_inicio", s.inicio);
    fd.append("periodo_fim", s.fim);
    fd.append("valor", s.valor);
    if (noOrgao) fd.append("numero_orgao", noOrgao);
    if (reajuste !== null && s.reajuste.valor) {
      fd.append("reajuste_valor", s.reajuste.valor);
      if (s.reajuste.dataBase) fd.append("reajuste_data_base", s.reajuste.dataBase);
      if (justificativaDoReajuste(reajSug, s.reajuste) !== null) fd.append("reajuste_justificativa", (s.reajuste.justificativa ?? "").trim());
    }
    if (oficio) fd.append("oficio", oficio);
    fd.append("planilha", s.planilha!);
    for (const { linha, arquivo } of daPlanilha) fd.append(linha.chave, arquivo);
    for (const d of anexados) { fd.append("documentos", s.docs[d.tipo]!); fd.append("documentos_tipos", d.tipo); }
    if (envioNaObra) {
      fd.append("enviada", comEnvio ? "sim" : "nao");
      if (comEnvio) {
        fd.append("enviado_em", s.eData);
        fd.append("meio", s.eMeio === "Outro" ? s.eQual.trim() : s.eMeio);
        if (s.eProt.trim()) fd.append("numero_protocolo", s.eProt.trim());
        if (s.eMeio === "E-mail" && s.eEml) fd.append("eml", s.eEml);
      }
    }
    // o nº so' existe uma vez na obra, e a versao 1 traz a planilha e a carta deste registro
    const entrou = async () => {
      const lista = await api<{ id: number; numero: number; tipo: string; competencia: string }[]>(`/api/contratos/${contratoId}/medicoes`);
      const id = lista.find(m => m.numero === Number(s.numero) && m.tipo === s.tipo && m.competencia === s.competencia)?.id;
      if (id === undefined) return null;
      const v = (await api<{ planilhas?: PrimeiraVersao[] }>(`/api/medicoes/${id}`)).planilhas?.find(x => x.versao === 1);
      return v && v.periodo_inicio === s.inicio && v.periodo_fim === s.fim && v.valor_pedido_centavos === pedido
        && await mesmoArquivo(s.planilha, { sha256: v.sha256_planilha ?? null }) && await mesmoArquivo(oficio, { sha256: v.sha256 ?? null }) ? { medicao_id: id } : null;
    };
    setProgresso(null);
    const erro = await registro.gravar(() => apiForm<Pick<Registrada, "medicao_id">>(`/api/contratos/${contratoId}/planilhas`, fd, setProgresso), entrou, fd, r => {
      aoSujar(null);
      return { tela: "medicao", obra: contratoId, id: r.medicao_id };
    });
    if (erro === null) return;
    setRegistrando(false);
    setProgresso(null);
    setConfirmando(false);
  }

  if (erroSug && !sug) {
    return (
      <div className="k-falha k-falha--corpo" role="alert">
        <IconeKit nome="selo-ruim" className="k-falha__icone" />
        <p className="k-falha__titulo">Não foi possível abrir a nova medição: {erroSug}</p>
        <p className="k-falha__texto">Nada foi salvo.</p>
        <div className="k-falha__acao"><button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setVez(v => v + 1)}>Tentar novamente</button></div>
      </div>
    );
  }

  // a confirmacao diz a data-base so' onde houve escolha
  const baseEscolhida = (reajSug?.bases.length ?? 0) > 1 ? reajSug!.bases.find(b => b.data_base_mes === s.reajuste.dataBase) : undefined;
  const ultimo = (confDoNumero?.avisos.length ?? 0) - 1;
  const avisosPeriodo = !lendo && confDoNumero ? confDoNumero.avisos.map((a, i) => <Mensagem key={a} tipo="aviso">{`${a}.`.replace(/\.\.$/, ".")}{i === ultimo ? ` ${NAO_IMPEDE}` : ""}</Mensagem>) : [];
  const existe = confDoNumero?.numero_existente;
  const prevista = confDoNumero?.prevista_de_outra_competencia;
  // de onde vem o inicio sugerido quando nao e' o dia 1 da competencia (periodo quebrado)
  const inicioDoMes = COMP.test(s.competencia) ? mesCivil(s.competencia)[0] : "";
  const origemPeriodo = anterior?.periodo_fim && s.inicio && s.inicio !== inicioDoMes && s.inicio === diaSeguinte(anterior.periodo_fim)
    ? `Começa no dia seguinte ao fim da ${ord(anterior.numero)} medição, ${fmtDataPura(anterior.periodo_fim)}.` : null;
  const dataDoEnvio = (() => {
    if (!s.eData || !DATA.test(s.eData)) return null;
    const doEml = s.eEml && s.eDataDoEml && s.eData === s.eDataDoEml ? "Lida do e-mail anexado. " : "";
    // anterior ao periodo medido: provavel engano de data, mas avisa e segue (o servidor nao recusa)
    if (DATA.test(s.inicio) && s.eData < s.inicio) return { tipo: "aviso" as const, texto: `${doEml}Antes do início do período, ${fmtDataPura(s.inicio)}. ${NAO_IMPEDE}` };
    if (DATA.test(s.fim) && s.eData < s.fim) return { tipo: "aviso" as const, texto: `${doEml}Antes do fim do período, ${fmtDataPura(s.fim)}. ${NAO_IMPEDE}` };
    if (doEml) return { tipo: "ajuda" as const, texto: "Lida do e-mail anexado; corrija se necessário." };
    return null;
  })();
  const meioFrase = s.eMeio === "E-mail" ? ", por e-mail" : s.eMeio === "SIGA" ? ", pelo SIGA" : s.eMeio === "Protocolo no balcão" ? ", por protocolo no balcão"
    : s.eMeio === "Outro" ? (s.eQual.trim() ? `, por outro meio (“${s.eQual.trim()}”)` : ", por outro meio") : "";
  const efeitoReaj = reajuste ? <>a <b>{ord(s.numero)} medição de reajuste</b>, de <span className="k-moeda">{brl(reajuste)}</span></> : null;
  const efeito = !efeitoReaj && !comEnvio ? null : !comEnvio ? <>Registra também {efeitoReaj}.</>
    : <>Registra também {efeitoReaj && <>{efeitoReaj}, e </>}o envio ao órgão{DATA.test(s.eData) && s.eData <= hojeLocal() ? ` em ${fmtDataPura(s.eData)}` : ""}{meioFrase};
      a medição é criada em <b>Análise do órgão</b>.</>;
  const desl = registrando;

  const trocarEml = (f: File | null) => setS(x => ({ ...x, eEml: f, eData: acompanhaOArquivo(x.eData, x.eDataDoEml) ? "" : x.eData, eDataDoEml: "" }));

  const envio = (
    <div className="k-form__secao">
      <h3 className="k-form__secao-titulo">Envio feito por fora</h3>
      <div className="k-form__grade k-form__grade--2">
        <Campo rotulo="Data do envio" variante="data" erro={erros.eData} aviso={dataDoEnvio?.tipo === "aviso" ? dataDoEnvio.texto : undefined}
          ajuda={dataDoEnvio?.tipo === "ajuda" ? dataDoEnvio.texto : undefined}>
          <input id="nm-edata" type="date" min={DATA_MINIMA} max={hojeLocal()} value={s.eData} disabled={desl} onChange={ev => muda({ eData: ev.target.value })} />
        </Campo>
        <Campo rotulo="Meio" variante="lista" erro={erros.eMeio}
          ajuda={s.meioPeloLink && s.eMeio === "SIGA" ? "Escolhido pelo link do SIGA; altere se o envio foi feito por outro meio." : undefined}>
          <select id="nm-meio" value={s.eMeio} disabled={desl} onChange={ev => muda({ eMeio: ev.target.value as Meio, meioPeloLink: false })}>
            <option value="">Escolha…</option>
            {MEIOS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </Campo>
        {s.eMeio === "Outro" && (
          <Campo rotulo="Qual?" className="k-form__largo" erro={erros.eQual}>
            <input id="nm-qual" maxLength={200} autoComplete="off" value={s.eQual} disabled={desl} onChange={ev => muda({ eQual: ev.target.value })} />
          </Campo>
        )}
        <Campo rotulo="Nº do protocolo ou link do SIGA" opcional
          ajuda={eLink(s.eProt) ? "Registrado como link do SIGA: o processo passa a ser acompanhado." : undefined}>
          <input id="nm-protocolo" name="numero_protocolo" maxLength={500} autoComplete="off" spellCheck={false} value={s.eProt} disabled={desl}
            placeholder="Nº do protocolo ou link…"
            onChange={ev => {
              const v = ev.target.value;
              // o link do SIGA colado escolhe o Meio SIGA, se o Meio ainda esta' vazio
              muda(eLink(v) && !s.eMeio ? { eProt: v, eMeio: "SIGA", meioPeloLink: true } : { eProt: v });
            }} />
        </Campo>
        {s.eMeio === "E-mail" && (
          <div className="k-campo">
            <span className="k-campo__rotulo" id="nm-eml-rotulo">E-mail do envio (.eml) <span className="k-campo__opcional">(opcional)</span></span>
            <label className="k-anexo" data-estado={s.eEml ? "preenchido" : undefined}>
              <input className="k-so-leitor" type="file" id="nm-eml" accept=".eml,message/rfc822" aria-labelledby="nm-eml-rotulo" disabled={desl}
                onChange={async ev => {
                  const f = ev.currentTarget.files?.[0] ?? null;
                  ev.currentTarget.value = "";
                  if (!f) return;
                  trocarEml(f);
                  // a data do e-mail preenche a Data do envio que a pessoa nao digitou
                  const d = await dataDoEml(f);
                  if (d) setS(x => (x.eEml === f && !x.eData ? { ...x, eData: d, eDataDoEml: d } : x));
                }} />
              <span className="k-anexo__botao">Escolher arquivo</span>
              <span className="k-anexo__nome">{s.eEml ? `${s.eEml.name} · ${fmtTamanho(s.eEml.size)}` : "Nenhum arquivo escolhido"}</span>
            </label>
            {s.eEml && <div className="k-campo__rodape"><button type="button" className="k-link k-link--perigo" disabled={desl} onClick={() => trocarEml(null)}>Remover</button></div>}
          </div>
        )}
      </div>
    </div>
  );

  const grupos: GrupoDocumentos[] = [
    cartaOpcional ? { titulo: "Arquivos", apoio: "A planilha é obrigatória", linhas: [PLANILHA, CARTA] }
      : comCarta ? { titulo: "Arquivos", apoio: linhaCartaReajuste ? "A carta, a planilha e a carta do reajuste são obrigatórias" : "Os dois são obrigatórios",
        linhas: [CARTA, PLANILHA, ...(linhaCartaReajuste ? [CARTA_REAJUSTE] : []), ...(reajusteFora ? [PLANILHA_REAJUSTE] : [])] }
        : { titulo: "Arquivos", apoio: "A planilha é obrigatória", linhas: [PLANILHA, ...(montada ? [PLANILHA_PDF] : []),
          ...(linhaReajuste ? [REAJUSTE_XLSX] : []), ...(linhaReajustePdf ? [REAJUSTE_PDF] : [])] },
    ...(complementares.length ? [{ titulo: "Documentos complementares", linhas: complementares.map(d => ({
      chave: d.tipo, id: `nm-doc-${d.tipo}`, rotulo: d.rotulo, exts: naCarta(d) ? ["pdf"] : EXTS_COMPLEMENTAR, exigida: d.exigida, noOficio: d.no_oficio,
      anexavel: naCarta(d) })) }] : []),
  ];
  const anexos: Record<string, File | null> = { ...s.docs, oficio: s.oficio, planilha: s.planilha, planilha_pdf: s.planilhaPdf, reajuste_xlsx: s.reajusteXlsx,
    reajuste_pdf: s.reajustePdf, reajuste_carta: s.reajusteCarta };

  const planilha = (
    <div className="k-form nm-o-planilha">
      <section className="k-cartao k-cartao--dividido" aria-labelledby="nm-t-planilha">
        <div className="k-cartao__cabeca">
          <div className="k-cartao__titulos">
            <h2 className="k-titulo-bloco" id="nm-t-planilha">{PORTAS[porta].titulo}</h2>
            {lendo && !erroSug && <p className="k-apoio" role="status">Lendo a sugestão…</p>}
          </div>
          <div className="k-cartao__acoes"><button type="button" className="k-link" disabled={desl} onClick={aoTrocar}>Trocar</button></div>
        </div>
        <div className="k-cartao__corpo">
          {lendo && erroSug && (
            <div className="k-form__conjunto">
              <Falha titulo={`Não foi possível ler o nº e a competência da série de ${s.tipo === "projeto" ? "Projeto" : "Execução"}`}
                detalhe="O que foi preenchido continua aqui." aoTentar={() => setVez(v => v + 1)}>{erroSug}</Falha>
            </div>
          )}
          <div className={`k-form__grade ${s.comNumeroOrgao ? "k-form__grade--4" : "k-form__grade--3"}`}>
            <Campo rotulo="Tipo" variante="lista">
              <select id="nm-tipo" value={s.tipo} disabled={desl}
                onChange={ev => { const t = ev.target.value as TipoPlanilha; muda({ tipo: t }); setTipoPedido(t); setTrocouTipo(true); }}>
                <option value="execucao">Execução</option><option value="projeto">Projeto</option>
              </select>
            </Campo>
            <Campo rotulo="Nº da medição" variante="numero" erro={erros.numero}
              aviso={existe ? <>A {ord(s.numero)} medição já existe.{" "}
                <Link className="k-link k-link--icone" para={{ tela: "medicao", obra: contratoId, id: existe.medicao_id }} ir={ir} target="_blank" rel="noopener"
                  title="Abre numa aba nova">Abrir a {ord(s.numero)} medição<IconeKit nome="externo" className="k-icone--14" /></Link></> : undefined}
              ajuda={s.comNumeroOrgao ? undefined
                : <button type="button" className="k-link" disabled={desl} onClick={() => muda({ comNumeroOrgao: true })}>Outro número no órgão</button>}>
              <input id="nm-numero" name="numero" inputMode="numeric" maxLength={3} autoComplete="off" spellCheck={false} value={s.numero} disabled={desl || lendo}
                onChange={ev => muda({ numero: ev.target.value.replace(/\D/g, "") })} />
            </Campo>
            {s.comNumeroOrgao && (
              <Campo rotulo="Nº no órgão" variante="numero" ajuda={s.numeroOrgao && s.numeroOrgao !== s.numero ? "Nº que o órgão usa." : undefined}>
                <input id="nm-numero-orgao" name="numero_orgao" inputMode="numeric" maxLength={4} autoComplete="off" spellCheck={false} value={s.numeroOrgao} disabled={desl}
                  onChange={ev => muda({ numeroOrgao: ev.target.value.replace(/\D/g, "") })} />
              </Campo>
            )}
            <CampoCompetenciaKit id="nm-competencia" valor={s.competencia} erro={erros.competencia} desligado={desl || lendo}
              aoMudar={c => { const [ini, fim] = c ? periodoSugerido(c, anterior?.periodo_fim) : ["", ""]; muda(c ? { competencia: c, inicio: ini, fim } : { competencia: "" }); }} />
          </div>
          <div className="k-form__grade k-form__grade--2">
            <div className="k-campo k-campo--data" data-estado={erros.periodo ? "erro" : avisosPeriodo.length ? "aviso" : undefined}>
              <span className="k-campo__rotulo" id="nm-r-periodo">Período</span>
              <div className="k-campo__intervalo" role="group" aria-labelledby="nm-r-periodo">
                <div className="k-campo__controle">
                  <input className="k-campo__entrada" id="nm-inicio" type="date" min={DATA_MINIMA} aria-label="Início do período" value={s.inicio} disabled={desl || lendo}
                    aria-invalid={erros.periodo ? true : undefined} onChange={ev => muda({ inicio: ev.target.value })} />
                </div>
                <span className="k-campo__ate">a</span>
                <div className="k-campo__controle">
                  <input className="k-campo__entrada" id="nm-fim" type="date" min={DATA_MINIMA} aria-label="Fim do período" value={s.fim} disabled={desl || lendo}
                    aria-invalid={erros.periodo ? true : undefined} onChange={ev => muda({ fim: ev.target.value })} />
                </div>
              </div>
              {origemPeriodo && !erros.periodo && <Ajuda>{origemPeriodo}</Ajuda>}
              {erros.periodo && <Mensagem>{erros.periodo}</Mensagem>}
              {avisosPeriodo}
            </div>
            <Campo rotulo="Valor solicitado" variante="reais" prefixo="R$" erro={erros.valor}
              aviso={avisoValor && notaValor?.tipo === "aviso" ? <>{notaValor.texto} {avisoValor}</>
                : avisoValor ?? (notaValor?.tipo === "aviso" ? notaValor.texto : undefined)}
              ajuda={lendoPlanilha ? "Lendo a planilha…" : notaValor?.tipo === "ajuda" ? notaValor.texto : undefined}>
              <CampoValor id="nm-valor" name="valor" value={s.valor} onChange={v => muda({ valor: v })} />
            </Campo>
          </div>
          {comReajuste && reajSug && (
            // a chave nova (tipo, nº, competencia) monta a secao de novo: a data-base digitada pela metade nao fica
            <SecaoReajuste key={`${s.tipo}|${s.numero}|${s.competencia}`} sug={reajSug} valor={s.reajuste} aoMudar={r => muda({ reajuste: r })} numero={s.numero} desligado={desl}
              erroValor={erros.reajusteValor} erroDataBase={erros.reajusteDataBase} erroJustificativa={erros.reajusteJust} lido={lidoReajuste} />
          )}
          <DocumentosDaAbertura grupos={grupos} anexos={anexos} erros={{ ...grandes, oficio: erros.oficio, planilha: erros.planilha, reajuste_carta: erros.reajusteCarta }} desligado={desl} ativo={visivel && !confirmando}
            aoAnexar={(chave, f) => (ehArquivo(chave) ? muda({ [CAMPO_DO_ARQUIVO[chave]]: f }) : setS(x => ({ ...x, docs: { ...x.docs, [chave]: f } })))} />
          {avisoEmail && <Aviso tom="alerta" papel="status">{avisoEmail} {NAO_IMPEDE}</Aviso>}
          {comEnvio && envio}
        </div>
      </section>
    </div>
  );

  return (
    <div className="k-pilha k-pilha--6">
      <AvisoDaObra obra={confDoNumero?.obra} />
      {prevista && COMP.test(s.competencia) && (
        <Aviso tom="alerta" papel="status" titulo={`A ${ord(prevista.numero)} medição, prevista no cronograma para ${compLonga(prevista.competencia)}, ainda não foi registrada.`}>
          Este registro a utiliza com a competência {compLonga(s.competencia)}. Para registrá-la em {compLonga(prevista.competencia)}, altere a competência.
        </Aviso>
      )}
      <div className="k-grade k-grade--principal nm-grade">
        <form ref={lugar} className="k-grade__principal k-pilha k-pilha--6 nm-col" noValidate aria-label="Nova medição" onSubmit={ev => { ev.preventDefault(); registrar(); }}>
          <RecusaNoAlto recusa={registro.recusa} mantidos="Os dados preenchidos e os arquivos foram mantidos." />
          <Trava fechada={registrando}>
            {planilha}
          </Trava>
          {efeito && <p className="k-texto nm-o-rodape nm-efeito"><IconeKit nome="info" className="k-icone--16 nm-efeito__icone" /> {efeito}</p>}
          <div className="k-form__acoes k-botao-lista k-botao-lista--rodape nm-o-rodape">
            <button type="button" className="k-botao k-botao--contorno" disabled={registrando} onClick={aoCancelar}>Cancelar</button>
            <Botao type="submit" tom="cheio" disabled={lendo && !registrando} ocupado={registrando}
              gerundio={textoDoProgresso(progresso, { antes: "Registrando…", depois: "Gravando…" })}>Registrar e abrir a medição</Botao>
          </div>
        </form>
        <aside className="k-grade__lado k-pilha k-pilha--6 nm-lado" aria-label="Saldo e contrato">
          <CartaoSaldo tipo={s.tipo} numero={s.numero} acumulado={acumulado} saldo={saldo} pedido={pedido} reajuste={reajuste} carregando={lendo} />
          <CartaoContrato contratoId={contratoId} cab={cab} anterior={anterior} projeto={s.tipo === "projeto"} bases={reajSug?.bases ?? []} carregando={lendo} />
        </aside>
      </div>
      {confirmando && (
        <JanelaConfirmar numero={s.numero} tipo={s.tipo} competencia={s.competencia} pedido={pedido} reajuste={reajuste} dataBase={baseEscolhida ? rotuloBase(baseEscolhida) : null} registrando={registrando} progresso={progresso}
          envio={comEnvio ? `Enviada em ${fmtDataPura(s.eData)}${meioFrase}.` : null}
          protocolo={comEnvio && s.eProt.trim() ? s.eProt.trim() : null}
          vai={[...(oficio ? [[CARTA.rotulo, oficio.name] as [string, string]] : []), [PLANILHA.rotulo, s.planilha!.name],
            ...daPlanilha.map(({ linha, arquivo }) => [linha.rotulo, arquivo.name] as [string, string]), ...anexados.map(d => [d.rotulo, s.docs[d.tipo]!.name] as [string, string])]}
          falta={anexaveis.filter(d => !s.docs[d.tipo])}
          aoVoltar={() => setConfirmando(false)} aoConfirmar={() => void gravar()} />
      )}
    </div>
  );
}

/** O Enter que abriu a janela e continua apertado nao clica no botao em que o cursor nasce (Voltar): a pessoa le antes. */
const semRepetir = (ev: KeyboardEvent) => { if (ev.repeat) ev.preventDefault(); };

/** A confirmacao do Registrar (#952, sem motivo): os valores, o que vai e o que falta; "Confirmar" grava. */
function JanelaConfirmar({ numero, tipo, competencia, pedido, reajuste, dataBase, envio, protocolo, vai, falta, registrando, progresso, aoVoltar, aoConfirmar }: {
  numero: string; tipo: TipoPlanilha; competencia: string; pedido: number | null; reajuste: number | null; dataBase?: string | null; envio: string | null;
  /** #1078: o nº do protocolo ou o link do SIGA digitado no envio externo */
  protocolo?: string | null;
  vai: [string, string][]; falta: DocumentoDoCadastro[]; registrando: boolean; progresso?: ProgressoDoEnvio | null;
  aoVoltar: () => void; aoConfirmar: () => void;
}) {
  const nome = nomeDaNova(numero, tipo);
  const andamento = useMemo(() => ({ arquivos: vai, progresso: progresso ?? null }), [vai, progresso]);
  const aVista = useSemPiscar(registrando ? andamento : null);
  return (
    <Janela titulo={envio ? `Registrar a ${nome} e o envio externo?` : `Registrar a ${nome}?`} largura="media" presa={registrando} aoFechar={aoVoltar}
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" data-foco-inicial onKeyDown={semRepetir} disabled={registrando} onClick={aoVoltar}>Voltar</button>
        <Botao tom="cheio" ocupado={registrando} gerundio="Registrando…" onClick={aoConfirmar}>Confirmar</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        {envio && <p className="k-texto">{envio}</p>}
        <BarraDoEnvio envio={{ aVista }} depois="Arquivos enviados. Gravando a medição…" />
        <dl className="k-total k-total--lista">
          <div className="k-total__linha"><dt className="k-total__rotulo">Competência</dt><dd className="k-total__valor">{compLonga(competencia)}</dd></div>
          <div className="k-total__linha"><dt className="k-total__rotulo">Valor solicitado</dt><dd className="k-total__valor">{pedido ? brl(pedido) : "—"}</dd></div>
          {reajuste ? <div className="k-total__linha"><dt className="k-total__rotulo">Reajuste{dataBase ? `, data-base ${dataBase}` : ""}</dt><dd className="k-total__valor">{brl(reajuste)}</dd></div> : null}
          {protocolo ? <div className="k-total__linha"><dt className="k-total__rotulo">Protocolo</dt><dd className="k-total__valor nm-confirma__nome">{protocolo}</dd></div> : null}
        </dl>
        <section aria-labelledby="nm-t-vai">
          <h3 className="k-form__secao-titulo" id="nm-t-vai">Vai</h3>
          <dl className="k-total k-total--lista">
            {vai.map(([rotulo, arquivo]) => (
              <div className="k-total__linha" key={rotulo}><dt className="k-total__rotulo">{rotulo}</dt><dd className="k-total__valor nm-confirma__nome">{arquivo}</dd></div>
            ))}
          </dl>
        </section>
        {falta.length > 0 && (
          <section aria-labelledby="nm-t-falta">
            <h3 className="k-form__secao-titulo" id="nm-t-falta">Falta</h3>
            <ul className="nm-confirma__falta">
              {falta.map(d => <li key={d.tipo} className="k-texto">{d.rotulo}{d.exigida && <span className="k-selo k-selo--alerta k-selo--pequeno">Exigida</span>}</li>)}
            </ul>
          </section>
        )}
      </div>
    </Janela>
  );
}
const MIN_JUSTIFICATIVA_REAJUSTE = 10;    // `reajuste.MIN_JUSTIFICATIVA`

/** "AAAA-MM-DD" do dia seguinte (sem fuso: conta no calendario). */
function diaSeguinte(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number);
  const t = new Date(Date.UTC(a, m - 1, d + 1));
  return t.toISOString().slice(0, 10);
}

/** O periodo sugerido para a competencia, a regra de `medicao_planilhas.periodo_sugerido` (decisao B6, 03/12/2026):
 *  ate' o fim do mes; do dia seguinte ao fim da anterior quando esse dia cai no mes anterior a' competencia ou dentro
 *  dela (o periodo quebrado continua de onde parou); senao, do dia 1. Trocar a competencia na tela usa a mesma conta. */
function periodoSugerido(competencia: string, fimAnterior: string | null | undefined): [string, string] {
  const [inicio, fim] = mesCivil(competencia);
  if (!inicio || !fimAnterior || !DATA.test(fimAnterior.slice(0, 10))) return [inicio, fim];
  const seguinte = diaSeguinte(fimAnterior);
  const [a, m] = competencia.split("-").map(Number);
  const mesAntes = new Date(Date.UTC(a, m - 2, 1)).toISOString().slice(0, 10);
  return [mesAntes <= seguinte && seguinte <= fim ? seguinte : inicio, fim];
}

// ------------------------------------------------------------------------------------------- escolha da porta

/** A primeira tela da Nova medicao na obra com regra de espelho (#952): por onde a medicao comeca. */
function EscolhaDaPorta({ portas, aoEscolher }: { portas: Porta[]; aoEscolher: (p: Porta) => void }) {
  return (
    <section className="k-cartao" aria-labelledby="nm-t-escolha">
      <div className="k-cartao__cabeca"><div className="k-cartao__titulos"><h2 className="k-titulo-bloco" id="nm-t-escolha">Como esta medição começa?</h2></div></div>
      <div className="nm-portas">
        {portas.map(p => (
          <button key={p} type="button" className={`nm-porta${PORTAS[p].escape ? " nm-porta--escape" : ""}`} onClick={() => aoEscolher(p)}>
            <span className="nm-porta__icone"><IconeKit nome={PORTAS[p].icone} /></span>
            <span className="nm-porta__titulo">{PORTAS[p].titulo}</span>
            <span>{PORTAS[p].texto}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------ espelho direto

const TIPO_MEDICAO: Record<string, string> = { execucao: "execução", reajuste: "reajuste", projeto: "projeto" };

type EspelhoGerado = { id: number; situacao: string; numero: number; competencia: string; periodo_inicio: string | null; periodo_fim: string | null; entradas: Record<string, number> };

/** O escape (#952, decisao 7): a medicao nova pelo espelho, sem planilha nem carta. "Conferir espelho" mostra a previa
 *  do servidor (`/espelho/previa`); "Gerar espelho e abrir a medicao" grava (`/espelho`), que cria a medicao do nº
 *  novo em Espelho gerado. O motivo, opcional, vai para o historico. A medicao que ja' existe (fora a prevista do
 *  cronograma) nao se gera por aqui: o espelho dela, ou a versao nova, e' feito na pagina dela. */
function EspelhoDireto({ contratoId, cab, entradas, inicial, visivel = true, aoTrocar, aoSujar, aoCancelar, aoTitulo }: {
  contratoId: number; cab: Cabecalho; entradas: Entrada[]; inicial: { numero?: number; competencia?: string }; visivel?: boolean;
  aoTrocar: () => void; aoSujar: (texto: string | null) => void; aoCancelar: () => void;
  aoTitulo: (t: { titulo: string; complemento: string | null }) => void;
}) {
  const [f, setF] = useState({ numero: "", competencia: "", inicio: "", fim: "", valores: {} as Record<string, string>, motivo: "" });
  const [anterior, setAnterior] = useState<Anterior | null>();
  const [lendo, setLendo] = useState(true);
  const [tentou, setTentou] = useState(false);
  const [ocupado, setOcupado] = useState<null | "conferir" | "gerar">(null);
  const { lugar, ...registro } = useRegistro(falasDoEspelho(f.numero), cab.obra);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const [erroJustificativa, setErroJustificativa] = useState<string | undefined>(undefined);
  const muda = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }));

  useEffect(() => {
    let vivo = true;
    const q = new URLSearchParams({ tipo: "execucao" });
    if (inicial.competencia) q.set("competencia", inicial.competencia);
    api<Sugestao>(`/api/contratos/${contratoId}/planilhas/sugestao?${q}`)
      .then(r => {
        if (!vivo) return;
        setAnterior(r.anterior);
        setF(x => ({ ...x, numero: x.numero || String(inicial.numero ?? r.numero), competencia: x.competencia || r.competencia,
          inicio: x.inicio || r.periodo_inicio, fim: x.fim || r.periodo_fim }));
      })
      .catch(() => { /* sem sugestao, a pessoa digita */ })
      .finally(() => { if (vivo) setLendo(false); });
    return () => { vivo = false; };
  }, [contratoId, inicial.numero, inicial.competencia]);

  const nOk = /^\d{1,3}$/.test(f.numero) && Number(f.numero) >= 1;
  // #1078 (item 5): o nº que ja' existe na obra avisa ao digitar, com o link, antes de conferir o espelho
  const [existente, setExistente] = useState<{ numero: string; medicao_id: number } | null>(null);
  useEffect(() => {
    if (!nOk || !COMP.test(f.competencia) || !DATA.test(f.inicio)) { setExistente(null); return; }
    let vivo = true;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ tipo: "execucao", numero: f.numero, competencia: f.competencia, periodo_inicio: f.inicio });
      api<Pick<Conferencia, "numero_existente">>(`/api/contratos/${contratoId}/planilhas/avisos?${q}`)
        .then(r => { if (vivo) setExistente(r.numero_existente ? { numero: f.numero, medicao_id: r.numero_existente.medicao_id } : null); })
        .catch(() => { if (vivo) setExistente(null); });
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, nOk, f.numero, f.competencia, f.inicio]);
  const jaTem = existente && existente.numero === f.numero ? existente : null;
  useEffect(() => {
    if (!visivel) return;
    aoTitulo(nOk && COMP.test(f.competencia) ? { titulo: `${ord(f.numero)} medição`,
      complemento: jaTem ? "· já existe nesta obra" : `· nova, competência ${compLonga(f.competencia)}` }
      : { titulo: "Nova medição", complemento: null });
  }, [visivel, nOk, f.numero, f.competencia, jaTem, aoTitulo]);
  const digitados = Object.values(f.valores).filter(v => v.trim()).length + (f.motivo.trim() ? 1 : 0);
  useEffect(() => { aoSujar(digitados ? "O que foi digitado no espelho não será guardado." : null); }, [digitados, aoSujar]);

  const erros = tentou ? {
    numero: !nOk ? "Informe o nº da medição (de 1 a 999)." : undefined,
    competencia: faltaNaCompetencia(f.competencia),
    periodo: !DATA.test(f.inicio) || !DATA.test(f.fim) ? "Informe o início e o fim do período." : f.inicio > f.fim ? "O início do período é depois do fim." : undefined,
  } : {};

  const corpo = () => {
    const [mi, mf] = mesCivil(f.competencia);
    const proprio = f.inicio !== mi || f.fim !== mf;   // so' vai o periodo que nao e' o mes inteiro
    return {
      numero: Number(f.numero), competencia: f.competencia, entradas: f.valores,
      ...(f.motivo.trim() ? { motivo: f.motivo.trim() } : {}),
      ...(proprio ? { periodo_inicio: f.inicio, periodo_fim: f.fim } : {}),
    };
  };

  async function conferir() {
    setTentou(true);
    const invalido = !nOk ? "nm-e-numero" : faltaNaCompetencia(f.competencia) ? "nm-e-competencia"
      : !DATA.test(f.inicio) || !DATA.test(f.fim) || f.inicio > f.fim ? "nm-e-inicio"
      : entradas.map(en => `nm-e-${en.chave}`).find(id => (document.getElementById(id) as HTMLInputElement | null)?.checkValidity() === false);
    if (invalido) { document.getElementById(invalido)?.focus(); return; }
    registro.limpar(); setJustificativa(""); setErroJustificativa(undefined); setOcupado("conferir");
    try {
      setPrevia(await api<Previa>(`/api/contratos/${contratoId}/espelho/previa`, { method: "POST", body: JSON.stringify(corpo()) }));
    } catch (e) { registro.recusar(e); } finally { setOcupado(null); }
  }

  const semBoletim = previa?.medicoes.some(m => m.sem_boletim) ?? false;
  async function gerar() {
    if (semBoletim && justificativa.trim().length < MIN_JUSTIFICATIVA_SEM_BOLETIM) {
      setErroJustificativa(`Informe a justificativa (ao menos ${MIN_JUSTIFICATIVA_SEM_BOLETIM} caracteres).`);
      document.getElementById("nm-e-sem-boletim")?.focus();
      return;
    }
    setOcupado("gerar");
    const leva = JSON.stringify({ ...corpo(), ...(previa?.conferido ? { conferido: previa.conferido } : {}), ...(semBoletim ? { justificativa_sem_boletim: justificativa.trim() } : {}) });
    const entrou = async () => {
      const { espelhos } = await api<{ espelhos: EspelhoGerado[] }>(`/api/contratos/${contratoId}/espelho`);
      const id = espelhos.find(x => x.situacao === "vigente" && x.numero === Number(f.numero) && x.competencia === f.competencia
        && (x.periodo_inicio ?? f.inicio) === f.inicio && (x.periodo_fim ?? f.fim) === f.fim
        && entradas.every(en => (x.entradas[en.chave] ?? 0) === (valorComSinal(f.valores[en.chave] ?? "") ?? 0)))?.id;
      return id === undefined ? null : { espelho_id: id };
    };
    const erro = await registro.gravar(() => api<{ espelho_id: number }>(`/api/contratos/${contratoId}/espelho`, { method: "POST", body: leva }), entrou, leva, async r => {
      // gravado: daqui em diante nada se repete (gerar de novo faria a versao 2); sem ler qual medicao, abre a obra
      aoSujar(null);
      const esp = await api<{ medicoes: { id: number; tipo: string }[] }>(`/api/espelhos/${r.espelho_id}`).catch(() => null);
      const destino = esp?.medicoes.find(m => m.tipo !== "reajuste") ?? esp?.medicoes[0];
      return destino ? { tela: "medicao", obra: contratoId, id: destino.id } : { tela: "obra", id: contratoId, aba: "medicoes" };
    });
    if (erro === null) return;
    setPrevia(null); setOcupado(null);
    // outra pessoa registrou esta medicao com a conferencia aberta: o nº aponta para ela
    if (conferenciaMudou(erro) && erro.corpo.medicao_id) setExistente({ numero: f.numero, medicao_id: erro.corpo.medicao_id });
  }

  const total = previa ? previa.medicoes.reduce((t, m) => t + m.valor_centavos, 0) : 0;
  // a medicao que ja' existe (a prevista do cronograma e' a mesma medicao nova): o espelho vai na pagina dela
  const jaExiste = previa?.medicoes.filter(m => m.existente && m.existente !== "prevista") ?? [];
  return (
    <div className="k-grade k-grade--principal nm-grade">
      <form ref={lugar} className="k-grade__principal k-pilha k-pilha--6 nm-col" noValidate aria-label="Emitir espelho direto" onSubmit={ev => { ev.preventDefault(); void conferir(); }}>
        <RecusaNoAlto recusa={registro.recusa} mantidos="Os dados preenchidos foram mantidos." />
        <Trava fechada={!!ocupado}>
          <div className="k-form nm-o-planilha">
            <section className="k-cartao k-cartao--dividido" aria-labelledby="nm-t-espelho">
              <div className="k-cartao__cabeca">
                <div className="k-cartao__titulos">
                  <h2 className="k-titulo-bloco" id="nm-t-espelho">{PORTAS.espelho.titulo}</h2>
                  {lendo && <p className="k-apoio" role="status">Lendo a sugestão…</p>}
                </div>
                <div className="k-cartao__acoes"><button type="button" className="k-link" onClick={aoTrocar}>Trocar</button></div>
              </div>
              <div className="k-cartao__corpo">
                <div className="k-form__grade k-form__grade--4">
                  <Campo rotulo="Nº da medição" variante="numero" erro={erros.numero}
                    aviso={jaTem ? <>A {ord(f.numero)} já existe nesta obra.{" "}
                      <Link className="k-link k-link--icone" para={{ tela: "medicao", obra: contratoId, id: jaTem.medicao_id }} ir={ir} target="_blank" rel="noopener"
                        title="Abre numa aba nova">Abrir a {ord(f.numero)} medição<IconeKit nome="externo" className="k-icone--14" /></Link></> : undefined}>
                    <input id="nm-e-numero" name="numero" inputMode="numeric" maxLength={3} autoComplete="off" spellCheck={false} value={f.numero}
                      onChange={ev => muda({ numero: ev.target.value.replace(/\D/g, "") })} />
                  </Campo>
                  <CampoCompetenciaKit id="nm-e-competencia" valor={f.competencia} erro={erros.competencia}
                    aoMudar={c => { const [ini, fim] = c ? periodoSugerido(c, anterior?.periodo_fim) : ["", ""]; muda(c ? { competencia: c, inicio: ini, fim } : { competencia: "" }); }} />
                  <div className="k-campo k-campo--data k-form__dobro" data-estado={erros.periodo ? "erro" : undefined}>
                    <span className="k-campo__rotulo" id="nm-e-r-periodo">Período</span>
                    <div className="k-campo__intervalo" role="group" aria-labelledby="nm-e-r-periodo">
                      <div className="k-campo__controle">
                        <input className="k-campo__entrada" id="nm-e-inicio" type="date" aria-label="Início do período" value={f.inicio}
                          aria-invalid={erros.periodo ? true : undefined} onChange={ev => muda({ inicio: ev.target.value })} />
                      </div>
                      <span className="k-campo__ate">a</span>
                      <div className="k-campo__controle">
                        <input className="k-campo__entrada" id="nm-e-fim" type="date" aria-label="Fim do período" value={f.fim}
                          aria-invalid={erros.periodo ? true : undefined} onChange={ev => muda({ fim: ev.target.value })} />
                      </div>
                    </div>
                    {erros.periodo && <Mensagem>{erros.periodo}</Mensagem>}
                  </div>
                </div>
                <div className="k-form__secao">
                  <h3 className="k-form__secao-titulo">Valores do espelho</h3>
                  <div className="k-form__grade k-form__grade--2">
                    {entradas.map(en => (
                      <Campo key={en.chave} rotulo={en.rotulo} variante="reais" prefixo="R$">
                        <CampoValor id={`nm-e-${en.chave}`} name={en.chave} comSinal={en.natureza === "reajuste"} value={f.valores[en.chave] ?? ""}
                          onChange={v => muda({ valores: { ...f.valores, [en.chave]: v } })} />
                      </Campo>
                    ))}
                  </div>
                </div>
                <Campo rotulo="Motivo" opcional>
                  <input id="nm-e-motivo" name="motivo" maxLength={500} autoComplete="off" value={f.motivo} placeholder="Uma linha…"
                    onChange={ev => muda({ motivo: ev.target.value })} />
                </Campo>
              </div>
            </section>
          </div>
        </Trava>
        <div className="k-form__acoes k-botao-lista k-botao-lista--rodape nm-o-rodape">
          <button type="button" className="k-botao k-botao--contorno" disabled={!!ocupado} onClick={aoCancelar}>Cancelar</button>
          <Botao type="submit" tom="cheio" disabled={lendo} ocupado={ocupado === "conferir"} gerundio="Conferindo…">Conferir espelho</Botao>
        </div>
      </form>
      <aside className="k-grade__lado k-pilha k-pilha--6 nm-lado" aria-label="Contrato">
        <CartaoContrato contratoId={contratoId} cab={cab} anterior={anterior} projeto={false} bases={[]} carregando={lendo} idTitulo="nm-e-t-contrato" />
      </aside>
      {previa && (
        <Janela titulo={`Espelho da ${ord(f.numero)} medição`} largura="larga" presa={!!ocupado} aoFechar={() => setPrevia(null)}
          pe={<>
            <button type="button" className="k-botao k-botao--contorno" data-foco-inicial onKeyDown={semRepetir} disabled={!!ocupado} onClick={() => setPrevia(null)}>Voltar</button>
            {jaExiste.length === 0 && (
              <Botao tom="cheio" ocupado={ocupado === "gerar"} gerundio="Gerando…" onClick={() => void gerar()}>Gerar espelho e abrir a medição</Botao>
            )}
          </>}>
          <div className="k-pilha k-pilha--4">
            {jaExiste.length > 0 && (
              <Aviso tom="ruim" papel="alert" titulo={`${jaExiste.map(m => `A medição ${f.numero} de ${TIPO_MEDICAO[m.tipo] ?? m.tipo}`).join(" e ")} já existe.`}>
                O espelho dela é gerado na página da medição.{" "}
                <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "medicoes" }} ir={ir}>Abrir as medições da obra</Link>
              </Aviso>
            )}
            <dl className="k-total k-total--lista">
              <div className="k-total__linha"><dt className="k-total__rotulo">Competência</dt><dd className="k-total__valor">{compLonga(f.competencia)}</dd></div>
              <div className="k-total__linha"><dt className="k-total__rotulo">Período no espelho</dt><dd className="k-total__valor">{previa.periodo}</dd></div>
              {previa.medicoes.map(m => (
                <div className="k-total__linha" key={m.tipo}>
                  <dt className="k-total__rotulo">Medição {f.numero} de {TIPO_MEDICAO[m.tipo] ?? m.tipo}</dt><dd className="k-total__valor">{brl(m.valor_centavos)}</dd>
                </div>
              ))}
              {previa.medicoes.length > 1 && (
                <div className="k-total__linha k-total__linha--resultado"><dt className="k-total__rotulo">Total</dt><dd className="k-total__valor">{brl(total)}</dd></div>
              )}
            </dl>
            <Extrato saidas={previa.saidas} />
            {previa.avisos.map(a => <Aviso tom="alerta" key={a}>{a}</Aviso>)}
            {semBoletim && (
              <Campo rotulo="Justificativa para seguir sem boletim" variante="area" erro={erroJustificativa} ajuda={`${MIN_JUSTIFICATIVA_SEM_BOLETIM} caracteres ou mais`}>
                <textarea id="nm-e-sem-boletim" name="justificativa_sem_boletim" maxLength={500} value={justificativa}
                  onChange={ev => { setJustificativa(ev.target.value); setErroJustificativa(undefined); }} />
              </Campo>
            )}
            <p className="k-texto">Motivo: {f.motivo.trim() || "—"}</p>
          </div>
        </Janela>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------- lancamento manual

type TipoManual = "execucao" | "projeto" | "reajuste";
type MedicaoLancada = { id: number; numero: number; tipo: string; competencia: string; valor_protocolado_centavos: number | null; data_base_mes: string | null };
function LancamentoManual({ contratoId, cab, inicial, aoSujar, aoCancelar, aoTitulo }: {
  contratoId: number; cab: Cabecalho; inicial: { numero?: string; competencia?: string; tipo?: TipoManual };
  aoSujar: (texto: string | null) => void; aoCancelar: () => void; aoTitulo: (t: { titulo: string; complemento: string | null }) => void;
}) {
  // sem o nº nem a serie no endereco, o Tipo e' o da ultima medicao da obra (#567), ate' a pessoa escolher outro
  const [escolhido, setTipo] = useState<TipoManual | null>(inicial.tipo ?? (inicial.numero ? "execucao" : null));
  const [sugerido, setSugerido] = useState<TipoManual>("execucao");
  const tipo = escolhido ?? sugerido;
  const [numero, setNumero] = useState(inicial.numero ?? "");
  const [competencia, setCompetencia] = useState(inicial.competencia ?? "");
  const [reaj, setReaj] = useState<Reajuste>({ valor: "", dataBase: "" });
  const [erros, setErros] = useState<{ numero?: string; competencia?: string; valor?: string; dataBase?: string }>({});
  const [registrando, setRegistrando] = useState(false);
  const { lugar, ...registro } = useRegistro(falasDaMedicao(nomeDaNova(numero, tipo)), cab.obra);
  const [anterior, setAnterior] = useState<Anterior | null>();
  const [lendo, setLendo] = useState(true);
  // o nº e a competencia sugeridos (a mesma conta da planilha e carta) acompanham a serie ate' a pessoa digitar por cima; o
  // nº do endereco vale na serie dele
  const serie = escolhido === null ? null : escolhido === "projeto" ? "projeto" : "execucao";
  const doEndereco = serie === (inicial.tipo === "projeto" ? "projeto" : "execucao") ? inicial.numero : undefined;
  // a medicao lancada a' mao que ja' existe nao se cria de novo: a sugerida e' a seguinte. O reajuste vai com a que existe
  const leitura = new URLSearchParams({ ...(serie ? { tipo: serie } : {}), ...(escolhido === "reajuste" ? {} : { nova: "true" }) }).toString();
  const posto = useRef({ numero, competencia });
  useEffect(() => {
    let vivo = true;
    const por = (novo: { numero: string; competencia: string }) => {
      const antes = posto.current;
      posto.current = novo;
      setNumero(n => (acompanhaOArquivo(n, antes.numero) ? novo.numero : n));
      setCompetencia(c => (acompanhaOArquivo(c, antes.competencia) ? novo.competencia : c));
    };
    setLendo(true);
    setAnterior(undefined);
    por({ numero: doEndereco ?? "", competencia: posto.current.competencia });      // o nº da outra serie sai na hora
    api<Sugestao>(`/api/contratos/${contratoId}/planilhas/sugestao${leitura && `?${leitura}`}`)
      .then(r => {
        if (!vivo) return;
        setAnterior(r.anterior);
        if (serie === null) setSugerido(r.tipo);
        por({ numero: doEndereco ?? String(r.numero), competencia: inicial.competencia ?? r.competencia });
      })
      .catch(() => { /* sem sugestao, a pessoa digita */ })
      .finally(() => { if (vivo) setLendo(false); });
    return () => { vivo = false; };
  }, [contratoId, serie, leitura, doEndereco, inicial.competencia]);
  const sug = useReajuste(contratoId, competencia, numero, tipo === "reajuste", reaj, setReaj, { chegando: lendo });
  const calculado = calculadoDe(sug, reaj);
  const nOk = /^\d{1,3}$/.test(numero) && Number(numero) >= 1;
  const tp = tipo === "projeto" ? " de Projeto" : tipo === "reajuste" ? " de reajuste" : "";
  useEffect(() => {
    aoTitulo(nOk && COMP.test(competencia) ? { titulo: `${ord(numero)} medição${tp}`, complemento: `· nova, competência ${compLonga(competencia)}` }
      : { titulo: "Nova medição", complemento: null });
  }, [nOk, numero, tp, competencia, aoTitulo]);
  useEffect(() => { aoSujar(reaj.valor && tipo === "reajuste" ? "O valor digitado não será guardado." : null); }, [reaj.valor, tipo, aoSujar]);

  async function registrar() {
    const e: typeof erros = {};
    if (!nOk) e.numero = "Informe o nº da medição (de 1 a 999).";
    e.competencia = faltaNaCompetencia(competencia);
    if (tipo === "reajuste" && !reaj.valor) e.valor = "Informe o valor do reajuste.";
    if (tipo === "reajuste" && faltaDataBase(sug, reaj)) e.dataBase = ESCOLHA_A_DATA_BASE;
    setErros(e);
    if (e.numero) { document.getElementById("nm-m-numero")?.focus(); return; }
    if (e.competencia) { document.getElementById("nm-m-competencia")?.focus(); return; }
    if (e.valor) { document.getElementById("nm-reajuste")?.focus(); return; }
    if (coladoRecusado("nm-reajuste")) return;
    if (e.dataBase) { document.getElementById("nm-data-base")?.focus(); return; }
    setRegistrando(true);
    const corpo: Record<string, unknown> = { numero: Number(numero), tipo, competencia };
    if (tipo === "reajuste") { corpo.valor = reaj.valor; if (reaj.dataBase) corpo.data_base_mes = reaj.dataBase; }
    const rota = `/api/contratos/${contratoId}/medicoes`, leva = JSON.stringify(corpo);
    const entrou = async () => (await api<MedicaoLancada[]>(rota)).find(m => m.numero === Number(numero) && m.tipo === tipo && m.competencia === competencia
      && (tipo !== "reajuste" || (m.valor_protocolado_centavos === valorComSinal(reaj.valor) && (!reaj.dataBase || m.data_base_mes === reaj.dataBase))));
    const erro = await registro.gravar(() => api<{ id: number }>(rota, { method: "POST", body: leva }), entrou, leva, r => {
      aoSujar(null);
      return { tela: "medicao", obra: contratoId, id: r.id };
    });
    if (erro !== null) setRegistrando(false);
  }

  return (
    <div className="k-grade k-grade--principal nm-grade">
      <form ref={lugar} className="k-grade__principal k-pilha k-pilha--6 nm-col" noValidate aria-label="Lançamento manual" onSubmit={ev => { ev.preventDefault(); void registrar(); }}>
        <RecusaNoAlto recusa={registro.recusa} mantidos="Os dados preenchidos foram mantidos." />
        <Trava fechada={registrando}>
          <div className="k-form nm-o-planilha">
            <section className="k-cartao k-cartao--dividido" aria-labelledby="nm-t-manual">
              <div className="k-cartao__cabeca"><div className="k-cartao__titulos">
                <h2 className="k-titulo-bloco" id="nm-t-manual">Lançamento manual</h2>
                <p className="k-apoio">Esta obra não gera a medição pela planilha e carta. A medição é criada como prevista e recebe as notas e o protocolo na página dela.</p>
              </div></div>
              <div className="k-cartao__corpo">
                <div className="k-form__grade k-form__grade--3">
                  <Campo rotulo="Tipo" variante="lista">
                    <select id="nm-m-tipo" value={tipo} onChange={ev => setTipo(ev.target.value as TipoManual)}>
                      <option value="execucao">Execução</option><option value="projeto">Projeto</option><option value="reajuste">Reajuste</option>
                    </select>
                  </Campo>
                  <Campo rotulo="Nº" variante="numero" erro={erros.numero}>
                    <input id="nm-m-numero" name="numero" inputMode="numeric" maxLength={3} autoComplete="off" spellCheck={false} value={numero}
                      onChange={ev => setNumero(ev.target.value.replace(/\D/g, ""))} />
                  </Campo>
                  <CampoCompetenciaKit id="nm-m-competencia" valor={competencia} aoMudar={setCompetencia} erro={erros.competencia} />
                </div>
                {tipo === "reajuste" && (
                  <div className="k-form__grade k-form__grade--2">
                    {sug && sug.bases.length > 0 && (
                      <Campo rotulo="Data-base" variante="lista" erro={erros.dataBase}>
                        <select id="nm-data-base" value={reaj.dataBase}
                          onChange={ev => { const d = ev.target.value; setReaj({ dataBase: d, valor: acompanhaOArquivo(reaj.valor, sugeridoDaBase(sug, reaj.dataBase)) ? sugeridoDaBase(sug, d) : reaj.valor }); }}>
                          {!reaj.dataBase && <option value="">Escolha…</option>}
                          {sug.bases.map(b => <option key={b.data_base_mes} value={b.data_base_mes}>{rotuloBase(b)}</option>)}
                        </select>
                      </Campo>
                    )}
                    <Campo rotulo="Valor" variante="reais" prefixo="R$" erro={erros.valor} ajuda={erros.valor ? undefined : calculado && calculado.centavos !== valorComSinal(reaj.valor) ? calculado.texto : "Aceita valor negativo, quando o índice cai."}>
                      <CampoValor id="nm-reajuste" name="reajuste" value={reaj.valor} comSinal onChange={v => setReaj({ ...reaj, valor: v })} />
                    </Campo>
                  </div>
                )}
              </div>
            </section>
          </div>
        </Trava>
        {nOk && <p className="k-texto nm-o-rodape nm-efeito"><IconeKit nome="info" className="k-icone--16 nm-efeito__icone" /> Cria a <b>{ord(numero)} medição{tp}</b> como prevista; as notas e o protocolo entram na página dela.</p>}
        <div className="k-form__acoes k-botao-lista k-botao-lista--rodape nm-o-rodape">
          <button type="button" className="k-botao k-botao--contorno" disabled={registrando} onClick={aoCancelar}>Cancelar</button>
          <Botao type="submit" tom="cheio" disabled={lendo} ocupado={registrando} gerundio="Registrando…">Registrar e abrir a medição</Botao>
        </div>
      </form>
      <aside className="k-grade__lado k-pilha k-pilha--6 nm-lado" aria-label="Contrato">
        <CartaoContrato contratoId={contratoId} cab={cab} anterior={anterior} projeto={tipo === "projeto"} bases={sug?.bases ?? []} carregando={lendo} />
      </aside>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------ pagina

/** O destino do Cancelar: a tela de onde a pessoa veio, senao a aba Medições da obra. */
function destinoDaSaida(contratoId: number, origem: Origem | null): { rota: Rota; busca?: Record<string, string> } {
  if (origem?.href) {
    const u = new URL(origem.href, window.location.origin);
    return { rota: parseRota(u.pathname), busca: Object.fromEntries(u.searchParams) };
  }
  return { rota: { tela: "obra", id: contratoId, aba: "medicoes" } };
}

// A busca da URL: a Fila e a janela Nova medicao mandam a competencia (?competencia=2026-11); a janela Iniciar processo
// (#151) manda tambem o nº e a serie (?numero=25&competencia=2026-10&tipo=projeto); a porta escolhida vai em ?porta=
// (#952). Valor fora do padrao e' ignorado (a porta que a obra nao tem abre a escolha).
export default function MedicaoNova({ contratoId, usuario, origem, busca = {} }: {
  contratoId: number; usuario: Usuario; origem: Origem | null; busca?: Busca;
}) {
  const { numero, competencia, tipo } = medicaoDaBusca(busca);
  const podeEditar = usuario.perfil === "engenharia" || usuario.perfil === "admin";
  const [cab, setCab] = useState<Cabecalho | null>(null);
  const [regraAtiva, setRegraAtiva] = useState<boolean | null>(null);
  const [entradas, setEntradas] = useState<Entrada[]>([]);
  const [erro, setErro] = useState("");
  const [vez, setVez] = useState(0);
  const [titulo, setTitulo] = useState<{ titulo: string; complemento: string | null }>({ titulo: "Nova medição", complemento: null });
  const [sujoPlanilha, setSujoPlanilha] = useState<string | null>(null);
  const [sujoEspelho, setSujoEspelho] = useState<string | null>(null);
  const sujo = [sujoPlanilha, sujoEspelho].filter(Boolean).join(" ") || null;
  const [descartar, setDescartar] = useState(false);
  useRascunho(!!sujo);
  useEffect(() => {
    let vivo = true;
    setErro("");
    Promise.all([
      api<Cabecalho>(`/api/contratos/${contratoId}/cabecalho`),
      api<{ regra: { situacao: string; entradas?: Entrada[] } | null }>(`/api/contratos/${contratoId}/espelho`),
    ]).then(([c, e]) => { if (vivo) { setCab(c); setRegraAtiva(e.regra?.situacao === "ativa"); setEntradas(e.regra?.entradas ?? []); } })
      .catch(e => { if (vivo) setErro(mensagemDeErro(e)); });
    return () => { vivo = false; };
  }, [contratoId, vez]);
  // as portas da obra (#952): com o passo Planilha e carta, as tres; sem ele, registrar e o espelho; sem regra, nenhuma
  const passo1 = (cab?.passos_medicao ?? [1]).includes(1);
  const portas: Porta[] = regraAtiva ? (passo1 ? ["protocolar", "externo", "espelho"] : ["registrar", "espelho"]) : [];
  const porta = portas.find(p => p === busca.porta) ?? null;
  // o formulario aberto uma vez fica montado (escondido na escolha): o preenchido nao se perde ao trocar de porta
  const [portaPlanilha, setPortaPlanilha] = useState<PortaPlanilha | null>(null);
  const [espelhoAberto, setEspelhoAberto] = useState(false);
  if (porta && porta !== "espelho" && porta !== portaPlanilha) setPortaPlanilha(porta);
  if (porta === "espelho" && !espelhoAberto) setEspelhoAberto(true);
  const escolher = (p: Porta | null) => { trocarBusca({ porta: p }); window.scrollTo({ top: 0 }); };
  const obra = cab?.obra ?? "Obra";
  useEffect(() => { document.title = `${obra} · Nova medição · grupolotufo`; }, [obra]);
  useNomesDoCaminho({ obra: cab?.obra, medicao: "Nova medição", contratante: cab ? { nome: cab.contratante ?? cab.orgao, chave: cab.contratante_chave } : null });

  const nomeObra = cab?.obra ?? "Obra";   // o nome inteiro, com o nº (docs/adr/0020)
  const caminho: TrechoCaminho[] = [
    { rotulo: "Obras", para: { tela: "obras" } },
    { rotulo: nomeObra, para: { tela: "obra", id: contratoId, aba: "medicoes" } },
    { rotulo: "Nova medição" },
  ];
  const sair = () => { const d = destinoDaSaida(contratoId, origem); ir(d.rota, { forcar: true, ...(d.busca && Object.keys(d.busca).length ? { busca: d.busca } : {}) }); };
  const cancelar = () => (sujo ? setDescartar(true) : sair());
  const consorcio = cab && cab.percentual_lotufo_bp < 10000 ? (
    <Dica texto={`Participação da Lotufo no consórcio: ${(cab.percentual_lotufo_bp / 100).toLocaleString("pt-BR")}%`} posicao="baixo" alinhar="fim">
      <span className="k-selo k-selo--neutro" tabIndex={0}>Consórcio · valores integrais</span>
    </Dica>
  ) : null;
  const naEscolha = !!regraAtiva && !porta;
  const cabeca = <CabecaPagina titulo={naEscolha ? "Nova medição" : titulo.titulo} complemento={naEscolha ? null : titulo.complemento} caminho={caminho} ir={ir}
    acoes={consorcio} />;
  const linkObra = <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "medicoes" }} ir={ir}>Abrir a obra {cab?.obra_numero ?? cab?.obra ?? ""}</Link>;

  let corpo: ReactNode;
  if (!podeEditar) {
    corpo = (
      <div className="k-cartao"><div className="k-sem-permissao" role="status">
        <h2 className="k-sem-permissao__titulo">Acesso restrito: somente a Engenharia e a Administração registram medições.</h2>
        <div className="k-sem-permissao__acoes">{linkObra}</div>
      </div></div>
    );
  } else if (erro) {
    corpo = <Falha variante="corpo" titulo={`Não foi possível abrir a nova medição: ${erro}`} aoTentar={() => setVez(v => v + 1)}>Nada foi salvo.</Falha>;
  } else if (!cab || regraAtiva === null) {
    corpo = (
      <div className="k-grade k-grade--principal nm-grade" aria-busy="true">
        <AnuncioCarga rotulo="Carregando a nova medição" />
        <div className="k-grade__principal k-pilha k-pilha--6 nm-col">
          <section className="k-cartao k-cartao--dividido nm-o-planilha" aria-label="Carregando a planilha e carta">
            <div className="k-cartao__cabeca"><Esqueleto forma="titulo" /></div>
            <div className="k-cartao__corpo nm-esqueleto">{Array.from({ length: 6 }, (_, i) => <span key={i} className="k-esqueleto nm-esq-campo" />)}</div>
          </section>
        </div>
        <div className="k-grade__lado k-pilha k-pilha--6 nm-lado"><CartaoContrato contratoId={contratoId} cab={null} anterior={null} projeto={false} bases={[]} carregando /></div>
      </div>
    );
  } else if (cab.sem_fluxo_medicao) {
    corpo = <div className="k-cartao"><Vazio acoes={linkObra}>Esta obra não tem fluxo de medição.</Vazio></div>;
  } else if (regraAtiva) {
    const inicial = { numero: numero ? Number(numero) : undefined, competencia: competencia || undefined };
    corpo = (
      <>
        {!porta && <EscolhaDaPorta portas={portas} aoEscolher={escolher} />}
        {portaPlanilha && (
          <div hidden={porta !== portaPlanilha}>
            <FormularioPlanilha contratoId={contratoId} cab={cab} tipoInicial={tipo || (numero ? "execucao" : undefined)} inicial={inicial}
              porta={portaPlanilha} visivel={porta === portaPlanilha} aoTrocar={() => escolher(null)}
              aoSujar={setSujoPlanilha} aoCancelar={cancelar} aoTitulo={setTitulo} />
          </div>
        )}
        {espelhoAberto && (
          <div hidden={porta !== "espelho"}>
            <EspelhoDireto contratoId={contratoId} cab={cab} entradas={entradas} inicial={tipo === "projeto" ? { competencia: inicial.competencia } : inicial} visivel={porta === "espelho"} aoTrocar={() => escolher(null)}
              aoSujar={setSujoEspelho} aoCancelar={cancelar} aoTitulo={setTitulo} />
          </div>
        )}
      </>
    );
  } else {
    corpo = <LancamentoManual contratoId={contratoId} cab={cab} inicial={{ numero: numero || undefined, competencia: competencia || undefined, tipo: tipo || undefined }}
      aoSujar={setSujoPlanilha} aoCancelar={cancelar} aoTitulo={setTitulo} />;
  }

  return (
    // o cabecalho do kit ja' traz a margem de baixo (24 px): sem pilha aqui, para nao somar outra
    <div className="nm-pagina">
      {cabeca}
      {corpo}
      {descartar && (
        <Janela titulo="Descartar a nova medição?" texto={sujo ?? "Nada do que foi preenchido será guardado."} perigo simbolo="lixo" largura="estreita"
          aoFechar={() => setDescartar(false)}
          pe={<>
            <button type="button" className="k-botao k-botao--contorno" data-foco-inicial onClick={() => setDescartar(false)}>Continuar preenchendo</button>
            <button type="button" className="k-botao k-botao--perigo" onClick={() => { setDescartar(false); setSujoPlanilha(null); setSujoEspelho(null); sair(); }}>Descartar</button>
          </>} />
      )}
    </div>
  );
}

