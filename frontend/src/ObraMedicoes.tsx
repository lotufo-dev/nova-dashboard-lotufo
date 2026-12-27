import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { api } from "./api";
import { Baixar, FalhaAoBaixar, useBaixar } from "./arquivosKit";
import { brl } from "./formato";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { notasDivergentes, resumoNotas, separarMedicoes, tituloMedicao } from "./medicao";
import type { Medicao } from "./Medicoes";
import { PassosBarra, Traco } from "./MedicoesPecas";
import { competenciaEmTrabalho, escala, PASSOS_MEDICAO, type Cabecalho, type LinhaAndamentoObra } from "./obraDados";
import { CabecaCartao, Carregando, Contador, Falha, LinhaVazia, Segmentos, Selo, Vazio } from "./pecasKit";
import type { Busca, Ir } from "./rota";
import { fmtDataPura, fmtMesAno, hojeLocal } from "./tempo";

// A aba Medicoes da pagina da obra (prototipo final-kit, 03/12/2026): a tabela das medicoes (Em andamento com o passo
// e o tempo; Anteriores, as 6 mais recentes e "Ver todas") e o Previsto x medido em grafico ou tabela. Os atos moram
// na pagina da medicao; aqui so' se le e se abre.

type Props = {
  c: Cabecalho; contratoId: number; podeEditar: boolean; medicoes: Medicao[] | null | undefined;
  andamento: LinhaAndamentoObra[] | null | undefined; busca: Busca; versao: number; aoMudar: () => void; ir: Ir;
  /** a competencia em que a obra esta' "não iniciada" (`Ficha.a_iniciar`): "Nova medição" abre nela, como o cartao ao lado */
  aIniciar?: string | null;
};

const RECENTES = 6;
const AGUARDA_PAGAMENTO = ["protocolada", "nf_emitida"];
type Frescor = { configurado: boolean; ultima_sincronizacao: string | null; ultimo_erro: string | null };
type CustoObra = { sem_cadastro?: boolean; linhas: { competencia: string; custo_centavos: number }[] };

/** Valor da tabela, em R$ sem o simbolo (o apoio do cartao diz a moeda): "182.905,30"; nulo vira o traco. */
export function numero(centavos: number | null | undefined): ReactNode {
  if (centavos === null || centavos === undefined) return <Traco />;
  const t = (centavos / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return t.startsWith("-") ? `−${t.slice(1)}` : t;
}

/** O custo lancado no RM de cada competencia vai na linha da primeira medicao de execucao dela, uma vez so'. */
function custoPorMedicao(itens: Medicao[], custo: CustoObra | null): Map<number, number> {
  const out = new Map<number, number>();
  if (!custo) return out;
  const porComp = new Map(custo.linhas.filter(l => l.custo_centavos !== 0).map(l => [l.competencia, l.custo_centavos]));
  const primeira = new Map<string, Medicao>();
  for (const m of itens) {
    if (m.tipo !== "execucao" || !porComp.has(m.competencia)) continue;
    const ja = primeira.get(m.competencia);
    if (!ja || m.numero < ja.numero) primeira.set(m.competencia, m);
  }
  for (const [comp, m] of primeira) out.set(m.id, porComp.get(comp) as number);
  return out;
}

/** Os selos da linha em andamento: o que pede olhar antes de abrir. */
function selosDaLinha(m: Medicao): [tom: "ruim" | "alerta", texto: string][] {
  const s: [tom: "ruim" | "alerta", texto: string][] = [];
  if (notasDivergentes(m).length) s.push(["ruim", "nota diverge do espelho"]);
  if (m.valor_atestado_centavos !== null && m.valor_protocolado_centavos !== null
    && m.valor_atestado_centavos < m.valor_protocolado_centavos && !m.diferenca_aceita) s.push(["alerta", "aprovado abaixo do solicitado"]);
  if (m.boletim_pendente) s.push(["alerta", "seguiu sem o boletim"]);
  return s;
}

function useLer<T>(url: string | null, versao: number): { dados: T | null | undefined; recarregar: () => void } {
  const [dados, setDados] = useState<T | null | undefined>(undefined);
  const [vez, setVez] = useState(0);
  useEffect(() => {
    if (!url) { setDados(null); return; }
    let vivo = true;
    api<T>(url).then(d => { if (vivo) setDados(d); }).catch(() => { if (vivo) setDados(null); });
    return () => { vivo = false; };
  }, [url, versao, vez]);
  return { dados, recarregar: () => { setDados(undefined); setVez(v => v + 1); } };
}

function TabelaMedicoes({ c, contratoId, podeEditar, medicoes, andamento, busca, versao, aoMudar, ir, aIniciar }: Props) {
  const frescor = useLer<Frescor>("/api/rm/status", versao).dados;
  const custoLido = useLer<CustoObra>(`/api/contratos/${contratoId}/custo`, versao).dados;
  const csv = useBaixar();
  const custo = custoLido && !custoLido.sem_cadastro && Array.isArray(custoLido.linhas) ? custoLido : null;
  const itens = medicoes ?? [];
  const { emAndamento, anteriores } = separarMedicoes(itens);
  const todas = busca.anteriores === "todas";
  const vis = todas ? anteriores : anteriores.slice(0, RECENTES);
  const custos = custoPorMedicao(itens, custo);
  const passoDe = new Map((andamento ?? []).map(l => [l.id, l]));
  const cols = ["Medição", "Passo", "Solicitado", "Aprovado", ...(custo ? ["Custo no RM"] : []), "Nota e recebimento"];
  const rmFalhou = !!(frescor?.configurado && frescor.ultimo_erro);
  const encerrada = c.status === "encerrado" || c.status === "rescindido";
  const acoes = (
    <>
      {podeEditar && !encerrada && !c.sem_fluxo_medicao && (
        <Link className="k-botao k-botao--contorno k-botao--pequeno" para={{ tela: "nova-medicao", obra: contratoId }}
          busca={aIniciar ? { competencia: aIniciar } : undefined} ir={ir}>
          <IconeKit nome="somar" className="k-icone--16" />Nova medição
        </Link>
      )}
      {itens.length > 0 && (
        <Baixar cara="botao" pequeno controle={csv} href={`/api/contratos/${contratoId}/medicoes.csv`} nome={`medicoes-contrato-${contratoId}.csv`}>
          Exportar CSV
        </Baixar>
      )}
    </>
  );
  const titulo = (
    <>Medições{c.percentual_lotufo_bp < 10000 && <> <Selo tom="neutro" pequeno>valor integral</Selo></>}
      {rmFalhou && <> <Selo tom="alerta" pequeno>Falha na sincronização com o RM{frescor?.ultima_sincronizacao ? ` · última em ${fmtDataPura(frescor.ultima_sincronizacao.slice(0, 10))}` : ""}</Selo></>}</>
  );
  const linha = (m: Medicao, grupo: "and" | "ant") => {
    const l = passoDe.get(m.id);
    const n = l?.passo.numero ?? null;
    const destino = { tela: "medicao" as const, obra: contratoId, id: m.id };
    const secao = grupo === "and" ? (AGUARDA_PAGAMENTO.includes(m.estado) ? "passo-6" : n ? `passo-${n}` : undefined) : undefined;
    const morta = m.estado === "cancelada" || m.estado === "desistida";
    let passo: ReactNode;
    if (grupo === "ant") {
      passo = m.encerrada_por_zero ? <Selo tom="neutro" pequeno>Encerrada sem valor</Selo>
        : m.estado === "recebida" ? <Selo tom="bom" pequeno>Recebida</Selo> : <Selo tom="neutro" pequeno>{m.estado === "cancelada" ? "Cancelada" : "Desistida"}</Selo>;
    } else if (AGUARDA_PAGAMENTO.includes(m.estado) || n === 6) {
      passo = <PassosBarra nome="Aguardando pagamento" passo={5} total={5} tudoFeito />;
    } else if (n) {
      passo = <PassosBarra nome={PASSOS_MEDICAO[n - 1]} passo={n - 1} total={5} />;
    } else if (m.estado === "prevista") {
      // #1081: a prevista nao tem linha no andamento (o fluxo dela ainda nao comecou); o traco parecia passo perdido
      passo = <Selo tom="neutro" pequeno>Prevista</Selo>;
    } else {
      passo = <Traco />;
    }
    const selos = grupo === "and" ? selosDaLinha(m) : [];
    const notas = resumoNotas(m);
    return (
      <tr key={m.id} className={`k-tabela__linha k-tabela__linha--clicavel${morta ? " k-tabela__linha--cancelada" : ""}`}>
        <th scope="row" className="ob-c-medicao">
          <Link className="k-tabela__titulo k-tabela__alvo" para={destino} secao={secao} ir={ir}>{tituloMedicao(m)}</Link>
          <span className="k-tabela__sub">{fmtMesAno(m.competencia)}</span>
        </th>
        <td className="ob-c-largo" data-rotulo="Passo">
          {selos.length ? (
            <span className="k-pilha k-pilha--2">{passo}
              <span className="k-pilha k-pilha--linha k-pilha--1">{selos.map(([tom, t]) => <Selo key={t} tom={tom} pequeno className="ob-selo--quebra">{t}</Selo>)}</span>
            </span>
          ) : <div>{passo}</div>}
        </td>
        <td className="k-tabela__num" data-rotulo="Solicitado (R$)">{numero(m.valor_protocolado_centavos)}</td>
        <td className="k-tabela__num" data-rotulo="Aprovado (R$)">{numero(m.valor_atestado_centavos)}</td>
        {custo && <td className="k-tabela__num k-texto-fraco" data-rotulo="Custo lançado no RM (R$)">{numero(custos.get(m.id))}</td>}
        <td className="ob-c-largo" data-rotulo="Nota e recebimento">
          {notas === "—" && !m.recebida_em ? <Traco /> : <>{notas === "—" ? "" : notas}
            {m.recebida_em && <span className="k-tabela__sub">{m.encerrada_por_zero ? "encerrada" : "recebida"} em {fmtDataPura(m.recebida_em.slice(0, 10))}</span>}</>}
        </td>
      </tr>
    );
  };
  const grupo = (nome: string, n: number) => (
    <tr className="k-tabela__grupo"><th colSpan={cols.length} scope="rowgroup"><span className="k-tabela__grupo-nome">{nome}</span> <Contador>{n}</Contador></th></tr>
  );
  let corpo: ReactNode;
  if (medicoes === undefined) corpo = <div className="k-cartao__corpo"><Carregando rotulo="Carregando as medições…" /></div>;
  else if (medicoes === null) corpo = <div className="k-cartao__corpo"><Falha variante="compacta" aoTentar={aoMudar}>Não foi possível ler as medições da obra.</Falha></div>;
  else if (!itens.length) {
    corpo = <div className="k-cartao__rolagem"><table className="k-tabela"><tbody><LinhaVazia colunas={cols.length}>Nenhuma medição.</LinhaVazia></tbody></table></div>;
  } else {
    corpo = (
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--blocos k-tabela--compacta ob-med">
          <caption className="k-so-leitor">Medições da obra</caption>
          <thead className="k-tabela__cabeca">
            <tr>{cols.map((t, i) => <th key={t} scope="col" className={i >= 2 && i < cols.length - 1 ? "k-tabela__num" : undefined}>{t}</th>)}</tr>
          </thead>
          {emAndamento.length > 0 && <tbody>{grupo("Em andamento", emAndamento.length)}{emAndamento.map(m => linha(m, "and"))}</tbody>}
          {anteriores.length > 0 && <tbody>{grupo("Anteriores", anteriores.length)}{vis.map(m => linha(m, "ant"))}</tbody>}
        </table>
      </div>
    );
  }
  return (
    <>
      <FalhaAoBaixar controle={csv} />
      <section className="k-cartao k-cartao--sem-recuo ob-ancora" id="medicoes" aria-labelledby="ob-t-med">
        <CabecaCartao id="ob-t-med" titulo={titulo} acoes={acoes}
          apoio="Valores em R$. A linha abre a medição no passo atual; o custo lançado no RM fica fora de qualquer total." />
        {corpo}
        {anteriores.length > RECENTES && (
          <div className="k-cartao__pe">
            <span className="k-texto k-texto--pequeno k-texto-fraco">{todas ? `Todas as ${anteriores.length} anteriores` : `As ${RECENTES} mais recentes de ${anteriores.length} anteriores`}</span>
            <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "ficha" }} busca={todas ? undefined : { anteriores: "todas" }} ir={ir}>
              {todas ? `Ver só as ${RECENTES} mais recentes` : `Ver todas (${anteriores.length})`}
            </Link>
          </div>
        )}
      </section>
    </>
  );
}

// ------------------------------------------------------------------------------------------------- previsto x medido

/** Um ponto de GET /api/contratos/{id}/curva (valor integral, centavos). */
export type PontoCurva = {
  competencia: string; previsto_centavos: number; medido_execucao_centavos: number; medido_reajuste_centavos: number;
  medido_projeto_centavos: number; pedido_execucao_centavos?: number | null; aprovado_execucao_centavos?: number | null;
  atestado_pendente: boolean; pendente_por_tipo?: Partial<Record<"execucao" | "reajuste" | "projeto", boolean>>;
};

/** O medido do mes no Previsto x medido: execucao e projeto, como o medido e o saldo da obra (#742, docs/adr/0012); o
 *  reajuste fica fora, em serie propria. #1081: so' a execucao zerava a curva da obra que so' mede projeto (Terminais
 *  BRT), com o cartao do alto dizendo o medido certo. */
export function medidoDoMes(p: Pick<PontoCurva, "medido_execucao_centavos" | "medido_projeto_centavos">): number {
  return (p.medido_execucao_centavos || 0) + (p.medido_projeto_centavos || 0);
}
type Curva = { curva: PontoCurva[] };
type VersaoCronograma = { numero: number; vigente: boolean };

const mi = (centavos: number) => (centavos / 1e8).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const f2 = (v: number) => v.toFixed(2);
const curto = (c: string) => fmtMesAno(c).replace("/20", "/");

/** O indice da guia Hoje: a competencia em trabalho, ou a ultima antes dela. */
export function indiceDeHoje(pontos: { competencia: string }[], hoje: string): number {
  const alvo = competenciaEmTrabalho(hoje);
  let i = -1;
  pontos.forEach((p, k) => { if (p.competencia <= alvo) i = k; });
  return i;
}

function Grafico({ pontos, versao, hoje }: { pontos: PontoCurva[]; versao: number | null; hoje: string }) {
  const n = pontos.length;
  const iHoje = indiceDeHoje(pontos, hoje);
  const temPrev = pontos.some(p => p.previsto_centavos > 0);
  const acum = (f: (p: PontoCurva) => number) => { let s = 0; return pontos.map(p => (s += f(p))); };
  const P = temPrev ? acum(p => p.previsto_centavos) : null;
  const M = acum(medidoDoMes).map((v, i) => (i <= iHoje ? v : null));
  const maior = Math.max(...(P ?? [0]), ...M.filter((v): v is number => v !== null), 1);
  const { passo, topo } = escala(maior);
  const xp = (i: number) => ((i + 0.5) / n) * 100;
  const yp = (v: number) => (v / topo) * 100;
  const marcas: number[] = [];
  for (let v = 0; v <= topo + 1; v += passo) marcas.push(v);
  const serie = (arr: (number | null)[], claro: boolean, id: string) => {
    const pts = arr.map((v, i) => (v === null ? null : [xp(i), 100 - yp(v)] as const)).filter((p): p is readonly [number, number] => p !== null);
    if (!pts.length) return null;
    const d = pts.map((p, i) => `${i ? "L" : "M"}${f2(p[0])} ${f2(p[1])}`).join(" ");
    return (
      <g key={id}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className={`k-grafico__area-topo${claro ? " k-grafico__area-topo--claro" : ""}`} />
            <stop offset="1" className={`k-grafico__area-base${claro ? " k-grafico__area-base--claro" : ""}`} />
          </linearGradient>
        </defs>
        <path className="k-grafico__area" fill={`url(#${id})`} d={`${d} L${f2(pts[pts.length - 1][0])} 100 L${f2(pts[0][0])} 100 Z`} />
        <path className={`k-grafico__linha${claro ? " k-grafico__linha--claro" : ""}`} d={d} />
      </g>
    );
  };
  const linhaDica = (rot: string, v: number | null, claro: boolean, total?: boolean) => (
    <p className={`k-grafico-dica__linha${total ? " k-grafico-dica__linha--total" : ""}`}>
      {!total && <span className={`k-grafico-dica__ponto${claro ? " k-grafico-dica__ponto--claro" : ""}`} />}
      {rot}<span className="k-grafico-dica__valor">{v === null ? "—" : brl(v)}</span>
    </p>
  );
  return (
    <div className="k-pilha k-pilha--3">
      <div className="k-grafico" style={{ "--k-n": n } as CSSProperties}>
        <div className="k-grafico__eixo-y" aria-hidden="true">
          {marcas.map(v => <span key={v} className="k-grafico__y" style={{ "--k-y": `${f2(yp(v))}%` } as CSSProperties}>{mi(v)}</span>)}
        </div>
        <div className="k-grafico__plano">
          {marcas.map(v => <span key={v} className={`k-grafico__grade${v === 0 ? " k-grafico__grade--base" : ""}`} style={{ "--k-y": `${f2(yp(v))}%` } as CSSProperties} />)}
          <svg className="k-grafico__svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {P && serie(P, true, "ob-g-prev")}
            {serie(M, false, "ob-g-med")}
          </svg>
          {iHoje >= 0 && (
            <span className={`k-grafico__hoje${iHoje > n * 0.85 ? " ob-hoje--fim" : ""}`} style={{ "--k-x": `${f2(xp(iHoje))}%` } as CSSProperties}>
              <span className="k-grafico__hoje-rotulo">Hoje</span>
            </span>
          )}
          <div className="k-grafico__alvos" aria-hidden="true">
            {pontos.map((p, i) => (
              <div key={p.competencia} className={`k-grafico__alvo${i > n * 0.6 ? " k-grafico__alvo--esquerda" : ""}`}>
                <span className="k-grafico__guia" />
                {P && <span className="k-grafico__marca k-grafico__marca--claro" style={{ "--k-y": `${f2(yp(P[i]))}%` } as CSSProperties} />}
                {M[i] !== null && <span className="k-grafico__marca" style={{ "--k-y": `${f2(yp(M[i] as number))}%` } as CSSProperties} />}
                <div className="k-grafico-dica">
                  <p className="k-grafico-dica__titulo">{fmtMesAno(p.competencia)}</p>
                  {P && linhaDica("Previsto no mês", p.previsto_centavos, true)}
                  {linhaDica("Medido no mês", i <= iHoje ? medidoDoMes(p) : null, false)}
                  {P && linhaDica("Previsto acumulado", P[i], true, true)}
                  {linhaDica("Medido acumulado", M[i], false, !P)}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="k-grafico__eixo-x" aria-hidden="true">
          {pontos.map((p, i) => {
            const ultimo = i === n - 1;
            const mostra = ultimo || (i % 3 === 0 && n - 1 - i >= 3);
            const cls = `k-grafico__x${i === iHoje ? " k-grafico__x--atual" : ""}${mostra && !ultimo && i % 6 === 3 ? " k-grafico__x--alterno" : ""}`;
            return <span key={p.competencia} className={cls}>{mostra ? curto(p.competencia) : ""}</span>;
          })}
        </div>
      </div>
      <ul className="k-legenda" aria-label="Séries">
        {P && <li className="k-legenda__item"><span className="k-legenda__ponto k-legenda__ponto--claro" aria-hidden="true" />Previsto (cronograma{versao ? `, versão ${versao}` : ""})</li>}
        <li className="k-legenda__item"><span className="k-legenda__ponto" aria-hidden="true" />Medido</li>
        <li className="k-legenda__item"><span className="k-legenda__ponto k-legenda__ponto--guia" aria-hidden="true" />Hoje</li>
      </ul>
      {!P && <p className="k-grafico__nota">Sem cronograma cadastrado: o previsto não aparece.</p>}
      <div className="k-so-leitor">
        <table>
          <caption>Previsto × medido acumulado por competência</caption>
          <thead><tr><th scope="col">Competência</th>{P && <th scope="col">Previsto acumulado</th>}<th scope="col">Medido acumulado</th></tr></thead>
          <tbody>{pontos.map((p, i) => (
            <tr key={p.competencia}><th scope="row">{fmtMesAno(p.competencia)}</th>{P && <td>{brl(P[i])}</td>}<td>{M[i] === null ? "—" : brl(M[i])}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

/** A situacao de uma competencia na Tabela: aprovado, provisorio (pedido sem boletim), sem medicao ou em aberto. */
export function situacaoDaCompetencia(p: PontoCurva, emTrabalho: string): { tom?: "alerta" | "info"; texto: string } | null {
  const pedido = p.pedido_execucao_centavos ?? null, aprovado = p.aprovado_execucao_centavos ?? null;
  const semExecucao = pedido === null && aprovado === null && !p.medido_execucao_centavos;
  // #1081: a competencia que so' mediu projeto tem medicao; provisoria enquanto o projeto nao foi atestado
  if (semExecucao && p.medido_projeto_centavos) {
    return p.pendente_por_tipo?.projeto ? { tom: "info", texto: "provisório" } : { texto: "Aprovado" };
  }
  if (semExecucao) {
    if (p.competencia === emTrabalho) return { tom: "alerta", texto: "em aberto" };
    return p.competencia < emTrabalho ? { texto: "sem medição" } : null;
  }
  if (aprovado === null || p.atestado_pendente) return { tom: "info", texto: "provisório" };
  return { texto: "Aprovado" };
}

function TabelaCurva({ pontos, todos, contratoId, hoje, ir }: { pontos: PontoCurva[]; todos: boolean; contratoId: number; hoje: string; ir: Ir }) {
  const emTrabalho = competenciaEmTrabalho(hoje);
  const ate = pontos.filter(p => p.competencia <= emTrabalho);
  const linhas = ate.slice().reverse();
  const vis = todos ? linhas : linhas.slice(0, 12);
  const soma = (f: (p: PontoCurva) => number | null | undefined) => ate.reduce((a, p) => a + (f(p) ?? 0), 0) || null;
  const temPrev = pontos.some(p => p.previsto_centavos > 0);
  const fora = <span className="k-texto-fraco ob-quebra">fora do cronograma</span>;
  return (
    <>
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--compacta k-tabela--coluna-presa ob-reaj">
          <caption className="k-so-leitor">Previsto e medido de cada competência</caption>
          <thead className="k-tabela__cabeca"><tr>
            <th scope="col">Competência</th><th scope="col" className="k-tabela__num">Previsto</th><th scope="col" className="k-tabela__num">Solicitado</th>
            <th scope="col" className="k-tabela__num">Aprovado</th><th scope="col" className="k-tabela__num">Reajuste</th>
            <th scope="col" className="k-tabela__num">Projeto</th><th scope="col">Situação</th>
          </tr></thead>
          <tbody>
            {vis.length === 0 && <LinhaVazia colunas={7}>Nenhuma competência até hoje.</LinhaVazia>}
            {vis.map(p => {
              const s = situacaoDaCompetencia(p, emTrabalho);
              return (
                <tr key={p.competencia} className="k-tabela__linha">
                  <th scope="row">{fmtMesAno(p.competencia)}</th>
                  <td className="k-tabela__num">{temPrev && !p.previsto_centavos ? fora : numero(p.previsto_centavos || null)}</td>
                  <td className="k-tabela__num">{numero(p.pedido_execucao_centavos ?? null)}</td>
                  <td className="k-tabela__num">{numero(p.aprovado_execucao_centavos ?? null)}</td>
                  <td className="k-tabela__num">{numero(p.medido_reajuste_centavos || null)}</td>
                  <td className="k-tabela__num">{numero(p.medido_projeto_centavos || null)}</td>
                  <td>{!s ? <Traco /> : s.tom ? <Selo tom={s.tom} pequeno>{s.texto}</Selo> : <span className={s.texto === "Aprovado" ? undefined : "k-texto-fraco"}>{s.texto}</span>}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="k-tabela__pe"><tr>
            <th scope="row">Total</th>
            <td className="k-tabela__num">{numero(soma(p => p.previsto_centavos))}</td>
            <td className="k-tabela__num">{numero(soma(p => p.pedido_execucao_centavos))}</td>
            <td className="k-tabela__num">{numero(soma(p => p.aprovado_execucao_centavos))}</td>
            <td className="k-tabela__num">{numero(soma(p => p.medido_reajuste_centavos))}</td>
            <td className="k-tabela__num">{numero(soma(p => p.medido_projeto_centavos))}</td>
            <td />
          </tr></tfoot>
        </table>
      </div>
      {linhas.length > 12 && (
        <div className="k-cartao__pe">
          <span className="k-texto k-texto--pequeno k-texto-fraco">{todos ? `Os ${linhas.length} meses` : `Os 12 meses mais recentes de ${linhas.length}`}</span>
          <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "ficha" }} busca={todos ? { vista: "tabela" } : { vista: "tabela", meses: "todos" }} secao="previsto" ir={ir}>
            {todos ? "Ver só os 12 mais recentes" : `Ver os ${linhas.length - 12} meses anteriores`}
          </Link>
        </div>
      )}
    </>
  );
}

function PrevistoMedido({ c, contratoId, busca, versao, ir }: Pick<Props, "c" | "contratoId" | "busca" | "versao" | "ir">) {
  const curva = useLer<Curva>(`/api/contratos/${contratoId}/curva`, versao);
  const versoes = useLer<VersaoCronograma[]>(`/api/contratos/${contratoId}/cronograma/versoes`, versao).dados;
  const vigente = (versoes ?? []).find(v => v.vigente)?.numero ?? null;
  const tabela = busca.vista === "tabela";
  const hoje = hojeLocal();
  const pontos = curva.dados?.curva ?? [];
  const apoio = `${tabela ? "Valores de cada competência, em R$" : "Acumulado por competência, em milhões de R$"} e no valor integral${vigente ? `; o previsto vem da versão ${vigente} do cronograma` : ""}.`;
  let corpo: ReactNode;
  if (curva.dados === undefined) corpo = <div className="k-cartao__corpo"><Carregando rotulo="Carregando o previsto × medido…" /></div>;
  else if (curva.dados === null) corpo = <div className="k-cartao__corpo"><Falha variante="compacta" aoTentar={curva.recarregar}>Não foi possível ler o previsto × medido.</Falha></div>;
  else if (!pontos.length) corpo = <div className="k-cartao__corpo"><Vazio>Sem cronograma e sem medição: nada a comparar.</Vazio></div>;
  else if (tabela) corpo = <TabelaCurva pontos={pontos} todos={busca.meses === "todos"} contratoId={contratoId} hoje={hoje} ir={ir} />;
  else corpo = <div className="k-cartao__corpo"><Grafico pontos={pontos} versao={vigente} hoje={hoje} /></div>;
  const vista = (v: "grafico" | "tabela") => {
    const { vista: _v, meses: _m, ...resto } = busca;
    ir({ tela: "obra", id: contratoId, aba: "ficha" }, { busca: v === "tabela" ? { ...resto, vista: "tabela" } : resto, secao: "previsto" });
  };
  return (
    <section className="k-cartao k-cartao--sem-recuo ob-ancora" id="previsto" aria-labelledby="ob-t-pm">
      <CabecaCartao id="ob-t-pm" apoio={apoio}
        titulo={<>Previsto × medido{c.percentual_lotufo_bp < 10000 && <> <Selo tom="neutro" pequeno>valor integral</Selo></>}</>}
        acoes={curva.dados ? <Segmentos rotulo="Vista" atual={tabela ? "tabela" : "grafico"} aoEscolher={vista}
          opcoes={[{ chave: "grafico", rotulo: "Gráfico" }, { chave: "tabela", rotulo: "Tabela" }]} /> : undefined} />
      {corpo}
    </section>
  );
}

export default function ObraMedicoes(props: Props) {
  return (
    <div className="k-pilha k-pilha--6">
      <TabelaMedicoes {...props} />
      <PrevistoMedido {...props} />
    </div>
  );
}
