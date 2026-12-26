import { useEffect, useRef, type ReactNode } from "react";
import {
  casaBusca, compAbrev, compCurta, compLonga, compTitulo, contagemPorContratante, diasUteis, ROTULO_CURTO_DA_ETAPA,
  ROTULO_DA_ETAPA, type DozeMeses, type SituacaoDaCelula,
} from "./listaMedicoes";
import { Link } from "./Link";
import { useLeitura } from "./MedicoesLista";
import { ChipsContratante, desde, NomeDaObra, Procura, TextoComDica } from "./MedicoesPecas";
import { AnuncioCarga, Esqueleto, Falha, Vazio } from "./pecasKit";
import { useRelendo } from "./memoria";
import { trocarBusca, type Busca, type Ir } from "./rota";

// A vista 12 meses de Medicoes (#925, docs/adr/0024): a situacao da medicao de cada obra nas ultimas 12 competencias
// (GET /api/medicoes/12-meses). O encerramento sem cobrança aparece à parte das recebidas.
// Antes do inicio do contrato a celula fica vazia; dentro dele, sem medicao, o traco. O cabecalho de cada mes
// abre o Mes naquela competencia.

const SITUACAO: Record<SituacaoDaCelula, { tom: string; glifo: string; texto: string }> = {
  sem_valor: { tom: "neutro", glifo: "", texto: "sem cobrança" },
  recebida: { tom: "bom", glifo: "✓", texto: "recebida" },
  andamento: { tom: "info", glifo: "◐", texto: "em andamento" },
  breve: { tom: "alerta", glifo: "▲", texto: "vence em breve" },
  critico: { tom: "ruim", glifo: "!", texto: "crítico" },
};
const MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

function Legenda() {
  const item = (selo: ReactNode, rotulo: string, texto: string) => (
    <li className="k-legenda__item">{selo}<TextoComDica texto={texto} posicao="baixo" alinhar="fim">{rotulo}</TextoComDica></li>
  );
  return (
    <ul className="k-legenda" aria-label="Legenda">
      {item(<span className="k-selo k-selo--bom k-selo--pequeno">✓</span>, "Recebida", "Baixa lida do RM.")}
      {item(<span className="k-selo k-selo--info k-selo--pequeno">◐</span>, "Em andamento", "Sem movimentação há menos de 10 dias úteis na etapa, ou protocolada e ainda não recebida.")}
      {item(<span className="k-selo k-selo--alerta k-selo--pequeno">▲</span>, "Vence em breve", "Sem movimentação há 10 a 19 dias úteis na mesma etapa (o critério da Fila).")}
      {item(<span className="k-selo k-selo--ruim k-selo--pequeno">!</span>, "Crítico", "Sem movimentação há 20 ou mais dias úteis na etapa.")}
      {item(<span className="k-vazio-valor">—</span>, "Sem medição", "Competência dentro do contrato que ficou sem medição. Antes do início do contrato, a célula fica vazia.")}
    </ul>
  );
}

export default function Medicoes12Meses({ busca, ir }: { busca: Busca; ir: Ir }) {
  const [bloco, vigiar] = useRelendo();
  const { dados, erro, tentar, lendo } = useLeitura<DozeMeses>("/api/medicoes/12-meses", vigiar);
  const contratante = busca.contratante || null;
  const texto = busca.busca ?? "";
  const rolagem = useRef<HTMLDivElement>(null);
  // a matriz abre rolada ate' a competencia atual quando nao cabe (no celular)
  useEffect(() => {
    const r = rolagem.current;
    if (r && r.scrollWidth > r.clientWidth) r.scrollLeft = r.scrollWidth;
  }, [dados]);

  const comps = dados?.competencias ?? [];
  const titulo = comps.length ? `${compTitulo(comps[0])} a ${compLonga(comps[comps.length - 1])}` : "Últimas 12 competências";
  const obras = dados ? dados.grupos.flatMap(g => g.obras.map(o => ({ ...o, contratante: g.contratante }))) : [];
  const cab = (
    <header className="k-cartao__cabeca">
      <div className="k-cartao__titulos"><h2 className="k-titulo-cartao">{titulo}</h2></div>
      <div className="k-cartao__acoes"><Legenda /></div>
      <div className="k-cartao__linha med-linha">
        <ChipsContratante contratantes={dados ? dados.grupos.map(g => g.contratante).sort((a, b) => a.localeCompare(b, "pt-BR")) : []}
          contagem={contagemPorContratante(obras.filter(o => casaBusca(o, texto)))} atual={contratante}
          aoEscolher={c => trocarBusca({ contratante: c })} semContagem={!dados} />
        <div className="med-controles"><Procura valor={texto} aoMudar={v => trocarBusca({ busca: v })} /></div>
      </div>
    </header>
  );
  const cartao = (corpo: ReactNode) => <section className="k-cartao k-cartao--sem-recuo med-m12" aria-label="12 meses" ref={bloco}>{cab}{corpo}</section>;

  if (!dados && erro) {
    return cartao(
      <div className="k-cartao__corpo med-miolo">
        <Falha titulo="Não foi possível ler as medições." aoTentar={tentar} tentando={lendo}>{erro} As outras abas continuam disponíveis.</Falha>
      </div>,
    );
  }
  if (!dados) {
    return cartao(
      <>
        <AnuncioCarga rotulo="Carregando as medições" />
        <div className="k-cartao__corpo med-miolo" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="med-m12__esqueleto">{Array.from({ length: 13 }, (_, k) => <Esqueleto key={k} />)}</div>
          ))}
        </div>
      </>,
    );
  }
  if (obras.length === 0) return cartao(<div className="k-cartao__corpo"><Vazio>Nenhuma obra ativa nas últimas 12 competências.</Vazio></div>);

  const grupos = dados.grupos
    .filter(g => !contratante || g.contratante === contratante)
    .map(g => ({ ...g, vistas: g.obras.filter(o => casaBusca(o, texto)) }))
    .filter(g => g.vistas.length > 0);
  const partes = [contratante, texto && `“${texto}”`].filter(Boolean);
  return cartao(
    <div className="k-cartao__rolagem" ref={rolagem}>
      <table aria-label="Situação por obra e competência" className="k-tabela k-tabela--compacta k-tabela--coluna-presa med-m12__tabela">
        <thead className="k-tabela__cabeca">
          <tr>
            <th scope="col">Obra</th>
            {comps.map((c, i) => {
              const m = Number(c.slice(5, 7));
              const rotulo = i === 0 || m === 1 ? compAbrev(c) : MESES_CURTOS[m - 1];
              return (
                <th key={c} scope="col" className={`med-m12__mes${c === dados.em_trabalho ? " med-m12__trab" : ""}`}>
                  <button type="button" className="k-link" aria-label={`Abrir o Mês em ${compLonga(c)}`} title={`Abrir ${compLonga(c)} no Mês`}
                    onClick={() => ir({ tela: "medicoes", aba: "mes" }, { busca: { competencia: c } })}>{rotulo}</button>
                </th>
              );
            })}
          </tr>
        </thead>
        {grupos.map(g => (
          <tbody key={g.contratante}>
            <tr className="k-tabela__grupo">
              <th scope="rowgroup" colSpan={13}><span className="k-tabela__grupo-nome">{g.contratante} · {g.obras.length} {g.obras.length === 1 ? "obra" : "obras"}</span></th>
            </tr>
            {g.vistas.map(o => (
              <tr key={o.contrato_id} className="k-tabela__linha">
                <th scope="row" className="k-tabela__principal">
                  <NomeDaObra l={o} para={{ tela: "obra", id: o.contrato_id, aba: "medicoes" }} ir={ir} />
                  {o.encerrando && <span className="k-selo k-selo--neutro k-selo--pequeno">encerrando</span>}
                </th>
                {o.celulas.map((v, i) => {
                  const c = comps[i];
                  const cls = `med-m12__cel${c === dados.em_trabalho ? " med-m12__trab" : ""}`;
                  if (v === null) return <td key={c} className={cls}><span className="k-so-leitor">antes do contrato</span></td>;
                  if ("sem_medicao" in v || "baixada" in v) {
                    const qual = "baixada" in v ? "medição com baixa" : "sem medição";
                    return <td key={c} className={cls}><span className="k-vazio-valor" title={`${o.obra} · ${compCurta(c)} · ${qual}`}>—</span></td>;
                  }
                  const s = SITUACAO[v.situacao];
                  const desc = [o.obra, compCurta(c), v.medicao ?? "sem medição",
                    `${v.nao_iniciada ? "Não iniciada" : ROTULO_DA_ETAPA[v.etapa]}${v.passo ? ` (${v.passo})` : ""}${v.desde ? ` ${desde(v.desde, dados.hoje)}` : ""}`,
                  ].join(" · ") + (v.dias_uteis !== null && v.dias_uteis >= dados.limites.dias_alerta ? ` · sem movimentação há ${diasUteis(v.dias_uteis)}` : "");
                  const selo = <><span aria-hidden="true">{s.glifo}</span>{ROTULO_CURTO_DA_ETAPA[v.etapa]}</>;
                  const classe = `k-selo k-selo--pequeno k-selo--${s.tom} med-m12__selo`;
                  return (
                    <td key={c} className={cls}>
                      <span className="k-etapa k-etapa--celula">
                        <Link className={classe} title={desc} aria-label={`${desc} · ${s.texto}`} ir={ir}
                          para={v.medicao_id !== null ? { tela: "medicao", obra: o.contrato_id, id: v.medicao_id } : { tela: "obra", id: o.contrato_id, aba: "medicoes" }}>
                          {selo}
                        </Link>
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        ))}
        {grupos.length === 0 && (
          <tbody>
            <tr className="k-tabela__vazia">
              <td colSpan={13}>
                <Vazio tipo="filtro" aoLimparFiltros={() => trocarBusca({ contratante: null, busca: null })}>Nenhuma medição com esses filtros: {partes.join(" · ")}.</Vazio>
              </td>
            </tr>
          </tbody>
        )}
      </table>
    </div>,
  );
}
