import { useEffect, useRef, useState } from "react";
import { apiForm, mensagemDeErro } from "./api";
import CampoCompetencia from "./CampoCompetencia";
import Contador from "./Contador";
import { IconeArquivo, IconeBaixar, IconeClipe, IconeEnviarNuvem, IconeLinkExterno } from "./icones";
import { Link } from "./Link";
import type { Usuario } from "./Login";
import {
  certidaoPendente, certidoesOrdenadas, NOME_CURTO, resumoEmpresa, situacaoCertidao,
  situacaoGarantia, type EmpresaDoc,
} from "./matriz";
import { temOrigem, type AbaDocumentos, type Origem, type Rota } from "./rota";
import Selo from "./Selo";
import { fmtCompetencia as mesBR, fmtDataPura } from "./tempo";
import { useNomesDoCaminho } from "./nomesDoCaminho";
import { VoltarOrigem } from "./Topo";
import { CnpjCopiar, EmDia, Pilula, Ponto, SituacaoSelo } from "./documentosComum";
import JanelaAnexo, { type AnexarRef } from "./JanelaAnexo";
import { cnpjBR, competenciaDoNome, ROTULO_TIPO, useCopiarCnpj, usePainel } from "./documentosDados";
import Falha from "./Falha";
import ErroCampo from "./ErroCampo";
import NomeObra from "./NomeObra";

/* A pagina de UMA empresa em Documentos (#161): cabecalho com nome, CNPJ e situacao; tres abas, cada uma com
 * endereco (Certidoes, Regularidade do mes, Garantia por obra). A tabela de certidoes traz Emitir, Anexar e Ver
 * PDF; embaixo, a area de arrastar os PDFs e a fila de leitura. O perfil diretoria so' consulta: sem Anexar, sem
 * area de arrastar e sem gravar a regularidade.
 */

const ABAS: { id: AbaDocumentos; rotulo: string }[] = [
  { id: "certidoes", rotulo: "Certidões" },
  { id: "regularidade", rotulo: "Regularidade do mês" },
  { id: "garantia", rotulo: "Garantia por obra" },
];

// A pagina da area de que esta e' filha (#820), pela aba: a mesma que o caminho do topo mostra e o menu acende.
const PAGINA_MAE: Record<AbaDocumentos, Rota> = {
  certidoes: { tela: "documentos" },
  regularidade: { tela: "documentos", pagina: "regularidade" },
  garantia: { tela: "documentos", pagina: "garantias" },
};

const REG_TEXTO = { ok: "em dia", atrasada: "atrasada", faltando: "nenhuma anexada" } as const;

function Pontos({ e }: { e: EmpresaDoc }) {
  return (
    <ul className="doc-pontos" aria-label={`Certidões de ${e.entidade}`}>
      {certidoesOrdenadas(e).map(l => {
        const s = situacaoCertidao(l, l.certidao ? fmtDataPura(l.certidao.validade) : "");
        return <li key={l.chave}><Ponto nivel={s.nivel} />{NOME_CURTO[l.chave] ?? l.tipo}<span className="sr-only">: {s.texto}</span></li>;
      })}
    </ul>
  );
}

export default function DocumentosEmpresa({ usuario, id, aba = "certidoes", origem = null }:
    { usuario: Usuario; id: number; aba?: AbaDocumentos; origem?: Origem | null }) {
  const podeEditar = usuario.perfil !== "diretoria";
  const { painel, erro, carregar } = usePainel();
  const [anuncio, setAnuncio] = useState("");
  const [dataZip, setDataZip] = useState("");
  const { copiar, copia } = useCopiarCnpj(setAnuncio);
  const anexar = useRef<AnexarRef>(null);

  // regularidade: o PDF do DP, um por competencia; a competencia sugerida e' a esperada, ou a do nome do arquivo
  const [arquivoReg, setArquivoReg] = useState<File | null>(null);
  const [compReg, setCompReg] = useState<string | null>(null);
  const [chaveReg, setChaveReg] = useState(0);
  const [gravandoReg, setGravandoReg] = useState(false);
  const [erroReg, setErroReg] = useState("");
  const [gravada, setGravada] = useState("");
  // O botao nao fica apagado esperando o PDF (issue #11): o clique diz o que falta, junto do campo.
  const [tentouReg, setTentouReg] = useState(false);
  const erroArquivoReg = tentouReg && !arquivoReg ? "Escolha o PDF da regularidade." : undefined;

  const e = painel?.empresas.find(x => x.entidade_id === id) ?? null;
  const porId = new Map((painel?.empresas ?? []).map(x => [x.entidade_id, x]));
  useEffect(() => { document.title = `${e ? e.entidade : "Empresa"} · Documentos · grupolotufo`; }, [e]);
  useNomesDoCaminho({ empresa: e?.entidade });

  const limparReg = () => { setArquivoReg(null); setCompReg(null); setChaveReg(k => k + 1); setErroReg(""); setTentouReg(false); };

  const enviarRegularidade = async (ev: React.FormEvent, emp: EmpresaDoc) => {
    ev.preventDefault();
    setTentouReg(true);
    if (!arquivoReg) { document.getElementById("reg-arquivo")?.focus(); return; }
    if (!emp.regularidade) return;
    const competencia = compReg ?? emp.regularidade.esperada;
    setGravandoReg(true); setErroReg(""); setGravada("");
    const fd = new FormData();
    fd.append("arquivo", arquivoReg);
    fd.append("entidade_id", String(emp.entidade_id));
    fd.append("competencia", competencia);
    try {
      await apiForm("/api/documentos/regularidades", fd);
      setGravada(`Regularidade de ${mesBR(competencia)} gravada para ${emp.entidade}.`);
      limparReg();
      await carregar();
    } catch (x) { setErroReg(mensagemDeErro(x)); } finally { setGravandoReg(false); }
  };

  const obrasDaEmpresa = (painel?.contratos ?? []).filter(k => k.entidade_id === id);
  const nGarantia = obrasDaEmpresa.filter(k => {
    const g = situacaoGarantia(k.garantia, k.garantia ? fmtDataPura(k.garantia.vigencia_fim) : "");
    return g.nivel === "acao" || g.nivel === "atencao";
  }).length;
  const nCert = e ? e.certidoes.filter(certidaoPendente).length : 0;
  const nReg = e?.regularidade && e.regularidade.situacao !== "ok" ? 1 : 0;
  const contas: Record<AbaDocumentos, number> = { certidoes: nCert, regularidade: nReg, garantia: nGarantia };

  const r = e ? resumoEmpresa(e, painel?.contratos ?? []) : null;

  return (
    <>
      <header className="topbar topbar--detalhe">
        {/* o caminho ("Documentos › Certidões › empresa") e' da barra do topo (#814); aqui, so' o "← origem" */}
        {temOrigem(origem, ["documentos"]) && (
          <div className="topbar__trilha">
            <VoltarOrigem origem={origem} alemDe={["documentos"]} />
          </div>
        )}
        <div className="doc-cabeca">
          <div className="doc-cabeca__id">
            <h1 className="doc-cabeca__titulo">{e ? e.entidade : "Empresa"}</h1>
            {e && r && (
              <>
                <div className="doc-cabeca__linha">
                  <CnpjCopiar e={e} copia={copia} aoCopiar={() => void copiar(e.entidade_id, e.cnpj, e.entidade)} />
                  <Pilula nivel={r.nivel} texto={r.texto} />
                </div>
              </>
            )}
          </div>
          {e && (
            <div className="doc-cabeca__zip">
              <div className="campo">
                <label className="campo__rotulo" htmlFor="data-zip">ZIP: certidões vigentes em</label>
                <input id="data-zip" type="date" value={dataZip || painel!.hoje} onChange={ev => setDataZip(ev.target.value)} />
              </div>
              <a className="btn" href={`/api/documentos/zip?entidade_id=${e.entidade_id}&data=${dataZip || painel!.hoje}`}
                aria-label={`Baixar o ZIP das certidões vigentes de ${e.entidade}`}>
                <IconeBaixar className="icone icone--p" />Baixar ZIP
              </a>
            </div>
          )}
        </div>
      </header>

      <div className="pagina">
        {erro && <Falha>{erro}</Falha>}
        {/* sempre montada: o Copiar e a fila anunciam aqui */}
        <p className="sr-only" role="status">{anuncio}</p>

        {!painel && !erro && <p className="campo__nota">Carregando…</p>}
        {painel && !e && (
          <div className="cartao vazio">
            <p className="vazio__titulo">Nenhum documento exigido.</p>
            <p><Link para={PAGINA_MAE[aba]}>Ver todas as empresas</Link></p>
          </div>
        )}

        {painel && e && (
          <section className="cartao doc-abas-cartao">
            <nav className="abas" aria-label="Documentos da empresa">
              {ABAS.map(a => (
                <Link key={a.id} className="aba" para={{ tela: "documentos-empresa", id, aba: a.id }}
                  aria-current={a.id === aba ? "page" : undefined}>
                  {a.rotulo}
                  {contas[a.id] > 0 && <Contador situacao="critico" rotulo={contas[a.id] === 1 ? "1 com pendência" : `${contas[a.id]} com pendência`}>{contas[a.id]}</Contador>}
                </Link>
              ))}
            </nav>

            {aba === "certidoes" && (
                <div className="doc-painel">
                  <div className="tabela-wrap">
                    <table className="tabela tabela--empilha">
                      <caption className="sr-only">Certidões de {e.entidade}</caption>
                      <thead>
                        <tr><th scope="col">Certidão</th><th scope="col">Emissão</th><th scope="col">Válida até</th>
                          <th scope="col">Situação</th><th scope="col">Ações</th></tr>
                      </thead>
                      <tbody>
                        {certidoesOrdenadas(e).map(l => {
                          const nome = ROTULO_TIPO[l.chave] ?? l.tipo;
                          const curto = NOME_CURTO[l.chave] ?? l.tipo;
                          const s = situacaoCertidao(l, l.certidao ? fmtDataPura(l.certidao.validade) : "");
                          const notas: string[] = [];
                          if (l.certidao?.natureza === "positiva_efeito_negativa" && l.situacao !== "vencida") notas.push("positiva c/ efeito de negativa");
                          const aplica = l.situacao !== "nao_se_aplica";
                          return (
                            <tr key={l.chave} id={`cert-${l.chave}`}>
                              <td className="doc-forte col-largo" data-rotulo="Certidão">{nome}</td>
                              <td className="doc-data" data-rotulo="Emissão">{l.certidao ? fmtDataPura(l.certidao.emissao) : "—"}</td>
                              <td className="doc-data" data-rotulo="Válida até">
                                {l.certidao ? fmtDataPura(l.certidao.validade) : "—"}
                                {/* A-19 (10/10/2026): a data digitada a mao nao veio do documento; o selo diz isso a quem confere */}
                                {l.certidao?.leitura === "manual" && <> <Selo>digitada</Selo></>}
                              </td>
                              <td className="doc-sit col-largo" data-rotulo="Situação">
                                <SituacaoSelo nivel={s.nivel} texto={s.texto} />
                                {notas.map(n => <div key={n} className="campo__nota">{n}</div>)}
                              </td>
                              <td className="col-largo">
                                <div className="doc-acoes">
                                  {/* decisao D6 do dono: o Emitir so' tem destaque na certidao que pede acao */}
                                  {l.exigida && aplica && l.link_emissao && (
                                    <a href={l.link_emissao} target="_blank" rel="noreferrer"
                                      className={`btn btn--pequeno${certidaoPendente(l) ? " btn--primario" : ""}`}
                                      aria-label={`Emitir ${curto} de ${e.entidade} (abre o site do órgão)`}>
                                      <IconeLinkExterno className="icone" />Emitir
                                    </a>
                                  )}
                                  {podeEditar && aplica && (
                                    <button type="button" className="btn btn--pequeno" aria-label={`Anexar certidão ${curto}`}
                                      onClick={() => anexar.current?.escolher(l.chave)}>
                                      <IconeClipe className="icone" />Anexar
                                    </button>
                                  )}
                                  {l.certidao ? (
                                    <a href={`/api/certidoes/${l.certidao.id}/arquivo`} target="_blank" rel="noreferrer" className="btn btn--pequeno"
                                      aria-label={`Ver PDF da certidão ${curto}`}>
                                      <IconeArquivo className="icone" />Ver PDF
                                    </a>
                                  ) : (
                                    <button type="button" className="btn btn--pequeno" disabled
                                      aria-label={`Ver PDF da certidão ${curto}`}>
                                      <IconeArquivo className="icone" />Ver PDF
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* consorcio: a habilitacao e' por CNPJ (o consorcio e cada consorciada); a situacao de cada uma */}
                  {e.papel === "consorcio" && (e.consorciadas ?? []).length > 0 && (
                    <div className="pilha doc-consorciadas-bloco">
                      <h2 className="doc-bloco__titulo doc-secao-titulo">Consorciadas</h2>
                      <ul className="doc-consorciadas">
                        {e.consorciadas!.map(x => {
                          const o = porId.get(x);
                          if (!o) return null;
                          const ro = resumoEmpresa(o, painel.contratos ?? []);
                          return (
                            <li key={x}>
                              <div>
                                <Link para={{ tela: "documentos-empresa", id: x }}>{o.entidade}</Link>
                                <div className="campo__nota num">CNPJ {cnpjBR(o.cnpj)}</div>
                              </div>
                              <Pilula nivel={ro.nivel} texto={ro.texto} />
                              <Pontos e={o} />
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {podeEditar && (
                    <>
                      <ZonaAnexar aoReceber={(arquivos, voltar) => anexar.current?.receber(arquivos, { voltar })} aoEscolher={() => anexar.current?.escolher()} />
                      <JanelaAnexo ref={anexar} empresas={painel.empresas} empresaPadrao={e} aoGravar={carregar} anunciar={setAnuncio} />
                    </>
                  )}
                </div>
            )}

            {aba === "regularidade" && (
              <div className="doc-painel">
                {!e.regularidade ? (
                  <div className="vazio">
                    <p className="vazio__titulo">Regularidade mensal não exigida.</p>
                  </div>
                ) : (
                  <>
                    {/* regiao viva sempre montada (o anuncio falha quando ela nasce ja' com o texto) */}
                    <p className={gravada ? "notas__ok" : "sr-only"} role="status">{gravada}</p>
                    <div className="doc-reg">
                      <div className="doc-reg__bloco">
                        <h3>Situação</h3>
                        {/* fora do dia, a regularidade e' de acao (como o aviso dela) */}
                        {e.regularidade.situacao === "ok" ? <EmDia texto={REG_TEXTO.ok} />
                          : <Selo situacao="breve">{REG_TEXTO[e.regularidade.situacao]}</Selo>}
                        <dl className="doc-pares">
                          <dt>Competência anexada</dt><dd className="num">{mesBR(e.regularidade.competencia)}</dd>
                          <dt>Competência esperada</dt><dd className="num">{mesBR(e.regularidade.esperada)}</dd>
                        </dl>
                      </div>
                      {podeEditar && (
                        <form className="doc-reg__bloco" aria-label={`Regularidade de ${e.entidade}`} onSubmit={ev => void enviarRegularidade(ev, e)}>
                          <h3>Anexar regularidade</h3>
                          {erroReg && <Falha>{erroReg}</Falha>}
                          <div className="form-inline">
                            <label className="btn btn--pequeno espelho__anexar">
                              <span className="arquivo-nome" title={arquivoReg?.name}>{arquivoReg ? arquivoReg.name : "Escolher PDF"}</span>
                              <span className="sr-only"> da regularidade de {e.entidade}</span>
                              <input key={chaveReg} id="reg-arquivo" type="file" accept="application/pdf" className="espelho__arquivo"
                                {...(erroArquivoReg ? { "aria-invalid": true as const, "aria-describedby": "reg-arquivo-erro" } : {})}
                                onChange={ev => {
                                  const f = ev.currentTarget.files?.[0] ?? null;
                                  setArquivoReg(f);
                                  setCompReg((f && competenciaDoNome(f.name)) || compReg);
                                }} />
                            </label>
                            <div className="campo">
                              <label className="campo__rotulo" htmlFor="reg-comp">Competência</label>
                              <CampoCompetencia id="reg-comp" value={compReg ?? e.regularidade.esperada} onChange={setCompReg} />
                            </div>
                            <button type="submit" className="btn btn--primario btn--pequeno" disabled={gravandoReg}>
                              {gravandoReg ? "Gravando…" : "Gravar regularidade"}
                            </button>
                            <button type="button" className="btn btn--pequeno" disabled={gravandoReg} onClick={limparReg}>Limpar</button>
                          </div>
                          {/* abaixo da fileira: dentro dela a caixa alargava o botao do PDF e jogava a competencia para baixo */}
                          <ErroCampo id="reg-arquivo-erro" erro={erroArquivoReg} />
                        </form>
                      )}
                      <div className="doc-reg__bloco">
                        <h3>Anexadas</h3>
                        {(e.regularidades_anexadas ?? []).length === 0 ? <p className="campo__nota">Nenhuma regularidade anexada.</p> : (
                          <div className="tabela-wrap">
                            <table className="tabela">
                              <thead><tr><th scope="col">Competência</th><th scope="col">Anexada em</th><th scope="col"><span className="sr-only">PDF</span></th></tr></thead>
                              <tbody>
                                {e.regularidades_anexadas!.map(h => (
                                  <tr key={h.id}>
                                    <td className="doc-data">{mesBR(h.competencia)}</td>
                                    <td className="doc-data">{fmtDataPura(h.anexada_em)}</td>
                                    <td><a href={`/api/documentos/regularidades/${h.id}/arquivo`} target="_blank" rel="noreferrer"
                                      aria-label={`Ver PDF da regularidade de ${mesBR(h.competencia)}`}>Ver PDF</a></td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {aba === "garantia" && (
              <div className="doc-painel">
                {obrasDaEmpresa.length === 0 ? (
                  <div className="vazio">
                    <p className="vazio__titulo">Nenhuma obra.</p>
                    {/* a garantia das obras em consorcio fica no consorcio: o link e' o caminho ate' ela */}
                    {(e.consorcios ?? []).map(x => {
                      const o = porId.get(x);
                      return o ? <p key={x}><Link para={{ tela: "documentos-empresa", id: x, aba: "garantia" }}>Abrir a garantia de {o.entidade}</Link></p> : null;
                    })}
                  </div>
                ) : (
                  <>
                    <div className="tabela-wrap">
                      <table className="tabela tabela--empilha">
                        <caption className="sr-only">Garantia por obra</caption>
                        <thead><tr><th scope="col">Obra</th><th scope="col">Garantia</th></tr></thead>
                        <tbody>
                          {obrasDaEmpresa.map(k => {
                            const g = situacaoGarantia(k.garantia, k.garantia ? fmtDataPura(k.garantia.vigencia_fim) : "");
                            return (
                              <tr key={k.contrato_id}>
                                <th scope="row" className="col-largo" data-rotulo="Obra">
                                  <Link para={{ tela: "obra", id: k.contrato_id, aba: "documentos" }}><NomeObra obra={k.obra} numero={k.obra_numero} /></Link>
                                </th>
                                <td data-rotulo="Garantia">
                                  <SituacaoSelo nivel={g.nivel} texto={g.texto} />
                                  {g.nota && <div className="campo__nota num">{g.nota}</div>}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}

/** A area tracejada da pagina da empresa: arrastar os PDFs aqui (ou escolher) abre a janela do anexo ja' na empresa.
 *  O que nao e' PDF entra na janela como "Somente PDF." (a janela diz o motivo na ficha). O arrasto nao move o foco:
 *  ao fechar, a janela devolve o foco ao "escolher os arquivos" (`voltar`), e nao ao fim da pagina. */
function ZonaAnexar({ aoReceber, aoEscolher }: { aoReceber: (arquivos: File[], voltar: HTMLElement | null) => void; aoEscolher: () => void }) {
  const [sobre, setSobre] = useState(false);
  const escolher = useRef<HTMLButtonElement>(null);
  return (
    <div className={`doc-zona${sobre ? " doc-zona--sobre" : ""}`}
      onDragEnter={ev => { ev.preventDefault(); setSobre(true); }}
      onDragOver={ev => { ev.preventDefault(); setSobre(true); }}
      onDragLeave={ev => { ev.preventDefault(); setSobre(false); }}
      onDrop={ev => { ev.preventDefault(); setSobre(false); aoReceber(Array.from(ev.dataTransfer.files), escolher.current); }}>
      <IconeEnviarNuvem className="icone doc-zona__icone" />
      <p>Arraste os PDFs das certidões aqui ou{" "}
        <button type="button" ref={escolher} className="doc-zona__link" onClick={aoEscolher}>escolher os arquivos</button></p>
    </div>
  );
}
