import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { api, ApiErro, comPontoFinal, mensagemDeErro, semResposta } from "./api";
import { brl } from "./formato";
import { Girador, IconeKit } from "./iconesKit";
import {
  copiarTexto, emDiasUteis, linkExterno, nomeDaLicitacao, orgaoDaLinha,
  type AnaliseDoEdital, type ComandoDaAnalise, type LinhaLicitacao, type MudancaDaFavorita, type SituacaoDoPrazo,
} from "./licitacoesDados";
import { curto } from "./obrasDados";
import { Aviso, Carregando, Dica, Falha, Janela, Selo } from "./pecasKit";
import { useMesmoPedido } from "./pedidoConferido";
import { fmtDataPura, fmtDiaNoAno } from "./tempo";
import "./licitacoes.css";

// As pecas das quatro abas de Licitacoes no kit (prototipo aprovado de 03/12/2026, docs/adr/0030): as celulas da
// licitacao (o orgao com o edital e o objeto, o local, o valor, a sessao, os prazos), os menus da linha (Descartar com o
// "Outro", a Etapa), a faixa do que se fez com o Desfazer e as janelas (Analisar o edital, Remover dos favoritos). Tudo o
// que e' limite, situacao ou ordem vem do servidor; aqui so' se desenha.

export const Traco = () => <span className="k-vazio-valor">—</span>;
const Sub = ({ children }: { children: ReactNode }) => <span className="k-tabela__sub">{children}</span>;

/** Data e hora como o vocabulario escreve: "16/12 às 09:00" no ano de hoje, "12/01/2027 às 09:00" em outro. */
export function dataHora(data: string, hora?: string | null): string {
  return `${fmtDiaNoAno(data) ?? fmtDataPura(data)}${hora ? ` às ${hora}` : ""}`;
}

/** O valor abreviado ("R$ 123,4 mi"), com o exato na dica. */
export function Moeda({ centavos }: { centavos: number }) {
  return (
    <Dica texto={brl(centavos)}>
      <span className="k-moeda k-moeda--abreviada" tabIndex={0}>{curto(centavos)}</span>
    </Dica>
  );
}

/** Os dias uteis ate' o prazo, no selo da situacao que o servidor leu: critico em vermelho, vence em breve em ambar. Sem
 *  situacao, ou com o prazo passado, nada. */
export function SeloDosDias({ dias, hoje, situacao, passado }: {
  dias: number | null; hoje: boolean; situacao: SituacaoDoPrazo; passado: boolean;
}) {
  const texto = passado || !situacao ? null : emDiasUteis(dias, hoje);
  if (!texto) return null;
  return <Selo tom={situacao === "critico" ? "ruim" : "alerta"} pequeno glifo={false} className="k-prazo">{texto}</Selo>;
}

type Linha = Pick<LinhaLicitacao, "orgao" | "sigla_orgao" | "edital" | "modalidade" | "link" | "objeto">;

/** A licitacao que o radar diz suspensa: a sessao marcada pode nao acontecer. */
export const SeloSuspensa = () => <Selo tom="alerta" pequeno glifo={false}>Suspensa</Selo>;

/** O nome da licitacao: o orgao em cinza e o edital, com o link do edital (outra aba) quando ha'. `fora`: fora da tabela
 *  (o cartao do quadro, a janela), em texto forte. */
export function NomeDaLicitacao({ l, fora }: { l: Linha; fora?: boolean }) {
  const href = linkExterno(l.link);
  const edital = l.edital || l.modalidade || (href ? "Edital" : "");
  const miolo = <><span className={fora ? "k-texto-fraco" : "k-tabela__numero"}>{orgaoDaLinha(l)}{edital && " · "}</span>{edital}</>;
  if (fora) {
    return (
      <span className="k-texto k-texto--forte lc-nome">
        {href
          ? <a className="k-link k-link--icone" href={href} target="_blank" rel="noopener noreferrer">{miolo}<IconeKit nome="externo" className="k-icone--14" />
              <span className="k-so-leitor"> (abre o edital em outra aba)</span></a>
          : miolo}
      </span>
    );
  }
  return href
    ? <a className="k-tabela__titulo" href={href} target="_blank" rel="noopener noreferrer">{miolo} <IconeKit nome="externo" className="k-icone--14" />
        <span className="k-so-leitor"> (abre o edital em outra aba)</span></a>
    : <span className="k-tabela__titulo">{miolo}</span>;
}

/** A celula da licitacao: o nome, os selos (as regras do radar, a possivel duplicidade, Nova, Suspensa), o objeto em
 *  duas linhas e, na recomendada, o motivo em uma (inteiro na dica). */
export function CelulaDaLicitacao({ l, selos, motivo }: { l: Linha & Pick<LinhaLicitacao, "suspensa">; selos?: ReactNode[]; motivo?: string }) {
  const visiveis = [l.suspensa && <SeloSuspensa key="suspensa" />, ...(selos ?? [])].filter(Boolean);
  return (
    <>
      <NomeDaLicitacao l={l} />
      {visiveis.length > 0 && <Sub><span className="k-pilha k-pilha--linha k-pilha--1">{visiveis}</span></Sub>}
      {l.objeto && <p className="k-texto lc-objeto">{l.objeto}</p>}
      {motivo && (
        <Dica texto={motivo}>
          <span className="k-tabela__sub lc-motivo" tabIndex={0}><span className="k-so-leitor">Motivo: </span>{motivo}</span>
        </Dica>
      )}
    </>
  );
}

/** O local da obra: a cidade e, embaixo, a UF com a distancia. Na recomendada, o local que o radar mandou com ela. */
export function Local({ l }: { l: LinhaLicitacao }) {
  const rec = l.recomendada;
  const cidade = rec ? rec.cidade : l.cidade;
  const km = rec ? rec.km : l.km;
  if (!cidade && km === null) return <Traco />;
  const apoio = [l.uf, km !== null ? `${km.toLocaleString("pt-BR")} km` : ""].filter(Boolean).join(" · ");
  return <>{cidade ? <span>{cidade}</span> : <Traco />}{apoio && <Sub>{apoio}</Sub>}</>;
}

/** O valor estimado; sem valor, o que o radar diz no lugar ("sigiloso") ou o traco. `origem`: o rotulo do valor embaixo
 *  ("valor do lote 2"). */
export function Valor({ l, origem }: { l: Pick<LinhaLicitacao, "valor_centavos" | "valor_rotulo">; origem?: boolean }) {
  if (l.valor_centavos === null) return l.valor_rotulo ? <span className="k-texto-fraco">{l.valor_rotulo}</span> : <Traco />;
  return <><Moeda centavos={l.valor_centavos} />{origem && l.valor_rotulo && <Sub>{l.valor_rotulo}</Sub>}</>;
}

/** A sessao: data e hora e, embaixo, os dias uteis no selo. A sessao que passou (licitacao encerrada) fica so' com a
 *  data, em cinza. */
export function Sessao({ l }: { l: LinhaLicitacao }) {
  if (!l.data_sessao) return <Traco />;
  if (l.encerrada) return <span className="k-num k-texto-fraco">{fmtDiaNoAno(l.data_sessao) ?? fmtDataPura(l.data_sessao)}</span>;
  return (
    <div>
      <span className="k-num">{dataHora(l.data_sessao, l.hora_sessao)}</span>
      {l.prazo && <Sub><SeloDosDias dias={l.dias_uteis} hoje={l.sessao_hoje} situacao={l.prazo} passado={false} /></Sub>}
    </div>
  );
}

type PrazoNaTela = {
  rotulo: string; data: string; hora: string | null; dias_uteis: number | null; passado: boolean; hoje: boolean;
  situacao: SituacaoDoPrazo; aviso?: string;
};

/** Um prazo da favorita: o nome em cinza, a data com a hora e o selo dos dias; o aviso do dossie (as duas datas) com o
 *  link do edital para conferir. `corre`: falso na favorita encerrada, que fica so' com o nome e a data. */
export function Prazo({ p, link, corre = true }: { p: PrazoNaTela; link?: string; corre?: boolean }) {
  const href = linkExterno(link);
  return (
    <div className="k-pilha k-pilha--1">
      <span className="k-pilha k-pilha--linha k-pilha--2">
        <span className="k-num"><span className="k-texto-fraco">{p.rotulo}</span> {corre ? dataHora(p.data, p.hora) : fmtDiaNoAno(p.data) ?? fmtDataPura(p.data)}</span>
        {corre && <SeloDosDias dias={p.dias_uteis} hoje={p.hoje} situacao={p.situacao} passado={p.passado} />}
      </span>
      {corre && p.aviso && !p.passado && (
        <Sub>
          <span className="lc-aviso-dossie"><IconeKit nome="alerta" className="k-icone--14" />
            <span>{p.aviso}{href && <> <span className="k-sep" aria-hidden="true">·</span> <a className="k-link" href={href} target="_blank" rel="noopener noreferrer">Conferir no edital ↗</a></>}</span>
          </span>
        </Sub>
      )}
    </div>
  );
}

/** A etapa em selo neutro e o que o dossie diz alem dela (Suspensa e o que esta' pendente em ambar). `suspensa`: a linha ja'
 *  leva o selo pela situacao da licitacao, e o do dossie nao o repete. */
export function SelosDoDossie({ selos: todos, suspensa }: { selos: string[]; suspensa: boolean }) {
  const selos = suspensa ? todos.filter(s => !/^suspensa$/i.test(s)) : todos;
  if (selos.length === 0) return null;
  return (
    <Sub>
      <span className="k-pilha k-pilha--linha k-pilha--1">
        {selos.map((s, i) => <Selo key={`${i}-${s}`} pequeno tom={/suspensa|pendente/i.test(s) ? "alerta" : "neutro"} glifo={false}>{s}</Selo>)}
      </span>
    </Sub>
  );
}

/** Ate' quantas letras o que mudou vai inteiro na linha. O objeto reescrito vem com o de antes e o de depois, ate' 600. */
const MUDANCA_CURTA = 100;

/** Uma mudanca da favorita: o rotulo com a data e, embaixo, o que mudou, como o radar escreveu; o texto comprido vai em
 *  duas linhas, com o Ver tudo. A que ninguem viu, em negrito com o ponto azul; a ja' vista, em cinza. */
export function MudancaDaLinha({ m, nova }: { m: MudancaDaFavorita; nova: boolean }) {
  const [inteira, setInteira] = useState(false);
  const comprida = (m.texto ?? "").length > MUDANCA_CURTA;
  const ver = inteira ? "Ver menos" : "Ver tudo";
  return (
    <div>
      <span className={`k-texto ${nova ? "k-texto--forte" : "k-texto-fraco"}`}>
        {nova && <span className="lc-ponto" aria-hidden="true" />}{m.rotulo} <span className="k-texto-fraco k-num">{fmtDiaNoAno(m.data) ?? m.data}</span>
        {nova && <span className="k-so-leitor"> (não vista)</span>}
      </span>
      {m.texto && <Sub>
        <span className={`lc-mudou${comprida && !inteira ? " lc-mudou--cortado" : ""}`}>{m.texto}</span>
        {comprida && <button type="button" className="k-link lc-link-botao" aria-expanded={inteira} aria-label={`${ver}: ${m.rotulo}`}
          onClick={() => setInteira(!inteira)}>{ver}</button>}
      </Sub>}
    </div>
  );
}

/** O recado curto sob o ato da linha: a recusa do servidor. */
export function Recado({ children, tom = "ruim" }: { children: ReactNode; tom?: "ruim" | "alerta" }) {
  return <span className={`lc-recado lc-recado--${tom}`} role={tom === "ruim" ? "alert" : "status"}>{children}</span>;
}

/** O botao de uma decisao: com ela em curso, o girador e o gerundio; com outra em curso na pagina, desligado. */
export function BotaoDecisao({ classe, emCurso, ocupada, gerundio, icone, rotulo, nome, aoClicar }: {
  classe: string; emCurso: boolean; ocupada: boolean; gerundio: string; icone?: "estrela"; rotulo: string; nome: string;
  aoClicar: () => void;
}) {
  return (
    <button type="button" className={classe} aria-label={emCurso ? undefined : `${rotulo}: ${nome}`}
      aria-busy={emCurso || undefined} aria-disabled={emCurso || undefined} disabled={ocupada && !emCurso}
      onClick={() => { if (!emCurso) aoClicar(); }}>
      {emCurso ? <><Girador />{gerundio}</> : <>{icone && <Estrela />}{rotulo}</>}
    </button>
  );
}

/** A estrela da favorita (o kit nao tem o desenho): traco de 1,5 como os outros icones. */
export function Estrela() {
  return (
    <svg className="k-icone" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" aria-hidden="true">
      <path d="m12 3.5 2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9Z" />
    </svg>
  );
}

/* ------------------------------------------------------------------ menus da linha */

/** Um item do menu solto: escolha (com `marcado` vira menuitemradio), subtitulo ou separador. */
export type ItemSolto =
  | { rotulo: string; aoEscolher: () => void; marcado?: boolean; perigo?: boolean }
  | { subtitulo: string };

/** A lista solta (.k-lista-solta) presa ao gatilho, em position: fixed medido por ele, para a rolagem da tabela nao cortar;
 *  vira para cima quando nao cabe embaixo. Setas, Home/End e Esc; o clique fora fecha. `painel`: no lugar dos itens, um
 *  conteudo (o campo do "Outro"), com role="dialog". */
export function MenuSolto({ gatilho, titulo, itens, painel, aoFecharPainel, desligado, emCurso, gerundio, nome, classe }: {
  gatilho: ReactNode; titulo?: string; itens: ItemSolto[]; painel?: ReactNode; aoFecharPainel?: () => void;
  desligado?: boolean; emCurso?: boolean; gerundio?: string; nome: string; classe: string;
}) {
  const id = useId();
  const [aberto, setAberto] = useState(false);
  const [posicao, setPosicao] = useState<CSSProperties>();
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const lista = useRef<HTMLDivElement>(null);
  const comPainel = aberto && painel !== undefined && painel !== null;

  const fechar = useCallback((devolver = true) => {
    setAberto(false);
    aoFecharPainel?.();
    if (devolver) botao.current?.focus();
  }, [aoFecharPainel]);

  // a decisao saiu: a lista fecha (aberta, ela tapava a recusa e punha outro item embaixo do mouse), e o foco fica no
  // botao. O `painel` continua como estava: se o servidor recusar, o gatilho o reabre
  useEffect(() => {
    if (!emCurso) return;
    if (lista.current?.contains(document.activeElement)) botao.current?.focus();
    setAberto(false);
  }, [emCurso]);

  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) fechar(false); };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto, fechar]);

  const posicionar = useCallback(() => {
    const g = botao.current;
    if (!g) return;
    const r = g.getBoundingClientRect();
    const alto = lista.current?.offsetHeight ?? 0;
    const largo = lista.current?.offsetWidth ?? 0;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const cima = alto > 0 && r.bottom + 8 + alto > window.innerHeight && r.top - 8 - alto >= 0;
    const esquerda = Math.max(12, Math.min(r.left, vw - 12 - largo));
    setPosicao({ position: "fixed", left: esquerda, right: "auto", ...(cima ? { top: "auto", bottom: window.innerHeight - r.top + 8 } : { top: r.bottom + 8, bottom: "auto" }) });
  }, []);

  useLayoutEffect(() => {
    if (!aberto) return;
    posicionar();
    window.addEventListener("resize", posicionar);
    window.addEventListener("scroll", posicionar, true);
    return () => { window.removeEventListener("resize", posicionar); window.removeEventListener("scroll", posicionar, true); };
  }, [aberto, comPainel, posicionar]);

  useLayoutEffect(() => {
    if (!aberto) return;
    const l = lista.current;
    if (!l) return;
    if (comPainel) { l.querySelector<HTMLElement>("input")?.focus(); return; }
    (l.querySelector<HTMLElement>('[aria-checked="true"]') ?? l.querySelector<HTMLElement>("[role^=menuitem]"))?.focus();
  }, [aberto, comPainel]);

  const noMenu = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); fechar(); return; }
    if (comPainel) return;
    const l = Array.from(lista.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);
    const i = l.indexOf(document.activeElement as HTMLElement);
    const alvo = ev.key === "ArrowDown" ? (i + 1) % l.length : ev.key === "ArrowUp" ? (i - 1 + l.length) % l.length
      : ev.key === "Home" ? 0 : ev.key === "End" ? l.length - 1 : -1;
    if (alvo >= 0) { ev.preventDefault(); l[alvo]?.focus(); }
    else if (ev.key === "Tab") fechar(false);
  };
  const marcavel = itens.some(i => "marcado" in i);
  return (
    <div className="k-mais" ref={raiz}>
      <button ref={botao} type="button" className={classe} aria-haspopup="menu" aria-expanded={aberto} aria-controls={`${id}-menu`}
        aria-label={emCurso ? undefined : nome} aria-busy={emCurso || undefined} aria-disabled={emCurso || undefined}
        disabled={desligado && !emCurso}
        onClick={() => { if (emCurso) return; if (aberto) fechar(); else setAberto(true); }}
        onKeyDown={ev => { if (ev.key === "ArrowDown" && !aberto) { ev.preventDefault(); setAberto(true); } }}>
        {emCurso ? <><Girador />{gerundio}</> : gatilho}
      </button>
      <div ref={lista} className={`k-lista-solta lc-solta${comPainel ? " k-lista-solta--largo" : ""}`} id={`${id}-menu`}
        role={comPainel ? "dialog" : "menu"} aria-label={titulo ?? nome} hidden={!aberto} style={aberto ? posicao : undefined} onKeyDown={noMenu}>
        {comPainel ? painel : (
          <>
            {titulo && <p className="k-lista-solta__titulo" aria-hidden="true">{titulo}</p>}
            {itens.map((it, i) => "subtitulo" in it
              ? [<hr key={`s${i}`} className="k-lista-solta__separador" />,
                 <p key={`t${i}`} className="k-lista-solta__titulo" aria-hidden="true">{it.subtitulo}</p>]
              : (
                <button key={i} type="button" tabIndex={-1} role={marcavel ? "menuitemradio" : "menuitem"}
                  aria-checked={marcavel ? !!it.marcado : undefined}
                  className={`k-lista-solta__item${it.perigo ? " k-lista-solta__item--perigo" : ""}`}
                  onClick={() => { it.aoEscolher(); if (!(it.rotulo.endsWith("…") && !it.perigo)) fechar(false); }}>
                  <span className="k-lista-solta__texto">{it.rotulo}</span>
                  {marcavel && <IconeKit nome="visto" className="k-lista-solta__visto" />}
                </button>
              ))}
          </>
        )}
      </div>
    </div>
  );
}

/** O "Descartar ▾" da linha (decisao 2 do dono, 03/12/2026): o motivo grava na hora, com Desfazer na faixa. "Outro…"
 *  troca a lista por um campo curto e opcional ("Qual é o motivo?", ate' 120 caracteres). O texto so' se limpa quando o
 *  servidor aceita: na recusa, Descartar abre de novo no campo, com o que a pessoa escreveu. */
export function MenuDescartar({ l, motivos, ocupada, emCurso, aoDescartar }: {
  l: LinhaLicitacao; motivos: { motivo: string; rotulo: string }[]; ocupada: boolean; emCurso: boolean;
  /** diz se o servidor aceitou */
  aoDescartar: (motivo: string, texto?: string) => Promise<boolean>;
}) {
  const [outro, setOutro] = useState(false);
  const [texto, setTexto] = useState("");
  const idCampo = useId();
  const enviarOutro = async () => {
    if (await aoDescartar("outro", texto.trim() || undefined)) { setOutro(false); setTexto(""); }
  };
  const painel = outro ? (
    <>
      <p className="k-lista-solta__titulo" aria-hidden="true">Motivo do descarte: Outro</p>
      <form className="lc-outro" onSubmit={ev => { ev.preventDefault(); void enviarOutro(); }}>
        <div className="k-campo">
          <label className="k-campo__rotulo" htmlFor={idCampo}>Qual é o motivo? <span className="k-campo__opcional">(opcional)</span></label>
          <input id={idCampo} className="k-campo__entrada" type="text" maxLength={120} autoComplete="off" value={texto}
            onChange={ev => setTexto(ev.target.value)} />
        </div>
        <div className="k-botao-lista lc-outro__acoes">
          <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setOutro(false)}>Voltar</button>
          <button type="submit" className="k-botao k-botao--cheio k-botao--pequeno">Descartar</button>
        </div>
      </form>
    </>
  ) : undefined;
  return (
    <MenuSolto nome={`Descartar: ${nomeDaLicitacao(l)}`} classe="k-botao k-botao--contorno k-botao--pequeno"
      gatilho={<>Descartar<IconeKit nome="baixo" className="k-botao__seta" /></>} titulo="Motivo do descarte"
      desligado={ocupada} emCurso={emCurso} gerundio="Descartando…" painel={painel} aoFecharPainel={() => setOutro(false)}
      itens={motivos.map(m => m.motivo === "outro"
        ? { rotulo: "Outro…", aoEscolher: () => setOutro(true) }
        : { rotulo: m.rotulo, aoEscolher: () => void aoDescartar(m.motivo) })} />
  );
}

/* ------------------------------------------------------------------ a faixa do que se fez */

/** O que a pagina diz depois de uma decisao: o texto, o Desfazer (quando a decisao se desfaz) e um link a mais. */
export type Retorno = { texto: ReactNode; desfazer?: () => Promise<void>; extra?: ReactNode; tom?: "bom" | "ruim" };

/** A faixa de retorno, presa logo abaixo do topo enquanto a pagina rola: quem decide no meio da lista ve o que fez e o
 *  Desfazer. A regiao viva fica sempre na pagina, mesmo vazia (a que so' aparece junto com o texto nem sempre e' lida). */
export function Faixa({ retorno }: { retorno: Retorno | null }) {
  const [desfazendo, setDesfazendo] = useState(false);
  useEffect(() => { setDesfazendo(false); }, [retorno]);
  if (!retorno) return <div role="status" aria-live="polite" className="k-so-leitor" />;
  const desfazer = retorno.desfazer;
  const acoes = (retorno.extra || desfazer) && (
    <>
      {retorno.extra}
      {desfazer && (
        <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy={desfazendo || undefined}
          aria-disabled={desfazendo || undefined} onClick={() => { if (!desfazendo) { setDesfazendo(true); void desfazer(); } }}>
          {desfazendo && <Girador />}Desfazer
        </button>
      )}
    </>
  );
  return (
    <div className="lc-faixa" role={retorno.tom === "ruim" ? "alert" : "status"} aria-live="polite">
      <Aviso tom={retorno.tom ?? "bom"} linha acoes={acoes || undefined}>{retorno.texto}</Aviso>
    </div>
  );
}

/** O Desfazer de uma decisao: POST no caminho e, aceito, a leitura de novo e a faixa "Desfeito: …"; recusado, a faixa
 *  vermelha com a recusa do servidor. A recusa 409 ou 404 quer dizer que a pagina esta' atrasada: ela tambem le de novo. */
export function desfazerPor(caminho: string, corpo: object, recarregar: () => Promise<void>, avisar: (r: Retorno | null) => void,
  texto: ReactNode): () => Promise<void> {
  return async () => {
    try {
      await api(caminho, { method: "POST", body: JSON.stringify(corpo) });
      await recarregar();
      avisar({ texto });
    } catch (e) {
      avisar({ tom: "ruim", texto: <><b className="k-texto k-texto--forte">Não foi possível desfazer:</b> {comPontoFinal(mensagemDeErro(e))}</> });
      if (e instanceof ApiErro && (e.status === 409 || e.status === 404)) await recarregar();
    }
  };
}

/** O nome da licitacao em negrito, para a faixa. */
export const Forte = ({ l }: { l: Pick<LinhaLicitacao, "orgao" | "sigla_orgao" | "edital" | "modalidade"> }) =>
  <b className="k-texto k-texto--forte">{nomeDaLicitacao(l)}</b>;

/* ------------------------------------------------------------------ as janelas */

/** A licitacao de que a janela trata: o nome e o objeto. */
function DaJanela({ l }: { l: LinhaLicitacao }) {
  return <div className="k-pilha k-pilha--1"><NomeDaLicitacao l={l} fora /><p className="k-texto">{l.objeto}</p></div>;
}

type EstadoAnalise =
  | { fase: "lendo" } | { fase: "erro"; texto: string }
  | { fase: "aberta"; c: ComandoDaAnalise; gravando?: boolean; recusa?: string; naoSabe?: boolean }
  | { fase: "feita"; c: ComandoDaAnalise; a: AnaliseDoEdital; desfazendo?: boolean; recusa?: string };

/** Analisar o edital (decisao 1 do dono, 03/12/2026): a janela abre sem gravar nada, com o comando para a sessao de
 *  analise (GET .../analise/comando). "Copiar e pôr em análise" copia e grava (POST .../analise): favorita, na etapa Em
 *  análise. Depois, o aviso verde com o Desfazer (POST .../analise/desfazer) e "Copiar novamente". Fechar antes de gravar
 *  nao registra nada; durante a gravacao a janela nao fecha. `duplicidade`: a licitacao faz parte de um par para conferir. */
export function JanelaDaAnalise({ l, duplicidade, aoGravar, aoDesfazer, aoFechar }: {
  l: LinhaLicitacao; duplicidade?: boolean; aoGravar: () => Promise<void>; aoDesfazer: () => Promise<void>; aoFechar: () => void;
}) {
  const [estado, setEstado] = useState<EstadoAnalise>({ fase: "lendo" });
  const [copia, setCopia] = useState<boolean | null>(null);
  const campo = useRef<HTMLTextAreaElement>(null);
  const idCampo = useId();
  const pedir = useMesmoPedido();
  const ler = useCallback(() => {
    setEstado({ fase: "lendo" });
    api<ComandoDaAnalise>(`/api/licitacoes/${l.id}/analise/comando`).then(
      c => setEstado({ fase: "aberta", c }), e => setEstado({ fase: "erro", texto: mensagemDeErro(e) }));
  }, [l.id]);
  useEffect(() => { ler(); }, [ler]);

  const copiar = async () => { if (campo.current) setCopia(await copiarTexto(campo.current)); };
  const gravar = async () => {
    if (estado.fase !== "aberta" || estado.gravando) return;
    const c = estado.c;
    setEstado({ fase: "aberta", c, gravando: true });
    try {
      // `atual`: a etapa que a pagina mostrava; a que outra janela marcou depois fica, e o servidor diz qual e'
      const a = await pedir<AnaliseDoEdital>(`/api/licitacoes/${l.id}/analise`, JSON.stringify({ atual: l.favorita?.etapa ?? "" }));
      setEstado({ fase: "feita", c, a });
      await copiar();
      await aoGravar();
    } catch (e) {
      const naoSabe = semResposta(e);
      setEstado({ fase: "aberta", c, naoSabe, recusa: naoSabe
        ? "Não deu para confirmar: a conexão caiu, e a licitação pode já estar em análise. Clique em Copiar e pôr em análise de novo." : mensagemDeErro(e) });
      if (e instanceof ApiErro && e.status === 409) await aoGravar();       // a pagina esta' atrasada: le de novo atras da janela
    }
  };
  const desfazer = async () => {
    if (estado.fase !== "feita" || estado.desfazendo) return;
    const { c, a } = estado;
    setEstado({ fase: "feita", c, a, desfazendo: true });
    try {
      await api(`/api/licitacoes/${l.id}/analise/desfazer`, { method: "POST", body: JSON.stringify({ favoritou: a.favoritou, etapa_antes: a.etapa_antes, favorita_id: a.favorita_id }) });
      await aoDesfazer();
    } catch (e) {
      setEstado({ fase: "feita", c, a, recusa: mensagemDeErro(e) });
    }
  };

  const favorita = l.favorita !== null;
  const feita = estado.fase === "feita";
  const gravando = estado.fase === "aberta" && !!estado.gravando;
  // fechar no meio nao cancela o que ja' foi pedido, e a resposta chegaria sem ninguem para le-la: a janela fica presa
  const presa = gravando || (estado.fase === "feita" && !!estado.desfazendo);
  const c = estado.fase === "aberta" || estado.fase === "feita" ? estado.c : null;
  const pe = (
    <>
      <button type="button" className="k-botao k-botao--contorno" disabled={presa} onClick={aoFechar}>Fechar</button>
      {c && (feita
        ? <button type="button" className="k-botao k-botao--contorno" onClick={() => void copiar()}><IconeKit nome="copiar" />Copiar novamente</button>
        : <button type="button" className="k-botao k-botao--cheio" data-foco-inicial aria-busy={gravando || undefined}
            aria-disabled={gravando || undefined} onClick={() => void gravar()}>
            {gravando ? <><Girador />Salvando…</> : <><IconeKit nome="copiar" />Copiar e pôr em análise</>}
          </button>)}
    </>
  );
  return (
    <Janela titulo="Analisar o edital" largura="media" presa={presa} aoFechar={aoFechar} pe={pe}>
      <div className="k-pilha k-pilha--4">
        {estado.fase === "feita" && (
          <Aviso tom="bom" linha papel="status" acoes={
            <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy={estado.desfazendo || undefined}
              aria-disabled={estado.desfazendo || undefined} onClick={() => void desfazer()}>{estado.desfazendo && <Girador />}Desfazer</button>}>
            <b className="k-texto k-texto--forte">{estado.a.favoritou ? "A licitação agora é favorita, na etapa Em análise." : "A licitação passou para a etapa Em análise."}</b>
          </Aviso>
        )}
        {(estado.fase === "feita" || estado.fase === "aberta") && estado.recusa && <Falha>{comPontoFinal(estado.recusa)}</Falha>}
        <DaJanela l={l} />
        <p className="k-apoio k-apoio--pequeno">
          {l.valor_centavos !== null ? brl(l.valor_centavos) : l.valor_rotulo || "sem valor"}
          {l.data_sessao && <> · Sessão {dataHora(l.data_sessao, l.hora_sessao)}</>}
        </p>
        {duplicidade && (
          <Aviso tom="alerta" linha><b className="k-texto k-texto--forte">Possível duplicidade.</b> O radar encontrou outro registro semelhante a
            este; confira o par em Possíveis duplicidades, na Triagem.</Aviso>
        )}
        {estado.fase === "lendo" && <Carregando rotulo="Lendo o comando…" linhas={2} />}
        {estado.fase === "erro" && <Falha aoTentar={ler}>Não foi possível ler o comando: {estado.texto}</Falha>}
        {c && (
          <>
            {c.aviso && <Aviso tom="alerta" linha>{comPontoFinal(c.aviso)}</Aviso>}
            <div className="k-campo k-campo--area" data-estado={copia === null ? undefined : copia ? "certo" : "erro"}>
              <label className="k-campo__rotulo" htmlFor={idCampo}>Comando para a sessão de análise</label>
              <textarea ref={campo} id={idCampo} className="k-campo__entrada lc-comando" readOnly rows={2} value={c.comando}
                onFocus={ev => ev.currentTarget.select()} />
              {copia !== null && (
                <p className="k-campo__mensagem" role="status"><IconeKit nome={copia ? "feito" : "erro"} />
                  {copia ? "Comando copiado." : "Não foi possível copiar: selecione o comando."}</p>
              )}
              <p className="k-campo__ajuda">
                {c.sessao
                  ? <>Cole o comando na {c.sessao.nome}. <a className="k-link" href={c.sessao.link} target="_blank" rel="noopener noreferrer">Abrir a sessão de análise ↗</a></>
                  : "Copie e cole o comando na sessão de análise de editais, a ferramenta à parte onde a administração executa os comandos que começam com “/”. A análise lê o edital pelo link."}
              </p>
            </div>
            {!feita && (
              <p className="k-texto k-texto--pequeno k-texto-fraco">
                {favorita ? "Copiar e pôr em análise também passa a licitação para a etapa Em análise." : "Copiar e pôr em análise também torna a licitação favorita, na etapa Em análise."}{!gravando && !(estado.fase === "aberta" && estado.naoSabe) && " Fechar não registra nada."}
              </p>
            )}
          </>
        )}
      </div>
    </Janela>
  );
}

/** Remover dos favoritos pede confirmacao: a etapa e o historico das mudancas vistas ficam para tras; a recomendada volta
 *  para a Triagem. */
export function JanelaDeRemover({ l, gravando, recusa, aoConfirmar, aoFechar }: {
  l: LinhaLicitacao; gravando: boolean; recusa: string | null; aoConfirmar: () => void; aoFechar: () => void;
}) {
  const f = l.favorita;
  const fora = f !== null && f.etapa !== "acompanhando";
  return (
    <Janela titulo="Remover dos favoritos?" perigo simbolo="lixo" aoFechar={aoFechar}
      texto={fora ? <>A etapa <strong>{f.etapa_rotulo}</strong> e o histórico das mudanças vistas serão perdidos.</> : "O histórico das mudanças vistas será perdido."}
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" data-foco-inicial onClick={aoFechar}>Cancelar</button>
        <button type="button" className="k-botao k-botao--perigo" aria-busy={gravando || undefined} aria-disabled={gravando || undefined}
          onClick={() => { if (!gravando) aoConfirmar(); }}>{gravando && <Girador />}{gravando ? "Removendo…" : "Remover dos favoritos"}</button>
      </>}>
      <div className="k-pilha k-pilha--3">
        <DaJanela l={l} />
        {l.recomendada && !l.encerrada && <p className="k-texto k-texto-fraco">Como é recomendada, ela volta para a Triagem.</p>}
        {recusa && <Falha titulo="Não foi possível remover dos favoritos.">{comPontoFinal(recusa)}</Falha>}
      </div>
    </Janela>
  );
}
