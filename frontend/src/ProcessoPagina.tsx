import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiErro, LIMITE_SIGA, mensagemDeErro } from "./api";
import { copiarTexto } from "./documentosDados";
import { ROTULO_DA_ACAO, type Acao } from "./filaMedicoes";
import { Girador, IconeKit, type NomeIconeKit } from "./iconesKit";
import { Link } from "./Link";
import { nomeDaObra, type ObraLista } from "./listaObras";
import { ROTULO_ESTADO } from "./Medicoes";
import { useMensagem } from "./mensagemFlutuante";
import { useNomesDoCaminho } from "./nomesDoCaminho";
import { AnuncioCarga, Aviso, CabecaCartao, Chip, Chips, Dica, Esqueleto, Janela, MaisAcoes, Pares, type ItemMenu, type Par } from "./pecasKit";
import type { Busca, Ir } from "./rota";
import {
  buscaDaListaSiga, CATEGORIAS, contagemPorTipo, detalheDoEvento, diasUteis, ehEntradaNoSetorAtual, filtrarLinhaDoTempo, filtrosDaBusca, fimNoSiga, motivoDaLeituraPerdida, naoLidoDe,
  passoDaMedicao, previaDoNome, rotaDaMovimentacao, rotuloDoDia, seloDoProcesso, situacaoDoBotao, textoDoAviso, tituloDoEvento,
  tituloDoProcesso, TIPOS, volumeDe, type Categoria, type DetalheProcesso, type MedicaoDaObraSiga, type MedicaoDoProcesso,
  type Movimentacao, type ProcessoDetalhe, type TipoMovimentacao,
} from "./siga";
import { diaLocal, fmtData, fmtHora, fmtMesAno, hojeLocal } from "./tempo";
import "./ta-processo.css";

// A pagina de um processo do SIGA (04/12/2026, prototipo aprovado processo/final-kit), em /siga/processos/:id: onde o
// processo esta' (setor, com quem, ha' quanto tempo), o que falta decidir (medicao proposta, categoria sugerida ou a
// conferir), o cartao Processo (categoria, obra, medicao com o passo e a acao pendente, nome no SIGA) e as movimentacoes
// em linha do tempo, por dia, com filtro por tipo e busca. Quem edita cadastros vincula, corrige, encerra e reabre; a
// diretoria so' le. Tudo vem de GET /api/siga/processos/:id.

const RELER_COM_ROBO_MS = 5_000;
const PRIMEIRAS = 15;
const PASSO_LISTA = 30;

type Janelas = { tipo: "categoria"; origem: "confirmar" | "corrigir" | "ligar"; categoria?: Categoria } | { tipo: "encerrar" } | { tipo: "desfazer" };

const rotuloCategoria = (c: Categoria | null | undefined) => CATEGORIAS.find(x => x.categoria === c)?.rotulo ?? "";
const ehHoje = (iso: string | null | undefined) => !!iso && diaLocal(iso) === hojeLocal();
/** "hoje às 11:00" ou "em 28/11/2026 às 16:40" */
const lidoQuando = (iso: string) => (ehHoje(iso) ? `hoje às ${fmtHora(iso)}` : `em ${fmtData(iso)} às ${fmtHora(iso)}`);

/** A frase da dica do trecho SIGA: para que lista ele volta. */
function textoDaVolta(busca: Busca): string {
  const f = filtrosDaBusca(busca);
  if (!f.categoria && !f.contratantes.length && f.obra === null && !f.semObra && !f.situacao) return "Volta à lista do SIGA";
  const partes = [f.categoria ? rotuloCategoria(f.categoria) : "todas as categorias",
    f.semObra ? "sem obra vinculada" : f.contratantes.length ? f.contratantes.join(", ") : "todos os contratantes",
    f.obra !== null ? "uma obra" : "todas as obras"];
  return `Volta à lista com ${partes.join(" · ")}`;
}

function Botao({ rotulo, aoClicar, cheio, pequeno, icone, agindo, rotuloAgindo, desligado, foco }: {
  rotulo: string; aoClicar: () => void; cheio?: boolean; pequeno?: boolean; icone?: NomeIconeKit; agindo?: boolean; rotuloAgindo?: string;
  desligado?: boolean; foco?: string;
}) {
  return (
    <button type="button" className={`k-botao ${cheio ? "k-botao--cheio" : "k-botao--contorno"}${pequeno ? " k-botao--pequeno" : ""}`}
      aria-busy={agindo || undefined} aria-disabled={agindo || undefined} disabled={desligado} data-foco={foco}
      onClick={() => { if (!agindo) aoClicar(); }}>
      {agindo ? <><Girador />{rotuloAgindo}</> : <>{icone && <IconeKit nome={icone} />}{rotulo}</>}
    </button>
  );
}

/** O aviso com mais de um paragrafo (o Aviso do kit tem um so'). */
function AvisoLongo({ tom, titulo, textos, acoes }: { tom: "info" | "alerta"; titulo: string; textos: ReactNode[]; acoes?: ReactNode }) {
  return (
    <div className={`k-aviso k-aviso--${tom} processo-aviso`} role="status">
      <IconeKit nome={tom === "info" ? "info" : "alerta"} className="k-aviso__icone" />
      <p className="k-aviso__titulo">{titulo}</p>
      {textos.map((t, i) => <p key={i} className="k-aviso__texto">{t}</p>)}
      {acoes && <div className="k-aviso__acoes">{acoes}</div>}
    </div>
  );
}

/** O trecho SIGA acima do titulo, que volta para a lista com os filtros de onde se veio. */
function CaminhoDaPagina({ ir }: { ir: Ir }) {
  const busca = buscaDaListaSiga();
  return (
    <nav className="k-caminho" aria-label="Caminho">
      <ol className="k-caminho__lista">
        <li className="k-caminho__trecho k-caminho__trecho--volta">
          <IconeKit nome="esquerda" className="k-icone--16 k-caminho__voltar" />
          <Dica texto={textoDaVolta(busca)} posicao="baixo" alinhar="inicio">
            <Link className="k-caminho__link" para={{ tela: "siga" }} busca={busca} ir={ir}>SIGA</Link>
          </Dica>
        </li>
      </ol>
    </nav>
  );
}

function Cabeca({ ir, titulo, numero }: { ir: Ir; titulo: string; numero?: string | null }) {
  const [copia, setCopia] = useState<"feita" | "falhou" | null>(null);
  useEffect(() => {
    if (!copia) return;
    const t = window.setTimeout(() => setCopia(null), copia === "feita" ? 1500 : 6000);
    return () => window.clearTimeout(t);
  }, [copia]);
  const mostraNumero = numero && !titulo.includes(numero);
  return (
    <div className="k-cabeca-pagina">
      <CaminhoDaPagina ir={ir} />
      <div className="k-cabeca-pagina__linha"><div className="k-cabeca-pagina__textos">
        <h1 className="k-titulo-pagina">{titulo}{mostraNumero && <>
          {" "}<span className="k-cabeca-pagina__complemento">· nº {numero}</span>
          <span className="k-dica k-dica--baixo processo-copiar" data-estado={copia ? "aberto" : undefined}>
            <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-dica__gatilho" aria-label={`Copiar o nº ${numero}`}
              onClick={() => { void copiarTexto(numero).then(ok => setCopia(ok ? "feita" : "falhou")); }}>
              <IconeKit nome="copiar" className="k-icone--16" />
            </button>
            {copia && <span className="k-dica__texto" role="status">{copia === "feita" ? "Copiado" : "Não foi possível copiar: selecione o número"}</span>}
          </span>
        </>}</h1>
      </div></div>
    </div>
  );
}

/* -------------------------------------------------------------------------------------------------- linha do tempo */

function ItemDaLinha({ p, m }: { p: ProcessoDetalhe; m: Movimentacao }) {
  const claro = m.tipo === "marcacao";
  const entrada = !p.encerrado && ehEntradaNoSetorAtual(p, m);
  const { de, para } = rotaDaMovimentacao(m);
  const doc = detalheDoEvento(m.evento);
  const evento = tituloDoEvento(m.evento);
  return (
    <li className={`k-linha-tempo__item${claro ? " k-linha-tempo__item--claro" : ""}${entrada ? " k-linha-tempo__item--destaque" : ""}${m.nova ? " processo-tl__nova" : ""}`}>
      <span className="k-linha-tempo__marca"><span className="k-linha-tempo__bola" title={evento}><IconeKit nome={m.tipo} /></span><span className="k-linha-tempo__fio" /></span>
      <div className="k-linha-tempo__texto">
        <div className="k-linha-tempo__linha">
          <time className="k-linha-tempo__hora" dateTime={m.data}>{fmtHora(m.data)}</time>
          <span className="k-linha-tempo__evento">{evento}</span>
          <span className="k-linha-tempo__rota">{de || "—"}{para && <>{" "}<IconeKit nome="transferencia" className="k-linha-tempo__para" /><span className="k-so-leitor">para</span> {para}</>}</span>
          {entrada && <span className="k-selo k-selo--pequeno k-selo--info">Entrada no setor atual</span>}
          {claro && <span className="k-selo k-selo--pequeno k-selo--neutro">não entra na contagem de dias</span>}
          {m.nova && <span className="k-selo k-selo--pequeno k-selo--bom">Nova</span>}
        </div>
        {doc && <p className="k-linha-tempo__detalhe">{doc}</p>}
      </div>
    </li>
  );
}

function Movimentacoes({ p, dados, podeLer, aoPedir, pedindo, naoLido }: {
  p: ProcessoDetalhe; dados: DetalheProcesso; podeLer: boolean; aoPedir: () => void; pedindo: boolean; naoLido: boolean;
}) {
  const [tipo, setTipo] = useState<TipoMovimentacao | null>(null);
  const [texto, setTexto] = useState("");
  const [mostrando, setMostrando] = useState(PRIMEIRAS);
  const movs = p.movimentacoes;
  const daBusca = useMemo(() => filtrarLinhaDoTempo(movs, null, texto), [movs, texto]);
  const lista = useMemo(() => (tipo ? daBusca.filter(m => m.tipo === tipo) : daBusca), [daBusca, tipo]);
  const contagem = contagemPorTipo(daBusca);
  const datas = movs.map(m => m.data).sort();
  const periodo = datas.length === 0 ? "" : fmtData(datas[0]) === fmtData(datas[datas.length - 1]) ? fmtData(datas[0]) : `${fmtData(datas[0])} a ${fmtData(datas[datas.length - 1])}`;
  const pedido = situacaoDoBotao(dados.robo, p.id);
  const falha = dados.robo.avisos.find(a => a.tipo === "sem_inicio" || a.tipo === "disparo");
  const hoje = hojeLocal();
  const limpar = () => { setTipo(null); setTexto(""); setMostrando(PRIMEIRAS); };

  let corpo: ReactNode;
  if (movs.length === 0) {
    corpo = <div className="k-vazio"><p className="k-vazio__texto"><strong className="k-texto--forte">Nenhuma movimentação ainda</strong></p>
      <p className="k-vazio__texto">A leitura automática ainda não registrou movimentações deste processo.</p></div>;
  } else if (lista.length === 0) {
    const rotulo = tipo ? TIPOS.find(t => t.tipo === tipo)?.rotulo.toLowerCase() : "movimentações";
    corpo = (
      <div className="k-vazio k-vazio--filtro">
        <p className="k-vazio__texto"><strong className="k-texto--forte">Nenhuma movimentação encontrada.</strong></p>
        <p className="k-vazio__texto">Sem {rotulo}{texto.trim() ? ` com “${texto.trim()}”` : ""}.</p>
        {texto.trim() && <p className="k-vazio__texto">A busca considera o evento, o setor, a pessoa e o nº do documento. O SIGA não informa se o documento é planilha, boletim ou ofício.</p>}
        <div className="k-vazio__acoes"><button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={limpar}>Limpar filtros</button></div>
      </div>
    );
  } else {
    const itens: ReactNode[] = [];
    let diaAtual: string | null = null;
    for (const [i, m] of lista.slice(0, mostrando).entries()) {
      const dia = diaLocal(m.data) ?? "";
      if (dia !== diaAtual) { itens.push(<li key={`d${dia}`} className="k-linha-tempo__dia">{rotuloDoDia(dia, hoje)}</li>); diaAtual = dia; }
      itens.push(<ItemDaLinha key={`${m.data}-${i}`} p={p} m={m} />);
    }
    corpo = <>
      <ol className="k-linha-tempo k-linha-tempo--compacta">{itens}</ol>
      {lista.length > mostrando && (
        <p className="k-linha-tempo__pe">Mostrando {mostrando} de {lista.length} <span className="k-sep" aria-hidden="true">·</span>{" "}
          <button type="button" className="k-botao k-botao--texto k-botao--pequeno" onClick={() => setMostrando(n => n + PASSO_LISTA)}>Carregar mais</button></p>
      )}
    </>;
  }
  return (
    <section className="k-cartao" aria-labelledby="processo-t-movs">
      <div className="k-cartao__cabeca">
        <div className="k-cartao__titulos"><div className="k-cartao__titulo-linha">
          <h2 className="k-titulo-cartao" id="processo-t-movs">Movimentações</h2>
          {periodo && <span className="k-apoio k-num">{periodo}</span>}
        </div></div>
        <div className="k-cartao__acoes">
          {p.lido_em && <span className="k-apoio processo-lido"><IconeKit nome="relogio" className="k-icone--16" />Lido {lidoQuando(p.lido_em)}</span>}
          {/* com o aviso de falha na leitura, o Solicitar leitura fica so' no aviso: o ato num lugar so' */}
          {podeLer && !naoLido && (pedido || pedindo
            ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy="true" aria-disabled="true"><Girador />{pedido === "lendo" ? "Lendo…" : "Na fila…"}</button>
            : <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={aoPedir}><IconeKit nome="atualizar" />Solicitar leitura</button>)}
          {podeLer && !naoLido && falha && !pedido && (
            <div className="k-falha k-falha--compacta processo-falha" role="alert"><IconeKit nome="selo-ruim" className="k-falha__icone" />
              <p className="k-falha__texto">{textoDoAviso(falha)}</p></div>
          )}
        </div>
        {movs.length > 0 && <>
          <div className="k-cartao__linha">
            <Chips rotulo="Filtrar por tipo">
              <Chip rotulo="Todas" contagem={daBusca.length} ligado={tipo === null} aoAlternar={() => { setTipo(null); setMostrando(PRIMEIRAS); }} />
              {TIPOS.map(t => <Chip key={t.tipo} rotulo={t.rotulo} contagem={contagem[t.tipo]} ligado={tipo === t.tipo}
                aoAlternar={() => { setTipo(t.tipo); setMostrando(PRIMEIRAS); }} />)}
            </Chips>
          </div>
          <div className="k-cartao__linha">
            <label className="k-procura k-procura--largo">
              <span className="k-procura__lupa"><IconeKit nome="lupa" /></span>
              <input className="k-procura__campo" type="search" placeholder="Buscar setor, pessoa ou documento…" aria-label="Buscar setor, pessoa ou documento"
                value={texto} onChange={ev => { setTexto(ev.target.value); setMostrando(PRIMEIRAS); }} />
            </label>
          </div>
        </>}
      </div>
      <div className="k-cartao__corpo" aria-live="polite">{corpo}</div>
    </section>
  );
}

/* --------------------------------------------------------------------------------------------------- cartao Processo */

function LinhaMedicao({ m, ir, peloProtocolo, vinculo }: { m: MedicaoDoProcesso; ir: Ir; peloProtocolo: boolean; vinculo: ProcessoDetalhe["vinculo"] }) {
  const acao = m.com_quem === "lotufo" && m.acao && m.acao !== "registrar_boletim" ? ROTULO_DA_ACAO[m.acao as Acao] : null;
  return (
    <span className="k-pilha k-pilha--1">
      <Link className="k-link" para={{ tela: "medicao", obra: m.contrato_id, id: m.id }} secao={`passo-${m.passo}`} ir={ir}>{m.titulo}</Link>
      {m.competencia && <span className="k-apoio k-apoio--pequeno">competência {fmtMesAno(m.competencia)}</span>}
      <span className="k-texto">{passoDaMedicao(m)}</span>
      {acao && <span className="k-texto k-texto--forte">Ação pendente: {acao}</span>}
      {peloProtocolo ? <span className="k-apoio k-apoio--pequeno">pelo protocolo enviado pelo sistema</span>
        : vinculo?.por ? <span className="k-apoio k-apoio--pequeno">vinculada por {vinculo.por} em {fmtData(vinculo.em)}</span> : null}
    </span>
  );
}

function CartaoProcesso({ p, ir, podeEditar, abrir }: { p: ProcessoDetalhe; ir: Ir; podeEditar: boolean; abrir: (j: Janelas) => void }) {
  const [nomeAberto, setNomeAberto] = useState(false);
  const conferir = rotuloCategoria(p.categoria_a_conferir);
  let selo: ReactNode = null;
  if (p.categoria_sugerida) {
    selo = podeEditar && p.encerrado
      ? <button type="button" className="k-selo k-selo--pequeno k-selo--info k-selo--botao" data-foco="confirmar" aria-label="Categoria sugerida: confirmar a categoria"
        onClick={() => abrir({ tipo: "categoria", origem: "confirmar" })}>sugerida · confirmar</button>
      : <span className="k-selo k-selo--pequeno k-selo--info">sugerida</span>;
  } else if (conferir) {
    selo = podeEditar && p.encerrado
      ? <button type="button" className="k-selo k-selo--pequeno k-selo--alerta k-selo--botao" data-foco="corrigir-alerta" aria-label="Categoria a conferir: corrigir a categoria"
        onClick={() => abrir({ tipo: "categoria", origem: "corrigir", categoria: p.categoria_a_conferir ?? undefined })}>a conferir · corrigir</button>
      : <span className="k-selo k-selo--pequeno k-selo--alerta">a conferir</span>;
  }
  // os pares que se aplicam a este processo (vazio vira "—" na peca)
  const pares: Par[] = [
    { rotulo: "Categoria", valor: <>{rotuloCategoria(p.categoria)}{selo && <> {selo}</>}</> },
    { rotulo: "Obra", valor: p.contrato_id !== null && p.obra
      ? <Link className="k-link" para={{ tela: "obra", id: p.contrato_id, aba: "ficha" }} ir={ir}>{p.obra_numero ? `${p.obra_numero} · ` : ""}{p.obra}</Link> : null },
  ];
  if (p.contrato_id !== null && p.contratante) pares.push({ rotulo: "Contratante", valor: [p.contratante, p.orgao_sub].filter(Boolean).join(" · ") });
  if (p.categoria === "medicoes") {
    pares.push({ rotulo: p.medicoes.length > 1 ? "Medições" : "Medição", valor: p.medicoes.length
      ? <span className="k-pilha k-pilha--3">{p.medicoes.map(m => <LinhaMedicao key={m.id} m={m} ir={ir} peloProtocolo={p.protocolo_id !== null} vinculo={p.vinculo} />)}</span>
      : null });
  } else if (p.complemento) pares.push({ rotulo: "Complemento", valor: p.complemento });
  if (p.protocolado_em) pares.push({ rotulo: "Protocolado em", valor: fmtData(p.protocolado_em), num: true });
  if (p.nome) {
    pares.push({ rotulo: "Nome no SIGA", valor: (
      <button type="button" className="processo-nome-siga" aria-expanded={nomeAberto} title={nomeAberto ? "Recolher" : "Ver o nome inteiro"}
        onClick={() => setNomeAberto(v => !v)}>{p.nome}</button>
    ) });
  }
  return (
    <aside className="k-grade__lado processo-lado">
      <section className="k-cartao" aria-labelledby="processo-t-proc">
        <CabecaCartao titulo="Processo" id="processo-t-proc" acoes={podeEditar && p.protocolo_id === null ? (
          <button type="button" className="k-link k-link--icone" data-foco="corrigir" onClick={() => abrir({ tipo: "categoria", origem: "corrigir" })}>
            <IconeKit nome="lapis" className="k-icone--16" />Corrigir</button>
        ) : undefined} />
        <Pares pares={pares} />
      </section>
    </aside>
  );
}

/* ------------------------------------------------------------------------------------------------------- janelas */

function JanelaCategoria({ p, origem, categoriaInicial, aoFechar, aoSalvar }: {
  p: ProcessoDetalhe; origem: "confirmar" | "corrigir" | "ligar"; categoriaInicial?: Categoria;
  aoFechar: () => void; aoSalvar: (corpo: Record<string, unknown>, mensagem: string) => Promise<void>;
}) {
  const proposta = p.medicao_proposta && p.medicao_id === null ? p.medicao_proposta : null;
  const [categoria, setCategoria] = useState<Categoria>(origem === "ligar" ? "medicoes" : categoriaInicial ?? p.categoria);
  const [obra, setObra] = useState(origem === "ligar" && proposta ? String(proposta.contrato_id) : p.contrato_id !== null ? String(p.contrato_id) : "");
  const [medicao, setMedicao] = useState(p.medicao_id !== null ? String(p.medicao_id) : origem === "ligar" && proposta ? String(proposta.id) : "");
  const [complemento, setComplemento] = useState(p.complemento ?? "");
  const [confirma, setConfirma] = useState(false);
  const [obras, setObras] = useState<ObraLista[]>([]);
  const [medicoes, setMedicoes] = useState<{ obra: string; lista: MedicaoDaObraSiga[] } | null>(null);
  const [erros, setErros] = useState<{ obra?: string; medicao?: string; confirma?: string }>({});
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    api<ObraLista[]>("/api/contratos").then(l => setObras([...l].sort((a, b) => nomeDaObra(a).localeCompare(nomeDaObra(b), "pt-BR"))))
      .catch(e => setErro(mensagemDeErro(e)));
  }, []);
  useEffect(() => {
    if (categoria !== "medicoes" || !obra) return;
    let vale = true;
    api<MedicaoDaObraSiga[]>(`/api/siga/obras/${obra}/medicoes?processo=${p.id}`)
      .then(l => { if (vale) setMedicoes({ obra, lista: l }); })
      .catch(e => { if (vale) { setMedicoes({ obra, lista: [] }); setErro(mensagemDeErro(e)); } });
    return () => { vale = false; };
  }, [categoria, obra, p.id]);

  const daObra = medicoes?.obra === obra ? medicoes.lista : [];
  // as que ja' tem outro processo vao para o fim, com o numero dele
  const ordenadas = [...daObra.filter(m => !m.processos.length), ...daObra.filter(m => m.processos.length)];
  const escolhida = daObra.find(m => String(m.id) === medicao) ?? null;
  const outro = categoria === "medicoes" && escolhida?.processos.length ? escolhida.processos.map(x => x.numero ?? `nº ${x.id}`).join(", ") : null;
  const obraEscolhida = obras.find(o => String(o.id) === obra) ?? null;
  const previa = previaDoNome(categoria, obraEscolhida ? nomeDaObra(obraEscolhida) : null, escolhida?.titulo ?? null, complemento)
    ?? (complemento.trim() || `${(p.nome ?? "").slice(0, 60)}…`);
  const titulo = { confirmar: "Confirmar categoria", corrigir: "Corrigir categoria", ligar: "Vincular à medição" }[origem];
  const texto = { confirmar: "A categoria foi sugerida pelo nome no SIGA. Confira, escolha a obra, se faltar, e salve.",
    corrigir: "Altere o que estiver incorreto; o nome do processo é ajustado automaticamente.",
    ligar: "Escolha a medição a que este processo pertence." }[origem];

  async function salvar() {
    const e: typeof erros = {};
    if (categoria !== "outros" && !obra) e.obra = "Escolha a obra (obrigatória fora de Outros).";
    if (categoria === "medicoes" && !medicao) e.medicao = "Escolha a medição.";
    if (outro && !confirma) e.confirma = "Marque a confirmação para vincular uma medição que já tem outro processo.";
    setErros(e); setErro("");
    if (e.obra || e.medicao || e.confirma) return;
    setSalvando(true);
    try {
      await aoSalvar({ categoria, contrato_id: obra ? Number(obra) : null, medicao_id: categoria === "medicoes" ? Number(medicao) : null,
        complemento: categoria === "medicoes" ? null : complemento.trim() || null },
      categoria === "medicoes" && escolhida ? `Vinculado à ${escolhida.titulo}.` : "Categoria salva.");
    } catch (err) { setErro(mensagemDeErro(err)); setSalvando(false); }
  }

  const campoLista = (id: string, rotulo: string, valor: string, mudar: (v: string) => void, opcoes: ReactNode, extra: { obrig?: boolean; erro?: string; desab?: boolean; largo?: boolean; ajuda?: string } = {}) => (
    <div className={`k-campo k-campo--lista${extra.largo ? " k-form__largo" : ""}`} data-estado={extra.erro ? "erro" : undefined}>
      <label className="k-campo__rotulo" htmlFor={id}>{rotulo}{extra.obrig && <> <span className="k-campo__obrigatorio" aria-hidden="true">*</span></>}</label>
      <div className="k-campo__controle">
        <select className="k-campo__entrada" id={id} value={valor} disabled={extra.desab || salvando} aria-invalid={extra.erro ? true : undefined}
          aria-describedby={extra.erro ? `${id}-m` : undefined} onChange={ev => mudar(ev.target.value)}>{opcoes}</select>
        <IconeKit nome="baixo" className="k-campo__icone" />
      </div>
      {extra.erro ? <p className="k-campo__mensagem" id={`${id}-m`}><IconeKit nome="info" className="k-icone--14" />{extra.erro}</p>
        : extra.ajuda && <div className="k-campo__rodape"><p className="k-campo__ajuda">{extra.ajuda}</p></div>}
    </div>
  );
  return (
    <Janela titulo={titulo} texto={texto} largura="media" formulario aoFechar={() => { if (!salvando) aoFechar(); }}
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" disabled={salvando} onClick={aoFechar}>Cancelar</button>
        <Botao rotulo="Salvar" cheio agindo={salvando} rotuloAgindo="Salvando…" aoClicar={() => void salvar()} />
      </>}>
      <form className="k-form" noValidate onSubmit={ev => { ev.preventDefault(); void salvar(); }}>
        <div className="k-form__grade k-form__grade--2">
          {campoLista("processo-f-cat", "Categoria", categoria, v => { setCategoria(v as Categoria); setErros({}); },
            CATEGORIAS.map(c => <option key={c.categoria} value={c.categoria}>{c.rotulo}</option>))}
          {campoLista("processo-f-obra", "Obra", obra, v => { setObra(v); setMedicao(""); setConfirma(false); setErros(x => ({ ...x, obra: undefined })); },
            <><option value="">Sem obra</option>{obras.map(o => <option key={o.id} value={o.id}>{nomeDaObra(o)}</option>)}</>,
            { obrig: categoria !== "outros", erro: erros.obra })}
          {categoria === "medicoes"
            ? campoLista("processo-f-med", "Medição", medicao, v => { setMedicao(v); setConfirma(false); setErros(x => ({ ...x, medicao: undefined, confirma: undefined })); },
              <><option value="">{obra ? "Escolha a medição" : "Escolha a obra antes"}</option>
                {ordenadas.map(m => {
                  const marca = proposta && m.id === proposta.id ? ` (proposta${m.estado === "recebida" ? ", já recebida" : ""})` : p.medicao_id === m.id ? " (vinculada)" : "";
                  const ja = m.processos.length ? ` · já vinculada ao ${m.processos.map(x => x.numero ?? `nº ${x.id}`).join(", ")}` : "";
                  return <option key={m.id} value={m.id}>{m.titulo}{m.competencia ? ` · ${fmtMesAno(m.competencia)}` : ""}{marca}{ja}</option>;
                })}</>,
              { obrig: true, desab: !obra, erro: erros.medicao, largo: true, ajuda: "As medições abertas da obra, mais a proposta ou a já vinculada." })
            : (
              <div className="k-campo k-form__largo">
                <label className="k-campo__rotulo" htmlFor="processo-f-comp">Complemento</label>
                <input className="k-campo__entrada" id="processo-f-comp" name="complemento" spellCheck={false} maxLength={100} placeholder="de prazo…" autoComplete="off" disabled={salvando}
                  value={complemento} onChange={ev => setComplemento(ev.target.value)} />
                <div className="k-campo__rodape"><p className="k-campo__ajuda">O que diferencia este processo dos outros da obra.</p>
                  <span className="k-campo__contador">{complemento.length}/100</span></div>
              </div>
            )}
          {outro && escolhida && (
            <div className="k-form__largo k-pilha k-pilha--2">
              <div className="k-aviso k-aviso--alerta k-aviso--linha"><IconeKit nome="alerta" className="k-aviso__icone" />
                <p className="k-aviso__texto">A <b>{escolhida.titulo}</b> já está vinculada ao processo <b>{outro}</b>. Ao salvar, ela fica vinculada aos dois processos.</p></div>
              <fieldset className="k-form__conjunto" data-estado={erros.confirma ? "erro" : undefined}>
                <legend className="k-so-leitor">Confirmação</legend>
                <div className="k-form__opcoes k-form__opcoes--coluna">
                  <label className="k-marcar"><input className="k-marcar__caixa" type="checkbox" checked={confirma} disabled={salvando}
                    aria-invalid={erros.confirma ? true : undefined} aria-describedby={erros.confirma ? "processo-f-confirma-m" : undefined}
                    onChange={ev => { setConfirma(ev.target.checked); setErros(x => ({ ...x, confirma: undefined })); }} />
                    <span className="k-marcar__texto">Conferido: este processo também pertence à {escolhida.titulo}</span></label>
                </div>
                {erros.confirma && <p className="k-campo__mensagem" id="processo-f-confirma-m"><IconeKit nome="info" className="k-icone--14" />{erros.confirma}</p>}
              </fieldset>
            </div>
          )}
          <div className="k-form__largo processo-previa">
            <p className="k-texto">Nome: <b>{previa}</b></p>
            {p.nome && <p className="k-form__nota">No SIGA: {p.nome}</p>}
          </div>
        </div>
      </form>
      {erro && <Aviso tom="ruim" titulo={erro} papel="alert" />}
    </Janela>
  );
}

function JanelaEncerrar({ p, aoFechar, aoEncerrar }: { p: ProcessoDetalhe; aoFechar: () => void; aoEncerrar: (motivo: string) => Promise<void> }) {
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState("");
  const [gravando, setGravando] = useState(false);
  const conferir = rotuloCategoria(p.categoria_a_conferir);
  async function encerrar() {
    if (!motivo.trim()) return;
    setGravando(true); setErro("");
    try { await aoEncerrar(motivo.trim()); } catch (e) { setErro(mensagemDeErro(e)); setGravando(false); }
  }
  return (
    <Janela titulo="Encerrar processo" texto="O processo é removido do quadro do SIGA. Use quando não houver indicação automática de encerramento."
      formulario aoFechar={() => { if (!gravando) aoFechar(); }}
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" disabled={gravando} onClick={aoFechar}>Cancelar</button>
        <Botao rotulo="Encerrar processo" cheio agindo={gravando} rotuloAgindo="Encerrando…" desligado={!motivo.trim() && !gravando} aoClicar={() => void encerrar()} />
      </>}>
      <form className="k-form" noValidate onSubmit={ev => { ev.preventDefault(); void encerrar(); }}>
        <div className="k-campo k-campo--area">
          <label className="k-campo__rotulo" htmlFor="processo-f-motivo">Motivo <span className="k-campo__obrigatorio" aria-hidden="true">*</span></label>
          <textarea className="k-campo__entrada" id="processo-f-motivo" maxLength={200} required disabled={gravando}
            placeholder="aditivo publicado, pedido respondido…" value={motivo} onChange={ev => setMotivo(ev.target.value)} />
          <div className="k-campo__rodape"><p className="k-campo__ajuda">Registrado na faixa do processo, com o seu nome e a data.</p>
            <span className="k-campo__contador">{motivo.length}/200</span></div>
        </div>
      </form>
      <Aviso tom="info" linha>A leitura automática continua; se houver movimentação, o processo volta ao quadro automaticamente.</Aviso>
      {p.categoria_sugerida && (
        <Aviso tom="alerta" linha>A categoria <b>{rotuloCategoria(p.categoria)}</b> ainda é sugerida. Encerrar não a confirma; depois do encerramento, confirme pelo selo “sugerida · confirmar” no cartão Processo.</Aviso>
      )}
      {conferir && (
        <Aviso tom="alerta" linha>A categoria está a conferir: o nome no SIGA indica <b>{conferir}</b>, mas a categoria salva é <b>{rotuloCategoria(p.categoria)}</b>. Encerrar não a corrige; depois do encerramento, corrija pelo selo “a conferir · corrigir” no cartão Processo.</Aviso>
      )}
      {erro && <Aviso tom="ruim" titulo={erro} papel="alert" />}
    </Janela>
  );
}

function JanelaDesfazer({ titulo, aoFechar, aoDesfazer }: { titulo: string; aoFechar: () => void; aoDesfazer: () => Promise<void> }) {
  const [erro, setErro] = useState("");
  const [gravando, setGravando] = useState(false);
  return (
    <Janela titulo={`Desfazer o vínculo com a ${titulo}?`} texto="O processo continua em Medições, sem medição, e esta medição não volta a ser proposta para ele."
      aoFechar={() => { if (!gravando) aoFechar(); }}
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" disabled={gravando} onClick={aoFechar}>Cancelar</button>
        <Botao rotulo="Desfazer vínculo" cheio agindo={gravando} rotuloAgindo="Desfazendo…" aoClicar={() => {
          setGravando(true); setErro("");
          aoDesfazer().catch(e => { setErro(mensagemDeErro(e)); setGravando(false); });
        }} />
      </>}>
      {erro ? <Aviso tom="ruim" titulo={erro} papel="alert" /> : null}
    </Janela>
  );
}

/* --------------------------------------------------------------------------------------------------------- pagina */

function Esqueletos() {
  return (
    <div aria-busy="true" aria-label="Carregando o processo">
      <div className="k-cabeca-pagina"><span className="k-esqueleto k-esqueleto--rotulo processo-esq-caminho" /><span className="k-esqueleto k-esqueleto--titulo processo-esq-titulo" /></div>
      <AnuncioCarga rotulo="Carregando o processo…" />
      <div className="k-pilha k-pilha--6">
        <div className="k-cartao processo-faixa"><div className="k-cartao__cabeca"><div className="k-cartao__titulos"><Esqueleto forma="titulo" /><Esqueleto forma="rotulo" /></div>
          <div className="k-cartao__acoes"><Esqueleto forma="botao" /></div></div></div>
        <div className="k-grade k-grade--principal processo-grade">
          <aside className="k-grade__lado processo-lado"><div className="k-cartao"><Esqueleto forma="titulo" />
            <div className="k-pares processo-esq-pares">{[0, 1, 2, 3, 4].map(i => <div key={i} className="k-pares__par"><Esqueleto forma="rotulo" /><Esqueleto forma="medio" /></div>)}</div></div></aside>
          <div className="k-grade__principal"><div className="k-cartao"><Esqueleto forma="titulo" /><span className="k-esqueleto k-esqueleto--botao processo-esq-chips" />
            <ul className="k-esqueleto-lista">{[0, 1, 2, 3, 4, 5].map(i => (
              <li key={i} className="k-esqueleto-lista__item"><Esqueleto forma="redondo" /><div className="k-esqueleto-lista__textos"><Esqueleto forma={i % 2 ? "medio" : "longo"} /><Esqueleto forma="rotulo" /></div></li>
            ))}</ul></div></div>
        </div>
      </div>
    </div>
  );
}

export default function ProcessoPagina({ id, ir, podeEditar = true, perfil }: { id: number; ir: Ir; podeEditar?: boolean; perfil?: string }) {
  const [dados, setDados] = useState<DetalheProcesso | null>(null);
  const [falha, setFalha] = useState<{ texto: string; naoExiste: boolean; acompanhados: number | null } | null>(null);
  const [tentando, setTentando] = useState(false);
  const [janela, setJanela] = useState<Janelas | null>(null);
  const [agindo, setAgindo] = useState<string | null>(null);
  const [erroAcao, setErroAcao] = useState("");
  const [pedindo, setPedindo] = useState(false);
  // a leitura pedida nesta pagina: a hora da ultima leitura no momento do pedido (so' ela diz se chegou outra)
  const pedidoFeito = useRef<{ lido: string | null } | null>(null);
  const mensagem = useMensagem();

  const carregar = useCallback(async () => {
    try {
      const d = await api<DetalheProcesso>(`/api/siga/processos/${id}`);
      setDados(d); setFalha(null);
      return d;
    } catch (e) {
      const naoExiste = e instanceof ApiErro && e.status === 404;
      const acompanhados = naoExiste && typeof e.corpo?.acompanhados === "number" ? e.corpo.acompanhados as number : null;
      setFalha({ texto: mensagemDeErro(e).replace(/\.$/, ""), naoExiste, acompanhados });
      return null;
    }
  }, [id]);
  useEffect(() => { void carregar(); }, [carregar]);

  const pedido = dados ? situacaoDoBotao(dados.robo, id) : null;
  // a leitura pedida na tela: a pagina acompanha o robo e, no fim, diz o que chegou
  useEffect(() => {
    if (!pedido) return;
    const relogio = window.setInterval(() => {
      void carregar().then(d => {
        if (!d || situacaoDoBotao(d.robo, id) || !pedidoFeito.current) return;
        const { lido } = pedidoFeito.current;
        pedidoFeito.current = null;
        if (!d.processo.lido_em || d.processo.lido_em === lido) {
          const motivo = motivoDaLeituraPerdida(d.robo, id);
          setErroAcao(`A leitura solicitada não foi concluída${motivo ? `: ${motivo}` : ""}.${lido ? ` Os dados são de ${fmtData(lido).slice(0, 5)} às ${fmtHora(lido)}.` : ""}`);
          return;
        }
        const hora = fmtHora(d.processo.lido_em);
        const n = d.processo.novas;
        mensagem(n > 0
          ? { titulo: `Lido às ${hora}: ${n === 1 ? "1 movimentação nova" : `${n} movimentações novas`}.`, texto: "A movimentação está destacada na linha do tempo." }
          : { titulo: `Lido às ${hora}: nenhuma movimentação nova.`, texto: "Sem alterações desde a leitura anterior.", icone: "info" });
      });
    }, RELER_COM_ROBO_MS);
    return () => window.clearInterval(relogio);
  }, [pedido, carregar, id, mensagem]);

  const p = dados?.processo;
  const titulo = p ? tituloDoProcesso(p) : "Processo";
  useNomesDoCaminho({ processo: p ? titulo : null });

  async function pedirLeitura() {
    setPedindo(true); setErroAcao("");
    const lido = dados?.processo.lido_em ?? null;
    try {
      await api("/api/siga/atualizar", { method: "POST", body: JSON.stringify({ processo_id: id }), limite: LIMITE_SIGA });
      pedidoFeito.current = { lido };
      await carregar();
    } catch (e) { setErroAcao(mensagemDeErro(e)); } finally { setPedindo(false); }
  }
  /** Uma escrita sobre o processo: grava, rele a pagina e confirma com a mensagem flutuante. */
  async function gravar(caminho: string, corpo: unknown, confirmacao: string) {
    await api(`/api/siga/processos/${id}/${caminho}`, { method: "POST", body: JSON.stringify(corpo ?? {}) });
    await carregar();
    setJanela(null);
    mensagem({ titulo: confirmacao });
  }
  async function agir(nome: string, caminho: string, corpo: unknown, confirmacao: string) {
    setAgindo(nome); setErroAcao("");
    try { await gravar(caminho, corpo, confirmacao); } catch (e) { setErroAcao(mensagemDeErro(e)); } finally { setAgindo(null); }
  }

  if (!dados || !p) {
    if (!falha) return <Esqueletos />;
    if (falha.naoExiste) {
      return <>
        <Cabeca ir={ir} titulo="Processo" />
        <div className="k-cartao"><div className="k-nao-encontrado">
          <h2 className="k-nao-encontrado__titulo">Este processo não está entre os acompanhados.</h2>
          <p className="k-nao-encontrado__texto">O endereço pode estar errado, ou o processo deixou de ser acompanhado.{falha.acompanhados !== null
            ? ` ${falha.acompanhados === 1 ? "O processo acompanhado está" : `Os ${falha.acompanhados} processos acompanhados estão`} na lista do SIGA.` : ""}</p>
          <div className="k-nao-encontrado__acoes"><Link className="k-botao k-botao--contorno" para={{ tela: "siga" }} busca={buscaDaListaSiga()} ir={ir}>Voltar ao SIGA</Link></div>
        </div></div>
      </>;
    }
    return <>
      <Cabeca ir={ir} titulo="Processo" />
      {/* `aviso--falha`: a marca (sem estilo) que a prova usa para separar a falha de leitura do aviso de estado */}
      <div className="aviso--falha"><div className="k-falha k-falha--corpo" role="alert">
        <IconeKit nome="selo-ruim" className="k-falha__icone" />
        <p className="k-falha__titulo">Não foi possível abrir o processo: {falha.texto}.</p>
        <p className="k-falha__texto">Os outros processos do SIGA não foram afetados.</p>
        <div className="k-falha__acao">
          <Botao rotulo="Tentar novamente" pequeno agindo={tentando} rotuloAgindo="Abrindo…" aoClicar={() => { setTentando(true); void carregar().finally(() => setTentando(false)); }} />
        </div>
      </div></div>
    </>;
  }

  const vivo = p.encerrado === null;
  const podeLer = dados.pode_atualizar;
  const limites = dados.limites;
  const selo = seloDoProcesso(p);
  const medicao = p.medicoes[0] ?? null;
  const proposta = p.medicao_proposta && p.medicao_id === null && p.protocolo_id === null ? p.medicao_proposta : null;
  const naoLido = vivo ? naoLidoDe(dados.robo, p.id) : null;
  const conferir = rotuloCategoria(p.categoria_a_conferir);

  // o que falta decidir (so' para quem edita, no processo vivo)
  let decisao: "proposta" | "sem-medicao" | "sugerida" | "conferir" | null = null;
  if (podeEditar && vivo) {
    if (p.categoria === "medicoes" && p.medicao_id === null && p.protocolo_id === null && proposta) decisao = "proposta";
    else if (p.categoria === "medicoes" && !p.categoria_sugerida && p.medicao_id === null && p.protocolo_id === null) decisao = "sem-medicao";
    else if (p.categoria_sugerida && !proposta) decisao = "sugerida";
    else if (conferir) decisao = "conferir";
  }
  const podeBoletim = podeEditar && vivo && medicao !== null && medicao.estado === "planilha_enviada";
  const podeDesfazer = podeEditar && p.medicao_id !== null && p.protocolo_id === null && (vivo || p.encerrado === "recebida");
  const podeEncerrar = podeEditar && vivo;
  const azul = decisao === "proposta" ? "ligar-proposta" : decisao === "sugerida" ? "confirmar" : decisao === "sem-medicao" ? "ligar"
    : podeBoletim ? "boletim" : p.link ? "siga" : null;

  // --- a faixa "Localização do processo"
  let onde = "";
  if (p.movimentacoes.length && p.setor) {
    const volume = volumeDe(p.situacao);
    onde = `${p.setor}${volume ? ` ${volume}` : ""}${p.caixa_entrada ? " · caixa de entrada" : p.com_quem ? ` · com ${p.com_quem}` : ""}`;
    if (p.encerrado && p.encerrado !== "manual") onde = `Último setor lido: ${onde}`;
  }
  let det = "", det2 = "";
  if (p.encerrado) {
    det = { recebida: `removido do quadro porque a ${medicao?.titulo ?? "medição"} foi recebida`,
      arquivado: "removido do quadro porque o processo foi arquivado no SIGA", juntado: "removido do quadro porque foi juntado a outro processo",
      manual: p.encerramento ? `Motivo: ${p.encerramento.motivo} · por ${p.encerramento.por} em ${fmtData(p.encerramento.em)}` : "" }[p.encerrado];
    if (p.encerrado === "manual") det2 = "A leitura automática continua; se houver movimentação, o processo volta ao quadro automaticamente.";
  } else if (p.desde) {
    const noSetor = p.dias_uteis ?? 0;
    if (p.hoje > 0 && p.ultima && !ehHoje(p.desde)) {
      det = `${tituloDoEvento(p.ultima.evento).toLowerCase()} hoje às ${fmtHora(p.ultima.data)} · no ${p.setor} desde ${fmtData(p.desde)} · ${diasUteis(noSetor)}`;
    } else if (ehHoje(p.desde)) {
      det = `desde hoje, ${fmtHora(p.desde)} · ${Math.max(1, Math.round((Date.now() - Date.parse(p.desde)) / 36e5))} h`;
    } else {
      det = `no setor desde ${fmtData(p.desde)}${selo.regua && p.hoje === 0 && noSetor === p.dias_sem_movimentacao ? "" : ` · ${diasUteis(noSetor)}`}`;
    }
    const maisRecente = [...p.movimentacoes].sort((a, b) => Date.parse(b.data) - Date.parse(a.data))[0];
    if (p.hoje === 0 && maisRecente?.tipo === "marcacao") {
      det += ` · a ${tituloDoEvento(maisRecente.evento).toLowerCase()} de ${fmtData(maisRecente.data).slice(0, 5)} não entra na contagem de dias`;
    }
    if (dados.atrasado && dados.lido_em) det += ` · pela leitura de ${fmtData(dados.lido_em).slice(0, 5)} às ${fmtHora(dados.lido_em)}`;
    else if (naoLido && p.lido_em) det += ` · pela leitura das ${fmtHora(p.lido_em)}`;
    if (podeEditar && p.situacao_tempo === "critico") {
      det2 = "A cobrança ao órgão é feita fora do sistema.";
      if (medicao && medicao.com_quem === "lotufo" && medicao.acao) {
        det2 += ` Antes da cobrança, há uma ação pendente da Lotufo na ${medicao.titulo}: ${ROTULO_DA_ACAO[medicao.acao as Acao] ?? medicao.acao}.`;
      }
    }
  }
  const regua = <><b>{limites.dias_atencao} dias úteis sem movimentação:</b> atenção · <b>{limites.dias_critico}:</b> crítico · marcações e anotações não entram na contagem</>;
  const seloFaixa = <span className={`k-selo k-selo--${selo.tom}`}>{selo.texto}</span>;
  const itensMais: ItemMenu[] = [];
  if (podeDesfazer && medicao) itensMais.push({ rotulo: "Desfazer vínculo…", motivo: `Remove o processo da ${medicao.titulo}`, aoEscolher: () => setJanela({ tipo: "desfazer" }) });
  if (podeEncerrar) itensMais.push({ rotulo: "Encerrar processo…", motivo: "Remove do quadro, com motivo", separadorAntes: itensMais.length > 0, aoEscolher: () => setJanela({ tipo: "encerrar" }) });

  const faixa = (
    <section className="k-cartao processo-faixa" aria-label="Localização do processo">
      <div className="k-cartao__cabeca">
        <div className="k-cartao__titulos">
          <div className="k-cartao__titulo-linha">
            {onde && <p className={`k-titulo-bloco${p.encerrado ? " processo-faixa__ultimo" : ""}`}>{onde}</p>}
            {selo.regua ? <Dica texto={regua} alinhar="inicio"><span className={`k-selo k-selo--${selo.tom}`} tabIndex={0}>{selo.texto}</span></Dica> : seloFaixa}
          </div>
          {det && <p className="k-apoio">{det}</p>}
          {det2 && <p className="k-apoio k-apoio--pequeno">{det2}</p>}
        </div>
        <div className="k-cartao__acoes">
          {podeBoletim && medicao && (
            // o destino e' o passo Analise do orgao (#passo-2), onde o boletim se registra; o formulario ja' aberto
            // espera a ancora #boletim da pagina da medicao (frente 1b)
            <Dica posicao="baixo" texto={`A ${medicao.titulo} está em Análise do órgão, aguardando o boletim. Abre a medição nesse passo, onde o boletim é registrado.`}>
              <Link className={`k-botao ${azul === "boletim" ? "k-botao--cheio" : "k-botao--contorno"}`} para={{ tela: "medicao", obra: medicao.contrato_id, id: medicao.id }} secao="passo-2" ir={ir}>
                <IconeKit nome="boletim" />Registrar boletim desta medição</Link>
            </Dica>
          )}
          {p.link && (
            <a className={`k-botao ${azul === "siga" ? "k-botao--cheio" : "k-botao--contorno"}`} href={p.link} target="_blank" rel="noopener noreferrer">
              Abrir no SIGA<IconeKit nome="externo" /></a>
          )}
          {podeEditar && p.encerrado === "manual" && (
            <Botao rotulo="Reabrir" agindo={agindo === "reabrir"} rotuloAgindo="Reabrindo…" foco="reabrir" aoClicar={() => void agir("reabrir", "reabrir", {}, "Processo reaberto.")} />
          )}
          <MaisAcoes itens={itensMais} />
        </div>
      </div>
    </section>
  );

  // --- os avisos
  const avisos: ReactNode[] = [];
  if (dados.atrasado && dados.lido_em) {
    avisos.push(<Aviso key="atrasado" tom="alerta" papel="status" titulo={`Sem leitura automática do SIGA desde ${fmtData(dados.lido_em).slice(0, 5)} às ${fmtHora(dados.lido_em)}.`}
      acoes={perfil === "admin" ? <Link className="k-link" para={{ tela: "admin" }} ir={ir}>Ver em Administração › Monitoramento ›</Link> : undefined}>
      Os dados desta página podem estar desatualizados.</Aviso>);
  }
  if (naoLido !== null) {
    const titulo = `Falha na leitura ${naoLido.replace(/^às /, "das ")}`.replace(/\.?$/, ".");
    avisos.push(<Aviso key="nao-lido" tom="alerta" papel="status" titulo={titulo}
      acoes={podeLer ? (pedido || pedindo
        ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy="true" aria-disabled="true"><Girador />{pedido === "lendo" ? "Lendo…" : "Na fila…"}</button>
        : <Botao rotulo="Solicitar leitura" pequeno aoClicar={() => void pedirLeitura()} />) : undefined}>
      {pedido && podeLer ? "Leitura solicitada. A página será atualizada automaticamente ao fim da leitura."
        : `Os dados são da última leitura válida${p.lido_em ? `, das ${fmtHora(p.lido_em)}` : ""}.`}
    </Aviso>);
  }
  if (decisao === "proposta" && proposta) {
    const recebida = proposta.estado === "recebida";
    avisos.push(<AvisoLongo key="proposta" tom="info" titulo="Medição proposta"
      textos={[<>O nome deste processo indica a medição <b>{proposta.obra} · {proposta.titulo}</b>{proposta.competencia ? `, competência ${fmtMesAno(proposta.competencia)}` : ""}.{" "}
        <span className={`k-selo k-selo--pequeno k-selo--${recebida ? "bom" : "info"}`}>{recebida ? "Medição recebida" : ROTULO_ESTADO[proposta.estado] ?? proposta.estado}</span></>,
        ...(recebida ? ["Esta medição já foi recebida: ao vincular, o processo é removido do quadro."] : [])]}
      acoes={<>
        <Botao rotulo="Vincular a esta medição" pequeno cheio={azul === "ligar-proposta"} agindo={agindo === "ligar-proposta"} rotuloAgindo="Vinculando…"
          aoClicar={() => void agir("ligar-proposta", "vinculo", { medicao_id: proposta.id }, `Vinculado à ${proposta.titulo}.`)} />
        <Botao rotulo="Escolher outra" pequeno desligado={agindo === "ligar-proposta"} foco="escolher-outra" aoClicar={() => setJanela({ tipo: "categoria", origem: "ligar" })} />
      </>} />);
  } else if (decisao === "sem-medicao") {
    avisos.push(<Aviso key="sem-medicao" tom="alerta" papel="status" titulo="Processo de Medições sem medição vinculada."
      acoes={<Botao rotulo="Vincular à medição" pequeno cheio={azul === "ligar"} foco="ligar" aoClicar={() => setJanela({ tipo: "categoria", origem: "ligar" })} />}>
      Escolha a medição a que este processo pertence.</Aviso>);
  } else if (decisao === "sugerida") {
    avisos.push(<Aviso key="sugerida" tom="info" papel="status" titulo="Categoria sugerida"
      acoes={<>
        <Botao rotulo="Confirmar categoria" pequeno cheio={azul === "confirmar"} foco="confirmar" aoClicar={() => setJanela({ tipo: "categoria", origem: "confirmar" })} />
        <Botao rotulo="Corrigir categoria" pequeno foco="corrigir-sugerida" aoClicar={() => setJanela({ tipo: "categoria", origem: "corrigir" })} />
      </>}>
      A categoria <b>{rotuloCategoria(p.categoria)}</b> foi sugerida pelo nome no SIGA e ainda não foi confirmada.</Aviso>);
  } else if (decisao === "conferir") {
    avisos.push(<Aviso key="conferir" tom="alerta" papel="status" titulo="Categoria a conferir"
      acoes={<Botao rotulo="Corrigir categoria" pequeno foco="corrigir-alerta" aoClicar={() => setJanela({ tipo: "categoria", origem: "corrigir", categoria: p.categoria_a_conferir ?? undefined })} />}>
      O nome no SIGA indica <b>{conferir}</b>, mas a categoria salva é <b>{rotuloCategoria(p.categoria)}</b>.</Aviso>);
  }
  if ((p.encerrado === "arquivado" || p.encerrado === "juntado") && p.protocolo_novo_pendente && medicao) {
    const verbo = p.encerrado === "arquivado" ? "arquivado" : "juntado a outro processo";
    avisos.push(<Aviso key="protocolo-novo" tom="alerta" papel="status" titulo={`Processo ${verbo} e a ${medicao.titulo} não foi recebida.`}
      acoes={<Link className="k-link" para={{ tela: "medicao", obra: medicao.contrato_id, id: medicao.id }} secao={`passo-${medicao.passo}`} ir={ir}>Abrir a medição ›</Link>}>
      {fimNoSiga(p.movimentacoes)}A {medicao.titulo} não tem outro processo em andamento. Informe o link do novo protocolo na medição.</Aviso>);
  }
  if (erroAcao) avisos.push(<Aviso key="erro" tom="ruim" papel="alert" titulo={erroAcao} />);

  return (
    <>
      <Cabeca ir={ir} titulo={titulo} numero={p.numero} />
      <div className="k-pilha k-pilha--6">
        {faixa}
        {avisos.length > 0 && <div className="k-pilha k-pilha--3">{avisos}</div>}
        <div className="k-grade k-grade--principal processo-grade">
          <CartaoProcesso p={p} ir={ir} podeEditar={podeEditar} abrir={setJanela} />
          <div className="k-grade__principal">
            <Movimentacoes key={p.id} p={p} dados={dados} podeLer={podeLer} aoPedir={() => void pedirLeitura()} pedindo={pedindo} naoLido={naoLido !== null} />
          </div>
        </div>
      </div>
      {janela?.tipo === "categoria" && (
        <JanelaCategoria p={p} origem={janela.origem} categoriaInicial={janela.categoria} aoFechar={() => setJanela(null)}
          aoSalvar={(corpo, msg) => gravar("classificacao", corpo, msg)} />
      )}
      {janela?.tipo === "encerrar" && <JanelaEncerrar p={p} aoFechar={() => setJanela(null)} aoEncerrar={motivo => gravar("encerrar", { motivo }, "Processo encerrado.")} />}
      {janela?.tipo === "desfazer" && medicao && (
        <JanelaDesfazer titulo={medicao.titulo} aoFechar={() => setJanela(null)} aoDesfazer={() => gravar("vinculo/desfazer", {}, "Vínculo desfeito.")} />
      )}
    </>
  );
}
