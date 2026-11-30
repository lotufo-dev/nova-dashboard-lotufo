import { useEffect, useId, useRef, useState } from "react";
import { destinoDoAviso, type Aviso } from "./Alertas";
import { api, mensagemDeErro } from "./api";
import Falha from "./Falha";
import { brl, fmtDias } from "./formato";
import { GraficoArco, GraficoArea, GraficoBarras, milhoes, type SeriesVisiveis } from "./GraficosTa";
import { IconeSetaSeloTa, IconeTa } from "./iconesTa";
import { Link } from "./Link";
import { useRota, trocarBusca, type Ir, type Rota } from "./rota";
import { fmtDataPura, fmtMesExtenso } from "./tempo";
import { variacao } from "./valores";
import "./ta-inicio.css";

// A Início na identidade TA (docs/adr/0019), do protótipo aprovado (prototipos/inicio-tailadmin): seis blocos, todos da
// competência em trabalho, vindos de GET /api/inicio/painel. As regras de cada número moram em `backend/app/inicio.py`; a
// tela só desenha. Sem saudação, sem título visível e sem frase de apoio (`.claude/rules/texto-na-tela.md`).

type Referencia = { competencia: string; valor_centavos: number } | null;
type Tom = "critico" | "breve" | "neutro";
type GrupoVencimento = "reajuste" | "prazo" | "certidao" | "garantia";
export type VencimentoDoPainel = {
  tipo: string; grupo: GrupoVencimento; providencia: string; detalhe: string | null; contrato_id: number | null;
  obra: string | null; contratante: string | null; entidade_id: number | null; empresa: string | null;
  data: string; dias: number; situacao: Tom; destino: Aviso["destino"]; data_base_mes: string | null;
};
export type PainelInicio = {
  hoje: string;
  competencia: string;
  medido: { valor_centavos: number; anterior: Referencia };
  protocolado: { valor_centavos: number; anterior: (NonNullable<Referencia> & { ate: string }) | null };
  por_contratante: { contratante: string; chave: string | null; valor_centavos: number; participacao_por_mil: number | null }[];
  obras: { protocoladas: number; ativas: number; percentual_por_mil: number | null };
  etapas: { em_analise_centavos: number; boletim_centavos: number; protocolado_centavos: number };
  meses: { competencia: string; medido_centavos: number; protocolado_centavos: number }[];
  vencimentos: {
    itens: VencimentoDoPainel[]; total: number; na_tela: number;
    grupos: { id: GrupoVencimento; rotulo: string; quantidade: number }[];
    limites: { critico_ate_dias: number; breve_ate_dias: number };
  };
};

/** O mes da referencia por extenso; com o ano quando ele muda ("dezembro de 2025"). */
function mesDaReferencia(referencia: string, atual: string): string {
  const mes = fmtMesExtenso(referencia);
  return referencia.slice(0, 4) === atual.slice(0, 4) ? mes : `${mes} de ${referencia.slice(0, 4)}`;
}

const TOM_DO_SELO = { subiu: "bom", caiu: "ruim", estavel: "neutro" } as const;
const VERBO = { subiu: "subiu", caiu: "caiu", estavel: "estável" } as const;

/** O selo de variacao: seta e percentual (estavel e' neutro, sem seta). `complemento` fecha a frase lida ("na mesma altura"). */
function SeloDeVariacao({ atual, referencia, atualMes, complemento = "" }:
    { atual: number; referencia: Referencia; atualMes: string; complemento?: string }) {
  const v = referencia ? variacao(atual, referencia.valor_centavos) : null;
  if (!referencia || !v) return null;
  const mes = mesDaReferencia(referencia.competencia, atualMes);
  const frase = v.direcao === "estavel" ? `estável em relação a ${mes}${complemento}` : `${VERBO[v.direcao]} ${v.percentual} em relação a ${mes}${complemento}`;
  return (
    <span className={`ta-selo ta-selo--${TOM_DO_SELO[v.direcao]}${v.direcao === "estavel" ? "" : " ta-selo--seta"}`} role="img" aria-label={frase}>
      {v.direcao !== "estavel" && <IconeSetaSeloTa sobe={v.direcao === "subiu"} />}{v.percentual}
    </span>
  );
}

/** Um dos dois cartoes do alto: rotulo, valor (a porta para a pagina que o explica) e o selo de variacao. */
function CartaoDeValor({ rotulo, icone, valor, porta, selo }:
    { rotulo: string; icone: "medido" | "enviado"; valor: number; porta: { para: Rota; busca: Record<string, string> }; selo: React.ReactNode }) {
  const id = useId();
  return (
    <section className="ta-cartao" aria-labelledby={id}>
      <div className="ta-metrica__icone"><IconeTa nome={icone} /></div>
      <div className="ta-metrica__linha">
        <div>
          <span className="ta-metrica__rotulo" id={id}>{rotulo}</span>
          <p className="ta-metrica__valor">
            {valor > 0 ? <Link className="ta-porta" para={porta.para} busca={porta.busca}>{brl(valor)}</Link> : "—"}
          </p>
        </div>
        {valor > 0 && selo}
      </div>
    </section>
  );
}

/** Menu de botao ("⋯", "Filtrar"): `aria-haspopup="menu"`, Esc e clique fora fecham, e o foco volta ao botao. */
function Menu({ rotulo, icone, classe, texto, children }:
    { rotulo?: string; icone: "mais" | "filtrar"; classe: string; texto?: string; children: React.ReactNode }) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const fechar = () => { setAberto(false); botao.current?.focus(); };
  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    raiz.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);
  const teclar = (ev: React.KeyboardEvent) => {
    if (ev.key === "Escape" && aberto) { ev.stopPropagation(); fechar(); return; }
    if (!aberto || (ev.key !== "ArrowDown" && ev.key !== "ArrowUp")) return;
    const itens = [...(raiz.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const aqui = itens.indexOf(document.activeElement as HTMLElement);
    itens[(aqui + (ev.key === "ArrowDown" ? 1 : itens.length - 1)) % itens.length]?.focus();
    ev.preventDefault();
  };
  return (
    <div className="ta-menu" ref={raiz} onKeyDown={teclar}>
      <button type="button" ref={botao} className={classe} aria-haspopup="menu" aria-expanded={aberto} aria-label={rotulo}
        onClick={() => setAberto(a => !a)}>
        <IconeTa nome={icone} />{texto}
      </button>
      {aberto && <div className="ta-menu__lista" role="menu" onClick={fechar}>{children}</div>}
    </div>
  );
}

function CartaoDoMenu({ titulo, id, children, menu }: { titulo: string; id: string; children: React.ReactNode; menu: React.ReactNode }) {
  return (
    <section className="ta-cartao ta-cartao--grafico" aria-labelledby={id}>
      <div className="ta-cab"><h2 id={id}>{titulo}</h2>{menu}</div>
      {children}
    </section>
  );
}

const SERIES_DA_ABA: { id: "tudo" | "medido" | "protocolado"; rotulo: string }[] = [
  { id: "tudo", rotulo: "Tudo" }, { id: "medido", rotulo: "Medido" }, { id: "protocolado", rotulo: "Protocolado" },
];

function Linhas({ meses }: { meses: PainelInicio["meses"] }) {
  const [serie, setSerie] = useState<"tudo" | "medido" | "protocolado">("tudo");
  const visiveis: SeriesVisiveis = { medido: serie !== "protocolado", protocolado: serie !== "medido" };
  return (
    <section className="ta-cartao ta-cartao--grafico ta-largo" aria-labelledby="ta-t-linhas">
      <div className="ta-linha-cab">
        <div><h2 id="ta-t-linhas">Medido e protocolado</h2><p className="ta-sub">Últimas 12 competências, em milhões de reais</p></div>
        <div className="ta-linha-fim">
          <div className="ta-legenda" aria-hidden="true">
            <span><i className="ta-dica__ponto ta-dica__ponto--medido" />Medido</span>
            <span><i className="ta-dica__ponto ta-dica__ponto--protocolado" />Protocolado</span>
          </div>
          <div className="ta-abas" role="group" aria-label="Séries do gráfico">
            {SERIES_DA_ABA.map(a => (
              <button key={a.id} type="button" aria-pressed={serie === a.id} onClick={() => setSerie(a.id)}>{a.rotulo}</button>
            ))}
          </div>
        </div>
      </div>
      <GraficoArea visiveis={visiveis}
        meses={meses.map(m => ({ competencia: m.competencia, medidoCentavos: m.medido_centavos, protocoladoCentavos: m.protocolado_centavos }))} />
    </section>
  );
}

const TOM_DO_PRAZO = { critico: "ruim", breve: "alerta", neutro: "neutro" } as const;
const prazoEscrito = (dias: number) => dias < 0 ? "Vencido" : dias === 0 ? "Hoje" : fmtDias(dias);

/** O aviso que `destinoDoAviso` (a mesma regra da tela Avisos) precisa para dizer onde a linha abre. */
function destinoDaLinha(v: VencimentoDoPainel) {
  return destinoDoAviso({ tipo: v.tipo, nivel: "atencao", publico: [], contrato_id: v.contrato_id, obra: v.obra, dias: v.dias, valor_centavos: null,
    mensagem: "", destino: v.destino, entidade_id: v.entidade_id ?? undefined, data_base_mes: v.data_base_mes });
}

function Vencimentos({ dados, ir }: { dados: PainelInicio["vencimentos"]; ir: Ir }) {
  const { busca } = useRota();
  const escolhido = dados.grupos.find(g => g.id === busca.vencimento);
  const [aberta, setAberta] = useState(false);
  const doFiltro = escolhido ? dados.itens.filter(i => i.grupo === escolhido.id) : dados.itens;
  const cabem = doFiltro.length <= dados.na_tela;
  const linhas = aberta ? doFiltro : doFiltro.slice(0, dados.na_tela);
  const escolher = (id: string | null) => trocarBusca({ vencimento: id });
  return (
    <section className="ta-cartao ta-cartao--tabela ta-largo" aria-labelledby="ta-t-venc">
      <div className="ta-tabela-cab">
        <h2 id="ta-t-venc">Próximos vencimentos</h2>
        <div className="ta-botoes">
          <Menu icone="filtrar" classe="ta-btn-contorno ta-btn-contorno--icone" texto={escolhido ? `Filtrar: ${escolhido.rotulo}` : "Filtrar"}>
            <button type="button" role="menuitemradio" aria-checked={!escolhido} className="ta-menu__item" onClick={() => escolher(null)}>Todos</button>
            {dados.grupos.map(g => (
              <button key={g.id} type="button" role="menuitemradio" aria-checked={escolhido?.id === g.id} className="ta-menu__item"
                onClick={() => escolher(g.id)}>{g.rotulo}<span className="ta-menu__n">{g.quantidade}</span></button>
            ))}
          </Menu>
          {!cabem && (
            <button type="button" className="ta-btn-contorno" aria-expanded={aberta} onClick={() => setAberta(a => !a)}>
              {aberta ? "Ver menos" : `Ver todos (${doFiltro.length.toLocaleString("pt-BR")})`}
            </button>
          )}
        </div>
      </div>
      {linhas.length === 0 ? <p className="ta-vazio">Nenhum vencimento.</p> : (
        <table className="ta-venc">
          <thead><tr><th>Providência</th><th>Obra</th><th>Contratante</th><th>Vencimento</th><th>Prazo</th></tr></thead>
          <tbody>
            {linhas.map(v => {
              const destino = destinoDaLinha(v);
              const obra = v.obra ?? v.empresa ?? "—";
              return (
                <tr key={`${v.tipo}-${v.contrato_id}-${v.entidade_id}-${v.data}-${v.detalhe}`}>
                  <td className="ta-venc__oque-celula">
                    {destino ? <Link className="ta-venc__oque" para={destino.para} busca={destino.busca} secao={destino.secao} ir={ir}>{v.providencia}</Link>
                      : <span className="ta-venc__oque">{v.providencia}</span>}
                    {v.detalhe && <span className="ta-venc__detalhe">{v.detalhe}</span>}
                    <span className="ta-venc__detalhe ta-venc__so-celular">{[v.obra ?? v.empresa, v.contratante].filter(Boolean).join(" · ")}</span>
                  </td>
                  <td className="ta-venc__obra">{obra}</td>
                  <td className="ta-venc__orgao">{v.contratante ?? "—"}</td>
                  <td className="ta-venc__data">{fmtDataPura(v.data)}</td>
                  <td className="ta-venc__prazo"><span className={`ta-selo ta-selo--p ta-selo--${TOM_DO_PRAZO[v.situacao]}`}>{prazoEscrito(v.dias)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>)}
    </section>
  );
}

export default function Inicio({ ir }: { ir: Ir }) {
  const [p, setP] = useState<PainelInicio | null>(null);
  const [erro, setErro] = useState("");

  useEffect(() => {
    let vivo = true;
    api<PainelInicio>("/api/inicio/painel")
      .then(d => { if (vivo) setP(d); })
      .catch(e => { if (vivo) setErro(mensagemDeErro(e)); });
    return () => { vivo = false; };
  }, []);

  const titulo = <h1 className="sr-only">Início</h1>;
  if (!p) {
    return (
      <div className="ta-inicio ta-inicio--espera">
        {titulo}
        {erro ? <Falha>Não foi possível carregar o início: {erro}</Falha> : <p className="ta-carregando">Carregando…</p>}
      </div>
    );
  }

  const mes = fmtMesExtenso(p.competencia);
  const ordem = { para: { tela: "fechamento" } as Rota, busca: { mes: p.competencia } };
  const resumo = { para: { tela: "resumo-medicoes" } as Rota, busca: { mes: p.competencia } };
  const abrirNoResumo = <Link role="menuitem" className="ta-menu__item" para={resumo.para} busca={resumo.busca} ir={ir}>Abrir no Resumo das medições</Link>;
  const abrirNoFechamento = <Link role="menuitem" className="ta-menu__item" para={ordem.para} busca={ordem.busca} ir={ir}>Abrir no Fechamento</Link>;
  const mais = (itens: React.ReactNode) => <Menu icone="mais" classe="ta-mais" rotulo="Mais opções">{itens}</Menu>;
  const o = p.obras, e = p.etapas;

  return (
    <div className="ta-inicio">
      {titulo}
      <div className="ta-esq">
        <div className="ta-metricas">
          <CartaoDeValor rotulo={`Medido em ${mes}`} icone="medido" valor={p.medido.valor_centavos} porta={ordem}
            selo={<SeloDeVariacao atual={p.medido.valor_centavos} referencia={p.medido.anterior} atualMes={p.competencia} />} />
          <CartaoDeValor rotulo={`Protocolado de ${mes}`} icone="enviado" valor={p.protocolado.valor_centavos} porta={resumo}
            selo={<SeloDeVariacao atual={p.protocolado.valor_centavos} referencia={p.protocolado.anterior} atualMes={p.competencia} complemento=" na mesma altura" />} />
        </div>
        <CartaoDoMenu titulo="Medido por contratante" id="ta-t-barras" menu={mais(abrirNoFechamento)}>
          {p.por_contratante.length === 0 ? <p className="ta-vazio">Nenhum valor medido.</p>
            : <GraficoBarras titulo={`Medido por contratante em ${mes}`}
              barras={p.por_contratante.map(c => ({ rotulo: c.contratante, centavos: c.valor_centavos, porMil: c.participacao_por_mil }))} />}
        </CartaoDoMenu>
      </div>

      <section className="ta-alvo" aria-labelledby="ta-t-arco">
        <div className="ta-alvo__cima">
          <div className="ta-cab ta-cab--topo">
            <div><h2 id="ta-t-arco">Medições protocoladas</h2><p className="ta-sub">Obras ativas com a medição de {mes} protocolada</p></div>
            {mais(abrirNoResumo)}
          </div>
          {o.percentual_por_mil === null ? <p className="ta-vazio">Nenhuma obra ativa.</p> : (
            <div className="ta-arco">
              <GraficoArco porMil={o.percentual_por_mil} protocoladas={o.protocoladas} ativas={o.ativas} />
              <span className="ta-arco__selo">{o.protocoladas.toLocaleString("pt-BR")} de {o.ativas.toLocaleString("pt-BR")} obras</span>
            </div>)}
        </div>
        <dl className="ta-tres">
          <div><dt>Em análise</dt><dd>{milhoes(e.em_analise_centavos, { rs: true })}</dd></div>
          <span className="ta-tres__fio" />
          <div><dt>Aguardando nota</dt><dd>{milhoes(e.boletim_centavos, { rs: true })}</dd></div>
          <span className="ta-tres__fio" />
          <div><dt>Protocolado</dt><dd>{milhoes(e.protocolado_centavos, { rs: true })}</dd></div>
        </dl>
      </section>

      <Linhas meses={p.meses} />
      <Vencimentos dados={p.vencimentos} ir={ir} />
    </div>
  );
}
