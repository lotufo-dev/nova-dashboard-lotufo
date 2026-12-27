import { useRef, useState } from "react";
import { destinoDoAviso, semObra } from "./Alertas";
import { ROTULO_DA_ACAO, secaoDoAto } from "./filaMedicoes";
import { brl } from "./formato";
import { IconeKit } from "./iconesKit";
import JanelaAnexo, { FilaPorSalvar, type AnexarRef } from "./JanelaAnexo";
import { useBloco } from "./leituraDaObra";
import { Link } from "./Link";
import { ondeIniciar } from "./listaMedicoes";
import type { EmpresaDoc } from "./matriz";
import { tituloMedicao, type MedicaoBase } from "./medicao";
import type { Medicao } from "./Medicoes";
import { PassosBarra } from "./MedicoesPecas";
import {
  aguardaPagamento, avisosDaLateral, documentosQueFaltam, idadeDoAviso, PASSOS_MEDICAO, RESPONSAVEL, SELO_DO_NIVEL,
  tomDaParada, vereditoDaNatureza, type AvisoDaObra, type Cabecalho, type Checklist, type Ficha, type LinhaAndamentoObra, type TentarBloco,
} from "./obraDados";
import { CabecaCartao, Carregando, Contador, Falha, Parada, Prazo, Selo, Vazio } from "./pecasKit";
import type { Ir } from "./rota";
import { seloDoProcesso, type PainelSiga, type ProcessoSiga } from "./siga";
import { fmtDataPura, fmtMesAno } from "./tempo";

// A lateral da pagina da obra (prototipo final-kit, 03/12/2026): o que a obra pede agora. Medicoes em andamento (com
// quem esta', ha' quantos dias e o ato da vez), os Avisos que nao tem outro lugar na pagina (Acoes pendentes e
// Aguardando o orgao, pela funcao unica `avisos.quem_age`), os Documentos para protocolar (a antiga aba Documentos, com
// o Anexar da janela de todo o sistema) e os Processos no SIGA da obra.

type Props = {
  c: Cabecalho; contratoId: number; podeEditar: boolean; verSiga: boolean; ficha: Ficha | null | undefined;
  medicoes: Medicao[] | null | undefined; andamento: LinhaAndamentoObra[] | null | undefined; tentarAndamento: TentarBloco; versao: number; aoMudar: () => void; secao?: string; hoje: string; ir: Ir;
};

// a medicao que so' espera o pagamento sai do cartao (`aguardaPagamento`): ela esta' na aba Medicoes ("Aguardando
// pagamento") e no Financeiro; o cartao diz quantas sao e leva a' aba (#1081).
const ORDEM_QUEM: Record<string, number> = { lotufo: 0, faturamento: 2, orgao: 3 };
const dias = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "dia útil" : "dias úteis"}`;

/** "aprovado abaixo do solicitado": o boletim veio menor que o pedido e ninguem aceitou a diferenca. */
function abaixoDoPedido(m: Medicao | undefined): boolean {
  return !!m && m.valor_atestado_centavos !== null && m.valor_protocolado_centavos !== null
    && m.valor_atestado_centavos < m.valor_protocolado_centavos && !m.diferenca_aceita;
}

function MedicoesEmAndamento({ c, contratoId, podeEditar, ficha, medicoes, andamento: dados, tentarAndamento, processos, ir }: Props & { processos: ProcessoSiga[] }) {
  const porId = new Map((medicoes ?? []).map(m => [m.id, m]));
  const pagamento = (dados ?? []).filter(aguardaPagamento).length;
  const linhas = (dados ?? []).filter(l => !aguardaPagamento(l))
    .sort((a, b) => (ORDEM_QUEM[a.com_quem ?? ""] ?? 9) - (ORDEM_QUEM[b.com_quem ?? ""] ?? 9)
      || (b.parada?.dias_uteis ?? 0) - (a.parada?.dias_uteis ?? 0));
  const ativa = c.status === "ativo" && !c.sem_fluxo_medicao;
  const aIniciar = (ativa && ficha?.a_iniciar) || null;
  const prevista = ficha?.a_iniciar_prevista;
  const inicio = aIniciar ? ondeIniciar(contratoId, aIniciar, prevista) : null;
  const azul = linhas.findIndex(l => l.com_quem === "lotufo" && l.acao);
  const visiveis = linhas.slice(0, 4);
  const u = ficha?.ultima_medicao;
  let corpo;
  if (dados === undefined || (dados && ficha === undefined)) corpo = <Carregando rotulo="Carregando as medições em andamento…" />;
  else if (dados === null) corpo = <Falha variante="compacta" aoTentar={tentarAndamento.agora} tentando={tentarAndamento.emCurso}>Não foi possível ler as medições em andamento.</Falha>;
  else if (c.sem_fluxo_medicao) corpo = <Vazio>Esta obra não tem fluxo de medição no cadastro.</Vazio>;
  else if (!linhas.length && !aIniciar) corpo = <Vazio>{pagamento ? "Nenhuma medição antes do pagamento." : "Nenhuma medição em andamento."}</Vazio>;
  else {
    corpo = (
      <>
        <ul className="k-lista">
          {inicio && aIniciar && (
            <li className="k-lista__item">
              <span className="k-lista__textos">
                <span className="k-lista__titulo">{prevista?.a_mao ? `${prevista.medicao} · ${fmtMesAno(aIniciar)}` : `${fmtMesAno(aIniciar)} · não iniciada`}</span>
                <span className="k-lista__apoio">{prevista ? "competência em trabalho, medição prevista" : "competência em trabalho, ainda sem medição"}</span>
              </span>
              {podeEditar && (
                <span className="k-lista__acao">
                  <Link className={`k-botao ${azul < 0 ? "k-botao--cheio" : "k-botao--contorno"} k-botao--pequeno`}
                    para={inicio.para} busca={inicio.busca} ir={ir}>
                    {!prevista?.a_mao && <IconeKit nome="somar" className="k-icone--16" />}{inicio.ato}
                  </Link>
                </span>
              )}
            </li>
          )}
          {visiveis.map((l, i) => {
            const m = porId.get(l.id);
            const n = l.passo.numero;
            const destino = { tela: "medicao" as const, obra: contratoId, id: l.id };
            const processo = l.com_quem === "orgao" ? processos.find(p => p.medicao_id === l.id) : undefined;
            const tom = tomDaParada(l.parada);
            return (
              <li className="k-lista__item" key={l.id}>
                <span className="k-lista__textos">
                  <Link className="k-lista__titulo" para={destino} secao={`passo-${n}`} ir={ir}>{m ? tituloMedicao(m as MedicaoBase) : l.titulo} · {fmtMesAno(l.competencia)}</Link>
                  <span className="k-texto k-num">{brl(l.valor_centavos)}</span>
                  <PassosBarra nome={PASSOS_MEDICAO[n - 1] ?? l.passo.nome} passo={n - 1} total={5} />
                  <Parada tom={tom}
                    dias={l.parada?.dias_uteis == null ? "Sem data da última movimentação" : l.parada.hoje ? "Movimentada hoje" : `Sem movimentação há ${dias(l.parada.dias_uteis)}`}
                    apoio={l.com_quem ? `Responsável: ${RESPONSAVEL[l.com_quem]}` : undefined} />
                  {abaixoDoPedido(m) && (
                    <span className="k-pilha k-pilha--linha k-pilha--1"><Selo tom="alerta" pequeno className="ob-selo--quebra">aprovado abaixo do solicitado</Selo></span>
                  )}
                </span>
                {l.com_quem === "lotufo" && l.acao && podeEditar && (
                  <span className="k-lista__acao">
                    <Link className={`k-botao ${i === azul ? "k-botao--cheio" : "k-botao--contorno"} k-botao--pequeno`} para={destino} secao={secaoDoAto(l.acao, n)} ir={ir}>
                      {ROTULO_DA_ACAO[l.acao]}
                    </Link>
                  </span>
                )}
                {processo && (
                  <span className="k-lista__acao ob-espera">
                    <Link className="k-link k-texto--pequeno" para={{ tela: "siga-processo", id: processo.id }} ir={ir}>Abrir o processo ›</Link>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {linhas.length > 4 && (
          <p className="k-texto"><Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "ficha" }} secao="medicoes" ir={ir}>+{linhas.length - 4} abertas na aba Medições</Link></p>
        )}
      </>
    );
  }
  const aguardando = dados && pagamento > 0 && !c.sem_fluxo_medicao ? (
    <p className="k-texto">
      <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "ficha" }} secao="medicoes" ir={ir}>
        {pagamento === 1 ? "1 aguardando pagamento" : `${pagamento} aguardando pagamento`} na aba Medições
      </Link>
    </p>
  ) : null;
  return (
    <section className="k-cartao" aria-labelledby="ob-t-vez">
      <CabecaCartao id="ob-t-vez" titulo="Medições em andamento" />
      {corpo}
      {aguardando}
      {u && (
        <div className="k-cartao__pe">
          <div>
            <p className="k-rotulo">Última recebida</p>
            <p className="k-texto">
              <Link className="k-link" para={{ tela: "medicao", obra: contratoId, id: u.id }} ir={ir}>{u.rotulo} · {fmtMesAno(u.competencia)}</Link>
              {" · "}{brl(u.valor_centavos)}{u.recebida_em ? ` · recebida em ${fmtDataPura(u.recebida_em.slice(0, 10))}` : ""}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

const CORTE_AVISOS = 8;

function LinhaAviso({ a, hoje, ir }: { a: AvisoDaObra; hoje: string; ir: Ir }) {
  const [tom, nivel] = SELO_DO_NIVEL[a.nivel] ?? SELO_DO_NIVEL.atencao;
  const idade = idadeDoAviso(a, hoje);
  const d = destinoDoAviso(a);
  return (
    <li className="k-lista__item">
      <span className="k-lista__textos">
        <span className="k-pilha k-pilha--linha k-pilha--2"><Selo tom={tom} pequeno>{nivel}</Selo>{idade && <span className="k-lista__apoio">{idade}</span>}</span>
        <span className="k-texto">{semObra(a).mensagem}</span>
      </span>
      {d && (
        <span className="k-lista__acao">
          <Link className="k-link k-link--icone" para={d.para} secao={d.secao} busca={d.busca} ir={ir}>Ver<IconeKit nome="direita" className="k-icone--16" /></Link>
        </span>
      )}
    </li>
  );
}

function Avisos({ contratoId, versao, hoje, ir }: Pick<Props, "contratoId" | "versao" | "hoje" | "ir">) {
  const { dados, tentar } = useBloco<{ avisos: AvisoDaObra[] }>(`/api/inicio?contrato_id=${contratoId}`, versao);
  const [todos, setTodos] = useState(false);
  const { nossos, doOrgao } = avisosDaLateral(dados?.avisos ?? [], contratoId);
  const n = nossos.length + doOrgao.length;
  const corte = !todos && n > CORTE_AVISOS ? CORTE_AVISOS : n;
  const vNossos = nossos.slice(0, corte), vOrgao = doOrgao.slice(0, Math.max(0, corte - vNossos.length));
  let corpo;
  if (dados === undefined) corpo = <Carregando rotulo="Carregando os avisos…" />;
  else if (dados === null) corpo = <Falha variante="compacta" aoTentar={tentar.agora} tentando={tentar.emCurso}>Não foi possível verificar os avisos.</Falha>;
  else if (!n) corpo = <Vazio>Nenhum aviso.</Vazio>;
  else {
    corpo = (
      <div className="k-pilha">
        {vNossos.length > 0 && (
          <div className="k-pilha k-pilha--3">
            <h3 className="k-rotulo k-rotulo--versalete">Ações pendentes <Contador>{nossos.length}</Contador></h3>
            <ul className="k-lista ob-lista--ato-embaixo">{vNossos.map((a, i) => <LinhaAviso key={i} a={a} hoje={hoje} ir={ir} />)}</ul>
          </div>
        )}
        {vOrgao.length > 0 && (
          <div className="k-pilha k-pilha--3">
            <h3 className="k-rotulo k-rotulo--versalete">Aguardando o órgão <Contador>{doOrgao.length}</Contador></h3>
            <ul className="k-lista ob-lista--ato-embaixo">{vOrgao.map((a, i) => <LinhaAviso key={i} a={a} hoje={hoje} ir={ir} />)}</ul>
          </div>
        )}
        {corte < n && <p className="k-texto"><button className="k-link" type="button" onClick={() => setTodos(true)}>Mostrar mais {n - corte}</button></p>}
      </div>
    );
  }
  return (
    <section className="k-cartao" aria-labelledby="ob-t-av">
      <CabecaCartao id="ob-t-av" titulo={dados && n ? `Avisos · ${n}` : "Avisos"} />
      {corpo}
    </section>
  );
}

function Documentos({ contratoId, podeEditar, versao, aoMudar, secao, ir }: Pick<Props, "contratoId" | "podeEditar" | "versao" | "aoMudar" | "secao" | "ir">) {
  const med = useBloco<Checklist>(`/api/contratos/${contratoId}/checklist-protocolo`, versao);
  const rea = useBloco<Checklist>(`/api/contratos/${contratoId}/checklist-protocolo?natureza=reajuste`, versao);
  const painel = useBloco<{ empresas: EmpresaDoc[] }>(podeEditar ? "/api/documentos" : null, versao);
  const anexar = useRef<AnexarRef>(null);
  const [naFila, setNaFila] = useState(0);
  const faltam = documentosQueFaltam(med.dados ?? null, rea.dados ?? null);
  const ids = new Set([...(med.dados?.itens ?? []), ...(rea.dados?.itens ?? [])].map(i => i.entidade_id));
  // a releitura que falha nao leva a janela do anexo junto, com os arquivos por salvar: valem as empresas da ultima leitura
  const conhecidas = useRef<EmpresaDoc[]>([]);
  if (painel.dados && ids.size) conhecidas.current = painel.dados.empresas.filter(e => ids.has(e.entidade_id));
  const empresas = conhecidas.current;
  const naturezas = [["Medição", med], ["Reajuste", rea]] as const;
  let corpo;
  if (med.dados === undefined || rea.dados === undefined) corpo = <Carregando rotulo="Verificando os documentos…" />;
  else if (med.dados === null && rea.dados === null) {
    corpo = <Falha variante="compacta" aoTentar={med.tentar.agora} tentando={med.tentar.emCurso || rea.tentar.emCurso}>Não foi possível ler os documentos.</Falha>;
  } else {
    corpo = (
      <div className="k-pilha k-pilha--4">
        {podeEditar && painel.dados === null && faltam.length > 0 && (
          <Falha variante="compacta" aoTentar={painel.tentar.agora} tentando={painel.tentar.emCurso}>Não foi possível preparar o Anexar.</Falha>
        )}
        <dl className="k-pares k-pares--linha">
          {naturezas.map(([nome, bloco]) => {
            const v = vereditoDaNatureza(bloco.dados ?? null);
            return (
              <div className="k-pares__par" key={nome}>
                <dt className="k-pares__rotulo k-texto--forte">{nome}</dt>
                <dd className="k-pares__valor">
                  {/* sem a leitura, um traco pareceria "nada falta" */}
                  {!v ? <Falha variante="compacta" aoTentar={bloco.tentar.agora} tentando={bloco.tentar.emCurso}>Não foi possível ler.</Falha>
                    : v.tom === "neutro" ? <span className="k-texto k-texto--pequeno k-texto-fraco">Sem exigência cadastrada</span>
                      : <Selo tom={v.tom} pequeno>{v.texto}</Selo>}
                </dd>
              </div>
            );
          })}
        </dl>
        {faltam.length > 0 && (
          <ul className="k-lista">
            {faltam.map(f => (
              <li className="k-lista__item" key={f.chave}>
                <span className="k-lista__textos">
                  <span className="k-lista__titulo">{f.documento} · {f.entidade}</span>
                  <span className="k-lista__apoio k-pilha k-pilha--linha k-pilha--1">
                    <span className="ob-quebra"><Prazo tom={f.tom} texto>{f.situacao}</Prazo></span><span>· {f.naturezas}</span>
                  </span>
                </span>
                {podeEditar && (
                  <span className="k-lista__acao">
                    <button className="k-botao k-botao--contorno k-botao--pequeno" type="button" disabled={!painel.dados}
                      aria-label={`Anexar ${f.documento} de ${f.entidade}`}
                      onClick={() => anexar.current?.escolher(f.tipo ?? undefined, f.entidade_id)}>
                      <IconeKit nome="clipe" className="k-icone--16" />Anexar
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <section className={`k-cartao${secao === "documentos" ? " ob-realce" : ""}`} id="documentos" aria-labelledby="ob-t-doc">
      <CabecaCartao id="ob-t-doc" titulo="Documentos para protocolar" />
      <div className="k-pilha k-pilha--4">
        <FilaPorSalvar n={naFila} aoReabrir={() => anexar.current?.escolher()} />
        {corpo}
      </div>
      <div className="k-cartao__pe"><Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "contrato" }} secao="exigencias" ir={ir}>Ver exigências do órgão ›</Link></div>
      {podeEditar && empresas.length > 0 && (
        <JanelaAnexo ref={anexar} empresas={empresas}
          aoGravar={async () => aoMudar()}
          aoFicarNaFila={setNaFila} />
      )}
    </section>
  );
}

function ProcessosNoSiga({ contratoId, processos, ir }: { contratoId: number; processos: ProcessoSiga[]; ir: Ir }) {
  if (!processos.length) return null;
  return (
    <section className="k-cartao" aria-labelledby="ob-t-siga">
      <CabecaCartao id="ob-t-siga" titulo={`Processos no SIGA · ${processos.length}`} />
      <ul className="k-lista ob-lista--icone-fixo">
        {processos.map(p => {
          const s = seloDoProcesso(p);
          return (
            <li className="k-lista__item" key={p.id}>
              <span className="k-lista__textos">
                <Link className="k-lista__titulo" para={{ tela: "siga-processo", id: p.id }} ir={ir}>{p.o_que_e}</Link>
                <span className="k-lista__apoio">{[p.setor, p.com_quem && `com ${p.com_quem}`].filter(Boolean).join(" · ")}</span>
                <span className="k-pilha k-pilha--linha k-pilha--1">
                  <Selo tom={s.tom} pequeno>{s.texto}</Selo>
                  {p.andou_na_ultima_leitura === false && p.caixa_entrada && <Selo tom="alerta" pequeno>não lido</Selo>}
                </span>
              </span>
              {p.link && (
                <span className="k-lista__acao">
                  <a className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" href={p.link} target="_blank" rel="noreferrer" aria-label="Abrir no site do SIGA">
                    <IconeKit nome="externo" />
                  </a>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="k-cartao__pe"><Link className="k-link" para={{ tela: "siga" }} busca={{ obra: String(contratoId) }} ir={ir}>Todos os processos da obra ›</Link></div>
    </section>
  );
}

export default function ObraLado(props: Props) {
  const { contratoId, verSiga, versao } = props;
  const siga = useBloco<PainelSiga>(verSiga ? "/api/siga" : null, versao);
  const processos = (siga.dados?.processos ?? []).filter(p => p.contrato_id === contratoId && !p.encerrado);
  return (
    <aside className="k-grade__lado k-pilha k-pilha--6" aria-label="Pendências da obra">
      <MedicoesEmAndamento {...props} processos={processos} />
      <Avisos contratoId={contratoId} versao={versao} hoje={props.hoje} ir={props.ir} />
      <Documentos {...props} />
      {verSiga && siga.dados === null ? (
        <section className="k-cartao" aria-labelledby="ob-t-siga">
          <CabecaCartao id="ob-t-siga" titulo="Processos no SIGA" />
          <Falha variante="compacta" aoTentar={siga.tentar.agora} tentando={siga.tentar.emCurso}>Não foi possível ler os processos do SIGA.</Falha>
        </section>
      ) : <ProcessosNoSiga contratoId={contratoId} processos={processos} ir={props.ir} />}
    </aside>
  );
}
