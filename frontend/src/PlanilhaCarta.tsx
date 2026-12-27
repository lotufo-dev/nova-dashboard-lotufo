import { useEffect, useRef, useState } from "react";
import { api, ApiErro, apiForm, mensagemDeErro } from "./api";
import type { EnvioDeArquivo, FimDoEnvio } from "./arquivosKit";
import CaixaAviso from "./CaixaAviso";
import CampoCompetencia from "./CampoCompetencia";
import CampoReajuste, { type ValorReajuste } from "./CampoReajuste";
import CampoValor from "./CampoValor";
import ErroCampo from "./ErroCampo";
import { brl, fmtTamanho } from "./formato";
import { fmtData, fmtDataPura } from "./tempo";
import "./planilhaCarta.css";
import Falha from "./Falha";
import type { Saida } from "./LiberarEnvio";
import { Carregando } from "./pecasKit";
import { mesmoArquivo, mesmoTexto } from "./pedidoConferido";

// Planilha/carta da medicao (issue #289; spec 2026-10-20 §2.1, "Quem clica", passos 1 e 2). O cartao "Nova
// planilha/carta" e' o primeiro passo da medicao: nº e periodo sugeridos, valor pedido, oficio e planilha arrastados,
// acumulado anterior e saldo, e os avisos de periodo enquanto a pessoa digita. Registrada, a medicao segue no passo
// Planilha e carta do kit (PassoPlanilha.tsx); daqui ele usa os tipos e as contas do detalhe (versoes, envios, revisao
// pendente). Toda regra mora no servidor (`medicao_planilhas`, `planilha_envio`); a tela so' mostra o que ele devolve.

export type TipoPlanilha = "execucao" | "projeto";
// o reajuste nasce pelo formulario da execucao (#276), nao por aqui
const ROTULO_TIPO: [TipoPlanilha, string][] = [["execucao", "Execução"], ["projeto", "Projeto"]];
type Sugestao = {
  tipo: TipoPlanilha; numero: number; numero_orgao: number | null; competencia: string;
  periodo_inicio: string; periodo_fim: string; vigente_centavos: number;
  acumulado_anterior_centavos: number; saldo_centavos: number | null;
};
export type Registrada = { medicao_id: number; versao: number; estado: string; avisos: string[] };

/** "12.345,67" -> 1234567 (centavos inteiros, sem conta em ponto flutuante); vazio -> null. */
export function centavosDoTexto(valor: string): number | null {
  const d = valor.replace(/\D/g, "");
  return d ? Number(d) : null;
}

export const SAIDA_DO_EMAIL = "Anexe uma versão mais leve da planilha, sem as abas de memória, ou envie por fora e registre o envio externo.";
/** O aviso dos anexos que o e-mail ao órgão não leva, ou null. `limite` nulo: a obra não envia por e-mail. */
export const avisoDoEmail = (soma: number, limite: number | null | undefined) => (limite && soma > limite
  ? `Os arquivos somam ${fmtTamanho(soma)}, e o e-mail ao órgão leva até ${fmtTamanho(limite)}: com eles, o envio pelo sistema não sai. ${SAIDA_DO_EMAIL}` : null);

/** O mes civil da competencia "AAAA-MM": ["AAAA-MM-01", "AAAA-MM-<ultimo dia>"]. */
export function mesCivil(comp: string): [string, string] {
  const m = /^(\d{4})-(\d{2})$/.exec(comp);
  if (!m) return ["", ""];
  const ultimo = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return [`${comp}-01`, `${comp}-${String(ultimo).padStart(2, "0")}`];
}

/** #954 (P31): uma sequencia so', "Versão 1", "Versão 2"..., sem dizer de quem e' a revisao. O nome dos anexos do
 *  e-mail continua com " - RevNN" (o servidor o poe). */
export function rotuloVersao(versao: number): string {
  return `Versão ${versao}`;
}

/** Arquivo arrastado ou escolhido: uma area de soltar com o botao de escolher. */
export function CampoArquivo({ id, rotulo, aceita, arquivo, aoEscolher, erro }: {
  id: string; rotulo: string; aceita: string; arquivo: File | null; aoEscolher: (f: File | null) => void; erro?: string;
}) {
  const [sobre, setSobre] = useState(false);
  return (
    <div className="campo">
      <span className="campo__rotulo" id={`${id}-rotulo`}>{rotulo}</span>
      <div className={`planilha__soltar${sobre ? " planilha__soltar--sobre" : ""}`}
        onDragOver={ev => { ev.preventDefault(); if (!sobre) setSobre(true); }}
        onDragLeave={() => setSobre(false)}
        onDrop={ev => { ev.preventDefault(); setSobre(false); aoEscolher(ev.dataTransfer.files?.[0] ?? null); }}>
        {arquivo
          ? <span className="planilha__arquivo" title={arquivo.name}>{arquivo.name} <span className="num">{fmtTamanho(arquivo.size)}</span></span>
          : <span className="planilha__arquivo planilha__arquivo--vazio">—</span>}
        <label className="btn btn--pequeno espelho__anexar">
          {arquivo ? "Trocar" : "Escolher"}
          <input id={id} type="file" accept={aceita} className="espelho__arquivo" aria-label={rotulo}
            aria-invalid={erro ? true : undefined} aria-describedby={erro ? `${id}-erro` : undefined}
            onChange={ev => { aoEscolher(ev.currentTarget.files?.[0] ?? null); ev.currentTarget.value = ""; }} />
        </label>
      </div>
      <ErroCampo id={`${id}-erro`} erro={erro} />
    </div>
  );
}

type FormPedido = { competencia: string; inicio: string; fim: string; valor: string; oficio: File | null; planilha: File | null };

/** Os campos comuns ao registro e a' revisao: periodo, valor pedido, oficio e planilha. */
function CamposDoPedido({ prefixo, form, setForm, comCompetencia, tentou }: {
  prefixo: string; form: FormPedido; setForm: (f: FormPedido) => void; comCompetencia: boolean; tentou: boolean;
}) {
  return (
    <>
      <div className="form-inline">
        {comCompetencia && (
          <div className="campo">
            <label className="campo__rotulo" htmlFor={`${prefixo}-competencia`}>Competência</label>
            <CampoCompetencia id={`${prefixo}-competencia`} name="competencia" className="entrada--media" value={form.competencia}
              onChange={v => {
                // trocar a competencia volta o periodo ao mes inteiro dela, como no espelho
                const [ini, fim] = mesCivil(v);
                setForm({ ...form, competencia: v, inicio: ini || form.inicio, fim: fim || form.fim });
              }} />
          </div>
        )}
        <div className="campo">
          <label className="campo__rotulo" htmlFor={`${prefixo}-inicio`}>Período: de</label>
          <input id={`${prefixo}-inicio`} name="periodo_inicio" type="date" className="entrada--media" required autoComplete="off"
            value={form.inicio} onChange={e => setForm({ ...form, inicio: e.target.value })} />
        </div>
        <div className="campo">
          <label className="campo__rotulo" htmlFor={`${prefixo}-fim`}>até</label>
          <input id={`${prefixo}-fim`} name="periodo_fim" type="date" className="entrada--media" required autoComplete="off"
            value={form.fim} onChange={e => setForm({ ...form, fim: e.target.value })} />
        </div>
        <div className="campo">
          <label className="campo__rotulo" htmlFor={`${prefixo}-valor`}>Valor pedido</label>
          <CampoValor id={`${prefixo}-valor`} name="valor" value={form.valor} required onChange={v => setForm({ ...form, valor: v })} />
        </div>
      </div>
      <div className="planilha__arquivos">
        <CampoArquivo id={`${prefixo}-oficio`} rotulo="Carta de Ofício assinada (PDF)" aceita="application/pdf,.pdf" arquivo={form.oficio}
          aoEscolher={f => setForm({ ...form, oficio: f })} erro={tentou && !form.oficio ? "Anexe a carta de ofício assinada." : undefined} />
        <CampoArquivo id={`${prefixo}-planilha`} rotulo="Planilha (.xlsx ou PDF)" aceita=".xlsx,.pdf,application/pdf" arquivo={form.planilha}
          aoEscolher={f => setForm({ ...form, planilha: f })} erro={tentou && !form.planilha ? "Anexe a planilha." : undefined} />
      </div>
    </>
  );
}

/** O que o servidor confere enquanto a pessoa digita: os avisos de periodo (sobreposto, pulando dias, competencia
 *  anterior) e o acumulado anterior e o saldo DO Nº digitado. `numero` e `competencia` dizem de qual nº e competencia e'
 *  a leitura (#995: o acumulado da execucao depende da competencia). */
type Conferencia = { numero: string; competencia?: string; tipo?: string; avisos: string[]; acumulado_anterior_centavos: number | null; saldo_centavos: number | null };

function useConferencia(contratoId: number, tipo: string, numero: string, competencia: string, inicio: string): Conferencia | null {
  const [conf, setConf] = useState<Conferencia | null>(null);
  useEffect(() => {
    if (!/^\d{1,3}$/.test(numero) || !/^\d{4}-\d{2}$/.test(competencia) || !/^\d{4}-\d{2}-\d{2}$/.test(inicio)) {
      setConf(null);
      return;
    }
    let vivo = true;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ tipo, numero, competencia, periodo_inicio: inicio });
      api<Omit<Conferencia, "numero" | "competencia">>(`/api/contratos/${contratoId}/planilhas/avisos?${q}`)
        .then(r => { if (vivo) setConf({ numero, competencia, tipo, avisos: r.avisos ?? [], acumulado_anterior_centavos: r.acumulado_anterior_centavos ?? null,
          saldo_centavos: r.saldo_centavos ?? null }); })
        .catch(() => { if (vivo) setConf(null); });       // aviso nao impede: sem a leitura, nada aparece
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, tipo, numero, competencia, inicio]);
  return conf;
}

/** Acumulado anterior e saldo do nº que esta' no formulario: o da conferencia desse nº e competencia, senao o da
 *  sugestao quando o nº e a competencia sao os sugeridos; de outro nº ou competencia, "—" (o acumulado depende dos dois). */
export function saldoDoNumero(numero: string, competencia: string,
  sug: { numero: number; competencia: string; acumulado_anterior_centavos: number; saldo_centavos: number | null },
  conf: Conferencia | null): { acumulado: number | null; saldo: number | null } {
  if (conf && conf.numero === numero && conf.competencia === competencia) return { acumulado: conf.acumulado_anterior_centavos, saldo: conf.saldo_centavos };
  if (String(sug.numero) === numero && sug.competencia === competencia) return { acumulado: sug.acumulado_anterior_centavos, saldo: sug.saldo_centavos };
  return { acumulado: null, saldo: null };
}

/** Passo 1: "Nova planilha/carta". `inicial`: a medicao prevista que este registro promove (nº e competencia dela).
 *  `tipo`: o tipo pre-selecionado; sem ele, o servidor escolhe o da ultima medicao da obra (issue #567). `tipoFixo`: a
 *  prevista promovida nao muda de tipo (outro tipo seria outra medicao). */
export type ResumoDaNova = { numero: string; competencia: string; anterior: number | null; acumulado: number | null;
  saldo: number | null; pedido: number | null };

/** #925: `rotuloRegistrar` e' o texto do botao ("Registrar e abrir a medição" na nova medicao); `aoResumo` recebe o nº, a
 *  competencia e o saldo enquanto a pessoa preenche (a pagina da nova medicao os mostra fora do formulario), e com ele
 *  o formulario nao desenha o saldo dentro de si. */
export function NovaPlanilhaCarta({ contratoId, tipo: tipoInicial, tipoFixo = false, inicial, aoRegistrar, rotuloRegistrar = "Registrar planilha/carta", aoResumo }: {
  contratoId: number; tipo?: TipoPlanilha; tipoFixo?: boolean; inicial?: { numero?: number; competencia?: string };
  aoRegistrar: (r: Registrada) => void; rotuloRegistrar?: string; aoResumo?: (r: ResumoDaNova) => void;
}) {
  // `tipoPedido`: o tipo com que se pede a sugestao (null: o servidor escolhe); `tipo`: o do campo, que vai no registro
  const [tipoPedido, setTipoPedido] = useState<TipoPlanilha | null>(tipoInicial ?? null);
  const [tipo, setTipo] = useState<TipoPlanilha>(tipoInicial ?? "execucao");
  // trocado o tipo, o nº e a competencia da prevista ou da janela Iniciar processo nao valem mais
  const [trocouTipo, setTrocouTipo] = useState(false);
  const [sug, setSug] = useState<Sugestao | null>(null);
  const [erroSug, setErroSug] = useState("");
  const [numero, setNumero] = useState("");
  const [numeroOrgao, setNumeroOrgao] = useState("");
  // #925: o nº no orgao fica sob demanda ("Outro número no órgão"); abre sozinho quando o sugerido e' outro que o nº
  const [comNumeroOrgao, setComNumeroOrgao] = useState(false);
  const [form, setForm] = useState<FormPedido>({ competencia: "", inicio: "", fim: "", valor: "", oficio: null, planilha: null });
  const [tentou, setTentou] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  // issue #276: o reajuste da mesma competencia, opcional, so' na planilha/carta de execucao
  const [reaj, setReaj] = useState<ValorReajuste>({ valor: "", dataBase: "" });
  const inicialNumero = trocouTipo ? undefined : inicial?.numero;
  const inicialCompetencia = trocouTipo ? undefined : inicial?.competencia;

  useEffect(() => {
    let vivo = true;
    api<Sugestao>(`/api/contratos/${contratoId}/planilhas/sugestao${tipoPedido ? `?tipo=${tipoPedido}` : ""}`)
      .then(s => {
        if (!vivo) return;
        setSug(s);
        setTipo(s.tipo);
        const competencia = inicialCompetencia ?? s.competencia;
        // o periodo sugerido vale para a competencia sugerida; a prevista de outra competencia abre no mes dela
        const [ini, fim] = competencia === s.competencia ? [s.periodo_inicio, s.periodo_fim] : mesCivil(competencia);
        setNumero(String(inicialNumero ?? s.numero));
        // o nº do orgao sugerido e' o do nº sugerido; na prevista fica vazio e o servidor mantem o que ela ja' tem
        const orgao = s.numero_orgao !== null && (inicialNumero ?? s.numero) === s.numero ? String(s.numero_orgao) : "";
        setNumeroOrgao(orgao);
        if (orgao && orgao !== String(inicialNumero ?? s.numero)) setComNumeroOrgao(true);
        setForm(f => ({ ...f, competencia, inicio: ini, fim }));
      })
      // depois de trocar o tipo, a falha nao apaga o que ja' foi preenchido: vira erro no formulario
      .catch(e => { if (vivo) (trocouTipo ? setErro : setErroSug)(mensagemDeErro(e)); });
    return () => { vivo = false; };
  }, [contratoId, tipoPedido, trocouTipo, inicialNumero, inicialCompetencia]);

  const conf = useConferencia(contratoId, tipo, numero, form.competencia, form.inicio);
  // trocado o tipo, a sugestao e a conferencia do tipo anterior nao valem ate a leitura nova chegar (issue #567)
  const confDoTipo = conf?.tipo === tipo ? conf : null;
  const sugDoTipo = sug?.tipo === tipo;
  const avisos = confDoTipo?.avisos ?? [];
  const pedido = centavosDoTexto(form.valor);
  // o saldo do nº (o da conferencia, senao o da sugestao) e o resumo para a pagina da nova medicao
  const saldo = sug && sugDoTipo ? saldoDoNumero(numero, form.competencia, sug, confDoTipo) : { acumulado: null, saldo: null };
  const anterior = sug && String(sug.numero) === numero && sug.numero > 1 ? sug.numero - 1 : null;
  const resumo = useRef(aoResumo);
  useEffect(() => { resumo.current = aoResumo; });
  useEffect(() => {
    resumo.current?.({ numero, competencia: form.competencia, anterior, acumulado: saldo.acumulado, saldo: saldo.saldo, pedido });
  }, [numero, form.competencia, anterior, saldo.acumulado, saldo.saldo, pedido]);

  async function registrar(ev: React.FormEvent) {
    ev.preventDefault();
    setTentou(true);
    // nº e competencia ainda sao os do tipo anterior: grava so' com a sugestao do tipo escolhido
    if (!form.oficio || !form.planilha || !sugDoTipo) return;
    setOcupado(true); setErro("");
    const fd = new FormData();
    fd.append("numero", numero);
    fd.append("tipo", tipo);
    fd.append("competencia", form.competencia);
    fd.append("periodo_inicio", form.inicio);
    fd.append("periodo_fim", form.fim);
    fd.append("valor", form.valor);
    if (numeroOrgao.trim()) fd.append("numero_orgao", numeroOrgao.trim());
    if (tipo === "execucao" && reaj.valor) {
      fd.append("reajuste_valor", reaj.valor);
      if (reaj.dataBase) fd.append("reajuste_data_base", reaj.dataBase);
    }
    fd.append("oficio", form.oficio);
    fd.append("planilha", form.planilha);
    try {
      aoRegistrar(await apiForm<Registrada>(`/api/contratos/${contratoId}/planilhas`, fd));
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(false); }
  }

  if (erroSug) return <Falha>Não foi possível abrir a planilha/carta: {erroSug}</Falha>;
  if (!sug) return <Carregando rotulo="Carregando a sugestão…" />;

  return (
    <form className="cartao__corpo pilha" onSubmit={registrar} aria-label="Nova planilha/carta">
      <p className="painel__titulo">Nova planilha/carta</p>
      {erro && <Falha>{erro}</Falha>}
      <div className="form-inline">
        <div className="campo">
          <label className="campo__rotulo" htmlFor="pl-tipo">Tipo</label>
          <select id="pl-tipo" name="tipo" value={tipo} disabled={tipoFixo}
            onChange={e => { const t = e.target.value as TipoPlanilha; setTipo(t); setTipoPedido(t); setTrocouTipo(true); }}>
            {ROTULO_TIPO.map(([v, r]) => <option key={v} value={v}>{r}</option>)}
          </select>
        </div>
        <div className="campo">
          <label className="campo__rotulo" htmlFor="pl-numero">Nº da medição</label>
          <input id="pl-numero" name="numero" autoComplete="off" spellCheck={false} className="entrada--curta entrada--num num" required
            inputMode="numeric" pattern="[0-9]{1,3}" value={numero} onChange={e => setNumero(e.target.value)} />
        </div>
        {comNumeroOrgao ? (
          <div className="campo">
            <label className="campo__rotulo" htmlFor="pl-numero-orgao">Nº no órgão</label>
            <input id="pl-numero-orgao" name="numero_orgao" autoComplete="off" spellCheck={false} className="entrada--curta entrada--num num"
              inputMode="numeric" pattern="[0-9]{1,4}" value={numeroOrgao} onChange={e => setNumeroOrgao(e.target.value)} />
          </div>
        ) : (
          <div className="campo">
            <span className="campo__rotulo" aria-hidden="true">&nbsp;</span>
            <button type="button" className="botao-link" onClick={() => setComNumeroOrgao(true)}>Outro número no órgão</button>
          </div>
        )}
      </div>
      <CamposDoPedido prefixo="pl" form={form} setForm={setForm} comCompetencia tentou={tentou} />
      {tipo === "execucao" && (
        <CampoReajuste contratoId={contratoId} competencia={form.competencia} numero={numero} prefixo="pl" valor={reaj} aoMudar={setReaj} />
      )}
      {!aoResumo && <dl className="planilha__saldo">
        <div><dt>Acumulado anterior</dt><dd className="num">{brl(saldo.acumulado)}</dd></div>
        <div><dt>Saldo</dt><dd className="num">{brl(saldo.saldo)}</dd></div>
        {saldo.saldo !== null && pedido !== null && (
          <div><dt>Saldo depois do pedido</dt>
            <dd className={`num${saldo.saldo - pedido < 0 ? " planilha__negativo" : ""}`}>{brl(saldo.saldo - pedido)}</dd></div>
        )}
      </dl>}
      {avisos.length > 0 && (
        <div role="status">{avisos.map(a => <CaixaAviso nivel="atencao" key={a}>{a}</CaixaAviso>)}</div>
      )}
      <div className="painel__rodape form-inline">
        <button type="submit" className="btn btn--primario" disabled={ocupado || !sugDoTipo}>{ocupado ? "Registrando…" : rotuloRegistrar}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------- cartao da medicao

export type Versao = { id: number; versao: number; periodo_inicio: string; periodo_fim: string; valor_pedido_centavos: number;
  acumulado_anterior_centavos: number; motivo: string | null; criado_em: string; usuario: string | null;
  /** o conteudo da carta assinada da versao; null na obra sem o passo da planilha, onde a carta vai com a nota (#953);
   *  null tambem na versao recebida na resposta do orgao, que veio so' com a planilha (#954) */
  sha256?: string | null;
  /** o conteudo da planilha da versao */
  sha256_planilha?: string | null;
  /** #954: o que o sistema sabe da versao e quando (instante ISO) */
  fato?: "enviada" | "recebida" | "anexada"; fato_em?: string;
  /** a versao enviada que esta repete, no lugar de uma revisao registrada por engano: o orgao ja' a tem */
  volta_a?: number | null };

/** A versao que entrou depois da que a pessoa via, na recusa do servidor; null em outra recusa. */
export const versaoMaisNova = (e: unknown): number | null =>
  (e instanceof ApiErro && e.corpo?.codigo === "REVISAO_MAIS_NOVA" ? e.corpo.versao : null);

/** Registra a revisao, da Planilha e carta ou da Analise, e devolve a versao em que ela ficou. `vista`: a mais nova que a
 *  pessoa sabe que existe; com outra depois dela, o servidor recusa e diz de quem e' (`versaoMaisNova`).
 *  `oficio` nulo: a carta dela e' montada no sistema. */
export function registrarRevisao(envio: EnvioDeArquivo, medicaoId: number, vista: number, r: {
  motivo: string; inicio: string; fim: string; valor: string; oficio: File | null; planilha: File;
}, fim?: FimDoEnvio<{ versao: number }>): Promise<{ versao: number }> {
  const fd = new FormData();
  fd.append("motivo", r.motivo.trim());
  fd.append("periodo_inicio", r.inicio);
  fd.append("periodo_fim", r.fim);
  fd.append("valor", r.valor);
  if (r.oficio) fd.append("oficio", r.oficio);
  fd.append("planilha", r.planilha);
  fd.append("versao_vista", String(vista));
  return envio.enviar<{ versao: number }>(`/api/medicoes/${medicaoId}/planilhas`, fd, async () => {
    for (const v of (await api<DetalhePlanilha>(`/api/medicoes/${medicaoId}`)).planilhas) {
      if (v.versao > vista && mesmoTexto(r.motivo, v.motivo) && v.periodo_inicio === r.inicio && v.periodo_fim === r.fim
        && v.valor_pedido_centavos === centavosDoTexto(r.valor) && await mesmoArquivo(r.planilha, { sha256: v.sha256_planilha ?? null })
        && await mesmoArquivo(r.oficio, { sha256: v.sha256 ?? null })) return v;
    }
    return null;
  }, { formulario: true, ...fim });
}

const FATO: Record<NonNullable<Versao["fato"]>, string> = {
  enviada: "Enviada pelo sistema", recebida: "Recebida na resposta do e-mail", anexada: "Anexada à mão",
};

/** "Enviada pelo sistema em 03/12/2026" (o dia em Cuiaba); sem o fato (servidor antigo), nada. */
export function fatoDaVersao(v: Versao): string | null {
  if (v.volta_a) return `Volta à versão ${v.volta_a}${v.fato_em ? ` em ${fmtData(v.fato_em)}` : ""}`;
  if (!v.fato) return null;
  return v.fato_em ? `${FATO[v.fato]} em ${fmtData(v.fato_em)}` : FATO[v.fato];
}
type Peca = { id: number; tipo: string; nome: string; tamanho: number };
/** Um envio da planilha/carta: pelo sistema (`enviado_em` instante UTC) ou por fora (a data informada, sem hora). */
export type EnvioPlanilha = { planilha_id: number | null; versao: number; numero_oficio: string | null; enviado_em: string;
  usuario: string | null; origem?: "sistema" | "externo"; nao_entregue?: boolean; envio_id?: number | null };

/** O dia do envio em Cuiaba: o instante do sistema vira o dia local (21h em Cuiaba nao e' o dia seguinte). */
export function dataDoEnvio(e: EnvioPlanilha): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(e.enviado_em) ? fmtDataPura(e.enviado_em) : fmtData(e.enviado_em);
}

type SituacaoEnvio = {
  falha_entrega?: string | null;
  /** a devolucao diz que o endereco esta' errado; `false`: caixa cheia ou recusa que nao diz isso */
  falha_endereco?: boolean;
  /** a devolucao prova que o endereco existe (caixa cheia, mensagem grande para ela); fora dela e do errado, nao se sabe */
  endereco_existe?: boolean;
  disponivel: boolean; motivo: string | null;
  envios: EnvioPlanilha[];
  reserva: { id: number; tabela?: "medicao_planilha_envios" | "medicao_complemento_envios"; envio_reservado_em: string | null; reservado_por: string | null; ja_saiu?: string | null; saida?: Saida } | null;
  pecas: Peca[]; pecas_do_orgao: { tipo: string; rotulo: string; exigida: boolean; no_oficio: boolean; na_planilha?: boolean }[];
  /** #953: o sistema monta a carta; o que vai no oficio (fora o que e' a propria planilha impressa) se anexa em PDF */
  carta_montada?: boolean;
  /** #954: o orgao recebe pelo portal; o botao e' "Baixar pacote" no lugar de "Enviar ao órgão" */
  pacote?: boolean;
  /** #954: o que falta no pacote do portal (nao impede: a pessoa ve e baixa assim mesmo) */
  pendencias_pacote?: { codigo: string; mensagem: string }[];
  /** #954: o ultimo e-mail da medicao (a revisao e o complemento respondem nele) e os documentos novos depois do envio */
  conversa?: { assunto: string; enviado_em: string } | null;
  complemento?: { disponivel: boolean; documentos: string[] };
};
export type DetalhePlanilha = {
  id: number; contrato_id: number; numero: number; tipo: string; competencia: string; estado: string; planilha_enviada_em: string | null;
  planilha_envio_origem: string | null; planilhas: Versao[]; envio_planilha: SituacaoEnvio;
  planilha_siga: { data: string | null; numero: string | null } | null;
  /** issue #490: a leitura por grupo mais nova da planilha; `aviso` so' quando ela foi recusada */
  leitura_planilha?: { situacao: string; aviso: string | null } | null;
  /** issue #508: o medidor do pacote do envio (bytes) e o limite do e-mail */
  /** #1078: a carta do reajuste que foi por fora com a planilha/carta (`medicao_planilha_arquivos`, `reajuste_carta`) */
  carta_reajuste?: { id: number; nome: string; tamanho: number } | null;
  pacote_planilha?: { carta: number | null; planilha: number | null; pecas: number; total: number; limite: number } | null;
  dias_uteis_no_orgao?: number | null;
  /** so' no reajuste: o pedido da medicao dele, com que se confere a planilha de reajuste da revisao */
  pedido_da_principal_centavos?: number | null; tipo_da_principal?: string | null;
  /** #955 (P32): a carta e a planilha anexadas depois, no passo nao feito pelo sistema (so' documento) */
  anexos_fora?: AnexoFora[]; pode_anexar_fora?: boolean;
  /** #955 (P32): os passos (1, 2) que a medicao do espelho direto passou sem eles; a aba e o corpo leem daqui */
  passos_nao_feitos?: number[];
};
export type AnexoFora = { id: number; tipo: "carta" | "planilha"; nome: string; tamanho: number; criado_em: string; usuario: string | null };

/** Revisao registrada e ainda nao enviada: em `planilha_enviada`, a vigente acima da ultima enviada (pelo sistema ou
 *  por fora; sem envio listado, a 1a conta como enviada, como em planilha_envio._ultima_enviada). A versao recebida na
 *  resposta do orgao (#954) ja' esta' com ele, e a que repete a enviada (`volta_a`) tambem: contam como enviadas. */
export function revisaoPendente(d: DetalhePlanilha): boolean {
  if (d.estado !== "planilha_enviada" || d.planilhas.length === 0) return false;
  const vigente = Math.max(...d.planilhas.map(v => v.versao));
  const enviada = Math.max(1, ...d.envio_planilha.envios.map(e => e.versao),
    ...d.planilhas.filter(v => v.fato === "recebida" || v.volta_a).map(v => v.versao));
  return vigente > enviada;
}

