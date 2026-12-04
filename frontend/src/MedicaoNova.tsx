import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, apiForm, mensagemDeErro } from "./api";
import CampoValor from "./CampoValor";
import { competenciaDaTela, competenciaParaTela, mascaraCompetencia } from "./CampoCompetencia";
import type { BaseSugerida, SugestaoReajuste } from "./CampoReajuste";
import { brl, digitosParaBrl, fmtTamanho } from "./formato";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { Link } from "./Link";
import { compLonga } from "./listaMedicoes";
import type { Usuario } from "./Login";
import { useNomesDoCaminho } from "./nomesDoCaminho";
import { Aviso, CabecaPagina, Dica, Esqueleto, Falha, Janela, Vazio, type TrechoCaminho } from "./pecasKit";
import { centavosDoTexto, mesCivil, type Registrada, type TipoPlanilha } from "./PlanilhaCarta";
import { ir, medicaoDaBusca, parseRota, type Busca, type Origem, type Rota } from "./rota";
import { fmtCompetencia, fmtDataPura, hojeLocal } from "./tempo";
import "./medicaoNova.css";

// A Nova medicao no kit (#925, prototipo final aprovado pelo dono em 03/12/2026, prototipos/nova-medicao/final-kit):
// a medicao que ainda nao existe. Na obra que gera a medicao pela planilha e carta (regra de espelho ativa), o cartao
// "Planilha e carta" vem preenchido pela medicao anterior (`/planilhas/sugestao`), o "Já enviada ao órgão?" pede a
// resposta (com "Sim", o envio por fora grava junto, na mesma transacao: `medicao_planilhas.registrar_com_envio`) e o
// Saldo e o Contrato ficam ao lado. Os avisos (`/planilhas/avisos`) nao impedem o registro; as recusas sao do
// servidor. A obra sem a regra lanca a medicao a mao (prevista), na mesma pagina. A diretoria nao registra.

type Cabecalho = {
  obra: string; obra_numero?: string | null; orgao: string; contratante?: string | null; contratante_chave?: string | null;
  percentual_lotufo_bp: number; execucao_fim?: string | null; dias_execucao?: number | null; status?: string | null;
  sem_fluxo_medicao?: boolean; passos_medicao?: number[];
};
type Anterior = { medicao_id: number; numero: number; competencia: string; periodo_inicio: string | null; periodo_fim: string | null; pedido_centavos: number | null };
type Sugestao = {
  tipo: TipoPlanilha; numero: number; numero_orgao: number | null; competencia: string; periodo_inicio: string; periodo_fim: string;
  anterior: Anterior | null; acumulado_anterior_centavos: number; saldo_centavos: number | null;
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
const ord = (n: number | string) => `${n}ª`;
/** O texto colado no "Nº do protocolo ou link do SIGA" que e' link (a mesma regra de `medicao_planilhas.e_link`). */
export const eLink = (t: string) => { const s = t.trim().toLowerCase(); return s.includes("://") || s.startsWith("www."); };

// ------------------------------------------------------------------------------------------------- pecas do campo

const ICONE_MSG: Record<"erro" | "aviso" | "certo", NomeIconeKit> = { erro: "alerta", aviso: "selo-alerta", certo: "selo-bom" };
/** A mensagem embaixo do campo (.k-campo__mensagem); a cor vem do data-estado do .k-campo. */
function Mensagem({ id, tipo = "erro", children }: { id?: string; tipo?: "erro" | "aviso" | "certo"; children: ReactNode }) {
  return <p className="k-campo__mensagem" id={id}><IconeKit nome={ICONE_MSG[tipo]} className="k-icone--14" /><span>{children}</span></p>;
}
const Ajuda = ({ id, children }: { id?: string; children: ReactNode }) => <p className="k-campo__ajuda" id={id}>{children}</p>;
const Traco = () => <span className="k-vazio-valor">—</span>;
const Moeda = ({ c }: { c: number }) => <span className="k-moeda">{brl(c)}</span>;

/** O arquivo obrigatorio: a area de soltar compacta e, escolhido, o arquivo com Alterar e Remover. */
function CampoArquivo({ id, rotulo, tipos, aceita, arquivo, aoEscolher, erro, desligado }: {
  id: string; rotulo: string; tipos: string; aceita: string; arquivo: File | null; aoEscolher: (f: File | null) => void; erro?: string; desligado?: boolean;
}) {
  const [sobre, setSobre] = useState(false);
  const entrada = useRef<HTMLInputElement>(null);
  const escolher = (f: File | null | undefined) => { if (f) aoEscolher(f); };
  const input = (
    <input ref={entrada} type="file" className="k-so-leitor" id={id} accept={aceita} disabled={desligado}
      aria-labelledby={`${id}-rotulo`} aria-describedby={erro ? `${id}-erro` : undefined} aria-invalid={erro ? true : undefined}
      tabIndex={arquivo ? -1 : undefined} onChange={ev => { escolher(ev.currentTarget.files?.[0]); ev.currentTarget.value = ""; }} />
  );
  const ext = arquivo ? (arquivo.name.split(".").pop() ?? "").toUpperCase() : "";
  return (
    <div className="k-campo" data-estado={erro ? "erro" : undefined}>
      <span className="k-campo__rotulo" id={`${id}-rotulo`}>{rotulo}</span>
      {arquivo ? (
        <div className="k-anexo-arquivo">
          <span className="k-anexo-arquivo__icone"><IconeKit nome="arquivo" /></span>
          <span className="k-anexo-arquivo__texto">
            <span className="k-anexo-arquivo__nome">{arquivo.name}</span>
            <span className="k-anexo-arquivo__detalhe">{ext} · {fmtTamanho(arquivo.size)}</span>
          </span>
          <span className="k-anexo-arquivo__acoes">
            <button type="button" className="k-link" disabled={desligado} onClick={() => entrada.current?.click()} aria-label={`Alterar: ${rotulo}`}>Alterar</button>
            <button type="button" className="k-link k-link--perigo" disabled={desligado} onClick={() => aoEscolher(null)} aria-label={`Remover: ${rotulo}`}>Remover</button>
          </span>
          {input}
        </div>
      ) : (
        <label className="k-soltar k-soltar--compacta" data-estado={sobre ? "arrastando" : undefined} aria-disabled={desligado || undefined}
          onDragOver={ev => { ev.preventDefault(); if (!sobre) setSobre(true); }} onDragLeave={() => setSobre(false)}
          onDrop={ev => { ev.preventDefault(); setSobre(false); if (!desligado) escolher(ev.dataTransfer.files?.[0]); }}>
          {input}
          <span className="k-soltar__icone"><IconeKit nome="subir" /></span>
          <span className="k-soltar__pede k-soltar__texto">Arraste o arquivo aqui ou escolha</span>
          <span className="k-soltar__solte k-soltar__texto">Solte para anexar</span>
          <span className="k-soltar__tipos">{tipos}</span>
        </label>
      )}
      {erro && <Mensagem id={`${id}-erro`}>{erro}</Mensagem>}
    </div>
  );
}

/** A competencia MM/AAAA (o valor e' "AAAA-MM"). */
function CampoCompetenciaKit({ id, valor, aoMudar, erro, desligado, rotulo = "Competência", children }: {
  id: string; valor: string; aoMudar: (v: string) => void; erro?: string; desligado?: boolean; rotulo?: string; children?: ReactNode;
}) {
  const [texto, setTexto] = useState(competenciaParaTela(valor));
  useEffect(() => { if (competenciaDaTela(texto) !== valor) setTexto(competenciaParaTela(valor)); }, [valor]);   // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="k-campo k-campo--competencia" data-estado={erro ? "erro" : undefined}>
      <label className="k-campo__rotulo" htmlFor={id}>{rotulo}</label>
      <div className="k-campo__controle">
        <input className="k-campo__entrada" id={id} name="competencia" inputMode="numeric" placeholder="MM/AAAA…" maxLength={7} autoComplete="off" spellCheck={false} value={texto}
          disabled={desligado} aria-invalid={erro ? true : undefined} aria-describedby={erro ? `${id}-erro` : undefined}
          onChange={ev => { const t = mascaraCompetencia(ev.target.value); setTexto(t); aoMudar(competenciaDaTela(t)); }} />
        <IconeKit nome="calendario" className="k-campo__icone" />
      </div>
      {erro && <Mensagem id={`${id}-erro`}>{erro}</Mensagem>}
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- reajuste junto

type Reajuste = { valor: string; dataBase: string };
function sugeridoDaBase(s: SugestaoReajuste, dataBase: string): string {
  const b = s.bases.find(x => x.data_base_mes === dataBase);
  if (b?.valor_centavos == null) return "";
  const t = digitosParaBrl(String(Math.abs(b.valor_centavos)));
  return b.valor_centavos < 0 ? `-${t}` : t;
}
const rotuloBase = (b: BaseSugerida) => (b.aplica_a ? `${fmtCompetencia(b.data_base_mes)} · ${b.aplica_a}` : fmtCompetencia(b.data_base_mes));

/** A sugestao de reajuste da competencia e do nº (`/reajuste/sugestao`): sem base, o reajuste nao aparece. Trocar a
 *  chave volta o campo a' sugestao nova; o digitado para uma competencia nao vai para outra. */
function useReajuste(contratoId: number, competencia: string, numero: string, ativo: boolean, valor: Reajuste, aoMudar: (r: Reajuste) => void) {
  const [sug, setSug] = useState<SugestaoReajuste | null>(null);
  const atual = useRef({ valor, aoMudar });
  useEffect(() => { atual.current = { valor, aoMudar }; });
  useEffect(() => {
    let vivo = true;
    const zerar = () => { const v = atual.current.valor; if (v.valor || v.dataBase) atual.current.aoMudar({ valor: "", dataBase: "" }); };
    setSug(null);
    zerar();
    if (!ativo || !COMP.test(competencia)) return () => { vivo = false; };
    const num = /^\d{1,3}$/.test(numero) ? `&numero=${numero}` : "";
    const t = setTimeout(() => {
      api<SugestaoReajuste>(`/api/contratos/${contratoId}/reajuste/sugestao?competencia=${competencia}${num}`)
        .then(r => {
          if (!vivo) return;
          const s = { ...r, bases: r.bases ?? [] };
          setSug(s);
          if (s.bases.length === 0) { zerar(); return; }
          const dataBase = s.data_base_mes ?? s.bases[0].data_base_mes;
          atual.current.aoMudar({ dataBase, valor: sugeridoDaBase(s, dataBase) });
        })
        .catch(() => { if (vivo) { setSug(null); zerar(); } });
    }, 250);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, competencia, numero, ativo]);
  return sug;
}

function SecaoReajuste({ sug, valor, aoMudar, numero, desligado }: {
  sug: SugestaoReajuste; valor: Reajuste; aoMudar: (r: Reajuste) => void; numero: string; desligado?: boolean;
}) {
  const base = sug.bases.find(b => b.data_base_mes === valor.dataBase);
  const origem = base?.origem_texto && valor.valor !== "" && valor.valor === sugeridoDaBase(sug, valor.dataBase) ? base.origem_texto : null;
  const nota = base?.aviso ?? origem;
  const centavos = valorComSinal(valor.valor);
  return (
    <div className="k-form__secao">
      <h3 className="k-form__secao-titulo">Reajuste da mesma competência</h3>
      <div className="k-form__grade k-form__grade--2">
        <div className="k-campo k-campo--reais">
          <label className="k-campo__rotulo" htmlFor="nm-reajuste">Reajuste</label>
          <div className="k-campo__controle">
            <span className="k-campo__prefixo" aria-hidden="true">R$</span>
            <CampoValor id="nm-reajuste" name="reajuste" value={valor.valor} comSinal className="k-campo__entrada"
              onChange={v => aoMudar({ ...valor, valor: v })} />
          </div>
          {nota && <Ajuda>{nota.charAt(0).toUpperCase() + nota.slice(1)}{nota.endsWith(".") ? "" : "."}</Ajuda>}
        </div>
        {sug.bases.length > 1 && (
          <div className="k-campo k-campo--lista">
            <label className="k-campo__rotulo" htmlFor="nm-data-base">Data-base</label>
            <div className="k-campo__controle">
              <select className="k-campo__entrada" id="nm-data-base" value={valor.dataBase} disabled={desligado}
                onChange={ev => { const d = ev.target.value; aoMudar({ dataBase: d, valor: sugeridoDaBase(sug, d) }); }}>
                {sug.bases.map(b => <option key={b.data_base_mes} value={b.data_base_mes}>{rotuloBase(b)}</option>)}
              </select>
              <IconeKit nome="baixo" className="k-campo__icone" />
            </div>
            <Ajuda>Alterar a data-base altera o valor sugerido.</Ajuda>
          </div>
        )}
      </div>
      <p className="k-form__nota">
        {centavos ? <>Registra em conjunto a <b>{ord(numero)} medição de reajuste</b>, de {brl(centavos)}. Deixe em branco para não registrar o reajuste agora.</>
          : "Sem valor, a medição de reajuste não é registrada agora."}
      </p>
    </div>
  );
}
/** "1.234,56" ou "-1.234,56" -> centavos com sinal; vazio -> null. */
function valorComSinal(t: string): number | null {
  const c = centavosDoTexto(t);
  return c === null ? null : t.trim().startsWith("-") ? -c : c;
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

function CartaoContrato({ contratoId, cab, anterior, projeto, bases, carregando }: {
  contratoId: number; cab: Cabecalho | null; anterior: Anterior | null; projeto: boolean; bases: BaseSugerida[]; carregando: boolean;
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
    <section className="k-cartao nm-o-contrato" aria-labelledby="nm-t-contrato">
      <div className="k-cartao__cabeca"><div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id="nm-t-contrato">Contrato</h2></div></div>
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
          ) : <dd className="k-pares__valor">Primeira medição desta obra</dd>}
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

type Erros = Partial<Record<"numero" | "competencia" | "periodo" | "valor" | "oficio" | "planilha" | "envio" | "eData" | "eMeio" | "eQual", string>>;
const ORDEM: [keyof Erros, string][] = [["numero", "nm-numero"], ["competencia", "nm-competencia"], ["periodo", "nm-inicio"], ["valor", "nm-valor"],
  ["oficio", "nm-oficio"], ["planilha", "nm-planilha"], ["envio", "nm-envio-nao"], ["eData", "nm-edata"], ["eMeio", "nm-meio"], ["eQual", "nm-qual"]];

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

type Estado = {
  tipo: TipoPlanilha; numero: string; numeroOrgao: string; comNumeroOrgao: boolean; competencia: string; inicio: string; fim: string;
  valor: string; reajuste: Reajuste; oficio: File | null; planilha: File | null;
  envio: "" | "nao" | "sim"; eData: string; eDataDoEml: string; eMeio: Meio; eQual: string; eProt: string; eEml: File | null; meioPeloLink: boolean;
};

function FormularioPlanilha({ contratoId, cab, inicial, tipoInicial, aoSujar, aoCancelar, aoTitulo }: {
  contratoId: number; cab: Cabecalho; inicial: { numero?: number; competencia?: string }; tipoInicial?: TipoPlanilha;
  aoSujar: (texto: string | null) => void; aoCancelar: () => void; aoTitulo: (t: { titulo: string; complemento: string | null }) => void;
}) {
  const [tipoPedido, setTipoPedido] = useState<TipoPlanilha | null>(tipoInicial ?? null);
  const [trocouTipo, setTrocouTipo] = useState(false);
  const [sug, setSug] = useState<Sugestao | null>(null);
  const [erroSug, setErroSug] = useState("");
  const [vez, setVez] = useState(0);
  const [s, setS] = useState<Estado>({ tipo: tipoInicial ?? "execucao", numero: "", numeroOrgao: "", comNumeroOrgao: false, competencia: "", inicio: "",
    fim: "", valor: "", reajuste: { valor: "", dataBase: "" }, oficio: null, planilha: null, envio: "", eData: "", eDataDoEml: "", eMeio: "",
    eQual: "", eProt: "", eEml: null, meioPeloLink: false });
  const [conf, setConf] = useState<Conferencia | null>(null);
  const [tentou, setTentou] = useState(false);
  const [registrando, setRegistrando] = useState(false);
  const [recusa, setRecusa] = useState<string | null>(null);
  const [conferido, setConferido] = useState<number | null>(null);
  const topo = useRef<HTMLDivElement>(null);
  const muda = (p: Partial<Estado>) => setS(x => ({ ...x, ...p }));
  const envioNaObra = (cab.passos_medicao ?? [1]).includes(1);
  const inicialNumero = trocouTipo ? undefined : inicial.numero;
  const inicialComp = trocouTipo ? undefined : inicial.competencia;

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
  const chave = `${s.tipo}|${s.numero}`;
  useEffect(() => {
    if (!/^\d{1,3}$/.test(s.numero) || !COMP.test(s.competencia) || !DATA.test(s.inicio)) { setConf(null); return; }
    let vivo = true;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ tipo: s.tipo, numero: s.numero, competencia: s.competencia, periodo_inicio: s.inicio });
      if (DATA.test(s.fim)) q.set("periodo_fim", s.fim);
      api<Omit<Conferencia, "chave">>(`/api/contratos/${contratoId}/planilhas/avisos?${q}`)
        .then(r => { if (vivo) setConf({ ...r, chave: `${s.tipo}|${s.numero}`, avisos: r.avisos ?? [] }); })
        .catch(() => { if (vivo) setConf(null); });         // aviso nao impede: sem a leitura, nada aparece
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, s.tipo, s.numero, s.competencia, s.inicio, s.fim]);

  const reajSug = useReajuste(contratoId, s.competencia, s.numero, s.tipo === "execucao" && !!sug, s.reajuste, r => muda({ reajuste: r }));
  const lendo = !sug || sug.tipo !== s.tipo;
  const confDoNumero = conf && conf.chave === chave ? conf : null;
  const nOk = /^\d{1,3}$/.test(s.numero) && Number(s.numero) >= 1;
  const doSugerido = sug && String(sug.numero) === s.numero && sug.tipo === s.tipo;
  const anterior = confDoNumero ? confDoNumero.anterior : doSugerido ? sug!.anterior : null;
  const acumulado = confDoNumero ? confDoNumero.acumulado_anterior_centavos : doSugerido ? sug!.acumulado_anterior_centavos : null;
  const saldo = confDoNumero ? confDoNumero.saldo_centavos : doSugerido ? sug!.saldo_centavos : null;
  const pedido = centavosDoTexto(s.valor);
  const reajuste = s.tipo === "execucao" && reajSug && reajSug.bases.length ? valorComSinal(s.reajuste.valor) : null;
  const comEnvio = envioNaObra && s.envio === "sim";

  // o titulo da pagina: "12ª medição e reajuste · nova, competência novembro de 2026"
  useEffect(() => {
    if (lendo || !nOk || !COMP.test(s.competencia)) { aoTitulo({ titulo: "Nova medição", complemento: null }); return; }
    const r = reajuste ? " e reajuste" : "";
    aoTitulo({ titulo: `${ord(s.numero)} medição${s.tipo === "projeto" ? " de Projeto" : ""}${r}`, complemento: `· nova, competência ${compLonga(s.competencia)}` });
  }, [lendo, nOk, s.numero, s.tipo, s.competencia, reajuste, aoTitulo]);

  // o que se perde ao sair (a janela de descartar cita so' o que foi preenchido)
  const sujo = (() => {
    if (!sug) return null;
    const itens: [string, "m" | "f", number][] = [];
    if (pedido) itens.push([`o valor digitado (${brl(pedido)})`, "m", 1]);
    if (s.oficio && s.planilha) itens.push(["o ofício e a planilha anexados", "m", 2]);
    else if (s.oficio) itens.push(["o ofício anexado", "m", 1]);
    else if (s.planilha) itens.push(["a planilha anexada", "f", 1]);
    if (s.envio === "sim") itens.push(["a resposta do envio", "f", 1]);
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

  function validar(): Erros {
    const e: Erros = {};
    if (!nOk || Number(s.numero) > 999) e.numero = "Informe o nº da medição (de 1 a 999).";
    if (!COMP.test(s.competencia)) e.competencia = "Competência no formato MM/AAAA, ex.: 11/2026";
    if (!DATA.test(s.inicio) || !DATA.test(s.fim)) e.periodo = "Informe o início e o fim do período.";
    else if (s.inicio > s.fim) e.periodo = "O início do período é depois do fim.";
    if (!pedido) e.valor = "Informe o valor solicitado.";
    if (!s.oficio) e.oficio = "Anexe o ofício assinado.";
    if (!s.planilha) e.planilha = "Anexe a planilha.";
    if (envioNaObra) {
      if (!s.envio) e.envio = "Informe se a planilha já foi enviada ao órgão.";
      if (s.envio === "sim") {
        if (!s.eData) e.eData = "Informe a data do envio.";
        else if (!DATA.test(s.eData)) e.eData = "Data no formato dd/mm/aaaa.";
        else if (s.eData > hojeLocal()) e.eData = "A data do envio não pode ser futura.";
        if (!s.eMeio) e.eMeio = "Informe o meio do envio.";
        if (s.eMeio === "Outro" && !s.eQual.trim()) e.eQual = "Informe o meio utilizado.";
      }
    }
    return e;
  }
  // depois da primeira tentativa, o erro acompanha a digitacao (e some quando o campo fica certo)
  const erros: Erros = tentou ? validar() : {};

  async function registrar() {
    setTentou(true);
    const e = validar();
    const primeiro = ORDEM.find(([k]) => e[k]);
    if (primeiro) { document.getElementById(primeiro[1])?.focus(); return; }
    if (lendo) return;
    // o primeiro clique com o valor muito baixo nao grava: volta ao campo e pede a conferencia
    if (baixo && conferido !== pedido) { setConferido(pedido); document.getElementById("nm-valor")?.focus(); return; }
    setRegistrando(true); setRecusa(null);
    const fd = new FormData();
    fd.append("numero", s.numero);
    fd.append("tipo", s.tipo);
    fd.append("competencia", s.competencia);
    fd.append("periodo_inicio", s.inicio);
    fd.append("periodo_fim", s.fim);
    fd.append("valor", s.valor);
    // o nº no orgao sugerido vai mesmo com o campo escondido, enquanto o nº da medicao for o sugerido
    if (s.numeroOrgao.trim() && (s.comNumeroOrgao || doSugerido)) fd.append("numero_orgao", s.numeroOrgao.trim());
    if (reajuste !== null && s.reajuste.valor) {
      fd.append("reajuste_valor", s.reajuste.valor);
      if (s.reajuste.dataBase) fd.append("reajuste_data_base", s.reajuste.dataBase);
    }
    fd.append("oficio", s.oficio!);
    fd.append("planilha", s.planilha!);
    if (envioNaObra) {
      fd.append("enviada", s.envio);
      if (s.envio === "sim") {
        fd.append("enviado_em", s.eData);
        fd.append("meio", s.eMeio === "Outro" ? s.eQual.trim() : s.eMeio);
        if (s.eProt.trim()) fd.append("numero_protocolo", s.eProt.trim());
        if (s.eMeio === "E-mail" && s.eEml) fd.append("eml", s.eEml);
      }
    }
    try {
      const r = await apiForm<Registrada>(`/api/contratos/${contratoId}/planilhas`, fd);
      aoSujar(null);
      ir({ tela: "medicao", obra: contratoId, id: r.medicao_id }, { forcar: true });
    } catch (err) {
      setRecusa(mensagemDeErro(err));
      setRegistrando(false);
      requestAnimationFrame(() => topo.current?.scrollIntoView?.({ block: "start" }));
    }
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

  const planilha = (
    <div className="k-form nm-o-planilha">
      <section className="k-cartao k-cartao--dividido" aria-labelledby="nm-t-planilha">
        <div className="k-cartao__cabeca"><div className="k-cartao__titulos">
          <h2 className="k-titulo-bloco" id="nm-t-planilha">Planilha e carta</h2>
          {lendo && <p className="k-apoio" role="status">Lendo a sugestão…</p>}
        </div></div>
        <div className="k-cartao__corpo">
          <div className={`k-form__grade ${s.comNumeroOrgao ? "k-form__grade--4" : "k-form__grade--3"}`}>
            <div className="k-campo k-campo--lista">
              <label className="k-campo__rotulo" htmlFor="nm-tipo">Tipo</label>
              <div className="k-campo__controle">
                <select className="k-campo__entrada" id="nm-tipo" value={s.tipo} disabled={desl}
                  onChange={ev => { const t = ev.target.value as TipoPlanilha; muda({ tipo: t }); setTipoPedido(t); setTrocouTipo(true); }}>
                  <option value="execucao">Execução</option><option value="projeto">Projeto</option>
                </select>
                <IconeKit nome="baixo" className="k-campo__icone" />
              </div>
            </div>
            <div className="k-campo k-campo--numero" data-estado={erros.numero ? "erro" : existe ? "aviso" : undefined}>
              <label className="k-campo__rotulo" htmlFor="nm-numero">Nº da medição</label>
              <input className="k-campo__entrada" id="nm-numero" name="numero" inputMode="numeric" maxLength={3} autoComplete="off" spellCheck={false} value={s.numero} disabled={desl || lendo}
                aria-invalid={erros.numero ? true : undefined} aria-describedby="nm-numero-msg" onChange={ev => muda({ numero: ev.target.value.replace(/\D/g, "") })} />
              <div id="nm-numero-msg">
                {erros.numero && <Mensagem>{erros.numero}</Mensagem>}
                {!erros.numero && existe && (
                  <Mensagem tipo="aviso">A {ord(s.numero)} medição já existe.{" "}
                    <Link className="k-link k-link--icone" para={{ tela: "medicao", obra: contratoId, id: existe.medicao_id }} ir={ir} target="_blank" rel="noopener"
                      title="Abre numa aba nova">Abrir a {ord(s.numero)} medição<IconeKit nome="externo" className="k-icone--14" /></Link>
                  </Mensagem>
                )}
              </div>
              {!s.comNumeroOrgao && (
                <div className="k-campo__rodape"><button type="button" className="k-link" disabled={desl} onClick={() => muda({ comNumeroOrgao: true })}>Outro número no órgão</button></div>
              )}
            </div>
            {s.comNumeroOrgao && (
              <div className="k-campo k-campo--numero">
                <label className="k-campo__rotulo" htmlFor="nm-numero-orgao">Nº no órgão</label>
                <input className="k-campo__entrada" id="nm-numero-orgao" name="numero_orgao" inputMode="numeric" maxLength={4} autoComplete="off" spellCheck={false} value={s.numeroOrgao} disabled={desl}
                  onChange={ev => muda({ numeroOrgao: ev.target.value.replace(/\D/g, "") })} />
                {s.numeroOrgao && s.numeroOrgao !== s.numero && <Ajuda>Nº que o órgão usa.</Ajuda>}
              </div>
            )}
            <CampoCompetenciaKit id="nm-competencia" valor={s.competencia} erro={erros.competencia} desligado={desl || lendo}
              aoMudar={c => { const [ini, fim] = c ? mesCivil(c) : ["", ""]; muda(c ? { competencia: c, inicio: ini, fim } : { competencia: "" }); }} />
          </div>
          <div className="k-form__grade k-form__grade--2">
            <div className="k-campo k-campo--data" data-estado={erros.periodo ? "erro" : avisosPeriodo.length ? "aviso" : undefined}>
              <span className="k-campo__rotulo" id="nm-r-periodo">Período</span>
              <div className="k-campo__intervalo" role="group" aria-labelledby="nm-r-periodo">
                <div className="k-campo__controle">
                  <input className="k-campo__entrada" id="nm-inicio" type="date" aria-label="Início do período" value={s.inicio} disabled={desl || lendo}
                    aria-invalid={erros.periodo ? true : undefined} onChange={ev => muda({ inicio: ev.target.value })} />
                </div>
                <span className="k-campo__ate">a</span>
                <div className="k-campo__controle">
                  <input className="k-campo__entrada" id="nm-fim" type="date" aria-label="Fim do período" value={s.fim} disabled={desl || lendo}
                    aria-invalid={erros.periodo ? true : undefined} onChange={ev => muda({ fim: ev.target.value })} />
                </div>
              </div>
              {origemPeriodo && !erros.periodo && <Ajuda>{origemPeriodo}</Ajuda>}
              {erros.periodo && <Mensagem>{erros.periodo}</Mensagem>}
              {avisosPeriodo}
            </div>
            <div className="k-campo k-campo--reais" data-estado={erros.valor ? "erro" : avisoValor ? "aviso" : undefined}>
              <label className="k-campo__rotulo" htmlFor="nm-valor">Valor solicitado</label>
              <div className="k-campo__controle">
                <span className="k-campo__prefixo" aria-hidden="true">R$</span>
                <CampoValor id="nm-valor" name="valor" value={s.valor} className="k-campo__entrada" onChange={v => muda({ valor: v })} />
              </div>
              {erros.valor && <Mensagem>{erros.valor}</Mensagem>}
              {!erros.valor && avisoValor && <Mensagem tipo="aviso" id="nm-valor-aviso">{avisoValor}</Mensagem>}
            </div>
          </div>
          {s.tipo === "execucao" && reajSug && reajSug.bases.length > 0 && (
            <SecaoReajuste sug={reajSug} valor={s.reajuste} aoMudar={r => muda({ reajuste: r })} numero={s.numero} desligado={desl} />
          )}
          <div className="k-form__secao">
            <h3 className="k-form__secao-titulo">Arquivos</h3>
            <p className="k-form__secao-apoio">Os dois são obrigatórios</p>
            <div className="k-form__grade k-form__grade--2">
              <CampoArquivo id="nm-oficio" rotulo="Ofício assinado (PDF)" tipos="PDF, até 20 MB" aceita="application/pdf,.pdf" arquivo={s.oficio}
                aoEscolher={f => muda({ oficio: f })} erro={erros.oficio} desligado={desl} />
              <CampoArquivo id="nm-planilha" rotulo="Planilha (.xlsx ou PDF)" tipos=".xlsx ou PDF, até 20 MB" aceita=".xlsx,.pdf,application/pdf" arquivo={s.planilha}
                aoEscolher={f => muda({ planilha: f })} erro={erros.planilha} desligado={desl} />
            </div>
          </div>
        </div>
      </section>
    </div>
  );

  const envio = envioNaObra && (
    <div className="k-form nm-o-envio">
      <section className="k-cartao k-cartao--dividido" aria-labelledby="nm-t-envio">
        <div className="k-cartao__cabeca"><div className="k-cartao__titulos">
          <h2 className="k-titulo-bloco" id="nm-t-envio">Já enviada ao órgão?</h2><p className="k-apoio">Resposta obrigatória</p>
        </div></div>
        <div className="k-cartao__corpo">
          <fieldset className="k-form__conjunto" data-estado={erros.envio ? "erro" : undefined} aria-describedby={erros.envio ? "nm-envio-erro" : undefined}>
            <legend className="k-so-leitor">Já enviada ao órgão?</legend>
            <div className="k-form__opcoes k-form__opcoes--cartoes">
              {([["nao", "Não enviada", "Criada em Planilha e carta; o envio é registrado na página da medição."],
                ["sim", "Sim, enviada fora do sistema", "Criada em Análise do órgão; responsável: órgão."]] as const).map(([v, t, d]) => (
                <label key={v} className="k-escolha k-escolha--cartao">
                  <input className="k-escolha__bola" type="radio" name="nm-envio" id={`nm-envio-${v}`} value={v} checked={s.envio === v} disabled={desl}
                    aria-invalid={erros.envio ? true : undefined} onChange={() => muda({ envio: v })} />
                  <span className="k-escolha__texto">{t}<span className="k-escolha__ajuda">{d}</span></span>
                </label>
              ))}
            </div>
            {erros.envio && <Mensagem id="nm-envio-erro">{erros.envio}</Mensagem>}
          </fieldset>
          {s.envio === "sim" && (
            <div className="k-form__secao">
              <div className="k-form__grade k-form__grade--2">
                <div className="k-campo k-campo--data" data-estado={erros.eData ? "erro" : dataDoEnvio?.tipo === "aviso" ? "aviso" : undefined}>
                  <label className="k-campo__rotulo" htmlFor="nm-edata">Data do envio</label>
                  <div className="k-campo__controle">
                    <input className="k-campo__entrada" id="nm-edata" type="date" max={hojeLocal()} value={s.eData} disabled={desl}
                      aria-invalid={erros.eData ? true : undefined} onChange={ev => muda({ eData: ev.target.value })} />
                  </div>
                  {erros.eData ? <Mensagem>{erros.eData}</Mensagem> : dataDoEnvio?.tipo === "aviso" ? <Mensagem tipo="aviso">{dataDoEnvio.texto}</Mensagem>
                    : dataDoEnvio ? <Ajuda>{dataDoEnvio.texto}</Ajuda> : null}
                </div>
                <div className="k-campo k-campo--lista" data-estado={erros.eMeio ? "erro" : undefined}>
                  <label className="k-campo__rotulo" htmlFor="nm-meio">Meio</label>
                  <div className="k-campo__controle">
                    <select className="k-campo__entrada" id="nm-meio" value={s.eMeio} disabled={desl} aria-invalid={erros.eMeio ? true : undefined}
                      onChange={ev => muda({ eMeio: ev.target.value as Meio, meioPeloLink: false })}>
                      <option value="">Escolha…</option>
                      {MEIOS.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                    <IconeKit nome="baixo" className="k-campo__icone" />
                  </div>
                  {erros.eMeio && <Mensagem>{erros.eMeio}</Mensagem>}
                  {!erros.eMeio && s.meioPeloLink && s.eMeio === "SIGA" && <Ajuda>Escolhido pelo link do SIGA; altere se o envio foi feito por outro meio.</Ajuda>}
                </div>
                {s.eMeio === "Outro" && (
                  <div className="k-campo k-form__largo" data-estado={erros.eQual ? "erro" : undefined}>
                    <label className="k-campo__rotulo" htmlFor="nm-qual">Qual?</label>
                    <input className="k-campo__entrada" id="nm-qual" maxLength={200} autoComplete="off" value={s.eQual} disabled={desl}
                      aria-invalid={erros.eQual ? true : undefined} onChange={ev => muda({ eQual: ev.target.value })} />
                    {erros.eQual && <Mensagem>{erros.eQual}</Mensagem>}
                  </div>
                )}
                <div className="k-campo">
                  <label className="k-campo__rotulo" htmlFor="nm-protocolo">Nº do protocolo ou link do SIGA <span className="k-campo__opcional">(opcional)</span></label>
                  <input className="k-campo__entrada" id="nm-protocolo" name="numero_protocolo" maxLength={500} autoComplete="off" spellCheck={false} value={s.eProt} disabled={desl}
                    placeholder="Nº do protocolo ou link…"
                    onChange={ev => {
                      const v = ev.target.value;
                      // o link do SIGA colado escolhe o Meio SIGA, se o Meio ainda esta' vazio
                      muda(eLink(v) && !s.eMeio ? { eProt: v, eMeio: "SIGA", meioPeloLink: true } : { eProt: v });
                    }} />
                  {eLink(s.eProt) && <Ajuda>Registrado como link do SIGA: o processo passa a ser acompanhado.</Ajuda>}
                </div>
                {s.eMeio === "E-mail" && (
                  <div className="k-campo">
                    <span className="k-campo__rotulo" id="nm-eml-rotulo">E-mail do envio (.eml) <span className="k-campo__opcional">(opcional)</span></span>
                    <label className="k-anexo" data-estado={s.eEml ? "preenchido" : undefined}>
                      <input className="k-so-leitor" type="file" id="nm-eml" accept=".eml,message/rfc822" aria-labelledby="nm-eml-rotulo" disabled={desl}
                        onChange={async ev => {
                          const f = ev.currentTarget.files?.[0] ?? null;
                          ev.currentTarget.value = "";
                          if (!f) return;
                          muda({ eEml: f });
                          // a data do e-mail preenche a Data do envio vazia
                          if (!s.eData) { const d = await dataDoEml(f); if (d) muda({ eData: d, eDataDoEml: d }); }
                        }} />
                      <span className="k-anexo__botao">Escolher arquivo</span>
                      <span className="k-anexo__nome">{s.eEml ? `${s.eEml.name} · ${fmtTamanho(s.eEml.size)}` : "Nenhum arquivo escolhido"}</span>
                    </label>
                    {s.eEml && <div className="k-campo__rodape"><button type="button" className="k-link k-link--perigo" disabled={desl} onClick={() => muda({ eEml: null })}>Remover</button></div>}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );

  return (
    <div className="k-pilha k-pilha--6" ref={topo}>
      <AvisoDaObra obra={confDoNumero?.obra} />
      {prevista && COMP.test(s.competencia) && (
        <Aviso tom="alerta" papel="status" titulo={`A ${ord(prevista.numero)} medição, prevista no cronograma para ${compLonga(prevista.competencia)}, ainda não foi registrada.`}>
          Este registro a utiliza com a competência {compLonga(s.competencia)}. Para registrá-la em {compLonga(prevista.competencia)}, altere a competência.
        </Aviso>
      )}
      <div className="k-grade k-grade--principal nm-grade">
        <form className="k-grade__principal k-pilha k-pilha--6 nm-col" noValidate aria-label="Nova medição" onSubmit={ev => { ev.preventDefault(); registrar(); }}>
          {recusa && (
            <div className="nm-o-alerta">
              <Aviso tom="ruim" papel="alert" titulo="O servidor recusou o registro">{recusa.replace(/\.?$/, ".")} Os dados preenchidos e os arquivos foram mantidos.</Aviso>
            </div>
          )}
          <fieldset className="k-form__trava" disabled={registrando}>
            {planilha}
            {envio}
          </fieldset>
          {efeito && <p className="k-texto nm-o-rodape nm-efeito"><IconeKit nome="info" className="k-icone--16 nm-efeito__icone" /> {efeito}</p>}
          <div className="k-form__acoes k-botao-lista k-botao-lista--rodape nm-o-rodape">
            <button type="button" className="k-botao k-botao--contorno" disabled={registrando} onClick={aoCancelar}>Cancelar</button>
            <button type="submit" className="k-botao k-botao--cheio" disabled={lendo && !registrando} aria-busy={registrando || undefined} aria-disabled={registrando || undefined}>
              {registrando ? "Registrando…" : "Registrar e abrir a medição"}
            </button>
          </div>
        </form>
        <aside className="k-grade__lado k-pilha k-pilha--6 nm-lado" aria-label="Saldo e contrato">
          <CartaoSaldo tipo={s.tipo} numero={s.numero} acumulado={acumulado} saldo={saldo} pedido={pedido} reajuste={reajuste} carregando={lendo} />
          <CartaoContrato contratoId={contratoId} cab={cab} anterior={anterior} projeto={s.tipo === "projeto"} bases={reajSug?.bases ?? []} carregando={lendo} />
        </aside>
      </div>
    </div>
  );
}
/** "AAAA-MM-DD" do dia seguinte (sem fuso: conta no calendario). */
function diaSeguinte(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number);
  const t = new Date(Date.UTC(a, m - 1, d + 1));
  return t.toISOString().slice(0, 10);
}

// ------------------------------------------------------------------------------------------- lancamento manual

type TipoManual = "execucao" | "projeto" | "reajuste";
function LancamentoManual({ contratoId, cab, inicial, aoSujar, aoCancelar, aoTitulo }: {
  contratoId: number; cab: Cabecalho; inicial: { numero?: string; competencia?: string; tipo?: TipoManual };
  aoSujar: (texto: string | null) => void; aoCancelar: () => void; aoTitulo: (t: { titulo: string; complemento: string | null }) => void;
}) {
  const [tipo, setTipo] = useState<TipoManual>(inicial.tipo ?? "execucao");
  const [numero, setNumero] = useState(inicial.numero ?? "");
  const [competencia, setCompetencia] = useState(inicial.competencia ?? "");
  const [reaj, setReaj] = useState<Reajuste>({ valor: "", dataBase: "" });
  const [erros, setErros] = useState<{ numero?: string; competencia?: string; valor?: string }>({});
  const [registrando, setRegistrando] = useState(false);
  const [recusa, setRecusa] = useState<string | null>(null);
  const [anterior, setAnterior] = useState<Anterior | null>(null);
  const [lendo, setLendo] = useState(true);
  // o nº e a competencia sugeridos (a mesma conta da planilha e carta) quando nada veio da janela
  useEffect(() => {
    let vivo = true;
    const serie = tipo === "projeto" ? "projeto" : "execucao";
    setLendo(true);
    api<Sugestao>(`/api/contratos/${contratoId}/planilhas/sugestao?tipo=${serie}`)
      .then(r => {
        if (!vivo) return;
        setAnterior(r.anterior);
        if (!inicial.numero) setNumero(n => n || String(r.numero));
        if (!inicial.competencia) setCompetencia(c => c || r.competencia);
      })
      .catch(() => { /* sem sugestao, a pessoa digita */ })
      .finally(() => { if (vivo) setLendo(false); });
    return () => { vivo = false; };
  }, [contratoId, tipo, inicial.numero, inicial.competencia]);
  const sug = useReajuste(contratoId, competencia, numero, tipo === "reajuste", reaj, setReaj);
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
    if (!COMP.test(competencia)) e.competencia = "Competência no formato MM/AAAA, ex.: 11/2026";
    if (tipo === "reajuste" && !reaj.valor) e.valor = "Informe o valor do reajuste.";
    setErros(e);
    if (e.numero) { document.getElementById("nm-m-numero")?.focus(); return; }
    if (e.competencia) { document.getElementById("nm-m-competencia")?.focus(); return; }
    if (e.valor) { document.getElementById("nm-reajuste")?.focus(); return; }
    setRegistrando(true); setRecusa(null);
    const corpo: Record<string, unknown> = { numero: Number(numero), tipo, competencia };
    if (tipo === "reajuste") { corpo.valor = reaj.valor; if (reaj.dataBase) corpo.data_base_mes = reaj.dataBase; }
    try {
      const r = await api<{ id: number }>(`/api/contratos/${contratoId}/medicoes`, { method: "POST", body: JSON.stringify(corpo) });
      aoSujar(null);
      ir({ tela: "medicao", obra: contratoId, id: r.id }, { forcar: true });
    } catch (err) { setRecusa(mensagemDeErro(err)); setRegistrando(false); }
  }

  return (
    <div className="k-grade k-grade--principal nm-grade">
      <form className="k-grade__principal k-pilha k-pilha--6 nm-col" noValidate aria-label="Lançamento manual" onSubmit={ev => { ev.preventDefault(); registrar(); }}>
        {recusa && <div className="nm-o-alerta"><Aviso tom="ruim" papel="alert" titulo="O servidor recusou o registro">{recusa.replace(/\.?$/, ".")} Os dados preenchidos foram mantidos.</Aviso></div>}
        <fieldset className="k-form__trava" disabled={registrando}>
          <div className="k-form nm-o-planilha">
            <section className="k-cartao k-cartao--dividido" aria-labelledby="nm-t-manual">
              <div className="k-cartao__cabeca"><div className="k-cartao__titulos">
                <h2 className="k-titulo-bloco" id="nm-t-manual">Lançamento manual</h2>
                <p className="k-apoio">Esta obra não gera a medição pela planilha e carta. A medição é criada como prevista e recebe as notas e o protocolo na página dela.</p>
              </div></div>
              <div className="k-cartao__corpo">
                <div className="k-form__grade k-form__grade--3">
                  <div className="k-campo k-campo--lista">
                    <label className="k-campo__rotulo" htmlFor="nm-m-tipo">Tipo</label>
                    <div className="k-campo__controle">
                      <select className="k-campo__entrada" id="nm-m-tipo" value={tipo} onChange={ev => setTipo(ev.target.value as TipoManual)}>
                        <option value="execucao">Execução</option><option value="projeto">Projeto</option><option value="reajuste">Reajuste</option>
                      </select>
                      <IconeKit nome="baixo" className="k-campo__icone" />
                    </div>
                  </div>
                  <div className="k-campo k-campo--numero" data-estado={erros.numero ? "erro" : undefined}>
                    <label className="k-campo__rotulo" htmlFor="nm-m-numero">Nº</label>
                    <input className="k-campo__entrada" id="nm-m-numero" name="numero" inputMode="numeric" maxLength={3} autoComplete="off" spellCheck={false} value={numero}
                      aria-invalid={erros.numero ? true : undefined} onChange={ev => setNumero(ev.target.value.replace(/\D/g, ""))} />
                    {erros.numero && <Mensagem>{erros.numero}</Mensagem>}
                  </div>
                  <CampoCompetenciaKit id="nm-m-competencia" valor={competencia} aoMudar={setCompetencia} erro={erros.competencia} />
                </div>
                {tipo === "reajuste" && (
                  <div className="k-form__grade k-form__grade--2">
                    {sug && sug.bases.length > 0 && (
                      <div className="k-campo k-campo--lista">
                        <label className="k-campo__rotulo" htmlFor="nm-data-base">Data-base</label>
                        <div className="k-campo__controle">
                          <select className="k-campo__entrada" id="nm-data-base" value={reaj.dataBase}
                            onChange={ev => { const d = ev.target.value; setReaj({ dataBase: d, valor: sugeridoDaBase(sug, d) }); }}>
                            {sug.bases.map(b => <option key={b.data_base_mes} value={b.data_base_mes}>{rotuloBase(b)}</option>)}
                          </select>
                          <IconeKit nome="baixo" className="k-campo__icone" />
                        </div>
                      </div>
                    )}
                    <div className="k-campo k-campo--reais" data-estado={erros.valor ? "erro" : undefined}>
                      <label className="k-campo__rotulo" htmlFor="nm-reajuste">Valor</label>
                      <div className="k-campo__controle">
                        <span className="k-campo__prefixo" aria-hidden="true">R$</span>
                        <CampoValor id="nm-reajuste" name="reajuste" value={reaj.valor} comSinal className="k-campo__entrada"
                          onChange={v => setReaj({ ...reaj, valor: v })} />
                      </div>
                      {erros.valor ? <Mensagem>{erros.valor}</Mensagem> : <Ajuda>Aceita valor negativo, quando o índice cai.</Ajuda>}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </fieldset>
        {nOk && <p className="k-texto nm-o-rodape nm-efeito"><IconeKit nome="info" className="k-icone--16 nm-efeito__icone" /> Cria a <b>{ord(numero)} medição{tp}</b> como prevista; as notas e o protocolo entram na página dela.</p>}
        <div className="k-form__acoes k-botao-lista k-botao-lista--rodape nm-o-rodape">
          <button type="button" className="k-botao k-botao--contorno" disabled={registrando} onClick={aoCancelar}>Cancelar</button>
          <button type="submit" className="k-botao k-botao--cheio" aria-busy={registrando || undefined} aria-disabled={registrando || undefined}>
            {registrando ? "Registrando…" : "Registrar e abrir a medição"}
          </button>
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
// (#151) manda tambem o nº e a serie (?numero=25&competencia=2026-10&tipo=projeto). Valor fora do padrao e' ignorado.
export default function MedicaoNova({ contratoId, usuario, origem, busca = {} }: {
  contratoId: number; usuario: Usuario; origem: Origem | null; busca?: Busca;
}) {
  const { numero, competencia, tipo } = medicaoDaBusca(busca);
  const podeEditar = usuario.perfil === "engenharia" || usuario.perfil === "admin";
  const [cab, setCab] = useState<Cabecalho | null>(null);
  const [regraAtiva, setRegraAtiva] = useState<boolean | null>(null);
  const [erro, setErro] = useState("");
  const [vez, setVez] = useState(0);
  const [titulo, setTitulo] = useState<{ titulo: string; complemento: string | null }>({ titulo: "Nova medição", complemento: null });
  const [sujo, setSujo] = useState<string | null>(null);
  const [descartar, setDescartar] = useState(false);
  useEffect(() => {
    let vivo = true;
    setErro("");
    Promise.all([
      api<Cabecalho>(`/api/contratos/${contratoId}/cabecalho`),
      api<{ regra: { situacao: string } | null }>(`/api/contratos/${contratoId}/espelho`),
    ]).then(([c, e]) => { if (vivo) { setCab(c); setRegraAtiva(e.regra?.situacao === "ativa"); } })
      .catch(e => { if (vivo) setErro(mensagemDeErro(e)); });
    return () => { vivo = false; };
  }, [contratoId, vez]);
  const obra = cab?.obra ?? "Obra";
  useEffect(() => { document.title = `${obra} · Nova medição · grupolotufo`; }, [obra]);
  useNomesDoCaminho({ obra: cab?.obra, medicao: "Nova medição", contratante: cab ? { nome: cab.contratante ?? cab.orgao, chave: cab.contratante_chave } : null });

  const nomeObra = cab ? `${cab.obra_numero ? `${cab.obra_numero} · ` : ""}${cab.obra}` : "Obra";
  const caminho: TrechoCaminho[] = [
    { rotulo: "Obras", para: { tela: "obras" } },
    { rotulo: nomeObra, para: { tela: "obra", id: contratoId, aba: "medicoes" } },
    { rotulo: "Nova medição" },
  ];
  const sair = () => { const d = destinoDaSaida(contratoId, origem); ir(d.rota, d.busca && Object.keys(d.busca).length ? { busca: d.busca } : {}); };
  const cancelar = () => (sujo ? setDescartar(true) : sair());
  const consorcio = cab && cab.percentual_lotufo_bp < 10000 ? (
    <Dica texto={`Participação da Lotufo no consórcio: ${(cab.percentual_lotufo_bp / 100).toLocaleString("pt-BR")}%`} posicao="baixo" alinhar="inicio">
      <span className="k-selo k-selo--neutro" tabIndex={0}>Consórcio · valores integrais</span>
    </Dica>
  ) : null;
  const cabeca = (
    <div className="nm-cabeca">
      <CabecaPagina titulo={titulo.titulo} complemento={titulo.complemento} caminho={caminho} ir={ir} acoes={consorcio} />
    </div>
  );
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
        <p className="k-so-leitor" role="status">Carregando a nova medição</p>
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
    corpo = <FormularioPlanilha contratoId={contratoId} cab={cab} tipoInicial={tipo || (numero || competencia ? "execucao" : undefined)}
      inicial={{ numero: numero ? Number(numero) : undefined, competencia: competencia || undefined }} aoSujar={setSujo} aoCancelar={cancelar} aoTitulo={setTitulo} />;
  } else {
    corpo = <LancamentoManual contratoId={contratoId} cab={cab} inicial={{ numero: numero || undefined, competencia: competencia || undefined, tipo: tipo || undefined }}
      aoSujar={setSujo} aoCancelar={cancelar} aoTitulo={setTitulo} />;
  }

  return (
    <div className="k-pilha k-pilha--6 nm-pagina">
      {cabeca}
      {corpo}
      {descartar && (
        <Janela titulo="Descartar a nova medição?" texto={sujo ?? "Nada do que foi preenchido será guardado."} perigo simbolo="lixo" largura="estreita"
          aoFechar={() => setDescartar(false)}
          pe={<>
            <button type="button" className="k-botao k-botao--contorno" data-foco-inicial onClick={() => setDescartar(false)}>Continuar preenchendo</button>
            <button type="button" className="k-botao k-botao--perigo" onClick={() => { setDescartar(false); setSujo(null); sair(); }}>Descartar</button>
          </>} />
      )}
    </div>
  );
}

