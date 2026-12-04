import {
  Children, cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type ReactElement, type ReactNode, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Girador, IconeKit, type NomeIconeKit } from "./iconesKit";
import { Link } from "./Link";
import type { Ir, Rota } from "./rota";

// As pecas React do kit (03/12/2026, migracao das 14 telas aprovadas): o HTML do catalogo em componente, so' com as
// classes k- de kit.css. Estado no atributo nativo, depois no ARIA, depois em data-estado, como o kit pede. As pecas
// antigas (pecasTa.tsx, Janela.tsx, Selo.tsx, Falha.tsx, Contador.tsx) continuam nas telas que as usam: a tela refeita
// importa daqui. A tabela "Para... use..." esta' em docs/identidade-ta.md (secao Kit).

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");

const FOCAVEIS = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), '
  + 'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focaveis(raiz: HTMLElement): HTMLElement[] {
  return Array.from(raiz.querySelectorAll<HTMLElement>(FOCAVEIS)).filter(el => !el.closest("[hidden]"));
}

// ------------------------------------------------------------------------------------------------------------- janela

export type LarguraJanela = "estreita" | "media" | "larga" | "tela-cheia";

/** A janela do kit (.k-janela) numa <dialog> aberta com showModal(): o navegador prende o foco e o Esc pede para fechar
 *  (o `aoFechar` decide). `presa` (.k-janela--presa): sem X e sem Esc, so' o botao do pe' tira. O foco vai para o
 *  `focoInicial` (ou a propria janela, com "janela": a lista longa que a pessoa le antes de agir), para o elemento com
 *  `data-foco-inicial` ou para o primeiro controle, e volta para quem abriu ao fechar.
 *  Nao fecha no clique fora (isso e' da gaveta). Vai por portal para a casca (.k-casca), fora da ilha .ta-legado, cujas
 *  regras de titulo e de botao vazariam para dentro dela. No jsdom (testes), que nao tem showModal, a peca abre com o
 *  atributo `open` e faz ela mesma o que o navegador faria: prende o Tab e trata o Esc. */
export function Janela({
  titulo, texto, aoFechar, aberta = true, presa, largura, formulario, perigo, simbolo, aoLadoDoTitulo, pe, focoInicial,
  className, rotulo, children,
}: {
  titulo: ReactNode; texto?: ReactNode; aoFechar: () => void; aberta?: boolean; presa?: boolean; largura?: LarguraJanela;
  formulario?: boolean; perigo?: boolean; simbolo?: NomeIconeKit; aoLadoDoTitulo?: ReactNode; pe?: ReactNode;
  focoInicial?: RefObject<HTMLElement | null> | "janela"; className?: string; rotulo?: string; children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const quemAbriu = useRef<HTMLElement | null>(null);
  const fechandoPorNos = useRef(false);
  const nativa = typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal === "function";

  // a casca e' procurada depois de montar: na primeira pintura da pagina ela nasce junto com a janela
  const [destino, setDestino] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setDestino(document.querySelector<HTMLElement>(".k-casca") ?? document.body); }, []);

  useLayoutEffect(() => {
    const d = ref.current;
    if (!d || !aberta) return;
    quemAbriu.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (nativa) { if (!d.open) d.showModal(); } else d.setAttribute("open", "");
    const lista = focaveis(d);
    const alvo = focoInicial === "janela" ? d : focoInicial?.current ?? d.querySelector<HTMLElement>("[data-foco-inicial]")
      ?? lista.find(el => !el.classList.contains("k-janela__fechar")) ?? lista[0] ?? d;
    alvo.focus();
    return () => {
      fechandoPorNos.current = true;
      if (nativa) { if (d.open) d.close(); } else d.removeAttribute("open");
      const volta = quemAbriu.current;
      if (volta && volta.isConnected) volta.focus();
    };
  }, [aberta, nativa, destino]);   // o foco inicial e' lido so' na abertura

  const tecla = (ev: KeyboardEvent<HTMLDialogElement>) => {
    if (nativa) return;
    if (ev.key === "Escape") { ev.preventDefault(); if (!presa) aoFechar(); return; }
    if (ev.key !== "Tab" || !ref.current) return;
    const lista = focaveis(ref.current);
    if (!lista.length) { ev.preventDefault(); return; }
    const primeiro = lista[0], ultimo = lista[lista.length - 1];
    if (ev.shiftKey && document.activeElement === primeiro) { ev.preventDefault(); ultimo.focus(); }
    else if (!ev.shiftKey && document.activeElement === ultimo) { ev.preventDefault(); primeiro.focus(); }
  };

  const classes = cx("k-janela", largura && `k-janela--${largura}`, formulario && "k-janela--formulario",
    perigo && "k-janela--perigo", presa && "k-janela--presa", className);
  const caixa = (
    <dialog ref={ref} className={classes} aria-modal="true" aria-labelledby={rotulo ? undefined : `${id}-t`} aria-label={rotulo}
      aria-describedby={texto ? `${id}-d` : undefined} tabIndex={-1} onKeyDown={tecla}
      onCancel={ev => { ev.preventDefault(); if (!presa) aoFechar(); }}
      onClose={() => {
        // fechada por fora (o segundo Esc do Chrome passa por cima do cancel): presa reabre; a outra avisa quem manda
        if (fechandoPorNos.current) { fechandoPorNos.current = false; return; }
        if (presa && ref.current && nativa) ref.current.showModal(); else aoFechar();
      }}>
      <div className="k-janela__cabeca">
        {simbolo && <span className="k-janela__simbolo"><IconeKit nome={simbolo} /></span>}
        <div className="k-janela__titulos">
          {/* o nome da janela e' so' o titulo: o selo ao lado ("Lendo 1 de 3") muda e nao entra nele */}
          <h2 className="k-janela__titulo"><span id={`${id}-t`}>{titulo}</span>{aoLadoDoTitulo && <> {aoLadoDoTitulo}</>}</h2>
          {texto && <p className="k-janela__texto" id={`${id}-d`}>{texto}</p>}
        </div>
      </div>
      {children !== undefined && children !== null && children !== false && <div className="k-janela__corpo">{children}</div>}
      {pe && <div className="k-janela__pe k-botao-lista k-botao-lista--rodape">{pe}</div>}
      {!presa && (
        <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-janela__fechar" aria-label="Fechar"
          onClick={aoFechar}>
          <IconeKit nome="x" />
        </button>
      )}
    </dialog>
  );
  if (!aberta || !destino) return null;
  return createPortal(caixa, destino);
}

// --------------------------------------------------------------------------------------------------------------- dica

type PosicaoDica = "baixo" | "direita" | "esquerda";

/** A dica do kit (.k-dica): o texto curto que completa o gatilho, com o mouse ou o foco; Esc esconde ate' o mouse sair
 *  ou o foco ir embora. O gatilho (o filho) ganha .k-dica__gatilho e aria-describedby; o texto e' role="tooltip". Sem
 *  botao nem link dentro do texto (isso e' balao). */
export function Dica({ texto, posicao, alinhar, className, children }: {
  texto: ReactNode; posicao?: PosicaoDica; alinhar?: "inicio" | "fim"; className?: string;
  children: ReactElement<{ className?: string; "aria-describedby"?: string }>;
}) {
  const id = useId();
  const [escondida, setEscondida] = useState(false);
  const gatilho = cloneElement(children, {
    className: cx(children.props.className, "k-dica__gatilho"),
    "aria-describedby": cx(children.props["aria-describedby"], `${id}-dica`),
  });
  return (
    <span className={cx("k-dica", posicao && `k-dica--${posicao}`, alinhar && `k-dica--${alinhar}`, className)}
      data-estado={escondida ? "escondido" : undefined}
      onKeyDown={ev => { if (ev.key === "Escape") setEscondida(true); }}
      onMouseLeave={() => setEscondida(false)}
      onBlur={ev => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setEscondida(false); }}>
      {gatilho}
      <span className="k-dica__texto" role="tooltip" id={`${id}-dica`}>{texto}</span>
    </span>
  );
}

/** O ⓘ de 20 px ao lado de um rotulo, com a dica: o nome do botao e' "Sobre <assunto>". */
export function DicaIcone({ sobre, texto, posicao, alinhar }: { sobre: string; texto: ReactNode; posicao?: PosicaoDica; alinhar?: "inicio" | "fim" }) {
  return (
    <Dica texto={texto} posicao={posicao} alinhar={alinhar}>
      <button type="button" className="k-dica__gatilho--icone" aria-label={`Sobre ${sobre}`}><IconeKit nome="info" /></button>
    </Dica>
  );
}

// -------------------------------------------------------------------------------------------------- fichas e chips

/** A ficha de um filtro aplicado (.k-chip--ficha): rotulo, valor e o X "Remover o filtro <rotulo> <valor>". Ao remover,
 *  o foco passa para a proxima ficha (ou a anterior, ou o "Limpar filtros"), para nao cair no fim da pagina. */
export function Ficha({ rotulo, valor, aoRemover }: { rotulo: string; valor: string; aoRemover: () => void }) {
  const remover = (ev: React.MouseEvent<HTMLButtonElement>) => {
    const fileira = ev.currentTarget.closest(".k-filtros__fichas");
    const botoes = fileira ? Array.from(fileira.querySelectorAll<HTMLElement>(".k-chip__tirar, .k-filtros__limpar")) : [];
    const i = botoes.indexOf(ev.currentTarget);
    const proximo = botoes[i + 1] && !botoes[i + 1].classList.contains("k-filtros__limpar") ? botoes[i + 1]
      : botoes[i - 1] ?? botoes[i + 1];
    aoRemover();
    if (proximo) setTimeout(() => { if (proximo.isConnected) proximo.focus(); }, 0);
  };
  return (
    <span className="k-chip k-chip--ficha">
      <span className="k-chip__rotulo">{rotulo}</span>
      <span className="k-chip__valor">{valor}</span>
      <button type="button" className="k-chip__tirar" aria-label={`Remover o filtro ${rotulo} ${valor}`} onClick={remover}>
        <IconeKit nome="x" className="k-icone--16" />
      </button>
    </span>
  );
}

/** A fileira das fichas (.k-filtros__fichas), com o "Limpar filtros" quando ha' mais de uma. Sem ficha, nada. */
export function Fichas({ rotulo = "Filtros aplicados", aoLimpar, children }: { rotulo?: string; aoLimpar?: () => void; children: ReactNode }) {
  const n = Children.toArray(children).filter(isValidElement).length;
  if (!n) return null;
  return (
    <div className="k-filtros__fichas" role="group" aria-label={rotulo}>
      {children}
      {aoLimpar && n > 1 && (
        <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno k-filtros__limpar" onClick={aoLimpar}>Limpar filtros</button>
      )}
    </div>
  );
}

/** O chip que liga um filtro (.k-chip com aria-pressed), com a contagem; zero fica apagado (.k-chip--zero). */
export function Chip({ rotulo, contagem, ligado, aoAlternar }: { rotulo: string; contagem?: number; ligado: boolean; aoAlternar: () => void }) {
  return (
    <button type="button" className={cx("k-chip", contagem === 0 && "k-chip--zero")} aria-pressed={ligado} onClick={aoAlternar}>
      {rotulo}{contagem !== undefined && <span className={cx("k-contador", ligado && "k-contador--ativo")}>{contagem}</span>}
    </button>
  );
}

export function Chips({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return <div className="k-chips" role="group" aria-label={rotulo}>{children}</div>;
}

// --------------------------------------------------------------------------------------------------- selo e contador

export type TomSelo = "bom" | "ruim" | "alerta" | "info" | "neutro" | "acao";

/** O selo de situacao (.k-selo). Com tom, leva o glifo da situacao (visto, octogono, triangulo, meia-lua, i-circ),
 *  porque a cor sozinha nao basta; `glifo={false}` tira (selo pequeno da ficha do anexo, como no prototipo). O "Acao"
 *  (--acao, laranja) e' so' do farol de obra e sempre tem o glifo. `aoClicar` faz o selo que filtra (.k-selo--botao). */
export function Selo({ tom = "neutro", pequeno, glifo, semFundo, aoClicar, ligado, className, children }: {
  tom?: TomSelo; pequeno?: boolean; glifo?: boolean; semFundo?: boolean; aoClicar?: () => void; ligado?: boolean;
  className?: string; children: ReactNode;
}) {
  const comGlifo = tom === "acao" || (glifo ?? tom !== "neutro");
  const classes = cx("k-selo", `k-selo--${tom}`, pequeno && "k-selo--pequeno", comGlifo && "k-selo--glifo",
    semFundo && "k-selo--sem-fundo", aoClicar && "k-selo--botao", className);
  const miolo = <>{comGlifo && tom !== "neutro" && <IconeKit nome={`selo-${tom}`} />}{children}</>;
  if (aoClicar) return <button type="button" className={classes} aria-pressed={ligado} onClick={aoClicar}>{miolo}</button>;
  return <span className={classes}>{miolo}</span>;
}

/** A contagem ao lado de um titulo ou de uma aba (.k-contador). `rotulo` e' o que o leitor de tela diz ("3 vencidas"). */
export function Contador({ tom, ativo, rotulo, children }: {
  tom?: "ruim" | "alerta" | "info"; ativo?: boolean; rotulo?: string; children: ReactNode;
}) {
  return (
    <span className={cx("k-contador", tom && `k-contador--${tom}`, ativo && "k-contador--ativo")}>
      {rotulo ? <><span aria-hidden="true">{children}</span><span className="k-so-leitor">{rotulo}</span></> : children}
    </span>
  );
}

// ------------------------------------------------------------------------------------------ cabecalho da pagina e abas

export type TrechoCaminho = { rotulo: string; para?: Rota };

/** O cabecalho da pagina (.k-cabeca-pagina): o caminho (opcional; o primeiro trecho com `volta` e' o "voltar"), o
 *  titulo com o complemento, a frase de apoio, as acoes a' direita e, embaixo, as abas. Substitui o Caminho e as abas
 *  provisorias nas telas refeitas. */
export function CabecaPagina({ titulo, complemento, apoio, caminho, ir, acoes, abas }: {
  titulo: ReactNode; complemento?: ReactNode; apoio?: ReactNode; caminho?: TrechoCaminho[]; ir?: Ir; acoes?: ReactNode;
  abas?: ReactNode;
}) {
  return (
    <div className="k-cabeca-pagina">
      {caminho && caminho.length > 0 && (
        <nav className="k-caminho" aria-label="Caminho">
          <ol className="k-caminho__lista">
            {caminho.map((t, i) => {
              const ultimo = i === caminho.length - 1;
              if (ultimo || !t.para) return <li key={i} className="k-caminho__trecho" aria-current={ultimo ? "page" : undefined}>{t.rotulo}</li>;
              const volta = i === 0 && caminho.length > 1;
              return (
                <li key={i} className={cx("k-caminho__trecho", volta && "k-caminho__trecho--volta")}>
                  {volta && <IconeKit nome="esquerda" className="k-icone--16 k-caminho__voltar" />}
                  <Link className="k-caminho__link" para={t.para} ir={ir}>{t.rotulo}</Link>
                  <IconeKit nome="direita" className="k-icone--16 k-caminho__seta" />
                </li>
              );
            })}
          </ol>
        </nav>
      )}
      <div className="k-cabeca-pagina__linha">
        <div className="k-cabeca-pagina__textos">
          <h1 className="k-titulo-pagina">{titulo}{complemento && <> <span className="k-cabeca-pagina__complemento">{complemento}</span></>}</h1>
          {apoio && <p className="k-apoio">{apoio}</p>}
        </div>
        {acoes && <div className="k-cabeca-pagina__acoes">{acoes}</div>}
      </div>
      {abas}
    </div>
  );
}

export type Aba<C extends string = string> = {
  chave: C; rotulo: string; contagem?: number; tomContagem?: "ruim" | "alerta" | "info"; rotuloContagem?: string; para?: Rota;
};

/** As abas do kit (.k-abas). Com `para` em cada aba, sao links (a pagina muda de endereco: aria-current="page"). Com
 *  `aoEscolher`, sao abas de verdade (role="tab", aria-selected, setas e Home/End movem e escolhem). `lado` vai a'
 *  direita da fileira (.k-abas__lado). */
export function Abas<C extends string>({ rotulo, abas, atual, ir, aoEscolher, idPainel, lado }: {
  rotulo: string; abas: Aba<C>[]; atual: C; ir?: Ir; aoEscolher?: (c: C) => void; idPainel?: string; lado?: ReactNode;
}) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const contagem = (a: Aba<C>) => a.contagem !== undefined && (
    <Contador tom={a.tomContagem} rotulo={a.rotuloContagem}>{a.contagem}</Contador>
  );
  if (aoEscolher) {
    const mover = (ev: KeyboardEvent<HTMLDivElement>) => {
      const i = abas.findIndex(a => a.chave === atual);
      const alvo = ev.key === "ArrowRight" ? (i + 1) % abas.length : ev.key === "ArrowLeft" ? (i - 1 + abas.length) % abas.length
        : ev.key === "Home" ? 0 : ev.key === "End" ? abas.length - 1 : -1;
      if (alvo < 0) return;
      ev.preventDefault();
      aoEscolher(abas[alvo].chave);
      refs.current[alvo]?.focus();
    };
    return (
      <div className="k-abas">
        <div className="k-abas__lista" role="tablist" aria-label={rotulo} onKeyDown={mover}>
          {abas.map((a, i) => (
            <button key={a.chave} ref={el => { refs.current[i] = el; }} type="button" role="tab" className="k-abas__aba" id={`${id}-${a.chave}`}
              aria-selected={a.chave === atual} aria-controls={idPainel} tabIndex={a.chave === atual ? 0 : -1} onClick={() => aoEscolher(a.chave)}>
              {a.rotulo}{contagem(a)}
            </button>
          ))}
        </div>
        {lado && <div className="k-abas__lado">{lado}</div>}
      </div>
    );
  }
  return (
    <nav className="k-abas" aria-label={rotulo}>
      <ul className="k-abas__lista">
        {abas.map(a => (
          <li key={a.chave} className="k-abas__item">
            {a.para
              ? <Link className="k-abas__aba" para={a.para} ir={ir} aria-current={a.chave === atual ? "page" : undefined}>{a.rotulo}{contagem(a)}</Link>
              : <span className="k-abas__aba" aria-current={a.chave === atual ? "page" : undefined}>{a.rotulo}{contagem(a)}</span>}
          </li>
        ))}
      </ul>
      {lado && <div className="k-abas__lado">{lado}</div>}
    </nav>
  );
}

// ------------------------------------------------------------------------------------------------- cartao de numero

/** O cartao de numero (.k-numero): rotulo, valor e apoio. `carregando` desenha o esqueleto no lugar do valor. Dentro de
 *  uma fileira (<Numeros>) e' celula, sem .k-cartao. `aoClicar` faz a porta (.k-numero--porta, aria-pressed). */
export function CartaoNumero({ rotulo, valor, apoio, tom, tomApoio, solto = true, carregando, aoClicar, ligado }: {
  rotulo: string; valor: ReactNode; apoio?: ReactNode; tom?: "bom" | "ruim" | "alerta"; tomApoio?: "bom" | "ruim" | "alerta";
  solto?: boolean; carregando?: boolean; aoClicar?: () => void; ligado?: boolean;
}) {
  const miolo = (
    <>
      <span className="k-numero__rotulo">{rotulo}</span>
      {carregando
        ? <span className="k-esqueleto k-esqueleto--numero" aria-hidden="true" />
        : <span className={cx("k-numero__valor", tom && `k-numero__valor--${tom}`)}>{valor}</span>}
      {apoio && !carregando && <span className={cx("k-numero__apoio", tomApoio && `k-numero__apoio--${tomApoio}`)}>{apoio}</span>}
    </>
  );
  const classes = cx(solto && "k-cartao", "k-numero", aoClicar && "k-numero--porta");
  const estado = carregando ? "carregando" : undefined;
  if (aoClicar) {
    return <button type="button" className={classes} aria-pressed={ligado} aria-busy={carregando || undefined} data-estado={estado} onClick={aoClicar}>{miolo}</button>;
  }
  return <div className={classes} aria-busy={carregando || undefined} data-estado={estado}>{miolo}</div>;
}

/** A fileira de numeros (.k-numeros): um cartao so', de borda a borda, com 2 a 6 celulas. */
export function Numeros({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  const n = Math.min(6, Math.max(2, Children.toArray(children).filter(isValidElement).length));
  return (
    <section className={`k-cartao k-cartao--sem-recuo k-numeros k-numeros--${n}`} aria-label={rotulo}>
      <div className="k-numeros__grade">{children}</div>
    </section>
  );
}

// ----------------------------------------------------------------------------------------------------- mais acoes

export type ItemMenu = { rotulo: string; aoEscolher: () => void; icone?: NomeIconeKit; perigo?: boolean; desligado?: boolean; motivo?: string; separadorAntes?: boolean };

/** O menu das excecoes (.k-mais): o "Mais acoes ▾" do cabecalho ou o ⋯ da linha (`soIcone`, com `rotulo` como nome).
 *  Setas, Home/End e Esc no menu; Esc e o clique fora devolvem o foco ao gatilho. Some sem item. */
export function MaisAcoes({ rotulo = "Mais ações", soIcone, itens, esquerda, cima }: {
  rotulo?: string; soIcone?: boolean; itens: ItemMenu[]; esquerda?: boolean; cima?: boolean;
}) {
  const id = useId();
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const gatilho = useRef<HTMLButtonElement>(null);
  const itensDoMenu = () => Array.from(raiz.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []);

  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);

  if (!itens.length) return null;
  const abrir = (onde: "primeiro" | "ultimo") => {
    setAberto(true);
    setTimeout(() => { const l = itensDoMenu(); (onde === "primeiro" ? l[0] : l[l.length - 1])?.focus(); }, 0);
  };
  const fechar = (devolver = true) => { setAberto(false); if (devolver) gatilho.current?.focus(); };
  const noGatilho = (ev: KeyboardEvent<HTMLButtonElement>) => {
    if (ev.key === "ArrowDown" || ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); abrir("primeiro"); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); abrir("ultimo"); }
  };
  const noMenu = (ev: KeyboardEvent<HTMLUListElement>) => {
    const l = itensDoMenu();
    const i = l.indexOf(document.activeElement as HTMLElement);
    const alvo = ev.key === "ArrowDown" ? (i + 1) % l.length : ev.key === "ArrowUp" ? (i - 1 + l.length) % l.length
      : ev.key === "Home" ? 0 : ev.key === "End" ? l.length - 1 : -1;
    if (alvo >= 0) { ev.preventDefault(); l[alvo]?.focus(); return; }
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); fechar(); }
    else if (ev.key === "Tab") fechar(false);
  };
  return (
    <div className="k-mais" ref={raiz}>
      <button ref={gatilho} type="button"
        className={soIcone ? "k-botao k-botao--texto k-botao--pequeno k-botao--icone" : "k-botao k-botao--contorno"}
        aria-label={soIcone ? rotulo : undefined} aria-haspopup="menu" aria-expanded={aberto} aria-controls={`${id}-menu`}
        onClick={() => (aberto ? fechar() : abrir("primeiro"))} onKeyDown={noGatilho}>
        {soIcone ? <IconeKit nome="mais" /> : <>{rotulo}<IconeKit nome="baixo" className="k-botao__seta" /></>}
      </button>
      <ul className={cx("k-lista-solta", esquerda && "k-lista-solta--esquerda", cima && "k-lista-solta--cima")} role="menu"
        id={`${id}-menu`} aria-label={rotulo} hidden={!aberto} onKeyDown={noMenu}>
        {itens.map((it, i) => [
          it.separadorAntes && <li key={`s${i}`} className="k-lista-solta__separador" role="separator" />,
          <li key={i} role="none">
            <button type="button" role="menuitem" tabIndex={-1}
              className={cx("k-lista-solta__item", it.perigo && "k-lista-solta__item--perigo")}
              aria-disabled={it.desligado || undefined}
              onClick={() => { if (it.desligado) return; fechar(); it.aoEscolher(); }}>
              {it.icone && <IconeKit nome={it.icone} />}
              {it.motivo
                ? <span className="k-lista-solta__texto">{it.rotulo}<span className="k-lista-solta__motivo">{it.motivo}</span></span>
                : it.rotulo}
            </button>
          </li>,
        ])}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------ tabela

export type ColunaTabela = { rotulo: string; num?: boolean; soLeitor?: boolean };

/** A tabela do kit dentro do cartao de borda a borda: cartao, rolagem, <table class="k-tabela"> e o cabecalho. As
 *  linhas vem como filhos (<tbody>, com <LinhaGrupo> e <LinhaVazia> quando houver). */
export function Tabela({ rotulo, colunas, blocos, children }: { rotulo: string; colunas: ColunaTabela[]; blocos?: boolean; children: ReactNode }) {
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-label={rotulo}>
      <div className="k-cartao__rolagem">
        <table className={cx("k-tabela", blocos && "k-tabela--blocos")}>
          <thead className="k-tabela__cabeca">
            <tr>{colunas.map((c, i) => (
              <th key={i} scope="col" className={cx(c.num && "k-tabela__num")}>
                {c.soLeitor ? <span className="k-so-leitor">{c.rotulo}</span> : c.rotulo}
              </th>
            ))}</tr>
          </thead>
          {children}
        </table>
      </div>
    </section>
  );
}

/** A linha que abre um grupo (.k-tabela__grupo): nome, contagem e nota, na largura toda. */
export function LinhaGrupo({ nome, contagem, nota, colunas }: { nome: ReactNode; contagem?: number; nota?: ReactNode; colunas: number }) {
  return (
    <tr className="k-tabela__grupo">
      <th scope="rowgroup" colSpan={colunas}>
        <span className="k-tabela__grupo-nome">{nome}</span>
        {contagem !== undefined && <> <Contador>{contagem}</Contador></>}
        {nota && <> <span className="k-tabela__grupo-nota">{nota}</span></>}
      </th>
    </tr>
  );
}

/** A tabela sem linha: o vazio na celula que ocupa a tabela toda (.k-tabela__vazia). */
export function LinhaVazia({ colunas, children, acoes }: { colunas: number; children: ReactNode; acoes?: ReactNode }) {
  return (
    <tr className="k-tabela__vazia">
      <td colSpan={colunas}>
        <div className="k-vazio k-vazio--tabela">
          <p className="k-vazio__texto">{children}</p>
          {acoes && <div className="k-vazio__acoes">{acoes}</div>}
        </div>
      </td>
    </tr>
  );
}

// --------------------------------------------------------------------------------------- estados: vazio, falha, espera

/** O vazio (.k-vazio): a frase curta no lugar da lista, com as acoes. `filtro` traz o "Limpar filtros". */
export function Vazio({ tipo, acoes, aoLimparFiltros, children }: {
  tipo?: "acao" | "filtro"; acoes?: ReactNode; aoLimparFiltros?: () => void; children: ReactNode;
}) {
  const filtro = tipo === "filtro" && aoLimparFiltros;
  return (
    <div className={cx("k-vazio", tipo && `k-vazio--${tipo}`)}>
      <p className="k-vazio__texto">{children}</p>
      {(acoes || filtro) && (
        <div className="k-vazio__acoes">
          {acoes}
          {filtro && <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={aoLimparFiltros}>Limpar filtros</button>}
        </div>
      )}
    </div>
  );
}

/** A falha de leitura de um bloco (.k-falha, role="alert"): o fato em negrito, o detalhe e "Tentar novamente". `tentando`
 *  poe o girador e aria-busy no botao. `corpo` e' a leitura principal da pagina; `compacta`, o cartao pequeno. */
export function Falha({ titulo, detalhe, aoTentar, tentando, variante, children }: {
  titulo?: ReactNode; detalhe?: ReactNode; aoTentar?: () => void; tentando?: boolean; variante?: "corpo" | "compacta"; children: ReactNode;
}) {
  return (
    <div className={cx("k-falha", variante && `k-falha--${variante}`)} role="alert">
      <IconeKit nome="selo-ruim" className="k-falha__icone" />
      {titulo && <p className="k-falha__titulo">{titulo}</p>}
      <p className="k-falha__texto">{children}</p>
      {detalhe && <p className="k-falha__detalhe">{detalhe}</p>}
      {aoTentar && (
        <button type="button" className={cx("k-botao", variante === "compacta" ? "k-botao--texto" : "k-botao--contorno", "k-botao--pequeno", "k-falha__acao")}
          aria-busy={tentando || undefined} aria-disabled={tentando || undefined} onClick={() => { if (!tentando) aoTentar(); }}>
          {tentando && <Girador />}Tentar novamente
        </button>
      )}
    </div>
  );
}

export type FormaEsqueleto = "curto" | "medio" | "longo" | "rotulo" | "titulo" | "numero" | "selo" | "botao" | "icone" | "redondo";

/** Uma barra de esqueleto (.k-esqueleto), decorativa. */
export function Esqueleto({ forma }: { forma?: FormaEsqueleto }) {
  return <span className={cx("k-esqueleto", forma && `k-esqueleto--${forma}`)} aria-hidden="true" />;
}

/** O bloco em esqueleto enquanto a leitura nao chega: aria-busy, o "Carregando…" para o leitor de tela e a espera de
 *  300 ms da casca (.k-esqueleto-espera) antes de aparecer. */
export function Carregando({ rotulo = "Carregando…", linhas = 3, children }: { rotulo?: string; linhas?: number; children?: ReactNode }) {
  const formas: FormaEsqueleto[] = ["longo", "medio", "curto"];
  return (
    <div className="k-esqueleto-espera" aria-busy="true">
      <span className="k-so-leitor" role="status">{rotulo}</span>
      {children ?? Array.from({ length: linhas }, (_, i) => <Esqueleto key={i} forma={formas[i % formas.length]} />)}
    </div>
  );
}

// -------------------------------------------------------------------------------------------------------------- aviso

const ICONE_AVISO: Record<"bom" | "ruim" | "alerta" | "info", NomeIconeKit> = { bom: "feito", ruim: "selo-ruim", alerta: "alerta", info: "info" };

/** O aviso de estado (.k-aviso): titulo, texto e acoes. `linha` e' a faixa de uma linha. Falha de leitura e' <Falha>. */
export function Aviso({ tom, titulo, linha, acoes, papel, children }: {
  tom: "bom" | "ruim" | "alerta" | "info"; titulo?: ReactNode; linha?: boolean; acoes?: ReactNode; papel?: "status" | "alert"; children?: ReactNode;
}) {
  return (
    <div className={cx("k-aviso", `k-aviso--${tom}`, linha && "k-aviso--linha")} role={papel}>
      <IconeKit nome={ICONE_AVISO[tom]} className="k-aviso__icone" />
      {titulo && <p className="k-aviso__titulo">{titulo}</p>}
      {children && <p className="k-aviso__texto">{children}</p>}
      {acoes && <div className="k-aviso__acoes">{acoes}</div>}
    </div>
  );
}
