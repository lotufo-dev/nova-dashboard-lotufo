import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { type Aviso } from "./Alertas";
import { api, mensagemDeErro } from "./api";
import { guardandoOFoco } from "./foco";
import { Girador, IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { contratanteDaObra, ehDoContratante, mesesDoMedido, nomeDaObra, posicaoDe, type ObraLista } from "./listaObras";
import { brl } from "./Medicoes";
import { lembrar, useConferindo, useRelendo } from "./memoria";
import { useMensagem } from "./mensagemFlutuante";
import {
  buscaDoRecorte, casaBusca, casaFarol, casaTermina, csvDasObras, curto, emAbertoDe, estadoDe, faixaDoRanking, naSituacao,
  NOME_DO_ESTADO, nomeDoCsv, NOMES_FAROL, NOMES_ORDEM, NOMES_SITUACAO, NOMES_TERMINA, numerosDe, ordenar,
  PALAVRA_ANDAMENTO, RANKING, recorteDaBusca, type FarolDaObra, type FarolObra, type FiltroFarol, type Ordem, type Recorte,
  type Situacao, type Termina,
} from "./obrasDados";
import ObrasQdop from "./ObrasQdop";
import { CabecaOrdenavel, useDeslize, type OrdemColuna, type Sentido } from "./ordenacao";
import {
  AnuncioCarga, CabecaPagina, CartaoNumero, Chip, Chips, Contador, Dica, Esqueleto, EsqueletoLinhas, Falha, MaisAcoes, Procura, Seletor, Selo, TentarNovamente,
  type TomSelo,
} from "./pecasKit";
import { trocarBusca, type Busca, type Ir } from "./rota";
import { fmtDataPura, hojeLocal } from "./tempo";
import { andamento } from "./valores";
import "./ta-obras.css";

// A lista de Obras no kit (prototipo aprovado prototipos/obras/final-kit, 03/12/2026): uma pagina so', no lugar das
// quatro vistas e da pagina do contratante. No alto, os chips dos contratantes e a situacao; a faixa da carteira com
// seis numeros; os reajustes esperando apostilamento, recolhidos; e a tabela, agrupada por contratante com os
// subtotais, ou o ranking da carteira quando se ordena (decisao 4). Tudo na participacao da Lotufo, pelos numeros do
// servidor: `/api/contratos` (a posicao, o Em aberto do Financeiro, o andamento e o medido do mes) e `/api/diretoria`
// (o farol com os avisos, os reajustes e o tempo de pagamento de cada contratante). O estado mora no endereco.

type ReajusteObra = { contrato_id: number; obra: string; obra_numero?: string | null; competencias: number; valor_centavos: number };
type ObraPainel = { contrato_id: number; farol: FarolObra; motivos?: { tipo: string; nivel: string; texto: string }[] };
type Painel = {
  obras: ObraPainel[]; avisos: Aviso[];
  reajustes_apostilamento?: { competencias: number; valor_centavos: number; obras: ReajusteObra[] };
  prazo_pagamento?: Record<string, number>;
};

const TOM_FAROL: Record<Exclude<FarolObra, "verde">, { tom: TomSelo; palavra: string }> = {
  vermelho: { tom: "ruim", palavra: "Crítico" }, acao: { tom: "acao", palavra: "Ação" }, atencao: { tom: "alerta", palavra: "Atenção" },
};
const TOM_ANDAMENTO = { devagar: "ruim", atencao: "alerta", adiantada: "bom" } as const;
const ESCALA = 1.3;   // a barra vai ate' 130% do necessario; a marca do necessario fica em 1/1,3

const data = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");
const dias = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "dia" : "dias"}`;

/** Valor de carteira abreviado com o exato na dica (decisao 2); negativo em vermelho. */
function Valor({ centavos, extra }: { centavos: number; extra?: string }) {
  return (
    <Dica texto={`${brl(centavos)}${extra ?? ""}`}>
      <span className={`k-moeda k-moeda--abreviada${centavos < 0 ? " k-num k-num--negativo" : ""}`} tabIndex={0}>{curto(centavos)}</span>
    </Dica>
  );
}

function Progresso({ pct, rotulo }: { pct: number; rotulo: string }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="k-progresso" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p} aria-label="Executado">
      <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ "--k-progresso": `${p}%` } as CSSProperties} /></span>
      <span className="k-progresso__rotulo">{rotulo}</span>
    </div>
  );
}

function SeloFarol({ f }: { f: FarolDaObra | undefined }) {
  if (!f || f.farol === "verde") return null;
  const { tom, palavra } = TOM_FAROL[f.farol];
  return <Selo tom={tom} pequeno>{palavra}</Selo>;
}

/** O andamento na coluna: a barra com a marca do necessario e "Abaixo do ritmo · 63%"; fora da regua, o motivo. */
function Andamento({ o }: { o: ObraLista }) {
  const l = o.andamento?.leitura;
  const a = andamento(l);
  if (!a) {
    const e = estadoDe(o);
    const motivo = e === "paralisada" ? "Paralisada" : e === "encerramento" ? "Em encerramento" : e === "encerrada" ? "Encerrada"
      : (o.dias_execucao ?? 0) < 0 ? "Execução vencida"
      : l?.motivo === "prazo_no_fim" ? "Prazo no fim" : l?.motivo === "prorrogacao_pedida" ? "Prorrogação solicitada"
      : l?.motivo === "sem_medicao" && l.sem_medicao_desde ? `Sem medição desde ${l.sem_medicao_desde.slice(5, 7)}/${l.sem_medicao_desde.slice(0, 4)}`
      : (o.andamento?.necessario_centavos ?? 0) > 0 ? "Ainda sem medição" : "Sem cronograma";
    return <span className="k-tabela__sub">{motivo}</span>;
  }
  const r = o.andamento;
  const detalhe = r?.ritmo_centavos != null && r.necessario_centavos != null
    ? `${curto(r.ritmo_centavos)}/mês de ${curto(r.necessario_centavos)} necessários` : `${a.pct}% do necessário`;
  return (
    <Dica texto={detalhe}>
      <div className={`k-progresso k-progresso--${TOM_ANDAMENTO[a.leitura]} ob-andamento`} tabIndex={0} role="img"
        aria-label={`${PALAVRA_ANDAMENTO[a.leitura]}, ${a.pct}% do necessário: ${detalhe}`}>
        <span className="k-progresso__trilho" aria-hidden="true">
          <span className="k-progresso__barra" style={{ "--k-progresso": `${Math.min(a.pct, 130) / ESCALA}%` } as CSSProperties} />
          <span className="k-progresso__alvo" style={{ "--k-alvo": `${(100 / ESCALA).toFixed(2)}%` } as CSSProperties} />
        </span>
        <span className="k-progresso__rotulo"><b>{PALAVRA_ANDAMENTO[a.leitura]}</b> · {a.pct}%</span>
      </div>
    </Dica>
  );
}

function EmAberto({ centavos }: { centavos: number | null }) {
  if (centavos === null) {
    return <Dica texto="O valor em aberto ainda está em conferência com o RM"><span className="k-vazio-valor" tabIndex={0}>—</span></Dica>;
  }
  return centavos ? <Valor centavos={centavos} /> : <span className="k-vazio-valor" aria-label="Nenhum valor em aberto">—</span>;
}

function LinhaObra({ o, farol, ranking, comContratante, termina, ir }: {
  o: ObraLista; farol: FarolDaObra | undefined; ranking: boolean; comContratante: boolean; termina: boolean; ir: Ir;
}) {
  const e = estadoDe(o);
  const p = posicaoDe(o);
  const pct = p.vigente_centavos > 0 ? Math.floor((p.medido_centavos * 100) / p.vigente_centavos) : null;
  const critico = farol?.farol === "vermelho";
  const apoio: ReactNode[] = [];
  if (e === "paralisada") apoio.push(`paralisada desde ${data(o.paralisada_desde)}`);
  else {
    apoio.push(`execução até ${data(o.execucao_fim_vigente)}`);
    const d = o.dias_execucao;
    if (e !== "encerrada" && e !== "rescindida" && d != null) {
      if (d < 0) apoio.push(<span key="venceu" className={`k-prazo k-prazo--texto${critico ? " k-prazo--ruim" : ""}`}>venceu há {dias(-d)}</span>);
      else if (d <= 90) apoio.push(`em ${dias(d)}`);
    }
  }
  if (termina && o.vigencia_fim_vigente && o.dias_vigencia != null && e !== "encerrada"
    && (e === "paralisada" || o.dias_execucao == null || o.dias_vigencia < o.dias_execucao)) {
    const dv = o.dias_vigencia;
    apoio.push(<span key="vig" className={`k-prazo k-prazo--texto${critico ? " k-prazo--ruim" : ""}`}>vigência até {data(o.vigencia_fim_vigente)} · {dv < 0 ? `venceu há ${dias(-dv)}` : `em ${dias(dv)}`}</span>);
  }
  const l3 = [
    o.percentual_direito_bp != null && o.percentual_direito_bp < 10000 ? `Consórcio · participação de ${(o.percentual_direito_bp / 100).toLocaleString("pt-BR")}%` : null,
    o.orgao_sub,
  ].filter(Boolean).join(" · ");
  const a = andamento(o.andamento?.leitura);
  const motivos = farol?.motivos ?? [];
  const selos = [e !== "ativa" ? <Selo key="e" tom="neutro" pequeno>{NOME_DO_ESTADO[e]}</Selo> : null, <SeloFarol key="f" f={farol} />];
  return (
    <tr className="k-tabela__linha" data-deslize={o.id}>
      <th scope="row" className="k-tabela__principal">
        <Link className="k-tabela__titulo ob-obra" para={{ tela: "obra", id: o.id, aba: "ficha" }} ir={ir}>
          {o.obra_numero && <span className="k-tabela__numero">{o.obra_numero}</span>} {nomeDaObra(o).replace(new RegExp(`^${(o.obra_numero ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*·?\\s*`), "")}
        </Link>
        <span className="ob-farol-estreito" aria-hidden="true">
          <SeloFarol f={farol} />
          <span className="k-tabela__sub">{a ? <><b>{PALAVRA_ANDAMENTO[a.leitura]}</b> · {a.pct}%</> : null}</span>
        </span>
        <span className="k-tabela__sub">
          {ranking && comContratante && <><b className="k-tabela__forte">{contratanteDaObra(o)}</b> · </>}
          {apoio.map((x, i) => <span key={i}>{i > 0 && " · "}{x}</span>)}
        </span>
        {l3 && <span className="k-tabela__sub">{l3}</span>}
      </th>
      <td className="k-tabela__num"><div><Valor centavos={p.vigente_centavos} /></div></td>
      <td className="k-tabela__num">
        <div>{p.medido_centavos ? <Valor centavos={p.medido_centavos} /> : <span className="k-vazio-valor">R$ 0</span>}</div>
        {pct === null ? <span className="k-tabela__sub">—</span> : <Progresso pct={pct} rotulo={`${pct}%`} />}
      </td>
      <td className="k-tabela__num"><div><Valor centavos={p.saldo_centavos} /></div></td>
      <td><Andamento o={o} /></td>
      <td className="k-tabela__num"><div><EmAberto centavos={emAbertoDe(o)} /></div></td>
      <td>
        <div className="k-pilha k-pilha--1">
          {selos.some(Boolean) && <div className="k-pilha k-pilha--linha k-pilha--1">{selos}</div>}
          {motivos.length > 0 && (
            <div className="ob-aviso">
              <Dica texto={motivos[0].texto}><p className="ob-aviso__texto k-tabela__sub" tabIndex={0}>{motivos[0].texto}</p></Dica>
              {motivos.length > 1 && (
                <Link className="k-contador" para={{ tela: "obra", id: o.id, aba: "ficha" }} secao="avisos" ir={ir}
                  aria-label={`Mais ${motivos.length - 1} ${motivos.length === 2 ? "aviso" : "avisos"} da obra`}>+{motivos.length - 1}</Link>
              )}
            </div>
          )}
        </div>
      </td>
    </tr>
  );
}

function CabecalhoGrupo({ nome, chave, obras, farois, paga, aoCriticas, siga, ir }: {
  nome: string; chave: string | null; obras: ObraLista[]; farois: ReadonlyMap<number, FarolDaObra>; paga: number | undefined | null;
  aoCriticas: () => void; siga: boolean; ir: Ir;
}) {
  const n = numerosDe(obras);
  const pct = n.vigente > 0 ? Math.floor((n.medido * 100) / n.vigente) : null;
  const criticas = obras.filter(o => farois.get(o.id)?.farol === "vermelho").length;
  // Medicoes e SIGA recortam pelo nome do contratante (o da tabela); o Financeiro, pela chave (ou pelo nome)
  const porNome: Busca = { contratante: nome };
  const busca: Busca = chave ? { contratante: chave } : porNome;
  return (
    <tr className="k-tabela__grupo">
      <th scope="rowgroup" className="k-tabela__principal">
        <div className="k-pilha k-pilha--linha k-pilha--1"><span className="k-tabela__grupo-nome">{nome}</span><Contador>{obras.length}</Contador></div>
        <span className="k-tabela__grupo-linha2 ob-grupo__links">
          <Link className="k-link" para={{ tela: "medicoes" }} busca={porNome} ir={ir}>Medições ›</Link>
          <Link className="k-link" para={{ tela: "financeiro" }} busca={busca} ir={ir}>Em aberto ›</Link>
          {siga && <Link className="k-link" para={{ tela: "siga" }} busca={porNome} ir={ir}>Processos ›</Link>}
        </span>
      </th>
      <td className="k-tabela__num"><div><Valor centavos={n.vigente} /></div></td>
      <td className="k-tabela__num"><div><Valor centavos={n.medido} /></div>{pct !== null && <Progresso pct={pct} rotulo={`${pct}%`} />}</td>
      <td className="k-tabela__num"><div><Valor centavos={n.saldo} /></div></td>
      <td>{n.abaixo > 0 && <Selo tom="ruim" pequeno glifo={false}>{n.abaixo} de {n.comLeitura} abaixo do ritmo</Selo>}</td>
      <td className="k-tabela__num">
        <div><EmAberto centavos={n.emAberto} /></div>
        {paga !== undefined && (
          <Dica texto={paga === null ? "Menos de 5 recebimentos em 12 meses para calcular o tempo de pagamento"
            : "Tempo típico de pagamento deste contratante: terceiro quartil dos recebimentos dos últimos 12 meses"}>
            <span className="k-tabela__grupo-linha2" tabIndex={0}>paga em {paga === null ? <span className="k-vazio-valor">—</span> : dias(paga)}</span>
          </Dica>
        )}
      </td>
      <td>{criticas > 0 && <Selo tom="ruim" pequeno aoClicar={aoCriticas}>{criticas} {criticas === 1 ? "crítica" : "críticas"}</Selo>}</td>
    </tr>
  );
}

const COLUNAS = ["Obra", "Valor vigente", "Medido", "Saldo a executar", "Andamento", "Em aberto", "Situação"];
// #1010: a ordem que o clique no cabecalho de cada coluna pede (a Situacao nao ordena), e o sentido de cada ordem
const ORDEM_DA_COLUNA: (Ordem | null)[] = ["contratante", "vigente", "medido", "saldo", "andamento", "aberto", null];
const SENTIDO_DA_ORDEM: Record<Ordem, Sentido> = {
  contratante: "ascending", vigente: "descending", medido: "descending", saldo: "descending", andamento: "ascending", aberto: "descending", fim: "ascending",
};

function baixarTexto(texto: string, nome: string) {
  const url = URL.createObjectURL(new Blob([texto], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Exportar, em botoes ou, na tela estreita, num menu. O CSV e' montado com o que esta' na tela: fica desligado enquanto a
 *  lista de antes e' conferida (memoria.ts), para nao sair com o valor velho, e enquanto o farol nao chega (`esperaFarol`),
 *  para nao sair com as colunas dele vazias. O QDOP le o servidor. */
function Exportar({ esperaFarol, aoCsv, aoQdop }: { esperaFarol: boolean; aoCsv: () => void; aoQdop: () => void }) {
  const conferindo = useConferindo();
  return (
    <>
      <div className="k-botao-lista ob-acoes-largas">
        <button type="button" className="k-botao k-botao--contorno" disabled={conferindo && !esperaFarol} aria-busy={esperaFarol || undefined} aria-disabled={esperaFarol || undefined} onClick={aoCsv}>
          {esperaFarol ? <><Girador />Lendo o farol…</> : <><IconeKit nome="baixar" />Exportar CSV</>}
        </button>
        <button type="button" className="k-botao k-botao--contorno" onClick={aoQdop}><IconeKit nome="planilha" />Exportar QDOP</button>
      </div>
      <span className="ob-acoes-estreitas">
        <MaisAcoes rotulo="Exportar" soIcone itens={[
          { rotulo: "Exportar CSV", aoEscolher: aoCsv, desligado: esperaFarol || conferindo, motivo: esperaFarol ? "Lendo o farol…" : conferindo ? "Conferindo…" : undefined },
          { rotulo: "Exportar QDOP", aoEscolher: aoQdop },
        ]} />
      </span>
    </>
  );
}

/** `siga`: o perfil abre a tela SIGA (`ver_siga`, #829); sem ela, o grupo nao leva o link dos processos. */
export default function ObrasLista({ busca, siga = true, ir }: { busca: Busca; siga?: boolean; ir: Ir }) {
  const [lista, setLista] = useState<ObraLista[] | null | undefined>(() => lembrar<ObraLista[]>("/api/contratos"));
  const [erro, setErro] = useState("");
  const [painel, setPainel] = useState<Painel | null | undefined>(() => lembrar<Painel>("/api/diretoria"));
  const [tentativa, setTentativa] = useState(0);
  const [tentando, setTentando] = useState(false);
  const [reajAberto, setReajAberto] = useState(false);
  const [qdop, setQdop] = useState(false);
  const [bloco, vigiar] = useRelendo();
  const mensagem = useMensagem();

  useEffect(() => {
    let vivo = true;
    const obras = () => api<ObraLista[]>("/api/contratos").then(l => { if (vivo) setLista(l); })
      .catch(e => { if (vivo) { setLista(null); setErro(mensagemDeErro(e)); } })
      .finally(() => { if (vivo) setTentando(false); });
    if (lembrar("/api/contratos")) vigiar(obras); else void obras();
    return () => { vivo = false; };
  }, [tentativa, vigiar]);
  // o farol le a parte: o "Tentar novamente" dele nao rele a lista, que ja' esta' na tela
  const [tentandoFarol, setTentandoFarol] = useState(false);
  const [tentativaFarol, setTentativaFarol] = useState(0);
  useEffect(() => {
    let vivo = true;
    const farol = () => api<Painel>("/api/diretoria").then(p => { if (vivo) setPainel(p); }).catch(() => { if (vivo) setPainel(null); })
      .finally(() => { if (vivo) setTentandoFarol(false); });
    if (lembrar("/api/diretoria")) vigiar(farol); else void farol();
    return () => { vivo = false; };
  }, [tentativa, tentativaFarol, vigiar]);
  useEffect(() => { document.title = "Obras · grupolotufo"; }, []);

  const r = recorteDaBusca(busca);
  const deslize = useDeslize(r.ordem);
  const mudar = (m: Partial<Recorte>) => trocarBusca(buscaDoRecorte(m));
  const farois = useMemo(() => new Map<number, FarolDaObra>((painel?.obras ?? []).map(o => [o.contrato_id, { farol: o.farol, motivos: o.motivos ?? [] }])), [painel]);
  const semFarol = painel === null;

  const todas = useMemo(() => lista ?? [], [lista]);
  const chaves = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of todas) if (o.contratante_chave) m.set(o.contratante_chave, contratanteDaObra(o));
    return m;
  }, [todas]);
  // O filtro de antes da lista no kit (?c=SINFRA, ou o ?orgao= mais antigo) dizia o nome do contratante: quando a lista
  // chega, o endereco passa a levar a chave dele (?contratante=sinfra); o nome que nao e' de contratante some.
  const nomeAntigo = busca.c ?? busca.orgao;
  useEffect(() => {
    if (nomeAntigo === undefined || lista === undefined) return;
    const chave = nomeAntigo === "todas" ? undefined : (lista ?? []).find(o => ehDoContratante(o, nomeAntigo) && o.contratante_chave)?.contratante_chave;
    trocarBusca({ c: null, orgao: null, ...(chave && !busca.contratante ? { contratante: chave } : {}) });
  }, [nomeAntigo, lista, busca.contratante]);
  const contratanteValido = r.contratante && chaves.has(r.contratante) ? r.contratante : "";
  const doContratante = (o: ObraLista) => !contratanteValido || o.contratante_chave === contratanteValido;
  const naSit = todas.filter(o => naSituacao(o, r.situacao));
  const escopo = naSit.filter(doContratante);
  const casa = (o: ObraLista, sem?: "farol" | "termina") => casaBusca(o, r.q) && (sem === "farol" || semFarol || casaFarol(farois.get(o.id), r.farol))
    && (sem === "termina" || casaTermina(o, r.termina));
  const visiveis = escopo.filter(o => casa(o));
  const filtrando = !!(r.q || (r.farol && !semFarol) || r.termina);
  const nums = numerosDe(escopo);
  // o Em aberto e' o das obras a' vista, como o da linha do contratante; o das outras (a encerrada ainda pode ter nota em
  // aberto) vai embaixo, e os dois somados sao o do Financeiro, que recorta so' pelo contratante (tela aprovada em 03/12/2026)
  const inteiro = numerosDe(todas.filter(doContratante));
  if (inteiro.emAberto !== null) nums.emAberto ??= 0;
  const foraDaVista = (inteiro.emAberto ?? 0) - (nums.emAberto ?? 0);
  // o medido do mes e' o da carteira: a obra que mediu e ja' se encerrou esta' nele (o mesmo da Início)
  if (r.situacao === "andamento") nums.mes = inteiro.mes;
  const nomeCt = contratanteValido ? chaves.get(contratanteValido) ?? contratanteValido : null;
  const hoje = hojeLocal();

  // o farol le a parte: antes dele, a planilha sairia com a obra critica em branco, como a que esta' em dia
  const esperaFarol = painel === undefined;
  const exportarCsv = () => {
    if (esperaFarol) return;
    const nome = nomeDoCsv({ ...r, contratante: contratanteValido }, hoje);
    baixarTexto(csvDasObras(ordenar(visiveis, r.ordem === "contratante" ? "contratante" : r.ordem), semFarol ? null : farois), nome);
    mensagem(semFarol ? { titulo: `Baixado: ${nome}`, tom: "alerta", texto: "O farol não foi carregado: as colunas Farol e Aviso saíram como “não carregado”." }
      : { titulo: `Baixado: ${nome}` });
  };

  const caminho = nomeCt ? [{ rotulo: "Obras", para: { tela: "obras" as const } }, { rotulo: nomeCt }] : [{ rotulo: "Obras" }];
  const cabeca = (
    <CabecaPagina titulo="Obras" caminho={caminho} ir={ir}
      apoio="Valores na participação da Lotufo. Medições e boletins ficam no valor integral."
      acoes={lista ? <Exportar esperaFarol={esperaFarol} aoCsv={exportarCsv} aoQdop={() => setQdop(true)} /> : undefined} />
  );

  if (lista === null) {
    return (
      <div className="k-pilha k-pilha--6">
        {cabeca}
        <div className="k-cartao"><Falha variante="corpo" titulo="Não foi possível carregar as obras." tentando={tentando}
          aoTentar={() => { setTentando(true); setTentativa(n => n + 1); }}>{erro}</Falha></div>
      </div>
    );
  }
  if (lista === undefined) {
    // a forma da tela enquanto a lista nao chega (#1007): os filtros, a faixa dos seis numeros e a tabela com o
    // cabecalho de verdade, nas medidas finais, para nada pular quando as obras chegam
    return (
      <div className="k-pilha k-pilha--6">
        {cabeca}
        <AnuncioCarga rotulo="Carregando as obras…" />
        <div className="k-pilha k-pilha--linha k-pilha--separada ob-escopo k-esqueleto-espera" aria-hidden="true">
          <div className="k-pilha k-pilha--linha k-pilha--2"><Esqueleto forma="botao" /><Esqueleto forma="botao" /><Esqueleto forma="botao" /></div>
          <Esqueleto forma="botao" />
        </div>
        <section className="k-cartao k-cartao--sem-recuo k-numeros k-numeros--6 ob-faixa" aria-busy="true">
          <div className="k-numeros__grade">
            {["Valor vigente", "Medido", "Saldo a executar", "Em aberto", "Medido no mês", "Obras abaixo do ritmo"].map(rot => (
              <CartaoNumero key={rot} solto={false} carregando rotulo={rot} valor="" />
            ))}
          </div>
        </section>
        <section className="k-cartao k-cartao--sem-recuo ob-lista k-esqueleto-espera" aria-busy="true">
          <div className="k-cartao__cabeca"><div className="k-cartao__titulos"><Esqueleto forma="titulo" /></div></div>
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--coluna-presa ob-tabela">
              <colgroup><col className="ob-col-obra" /><col className="ob-col-vig" /><col className="ob-col-med" /><col className="ob-col-sal" /><col className="ob-col-and" /><col className="ob-col-ab" /><col className="ob-col-sit" /></colgroup>
              <thead className="k-tabela__cabeca"><tr>{COLUNAS.map((c, i) => (
                <th key={c} scope="col" className={i === 0 ? "k-tabela__principal" : [1, 2, 3, 5].includes(i) ? "k-tabela__num" : undefined}>{c}</th>
              ))}</tr></thead>
              <EsqueletoLinhas linhas={8} colunas={COLUNAS.length} numericas={[1, 2, 3, 5]} />
            </table>
          </div>
        </section>
      </div>
    );
  }

  // ---------------------------------------------------------------- escopo: chips por contratante e a situacao
  const somaVig = (chave: string) => naSit.filter(o => o.contratante_chave === chave).reduce((s, o) => s + posicaoDe(o).vigente_centavos, 0);
  const cts = [...chaves.keys()].sort((a, b) => somaVig(b) - somaVig(a) || (chaves.get(a) ?? a).localeCompare(chaves.get(b) ?? b, "pt-BR"));
  const daSituacao = todas.filter(doContratante);
  const opcoesSit = (Object.keys(NOMES_SITUACAO) as Situacao[]).map(v => ({ valor: v, texto: NOMES_SITUACAO[v], contagem: daSituacao.filter(o => naSituacao(o, v)).length }));

  // ---------------------------------------------------------------- faixa
  const mm = nums.mes;
  const meses = mm ? mesesDoMedido({ competencia: mm.competencia, valor_centavos: mm.valor, referencia_competencia: mm.referencia, referencia_centavos: mm.valorReferencia }) : null;
  let celMes: ReactNode = <span className="k-vazio-valor">—</span>, apoioMes: ReactNode = "sem medição";
  if (mm && meses) {
    if (mm.medidas < mm.esperadas) {
      celMes = <Valor centavos={mm.valor} />;
      apoioMes = (
        <Link className="k-link" para={{ tela: "medicoes", aba: "mes" }} busca={{ competencia: mm.competencia, ...(nomeCt ? { contratante: nomeCt } : {}) }} ir={ir}>
          {mm.medidas} de {mm.esperadas} obras medidas ›
        </Link>
      );
    } else if (mm.valor > 0) {
      celMes = <Valor centavos={mm.valor} />;
      const ref = mm.valorReferencia;
      if (ref === null || !meses.referencia) apoioMes = "sem competência de referência";
      else if (ref > 0) {
        const v = ((mm.valor - ref) / ref) * 100;
        const refTxt = <span className="k-variacao__ref">sobre {meses.referencia.extenso}</span>;
        apoioMes = Math.abs(v) <= 2
          ? <span className="k-variacao k-variacao--pequena"><Selo tom="neutro" pequeno className="k-variacao__selo">estável</Selo>{refTxt}</span>
          : (
            <span className="k-variacao k-variacao--pequena">
              <span className={`k-selo k-selo--${v > 0 ? "bom" : "ruim"} k-selo--pequeno k-selo--glifo k-variacao__selo`}>
                <IconeKit nome={v > 0 ? "sobe" : "desce"} /><span className="k-so-leitor">{v > 0 ? "subiu " : "caiu "}</span>
                {Math.abs(v).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
              </span>{refTxt}
            </span>
          );
      }
    }
  }
  const pctCarteira = nums.vigente > 0 ? Math.floor((nums.medido * 100) / nums.vigente) : null;
  const dicaSemLeitura = "Sem leitura de andamento: prazo no fim, prorrogação solicitada, sem medição recente, paralisada, execução vencida, em encerramento, ainda sem medição ou sem cronograma. No ranking, as paralisadas e as de execução vencida aparecem no alto; as demais, no fim.";
  const faixa = (
    <section className="k-cartao k-cartao--sem-recuo k-numeros k-numeros--6 ob-faixa" aria-label="Números da carteira, na participação da Lotufo">
      <div className="k-numeros__grade">
        <div className="k-numero"><span className="k-numero__rotulo">Valor vigente</span><span className="k-numero__valor"><Valor centavos={nums.vigente} /></span>
          <span className="k-numero__apoio">{escopo.length} {escopo.length === 1 ? "obra" : "obras"}</span></div>
        <div className="k-numero"><span className="k-numero__rotulo">Medido</span><span className="k-numero__valor"><Valor centavos={nums.medido} /></span>
          {pctCarteira === null ? <span className="k-numero__apoio">—</span> : <Progresso pct={pctCarteira} rotulo={`${pctCarteira}% executado`} />}</div>
        <div className="k-numero"><span className="k-numero__rotulo">Saldo a executar</span><span className="k-numero__valor"><Valor centavos={nums.saldo} /></span></div>
        <div className="k-numero"><span className="k-numero__rotulo">Em aberto</span>
          <span className="k-numero__valor">
            <Link className={`ob-numero-link${nums.emAberto ? " k-moeda k-moeda--abreviada" : " k-vazio-valor"}`} para={{ tela: "financeiro" }}
              busca={contratanteValido ? { contratante: contratanteValido } : undefined} ir={ir}
              aria-label={nums.emAberto === null ? "Em aberto não liberado: em conferência com o RM. Abrir o Financeiro"
                : `Em aberto ${brl(nums.emAberto ?? 0)}. Abrir o Financeiro`}>
              {nums.emAberto ? curto(nums.emAberto) : "—"}
            </Link>
          </span>
          {nums.emAberto === null && <span className="k-numero__apoio">em conferência com o RM</span>}
          {foraDaVista !== 0 && (
            <span className="k-numero__apoio"><button type="button" className="k-link" onClick={guardandoOFoco(() => mudar({ situacao: "todas" }))}>
              {foraDaVista > 0 ? "+ " : ""}{curto(foraDaVista)} em {r.situacao === "andamento" ? "encerradas" : "outras situações"}
            </button></span>
          )}
        </div>
        <div className="k-numero"><span className="k-numero__rotulo">Medido em {meses?.extenso ?? "—"}</span><span className="k-numero__valor">{celMes}</span><span className="k-numero__apoio">{apoioMes}</span></div>
        {nums.comLeitura > 0 ? (
          <button type="button" className="k-numero k-numero--porta ob-numero-porta" aria-pressed={r.ordem === "andamento"} onClick={() => mudar({ ordem: "andamento" })}
            aria-label={`${nums.abaixo} de ${nums.comLeitura} obras abaixo do ritmo${nums.semLeitura ? `, ${nums.semLeitura} sem leitura de andamento` : ""}. Ordenar por andamento`}>
            <span className="k-numero__rotulo">Obras abaixo do ritmo <IconeKit nome="direita" className="k-icone--16" /></span>
            <span className="k-numero__valor">{nums.abaixo} <span className="k-numero__unidade">de {nums.comLeitura}</span></span>
            {nums.semLeitura > 0 && <span className="k-numero__apoio" title={dicaSemLeitura}>{nums.semLeitura} sem leitura</span>}
          </button>
        ) : (
          <div className="k-numero k-numero--sem-dado"><span className="k-numero__rotulo">Obras abaixo do ritmo</span><span className="k-numero__valor"><span className="k-vazio-valor">—</span></span>
            {nums.semLeitura > 0 && <span className="k-numero__apoio" title={dicaSemLeitura}>{nums.semLeitura} sem leitura</span>}</div>
        )}
      </div>
    </section>
  );

  // ---------------------------------------------------------------- reajustes
  const idsEscopo = new Set(escopo.map(o => o.id));
  const reaj = (painel?.reajustes_apostilamento?.obras ?? []).filter(x => idsEscopo.has(x.contrato_id)).sort((a, b) => b.valor_centavos - a.valor_centavos);
  const totReaj = reaj.reduce((s, x) => s + x.valor_centavos, 0);
  const reajustes = reaj.length > 0 && (
    <section className="k-cartao k-cartao--sem-recuo ob-reajustes">
      <button type="button" className="ob-reajustes__botao" aria-expanded={reajAberto} aria-controls="ob-reajustes-corpo" onClick={() => setReajAberto(v => !v)}>
        <IconeKit nome={reajAberto ? "baixo" : "direita"} className="k-icone--16" />
        <span className="k-titulo-bloco k-titulo-bloco--pequeno">Reajustes aguardando apostilamento</span>
        <Selo tom="alerta" pequeno glifo={false}>{reaj.length} {reaj.length === 1 ? "obra" : "obras"}</Selo>
        <span className="ob-reajustes__total"><span className="k-rotulo">medido na participação</span><span className="k-moeda k-tabela__forte">{curto(totReaj)}</span></span>
      </button>
      {reajAberto && (
        <div className="k-cartao__rolagem" id="ob-reajustes-corpo">
          <table className="k-tabela k-tabela--compacta">
            <thead className="k-tabela__cabeca"><tr><th scope="col">Obra</th><th scope="col">Competências</th><th scope="col" className="k-tabela__num">Medido</th></tr></thead>
            <tbody>
              {reaj.map(x => (
                <tr key={x.contrato_id} className="k-tabela__linha">
                  <th scope="row"><Link className="k-tabela__titulo" para={{ tela: "obra", id: x.contrato_id, aba: "prazos" }} secao="reajuste" ir={ir}>{x.obra}</Link></th>
                  <td>{x.competencias}</td>
                  <td className="k-tabela__num"><Valor centavos={x.valor_centavos} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot className="k-tabela__pe"><tr><th scope="row">Total</th><td /><td className="k-tabela__num"><Valor centavos={totReaj} /></td></tr></tfoot>
          </table>
        </div>
      )}
    </section>
  );

  // ---------------------------------------------------------------- tabela
  const baseFarol = escopo.filter(o => casa(o, "farol"));
  const baseTermina = escopo.filter(o => casa(o, "termina"));
  // o Seletor do kit le "" como "sem escolha": a opcao padrao vai com um valor proprio ("todos", "qualquer")
  const opcoesFarol = (Object.keys(NOMES_FAROL) as FiltroFarol[]).map(v => ({ valor: v || "todos", texto: NOMES_FAROL[v], contagem: baseFarol.filter(o => casaFarol(farois.get(o.id), v)).length }));
  const opcoesTermina = (Object.keys(NOMES_TERMINA) as Termina[]).map(v => ({ valor: v || "qualquer", texto: NOMES_TERMINA[v], contagem: baseTermina.filter(o => casaTermina(o, v)).length }));
  const opcoesOrdem = (Object.keys(NOMES_ORDEM) as Ordem[]).filter(v => v !== "aberto" || nums.emAberto !== null).map(v => ({ valor: v, texto: NOMES_ORDEM[v] }));
  const ranking = r.ordem !== "contratante";
  // o cabecalho ordena pelas mesmas ordens do seletor, cada uma no sentido dela; clicar de novo volta a' padrao
  const ordemDaColuna: OrdemColuna = { coluna: r.ordem, sentido: SENTIDO_DA_ORDEM[r.ordem] };
  const limpar = () => mudar({ q: "", farol: "", termina: "" });
  const conta = filtrando ? `${visiveis.length} de ${escopo.length} ${escopo.length === 1 ? "obra" : "obras"}` : `${escopo.length} ${escopo.length === 1 ? "obra" : "obras"}`;

  const linhas = (obras: ObraLista[]) => {
    const ord = ordenar(obras, ranking ? r.ordem : "contratante");
    const out: ReactNode[] = [];
    let faixaAtual: number | null = null;
    const temTopo = ord.some(o => faixaDoRanking(o) === -1);
    for (const o of ord) {
      const f = faixaDoRanking(o);
      if (r.ordem === "andamento" && f !== faixaAtual && (f !== 0 || temTopo)) {
        out.push(
          <tr key={`sep${f}`} className="k-tabela__grupo ob-linha-inteira">
            <th colSpan={7} scope="rowgroup"><div className="ob-presa"><span className="k-texto k-texto--pequeno k-texto--forte">{RANKING[f](ord.filter(x => faixaDoRanking(x) === f).length)}</span></div></th>
          </tr>,
        );
      }
      faixaAtual = f;
      out.push(<LinhaObra key={o.id} o={o} farol={semFarol ? undefined : farois.get(o.id)} ranking={ranking} comContratante={!contratanteValido} termina={!!r.termina} ir={ir} />);
    }
    return out;
  };

  let corpo: ReactNode;
  if (visiveis.length === 0) {
    corpo = (
      <tbody>
        <tr className="k-tabela__vazia ob-linha-inteira"><td colSpan={7}>
          <div className="k-vazio k-vazio--tabela k-vazio--filtro ob-presa">
            <p className="k-vazio__texto">{filtrando ? "Nenhuma obra com esses filtros." : "Nenhuma obra nesta situação."}</p>
            {filtrando && <div className="k-vazio__acoes"><button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={guardandoOFoco(limpar)}><IconeKit nome="x" />Limpar filtros</button></div>}
          </div>
        </td></tr>
      </tbody>
    );
  } else if (ranking && !contratanteValido) {
    corpo = <tbody>{linhas(visiveis)}</tbody>;
  } else {
    const grupos = [...new Set(visiveis.map(contratanteDaObra))]
      .map(nome => ({ nome, obras: visiveis.filter(o => contratanteDaObra(o) === nome) }))
      .map(g => ({ ...g, chave: g.obras.find(o => o.contratante_chave)?.contratante_chave ?? null }))
      .sort((a, b) => numerosDe(b.obras).vigente - numerosDe(a.obras).vigente || a.nome.localeCompare(b.nome, "pt-BR"));
    corpo = grupos.map(g => (
      <tbody key={g.nome}>
        <CabecalhoGrupo nome={g.nome} chave={g.chave} obras={g.obras} farois={farois} siga={siga} ir={ir}
          paga={semFarol || !painel ? undefined : painel.prazo_pagamento?.[g.nome] ?? null}
          aoCriticas={() => mudar({ contratante: g.chave ?? "", farol: "critico" })} />
        {linhas(g.obras)}
      </tbody>
    ));
  }

  const tabela = (
    <section className="k-cartao k-cartao--sem-recuo ob-lista" aria-label="Tabela de obras">
      <div className="k-cartao__cabeca">
        <div className="k-cartao__titulos">
          <div className="k-cartao__titulo-linha">
            <h2 className="k-titulo-cartao" aria-live="polite">{conta}</h2>
            {filtrando && <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" onClick={guardandoOFoco(limpar)}>Limpar filtros</button>}
          </div>
          {r.situacao !== "andamento" && (
            <p className="k-apoio k-apoio--pequeno">Situação: {NOMES_SITUACAO[r.situacao]} · <button type="button" className="k-link" onClick={() => mudar({ situacao: "andamento" })}>voltar a Em andamento</button></p>
          )}
        </div>
        <div className="k-cartao__acoes">
          <span className="ob-busca"><Procura valor={r.q} aoMudar={q => mudar({ q })} rotulo="Buscar nesta lista por nº, nome ou contratante" espera="Buscar por nº, nome ou contratante…" /></span>
          <Seletor rotulo="Farol" prefixo="Farol:" opcoes={opcoesFarol} valor={semFarol ? "todos" : r.farol || "todos"} desligado={semFarol} aoMudar={v => mudar({ farol: (v === "todos" ? "" : v) as FiltroFarol })} />
          <Seletor rotulo="Termina em" prefixo="Termina em:" opcoes={opcoesTermina} valor={r.termina || "qualquer"} aoMudar={v => mudar({ termina: (v === "qualquer" ? "" : v) as Termina })} />
          <Seletor rotulo="Ordenar" prefixo="Ordenar:" opcoes={opcoesOrdem} valor={r.ordem} aoMudar={v => mudar({ ordem: v as Ordem })} />
        </div>
      </div>
      <div className="k-cartao__rolagem">
        <table ref={deslize} className="k-tabela k-tabela--coluna-presa ob-tabela">
          <colgroup><col className="ob-col-obra" /><col className="ob-col-vig" /><col className="ob-col-med" /><col className="ob-col-sal" /><col className="ob-col-and" /><col className="ob-col-ab" /><col className="ob-col-sit" /></colgroup>
          <thead className="k-tabela__cabeca"><tr>{COLUNAS.map((c, i) => {
            const classe = i === 0 ? "k-tabela__principal" : undefined;
            const numero = [1, 2, 3, 5].includes(i);
            const o = ORDEM_DA_COLUNA[i];
            if (!o || (o === "aberto" && nums.emAberto === null)) return <th key={c} scope="col" className={classe ?? (numero ? "k-tabela__num" : undefined)}>{c}</th>;
            return <CabecaOrdenavel key={c} coluna={o} rotulo={c} numero={numero} className={classe} inicial={SENTIDO_DA_ORDEM[o]}
              ordem={ordemDaColuna} aoOrdenar={x => mudar({ ordem: x && x.coluna !== r.ordem ? x.coluna as Ordem : "contratante" })} />;
          })}</tr></thead>
          {corpo}
        </table>
      </div>
    </section>
  );

  return (
    <div className="k-pilha k-pilha--6" ref={bloco}>
      {cabeca}
      {r.contratante && !contratanteValido && <div className="k-aviso k-aviso--info" role="status"><IconeKit nome="info" className="k-aviso__icone" /><p className="k-aviso__titulo">Contratante não encontrado; a lista mostra todos.</p></div>}
      {semFarol && <div className="k-aviso k-aviso--alerta" role="alert"><IconeKit nome="alerta" className="k-aviso__icone" /><p className="k-aviso__titulo">O farol não foi carregado; Farol e Situação ficam sem os avisos.</p><div className="k-aviso__acoes"><TentarNovamente tentando={tentandoFarol} aoTentar={() => { setTentandoFarol(true); setTentativaFarol(n => n + 1); }} /></div></div>}
      <div className="k-pilha k-pilha--linha k-pilha--separada ob-escopo">
        <Chips rotulo="Contratante">
          <Chip rotulo="Todos" contagem={naSit.length} ligado={!contratanteValido} aoAlternar={() => mudar({ contratante: "" })} />
          {cts.map(c => {
            const n = naSit.filter(o => o.contratante_chave === c).length;
            if (!n && contratanteValido !== c) return null;
            return <Chip key={c} rotulo={chaves.get(c) ?? c} contagem={n} ligado={contratanteValido === c} aoAlternar={() => mudar({ contratante: contratanteValido === c ? "" : c })} />;
          })}
        </Chips>
        <Seletor rotulo="Situação do contrato" prefixo="Situação:" opcoes={opcoesSit} valor={r.situacao} aoMudar={v => mudar({ situacao: v as Situacao })} />
      </div>
      {faixa}
      {reajustes}
      {tabela}
      {qdop && <ObrasQdop aoFechar={() => setQdop(false)} />}
    </div>
  );
}
