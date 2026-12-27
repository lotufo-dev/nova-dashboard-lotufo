import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { api, ApiErro, mensagemDeErro } from "./api";
import { BarraDoEnvio, useEnvioDeArquivo } from "./arquivosKit";
import { CartaoPleito, NovoPleito, type Pleito, type SugestaoDias, type TipoPleito } from "./FluxoOficio";
import { brl } from "./formato";
import { IconeKit } from "./iconesKit";
import { MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import { Link } from "./Link";
import { Botao } from "./medicaoKit";
import { useMensagem, useReleitura, type Mensagem } from "./mensagemFlutuante";
import { desfechoDoPedido, linhaDoTempo, type InstrumentoPrazo } from "./obra";
import type { Cabecalho, Ficha } from "./obraDados";
import { PecaAndamento, textoDoPrazo, TOM_DO_NIVEL } from "./ObraPagina";
import {
  Aviso, CabecaCartao, Campo, Carregando, Escolha, Falha, Janela, Pares, Selo, Soltar, Trava, Vazio, type TomSelo,
} from "./pecasKit";
import { mesmoArquivo, mesmoOficio, mesmoTexto, usePedidoConferido } from "./pedidoConferido";
import Reajuste from "./Reajuste";
import type { Ir } from "./rota";
import { diaLocal, fmtDataPura } from "./tempo";

// A aba Prazos e reajuste da pagina da obra (prototipo final-kit, 03/12/2026; docs/adr/0027): o Prazo (as linhas do
// tempo da execucao e da vigencia, a folga, a paralisacao e o ritmo), os Pedidos e cartas (cada oficio com o
// desfecho, o envio feito fora do sistema e a resposta do orgao a' prorrogacao), o Encerramento, a Garantia e o
// Reajuste (o cartao de cada data-base, no kit, em Reajuste.tsx). A regra mora em `app/prazos.py` e `app/pleitos.py`;
// o fluxo do oficio em elaboracao (FluxoOficio) esta' no kit desde a #1082, com ilhas `.ta-legado` so' nas pecas de dentro.

type Instrumento = InstrumentoPrazo & { nova_execucao_fim: string | null; nova_vigencia_fim: string | null };
type Situacao = {
  execucao_fim: string | null; dias_execucao: number | null; vigencia_fim: string | null; dias_vigencia: number | null;
  nivel_execucao?: string; nivel_vigencia?: string;
  vigencia_automatica: boolean; folga: { exigida: number | null; real: number | null; quebrada: boolean };
  paralisacao: { desde: string; numero: string | null } | null;
  pedido?: { id: number; numero_oficio: string | null; enviado_em: string } | null;
  endosso: { instrumento: string | null; assinado_em: string | null; dias: number | null; entregue: boolean } | null;
  encerramento: { desde: string; marcos: Record<string, string>; conclusao_comunicada: boolean } | null;
  instrumentos: Instrumento[];
};
export type PedidoValor = { id: number; numero_oficio: string | null; enviado_em: string | null; valor_centavos: number;
  objeto: string | null; atendido_por: { numero: string | null; data_assinatura: string; rotulo: string } | null };
/** A resposta do orgao ao pedido de prorrogacao (`prazos.resposta_da_prorrogacao`); a anulada nao vem. */
export type RespostaProrrogacao = { id: number; resultado: "indeferido" | "deferido"; data: string; documento: string | null; texto: string | null };
/** O pleito como a API manda, com o envio feito fora do sistema e a resposta da prorrogacao (docs/adr/0027). */
export type PleitoObra = Pleito & {
  envio_externo_meio?: string | null; envio_externo_protocolo?: string | null; envio_externo_arquivo?: string | null;
  envio_externo_registrado_em?: string | null; envio_externo_sha256?: string | null; resposta_prorrogacao?: RespostaProrrogacao | null;
  /** carimbo UTC do banco: a data do envio antes dele (no dia local) pede a justificativa (issue #1082) */
  criado_em?: string | null;
};
/** Processo de aditivo no SIGA da obra que nenhuma carta registrada aqui cita no nº do protocolo (issue #1082). */
export type SigaSemCarta = { id: number; codigo: string | null; numero: string | null; nome: string; link: string | null };
/** Outra carta da obra enviada por fora (reequilíbrio, aditivo, termo aditivo, garantia; issue #1082, item 7). */
export type CartaExterna = { id: number; tipo: string; rotulo: string; numero_oficio: string | null; assunto: string | null;
  enviado_em: string; meio: string; protocolo: string | null; arquivo: string | null; sha256?: string | null };
export type DadosPrazos = { situacao: Situacao; historico: string; sugestao?: SugestaoDias | null; pleitos: PleitoObra[];
  pedidos_valor?: PedidoValor[]; siga_sem_carta?: SigaSemCarta[]; cartas_externas?: CartaExterna[] };

type Props = {
  c: Cabecalho; ficha: Ficha | null | undefined; contratoId: number; podeEditar: boolean; versao: number;
  aoMudar: () => void; secao?: string; hoje: string; ir: Ir;
};

const MARCOS: [string, string][] = [["conclusao", "Conclusão"], ["provisorio", "Recebimento provisório"],
  ["definitivo", "Recebimento definitivo"], ["baixa_garantia", "Baixa da garantia"]];
const ROTULO_MEIO: Record<string, string> = { email: "e-mail", protocolo: "protocolo no órgão", siga_sei: "SIGA/SEI" };
const data = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");
const dias = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "dia" : "dias"}`;

/** O desfecho de um oficio enviado, em selos: o instrumento que atendeu, a resposta do orgao, ou nada ainda. */
export function selosDoPleito(p: PleitoObra, instrumentos: InstrumentoPrazo[], pedidoEmCurso: number | null): [TomSelo, string][] {
  const s: [TomSelo, string][] = [];
  if (p.situacao !== "enviado") return [["info", p.situacao === "descartado" ? "descartado" : "em elaboração"]];
  if (p.envio_externo_meio) s.push(["neutro", `enviado fora do sistema · ${ROTULO_MEIO[p.envio_externo_meio] ?? p.envio_externo_meio}`]);
  if (p.tipo !== "prazo") return s;
  const inst = desfechoDoPedido(p.enviado_em, instrumentos);
  if (inst) {
    s.push(["bom", `atendido pelo ${inst.numero ?? (inst.forma === "apostilamento" ? "apostilamento" : "termo aditivo")}`]);
    return s;
  }
  const r = p.resposta_prorrogacao;
  if (r?.resultado === "indeferido") s.push(["ruim", `indeferido em ${data(r.data)}`]);
  else if (r?.resultado === "deferido") s.push(["alerta", `deferido em ${data(r.data)} · sem termo aditivo`]);
  else s.push([pedidoEmCurso === p.id ? "alerta" : "neutro", "sem instrumento ainda"]);
  return s;
}

/** O pedido de prazo aceita "Registrar resposta" enquanto e' o mais recente enviado e nenhum instrumento o atendeu. */
export function aceitaResposta(p: PleitoObra, instrumentos: InstrumentoPrazo[], maisRecente: number | null): boolean {
  return p.tipo === "prazo" && p.situacao === "enviado" && p.id === maisRecente && !desfechoDoPedido(p.enviado_em, instrumentos);
}

function LinhaDoTempo({ rotulo, inicio, fim, nivel, dias: d, hoje, parada }: {
  rotulo: string; inicio: string | null | undefined; fim: string | null; nivel?: string; dias: number | null; hoje: string; parada?: boolean;
}) {
  const tom = TOM_DO_NIVEL[nivel ?? ""];
  const cab = (
    <div className="k-pilha k-pilha--linha k-pilha--separada">
      <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">{rotulo} <span className="k-texto-fraco k-num">{data(inicio)} → {data(fim)}</span></h3>
      {fim && parada ? <Selo tom="neutro" pequeno>prazo suspenso</Selo> : fim && tom && d !== null ? <Selo tom={tom} pequeno>{textoDoPrazo(d)}</Selo> : null}
    </div>
  );
  if (!fim) return <div className="k-pilha k-pilha--2">{cab}<p className="k-texto k-texto--pequeno k-texto-fraco">Sem fim de {rotulo.toLowerCase()} no cadastro.</p></div>;
  const l = linhaDoTempo(inicio ?? null, fim, hoje);
  const marca = l.restantes < 0 ? `venceu há ${dias(-l.restantes)}` : l.restantes === 0 ? "vence hoje" : `faltam ${dias(l.restantes)}`;
  const pos = l.posicao ?? 100;
  return (
    <div className="k-pilha k-pilha--2">
      {cab}
      <div className={`k-progresso k-progresso--sem-rotulo ${tom ? `k-progresso--${tom}` : "k-progresso--prazo"}`} role="img" aria-label={`${rotulo}: ${marca}`}>
        <span className="k-progresso__cabeca"><strong>{marca}</strong></span>
        <span className="k-progresso__trilho">
          <span className="k-progresso__barra" style={{ "--k-progresso": `${pos.toFixed(1)}%` } as CSSProperties} />
          <span className="k-progresso__alvo" style={{ "--k-alvo": `${pos.toFixed(1)}%` } as CSSProperties} />
        </span>
      </div>
      <div className="k-pilha k-pilha--linha k-pilha--separada k-texto k-texto--pequeno k-texto-fraco k-num"><span>{data(inicio)}</span><span>{data(fim)}</span></div>
    </div>
  );
}

function CartaoPrazo({ c, ficha, contratoId, s, hoje, ir }: Pick<Props, "c" | "ficha" | "contratoId" | "hoje" | "ir"> & { s: Situacao }) {
  const parada = c.status === "suspenso" || !!s.paralisacao;
  const r = ficha?.ritmo;
  const pares = [
    { rotulo: "Execução até", valor: data(s.execucao_fim), num: true },
    { rotulo: "Vigência até", valor: <>{data(s.vigencia_fim)}{s.vigencia_automatica && <span className="k-apoio k-apoio--pequeno"> · prorrogada junto com a execução</span>}</>, num: true },
    { rotulo: "Folga entre execução e vigência", valor: s.folga.real === null ? null : (
      <span className="k-pilha k-pilha--linha k-pilha--2 k-num">{dias(s.folga.real)}{s.folga.quebrada && <Selo tom="ruim" pequeno>folga quebrada</Selo>}
        {s.folga.exigida !== null && <span className="k-apoio k-apoio--pequeno">exigida: {dias(s.folga.exigida)}</span>}</span>) },
    ...(s.paralisacao ? [{ rotulo: "Paralisação", valor: `desde ${data(s.paralisacao.desde)}${s.paralisacao.numero ? ` · ${s.paralisacao.numero}` : ""}` }] : []),
  ];
  return (
    <section className="k-cartao" id="prazo" aria-labelledby="ob-t-prazo">
      <CabecaCartao id="ob-t-prazo" titulo="Prazo"
        acoes={<Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "contrato" }} secao="instrumentos" ir={ir}>Ver instrumentos ›</Link>} />
      <div className="k-pilha k-pilha--6">
        <LinhaDoTempo rotulo="Execução" inicio={c.execucao_inicio} fim={c.execucao_sem_prazo ? null : s.execucao_fim} nivel={s.nivel_execucao}
          dias={s.dias_execucao} hoje={hoje} parada={parada} />
        <LinhaDoTempo rotulo="Vigência" inicio={c.vigencia_inicio} fim={s.vigencia_fim} nivel={s.nivel_vigencia} dias={s.dias_vigencia} hoje={hoje} />
        <Pares colunas={2} pares={pares} />
        {s.pedido && (
          <Aviso tom="alerta" linha>
            Pedido de prorrogação em curso:{" "}
            <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "prazos" }} secao={`oficio-${s.pedido.id}`} ir={ir}>
              {s.pedido.numero_oficio ?? "ofício sem número"}, enviado em {data(s.pedido.enviado_em)}
            </Link>
          </Aviso>
        )}
        {r && (r.ritmo_centavos !== null || r.necessario_centavos !== null) && (
          <div className="k-pilha k-pilha--3">
            <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Ritmo</h3>
            <Pares colunas={2} pares={[
              { rotulo: "Ritmo mensal", valor: r.ritmo_centavos === null ? null : brl(r.ritmo_centavos), num: true },
              { rotulo: "Necessário por mês", valor: r.necessario_centavos === null ? null : <>{brl(r.necessario_centavos)}
                {r.competencias_restantes !== null && <span className="k-apoio k-apoio--pequeno"> · {r.competencias_restantes} competências restantes</span>}</>, num: true },
              { rotulo: "Conclusão estimada", valor: r.conclusao === null ? null : (
                <span className="k-pilha k-pilha--linha k-pilha--2 k-num">{data(r.conclusao)}
                  {r.situacao === "atrasa" && r.dias_alem !== null && <Selo tom="ruim" pequeno>{dias(r.dias_alem)} além da execução</Selo>}
                  {r.situacao === "no_prazo" && <Selo tom="bom" pequeno>dentro do prazo</Selo>}</span>) },
              { rotulo: "Andamento", valor: <PecaAndamento leitura={r.leitura} comRotulo={false} /> },
            ]} />
          </div>
        )}
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------------------------------------- janelas

/** O fim de cada janela: a mensagem do que ficou registrado. `naTela`: a janela ainda esta' aberta. */
type AoGravar = (feito: Mensagem, naTela: boolean) => void;
/** As frases do botao: "Enviando…" sem arquivo nenhum faria pensar em e-mail, e destas janelas nenhum sai. */
const REGISTRANDO = { antes: "Registrando…", depois: "Registrando…" };

/** A recusa no fim do corpo da janela, junto dos botoes. O corpo rola e quem clicou pode estar no alto dele: ela vem a' vista. */
function FimDaJanela({ motivo }: { motivo: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (motivo) ref.current?.scrollIntoView?.({ block: "nearest" }); }, [motivo]);
  return motivo ? <div ref={ref}><Aviso tom="ruim" linha papel="alert">{motivo}</Aviso></div> : null;
}

/** Registrar envio externo (decisao 7, docs/adr/0027): a carta que saiu por fora do sistema. Nenhum e-mail sai. */
export function JanelaEnvioExterno({ p, hoje, aoFechar, aoGravar }: {
  p: PleitoObra; hoje: string; aoFechar: () => void; aoGravar: AoGravar;
}) {
  const [dia, setDia] = useState(hoje);
  const [meio, setMeio] = useState<string | null>(null);
  const [protocolo, setProtocolo] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const envio = useEnvioDeArquivo({ ...REGISTRANDO, oQue: `o envio externo do ofício${p.numero_oficio ? ` ${p.numero_oficio}` : ""}` });
  // a carta protocolada antes de existir na dashboard (issue #1082): a data real entra, com a justificativa
  const criado = p.criado_em ? diaLocal(p.criado_em) : null;
  const antes = !!dia && !!criado && dia < criado;
  const justificativaCurta = antes && justificativa.trim().length < MIN_JUSTIFICATIVA;
  const pronto = !!dia && dia <= hoje && !!meio && !justificativaCurta;
  async function gravar() {
    if (!pronto) return;
    const f = new FormData();
    f.append("data", dia); f.append("meio", meio as string);
    if (protocolo.trim()) f.append("protocolo", protocolo.trim());
    if (antes) f.append("justificativa", justificativa.trim());
    if (arquivo) f.append("arquivo", arquivo);
    const entrou = async () => {
      const x = await api<PleitoObra>(`/api/pleitos/${p.id}`);
      return x.situacao === "enviado" && x.enviado_em?.slice(0, 10) === dia && x.envio_externo_meio === meio
        && mesmoTexto(protocolo, x.envio_externo_protocolo) && mesmoTexto(antes ? justificativa : "", x.envio_justificativa)
        && await mesmoArquivo(arquivo, { sha256: x.envio_externo_sha256 ?? null }) ? x : null;
    };
    await envio.enviar(`/api/pleitos/${p.id}/envio-externo`, f, entrou, { formulario: true, feito: (_x, naTela) => aoGravar({
      titulo: "Envio externo registrado.",
      texto: `${p.numero_oficio ?? "Ofício sem número"}, em ${data(dia)} (${ROTULO_MEIO[meio as string]}). Nenhum e-mail saiu do sistema.` }, naTela),
    }).catch(() => {});       // o motivo esta' em envio.erro
  }
  return (
    <Janela titulo="Registrar envio externo" largura="media" formulario presa={envio.enviando} aoFechar={aoFechar}
      texto={`${p.rotulo}${p.numero_oficio ? ` · ${p.numero_oficio}` : ""}: a carta já foi enviada por fora do sistema. O pedido passa a enviado e nenhum e-mail sai.`}
      pe={<>
        <Botao onClick={aoFechar} disabled={envio.enviando}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={envio.enviando} gerundio={envio.texto} disabled={!pronto} onClick={() => void gravar()}>Registrar envio</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        <Trava fechada={envio.enviando}>
          <Campo rotulo="Data do envio" variante="data" erro={dia > hoje ? "A data do envio não pode ser futura." : undefined}>
            <input type="date" max={hoje} value={dia} onChange={ev => setDia(ev.target.value)} />
          </Campo>
          {antes && criado && (
            <Campo rotulo="Justificativa" variante="area"
              ajuda={`A data é anterior à criação do ofício na dashboard (${fmtDataPura(criado)}). Diga por quê, com ${MIN_JUSTIFICATIVA} caracteres ou mais.`}>
              <textarea name="justificativa" maxLength={500} value={justificativa}
                placeholder="Ex.: carta protocolada no SIGA antes de ser criada na dashboard…" onChange={ev => setJustificativa(ev.target.value)} />
            </Campo>
          )}
          <Escolha legenda="Meio" nome="meio-envio-externo" valor={meio} aoMudar={setMeio} arranjo="fileira"
            opcoes={[{ valor: "email", texto: "E-mail" }, { valor: "protocolo", texto: "Protocolo no órgão" }, { valor: "siga_sei", texto: "SIGA/SEI" }]} />
          <Campo rotulo="Nº do protocolo" opcional ajuda="O número que o órgão deu ao receber, se houver.">
            <input type="text" name="protocolo" autoComplete="off" spellCheck={false} maxLength={80} value={protocolo} onChange={ev => setProtocolo(ev.target.value)} />
          </Campo>
          {arquivo ? (
            <div className="k-anexo-arquivo">
              <span className="k-anexo-arquivo__icone"><IconeKit nome="arquivo" /></span>
              <span className="k-anexo-arquivo__texto"><span className="k-anexo-arquivo__nome">{arquivo.name}</span></span>
              <span className="k-anexo-arquivo__acoes"><button type="button" className="k-link" onClick={() => setArquivo(null)}>Remover</button></span>
            </div>
          ) : <Soltar rotulo="PDF da carta enviada (opcional)" variante="linha" texto="Solte aqui o PDF enviado ou clique para escolher (opcional)" aoEscolher={l => setArquivo(l[0] ?? null)} />}
        </Trava>
        <BarraDoEnvio envio={envio} depois="Arquivo enviado. Registrando…" />
        <FimDaJanela motivo={envio.erro} />
      </div>
    </Janela>
  );
}

const TIPOS_CARTA = [
  { valor: "reequilibrio", texto: "Pedido de reequilíbrio" }, { valor: "aditivo", texto: "Ofício de aditivo" },
  { valor: "termo_aditivo", texto: "Pedido de termo aditivo" }, { valor: "garantia", texto: "Reforço de garantia" },
  { valor: "outro", texto: "Outra carta" },
];

/** Registrar carta enviada (issue #1082, item 7): a carta que não é pedido de prazo nem conclusão e já saiu por fora.
 *  Só registra; nada é montado nem enviado. `registradas`: as que a lista já tem, para reconhecer a que acabou de entrar. */
export function JanelaCartaExterna({ contratoId, hoje, registradas = [], aoFechar, aoGravar }: {
  contratoId: number; hoje: string; registradas?: CartaExterna[]; aoFechar: () => void; aoGravar: AoGravar;
}) {
  const [tipo, setTipo] = useState<string | null>(null);
  const [dia, setDia] = useState(hoje);
  const [meio, setMeio] = useState<string | null>(null);
  const [oficio, setOficio] = useState("");
  const [assunto, setAssunto] = useState("");
  const [protocolo, setProtocolo] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const envio = useEnvioDeArquivo({ ...REGISTRANDO, oQue: "a carta enviada" });
  const pronto = !!tipo && !!dia && dia <= hoje && !!meio && (tipo !== "outro" || !!assunto.trim());
  async function gravar() {
    if (!pronto) return;
    const f = new FormData();
    f.append("tipo", tipo as string); f.append("data", dia); f.append("meio", meio as string);
    if (oficio.trim()) f.append("numero_oficio", oficio.trim());
    if (assunto.trim()) f.append("assunto", assunto.trim());
    if (protocolo.trim()) f.append("protocolo", protocolo.trim());
    if (arquivo) f.append("arquivo", arquivo);
    const entrou = async () => {
      const { cartas_externas = [] } = await api<DadosPrazos>(`/api/contratos/${contratoId}/prazos`);
      for (const x of cartas_externas) {
        if (!registradas.some(r => r.id === x.id) && x.tipo === tipo && x.enviado_em.slice(0, 10) === dia && x.meio === meio && mesmoOficio(oficio, x.numero_oficio)
          && mesmoTexto(assunto, x.assunto) && mesmoTexto(protocolo, x.protocolo) && await mesmoArquivo(arquivo, { sha256: x.sha256 ?? null })) return x;
      }
      return null;
    };
    await envio.enviar<CartaExterna & { oficio_repetido?: string[] }>(`/api/contratos/${contratoId}/cartas-externas`, f, entrou, { formulario: true, feito: (c, naTela) => {
      const carta = `${c.rotulo}${c.numero_oficio ? ` ${c.numero_oficio}` : ""}, enviada em ${data(c.enviado_em)}.`;
      aoGravar(c.oficio_repetido?.length
        ? { titulo: "Carta registrada, com nº de ofício repetido.", texto: `${carta} O nº também está em: ${c.oficio_repetido.join(", ")}.`, tom: "alerta", permanente: true }
        : { titulo: "Carta registrada.", texto: `${carta} Nenhum e-mail saiu do sistema.` }, naTela);
    } }).catch(() => {});       // o motivo esta' em envio.erro
  }
  return (
    <Janela titulo="Registrar carta enviada" largura="media" formulario presa={envio.enviando} aoFechar={aoFechar}
      texto="A carta já saiu por fora do sistema (protocolo no órgão, e-mail ou SIGA). Ela fica registrada em Pedidos e cartas; nenhum e-mail sai."
      pe={<>
        <Botao onClick={aoFechar} disabled={envio.enviando}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={envio.enviando} gerundio={envio.texto} disabled={!pronto} onClick={() => void gravar()}>Registrar carta</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        <Trava fechada={envio.enviando}>
          <Escolha legenda="O que é a carta" nome="tipo-carta-externa" valor={tipo} aoMudar={setTipo} arranjo="coluna" opcoes={TIPOS_CARTA} />
          {tipo === "outro" ? (
            <Campo rotulo="Assunto" ajuda="O que a carta pede ou comunica.">
              <input type="text" name="assunto" autoComplete="off" maxLength={200} value={assunto} onChange={ev => setAssunto(ev.target.value)} />
            </Campo>
          ) : (
            <Campo rotulo="Assunto" opcional>
              <input type="text" name="assunto" autoComplete="off" maxLength={200} value={assunto} onChange={ev => setAssunto(ev.target.value)} />
            </Campo>
          )}
          <Campo rotulo="Nº do ofício" opcional ajuda="Ex.: 438. O sistema completa a sigla e o ano.">
            <input type="text" name="numero_oficio" autoComplete="off" spellCheck={false} maxLength={40} value={oficio} onChange={ev => setOficio(ev.target.value)} />
          </Campo>
          <Campo rotulo="Data do envio" variante="data" erro={dia > hoje ? "A data do envio não pode ser futura." : undefined}>
            <input type="date" max={hoje} value={dia} onChange={ev => setDia(ev.target.value)} />
          </Campo>
          <Escolha legenda="Meio" nome="meio-carta-externa" valor={meio} aoMudar={setMeio} arranjo="fileira"
            opcoes={[{ valor: "email", texto: "E-mail" }, { valor: "protocolo", texto: "Protocolo no órgão" }, { valor: "siga_sei", texto: "SIGA/SEI" }]} />
          <Campo rotulo="Nº do protocolo" opcional ajuda="O número que o órgão deu, ou o código do processo no SIGA.">
            <input type="text" name="protocolo" autoComplete="off" spellCheck={false} maxLength={80} value={protocolo} onChange={ev => setProtocolo(ev.target.value)} />
          </Campo>
          {arquivo ? (
            <div className="k-anexo-arquivo">
              <span className="k-anexo-arquivo__icone"><IconeKit nome="arquivo" /></span>
              <span className="k-anexo-arquivo__texto"><span className="k-anexo-arquivo__nome">{arquivo.name}</span></span>
              <span className="k-anexo-arquivo__acoes"><button type="button" className="k-link" onClick={() => setArquivo(null)}>Remover</button></span>
            </div>
          ) : <Soltar rotulo="PDF da carta enviada (opcional)" variante="linha" texto="Solte aqui o PDF enviado ou clique para escolher (opcional)" aoEscolher={l => setArquivo(l[0] ?? null)} />}
        </Trava>
        <BarraDoEnvio envio={envio} depois="Arquivo enviado. Registrando…" />
        <FimDaJanela motivo={envio.erro} />
      </div>
    </Janela>
  );
}

/** Tirar da lista a carta registrada por engano: a linha fica no banco, com o motivo. */
export function JanelaRemoverCarta({ contratoId, carta, aoFechar, aoGravar }: {
  contratoId: number; carta: CartaExterna; aoFechar: () => void; aoGravar: AoGravar;
}) {
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState("");
  const [gravando, setGravando] = useState(false);
  const conferir = usePedidoConferido();
  const pronto = motivo.trim().length >= MIN_JUSTIFICATIVA;
  const qual = `${carta.rotulo}${carta.numero_oficio ? ` ${carta.numero_oficio}` : ""}`;
  async function gravar() {
    if (!pronto || gravando) return;
    const leva = JSON.stringify({ motivo: motivo.trim() });
    setGravando(true); setErro("");
    try {
      await conferir<unknown>(() => api(`/api/cartas-externas/${carta.id}/remover`, { method: "POST", body: leva })
        // o servidor confirma com 204, sem corpo, e `api` tropeca ao ler o JSON que nao veio; recusa e queda sao ApiErro
        .catch(e => { if (e instanceof ApiErro) throw e; }),
      async () => !(await api<DadosPrazos>(`/api/contratos/${contratoId}/prazos`)).cartas_externas?.some(c => c.id === carta.id), {
        leva, formulario: true, dizer: setErro,
        feito: (_r, naTela) => aoGravar({ titulo: "Carta removida da lista.", texto: qual }, naTela),
        recado: () => ({ naoDeu: "Não foi possível remover a carta registrada", se: "se a carta registrada saiu da lista", onde: qual }),
      });
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setGravando(false); }
  }
  return (
    <Janela titulo="Remover carta registrada" largura="media" formulario perigo presa={gravando} aoFechar={aoFechar}
      texto={`${carta.rotulo}${carta.numero_oficio ? ` · ${carta.numero_oficio}` : ""}, enviado em ${data(carta.enviado_em)}. O registro sai da lista e fica no histórico com o motivo.`}
      pe={<>
        <Botao onClick={aoFechar} disabled={gravando}>Cancelar</Botao>
        <Botao tom="perigo" ocupado={gravando} gerundio="Removendo…" disabled={!pronto} onClick={() => void gravar()}>Remover</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        <Trava fechada={gravando}>
          <Campo rotulo="Motivo" variante="area" ajuda={`${MIN_JUSTIFICATIVA} caracteres ou mais.`}>
            <textarea rows={3} maxLength={500} value={motivo} onChange={ev => setMotivo(ev.target.value)} />
          </Campo>
        </Trava>
        <FimDaJanela motivo={erro} />
      </div>
    </Janela>
  );
}

const EFEITO_DA_RESPOSTA: Record<string, string> = {
  indeferido: "O pedido se encerra sem prorrogação. O prazo de execução continua o do cadastro.",
  deferido: "O pedido continua esperando o termo aditivo, que entra pelo cadastro.",
  sem_efeito: "Anula a resposta registrada antes (lançada por engano). O pedido volta a esperar o órgão.",
};

/** Registrar resposta do orgao ao pedido de prorrogacao (docs/adr/0027). Corrigir e' registrar outra. */
export function JanelaRespostaProrrogacao({ p, hoje, aoFechar, aoGravar }: {
  p: PleitoObra; hoje: string; aoFechar: () => void; aoGravar: AoGravar;
}) {
  const [resultado, setResultado] = useState<string>("");
  const [dia, setDia] = useState(hoje);
  const [documento, setDocumento] = useState("");
  const [texto, setTexto] = useState("");
  const [erro, setErro] = useState("");
  const [gravando, setGravando] = useState(false);
  const conferir = usePedidoConferido();
  const ja = p.resposta_prorrogacao;
  const pronto = !!resultado && !!dia && dia <= hoje;
  async function gravar() {
    if (!pronto || gravando) return;
    const leva = JSON.stringify({ resultado, data: dia, documento: documento.trim() || null, texto: texto.trim() || null });
    const oficio = p.numero_oficio ?? "Ofício sem número";
    setGravando(true); setErro("");
    try {
      await conferir<unknown>(() => api(`/api/pleitos/${p.id}/resposta-prorrogacao`, { method: "POST", body: leva }), async () => {
        const r = (await api<PleitoObra>(`/api/pleitos/${p.id}`)).resposta_prorrogacao;
        if (resultado === "sem_efeito") return !r;              // a anulada nao vem
        return !!r && r.id !== ja?.id && r.resultado === resultado && r.data === dia && mesmoTexto(documento, r.documento) && mesmoTexto(texto, r.texto);
      }, {
        leva, formulario: true, dizer: setErro,
        feito: (_r, naTela) => aoGravar(resultado === "sem_efeito" ? { titulo: "Resposta do órgão anulada.", texto: oficio }
          : { titulo: "Resposta do órgão registrada.", texto: `${oficio}: ${resultado} em ${data(dia)}.` }, naTela),
        recado: () => ({ naoDeu: "Não foi possível registrar a resposta do órgão", se: "se a resposta do órgão foi registrada", onde: `Ofício ${p.numero_oficio ?? "sem número"}` }),
      });
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setGravando(false); }
  }
  return (
    <Janela titulo="Registrar resposta do órgão" largura="media" formulario presa={gravando} aoFechar={aoFechar}
      texto={`Pedido de prorrogação ${p.numero_oficio ?? "sem número"}, enviado em ${data(p.enviado_em)}.${ja ? ` Já registrada: ${ja.resultado} em ${data(ja.data)}; a nova resposta a corrige.` : ""}`}
      pe={<>
        <Botao onClick={aoFechar} disabled={gravando}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={gravando} gerundio="Registrando…" disabled={!pronto} onClick={() => void gravar()}>Registrar resposta</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        <Trava fechada={gravando}>
          <Campo rotulo="Resposta" variante="lista" ajuda={resultado ? EFEITO_DA_RESPOSTA[resultado] : undefined}>
            <select value={resultado} onChange={ev => setResultado(ev.target.value)}>
              <option value="">Escolha a resposta</option>
              <option value="indeferido">Indeferido</option>
              <option value="deferido">Deferido, aguardando o termo aditivo</option>
              {ja && <option value="sem_efeito">Sem efeito (anula a resposta registrada)</option>}
            </select>
          </Campo>
          <Campo rotulo="Data da resposta" variante="data" erro={dia > hoje ? "A data não pode ser futura." : undefined}>
            <input type="date" max={hoje} value={dia} onChange={ev => setDia(ev.target.value)} />
          </Campo>
          <Campo rotulo="Documento" opcional ajuda="Ofício ou despacho do órgão com a resposta.">
            <input type="text" maxLength={120} value={documento} onChange={ev => setDocumento(ev.target.value)} />
          </Campo>
          <Campo rotulo="Observação" variante="area" opcional>
            <textarea rows={3} maxLength={2000} value={texto} onChange={ev => setTexto(ev.target.value)} />
          </Campo>
        </Trava>
        <FimDaJanela motivo={erro} />
      </div>
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------------- pedidos e cartas

type Janela_ = { tipo: "fora" | "resposta"; p: PleitoObra } | { tipo: "carta" } | { tipo: "remover"; c: CartaExterna } | null;

function PedidosECartas({ dados, contratoId, podeEditar, hoje, recarregar, ir }: {
  dados: DadosPrazos; contratoId: number; podeEditar: boolean; hoje: string; recarregar: () => Promise<void>; ir: Ir;
}) {
  const [novo, setNovo] = useState<TipoPleito | null>(null);
  const [janela, setJanela] = useState<Janela_>(null);
  const avisar = useMensagem();
  const s = dados.situacao;
  const pedidosValor = dados.pedidos_valor ?? [];
  const noSiga = dados.siga_sem_carta ?? [];
  const cartas = dados.cartas_externas ?? [];
  const aberto = dados.pleitos.find(p => p.tipo === "prazo" && p.origem === "sistema" && p.situacao !== "enviado" && p.situacao !== "descartado");
  const enviadosPrazo = dados.pleitos.filter(p => p.tipo === "prazo" && p.situacao === "enviado")
    .sort((a, b) => (b.enviado_em ?? "").localeCompare(a.enviado_em ?? "") || b.id - a.id);
  const maisRecente = enviadosPrazo[0]?.id ?? null;
  const emLinha = (p: PleitoObra) => p.situacao === "enviado" || p.origem === "cadastro";
  // na mensagem flutuante: no alto do cartao, a confirmacao ficava fora da vista de quem estava no fim da lista
  const gravou: AoGravar = (feito, naTela) => { if (naTela) setJanela(null); avisar(feito); void recarregar(); };
  // issue #1082, item 7: a carta que nao e' pedido de prazo nem conclusao entra so' registrada
  const registrarCarta = podeEditar && !novo ? (
    <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setJanela({ tipo: "carta" })}>
      <IconeKit nome="somar" className="k-icone--16" />Registrar carta enviada</button>) : null;
  const prorrogacao = podeEditar && !s.encerramento && !novo ? (aberto
    ? <Link className="k-botao k-botao--contorno k-botao--pequeno" para={{ tela: "obra", id: contratoId, aba: "prazos" }} secao={`oficio-${aberto.id}`} ir={ir}>
        Continuar o pedido{aberto.numero_oficio ? ` ${aberto.numero_oficio}` : ""}</Link>
    : <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" id="pedir-prorrogacao" onClick={() => setNovo("prazo")}>
        <IconeKit nome="somar" className="k-icone--16" />Solicitar prorrogação</button>) : null;
  const botao = prorrogacao || registrarCarta ? <div className="k-botao-lista">{prorrogacao}{registrarCarta}</div> : undefined;
  const linhas = dados.pleitos.filter(emLinha);
  const emTrabalho = dados.pleitos.filter(p => !emLinha(p) && p.tipo !== "reajuste");
  return (
    <section className="k-cartao" id="pedidos" aria-labelledby="ob-t-ped">
      <CabecaCartao id="ob-t-ped" titulo="Pedidos e cartas" acoes={botao} />
      <div className="k-pilha k-pilha--4">
        {novo && (
          <section className="k-cartao" aria-labelledby="ob-t-novo">
            <CabecaCartao nivel={3} id="ob-t-novo" titulo={novo === "prazo" ? "Novo pedido de prorrogação" : "Nova comunicação de conclusão"} />
            <NovoPleito contratoId={contratoId} tipo={novo} sugestao={novo === "prazo" ? dados.sugestao : undefined}
              aoCriar={(_p, aberto) => { if (aberto) setNovo(null); void recarregar(); }} aoCancelar={() => setNovo(null)} />
          </section>
        )}
        {emTrabalho.map(p => (
          <div key={p.id} className="k-pilha k-pilha--2" id={`oficio-${p.id}`}>
            <CartaoPleito p={p} podeEditar={podeEditar} aoMudar={recarregar} />
            {podeEditar && p.situacao !== "descartado" && (
              <div className="k-botao-lista">
                <Botao pequeno onClick={() => setJanela({ tipo: "fora", p })}>Registrar envio externo</Botao>
              </div>
            )}
          </div>
        ))}
        {linhas.length + pedidosValor.length + noSiga.length + cartas.length === 0 && !emTrabalho.length && !novo && <Vazio>Nenhum pedido nem carta.</Vazio>}
        {linhas.length + pedidosValor.length + noSiga.length + cartas.length > 0 && (
          <ul className="k-lista">
            {linhas.map(p => {
              const selos = selosDoPleito(p, s.instrumentos, s.pedido?.id ?? null);
              const apoio = [p.enviado_em ? `enviado em ${data(p.enviado_em)}` : p.origem === "cadastro" ? "do cadastro" : null,
                p.envio_externo_protocolo ? `protocolo ${p.envio_externo_protocolo}` : null, p.dias ? `${dias(p.dias)} pedidos` : null].filter(Boolean).join(" · ");
              const r = p.resposta_prorrogacao;
              return (
                <li className="k-lista__item" key={p.id} id={`oficio-${p.id}`}>
                  <span className="k-lista__textos">
                    <span className="k-lista__titulo">{p.rotulo}{p.numero_oficio ? ` · ${p.numero_oficio}` : ""}</span>
                    {apoio && <span className="k-lista__apoio">{apoio}</span>}
                    {r && (r.documento || r.texto) && <span className="k-texto k-texto--pequeno">{[r.documento, r.texto].filter(Boolean).join(" · ")}</span>}
                    {p.envio_justificativa && <span className="k-texto k-texto--pequeno">Enviado com ressalva: {p.envio_justificativa}</span>}
                  </span>
                  <span className="k-lista__acao">
                    {selos.map(([tom, t]) => <Selo key={t} tom={tom} pequeno className="ob-selo--quebra">{t}</Selo>)}
                    {podeEditar && aceitaResposta(p, s.instrumentos, maisRecente) && (
                      <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setJanela({ tipo: "resposta", p })}>Registrar resposta</button>
                    )}
                  </span>
                </li>
              );
            })}
            {pedidosValor.map(p => (
              <li className="k-lista__item" key={`valor-${p.id}`} id={`pedido-valor-${p.id}`}>
                <span className="k-lista__textos">
                  <span className="k-lista__titulo">Pedido de valor{p.numero_oficio ? ` ${p.numero_oficio}` : ""} · <span className="k-num">{brl(p.valor_centavos)}</span></span>
                  <span className="k-lista__apoio">{[p.enviado_em ? `enviado em ${data(p.enviado_em)}` : null, p.objeto].filter(Boolean).join(" · ") || "do cadastro"}</span>
                </span>
                <span className="k-lista__acao">{p.atendido_por ? <Selo tom="bom" pequeno>atendido pelo {p.atendido_por.rotulo}</Selo> : <Selo tom="alerta" pequeno>sem resposta</Selo>}</span>
              </li>
            ))}
            {cartas.map(c => (
              <li className="k-lista__item" key={`carta-${c.id}`} id={`carta-${c.id}`}>
                <span className="k-lista__textos">
                  <span className="k-lista__titulo">{c.rotulo}{c.numero_oficio ? ` · ${c.numero_oficio}` : ""}</span>
                  <span className="k-lista__apoio">{[`enviado em ${data(c.enviado_em)}`, c.protocolo ? `protocolo ${c.protocolo}` : null, c.assunto].filter(Boolean).join(" · ")}</span>
                </span>
                <span className="k-lista__acao">
                  <Selo tom="neutro" pequeno>{`enviado fora do sistema · ${ROTULO_MEIO[c.meio] ?? c.meio}`}</Selo>
                  {podeEditar && <button type="button" className="k-botao k-botao--texto k-botao--pequeno" onClick={() => setJanela({ tipo: "remover", c })}>Remover</button>}
                </span>
              </li>
            ))}
            {noSiga.map(p => {
              const id = p.codigo ?? p.numero ?? "";
              return (
                <li className="k-lista__item" key={`siga-${p.id}`} id={`siga-${p.id}`}>
                  <span className="k-lista__textos">
                    <span className="k-lista__titulo">{p.nome}</span>
                    <span className="k-lista__apoio">
                      {p.link ? <a className="k-link" href={p.link} target="_blank" rel="noreferrer">{id}</a> : id}
                      {" · "}a carta ainda não está registrada aqui: registre-a (Solicitar prorrogação e Registrar envio externo, ou Registrar carta enviada) com este código no nº do protocolo
                    </span>
                  </span>
                  <span className="k-lista__acao"><Selo tom="alerta" pequeno>só no SIGA</Selo></span>
                </li>
              );
            })}
          </ul>
        )}
        {dados.historico && (
          <details className="ob-recolhe" open={novo === "prazo"}>
            <summary>Histórico do contrato (seção 1 da carta)</summary>
            <div className="k-pilha k-pilha--1">{dados.historico.split("\n\n").map((t, i) => <p key={i} className="k-texto">{t}</p>)}</div>
          </details>
        )}
      </div>
      {s.encerramento && podeEditar && !s.encerramento.conclusao_comunicada && !novo && !dados.pleitos.some(p => p.tipo === "conclusao" && p.situacao !== "descartado") && (
        <div className="k-cartao__pe">
          <span className="k-texto k-texto--pequeno k-texto-fraco">A comunicação de conclusão ainda não foi enviada.</span>
          <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setNovo("conclusao")}>Comunicar conclusão</button>
        </div>
      )}
      {janela?.tipo === "carta" && <JanelaCartaExterna contratoId={contratoId} hoje={hoje} registradas={cartas} aoFechar={() => setJanela(null)} aoGravar={gravou} />}
      {janela?.tipo === "remover" && <JanelaRemoverCarta contratoId={contratoId} carta={janela.c} aoFechar={() => setJanela(null)} aoGravar={gravou} />}
      {janela?.tipo === "fora" && <JanelaEnvioExterno p={janela.p} hoje={hoje} aoFechar={() => setJanela(null)} aoGravar={gravou} />}
      {janela?.tipo === "resposta" && <JanelaRespostaProrrogacao p={janela.p} hoje={hoje} aoFechar={() => setJanela(null)} aoGravar={gravou} />}
    </section>
  );
}

function Encerramento({ s }: { s: Situacao }) {
  const e = s.encerramento;
  if (!e) return null;
  return (
    <section className="k-cartao" id="fim" aria-labelledby="ob-t-fim">
      <CabecaCartao id="ob-t-fim" titulo="Encerramento" apoio={`Em encerramento desde ${data(e.desde)}.`} />
      <Pares colunas={2} pares={[
        ...MARCOS.map(([k, rotulo]) => ({ rotulo, valor: e.marcos[k] ? data(e.marcos[k]) : null, num: true })),
        { rotulo: "Comunicação de conclusão", valor: e.conclusao_comunicada ? "enviada" : "não enviada", largo: true },
      ]} />
    </section>
  );
}

function Garantia({ s, ir }: { s: Situacao; ir: Ir }) {
  const g = s.endosso;
  return (
    <section className="k-cartao" id="garantia" aria-labelledby="ob-t-gar">
      <CabecaCartao id="ob-t-gar" titulo="Garantia" />
      <div className="k-pilha k-pilha--3">
        {!g ? <Vazio>Nenhum instrumento pede endosso do seguro-garantia.</Vazio> : (
          <Pares colunas={2} pares={[
            { rotulo: "Último instrumento", valor: g.instrumento ?? "—" },
            { rotulo: "Assinado em", valor: g.assinado_em ? data(g.assinado_em) : null, num: true },
            { rotulo: "Endosso do seguro-garantia", valor: g.entregue ? <Selo tom="bom" pequeno>endosso registrado</Selo>
              : <Selo tom="alerta" pequeno>{g.dias !== null ? `endosso não registrado · há ${dias(g.dias)}` : "endosso não registrado"}</Selo> },
          ]} />
        )}
        <p className="k-texto k-texto--pequeno k-texto-fraco">Somente leitura: apólice e endosso são mantidos no cadastro.{" "}
          <Link className="k-link" para={{ tela: "documentos", pagina: "garantias" }} ir={ir}>Ver em Documentos › Garantias ›</Link></p>
      </div>
    </section>
  );
}

export default function ObraPrazos({ c, ficha, contratoId, podeEditar, versao, aoMudar, hoje, ir }: Props) {
  const [dados, setDados] = useState<DadosPrazos | null | undefined>(undefined);
  const naTela = useRef<number | null>(null);           // a obra cujos prazos ja' estao na tela
  const { falhou, deuCerto } = useReleitura("Não foi possível atualizar os prazos");
  const [vez, setVez] = useState(0);
  const esperam = useRef<(() => void)[]>([]);           // quem pediu a releitura e so' segue com ela na tela
  const recarregar = useCallback(() => new Promise<void>(pronto => { esperam.current.push(pronto); setVez(v => v + 1); aoMudar(); }), [aoMudar]);
  useEffect(() => {
    let vivo = true;
    api<DadosPrazos>(`/api/contratos/${contratoId}/prazos`)
      .then(d => { if (vivo) { naTela.current = contratoId; setDados(d); deuCerto(); } })
      .catch(e => { if (vivo && naTela.current === contratoId) falhou(e, () => setVez(v => v + 1)); else if (vivo) setDados(null); })
      .finally(() => { if (vivo) for (const pronto of esperam.current.splice(0)) pronto(); });
    return () => { vivo = false; };
  }, [contratoId, versao, vez, falhou, deuCerto]);
  if (dados === undefined) return <section className="k-cartao"><Carregando rotulo="Carregando os prazos…" linhas={4} /></section>;
  if (dados === null) return <section className="k-cartao"><Falha variante="corpo" titulo="Não foi possível ler os prazos" aoTentar={() => setVez(v => v + 1)}>Tente de novo em instantes.</Falha></section>;
  const s = dados.situacao;
  const indice: [string, ReactNode][] = [["prazo", "Prazo"], ["pedidos", "Pedidos e cartas"], ...(s.encerramento ? [["fim", "Encerramento"] as [string, ReactNode]] : []),
    ["garantia", "Garantia"], ["reajuste", "Reajuste"]];
  const encerrando = !!s.encerramento;
  return (
    <div className="k-pilha k-pilha--6">
      <nav className="k-botao-lista" aria-label="Nesta aba">
        {indice.map(([id, rotulo]) => (
          <Link key={id} className="k-botao k-botao--contorno k-botao--pequeno" para={{ tela: "obra", id: contratoId, aba: "prazos" }} secao={id} ir={ir}>{rotulo}</Link>
        ))}
      </nav>
      <CartaoPrazo c={c} ficha={ficha} contratoId={contratoId} s={s} hoje={hoje} ir={ir} />
      {encerrando && <Encerramento s={s} />}
      <PedidosECartas dados={dados} contratoId={contratoId} podeEditar={podeEditar} hoje={hoje} recarregar={recarregar} ir={ir} />
      <Garantia s={s} ir={ir} />
      <section id="reajuste" aria-label="Reajuste">
        <Reajuste contratoId={contratoId} podeEditar={podeEditar} />
      </section>
    </div>
  );
}
