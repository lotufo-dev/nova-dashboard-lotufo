import { useState, type ReactNode } from "react";
import { brl, fmtPercentualDoCadastro } from "./formato";
import { useBloco } from "./leituraDaObra";
import { Link } from "./Link";
import { instrumentosDaObra, type AditivoApi, type InstrumentoCadastro, type InstrumentoPrazo, type LinhaInstrumento } from "./obra";
import type { Checklist } from "./obraDados";
import { Aviso, CabecaCartao, Carregando, Falha, LinhaVazia, Pares, Selo, Vazio } from "./pecasKit";
import type { Ir } from "./rota";
import { fmtCompetencia, fmtDataPura } from "./tempo";

// A aba Contrato da pagina da obra (prototipo final-kit, 03/12/2026): so' leitura. O cadastro e os fiscais, os
// instrumentos numa lista so', o cronograma (versao vigente e as anteriores; a publicacao saiu da tela, o cronograma e'
// do cadastro: docs/adr/0027) e as exigencias do orgao para protocolar (a situacao de cada documento fica em
// Documentos para protocolar, na lateral).

type Detalhe = { objeto: string; numero_instrumento: string; orgao: string; lei?: string | null; municipio?: string | null;
  numero_processo?: string | null; centro_custo_rm?: string | null; execucao_inicio?: string | null; vigencia_inicio?: string | null };
type Fiscal = { nome: string; email: string | null; desde: string; cargo: string | null; portaria: string | null };
type Cadastro = { datas_base?: { mes: string; indice: string | null }[]; fiscais: Fiscal[]; instrumentos: InstrumentoCadastro[] };
export type VersaoCronograma = { numero: number; criado_em: string; origem_documento: string | null; data_documento: string | null;
  instrumento: string | null; competencias: number; total_centavos: number; vigente: boolean; superada_em?: string | null };

const RECENTES = 10;
const data = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");
const ROTULO_TIPO: Record<string, string> = { prazo: "de prazo", valor: "de valor", escopo: "de escopo", misto: "misto" };
const TIPO_CADASTRO: Record<string, string> = { paralisacao: "Paralisação", reinicio: "Reinício",
  endosso_garantia: "Endosso do seguro-garantia", apostilamento_reajuste: "Apostilamento de reajuste" };
const ORIGEM_DOCUMENTO: Record<string, string> = { contratual: "Contrato", aditivo: "Termo aditivo", carta: "Carta de repactuação", smo: "Curva do SMO" };

/** Uma linha de Instrumentos: data, nome, efeito, delta do valor e situacao. */
export function linhaDoInstrumento(l: LinhaInstrumento): { data: string | null; nome: string; numero: string; efeito: string[]; delta: number | null;
  situacao: "assinado" | "andamento" | "cancelado" | "retroativo" | null; corrigido: AditivoApi["corrigido"] } {
  if (l.de === "cadastro") {
    const i = l.instrumento;
    const ef: string[] = [];
    if (i.tipo === "apostilamento_reajuste") {
      const p = fmtPercentualDoCadastro(i.dados.percentual);
      if (p) ef.push(p);
      if (typeof i.dados.eficacia === "string") ef.push(`eficácia ${data(i.dados.eficacia)}`);
      if (typeof i.dados.data_base === "string") ef.push(`data-base ${fmtCompetencia(i.dados.data_base.slice(0, 7))}`);
    }
    return { data: i.data, nome: TIPO_CADASTRO[i.tipo] ?? i.tipo, numero: i.numero ?? "s/n", efeito: ef, delta: null, situacao: null, corrigido: null };
  }
  const a = l.aditivo;
  const ef = [a.objeto, a.nova_execucao_fim && `execução até ${data(a.nova_execucao_fim)}`, a.nova_vigencia_fim && `vigência até ${data(a.nova_vigencia_fim)}`]
    .filter((x): x is string => !!x);
  return { data: a.data_assinatura, nome: `${a.forma === "apostilamento" ? "Apostilamento" : "Termo aditivo"} ${ROTULO_TIPO[a.tipo] ?? a.tipo}`,
    numero: a.numero ?? "s/n", efeito: ef, delta: a.delta_valor_centavos || null,
    situacao: a.cancelado_em ? "cancelado" : l.retroativo ? "retroativo" : a.status === "assinado" ? "assinado" : "andamento",
    corrigido: a.corrigido ?? null };
}

/** As exigencias do orgao, por documento: se a medicao e o reajuste o exigem e de quais empresas. */
export function exigenciasDoOrgao(medicao: Checklist | null, reajuste: Checklist | null): { documento: string; medicao: boolean; reajuste: boolean; empresas: string[] }[] {
  const m = new Map<string, { documento: string; medicao: boolean; reajuste: boolean; empresas: Set<string> }>();
  const juntar = (c: Checklist | null, nat: "medicao" | "reajuste") => {
    for (const i of c?.itens ?? []) {
      if (i.situacao === "nao_se_aplica") continue;
      const k = i.chave ?? i.tipo;
      const l = m.get(k) ?? { documento: i.tipo, medicao: false, reajuste: false, empresas: new Set<string>() };
      l[nat] = true;
      l.empresas.add(i.entidade ?? "Empresa");
      m.set(k, l);
    }
  };
  juntar(medicao, "medicao");
  juntar(reajuste, "reajuste");
  return [...m.values()].map(l => ({ ...l, empresas: [...l.empresas] })).sort((a, b) => a.documento.localeCompare(b.documento, "pt-BR"));
}

const CORRIGIDO = { inteiro: "corrigido", valor: "valor corrigido", prazo: "prazo corrigido", valor_e_prazo: "valor e prazo corrigidos" };

function Situacao({ s, corrigido }: { s: ReturnType<typeof linhaDoInstrumento>["situacao"]; corrigido: AditivoApi["corrigido"] }) {
  if (corrigido) return <span className="k-texto-fraco">{CORRIGIDO[corrigido]}</span>;
  if (s === "assinado") return <>Assinado</>;
  if (s === "andamento") return <Selo tom="info" pequeno>em andamento</Selo>;
  if (s === "retroativo") return <Selo tom="alerta" pequeno>retroativo</Selo>;
  if (s === "cancelado") return <span className="k-texto-fraco">cancelado</span>;
  return <span className="k-vazio-valor">—</span>;
}

export default function ObraContrato({ contratoId, secao, ir }: { contratoId: number; secao?: string; ir: Ir }) {
  const { dados: det, tentar: tentarDet } = useBloco<Detalhe>(`/api/contratos/${contratoId}`);
  const { dados: cad, tentar: tentarCad } = useBloco<Cadastro>(`/api/contratos/${contratoId}/cadastro`);
  const { dados: aditivos, tentar: tentarAditivos } = useBloco<AditivoApi[]>(`/api/contratos/${contratoId}/aditivos`);
  const { dados: prazos } = useBloco<{ situacao: { instrumentos: InstrumentoPrazo[] } }>(`/api/contratos/${contratoId}/prazos`);
  const { dados: versoes, tentar: tentarVersoes } = useBloco<VersaoCronograma[]>(`/api/contratos/${contratoId}/cronograma/versoes`);
  const { dados: chMed, tentar: tentarChMed } = useBloco<Checklist>(`/api/contratos/${contratoId}/checklist-protocolo`);
  const { dados: chRea, tentar: tentarChRea } = useBloco<Checklist>(`/api/contratos/${contratoId}/checklist-protocolo?natureza=reajuste`);
  const [todos, setTodos] = useState(false);
  const [verVersoes, setVerVersoes] = useState(false);
  const realce = (id: string) => (secao === id ? " ob-realce" : "");

  let cadastro: ReactNode;
  if (det === undefined) cadastro = <Carregando rotulo="Carregando o cadastro…" />;
  else if (det === null) cadastro = <Falha variante="compacta" aoTentar={tentarDet.agora} tentando={tentarDet.emCurso}>Não foi possível ler o cadastro do contrato.</Falha>;
  else {
    const bases = cad?.datas_base ?? [];
    cadastro = (
      <div className="k-pilha k-pilha--6">
        <Pares colunas={2} pares={[
          { rotulo: "Instrumento", valor: det.numero_instrumento }, { rotulo: "Órgão", valor: det.orgao },
          { rotulo: "Objeto", valor: det.objeto, largo: true },
          { rotulo: "Município", valor: det.municipio }, { rotulo: "Lei", valor: det.lei },
          { rotulo: "Processo", valor: det.numero_processo }, { rotulo: "Centro de custo (RM)", valor: det.centro_custo_rm },
          { rotulo: "Início da execução", valor: det.execucao_inicio ? data(det.execucao_inicio) : null, num: true },
          { rotulo: "Início da vigência", valor: det.vigencia_inicio ? data(det.vigencia_inicio) : null, num: true },
          { rotulo: "Datas-base", valor: bases.length ? bases.map(b => `${fmtCompetencia(b.mes)}${b.indice ? ` (${b.indice})` : ""}`).join(", ") : null, largo: true },
        ]} />
        <div className="k-pilha k-pilha--2">
          <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Fiscais</h3>
          {cad === undefined ? <Carregando rotulo="Carregando os fiscais…" linhas={1} />
            : cad === null ? <Falha variante="compacta" aoTentar={tentarCad.agora} tentando={tentarCad.emCurso}>Não foi possível ler os fiscais.</Falha>
              : !cad.fiscais.length ? <Vazio>Nenhum fiscal no cadastro.</Vazio> : (
                <ul className="k-lista">
                  {cad.fiscais.map(f => (
                    <li className="k-lista__item" key={`${f.email ?? f.nome}-${f.desde}`}>
                      <span className="k-lista__textos">
                        <span className="k-lista__titulo">{f.nome || f.email || "—"}{f.cargo ? ` · ${f.cargo}` : ""}</span>
                        <span className="k-lista__apoio">{[f.email ?? "sem e-mail cadastrado", f.portaria, `desde ${data(f.desde)}`].filter(Boolean).join(" · ")}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
        </div>
      </div>
    );
  }

  const carregandoIns = aditivos === undefined || cad === undefined;
  const linhasIns = instrumentosDaObra(aditivos ?? [], cad?.instrumentos ?? [], prazos?.situacao.instrumentos ?? []);
  const visIns = todos ? linhasIns : linhasIns.slice(0, RECENTES);
  const vigente = (versoes ?? []).find(v => v.vigente);
  const exig = exigenciasDoOrgao(chMed ?? null, chRea ?? null);
  const documentoDaVersao = (v: VersaoCronograma) => !v.origem_documento ? "—"
    : `${ORIGEM_DOCUMENTO[v.origem_documento] ?? v.origem_documento}${v.instrumento ? ` · ${v.instrumento}` : ""}`;

  return (
    <div className="k-pilha k-pilha--6">
      <Aviso tom="info" linha>Somente leitura. Cadastro mantido pela Administração.</Aviso>
      <section className="k-cartao" aria-labelledby="ob-t-cad">
        <CabecaCartao id="ob-t-cad" titulo="Cadastro e fiscais" />
        {cadastro}
      </section>

      <section className={`k-cartao k-cartao--sem-recuo ob-ancora${realce("instrumentos")}`} id="instrumentos" aria-labelledby="ob-t-ins">
        <CabecaCartao id="ob-t-ins" titulo="Instrumentos" apoio="Aditivos, apostilamentos, paralisações, reinícios e endossos" />
        {carregandoIns ? <div className="k-cartao__corpo"><Carregando rotulo="Carregando os instrumentos…" /></div>
          : aditivos === null ? <div className="k-cartao__corpo"><Falha variante="compacta" aoTentar={tentarAditivos.agora} tentando={tentarAditivos.emCurso}>Não foi possível ler os instrumentos.</Falha></div> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--compacta k-tabela--coluna-presa">
                <caption className="k-so-leitor">Instrumentos do contrato, do mais novo ao mais antigo</caption>
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col">Data</th><th scope="col">Instrumento</th><th scope="col">Efeito</th>
                  <th scope="col" className="k-tabela__num">Δ valor</th><th scope="col">Situação</th>
                </tr></thead>
                <tbody>
                  {!visIns.length && <LinhaVazia colunas={5}>Nenhum instrumento.</LinhaVazia>}
                  {visIns.map(l => {
                    const r = linhaDoInstrumento(l);
                    return (
                      <tr key={l.chave} className={`k-tabela__linha${r.situacao === "cancelado" || r.corrigido === "inteiro" ? " k-tabela__linha--cancelada" : ""}`}>
                        <th scope="row" className="k-num">{data(r.data)}</th>
                        <td>{r.nome}<span className="k-tabela__sub">{r.numero}</span></td>
                        <td>{r.efeito.length ? r.efeito.map((e, i) => <div key={i}>{e}</div>) : <span className="k-vazio-valor">—</span>}</td>
                        <td className="k-tabela__num">{r.delta === null ? <span className="k-vazio-valor">—</span> : `${r.delta > 0 ? "+ " : "− "}${brl(Math.abs(r.delta))}`}</td>
                        <td><Situacao s={r.situacao} corrigido={r.corrigido} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        {linhasIns.length > RECENTES && (
          <div className="k-cartao__pe">
            <span className="k-texto k-texto--pequeno k-texto-fraco">{todos ? `Os ${linhasIns.length} instrumentos` : `Os ${RECENTES} mais recentes de ${linhasIns.length}`}</span>
            <button type="button" className="k-link" onClick={() => setTodos(t => !t)}>{todos ? `Ver só os ${RECENTES} mais recentes` : `Ver todos os ${linhasIns.length}`}</button>
          </div>
        )}
      </section>

      <section className="k-cartao k-cartao--sem-recuo ob-ancora" id="cronograma" aria-labelledby="ob-t-cron">
        <CabecaCartao id="ob-t-cron" titulo="Cronograma" apoio="O cronograma entra pelo cadastro; a tela só mostra as versões." />
        {versoes === undefined ? <div className="k-cartao__corpo"><Carregando rotulo="Carregando o cronograma…" linhas={1} /></div>
          : versoes === null ? <div className="k-cartao__corpo"><Falha variante="compacta" aoTentar={tentarVersoes.agora} tentando={tentarVersoes.emCurso}>Não foi possível ler o cronograma.</Falha></div>
            : !versoes.length ? <div className="k-cartao__corpo"><Vazio>Nenhuma versão.</Vazio></div> : (
              <>
                <div className="k-cartao__corpo">
                  <p className="k-texto">{vigente
                    ? <>Versão vigente: <strong className="k-texto--forte">{vigente.numero}</strong>, {documentoDaVersao(vigente)}{vigente.data_documento ? ` de ${data(vigente.data_documento)}` : ""} · {vigente.competencias} competências · {brl(vigente.total_centavos)} previstos.</>
                    : "Nenhuma versão vigente."}</p>
                </div>
                {verVersoes && (
                  <div className="k-cartao__rolagem">
                    <table className="k-tabela k-tabela--compacta k-tabela--coluna-presa">
                      <caption className="k-so-leitor">Versões do cronograma</caption>
                      <thead className="k-tabela__cabeca"><tr><th scope="col">Versão</th><th scope="col">Documento</th><th scope="col">Data</th><th scope="col">Competências</th><th scope="col" className="k-tabela__num">Total previsto</th></tr></thead>
                      <tbody>{versoes.map(v => (
                        <tr key={v.numero} className="k-tabela__linha">
                          <th scope="row">{v.numero} {v.vigente ? <Selo tom="bom" pequeno>vigente</Selo> : <Selo tom="neutro" pequeno>{v.superada_em ? `superada em ${data(v.superada_em)}` : "superada"}</Selo>}</th>
                          <td>{documentoDaVersao(v)}</td><td className="k-num">{data(v.data_documento ?? v.criado_em)}</td>
                          <td>{v.competencias}</td><td className="k-tabela__num">{brl(v.total_centavos)}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
                {versoes.length > 1 && (
                  <div className="k-cartao__pe"><button type="button" className="k-link" onClick={() => setVerVersoes(v => !v)}>{verVersoes ? "Recolher as versões" : `Ver as ${versoes.length} versões`}</button></div>
                )}
              </>
            )}
      </section>

      <section className={`k-cartao k-cartao--sem-recuo ob-ancora${realce("exigencias")}`} id="exigencias" aria-labelledby="ob-t-ex">
        <CabecaCartao id="ob-t-ex" titulo="Exigências do órgão" apoio={<>A situação atual está em{" "}
          <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "ficha" }} secao="documentos" ir={ir}>Documentos para protocolar</Link></>} />
        {chMed === undefined || chRea === undefined ? <div className="k-cartao__corpo"><Carregando rotulo="Carregando as exigências…" /></div>
          : chMed === null && chRea === null ? <div className="k-cartao__corpo"><Falha variante="compacta" aoTentar={tentarChMed.agora} tentando={tentarChMed.emCurso || tentarChRea.emCurso}>Não foi possível ler as exigências.</Falha></div> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--compacta k-tabela--coluna-presa">
                <caption className="k-so-leitor">Documentos que o órgão exige no protocolo</caption>
                <thead className="k-tabela__cabeca"><tr><th scope="col">Documento</th><th scope="col">Medição</th><th scope="col">Reajuste</th><th scope="col">Empresa</th></tr></thead>
                <tbody>
                  {!exig.length && <LinhaVazia colunas={4}>Sem exigência cadastrada.</LinhaVazia>}
                  {exig.map(e => (
                    <tr key={e.documento} className="k-tabela__linha">
                      <th scope="row">{e.documento}</th>
                      <td>{e.medicao ? <Selo tom="neutro" pequeno>exige</Selo> : <span className="k-vazio-valor">—</span>}</td>
                      <td>{e.reajuste ? <Selo tom="neutro" pequeno>exige</Selo> : <span className="k-vazio-valor">—</span>}</td>
                      <td>{e.empresas.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>
    </div>
  );
}
