import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiErro, LIMITE_SIGA, mensagemDeErro } from "./api";
import { guardandoOFoco } from "./foco";
import { Girador, IconeKit, type NomeIconeKit } from "./iconesKit";
import { Link } from "./Link";
import { nomeDaObra, type ObraLista } from "./listaObras";
import { ConfirmarOutroProcesso, outrosProcessos, rotuloDaMedicao, semProcessoAntes } from "./medicaoComOutroProcesso";
import { lembrar, useRelendo } from "./memoria";
import { AnuncioCarga, Aviso, CabecaCartao, CabecaPagina, Chip, Chips, Dica, DicaIcone, Esqueleto, Janela, Parada, TentarNovamente } from "./pecasKit";
import { trocarBusca, type Busca, type Ir } from "./rota";
import {
  buscaDosFiltros, CATEGORIAS, codigoDoLink, diasUteis, ehNumeroDeProcesso, filtrosDaBusca, filtrosDoPainel, guardarBuscaDaLista, jaAcompanhado, naoLidoPorExtenso, naSituacao,
  passaNosFiltros, previaDoNome, roboAtivo, ROTULO_ENCERRADO_KIT, semRodada, situacaoDoBotao, textoDoAviso, tituloDoEvento,
  unidadesDe, type Categoria, type FiltrosSiga, type MedicaoDaObraSiga, type PainelSiga, type ProcessoSiga, type Robo, type SituacaoFiltro,
} from "./siga";
import { buscaDaOrdem, CabecaOrdenavel, ordemDaBusca, ordenarPor, useDeslize, type Chave, type OrdemColuna } from "./ordenacao";
import { fmtData, fmtHora, hojeLocal, diaLocal } from "./tempo";
import "./ta-siga.css";

// A tela SIGA no kit (04/12/2026, prototipo aprovado siga/final-kit): "onde esta' cada processo e qual esta' parado ha'
// mais tempo". Cabecalho com a hora da ultima leitura, Solicitar leitura e Acompanhar processo; os quatro numeros, que
// filtram (?situacao=); o cartao "Em andamento" com a busca (obra, processo, unidade do orgao), o painel Filtrar
// (contratante, sem obra, obra), as categorias em chips (?categoria=) e a tabela agrupada por categoria, do mais parado
// ao menos (a ordem do servidor, #861). Os encerrados ficam recolhidos no fim. Clicar na linha abre a pagina do processo
// (/siga/processos/:id). Tudo vem de GET /api/siga, inclusive a leitura do tempo; aqui so' se desenha e se filtra.

const RELER_A_CADA_MS = 60 * 60_000;   // o robo le de hora em hora (#657)
const RELER_COM_ROBO_MS = 5_000;       // pedido na fila ou leitura em andamento (#343): a tela acompanha o robo
const ENCERRADOS_POR_VEZ = 20;
const COLUNAS = 7;


const traco = <span className="k-vazio-valor">—</span>;

function Icone({ nome, tam }: { nome: NomeIconeKit; tam?: 12 | 14 | 16 }) {
  return <IconeKit nome={nome} className={tam ? `k-icone--${tam}` : undefined} />;
}

/** "02/12 às 11:00", com o ano quando nao e' o de hoje. */
function dataHora(iso: string): string {
  const dia = fmtData(iso), ano = hojeLocal().slice(0, 4);
  return `${dia.slice(6) === ano ? dia.slice(0, 5) : dia} às ${fmtHora(iso)}`;
}
const ehHoje = (iso: string | null) => iso !== null && diaLocal(iso) === hojeLocal();

/** O selo pequeno que abre a dica embaixo (o "Não lido", "Categoria a conferir", "Medição a vincular"). */
function SeloDica({ tom, rotulo, texto, icone }: { tom: "alerta" | "neutro"; rotulo: string; texto: string; icone?: boolean }) {
  return (
    <Dica texto={texto} posicao="baixo" alinhar="inicio">
      <span className={`k-selo k-selo--pequeno k-selo--${tom} sg-selo-dica`} tabIndex={0}>{rotulo}{icone && <Icone nome="info" tam={12} />}</span>
    </Dica>
  );
}

function NomeNaLinha({ p }: { p: ProcessoSiga }) {
  if (p.obra) return <>{p.obra} · {p.o_que_e}</>;
  return <>{p.nome || p.complemento || p.codigo}</>;
}

/** "Recebimento · 09:30" (hoje) ou "Recebimento · 25/11": a ultima movimentacao embaixo do Parado ha'. */
function ultimaEmUmaLinha(p: ProcessoSiga): string | undefined {
  if (!p.ultima) return undefined;
  const quando = ehHoje(p.ultima.data) ? fmtHora(p.ultima.data) : dataHora(p.ultima.data).split(" às ")[0];
  return `${tituloDoEvento(p.ultima.evento)} · ${quando}`;
}

/** A coluna Parado ha' (#983: junta o tempo sem movimentacao e a ultima movimentacao). A cor so' a partir do limite,
 *  pela regua do servidor; o sobrestado fica a' mao, porque a Parada `nada` so' escreve "—". */
function ParadoHa({ p }: { p: ProcessoSiga }) {
  if (p.situacao_tempo === "sobrestado") return <span className="k-parada k-parada--nada"><span className="k-parada__dias">Sobrestado</span></span>;
  const apoio = ultimaEmUmaLinha(p);
  if (p.hoje > 0) return <Parada tom="bom" dias="Movimentado hoje" apoio={apoio} />;
  const dias = p.dias_sem_movimentacao;
  if (dias === null) return traco;
  return <Parada tom={tomDoTempo(p)} dias={dias === 0 ? "menos de 1 dia útil" : diasUteis(dias)} apoio={apoio} />;
}

/** O nº do processo pode quebrar depois da barra ("SINFRA-PRO-2026/" "00001"): a 1024 px a coluna cabe sem rolar. */
function NumeroQuebravel({ n }: { n: string }) {
  // a parte antes da barra nao quebra nos hifens (e o texto copiado continua o numero exato)
  const i = n.lastIndexOf("/");
  return i < 0 ? <>{n}</> : <><span className="sg-sem-quebra">{n.slice(0, i + 1)}</span><wbr />{n.slice(i + 1)}</>;
}

const tomDoTempo = (p: ProcessoSiga) => p.situacao_tempo === "critico" ? "ruim" as const : p.situacao_tempo === "breve" ? "alerta" as const : undefined;

function Linha({ p, robo, podeEditar, ir, destaque }: {
  p: ProcessoSiga; robo: Robo; podeEditar: boolean; ir: Ir; destaque: boolean;
}) {
  const naoLido = p.encerrado ? null : naoLidoPorExtenso(robo, p.id);
  const proposta = podeEditar && !p.encerrado && p.medicao_proposta && p.medicao_id === null && p.protocolo_id === null ? p.medicao_proposta : null;
  const conferir = podeEditar && p.categoria_a_conferir ? CATEGORIAS.find(c => c.categoria === p.categoria_a_conferir)?.rotulo : undefined;
  const selos = naoLido || conferir || proposta;
  const abrir = () => ir({ tela: "siga-processo", id: p.id });
  const esperando = p.lido_em == null && p.movimentacoes.length === 0;
  const pedido = situacaoDoBotao(robo, p.id);
  const marcada = destaque || (!p.encerrado && p.andou_na_ultima_leitura);
  // #983: o fio na borda so' na linha que passou do limite (a mesma regua do Parado ha')
  const tom = p.encerrado || esperando || p.hoje > 0 ? undefined : tomDoTempo(p);
  return (
    <tr className={`k-tabela__linha k-tabela__linha--clicavel${p.encerrado ? " k-tabela__linha--concluida" : ""}${tom ? ` k-tabela__linha--${tom === "ruim" ? "ruim" : "alerta"}` : ""}${marcada ? " sg-linha--destaque" : ""}`}
      data-id={p.id} data-deslize={p.encerrado ? undefined : p.id} data-andou={p.andou_na_ultima_leitura ? "" : undefined}
      // os links e a dica dentro da linha agem sozinhos
      onClick={ev => { if (!(ev.target as HTMLElement).closest("a, button, .k-dica")) abrir(); }}>
      <th scope="row" className="k-tabela__principal">
        <Link className="k-tabela__titulo k-tabela__alvo" para={{ tela: "siga-processo", id: p.id }} ir={ir}><NomeNaLinha p={p} /></Link>
        {selos && (
          <span className="k-tabela__acima sg-selos">
            {naoLido && <SeloDica tom="alerta" rotulo="Não lido" texto={naoLido} icone />}
            {conferir && <SeloDica tom="neutro" rotulo="Categoria a conferir" texto={`O nome indica ${conferir}`} />}
            {proposta && <SeloDica tom="neutro" rotulo="Medição a vincular" texto={`Proposta: ${proposta.titulo} · ${proposta.obra}`} />}
          </span>
        )}
        {naoLido && <span className="k-tabela__sub sg-motivo"><span className="k-prazo k-prazo--texto k-prazo--alerta">{naoLido}</span></span>}
      </th>
      <td data-rotulo="Nº do processo" className="k-num sg-numero">{p.numero ? <NumeroQuebravel n={p.numero} /> : traco}</td>
      {p.encerrado ? (
        <>
          <td data-rotulo="Setor"><span className="k-tabela__forte">{p.setor || "—"}</span></td>
          <td colSpan={2} className="sg-c-situacao" data-rotulo="Situação">
            {/* #1082: o selo e' a resposta da coluna: no tamanho normal (14 px); cinza-700 sobre cinza-100, 9,6:1 */}
            <span className="k-selo k-selo--neutro">{ROTULO_ENCERRADO_KIT[p.encerrado]}</span>
            {p.encerramento && <span className="k-tabela__sub">{p.encerramento.motivo} · {p.encerramento.por}, {fmtData(p.encerramento.em)}</span>}
          </td>
        </>
      ) : esperando ? (
        <td colSpan={3} className="sg-c-espera">
          <span className="k-tabela__espera sg-espera">
            {pedido === "lendo" ? <Girador className="k-icone--16" /> : <Icone nome="relogio" tam={16} />}
            <span><b>Aguardando a primeira leitura</b>{pedido && ` · ${pedido === "lendo" ? "leitura em andamento" : "na fila"}`}</span>
          </span>
        </td>
      ) : (
        <>
          <td data-rotulo="Setor" className="k-tabela__curta">{p.setor ? <span className="k-tabela__forte">{p.setor}</span> : traco}</td>
          <td data-rotulo="Responsável" className="k-tabela__curta">
            {p.com_quem || (p.caixa_entrada ? <span className="k-tabela__sub sg-caixa">na caixa de entrada</span> : traco)}
          </td>
          <td data-rotulo="Parado há" className="k-tabela__curta"><ParadoHa p={p} /></td>
        </>
      )}
      <td data-rotulo="Protocolado em" className="k-tabela__curta k-num">{p.protocolado_em ? fmtData(p.protocolado_em) : traco}</td>
      <td className="k-tabela__acao sg-detalhes">
        <Link className="k-botao k-botao--pequeno k-botao--contorno" para={{ tela: "siga-processo", id: p.id }} ir={ir}
          aria-label={`Detalhes de ${p.obra ? `${p.obra} · ${p.o_que_e}` : p.nome || p.complemento || p.codigo || "processo"}`}>Detalhes</Link>
      </td>
    </tr>
  );
}

// #1010: as colunas que ordenam os processos em andamento (dentro de cada categoria; os encerrados ficam na ordem deles)
const CHAVES_SIGA: Record<string, Chave<ProcessoSiga>> = {
  processo: p => (p.obra ? `${p.obra} · ${p.o_que_e}` : p.nome || p.complemento || p.codigo),
  setor: p => p.setor || null,
  parado: p => (p.situacao_tempo === "sobrestado" ? null : p.hoje > 0 ? 0 : p.dias_sem_movimentacao),
  protocolado: p => p.protocolado_em,
};

function CabecaDaTabela({ limites, ordem, aoOrdenar }: { limites: PainelSiga["limites"]; ordem: OrdemColuna | null; aoOrdenar: (o: OrdemColuna | null) => void }) {
  return (
    <thead className="k-tabela__cabeca">
      <tr>
        <CabecaOrdenavel coluna="processo" rotulo="Processo" inicial="ascending" ordem={ordem} aoOrdenar={aoOrdenar} /><th scope="col">Nº do processo</th>
        <CabecaOrdenavel coluna="setor" rotulo="Setor" inicial="ascending" ordem={ordem} aoOrdenar={aoOrdenar} /><th scope="col">Responsável</th>
        <CabecaOrdenavel coluna="parado" rotulo={<span className="sg-th-dica">Parado há</span>} ordem={ordem} aoOrdenar={aoOrdenar}
          extra={<DicaIcone sobre="Parado há" posicao="baixo"
            texto={`Dias úteis desde a última movimentação. É o número considerado no indicador “Sem movimentação há ${limites.dias_critico}+ dias úteis”. Âmbar a partir de ${limites.dias_atencao} dias úteis; vermelho a partir de ${limites.dias_critico}.`} />} />
        <CabecaOrdenavel coluna="protocolado" rotulo="Protocolado em" inicial="ascending" ordem={ordem} aoOrdenar={aoOrdenar} />
        <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Detalhes</span></th>
      </tr>
    </thead>
  );
}

/* ------------------------------------------------------------------------------------------- janela Acompanhar */

type Escolha = number | null | undefined;   // undefined: nada escolhido; null: "Sem obra" (so' em Outros)
const SINGULAR: Partial<Record<Categoria, string>> = { aditivos: "Aditivo", indenizatorios: "Indenizatório" };

function juntarComE(l: string[]): string {
  return l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l[l.length - 1]}` : l[0] ?? "";
}

function AcompanharProcesso({ processos, aoFechar, aoGravar, aoAbrirExistente }: {
  processos: ProcessoSiga[]; aoFechar: () => void; aoGravar: (id: number, nome: string) => Promise<void>; aoAbrirExistente: (id: number) => void;
}) {
  const [link, setLink] = useState("");
  const [categoria, setCategoria] = useState<Categoria | "">("");
  const [obra, setObra] = useState<Escolha>(undefined);
  const [medicao, trocarMedicao] = useState("");
  const [confirma, setConfirma] = useState(false);
  const setMedicao = (v: string) => { trocarMedicao(v); setConfirma(false); };
  const [complemento, setComplemento] = useState("");
  const [obras, setObras] = useState<ObraLista[] | null>(null);
  const [obrasErro, setObrasErro] = useState(false);
  const [medicoes, setMedicoes] = useState<{ obra: number; lista: MedicaoDaObraSiga[] } | null>(null);
  const [lista, setLista] = useState(false);
  const [procura, setProcura] = useState("");
  const [erroLink, setErroLink] = useState("");
  const [erroTopo, setErroTopo] = useState<{ texto: string; id: number | null } | null>(null);
  const [gravando, setGravando] = useState(false);
  const gatilho = useRef<HTMLButtonElement>(null);

  const lerObras = useCallback(() => {
    setObrasErro(false); setObras(null);
    api<ObraLista[]>("/api/contratos")
      .then(l => setObras([...l].filter(o => o.estado !== "encerrado").sort((a, b) => nomeDaObra(a).localeCompare(nomeDaObra(b), "pt-BR"))))
      .catch(() => setObrasErro(true));
  }, []);
  useEffect(() => { lerObras(); }, [lerObras]);
  useEffect(() => {
    if (categoria !== "medicoes" || typeof obra !== "number") return;
    let vale = true;
    api<MedicaoDaObraSiga[]>(`/api/siga/obras/${obra}/medicoes`)
      .then(l => { if (vale) setMedicoes({ obra, lista: l }); })
      .catch(() => { if (vale) setMedicoes({ obra, lista: [] }); });
    return () => { vale = false; };
  }, [categoria, obra]);

  // o link e' conferido assim que e' colado, antes de preencher o resto
  const existente = jaAcompanhado(link, processos);
  const obraEscolhida = typeof obra === "number" ? obras?.find(o => o.id === obra) ?? null : null;
  const medicoesDaObra = medicoes && medicoes.obra === obra ? medicoes.lista : null;
  const semMedicao = categoria === "medicoes" && medicoesDaObra !== null && medicoesDaObra.length === 0;
  const escolhida = categoria === "medicoes" ? medicoesDaObra?.find(m => String(m.id) === medicao) ?? null : null;
  const tituloMedicao = escolhida?.titulo ?? null;
  const pedeConfirmacao = outrosProcessos(escolhida) !== null;
  const previa = previaDoNome(categoria, obraEscolhida ? nomeDaObra(obraEscolhida) : null, tituloMedicao, complemento);

  const falta: string[] = [];
  if (!link.trim()) falta.push("o link do SIGA");
  if (!categoria) falta.push("a categoria", "a obra");     // a obra so' e' opcional em Outros (issue #1082)
  if (categoria && categoria !== "outros" && typeof obra !== "number") falta.push("a obra");
  if (categoria === "outros" && obra === undefined) falta.push("a obra (ou Sem obra)");
  if (categoria === "medicoes" && !semMedicao && !medicao) falta.push("a medição");
  if (pedeConfirmacao && !confirma) falta.push("a confirmação da medição");
  if (categoria === "outros" && obra === null && !complemento.trim()) falta.push("o complemento");
  const desligado = falta.length > 0 || gravando || existente !== null || semMedicao;

  async function gravar() {
    setErroLink(""); setErroTopo(null);
    if (!codigoDoLink(link)) {
      // o numero do processo nao basta: o robo le o processo pelo link (codigo `n=`)
      setErroLink(ehNumeroDeProcesso(link) ? "O número do processo não basta: cole o link enviado pelo órgão, que traz o código de acompanhamento"
        : "Link do SIGA inválido: cole o link enviado pelo órgão");
      return;
    }
    setGravando(true);
    try {
      const { id } = await api<{ id: number }>("/api/siga/processos-avulsos", { method: "POST", body: JSON.stringify({
        link: link.trim(), categoria, contrato_id: typeof obra === "number" ? obra : null,
        medicao_id: categoria === "medicoes" && medicao ? Number(medicao) : null,
        complemento: categoria === "medicoes" ? null : complemento.trim() || null,
      }) });
      await aoGravar(id, previa ?? link.trim());
    } catch (e) {
      // 409: o servidor ja' acompanha esse codigo e diz qual e' o processo
      const id = e instanceof ApiErro && e.status === 409 && typeof e.corpo?.id === "number" ? e.corpo.id as number : null;
      setErroTopo({ texto: mensagemDeErro(e), id });
      setGravando(false);
    }
  }

  const escolherObra = (v: Escolha) => { setObra(v); setMedicao(""); setLista(false); gatilho.current?.focus(); };
  const visiveis = (obras ?? []).filter(o => `${nomeDaObra(o)} ${o.obra_numero ?? ""} ${o.orgao}`.toLowerCase().includes(procura.trim().toLowerCase()));
  const prefixo = categoria ? SINGULAR[categoria] : undefined;
  const complementoObrigatorio = categoria === "outros" && obra === null;
  const valorObra = obraEscolhida ? <span className="k-seletor__valor">{nomeDaObra(obraEscolhida)}</span>
    : obra === null && categoria === "outros" ? <span className="k-seletor__valor">Sem obra</span>
    : <span className="k-seletor__espera">{categoria ? "Escolha a obra" : "Escolha antes a categoria"}</span>;
  const opcao = (v: Escolha, texto: string, apoio: string, chave: string) => (
    <button key={chave} type="button" className="k-lista-solta__item" role="option" aria-selected={obra === v} onClick={() => escolherObra(v)}>
      <span className="k-lista-solta__texto">{texto}<span className="k-lista-solta__apoio">{apoio}</span></span>
    </button>
  );
  const existenteTexto = existente ? `Este processo do SIGA já está sendo acompanhado: ${existente.obra ? `${existente.obra} · ${existente.o_que_e}` : existente.nome ?? existente.numero}.` : null;
  // o "ja' acompanhado" fica sob o link, no lugar da ajuda (issue #1082): no alto ele empurrava o formulario enquanto
  // se digitava, e o clique seguinte (Categoria) caia noutro lugar. O alto fica para a recusa do servidor.
  const topo = erroTopo;

  return (
    <Janela titulo="Acompanhar processo" largura="media" formulario aoFechar={() => { if (!gravando) aoFechar(); }}
      texto="Cole o link enviado pelo órgão. O processo é incluído na lista e lido automaticamente em seguida."
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" onClick={aoFechar} disabled={gravando}>Cancelar</button>
        <button type="button" className="k-botao k-botao--cheio" aria-busy={gravando || undefined} aria-disabled={gravando || undefined}
          disabled={desligado && !gravando} aria-describedby={desligado && !gravando && falta.length ? "sg-falta" : undefined}
          onClick={() => { if (!gravando) void gravar(); }}>
          {gravando ? <><Girador />Acompanhando…</> : "Acompanhar"}
        </button>
      </>}>
      <fieldset className="k-form__trava" disabled={gravando}>
        {topo && (
          <Aviso tom="ruim" titulo={topo.texto} papel="alert">
            {topo.id !== null && <button type="button" className="k-link" onClick={() => aoAbrirExistente(topo.id as number)}>Abrir o processo</button>}
          </Aviso>
        )}
        <div className="k-campo" data-estado={erroLink ? "erro" : undefined}>
          <label className="k-campo__rotulo" htmlFor="sg-j-link">Link do SIGA <span className="k-campo__obrigatorio">*</span></label>
          <input id="sg-j-link" className="k-campo__entrada" placeholder="https://…?n=…" autoComplete="off" spellCheck={false} maxLength={500}
            value={link} data-foco-inicial="" aria-invalid={erroLink ? true : undefined} aria-describedby={erroLink ? "sg-j-link-m" : "sg-j-link-a"}
            onChange={ev => { setLink(ev.target.value); setErroLink(""); setErroTopo(null); }} />
          {erroLink
            ? <p className="k-campo__mensagem" id="sg-j-link-m"><Icone nome="erro" tam={14} />{erroLink}</p>
            : existenteTexto && !erroTopo
            ? <p className="k-campo__mensagem" id="sg-j-link-a" role="alert"><Icone nome="erro" tam={14} /><span>{existenteTexto}</span>
                {existente && <> <button type="button" className="k-link" onClick={() => aoAbrirExistente(existente.id)}>Abrir o processo</button></>}</p>
            : <p className="k-campo__ajuda" id="sg-j-link-a">Aceita o link completo ou só o código, o que vem depois de n= no link.</p>}
        </div>
        <fieldset className="k-form__conjunto">
          <legend className="k-form__legenda">Categoria <span className="k-campo__obrigatorio">*</span></legend>
          <div className="k-form__opcoes" role="radiogroup">
            {CATEGORIAS.map(c => (
              <label key={c.categoria} className="k-escolha">
                <input className="k-escolha__bola" type="radio" name="sg-j-categoria" value={c.categoria} checked={categoria === c.categoria}
                  onChange={() => { setCategoria(c.categoria); if (c.categoria !== "outros" && obra === null) setObra(undefined); if (c.categoria !== "medicoes") setMedicao(""); }} />
                <span className="k-escolha__texto">{c.rotulo}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="k-campo">
          <span className="k-campo__rotulo" id="sg-j-obra-rot">Obra {categoria === "outros" ? <span className="k-campo__opcional">(opcional em Outros)</span> : <span className="k-campo__obrigatorio">*</span>}</span>
          {obrasErro ? (
            <Aviso tom="ruim" titulo="Não foi possível carregar as obras: o servidor não respondeu." papel="alert"
              acoes={<button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={lerObras}><Icone nome="atualizar" tam={16} />Tentar novamente</button>} />
          ) : obras === null ? (
            <p className="k-apoio sg-campo-carregando"><Girador className="k-icone--16 k-girador--marca" />Carregando obras…</p>
          ) : (
            <div className="k-seletor k-seletor--bloco sg-combo">
              <button ref={gatilho} type="button" id="sg-j-obra" className="k-seletor__gatilho" aria-expanded={lista} aria-haspopup="listbox"
                aria-labelledby="sg-j-obra-rot sg-j-obra" disabled={!categoria} onClick={() => { setLista(v => !v); setProcura(""); }}
                onKeyDown={ev => { if (ev.key === "Escape" && lista) { ev.stopPropagation(); ev.preventDefault(); setLista(false); } }}>
                {valorObra}<IconeKit nome="baixo" className="k-seletor__seta" />
              </button>
              {lista && (
                <div className="k-lista-solta k-lista-solta--esquerda k-lista-solta--largo sg-combo__lista"
                  onKeyDown={ev => { if (ev.key === "Escape") { ev.stopPropagation(); ev.preventDefault(); setLista(false); gatilho.current?.focus(); } }}>
                  <div className="k-seletor__busca">
                    <label className="k-procura k-procura--menu">
                      <span className="k-procura__lupa"><Icone nome="lupa" tam={16} /></span>
                      {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                      <input className="k-procura__campo" type="search" placeholder="Buscar obra…" aria-label="Buscar obra" autoFocus
                        value={procura} onChange={ev => setProcura(ev.target.value)} />
                    </label>
                  </div>
                  <div role="listbox" aria-label="Obra" className="sg-combo__opcoes">
                    {categoria === "outros" && opcao(null, "Sem obra", "O processo não é de uma obra da Lotufo", "sem")}
                    {visiveis.map(o => opcao(o.id, nomeDaObra(o), o.orgao, String(o.id)))}
                    {visiveis.length === 0 && <p className="k-lista-solta__vazio">Nenhuma obra com esse nome.</p>}
                  </div>
                </div>
              )}
            </div>
          )}
          {!categoria && obras !== null && !obrasErro && <p className="k-campo__ajuda">Escolha a categoria para liberar a obra.</p>}
        </div>
        {categoria === "medicoes" && (typeof obra !== "number" ? (
          <div className="k-campo k-campo--lista">
            <label className="k-campo__rotulo" htmlFor="sg-j-med">Medição <span className="k-campo__obrigatorio">*</span></label>
            <div className="k-campo__controle"><select id="sg-j-med" className="k-campo__entrada" disabled><option value="">Escolha antes a obra</option></select><IconeKit nome="baixo" className="k-campo__icone" /></div>
            <p className="k-campo__ajuda">Em Medições, o processo fica vinculado a uma medição em aberto da obra.</p>
          </div>
        ) : medicoesDaObra === null ? (
          <div className="k-campo"><span className="k-campo__rotulo">Medição <span className="k-campo__obrigatorio">*</span></span>
            <p className="k-apoio sg-campo-carregando"><Girador className="k-icone--16 k-girador--marca" />Carregando medições…</p></div>
        ) : semMedicao ? (
          <div className="k-campo" data-estado="erro"><span className="k-campo__rotulo">Medição <span className="k-campo__obrigatorio">*</span></span>
            <p className="k-campo__mensagem"><Icone nome="erro" tam={14} />Nenhuma medição em aberto nesta obra.</p></div>
        ) : (
          <div className="k-campo k-campo--lista">
            <label className="k-campo__rotulo" htmlFor="sg-j-med">Medição <span className="k-campo__obrigatorio">*</span></label>
            <div className="k-campo__controle">
              <select id="sg-j-med" className="k-campo__entrada" value={medicao} onChange={ev => setMedicao(ev.target.value)}>
                <option value="">Escolha a medição em aberto</option>
                {semProcessoAntes(medicoesDaObra).map(m => <option key={m.id} value={m.id}>{rotuloDaMedicao(m)}</option>)}
              </select>
              <IconeKit nome="baixo" className="k-campo__icone" />
            </div>
          </div>
        ))}
        {pedeConfirmacao && escolhida && <ConfirmarOutroProcesso id="sg-j-confirma" m={escolhida} ato="Ao acompanhar" confirma={confirma} aoMudar={setConfirma} />}
        {categoria && categoria !== "medicoes" && (
          <div className={`k-campo${prefixo ? " sg-compl" : ""}`} style={prefixo ? { ["--sg-prefixo" as string]: `${prefixo.length}ch` } : undefined}>
            <label className="k-campo__rotulo" htmlFor="sg-j-compl">Complemento {complementoObrigatorio
              ? <span className="k-campo__obrigatorio">*</span> : <span className="k-campo__opcional">(opcional)</span>}</label>
            <div className="k-campo__controle">
              {prefixo && <span className="k-campo__prefixo" aria-hidden="true">{prefixo}</span>}
              <input id="sg-j-compl" className="k-campo__entrada" maxLength={100} autoComplete="off"
                placeholder={categoria === "outros" ? "Licença ambiental de instalação…" : "de prazo…"} value={complemento}
                aria-describedby="sg-j-compl-a" onChange={ev => setComplemento(ev.target.value)} />
            </div>
            <div className="k-campo__rodape">
              <p className="k-campo__ajuda" id="sg-j-compl-a">{categoria === "outros"
                ? (complementoObrigatorio ? "Sem obra, o complemento é o nome do processo na lista." : "Descrição do processo.")
                : `Completa “${prefixo}” no nome: “${prefixo} de prazo”.`}</p>
              <span className="k-campo__contador">{complemento.length}/100</span>
            </div>
          </div>
        )}
        <div className="k-aviso sg-previa">
          <IconeKit nome="olho" className="k-aviso__icone" />
          <p className="k-aviso__texto">{previa ? <>Na lista: <strong>{previa}</strong></>
            : categoria === "outros" && obra === null ? "Preencha o complemento: sem obra, ele é o nome do processo na lista."
            : categoria === "medicoes" && typeof obra === "number" ? "Escolha a medição para ver o nome na lista."
            : "A prévia do nome aparece quando a categoria e a obra estiverem escolhidas."}</p>
        </div>
        {desligado && !gravando && !existente && falta.length > 0 && <p className="k-form__nota" id="sg-falta">Para acompanhar, preencha: {juntarComE(falta)}.</p>}
      </fieldset>
    </Janela>
  );
}

/* ------------------------------------------------------------------------------------------------ painel Filtrar */

function PainelFiltrar({ processos, filtros, visiveis, mudar, limpar }: {
  processos: ProcessoSiga[]; filtros: FiltrosSiga; visiveis: number; mudar: (f: FiltrosSiga) => void; limpar: () => void;
}) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);
  const comObra = processos.filter(p => p.contrato_id !== null);
  const contratantes = [...new Set(comObra.map(p => p.contratante).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const vivosDe = (c: string) => processos.filter(p => !p.encerrado && p.contratante === c).length;
  const semObra = processos.filter(p => p.contrato_id === null);
  const obras = new Map<number, string>();
  for (const p of comObra) {
    if (p.contrato_id !== null && (!filtros.contratantes.length || filtros.contratantes.includes(p.contratante ?? ""))) {
      obras.set(p.contrato_id, `${p.obra_numero ? `${p.obra_numero} · ` : ""}${p.obra ?? ""}`);
    }
  }
  const n = filtrosDoPainel(filtros);
  const fechar = () => { setAberto(false); botao.current?.focus(); };
  return (
    <div className="k-filtros" ref={raiz} onKeyDown={ev => { if (ev.key === "Escape" && aberto) { ev.stopPropagation(); fechar(); } }}>
      <button ref={botao} type="button" className="k-botao k-botao--contorno" aria-haspopup="dialog" aria-expanded={aberto} aria-controls="sg-painel"
        onClick={() => setAberto(v => !v)}>
        <IconeKit nome="funil" />Filtrar{n > 0 && <span className="k-contador k-contador--ativo">{n}</span>}
      </button>
      <div className="k-filtros__painel" id="sg-painel" role="dialog" aria-label="Filtros" hidden={!aberto}>
        <div className="k-filtros__topo">
          <span className="k-titulo-bloco">Filtros</span>
          <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" aria-label="Fechar os filtros" onClick={fechar}><IconeKit nome="x" /></button>
        </div>
        <fieldset className="k-filtros__grupo">
          <legend className="k-filtros__titulo">Contratante</legend>
          {contratantes.map(c => (
            <label key={c} className="k-filtros__opcao">
              <input className="k-marcar__caixa" type="checkbox" checked={filtros.contratantes.includes(c)}
                onChange={ev => {
                  const lista = ev.target.checked ? [...filtros.contratantes, c] : filtros.contratantes.filter(x => x !== c);
                  const obraFica = filtros.obra === null || !lista.length || lista.includes(comObra.find(p => p.contrato_id === filtros.obra)?.contratante ?? "");
                  mudar({ ...filtros, contratantes: lista, obra: obraFica ? filtros.obra : null });
                }} />
              <span className="k-filtros__texto">{c}</span><span className="k-contador">{vivosDe(c)}</span>
            </label>
          ))}
          {semObra.length > 0 && (
            <label className="k-filtros__opcao">
              <input className="k-marcar__caixa" type="checkbox" checked={filtros.semObra}
                onChange={ev => mudar({ ...filtros, semObra: ev.target.checked, obra: ev.target.checked ? null : filtros.obra })} />
              <span className="k-filtros__texto">Sem obra vinculada</span><span className="k-contador">{semObra.filter(p => !p.encerrado).length}</span>
            </label>
          )}
        </fieldset>
        <div className="k-filtros__grupo">
          <div className="k-campo k-campo--lista">
            <label className="k-filtros__titulo" htmlFor="sg-f-obra">Obra</label>
            <div className="k-campo__controle">
              <select className="k-campo__entrada" id="sg-f-obra" value={filtros.obra ?? ""}
                onChange={ev => mudar({ ...filtros, obra: ev.target.value ? Number(ev.target.value) : null, semObra: ev.target.value ? false : filtros.semObra })}>
                <option value="">Todas</option>
                {[...obras].sort((a, b) => a[1].localeCompare(b[1], "pt-BR")).map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
              </select>
              <IconeKit nome="baixo" className="k-campo__icone" />
            </div>
          </div>
        </div>
        <div className="k-filtros__pe">
          <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" onClick={limpar}>Limpar filtros</button>
          <span className="k-texto-fraco k-num" role="status">{visiveis === 0 ? "Nenhum processo" : visiveis === 1 ? "1 processo" : `${visiveis} processos`}</span>
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------------------------------------- pagina */

// `podeEditar`: os botoes que gravam (Acompanhar processo); o App passa `editar_cadastros` (#829). O Solicitar leitura
// segue o `pode_atualizar` do servidor (robo configurado e quem pode pedir).
export default function SigaPagina({ busca, ir, podeEditar = true }: { busca: Busca; ir: Ir; podeEditar?: boolean }) {
  const [dados, setDados] = useState<PainelSiga | null>(() => {
    const antes = lembrar<PainelSiga>("/api/siga");
    return antes ? semRodada(antes) : null;
  });
  const [erro, setErro] = useState("");
  const [tentando, setTentando] = useState(false);
  const [falhaAtualizar, setFalhaAtualizar] = useState<{ hora: string; motivo: string; lidaEm: string | null } | null>(null);
  const lidaEm = useRef<string | null>(null);      // a ultima resposta do servidor nesta abertura; nula com a de antes na tela
  const [bloco, vigiar] = useRelendo();
  const [texto, setTexto] = useState("");
  const [encAberto, setEncAberto] = useState(false);
  const [encMostrar, setEncMostrar] = useState(ENCERRADOS_POR_VEZ);
  const [janela, setJanela] = useState(false);
  const [sucesso, setSucesso] = useState<{ id: number; nome: string } | null>(null);
  const [destaque, setDestaque] = useState<number | null>(null);
  const [pedidoErro, setPedidoErro] = useState("");
  const [pedindo, setPedindo] = useState(false);
  // o fim da leitura acompanhada na tela: "" quando tudo se leu, ou o que faltou
  const [fim, setFim] = useState<string | null>(null);
  const acompanhada = useRef<{ antes: number; hora: string | null } | null>(null);

  useEffect(() => { guardarBuscaDaLista(busca); }, [busca]);
  const ordem = ordemDaBusca(busca.ordem, Object.keys(CHAVES_SIGA));
  const deslize = useDeslize(buscaDaOrdem(ordem));

  const carregar = useCallback(async () => {
    try {
      const d = await api<PainelSiga>("/api/siga");
      lidaEm.current = new Date().toISOString();
      setDados(d); setErro(""); setFalhaAtualizar(null);
    } catch (e) {
      const motivo = mensagemDeErro(e).replace(/\.$/, "");
      setErro(motivo);
      if (lidaEm.current === null) setDados(null);      // a conferencia que falhou: a lista de antes sai, para a falha aparecer
      setFalhaAtualizar({ hora: fmtHora(new Date().toISOString()), motivo, lidaEm: lidaEm.current });
    }
  }, []);
  useEffect(() => {
    if (lembrar("/api/siga")) vigiar(carregar); else void carregar();
  }, [carregar, vigiar]);
  const comRobo = dados !== null && roboAtivo(dados.robo);
  useEffect(() => {
    const relogio = window.setInterval(() => { void carregar(); }, comRobo ? RELER_COM_ROBO_MS : RELER_A_CADA_MS);
    return () => window.clearInterval(relogio);
  }, [carregar, comRobo]);
  // fim da leitura acompanhada na tela: o resultado fica alguns segundos no lugar da hora. "Concluída" so' com a rodada
  // acompanhada terminada, sem falha, com leitura gravada e sem processo de fora
  useEffect(() => {
    if (!dados) return;
    const { rodada, ultima } = dados.robo;
    if (roboAtivo(dados.robo)) {
      const a = acompanhada.current ?? { antes: ultima?.id ?? 0, hora: null };
      acompanhada.current = rodada ? { antes: rodada.id - 1, hora: rodada.iniciada_em } : a;
    } else if (acompanhada.current) {
      const { antes, hora } = acompanhada.current;
      acompanhada.current = null;
      const terminou = !!ultima && ultima.id > antes, inicio = hora ?? (terminou ? ultima.iniciada_em : null);
      const n = terminou ? ultima.nao_lidos.length : 0;
      setFim(!terminou || ultima.falha !== null || ultima.lidos === 0 ? `A leitura ${inicio ? `das ${fmtHora(inicio)}` : "solicitada"} não foi concluída`
        : n ? `Leitura das ${fmtHora(ultima.iniciada_em)}: ${n === 1 ? "1 processo não lido" : `${n} processos não lidos`}` : "");
    }
  }, [dados]);
  useEffect(() => {
    if (fim === null) return;
    const t = window.setTimeout(() => setFim(null), 10_000);
    return () => window.clearTimeout(t);
  }, [fim]);
  useEffect(() => {
    if (!sucesso) return;
    const t = window.setTimeout(() => setSucesso(null), 8_000);
    return () => window.clearTimeout(t);
  }, [sucesso]);

  const filtros = filtrosDaBusca(busca);
  const mudar = (f: FiltrosSiga) => {
    const b = buscaDosFiltros(f);
    trocarBusca({ categoria: b.categoria ?? null, situacao: b.situacao ?? null, contratante: b.contratante ?? null, obra: b.obra ?? null, "sem-obra": b["sem-obra"] ?? null });
  };
  const limpar = () => { setTexto(""); mudar({ ...filtros, situacao: null, contratantes: [], obra: null, semObra: false }); };
  const processos = useMemo(() => dados?.processos ?? [], [dados]);
  const unidades = useMemo(() => unidadesDe(processos), [processos]);

  async function pedirLeitura() {
    setPedindo(true); setPedidoErro("");
    try {
      await api("/api/siga/atualizar", { method: "POST", body: JSON.stringify({}), limite: LIMITE_SIGA });
      await carregar();
    } catch (e) { setPedidoErro(`Não foi possível solicitar a leitura: ${mensagemDeErro(e).replace(/^./, c => c.toLowerCase())}`); }
    finally { setPedindo(false); }
  }

  const rolarAte = (seletor: string) => window.setTimeout(() => {
    const tr = document.querySelector<HTMLElement>(seletor);
    tr?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    tr?.querySelector<HTMLElement>(".k-tabela__alvo")?.focus({ preventScroll: true });
  }, 0);

  const cabeca = (acoes?: ReactNode) => (
    <div className={pedidoErro ? "sg-cab sg-cab--erro" : "sg-cab"}>
      <CabecaPagina titulo="SIGA" caminho={[{ rotulo: "Operação" }]} apoio="Todo processo acompanhado no SIGA, por categoria e tempo sem movimentação." acoes={acoes} />
    </div>
  );

  const tentarDeNovo = <TentarNovamente tentando={tentando} icone={<Icone nome="atualizar" tam={16} />}
    aoTentar={() => { setTentando(true); void carregar().finally(() => setTentando(false)); }} />;
  const janelaAcompanhar = janela && (
    <AcompanharProcesso processos={processos} aoFechar={() => setJanela(false)}
      aoAbrirExistente={id => { setJanela(false); ir({ tela: "siga-processo", id }); }}
      aoGravar={async (id, nome) => {
        await carregar();
        setJanela(false); setSucesso({ id, nome }); setDestaque(id);
        rolarAte(`tr[data-id="${id}"]`);
      }} />
  );

  if (!dados) {
    if (erro) {
      // `aviso--falha`: a marca (sem estilo) que a prova usa para separar a falha de leitura do aviso de estado
      return <>{cabeca()}<div className="k-pilha aviso--falha">
        <Aviso tom="ruim" titulo={`Não foi possível ler os processos do SIGA: ${erro}.`} papel="alert"
          acoes={tentarDeNovo}>
          Os números e a lista aparecem quando a leitura for concluída.
        </Aviso>
      </div>{janelaAcompanhar}</>;
    }
    return <>{cabeca()}<div className="k-pilha">
      <div className="k-numeros k-numeros--soltos k-numeros--4" data-estado="carregando" aria-busy="true"><div className="k-numeros__grade">
        {["Acompanhados", "Sem movimentação há 10+ dias úteis", "Movimentados hoje", "Não lidos na última leitura"].map(r => (
          <div key={r} className="k-cartao k-numero k-numero--horizontal"><span className="k-numero__icone"><Esqueleto forma="icone" /></span>
            <span className="k-numero__textos"><span className="k-numero__rotulo">{r}</span><span className="k-numero__valor">—</span></span></div>
        ))}
      </div></div>
      <section className="k-cartao k-cartao--sem-recuo" aria-busy="true">
        <CabecaCartao titulo="Em andamento" />
        <AnuncioCarga rotulo="Carregando os processos…" />
        <div className="k-cartao__rolagem"><table className="k-tabela k-tabela--blocos sg-tabela" aria-label="Em andamento" aria-busy="true">
          <tbody>{[0, 1, 2, 3, 4].map(i => (
            <tr key={i} className="k-tabela__linha"><th scope="row" className="k-tabela__principal"><Esqueleto forma="longo" /><Esqueleto forma="rotulo" /></th>
              <td><Esqueleto forma="medio" /></td><td><Esqueleto forma="curto" /></td><td><Esqueleto forma="medio" /></td><td><Esqueleto forma="medio" /></td><td><Esqueleto forma="curto" /></td><td className="k-tabela__acao" /></tr>
          ))}</tbody>
        </table></div>
      </section>
    </div></>;
  }

  const robo = dados.robo;
  const limites = dados.limites;
  const vivos = processos.filter(p => p.encerrado === null);
  const encerrados = processos.filter(p => p.encerrado !== null);

  // --- cabecalho: a hora da leitura, Solicitar leitura, Acompanhar processo
  const resumo = dados.resumo_leitura;
  const naoLidos = dados.numeros.nao_lidos;
  const andaram = resumo?.andaram ?? 0;
  const linkAndaram = andaram === 0 ? "nenhum processo movimentado"
    : <button type="button" className="k-link" onClick={() => { limpar(); rolarAte("tr[data-andou]"); }}>{andaram === 1 ? "1 processo movimentado" : `${andaram} processos movimentados`}</button>;
  const linkNaoLidos = naoLidos > 0 && <> · <button type="button" className="k-link" onClick={() => mudar({ ...filtros, situacao: "nao-lidos" })}>{naoLidos === 1 ? "1 não lido" : `${naoLidos} não lidos`}</button></>;
  let leitura: ReactNode = null;
  const pedidoMaisAntigo = robo.pedidos[0];
  if (robo.estado === "lendo" && robo.rodada) {
    leitura = <span className="sg-leitura sg-leitura--robo" role="status"><Girador className="k-icone--16 k-girador--marca" />Lendo o SIGA · início às {fmtHora(robo.rodada.iniciada_em)} · {robo.rodada.tipo === "automatica" ? "leitura automática" : "leitura solicitada na tela"}</span>;
  } else if (robo.estado === "na_fila" && pedidoMaisAntigo) {
    leitura = <span className="sg-leitura sg-leitura--robo" role="status"><Icone nome="relogio" tam={16} />Solicitada às {fmtHora(pedidoMaisAntigo.pedido_em)} · aguardando a leitura automática</span>;
  } else if (fim) {
    leitura = <span className="sg-leitura sg-leitura--atrasada" role="status"><Icone nome="alerta" tam={16} />{fim}</span>;
  } else if (dados.lido_em && !dados.atrasado && ehHoje(dados.lido_em) && (fim !== null || andaram > 0)) {
    leitura = fim !== null
      ? <span className="sg-leitura sg-leitura--feita" role="status"><Icone nome="feito" tam={16} /><span>Leitura das {fmtHora(dados.lido_em)} concluída<br /><span className="sg-ponto"> · </span>{linkAndaram}{linkNaoLidos}</span></span>
      : <span className="sg-leitura sg-leitura--feita"><Icone nome="relogio" tam={16} /><span>Última leitura às {fmtHora(dados.lido_em)}<br /><span className="sg-ponto"> · </span>{linkAndaram}{linkNaoLidos}</span></span>;
  } else if (dados.lido_em) {
    const quando = ehHoje(dados.lido_em) && !dados.atrasado ? `às ${fmtHora(dados.lido_em)}` : `${fmtData(dados.lido_em).slice(0, 5)} às ${fmtHora(dados.lido_em)}`;
    leitura = <span className={`sg-leitura${dados.atrasado ? " sg-leitura--atrasada" : ""}`}><Icone nome={dados.atrasado ? "alerta" : "relogio"} tam={16} />Última leitura {quando}</span>;
  }
  const botaoPedir = situacaoDoBotao(robo, null);
  const pedir = dados.pode_atualizar && (
    <span className="sg-pedir">
      {botaoPedir === "lendo" || pedindo
        ? <button type="button" className="k-botao k-botao--contorno" aria-busy="true" aria-disabled="true"><Girador />{pedindo ? "Solicitando…" : "Lendo…"}</button>
        : botaoPedir === "na_fila"
          ? <button type="button" className="k-botao k-botao--contorno" aria-disabled="true"><IconeKit nome="relogio" />Na fila</button>
          : <button type="button" className="k-botao k-botao--contorno" onClick={() => void pedirLeitura()}><IconeKit nome="atualizar" />Solicitar leitura</button>}
      {pedidoErro && <p className="sg-pedir__erro" role="alert">{pedidoErro}</p>}
    </span>
  );
  const acompanhar = podeEditar && (
    <button type="button" className="k-botao k-botao--contorno" onClick={() => setJanela(true)}><IconeKit nome="somar" />Acompanhar processo</button>
  );

  // --- avisos da tela
  const avisosRobo = robo.avisos.filter(a => a.processo_id === null).map(textoDoAviso);
  const avisos = (
    <>
      {sucesso && (
        <Aviso tom="bom" titulo={`Processo acompanhado: ${sucesso.nome}.`} papel="status"
          acoes={<button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" onClick={() => {
            limpar(); setDestaque(sucesso.id); rolarAte(`tr[data-id="${sucesso.id}"]`);
          }}>Ver na lista</button>} />
      )}
      {dados.atrasado && dados.lido_em && (
        <Aviso tom="alerta" titulo={`Sem leitura do SIGA desde ${fmtData(dados.lido_em).slice(0, 5)} às ${fmtHora(dados.lido_em)}.`} papel="status">
          Os dias e setores abaixo podem estar desatualizados.
        </Aviso>
      )}
      {podeEditar && avisosRobo.length > 0 && (
        <div className="k-aviso k-aviso--ruim sg-aviso" role="alert">
          <IconeKit nome="selo-ruim" className="k-aviso__icone" />
          <p className="k-aviso__titulo">A leitura automática do SIGA apresentou falhas</p>
          {avisosRobo.map((t, i) => <p key={i} className="k-aviso__texto">{t}</p>)}
          <p className="k-aviso__texto"><strong>Os dias e setores abaixo podem estar desatualizados.</strong> Solicitar leitura faz uma nova tentativa; a falha também aparece nos avisos da Administração.</p>
        </div>
      )}
      {falhaAtualizar?.lidaEm && (
        <Aviso tom="alerta" titulo={`Não foi possível atualizar às ${falhaAtualizar.hora}: ${falhaAtualizar.motivo}.`} papel="alert"
          acoes={tentarDeNovo}>
          A lista exibida é das {fmtHora(falhaAtualizar.lidaEm)}{dados.lido_em ? ` e mostra a leitura automática das ${fmtHora(dados.lido_em)}` : ""}.
        </Aviso>
      )}
    </>
  );

  const acoes = (leitura || pedir || acompanhar) ? <>{leitura}{pedir}{acompanhar}</> : undefined;

  if (processos.length === 0) {
    return <>{cabeca(acoes)}<div className="k-pilha">
      {avisos}
      <section className="k-cartao"><div className="k-vazio k-vazio--acao">
        <h2 className="k-titulo-cartao">Nenhum processo acompanhado ainda.</h2>
        <p className="k-vazio__texto">O processo é incluído automaticamente quando a carta da medição é protocolada, ou quando você cola o link do SIGA.</p>
        {podeEditar && <div className="k-vazio__acoes"><button type="button" className="k-botao k-botao--contorno" onClick={() => setJanela(true)}><IconeKit nome="somar" />Acompanhar processo</button></div>}
      </div></section>
    </div>{janelaAcompanhar}</>;
  }

  // --- numeros: o recorte de todos os filtros menos o da situacao
  const recorte = vivos.filter(p => passaNosFiltros(p, filtros, texto, unidades, robo, "situacao"));
  const semLeituraHoje = !dados.lido_em || !ehHoje(dados.lido_em);
  const cartao = (sit: SituacaoFiltro | null, rotulo: string, icone: NomeIconeKit, tom: "neutro" | "ruim" | "bom" | "alerta") => {
    const v = sit ? recorte.filter(p => naSituacao(p, sit, robo)).length : recorte.length;
    const semDado = sit === "andaram-hoje" && semLeituraHoje;
    const marcado = sit ? filtros.situacao === sit : !filtros.situacao;
    const zero = !semDado && v === 0;
    return (
      <button key={rotulo} type="button" className={`k-cartao k-numero k-numero--horizontal k-numero--porta${semDado ? " k-numero--sem-dado" : ""}`}
        aria-pressed={marcado} disabled={semDado || (sit !== null && zero && !marcado)}
        onClick={() => mudar({ ...filtros, situacao: sit && filtros.situacao !== sit ? sit : null })}>
        <span className={`k-numero__icone${semDado || zero ? "" : ` k-numero__icone--${tom}`}`}><IconeKit nome={icone} /></span>
        <span className="k-numero__textos"><span className="k-numero__rotulo">{rotulo}</span>
          <span className="k-numero__valor">{semDado ? traco : v.toLocaleString("pt-BR")}</span></span>
      </button>
    );
  };

  // --- o cartao Em andamento
  const visiveis = ordenarPor(vivos.filter(p => passaNosFiltros(p, filtros, texto, unidades, robo)), ordem, CHAVES_SIGA);
  const encVis = filtros.situacao ? [] : encerrados.filter(p => passaNosFiltros(p, filtros, texto, unidades, robo))
    .sort((a, b) => (b.ultima?.data ?? "").localeCompare(a.ultima?.data ?? ""));
  const daCategoria = vivos.filter(p => !filtros.categoria || p.categoria === filtros.categoria).length;
  const alemDaCategoria = !!(filtros.situacao || filtros.contratantes.length || filtros.semObra || filtros.obra !== null || texto.trim());
  let fora = 0;
  if (filtros.contratantes.length && !filtros.semObra) {
    fora = vivos.filter(p => p.contrato_id === null && (!filtros.categoria || p.categoria === filtros.categoria)
      && passaNosFiltros(p, { ...filtros, contratantes: [], obra: null }, texto, unidades, robo)).length;
  }
  const botaoLimpar = <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" onClick={guardandoOFoco(limpar)}>Limpar filtros</button>;
  const nomeCategoria = filtros.categoria ? CATEGORIAS.find(c => c.categoria === filtros.categoria)?.rotulo : undefined;

  let corpo: ReactNode;
  if (visiveis.length === 0) {
    const emCat = nomeCategoria ? ` em ${nomeCategoria}` : "";
    const comBusca = texto.trim() ? ` com “${texto.trim()}”` : "";
    let msg: string, extra: ReactNode = null, botoes: ReactNode = null;
    if (encVis.length) {
      msg = `Nenhum processo em andamento${emCat}${comBusca}.`;
      extra = <p className="k-vazio__texto">{encVis.length === 1 ? "1 processo encerrado aparece" : `${encVis.length} processos encerrados aparecem`} {encAberto ? "abaixo" : "nos Encerrados, abaixo"}.</p>;
      botoes = <>{!encAberto && <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-controls="sg-enc" onClick={() => setEncAberto(true)}>Ver os encerrados ({encVis.length})</button>}{alemDaCategoria && botaoLimpar}</>;
    } else if (alemDaCategoria) {
      msg = "Nenhum processo com esses filtros.";
      botoes = <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={guardandoOFoco(limpar)}>Limpar filtros</button>;
    } else msg = `Nenhum processo em andamento${emCat}.`;
    corpo = (
      <tbody><tr className="k-tabela__vazia"><td colSpan={COLUNAS}>
        <div className={`k-vazio k-vazio--tabela${botoes ? " k-vazio--filtro" : ""}`}>
          <p className="k-vazio__texto">{msg}</p>{extra}{botoes && <div className="k-vazio__acoes">{botoes}</div>}
        </div>
      </td></tr></tbody>
    );
  } else if (!filtros.categoria) {
    corpo = CATEGORIAS.map(c => {
      const grupo = visiveis.filter(p => p.categoria === c.categoria);
      if (!grupo.length) return null;
      return (
        <tbody key={c.categoria} aria-label={c.rotulo}>
          <tr className="k-tabela__grupo"><th scope="rowgroup" colSpan={COLUNAS}>
            <span className="k-tabela__grupo-nome">{c.rotulo}</span><span className="k-contador">{grupo.length}</span>
          </th></tr>
          {grupo.map(p => <Linha key={p.id} p={p} robo={robo} podeEditar={podeEditar} ir={ir} destaque={destaque === p.id} />)}
        </tbody>
      );
    });
  } else {
    corpo = <tbody>{visiveis.map(p => <Linha key={p.id} p={p} robo={robo} podeEditar={podeEditar} ir={ir} destaque={destaque === p.id} />)}</tbody>;
  }
  const encMostrados = encVis.slice(0, encMostrar);

  return (
    <>
      {cabeca(acoes)}
      <div className="k-pilha" ref={bloco}>
        {avisos}
        <div className="k-numeros k-numeros--soltos k-numeros--4" role="group" aria-label="Filtrar pela situação"><div className="k-numeros__grade">
          {cartao(null, "Acompanhados", "orgao", "neutro")}
          {cartao("parados", `Sem movimentação há ${limites.dias_critico}+ dias úteis`, "relogio", "ruim")}
          {cartao("andaram-hoje", "Movimentados hoje", "feito", "bom")}
          {cartao("nao-lidos", "Não lidos na última leitura", "alerta", "alerta")}
        </div></div>
        <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="sg-t-lista">
          <div className="k-cartao__cabeca">
            <div className="k-cartao__titulos"><div className="k-cartao__titulo-linha"><h2 className="k-titulo-cartao" id="sg-t-lista">Em andamento</h2></div></div>
            <div className="k-cartao__acoes k-cartao__acoes--esticar">
              <label className="k-procura sg-procura">
                <span className="k-procura__lupa"><IconeKit nome="lupa" /></span>
                <input className="k-procura__campo" type="search" placeholder="Buscar obra ou processo…" aria-label="Buscar obra ou processo"
                  value={texto} onChange={ev => setTexto(ev.target.value)} />
              </label>
              <PainelFiltrar processos={processos} filtros={filtros} visiveis={visiveis.length} mudar={mudar} limpar={limpar} />
            </div>
            {alemDaCategoria && (
              <p className="k-filtros__resumo k-cartao__linha" role="status">
                <span className="k-filtros__contagem">Mostrando <strong>{visiveis.length}</strong> de <strong>{daCategoria}</strong></span>
                <span aria-hidden="true">·</span>{botaoLimpar}
                {fora > 0 && (
                  <span className="sg-fora">
                    <span className="k-sep" aria-hidden="true">·</span>
                    <DicaIcone sobre="os processos sem obra" posicao="baixo" alinhar="inicio"
                      texto="Processo sem obra vinculada não tem contratante, por isso não aparece no filtro por contratante. Incluir mostra também os processos sem obra, de qualquer contratante." />
                    <span>{fora === 1 ? "1 processo sem obra vinculada (de qualquer contratante) não está incluído" : `${fora} processos sem obra vinculada (de qualquer contratante) não estão incluídos`}</span>
                    <span aria-hidden="true">·</span>
                    <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" onClick={() => mudar({ ...filtros, semObra: true, obra: null })}>Incluir</button>
                  </span>
                )}
              </p>
            )}
            <div className="k-cartao__linha sg-chips-linha">
              <Chips rotulo="Categoria">
                {[{ categoria: null as Categoria | null, rotulo: "Todos" }, ...CATEGORIAS].map(c => (
                  <Chip key={c.rotulo} rotulo={c.rotulo} ligado={filtros.categoria === c.categoria}
                    contagem={vivos.filter(p => passaNosFiltros(p, filtros, texto, unidades, robo, "categoria") && (c.categoria === null || p.categoria === c.categoria)).length}
                    aoAlternar={() => { setEncAberto(false); setEncMostrar(ENCERRADOS_POR_VEZ); mudar({ ...filtros, categoria: c.categoria }); }} />
                ))}
              </Chips>
            </div>
          </div>
          <div className="k-cartao__rolagem">
            <table ref={deslize} className="k-tabela k-tabela--blocos sg-tabela" aria-labelledby="sg-t-lista">
              <CabecaDaTabela limites={limites} ordem={ordem} aoOrdenar={o => trocarBusca({ ordem: buscaDaOrdem(o) })} />
              {corpo}
              {encVis.length > 0 && (
                <tbody>
                  <tr className="k-tabela__grupo k-tabela__grupo--abre"><th scope="rowgroup" colSpan={COLUNAS}>
                    <button type="button" className="k-tabela__grupo-botao" aria-expanded={encAberto} aria-controls="sg-enc"
                      onClick={() => { setEncAberto(v => !v); setEncMostrar(ENCERRADOS_POR_VEZ); }}>
                      <IconeKit nome="direita" className="k-icone--16 k-tabela__seta" /><span className="k-tabela__grupo-nome">Encerrados</span><span className="k-contador">{encVis.length}</span>
                    </button>
                    <span className="k-tabela__grupo-nota">· medições recebidas, arquivados, juntados e encerrados manualmente</span>
                  </th></tr>
                </tbody>
              )}
              {encVis.length > 0 && encAberto && (
                <tbody id="sg-enc">{encMostrados.map(p => <Linha key={p.id} p={p} robo={robo} podeEditar={podeEditar} ir={ir} destaque={false} />)}</tbody>
              )}
            </table>
          </div>
          {encAberto && encVis.length > encMostrados.length && (
            <footer className="k-cartao__pe k-cartao__pe--centro">
              <span className="k-texto-fraco k-num">Mostrando {encMostrados.length} de {encVis.length} encerrados</span>
              <span className="k-texto-fraco" aria-hidden="true">·</span>
              <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" onClick={() => setEncMostrar(n => n + ENCERRADOS_POR_VEZ)}>Carregar mais</button>
            </footer>
          )}
        </section>
      </div>
      {janelaAcompanhar}
    </>
  );
}
