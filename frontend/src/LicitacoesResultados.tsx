import { useEffect } from "react";
import { comPontoFinal } from "./api";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import type { DaPagina } from "./Licitacoes";
import { fmtCentesimos, fmtMilesimos, quandoLeu, useLicitacoes, type GrupoDeResultado, type QuadroDeResultados, type RespostaResultados } from "./licitacoesDados";
import { Traco } from "./LicitacoesPecas";
import { Aviso, CabecaCartao, Carregando, Falha, Selo, Vazio } from "./pecasKit";
import { fmtDataPura } from "./tempo";

// RESULTADOS (prototipo aprovado de 03/12/2026, docs/adr/0030): como fomos nas que participamos. O quadro e' do radar,
// que o calcula dos dossies (GET /api/licitacoes/resultados): o funil, por tipo de obra e por modalidade, as perdas e os
// descontos. O periodo vai acima dos numeros quando o radar o manda (decisao 10 do dono); os descontos com duas casas
// (decisao 12); "Ganha" no lugar de "Vencida" (decisao 7).

/** O rotulo do radar com a palavra do dono: "Vencidas" vira "Ganhas". */
const ganha = (rotulo: string) => rotulo.replace(/^Vencid/, "Ganh").replace(/^vencid/, "ganh");

function tomDoPasso(rotulo: string): { tom: "neutro" | "bom" | "ruim"; icone: NomeIconeKit } {
  if (/^(vencid|ganh)/i.test(rotulo)) return { tom: "bom", icone: "feito" };
  if (/^perdid/i.test(rotulo)) return { tom: "ruim", icone: "xcirc" };
  if (/^propost/i.test(rotulo)) return { tom: "neutro", icone: "enviar" };
  return { tom: "neutro", icone: "folha" };
}

function Grupos({ titulo, grupos, coluna }: { titulo: string; grupos: GrupoDeResultado[]; coluna: string }) {
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-label={titulo}>
      <CabecaCartao titulo={titulo} />
      {grupos.length === 0 ? <Vazio>—</Vazio> : (
        <div className="k-cartao__rolagem">
          <table className="k-tabela k-tabela--blocos">
            <thead className="k-tabela__cabeca"><tr>
              <th scope="col">{coluna}</th><th scope="col" className="k-tabela__num">Participadas</th>
              <th scope="col" className="k-tabela__num">Ganhas</th><th scope="col" className="k-tabela__num">Taxa</th>
            </tr></thead>
            <tbody>
              {grupos.map(g => (
                <tr key={g.grupo} className="k-tabela__linha">
                  <th scope="row" className="k-tabela__principal">{g.grupo}</th>
                  <td className="k-tabela__num" data-rotulo="Participadas">{g.participadas.toLocaleString("pt-BR")}</td>
                  <td className="k-tabela__num" data-rotulo="Ganhas">{g.vencidas.toLocaleString("pt-BR")}</td>
                  <td className="k-tabela__num k-tabela__forte" data-rotulo="Taxa">{g.taxa === null ? <Traco /> : fmtMilesimos(g.taxa)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A licitacao como o radar a escreve no quadro ("PME · CE 010/2026"): o orgao em cinza. */
function Nome({ texto }: { texto: string }) {
  const i = texto.indexOf(" · ");
  return <span className="k-tabela__titulo">{i > 0 ? <><span className="k-tabela__numero">{texto.slice(0, i)} · </span>{texto.slice(i + 3)}</> : texto}</span>;
}

function Quadro({ q }: { q: QuadroDeResultados }) {
  return (
    <>
      {q.periodo && <p className="k-apoio">Números dos últimos 12 meses ({fmtDataPura(q.periodo.de)} a {fmtDataPura(q.periodo.ate)}).</p>}
      {q.funil.length > 0 && (
        <section className={`k-numeros k-numeros--soltos k-numeros--${Math.min(6, Math.max(2, q.funil.length))}`} aria-label="Funil das licitações">
          <div className="k-numeros__grade">
            {q.funil.map(p => {
              const { tom, icone } = tomDoPasso(p.rotulo);
              return (
                <div key={p.rotulo} className="k-cartao k-numero k-numero--horizontal">
                  <span className={`k-numero__icone k-numero__icone--${tom}`}><IconeKit nome={icone} /></span>
                  <span className="k-numero__textos"><span className="k-numero__rotulo">{ganha(p.rotulo)}</span><span className="k-numero__valor">{p.n.toLocaleString("pt-BR")}</span></span>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <div className="k-grade k-grade--2">
        <Grupos titulo="Por tipo de obra" grupos={q.por_tipo} coluna="Tipo de obra" />
        <Grupos titulo="Por modalidade" grupos={q.por_modalidade} coluna="Modalidade" />
      </div>
      <div className="k-grade k-grade--2">
        <section className="k-cartao k-cartao--sem-recuo" aria-label="Perdas">
          <CabecaCartao titulo="Perdas" contagem={q.perdas.length} />
          {q.perdas.length === 0 ? <Vazio>—</Vazio> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--blocos">
                <thead className="k-tabela__cabeca"><tr><th scope="col">Licitação</th><th scope="col">Motivo</th><th scope="col">Data</th></tr></thead>
                <tbody>
                  {q.perdas.map((p, i) => (
                    <tr key={`${i}-${p.licitacao}`} className="k-tabela__linha">
                      <th scope="row" className="k-tabela__principal"><Nome texto={p.licitacao} /></th>
                      <td data-rotulo="Motivo">{p.motivo || <Traco />}</td>
                      <td className="k-num" data-rotulo="Data">{p.data ? fmtDataPura(p.data) : <Traco />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="k-cartao k-cartao--sem-recuo" aria-label="Descontos">
          <CabecaCartao titulo="Descontos" contagem={q.descontos.length} />
          {q.descontos.length === 0 ? <Vazio>—</Vazio> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--blocos">
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col">Licitação</th><th scope="col" className="k-tabela__num">Desconto da empresa</th><th scope="col" className="k-tabela__num">Desconto do vencedor</th>
                </tr></thead>
                <tbody>
                  {q.descontos.map((d, i) => (
                    <tr key={`${i}-${d.licitacao}`} className="k-tabela__linha">
                      <th scope="row" className="k-tabela__principal"><Nome texto={d.licitacao} />
                        {d.vencemos && <span className="k-tabela__sub"><Selo tom="bom" pequeno glifo={false}>Ganha</Selo></span>}</th>
                      <td className="k-tabela__num" data-rotulo="Desconto da empresa">{fmtCentesimos(d.empresa)}</td>
                      <td className="k-tabela__num" data-rotulo="Desconto do vencedor">{d.vencedor === null ? <Traco /> : fmtCentesimos(d.vencedor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

export default function LicitacoesResultados({ pagina }: { pagina: DaPagina }) {
  const { dados, erro, lendo, tentar } = useLicitacoes<RespostaResultados>("/api/licitacoes/resultados");
  const { aoLer } = pagina;
  useEffect(() => { if (dados) aoLer(dados.leitura, dados.decisoes); }, [dados, aoLer]);
  if (!dados) {
    return erro
      ? <Falha variante="corpo" titulo="Não foi possível ler os resultados." aoTentar={() => void tentar()} tentando={lendo}>{comPontoFinal(erro)}</Falha>
      : <section className="k-cartao"><Carregando rotulo="Carregando os resultados…" /></section>;
  }
  if (!dados.resultados || !dados.lido_em) {
    return <section className="k-cartao"><Vazio><strong className="k-texto k-texto--forte">O radar ainda não enviou resultados.</strong></Vazio></section>;
  }
  return (
    <>
      {/* so' quando o quadro veio de uma leitura anterior a' ultima: a rodada que nao manda quadro deixa o ultimo */}
      {dados.lido_em !== dados.leitura.lido_em && <Aviso tom="info" linha>Quadro da leitura de {quandoLeu(dados.lido_em)}</Aviso>}
      <Quadro q={dados.resultados} />
    </>
  );
}
