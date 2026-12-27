import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { brl } from "./formato";
import {
  CAMPO_DA_METRICA, diferencaDoAprovado, escalaDoGrafico, limiteEmTexto, mesCurto, milhoes, nomeDaMedicao, nomeDoMes,
  nomeDoMesGrande, obraEmPartes, porcento, ROTULO_DA_METRICA, variacaoTexto,
  type DoContratante, type MedicaoCitada, type MedicaoDoMes, type MesDoAno, type Metrica, type Numeros, type RespostaFechamento, type Situacao, type Vista,
} from "./financeiroDados";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { AnuncioCarga, Aviso, Dica, DicaIcone, Esqueleto, NumeroQueConta, Segmentos, Seletor, Selo, Vazio, type TomSelo } from "./pecasKit";
import { buscaDaOrdem, CabecaOrdenavel, ordemDaBusca, ordenarPor, useDeslize, type Chave, type OrdemColuna } from "./ordenacao";
import { trocarBusca, useRota, type Ir } from "./rota";

// A aba Fechamento do Financeiro (docs/adr/0023), do prototipo aprovado: os cinco numeros do ano, os avisos de
// divergencia, o grafico do medido e do protocolado (.k-grafico, SVG proprio) e a tabela do ano em tres vistas (Mes a
// mes, Comparar com o ano anterior, Por contratante). Tudo vem de GET /api/fechamento (`app/fechamento.py`): a tela
// escolhe o ano e a vista e desenha; o acumulado "Ate' <mes>" e a competencia atual tambem vem prontos.

const traco = <span className="k-vazio-valor">—</span>;
const valorOu = (c: number | null | undefined) => (c ? brl(c) : traco);
const Num = ({ c }: { c: number | null | undefined }) => <td className="k-tabela__num">{valorOu(c)}</td>;

const SITUACAO: Record<Situacao, [string, TomSelo]> = {
  sem_valor: ["Encerrada sem valor", "neutro"],
  recebida: ["Recebida", "bom"], paga_em_parte: ["Paga em parte", "info"], aguarda_repasse: ["Aguardando repasse", "info"],
  em_aberto: ["Em aberto", "alerta"], sem_nota: ["Sem nota vinculada", "neutro"],
  aprovada_sem_protocolo: ["Aprovada, sem protocolo", "alerta"], em_analise: ["Em análise no órgão", "neutro"], no_passo: ["No passo", "neutro"],
  sem_atualizacao: ["Sem atualização do RM", "neutro"],
};

/** O texto do selo da medicao; o "No passo" diz qual ("No passo Espelhos"), e o "Sem atualização do RM" diz desde quando (a nota aberta mais antiga nessa). */
function textoDaSituacao(x: MedicaoDoMes, s: Situacao): string {
  if (s === "no_passo") return `${SITUACAO[s][0]} ${x.passo ?? ""}`.trim();
  if (s !== "sem_atualizacao") return SITUACAO[s][0];
  const desde = x.notas.map(n => n.sem_atualizacao_desde).filter((d): d is string => !!d).sort()[0];
  return desde ? `${SITUACAO[s][0]} desde ${desde.slice(8, 10)}/${desde.slice(5, 7)}` : SITUACAO[s][0];
}

/** A celula do Em aberto; abaixo, a parte que o RM deixou de informar, que fica fora dele (docs/adr/0023): assim
 *  protocolado - recebido fecha com o que a linha mostra. */
function EmAberto({ x, trava }: { x: Numeros | undefined; trava: boolean }) {
  const sem = trava ? 0 : (x?.sem_atualizacao_centavos ?? 0);
  return (
    <td className="k-tabela__num">
      {valorOu(trava ? null : x?.em_aberto_centavos)}
      {sem > 0 && <span className="k-tabela__sub">{brl(sem)} sem atualização do RM</span>}
    </td>
  );
}

export type PropsFechamento = {
  f: RespostaFechamento; ano: string; vista: Vista; metrica: Metrica; mes: string | null; ir: Ir; perfil: string;
  mudar: (m: { ano?: string; vista?: Vista; metrica?: Metrica; mes?: string | null }) => void;
  verEmAberto: (contratante: string | null) => void; csv: (desligado: boolean) => ReactNode; erroCsv: ReactNode;
};

export default function FinanceiroFechamento(p: PropsFechamento) {
  const { f, ano } = p;
  const meses = f.meses.filter(m => m.competencia.startsWith(`${ano}-`));
  const trava = !f.total_a_receber_liberado;
  const comLancamento = meses.filter(m => m.medido_centavos || m.protocolado_centavos).length;
  return (
    <>
      <NumerosDoAno f={f} ano={ano} vazio={meses.length === 0} trava={trava} verEmAberto={() => p.verEmAberto(null)} />
      {trava && <Aviso tom="alerta" papel="status">O Em aberto ainda não está liberado no cadastro: Recebido e Em aberto ficam sem valor.</Aviso>}
      <Divergencias f={f} ano={ano} ir={p.ir} perfil={p.perfil} />
      {comLancamento >= 2 && <Grafico f={f} ano={ano} meses={meses} />}
      {p.erroCsv}
      <TabelaDoAno {...p} meses={meses} trava={trava} />
    </>
  );
}

function NumerosDoAno({ f, ano, vazio, trava, verEmAberto }: { f: RespostaFechamento; ano: string; vazio: boolean; trava: boolean; verEmAberto: () => void }) {
  const t = f.por_ano[ano];
  // o total conta ate' o valor do ano novo (#1009); a chave segura o valor antigo enquanto o ano novo carrega
  const valor = (c: number | null | undefined, chave: string) => (
    <span className="k-numero__valor">{vazio || !c ? traco : <span className="k-moeda"><NumeroQueConta valor={c} formatar={brl} chave={`fechamento-${chave}`} /></span>}</span>
  );
  const dif = t && !vazio ? diferencaDoAprovado(t, f.diferenca_critica_por_mil) : null;
  const bruto = (sobre: string) => (
    <DicaIcone sobre={sobre} posicao="baixo" alinhar="inicio" texto="Pelo valor bruto da nota, no mês de competência da medição." />
  );
  const aberto = !trava && !vazio && t?.em_aberto_centavos ? t.em_aberto_centavos : 0;
  const semRm = !trava && !vazio ? (t?.sem_atualizacao_centavos ?? 0) : 0;
  return (
    <section className="k-cartao k-cartao--sem-recuo k-numeros k-numeros--5" aria-label={`Números de ${ano}`}>
      <div className="k-numeros__grade">
        <div className="k-numero"><span className="k-numero__rotulo">Medido</span>{valor(t?.medido_centavos, "medido")}</div>
        <div className="k-numero">
          <span className="k-numero__rotulo">Aprovado <DicaDaDiferenca limite={f.diferenca_critica_por_mil} alinhar="inicio" /></span>
          {valor(t?.aprovado_centavos, "aprovado")}
          {dif && (
            <span className={`k-numero__apoio k-numero__apoio--${dif.critica ? "ruim" : "alerta"}`}>
              {brl(dif.corte)} abaixo do solicitado ({dif.pct})
            </span>
          )}
        </div>
        <div className="k-numero"><span className="k-numero__rotulo">Protocolado {bruto("Protocolado")}</span>{valor(t?.protocolado_centavos, "protocolado")}</div>
        <div className="k-numero"><span className="k-numero__rotulo">Recebido {bruto("Recebido")}</span>{valor(trava ? null : t?.recebido_centavos, "recebido")}</div>
        <div className="k-numero">
          <span className="k-numero__rotulo">Em aberto</span>
          {valor(aberto, "aberto")}
          {aberto > 0 && (
            <button type="button" className="k-link k-link--icone k-numero__ver" onClick={verEmAberto}>
              Ver as notas <IconeKit nome="flecha-direita" className="k-icone--16" />
            </button>
          )}
          {semRm > 0 && <span className="k-numero__apoio">{brl(semRm)} sem atualização do RM, fora do em aberto</span>}
        </div>
      </div>
    </section>
  );
}

function DicaDaDiferenca({ limite, alinhar }: { limite: number; alinhar: "inicio" | "fim" }) {
  return (
    <DicaIcone sobre="as cores da diferença" posicao="baixo" alinhar={alinhar}
      texto={`A diferença em relação ao solicitado fica vermelha acima de ${limiteEmTexto(limite)} do valor solicitado (limite definido no servidor) e âmbar abaixo.`} />
  );
}

// ------------------------------------------------------------------------------------------------------------ avisos

function ListaDeMedicoes({ xs, ir, extra }: { xs: MedicaoCitada[]; ir: Ir; extra?: (x: MedicaoCitada) => string | null }) {
  return (
    <ul className="k-aviso__texto fin-aviso__lista">
      {xs.map(x => {
        const e = extra?.(x);
        return (
          <li key={x.medicao_id}>
            <Link para={{ tela: "medicao", obra: x.contrato_id, id: x.medicao_id }} ir={ir}>
              {obraEmPartes(x).nome} · {nomeDaMedicao({ numero: x.medicao_numero, tipo: x.tipo })}
            </Link>
            {e && <> <span>{e}</span></>}
          </li>
        );
      })}
    </ul>
  );
}

const MOSTRA_DIFERENCAS = 3;

function Divergencias({ f, ano, ir, perfil }: { f: RespostaFechamento; ano: string; ir: Ir; perfil: string }) {
  const [todas, setTodas] = useState(false);
  const doAno = <T extends { competencia: string }>(xs: T[] | undefined) => (xs ?? []).filter(x => x.competencia.startsWith(`${ano}-`));
  const c = f.cobertura[ano];
  const semNota = c && c.sem_nota_centavos > 0 ? c : null;
  const difs = doAno(f.notas_diferem);
  const mistos = doAno(f.pares_mistos);
  const um = (n: number, s: string, p: string) => (n === 1 ? s : p);
  const vis = todas ? difs : difs.slice(0, MOSTRA_DIFERENCAS);
  return (
    <>
      {semNota && (
        <div className="k-aviso k-aviso--alerta" role="status">
          <IconeKit nome="alerta" className="k-aviso__icone" />
          <p className="k-aviso__titulo">Cobertura do vínculo</p>
          <p className="k-aviso__texto">
            {semNota.medicoes_sem_nota} {um(semNota.medicoes_sem_nota, "medição", "medições")} de {ano} com nota emitida{" "}
            {um(semNota.medicoes_sem_nota, "está", "estão")} sem nota vinculada: {brl(semNota.sem_nota_centavos)}{" "}
            {um(semNota.medicoes_sem_nota, "fica", "ficam")} fora do protocolado e do recebido.
          </p>
          {semNota.medicoes && semNota.medicoes.length > 0 && <ListaDeMedicoes xs={semNota.medicoes} ir={ir} />}
          {perfil === "admin" && (
            <div className="k-aviso__acoes">
              <Link className="k-link" para={{ tela: "admin", aba: "conferencia" }} busca={{ grupo: "semnota" }} ir={ir}>Conferir</Link>
            </div>
          )}
        </div>
      )}
      {difs.length > 0 && (
        <div className="k-aviso k-aviso--alerta" role="status">
          <IconeKit nome="alerta" className="k-aviso__icone" />
          <p className="k-aviso__titulo">Nota diferente da participação da Lotufo</p>
          <p className="k-aviso__texto">
            Em {difs.length} {um(difs.length, "medição", "medições")} do consórcio, a nota da empresa difere da participação da Lotufo.
          </p>
          <ListaDeMedicoes xs={vis} ir={ir} extra={x => {
            const d = difs.find(y => y.medicao_id === x.medicao_id)?.diferenca_centavos ?? 0;
            return `nota ${brl(Math.abs(d))} ${d > 0 ? "acima" : "abaixo"} da participação da Lotufo`;
          }} />
          {!todas && difs.length > MOSTRA_DIFERENCAS && (
            <div className="k-aviso__acoes">
              <button className="k-link" type="button" onClick={() => setTodas(true)}>e mais {difs.length - MOSTRA_DIFERENCAS}</button>
            </div>
          )}
        </div>
      )}
      {mistos.length > 0 && (
        <div className="k-aviso k-aviso--alerta" role="status">
          <IconeKit nome="alerta" className="k-aviso__icone" />
          <p className="k-aviso__titulo">Par misto</p>
          <p className="k-aviso__texto">Execução e reajuste contados por notas diferentes em {mistos.length} {um(mistos.length, "medição", "medições")}.</p>
          <ListaDeMedicoes xs={mistos} ir={ir} />
        </div>
      )}
    </>
  );
}

// ----------------------------------------------------------------------------------------------------------- grafico

const comY = (pct: string) => ({ "--k-y": pct }) as CSSProperties;

/** O medido e o protocolado de cada competencia do ano, em milhoes de reais: a .k-grafico do kit, com o SVG 0..100
 *  esticado. O mes da competencia atual vai tracejado (ainda aberto). O dado vai tambem numa tabela so' para o leitor. */
function Grafico({ f, ano, meses }: { f: RespostaFechamento; ano: string; meses: MesDoAno[] }) {
  const maior = Math.max(...meses.map(m => Math.max(m.medido_centavos, m.protocolado_centavos)), 1);
  const { passo, topo } = escalaDoGrafico(maior);
  const n = (m: MesDoAno) => Number(m.competencia.slice(5, 7));
  const X = (m: number) => (((m - 0.5) / 12) * 100).toFixed(3);
  const Y = (v: number) => (100 - (v / topo) * 100).toFixed(3);
  const yp = (v: number) => `${((v / topo) * 100).toFixed(2)}%`;
  const ultimo = meses[meses.length - 1];
  const andando = ultimo.competencia === f.competencia_atual;
  const serie = (k: "medido_centavos" | "protocolado_centavos") => meses.map(m => ({ m: n(m), v: m[k] }));
  const linha = (sr: { m: number; v: number }[]) => sr.map((q, i) => `${i ? "L" : "M"}${X(q.m)},${Y(q.v)}`).join(" ");
  const area = (sr: { m: number; v: number }[]) =>
    `M${X(sr[0].m)},100 L${sr.map(q => `${X(q.m)},${Y(q.v)}`).join(" L")} L${X(sr[sr.length - 1].m)},100 Z`;
  const tracos = (sr: { m: number; v: number }[], claro: boolean) => {
    const cls = `k-grafico__linha${claro ? " k-grafico__linha--claro" : ""}`;
    return andando && sr.length > 1
      ? <><path className={cls} d={linha(sr.slice(0, -1))} /><path className={`${cls} k-grafico__linha--andamento`} d={linha(sr.slice(-2))} /></>
      : <path className={cls} d={linha(sr)} />;
  };
  const med = serie("medido_centavos"), pro = serie("protocolado_centavos");
  const marcas: number[] = [];
  for (let v = 0; v <= topo; v += passo) marcas.push(v);
  const atualNoAno = f.competencia_atual.startsWith(`${ano}-`) ? Number(f.competencia_atual.slice(5, 7)) : 0;
  return (
    <section className="k-cartao" aria-labelledby="fin-t-graf">
      <div className="k-cartao__cabeca">
        <div className="k-cartao__titulos">
          <h2 className="k-titulo-cartao" id="fin-t-graf">Medido e protocolado</h2>
          <p className="k-apoio">por competência de {ano}, em milhões de reais</p>
        </div>
        <div className="k-cartao__acoes">
          <ul className="k-legenda" aria-label="Séries">
            <li className="k-legenda__item"><span className="k-legenda__ponto" aria-hidden="true" />Medido</li>
            <li className="k-legenda__item"><span className="k-legenda__ponto k-legenda__ponto--claro" aria-hidden="true" />Protocolado</li>
          </ul>
        </div>
      </div>
      <div className="k-grafico">
        <div className="k-grafico__eixo-y" aria-hidden="true">
          {marcas.map(v => <span key={v} className="k-grafico__y" style={comY(yp(v))}>{(v / 1e8).toLocaleString("pt-BR")}</span>)}
        </div>
        <div className="k-grafico__plano">
          {marcas.map(v => <span key={v} className={`k-grafico__grade${v ? "" : " k-grafico__grade--base"}`} style={comY(yp(v))} />)}
          <div className="k-grafico__alvos" aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => {
              const mm = meses.find(z => n(z) === i + 1);
              if (!mm) return <div key={i} className="k-grafico__alvo" />;
              return (
                <div key={i} className={`k-grafico__alvo${i + 1 >= 7 ? " k-grafico__alvo--esquerda" : ""}`}>
                  <span className="k-grafico__guia" />
                  <span className="k-grafico__marca" style={comY(yp(mm.medido_centavos))} />
                  <span className="k-grafico__marca k-grafico__marca--claro" style={comY(yp(mm.protocolado_centavos))} />
                  <div className="k-grafico-dica">
                    <p className="k-grafico-dica__titulo">{mesCurto(mm.competencia)}/{ano}{andando && mm === ultimo ? " (competência atual)" : ""}</p>
                    <p className="k-grafico-dica__linha"><span className="k-grafico-dica__ponto" />Medido<span className="k-grafico-dica__valor">{milhoes(mm.medido_centavos)}</span></p>
                    <p className="k-grafico-dica__linha"><span className="k-grafico-dica__ponto k-grafico-dica__ponto--claro" />Protocolado<span className="k-grafico-dica__valor">{milhoes(mm.protocolado_centavos)}</span></p>
                  </div>
                </div>
              );
            })}
          </div>
          <svg className="k-grafico__svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <defs>
              <linearGradient id="fin-g0" x1="0" y1="0" x2="0" y2="1"><stop offset="0" className="k-grafico__area-topo" /><stop offset="1" className="k-grafico__area-base" /></linearGradient>
              <linearGradient id="fin-g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" className="k-grafico__area-topo k-grafico__area-topo--claro" /><stop offset="1" className="k-grafico__area-base k-grafico__area-base--claro" /></linearGradient>
            </defs>
            <path className="k-grafico__area" fill="url(#fin-g0)" d={area(med)} />
            <path className="k-grafico__area" fill="url(#fin-g1)" d={area(pro)} />
            {tracos(med, false)}
            {tracos(pro, true)}
          </svg>
        </div>
        <div className="k-grafico__eixo-x" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => (
            <span key={i} className={`k-grafico__x${i % 2 ? " k-grafico__x--alterno" : ""}${atualNoAno === i + 1 ? " k-grafico__x--atual" : ""}`}>
              {mesCurto(`${ano}-${String(i + 1).padStart(2, "0")}`)}
            </span>
          ))}
        </div>
      </div>
      <div className="k-so-leitor">
        <table>
          <caption>Medido e protocolado de {ano}</caption>
          <tbody>
            <tr><th>Mês</th><th>Medido</th><th>Protocolado</th></tr>
            {meses.map(m => <tr key={m.competencia}><td>{mesCurto(m.competencia)}</td><td>{milhoes(m.medido_centavos)}</td><td>{milhoes(m.protocolado_centavos)}</td></tr>)}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ----------------------------------------------------------------------------------------------------------- tabela

function TabelaDoAno(p: PropsFechamento & { meses: MesDoAno[]; trava: boolean }) {
  const { f, ano, meses, trava } = p;
  const anterior = String(Number(ano) - 1);
  const temAnterior = f.anos.includes(anterior);
  const vista: Vista = p.vista === "comparar" && !temAnterior ? "mes" : p.vista;
  const vazio = meses.length === 0;
  const metricas = (Object.keys(ROTULO_DA_METRICA) as Metrica[]).filter(m => !(trava && m === "receb"));
  const metrica = metricas.includes(p.metrica) ? p.metrica : "medido";
  const mesesAnteriores = f.meses.filter(m => m.competencia.startsWith(`${anterior}-`));
  let corpo: ReactNode;
  if (vazio && vista === "comparar" && mesesAnteriores.length === 0) {
    corpo = <Vazio>Nenhum lançamento em {anterior} nem em {ano}.</Vazio>;
  } else if (vazio) {
    corpo = (
      <Vazio acoes={temAnterior && mesesAnteriores.length > 0
        ? <button type="button" className="k-link" onClick={() => p.mudar({ ano: anterior, mes: null })}>Ver {anterior}</button> : undefined}>
        Nenhum lançamento em {ano}.
      </Vazio>
    );
  } else if (vista === "comparar") {
    corpo = <TabelaComparar f={f} ano={ano} anterior={anterior} meses={meses} mesesAnteriores={mesesAnteriores} metrica={metrica} />;
  } else if (vista === "contratantes") {
    corpo = <TabelaContratantes f={f} ano={ano} trava={trava} verEmAberto={p.verEmAberto} />;
  } else {
    corpo = <TabelaMeses f={f} ano={ano} meses={meses} trava={trava} mes={p.mes} ir={p.ir} aoFecharMes={() => p.mudar({ mes: null })} />;
  }
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="fin-t-ano">
      <h2 id="fin-t-ano" className="k-so-leitor">Tabela de {ano}</h2>
      <header className="k-cartao__cabeca">
        <Segmentos rotulo="Vista da tabela" atual={vista} aoEscolher={v => p.mudar({ vista: v, mes: null })} opcoes={[
          { chave: "mes", rotulo: "Mês a mês" },
          // sem o ano anterior, a vista fica no lugar, desligada, com a dica do motivo
          { chave: "comparar", desligado: !temAnterior, rotulo: temAnterior ? `Comparar com ${anterior}`
            : <Dica texto={`Sem dados de ${anterior} no sistema`} posicao="baixo"><span>{`Comparar com ${anterior}`}</span></Dica> },
          { chave: "contratantes", rotulo: "Por contratante" },
        ]} />
        <div className="k-cartao__acoes">
          {vista === "comparar" && (
            <Seletor rotulo="Métrica" prefixo="Métrica:" valor={metrica}
              opcoes={metricas.map(m => ({ valor: m, texto: ROTULO_DA_METRICA[m] }))} aoMudar={m => p.mudar({ metrica: m as Metrica })} />
          )}
          {p.csv(vazio)}
        </div>
      </header>
      {corpo}
    </section>
  );
}

/** A diferenca do aprovado contra o solicitado: um selo pequeno (vermelho acima do limite, ambar abaixo) com a dica da
 *  porcentagem. */
function SeloDaDiferenca({ x, limite }: { x: Numeros; limite: number }) {
  const d = diferencaDoAprovado(x, limite);
  if (!d) return null;
  return (
    <span className="k-tabela__sub">
      <Dica alinhar="fim" texto={`Diferença de ${d.pct} do solicitado: ${d.critica ? "acima" : "abaixo"} do limite de ${limiteEmTexto(limite)}`}>
        <span className={`k-selo k-selo--pequeno ${d.critica ? "k-selo--ruim" : "k-selo--alerta"}`} tabIndex={0}>−{brl(d.corte)}</span>
      </Dica>
    </span>
  );
}

function Aprovado({ x, limite }: { x: Numeros & { acima_do_pedido_centavos?: number }; limite: number }) {
  return (
    <td className="k-tabela__num">
      {valorOu(x.aprovado_centavos)}
      <SeloDaDiferenca x={x} limite={limite} />
      {x.acima_do_pedido_centavos ? <span className="k-tabela__sub"><Selo tom="alerta" pequeno>{brl(x.acima_do_pedido_centavos)} acima do solicitado</Selo></span> : null}
    </td>
  );
}

/** A linha do mes que veio no endereco e ainda nao tem lancamento. */
function MesSemLancamento({ comp, atual }: { comp: string; atual: boolean }) {
  return (
    <tbody id={`fin-mes-${comp}`} className="fin-mes-corpo">
      <tr className="k-tabela__linha">
        <th scope="row" className="k-tabela__principal">
          <span className="k-tabela__titulo">{nomeDoMesGrande(comp)}{atual && <> <span className="k-texto-fraco">(competência atual)</span></>}</span>
          <span className="k-tabela__sub">Nenhum lançamento</span>
        </th>
        <Num c={null} /><Num c={null} /><Num c={null} /><Num c={null} /><Num c={null} />
      </tr>
    </tbody>
  );
}

function TabelaMeses({ f, ano, meses, trava, mes, ir, aoFecharMes }: {
  f: RespostaFechamento; ano: string; meses: MesDoAno[]; trava: boolean; mes: string | null; ir: Ir; aoFecharMes: () => void;
}) {
  // o mes do endereco (?mes=) nasce aberto, com todas as obras abertas
  const [abertos, setAbertos] = useState<Record<string, boolean>>(() => (mes ? { [mes]: true } : {}));
  const [obras, setObras] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!mes) return;
    setAbertos(a => ({ ...a, [mes]: true }));
    const el = document.getElementById(`fin-mes-${mes}`);
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start" });
  }, [mes]);
  const limite = f.diferenca_critica_por_mil;
  const obraAberta = (k: string, contrato: number) => obras[`${k}:${contrato}`] ?? mes === k;
  const rec = (c: number | null) => (trava ? null : c);
  const total = f.por_ano[ano];
  // o mes do endereco sem lancamento (o comeco da competencia atual) aparece com tracos, para quem veio da Inicio pelo
  // numero dele nao cair no total do ano; o mes que ainda nao chegou fica fora
  const semLancamento = mes && mes <= f.competencia_atual && !meses.some(m => m.competencia === mes) ? mes : null;
  const linhas: (MesDoAno | string)[] = semLancamento
    ? [...meses.filter(m => m.competencia < semLancamento), semLancamento, ...meses.filter(m => m.competencia > semLancamento)] : meses;
  return (
    <div className="k-cartao__rolagem">
      <table className="k-tabela k-tabela--coluna-presa fin-tabela-ano">
        <thead className="k-tabela__cabeca">
          <tr>
            <th scope="col">Competência</th>
            <th scope="col" className="k-tabela__num">Medido</th>
            <th scope="col" className="k-tabela__num">Aprovado <DicaDaDiferenca limite={limite} alinhar="fim" /></th>
            <th scope="col" className="k-tabela__num">Protocolado</th>
            <th scope="col" className="k-tabela__num">Recebido</th>
            <th scope="col" className="k-tabela__num">Em aberto</th>
          </tr>
        </thead>
        {linhas.map(m => {
          if (typeof m === "string") return <MesSemLancamento key={m} comp={m} atual={m === f.competencia_atual} />;
          const k = m.competencia;
          const ab = !!abertos[k];
          const nome = nomeDoMes(k);
          const todasAbertas = ab && m.obras.every(o => obraAberta(k, o.contrato_id));
          const fecharOuAbrir = () => {
            if (ab && mes === k) aoFecharMes();
            setAbertos(a => ({ ...a, [k]: !ab }));
          };
          const soSemProtocolo = () => {
            setAbertos(a => ({ ...a, [k]: true }));
            setObras(o => ({ ...o, ...Object.fromEntries(m.obras.map(x => [`${k}:${x.contrato_id}`, x.sem_protocolo > 0])) }));
            setTimeout(() => {
              const el = document.getElementById(`fin-mes-${k}`);
              if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start" });
            }, 0);
          };
          return (
            <tbody key={k} id={`fin-mes-${k}`} className="fin-mes-corpo">
              <tr className="k-tabela__linha">
                <th scope="row" className="k-tabela__principal">
                  <span className="k-tabela__com-seta">
                    <button className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-tabela__abrir" type="button" aria-expanded={ab}
                      aria-label={`${ab ? "Fechar" : "Abrir"} ${nome}`} onClick={fecharOuAbrir}>
                      <IconeKit nome="direita" className="k-icone--16 k-tabela__seta" />
                    </button>
                    <span>
                      <span className="k-tabela__titulo">
                        {nomeDoMesGrande(k)}{k === f.competencia_atual && <> <span className="k-texto-fraco">(competência atual)</span></>}
                      </span>
                      {(m.sem_protocolo > 0 || (ab && m.obras.length > 1)) && (
                        <span className="k-tabela__sub">
                          <span className="k-pilha k-pilha--linha k-pilha--2">
                            {m.sem_protocolo > 0 && (
                              <button type="button" onClick={soSemProtocolo}
                                className={`k-selo k-selo--pequeno k-selo--botao ${m.aprovadas_sem_protocolo ? "k-selo--alerta k-selo--glifo" : "k-selo--neutro"}`}
                                aria-label={`Abrir ${nome} somente com as ${m.sem_protocolo} ${m.sem_protocolo === 1 ? "medição" : "medições"} sem protocolo`}>
                                {m.aprovadas_sem_protocolo > 0 && <IconeKit nome="selo-alerta" />}{m.sem_protocolo} sem protocolo
                              </button>
                            )}
                            {ab && m.obras.length > 1 && (
                              <button className="k-link" type="button"
                                onClick={() => setObras(o => ({ ...o, ...Object.fromEntries(m.obras.map(x => [`${k}:${x.contrato_id}`, !todasAbertas])) }))}>
                                {todasAbertas ? "Fechar as obras" : "Abrir todas as obras"}
                              </button>
                            )}
                          </span>
                        </span>
                      )}
                    </span>
                  </span>
                </th>
                <Num c={m.medido_centavos} /><Aprovado x={m} limite={limite} /><Num c={m.protocolado_centavos} />
                <Num c={rec(m.recebido_centavos)} /><EmAberto x={m} trava={trava} />
              </tr>
              {ab && m.obras.map(o => {
                const oab = obraAberta(k, o.contrato_id);
                const partes = obraEmPartes(o);
                return [
                  <tr key={`o${o.contrato_id}`} className="k-tabela__linha k-tabela__linha--sub fin-obra">
                    <th scope="row" className="k-tabela__principal">
                      <span className="k-tabela__com-seta">
                        <button className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-tabela__abrir" type="button" aria-expanded={oab}
                          aria-label={`${oab ? "Fechar" : "Abrir"} as medições de ${partes.nome}`}
                          onClick={() => setObras(x => ({ ...x, [`${k}:${o.contrato_id}`]: !oab }))}>
                          <IconeKit nome="direita" className="k-icone--16 k-tabela__seta" />
                        </button>
                        <span className="k-texto">{partes.numero && <span className="k-tabela__numero">{partes.numero} ·</span>} {partes.nome}</span>
                      </span>
                    </th>
                    <Num c={o.medido_centavos} /><Aprovado x={o} limite={limite} /><Num c={o.protocolado_centavos} />
                    <Num c={rec(o.recebido_centavos)} /><EmAberto x={o} trava={trava} />
                  </tr>,
                  ...(oab ? o.medicoes.map(x => {
                    const s = x.situacao ? SITUACAO[x.situacao] : null;
                    const notas = x.notas.map(nt => nt.numero).join(", ");
                    return (
                      <tr key={`m${x.medicao_id}`} className="k-tabela__linha k-tabela__linha--sub fin-med">
                        <th scope="row" className="k-tabela__principal">
                          <Link className="k-tabela__titulo" para={{ tela: "medicao", obra: x.contrato_id, id: x.medicao_id }} ir={ir}>
                            {nomeDaMedicao(x).replace(/^./, c => c.toUpperCase())}
                          </Link>
                          {(notas || s) && (
                            <span className="k-tabela__sub">
                              <span className="k-pilha k-pilha--linha k-pilha--2">
                                {notas && <span>Nota {notas}</span>}
                                {s && x.situacao && <Selo tom={s[1]} pequeno>{textoDaSituacao(x, x.situacao)}</Selo>}
                              </span>
                            </span>
                          )}
                        </th>
                        <Num c={x.medido_centavos} /><Aprovado x={x} limite={limite} /><Num c={x.protocolado_centavos} />
                        <Num c={rec(x.recebido_centavos)} /><EmAberto x={x} trava={trava} />
                      </tr>
                    );
                  }) : []),
                ];
              })}
            </tbody>
          );
        })}
        <tfoot className="k-tabela__pe">
          <tr>
            <th scope="row">Total de {ano}</th>
            <Num c={total?.medido_centavos} /><td className="k-tabela__num">{valorOu(total?.aprovado_centavos)}</td>
            <Num c={total?.protocolado_centavos} /><Num c={rec(total?.recebido_centavos ?? null)} /><EmAberto x={total} trava={trava} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** A variacao (.k-variacao): a seta com a porcentagem, verde quando sobe e vermelha quando cai. */
function Variacao({ a, b }: { a: number; b: number }) {
  const sobe = b >= a;
  return (
    <span className="k-variacao k-variacao--pequena">
      <span className={`k-selo k-selo--pequeno ${sobe ? "k-selo--bom" : "k-selo--ruim"} k-selo--glifo k-variacao__selo`}>
        <IconeKit nome={sobe ? "sobe" : "desce"} /><span className="k-so-leitor">{sobe ? "subiu " : "caiu "}</span>{variacaoTexto(a, b)}
      </span>
    </span>
  );
}

function TabelaComparar({ f, ano, anterior, meses, mesesAnteriores, metrica }: {
  f: RespostaFechamento; ano: string; anterior: string; meses: MesDoAno[]; mesesAnteriores: MesDoAno[]; metrica: Metrica;
}) {
  const campo = CAMPO_DA_METRICA[metrica];
  const val = (xs: MesDoAno[], m: number) => (xs.find(y => Number(y.competencia.slice(5, 7)) === m)?.[campo] as number | null | undefined) ?? 0;
  // o ano da competencia atual acumula ate' o ultimo mes encerrado ("Ate' <mes>", do servidor); a competencia atual fica
  // na tabela, "parcial", sem variacao
  const anoAberto = f.competencia_atual.startsWith(`${ano}-`);
  const atual = anoAberto ? Number(f.competencia_atual.slice(5, 7)) : 13;
  const ate = f.acumulado.ate_mes;
  const acum = (a: string) => ((f.acumulado[a] as Numeros | undefined)?.[campo] as number | null | undefined) ?? 0;
  const linhas: ReactNode[] = [];
  for (let m = 1; m <= 12; m++) {
    const a = val(mesesAnteriores, m), b = val(meses, m);
    if (!a && !b) continue;
    linhas.push(
      <tr key={m} className="k-tabela__linha">
        <th scope="row" className="k-tabela__principal">
          {nomeDoMesGrande(`${ano}-${String(m).padStart(2, "0")}`)}{anoAberto && m === atual && <> <span className="k-texto-fraco">parcial</span></>}
        </th>
        <Num c={a} /><Num c={b} />
        <td className="k-tabela__num">{m < atual && a && b ? <Variacao a={a} b={b} /> : traco}</td>
      </tr>,
    );
  }
  // a linha "Ano" e' o total que o servidor ja' somou (`por_ano`), nao uma soma refeita aqui
  const doAno = (a: string) => ((f.por_ano[a] as Numeros | undefined)?.[campo] as number | null | undefined) ?? 0;
  const sa = acum(anterior), sb = acum(ano);
  return (
    <div className="k-cartao__rolagem">
      <table className="k-tabela k-tabela--coluna-presa fin-tabela-ano">
        <thead className="k-tabela__cabeca">
          <tr>
            <th scope="col">Competência</th><th scope="col" className="k-tabela__num">{anterior}</th>
            <th scope="col" className="k-tabela__num">{ano}</th><th scope="col" className="k-tabela__num">Variação</th>
          </tr>
        </thead>
        <tbody>{linhas}</tbody>
        <tfoot className="k-tabela__pe">
          {anoAberto && ate && (
            <tr>
              <th scope="row">Até {nomeDoMes(`${ano}-${ate}`)}</th><Num c={sa} /><Num c={sb} />
              <td className="k-tabela__num">{sa && sb ? <Variacao a={sa} b={sb} /> : null}</td>
            </tr>
          )}
          <tr><th scope="row">Ano</th><Num c={doAno(anterior)} /><Num c={doAno(ano)} /><td /></tr>
        </tfoot>
      </table>
    </div>
  );
}

const CHAVES_CONTRATANTE_TRAVA: Record<string, Chave<DoContratante>> = {
  contratante: g => g.contratante, medido: g => g.medido_centavos, aprovado: g => g.aprovado_centavos, protocolado: g => g.protocolado_centavos,
};
const CHAVES_CONTRATANTE: Record<string, Chave<DoContratante>> = {
  ...CHAVES_CONTRATANTE_TRAVA, recebido: g => g.recebido_centavos, aberto: g => g.em_aberto_centavos,
};

function TabelaContratantes({ f, ano, trava, verEmAberto }: { f: RespostaFechamento; ano: string; trava: boolean; verEmAberto: (c: string | null) => void }) {
  const tot = f.por_ano[ano];
  const rec = (c: number | null) => (trava ? null : c);
  // #1010: cada coluna ordena; com o recebido travado, Recebido e Em aberto nao ordenam (a ordem diria o valor escondido)
  const chaves = trava ? CHAVES_CONTRATANTE_TRAVA : CHAVES_CONTRATANTE;
  const ordem = ordemDaBusca(useRota().busca.ordem, Object.keys(chaves));
  const deslize = useDeslize(buscaDaOrdem(ordem));
  const ordenar = (o: OrdemColuna | null) => trocarBusca({ ordem: buscaDaOrdem(o) });
  const linhas = ordenarPor(f.por_contratante[ano] ?? [], ordem, chaves);
  const cab = (coluna: string, rotulo: string) => coluna in chaves
    ? <CabecaOrdenavel coluna={coluna} rotulo={rotulo} numero ordem={ordem} aoOrdenar={ordenar} />
    : <th scope="col" className="k-tabela__num">{rotulo}</th>;
  return (
    <div className="k-cartao__rolagem">
      <table ref={deslize} className="k-tabela k-tabela--coluna-presa fin-tabela-ano">
        <thead className="k-tabela__cabeca">
          <tr>
            <CabecaOrdenavel coluna="contratante" rotulo="Contratante" inicial="ascending" ordem={ordem} aoOrdenar={ordenar} /><th scope="col">Participação</th>
            {cab("medido", "Medido")}{cab("aprovado", "Aprovado")}{cab("protocolado", "Protocolado")}{cab("recebido", "Recebido")}{cab("aberto", "Em aberto")}
          </tr>
        </thead>
        <tbody>
          {linhas.map(g => {
            const pm = g.participacao_medido_por_mil;
            const pct = pm === null ? null : pm / 10;
            const ab = rec(g.em_aberto_centavos);
            return (
              <tr key={`${g.contratante}-${g.contratante_chave ?? ""}`} className="k-tabela__linha" data-deslize={`${g.contratante}-${g.contratante_chave ?? ""}`}>
                <th scope="row" className="k-tabela__principal">{g.contratante}</th>
                <td className="fin-participacao">
                  <div className="k-progresso" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0}
                    aria-label={`Participação de ${g.contratante}`}>
                    <span className="k-progresso__trilho">
                      <span className="k-progresso__barra" style={{ "--k-progresso": `${(pct ?? 0).toFixed(1)}%` } as CSSProperties} />
                    </span>
                    <span className="k-progresso__rotulo">{pct ? porcento(pm ?? 0, 1000) : "—"}</span>
                  </div>
                </td>
                <Num c={g.medido_centavos} /><Num c={g.aprovado_centavos} /><Num c={g.protocolado_centavos} /><Num c={rec(g.recebido_centavos)} />
                <td className="k-tabela__num">
                  {ab && g.contratante_chave
                    ? <button type="button" className="k-link" onClick={() => verEmAberto(g.contratante_chave)}>{brl(ab)}</button>
                    : valorOu(ab)}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="k-tabela__pe">
          <tr>
            <th scope="row">Total de {ano}</th><td />
            <Num c={tot?.medido_centavos} /><Num c={tot?.aprovado_centavos} /><Num c={tot?.protocolado_centavos} />
            <Num c={rec(tot?.recebido_centavos ?? null)} /><Num c={rec(tot?.em_aberto_centavos ?? null)} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** O Fechamento enquanto a leitura nao chega: os cinco numeros zerados, o esqueleto do grafico e quatro linhas. */
export function CarregandoFechamento() {
  const c = (rot: string) => (
    <div className="k-numero" key={rot}><span className="k-numero__rotulo">{rot}</span><span className="k-numero__valor"><span className="k-moeda">R$ 0,00</span></span></div>
  );
  const linha = (i: number) => (
    <tr key={i} className="k-tabela__linha">
      <td><Esqueleto forma="medio" /></td>
      {[0, 1, 2, 3, 4].map(j => <td key={j} className="k-tabela__num"><Esqueleto /></td>)}
    </tr>
  );
  return (
    <>
      <AnuncioCarga rotulo="Carregando o Fechamento" />
      <section className="k-cartao k-cartao--sem-recuo k-numeros k-numeros--5" data-estado="carregando" aria-busy="true" aria-label="Números">
        <div className="k-numeros__grade">{["Medido", "Aprovado", "Protocolado", "Recebido", "Em aberto"].map(c)}</div>
      </section>
      <section className="k-cartao" aria-busy="true"><Esqueleto forma="titulo" /><span className="k-esqueleto-grafico" /></section>
      <section className="k-cartao k-cartao--sem-recuo" aria-busy="true">
        <header className="k-cartao__cabeca"><Esqueleto forma="botao" /></header>
        <div className="k-cartao__rolagem"><table className="k-tabela fin-tabela-osso"><tbody>{[0, 1, 2, 3].map(linha)}</tbody></table></div>
      </section>
    </>
  );
}
