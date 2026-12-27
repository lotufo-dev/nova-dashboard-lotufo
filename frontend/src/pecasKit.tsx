import {
  Children, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent, type MouseEvent as CliqueNoReact, type ReactNode, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { guardandoOFoco } from "./foco";
import { Girador, IconeKit, type NomeIconeKit } from "./iconesKit";
import { Link } from "./Link";
import { useConferindo } from "./memoria";
import { useMarcaDeslizante, useNumeroQueConta } from "./movimentoQueOrienta";
import { AVISO_JANELA, marcasDeRascunho, sujouDepois, useRascunho } from "./rascunho";
import { dentroDosLimites, Dica, limitesDaLista, type PosicaoDica } from "./pecasKitCampos";
import type { Busca, Ir, Rota } from "./rota";

// As pecas React do kit (03/12/2026, migracao das 14 telas aprovadas): o HTML do catalogo em componente, so' com as
// classes k- de kit.css. Estado no atributo nativo, depois no ARIA, depois em data-estado, como o kit pede. As pecas
// antigas (Selo.tsx, Falha.tsx, Contador.tsx) continuam nas telas que as usam: a tela refeita
// importa daqui. A tabela "Para... use..." esta' em docs/identidade-ta.md (secao Kit).

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");

const FOCAVEIS = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), '
  + 'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focaveis(raiz: HTMLElement): HTMLElement[] {
  return Array.from(raiz.querySelectorAll<HTMLElement>(FOCAVEIS)).filter(el => !el.closest("[hidden]"));
}

// ------------------------------------------------------------------------------------------------------------- janela

export type LarguraJanela = "estreita" | "media" | "larga" | "tela-cheia";

/** O aviso, no document, de que uma Janela abriu ou fechou (a pilha das mensagens flutuantes muda de lugar). */
export const EVENTO_JANELA = "k-janela-mudou";

type CampoDeTexto = HTMLInputElement | HTMLTextAreaElement;
const SEM_TEXTO = ["checkbox", "radio", "file", "search", "button", "submit", "hidden"];
/** O campo em que se escreve. O do e-mail fica de fora: ele se guarda sozinho (`data-guardado`). */
const deTexto = (el: EventTarget): el is CampoDeTexto => (el instanceof HTMLTextAreaElement
  || (el instanceof HTMLInputElement && !SEM_TEXTO.includes(el.type))) && !el.closest("[data-guardado]");

/** A janela do kit (.k-janela) numa <dialog> aberta com showModal(): o navegador prende o foco e o Esc pede para fechar
 *  (o `aoFechar` decide). `presa` (.k-janela--presa): sem X e sem Esc, so' o botao do pe' tira; e' como fica a janela que
 *  esta' gravando, para o X nao parecer que fecha. O foco vai para o
 *  `focoInicial` (ou a propria janela, com "janela": a lista longa que a pessoa le antes de agir), para o elemento com
 *  `data-foco-inicial` ou para o primeiro controle, e volta para quem abriu ao fechar.
 *  Nao fecha no clique fora (isso e' da gaveta). Vai por portal para a casca (.k-casca), fora da ilha .ta-legado, cujas
 *  regras de titulo e de botao vazariam para dentro dela. `focoAoFechar`: para onde o foco volta quando ninguem tinha
 *  o foco ao abrir (a janela aberta por arrasto). Ao abrir e ao fechar avisa a pilha das mensagens flutuantes
 *  (EVENTO_JANELA), que sobe para a janela de cima para nao ficar atras do veu. O Esc e o X perguntam antes de perder o que
 *  se digitou nela ou o que o `useRascunho` marcou com ela aberta; o botao do pe' (Cancelar) nao, porque ali a pessoa pediu.
 *  `guarda`: a janela que ao reabrir mostra tudo como estava nao pergunta. */
export function Janela({
  titulo, texto, aoFechar, aberta = true, presa, largura, formulario, perigo, simbolo, aoLadoDoTitulo, pe, focoInicial,
  className, rotulo, focoAoFechar, guarda, children,
}: {
  titulo: ReactNode; texto?: ReactNode; aoFechar: () => void; aberta?: boolean; presa?: boolean; guarda?: boolean; largura?: LarguraJanela;
  formulario?: boolean; perigo?: boolean; simbolo?: NomeIconeKit; aoLadoDoTitulo?: ReactNode; pe?: ReactNode;
  focoInicial?: RefObject<HTMLElement | null> | "janela"; className?: string; rotulo?: string;
  focoAoFechar?: () => HTMLElement | null | undefined; children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const quemAbriu = useRef<HTMLElement | null>(null);
  const fechandoPorNos = useRef(false);
  const focoAoFecharRef = useRef(focoAoFechar);
  focoAoFecharRef.current = focoAoFechar;

  const digitado = useRef(new Map<CampoDeTexto, string>());     // cada campo de texto da janela, com o valor de quando recebeu o foco
  const marcasDeAntes = useRef(new Set<symbol>());
  const [mexida, setMexida] = useState(false);
  useRascunho(aberta && mexida && !guarda, "janela");
  useLayoutEffect(() => {
    if (!aberta) return;
    marcasDeAntes.current = marcasDeRascunho();
    digitado.current.clear();
    setMexida(false);
  }, [aberta]);
  const verDigitado = () => setMexida([...digitado.current].some(([campo, antes]) => campo.isConnected && campo.value !== antes));
  const pedirParaFechar = () => {
    if (guarda || !(mexida || sujouDepois(marcasDeAntes.current)) || window.confirm(AVISO_JANELA)) aoFechar();
  };

  // a casca e' procurada depois de montar: na primeira pintura da pagina ela nasce junto com a janela
  const [destino, setDestino] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setDestino(document.querySelector<HTMLElement>(".k-casca") ?? document.body); }, []);

  useLayoutEffect(() => {
    const d = ref.current;
    if (!d || !aberta) return;
    const ativo = document.activeElement;
    quemAbriu.current = ativo instanceof HTMLElement && ativo !== document.body ? ativo : null;
    // o "close" do fechamento anterior chega depois que a <dialog> saiu do DOM e o React nao o ve: a marca de "fomos
    // nos" ficaria ligada e o proximo fechamento por fora (o Esc da presa) seria ignorado
    fechandoPorNos.current = false;
    if (!d.open) d.showModal();
    // a janela nasce de quem a abriu (#1009): o ponto de origem da escala e' o meio do botao, medido na caixa da janela
    const origem = quemAbriu.current?.getBoundingClientRect();
    if (origem && (origem.width || origem.height)) {
      const caixa = d.getBoundingClientRect();
      d.style.setProperty("--k-janela-origem", `${Math.round(origem.left + origem.width / 2 - caixa.left)}px ${Math.round(origem.top + origem.height / 2 - caixa.top)}px`);
    } else d.style.removeProperty("--k-janela-origem");
    document.dispatchEvent(new Event(EVENTO_JANELA));
    const lista = focaveis(d);
    const alvo = focoInicial === "janela" ? d : focoInicial?.current ?? d.querySelector<HTMLElement>("[data-foco-inicial]")
      ?? lista.find(el => !el.classList.contains("k-janela__fechar")) ?? lista[0] ?? d;
    alvo.focus();
    return () => {
      fechandoPorNos.current = true;
      if (d.open) d.close();
      document.dispatchEvent(new Event(EVENTO_JANELA));
      const volta = quemAbriu.current?.isConnected ? quemAbriu.current : focoAoFecharRef.current?.();
      if (volta && volta.isConnected) volta.focus();
    };
  }, [aberta, destino]);   // o foco inicial e' lido so' na abertura

  const classes = cx("k-janela", largura && `k-janela--${largura}`, formulario && "k-janela--formulario",
    perigo && "k-janela--perigo", presa && "k-janela--presa", className);
  const caixa = (
    <dialog ref={ref} className={classes} aria-modal="true" aria-labelledby={rotulo ? undefined : `${id}-t`} aria-label={rotulo}
      aria-describedby={texto ? `${id}-d` : undefined} tabIndex={-1}
      // o React entrega tambem o cancel e o close da janela aberta de dentro desta: fechar a confirmacao fecharia as duas
      onCancel={ev => { if (ev.target !== ev.currentTarget) return; ev.preventDefault(); if (!presa) pedirParaFechar(); }}
      onFocus={ev => { if (deTexto(ev.target) && !digitado.current.has(ev.target)) digitado.current.set(ev.target, ev.target.value); }}
      onInput={verDigitado} onChange={verDigitado}
      onClose={ev => {
        if (ev.target !== ev.currentTarget) return;
        if (fechandoPorNos.current) { fechandoPorNos.current = false; return; }
        // fechada por fora (insistir no Esc do Chrome passa por cima do cancel): a presa volta, e a outra avisa quem manda. Se
        // a tela nao aceitou fechar (esta' gravando), volta tambem: sumiria com o estado ainda aberto, levando a recusa que
        // ia chegar, e o botao que a abre nao faria mais nada
        const voltar = () => { if (ref.current && !ref.current.open) { ref.current.showModal(); document.dispatchEvent(new Event(EVENTO_JANELA)); } };
        if (presa) voltar(); else { pedirParaFechar(); setTimeout(voltar); }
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
          onClick={pedirParaFechar}>
          <IconeKit nome="x" />
        </button>
      )}
    </dialog>
  );
  if (!aberta || !destino) return null;
  return createPortal(caixa, destino);
}

// --------------------------------------------------------------------------------------------------------------- dica

// a Dica mora em pecasKitCampos.tsx (os segmentos desligados a usam); reexportada no fim deste arquivo

/** O ⓘ de 20 px ao lado de um rotulo, com a dica: o nome do botao e' "Sobre <assunto>". */
export function DicaIcone({ sobre, texto, posicao, alinhar }: { sobre: string; texto: ReactNode; posicao?: PosicaoDica; alinhar?: "inicio" | "fim" }) {
  return (
    <Dica texto={texto} posicao={posicao} alinhar={alinhar}>
      <button type="button" className="k-dica__gatilho--icone" aria-label={`Sobre ${sobre}`}><IconeKit nome="info" /></button>
    </Dica>
  );
}

// -------------------------------------------------------------------------------------------------- fichas e chips

const FocoAoEsvaziar = createContext<(() => HTMLElement | null | undefined) | undefined>(undefined);

/** Sem ficha nem `focoAoEsvaziar`, o foco vai para o controle de filtro do mesmo cartao (Filtrar, busca, chip). */
function controleDeFiltro(fileira: Element | null): HTMLElement | null {
  const bloco = fileira?.closest(".k-cartao, section, main");
  return bloco?.querySelector<HTMLElement>(".k-filtros > button, .k-procura__campo, .k-chips button, .k-seletor__gatilho") ?? null;
}

/** A ficha de um filtro aplicado (.k-chip--ficha): rotulo, valor e o X "Remover o filtro <rotulo> <valor>". Ao remover,
 *  o foco passa para a proxima ficha (ou a anterior, ou o "Limpar filtros"); a ultima leva o foco ao `focoAoEsvaziar`
 *  das <Fichas> ou ao controle de filtro do cartao, para nao cair no fim da pagina. */
export function Ficha({ rotulo, valor, aoRemover }: { rotulo: string; valor: string; aoRemover: () => void }) {
  const focoAoEsvaziar = useContext(FocoAoEsvaziar);
  const remover = (ev: React.MouseEvent<HTMLButtonElement>) => {
    const fileira = ev.currentTarget.closest(".k-filtros__fichas");
    const botoes = fileira ? Array.from(fileira.querySelectorAll<HTMLElement>(".k-chip__tirar, .k-filtros__limpar")) : [];
    const i = botoes.indexOf(ev.currentTarget);
    const proximo = (botoes[i + 1] && !botoes[i + 1].classList.contains("k-filtros__limpar") ? botoes[i + 1]
      : botoes[i - 1] ?? botoes[i + 1]) ?? focoAoEsvaziar?.() ?? controleDeFiltro(fileira);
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

/** A fileira das fichas (.k-filtros__fichas), com o "Limpar filtros" quando ha' mais de uma. Sem ficha, nada.
 *  `focoAoEsvaziar`: para onde o foco vai quando a ultima ficha sai (ou o "Limpar filtros" esvazia a fileira). */
export function Fichas({ rotulo = "Filtros aplicados", aoLimpar, focoAoEsvaziar, children }: {
  rotulo?: string; aoLimpar?: () => void; focoAoEsvaziar?: () => HTMLElement | null | undefined; children: ReactNode;
}) {
  const n = Children.toArray(children).filter(isValidElement).length;
  if (!n) return null;
  const limpar = (ev: React.MouseEvent<HTMLButtonElement>) => {
    const alvo = focoAoEsvaziar?.() ?? controleDeFiltro(ev.currentTarget.closest(".k-filtros__fichas"));
    aoLimpar?.();
    if (alvo) setTimeout(() => { if (alvo.isConnected) alvo.focus(); }, 0);
  };
  return (
    <FocoAoEsvaziar.Provider value={focoAoEsvaziar}>
      <div className="k-filtros__fichas" role="group" aria-label={rotulo}>
        {children}
        {aoLimpar && n > 1 && (
          <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno k-filtros__limpar" onClick={limpar}>Limpar filtros</button>
        )}
      </div>
    </FocoAoEsvaziar.Provider>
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
  // o neutro nao tem glifo: a classe --glifo sem o icone so' abria o recuo
  const comGlifo = tom === "acao" || (tom !== "neutro" && (glifo ?? true));
  const classes = cx("k-selo", `k-selo--${tom}`, pequeno && "k-selo--pequeno", comGlifo && "k-selo--glifo",
    semFundo && "k-selo--sem-fundo", aoClicar && "k-selo--botao", className);
  const miolo = <>{comGlifo && <IconeKit nome={`selo-${tom}`} />}{children}</>;
  if (aoClicar) return <button type="button" className={classes} aria-pressed={ligado ?? false} onClick={aoClicar}>{miolo}</button>;
  return <span className={classes}>{miolo}</span>;
}

/** O numero que conta ate' o novo valor quando muda com a tela aberta (troca de ano, de filtro; #1009). Na primeira
 *  carga, e com movimento reduzido, aparece direto. `chave`: o mesmo numero que sai da tela enquanto o dado novo
 *  carrega e volta logo depois conta a partir do valor antigo. `formatar` recebe o valor inteiro (centavos, quantidade). */
export function NumeroQueConta({ valor, formatar = String, chave }: { valor: number; formatar?: (n: number) => ReactNode; chave?: string }) {
  const mostrado = useNumeroQueConta(valor, chave);
  return <>{formatar(mostrado ?? valor)}</>;
}

/** A contagem ao lado de um titulo ou de uma aba (.k-contador). `rotulo` e' o que o leitor de tela diz ("3 vencidas").
 *  Contagem em numero conta ate' o novo valor quando muda (NumeroQueConta). */
export function Contador({ tom, ativo, rotulo, children }: {
  tom?: "ruim" | "alerta" | "info"; ativo?: boolean; rotulo?: string; children: ReactNode;
}) {
  const miolo = typeof children === "number" ? <NumeroQueConta valor={children} /> : children;
  return (
    <span className={cx("k-contador", tom && `k-contador--${tom}`, ativo && "k-contador--ativo")}>
      {rotulo ? <><span aria-hidden="true">{miolo}</span><span className="k-so-leitor">{rotulo}</span></> : miolo}
    </span>
  );
}

// ------------------------------------------------------------------------------------------ cabecalho da pagina e abas

/** `busca`: os filtros do destino (o contratante da obra abre Obras filtrada: "/obras?contratante=sinfra"). */
export type TrechoCaminho = { rotulo: string; para?: Rota; busca?: Busca };

/** O cabecalho da pagina (.k-cabeca-pagina): o caminho (opcional; o ultimo trecho com link e' o "voltar", o unico que
 *  fica no celular; o trecho sem link e' texto, e o ultimo sem link e' a pagina atual), o
 *  titulo com o complemento, a frase de apoio, as acoes a' direita e, embaixo, as abas. Substitui o Caminho e as abas
 *  provisorias nas telas refeitas. */
export function CabecaPagina({ titulo, complemento, apoio, caminho, ir, acoes, abas }: {
  titulo: ReactNode; complemento?: ReactNode; apoio?: ReactNode; caminho?: TrechoCaminho[]; ir?: Ir; acoes?: ReactNode;
  abas?: ReactNode;
}) {
  // o "voltar" (--volta, o unico trecho no celular) e' o ULTIMO trecho com link: o pai da pagina, nao a raiz
  let iVolta = -1;
  caminho?.forEach((t, i) => { if (t.para) iVolta = i; });
  return (
    <div className="k-cabeca-pagina">
      {caminho && caminho.length > 0 && (
        <nav className="k-caminho" aria-label="Caminho">
          <ol className="k-caminho__lista">
            {caminho.map((t, i) => {
              const ultimo = i === caminho.length - 1;
              const seta = !ultimo && <IconeKit nome="direita" className="k-icone--16 k-caminho__seta" />;
              if (!t.para) {
                return <li key={i} className="k-caminho__trecho" aria-current={ultimo ? "page" : undefined}>{t.rotulo}{seta}</li>;
              }
              const volta = i === iVolta;
              return (
                <li key={i} className={cx("k-caminho__trecho", volta && "k-caminho__trecho--volta")}>
                  {volta && <IconeKit nome="esquerda" className="k-icone--16 k-caminho__voltar" />}
                  <Link className="k-caminho__link" para={t.para} busca={t.busca} ir={ir}>{t.rotulo}</Link>
                  {seta}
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

/** O id da aba (role="tab") de <Abas idBase={…}>, para o aria-labelledby do painel. */
export const idDaAba = (idBase: string, chave: string) => `${idBase}-aba-${chave}`;

export type Aba<C extends string = string> = {
  chave: C; rotulo: ReactNode; contagem?: number; tomContagem?: "ruim" | "alerta" | "info"; rotuloContagem?: string; para?: Rota;
  /** o complemento cinza depois do rotulo (.k-abas__detalhe): "Mês · nov/26" */
  detalhe?: string;
};

/** As abas do kit (.k-abas). Com `para` em cada aba, sao links (a pagina muda de endereco: aria-current="page"). Com
 *  `aoEscolher`, sao abas de verdade (role="tab", aria-selected, setas e Home/End movem e escolhem). `lado` vai a'
 *  direita da fileira (.k-abas__lado). Em tablist, a aba tem o id `idDaAba(idBase, chave)`: o painel o usa no
 *  aria-labelledby (com `idPainel` no aria-controls da aba). */
export function Abas<C extends string>({ rotulo, abas, atual, ir, aoEscolher, idPainel, idBase, lado }: {
  rotulo: string; abas: Aba<C>[]; atual: C; ir?: Ir; aoEscolher?: (c: C) => void; idPainel?: string; idBase?: string; lado?: ReactNode;
}) {
  const proprio = useId();
  const id = idBase ?? proprio;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // o destaque desliza da aba antiga para a nova (#1009): o fio sob a aba e' a marca da fileira
  const lista = useRef<HTMLElement | null>(null);
  useMarcaDeslizante(lista, atual);
  const contagem = (a: Aba<C>) => <>
    {a.detalhe && <span className="k-abas__detalhe"> · {a.detalhe}</span>}
    {a.contagem !== undefined && <Contador tom={a.tomContagem} rotulo={a.rotuloContagem}>{a.contagem}</Contador>}
  </>;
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
        <div ref={el => { lista.current = el; }} className="k-abas__lista" role="tablist" aria-label={rotulo} onKeyDown={mover}>
          {abas.map((a, i) => (
            <button key={a.chave} ref={el => { refs.current[i] = el; }} type="button" role="tab" className="k-abas__aba" id={idDaAba(id, a.chave)}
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
      <ul ref={el => { lista.current = el; }} className="k-abas__lista">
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

/** O cartao de numero (.k-numero): rotulo, valor e apoio. `carregando` poe a barra cinza no lugar do valor, na altura da linha
 *  final (kit.css, data-estado="carregando"); o `apoio` que vier com ele nao aparece, so' guarda o lugar: com a forma do que vai
 *  chegar, o cartao ja' nasce na altura certa. Dentro de uma fileira (<Numeros>) e' celula, sem .k-cartao. `aoClicar` faz a
 *  porta que filtra (.k-numero--porta, botao com aria-pressed); `para` faz a porta que leva a outra tela (link). */
export function CartaoNumero({ rotulo, valor, apoio, tom, tomApoio, solto = true, carregando, aoClicar, ligado, para, busca, ir }: {
  rotulo: ReactNode; valor: ReactNode; apoio?: ReactNode; tom?: "bom" | "ruim" | "alerta"; tomApoio?: "bom" | "ruim" | "alerta";
  solto?: boolean; carregando?: boolean; aoClicar?: () => void; ligado?: boolean; para?: Rota; busca?: Record<string, string>; ir?: Ir;
}) {
  const miolo = (
    <>
      <span className="k-numero__rotulo">{rotulo}</span>
      {carregando
        ? <span className="k-numero__valor" aria-hidden="true">{"\u00a0"}</span>
        : <span className={cx("k-numero__valor", tom && `k-numero__valor--${tom}`)}>{valor}</span>}
      {/* carregando: na largura toda, como o final, para o apoio quebrar nas mesmas linhas */}
      {apoio && <span className={cx("k-numero__apoio", tomApoio && `k-numero__apoio--${tomApoio}`)}
        style={carregando ? { visibility: "hidden", width: "100%" } : undefined}>{apoio}</span>}
    </>
  );
  const classes = cx(solto && "k-cartao", "k-numero", (aoClicar || para) && "k-numero--porta");
  const estado = carregando ? "carregando" : undefined;
  if (para) {
    return <Link className={classes} para={para} busca={busca} ir={ir} aria-busy={carregando || undefined} data-estado={estado}>{miolo}</Link>;
  }
  if (aoClicar) {
    return <button type="button" className={classes} aria-pressed={ligado ?? false} aria-busy={carregando || undefined} data-estado={estado} onClick={aoClicar}>{miolo}</button>;
  }
  return <div className={classes} aria-busy={carregando || undefined} data-estado={estado}>{miolo}</div>;
}

/** A fileira de numeros (.k-numeros): um cartao so', de borda a borda, com 2 a 6 celulas. `base` escreve em cima, uma vez,
 *  a base de todos os valores ("Valores na participação da Lotufo"). */
export function Numeros({ rotulo, base, children }: { rotulo: string; base?: string; children: ReactNode }) {
  const n = Math.min(6, Math.max(2, Children.toArray(children).filter(isValidElement).length));
  return (
    <section className={`k-cartao k-cartao--sem-recuo k-numeros k-numeros--${n}`} aria-label={rotulo}>
      {base && <div className="k-cartao__cabeca"><span className="k-rotulo">{base}</span></div>}
      <div className="k-numeros__grade">{children}</div>
    </section>
  );
}

// ----------------------------------------------------------------------------------------------------- mais acoes

const VAO_LISTA = 8;      // o vao entre o gatilho e a lista solta (kit.css: top: calc(100% + 8px))

export type ItemMenu = { rotulo: string; aoEscolher: () => void; icone?: NomeIconeKit; perigo?: boolean; desligado?: boolean; motivo?: string; separadorAntes?: boolean };

/** O menu das excecoes (.k-mais): o "Mais acoes ▾" do cabecalho ou o ⋯ da linha (`soIcone`, com `rotulo` como nome).
 *  Setas, Home/End e Esc no menu; Esc e o clique fora devolvem o foco ao gatilho. Some sem item. O item desligado
 *  continua no caminho das setas (WAI-ARIA) e o `motivo` e' a descricao dele. A lista abre em position: fixed, medida
 *  pelo gatilho, para a rolagem da tabela (.k-cartao__rolagem) nao cortar; vira para cima quando nao cabe embaixo e e'
 *  presa dentro da tela quando passaria da beira.
 *  Dentro de uma .k-janela (container-type: o fixed fica preso a ela) a medida e' pela caixa da janela, e a tabela que
 *  rola dentro da janela tambem nao corta. */
export function MaisAcoes({ rotulo = "Mais ações", soIcone, itens, esquerda, cima, desligado }: {
  rotulo?: string; soIcone?: boolean; itens: ItemMenu[]; esquerda?: boolean; cima?: boolean;
  /** fica no lugar, com o foco, e nao abre (a pagina ainda se rele depois de um ato) */
  desligado?: boolean;
}) {
  const id = useId();
  const [aberto, setAberto] = useState(false);
  const [posicao, setPosicao] = useState<CSSProperties | undefined>(undefined);
  const raiz = useRef<HTMLDivElement>(null);
  const gatilho = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const itensDoMenu = () => Array.from(raiz.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);

  const posicionar = useCallback(() => {
    const g = gatilho.current;
    if (!g) { setPosicao(undefined); return; }
    const r = g.getBoundingClientRect();
    const alto = menu.current?.offsetHeight ?? 0;
    // dentro de uma .k-janela (container-type), o fixed e' medido pela caixa da janela, nao pela tela; o corpo que rola
    // nao corta, porque o bloco de referencia e' a janela
    const b = limitesDaLista(g);
    // do lado do gatilho; se passar da beira, a lista e' presa dentro da tela
    const largo = menu.current?.offsetWidth ?? 0;
    const doGatilho = esquerda ? r.left : r.right - largo;
    const lado = dentroDosLimites(doGatilho, largo, b);
    const preso = largo > 0 && Math.abs(lado - doGatilho) >= 1;
    const paraCima = cima || (alto > 0 && r.bottom + VAO_LISTA + alto > b.bottom && r.top - VAO_LISTA - alto >= b.top);
    setPosicao({
      position: "fixed",
      // a lista nasce do gatilho (#1009): do canto que encosta nele
      transformOrigin: `${paraCima ? "bottom" : "top"} ${preso ? `${r.left + r.width / 2 - lado}px` : esquerda ? "left" : "right"}`,
      ...(paraCima ? { top: "auto", bottom: b.bottom - r.top + VAO_LISTA } : { top: r.bottom - b.top + VAO_LISTA, bottom: "auto" }),
      ...(preso ? { left: lado - b.left, right: "auto" } : esquerda ? { left: r.left - b.left, right: "auto" } : { right: b.right - r.right, left: "auto" }),
    });
  }, [cima, esquerda]);

  useLayoutEffect(() => {
    if (!aberto) return;
    posicionar();
    window.addEventListener("resize", posicionar);
    window.addEventListener("scroll", posicionar, true);
    return () => { window.removeEventListener("resize", posicionar); window.removeEventListener("scroll", posicionar, true); };
  }, [aberto, posicionar]);

  if (!itens.length) return null;
  const abrir = (onde: "primeiro" | "ultimo") => {
    if (desligado) return;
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
        aria-disabled={desligado || undefined}
        onClick={() => (aberto ? fechar() : abrir("primeiro"))} onKeyDown={noGatilho}>
        {soIcone ? <IconeKit nome="mais" /> : <>{rotulo}<IconeKit nome="baixo" className="k-botao__seta" /></>}
      </button>
      <ul ref={menu} className={cx("k-lista-solta", esquerda && "k-lista-solta--esquerda", cima && "k-lista-solta--cima")} role="menu"
        id={`${id}-menu`} aria-label={rotulo} hidden={!aberto} onKeyDown={noMenu} style={aberto ? posicao : undefined}>
        {itens.map((it, i) => [
          it.separadorAntes && <li key={`s${i}`} className="k-lista-solta__separador" role="separator" />,
          <li key={i} role="none">
            <button type="button" role="menuitem" tabIndex={-1}
              className={cx("k-lista-solta__item", it.perigo && "k-lista-solta__item--perigo")}
              aria-disabled={it.desligado || undefined}
              aria-labelledby={it.motivo ? `${id}-i${i}` : undefined} aria-describedby={it.motivo ? `${id}-m${i}` : undefined}
              onClick={() => { if (it.desligado) return; fechar(); it.aoEscolher(); }}>
              {it.icone && <IconeKit nome={it.icone} />}
              {it.motivo
                ? <span className="k-lista-solta__texto"><span id={`${id}-i${i}`}>{it.rotulo}</span><span className="k-lista-solta__motivo" id={`${id}-m${i}`}>{it.motivo}</span></span>
                : it.rotulo}
            </button>
          </li>,
        ])}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------ tabela

/** `acao`: a coluna do ato e do ⋯ (th.k-tabela__acao); a coluna `soLeitor` e' a de acao, salvo `acao: false`. */
export type ColunaTabela = { rotulo: string; num?: boolean; soLeitor?: boolean; acao?: boolean };

/** A tabela do kit dentro do cartao de borda a borda: cartao, rolagem, <table class="k-tabela"> e o cabecalho. As
 *  linhas vem como filhos (<tbody>, com <LinhaGrupo> e <LinhaVazia> quando houver). `carregando` poe aria-busy na
 *  tabela (as celulas com <Esqueleto> sao da tela). `cabeca` vai no alto do cartao (<CabecaCartao>). */
export function Tabela({ rotulo, colunas, blocos, carregando, cabeca, children }: {
  rotulo: string; colunas: ColunaTabela[]; blocos?: boolean; carregando?: boolean; cabeca?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-label={rotulo}>
      {cabeca}
      <div className="k-cartao__rolagem">
        <table className={cx("k-tabela", blocos && "k-tabela--blocos")} aria-busy={carregando || undefined}>
          <thead className="k-tabela__cabeca">
            <tr>{colunas.map((c, i) => (
              <th key={i} scope="col" className={cx(c.num && "k-tabela__num", (c.acao ?? c.soLeitor) && "k-tabela__acao") || undefined}>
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

/** O clique em qualquer ponto da linha (ou da faixa do grupo) vale o clique no link ou no botao dela, com as mesmas teclas
 *  (Ctrl abre em outra aba). So' para a tabela com a coluna presa, onde o link esticado nao sai da primeira celula; no
 *  teclado continua um link so'. O clique num link ou botao da linha e o fim de uma selecao de texto ficam de fora. */
export function cliqueNaLinha(ev: CliqueNoReact<HTMLTableRowElement>) {
  if ((ev.target as Element).closest("a, button, input, label") || window.getSelection()?.toString()) return;
  ev.currentTarget.querySelector(".k-tabela__alvo, .k-tabela__grupo-botao")?.dispatchEvent(new MouseEvent("click",
    { bubbles: true, cancelable: true, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, shiftKey: ev.shiftKey }));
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
          {filtro && <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" 
            onClick={guardandoOFoco(aoLimparFiltros)}>Limpar filtros</button>}
        </div>
      )}
    </div>
  );
}

/** O "Tentar novamente": enquanto tenta, gira e nao aceita outro clique (cada clique a mais faria outro pedido, e a espera
 *  crescia). Continua focavel (aria-disabled, nao disabled). `icone`: o desenho dele parado. */
export function TentarNovamente({ aoTentar, tentando, className = "k-botao k-botao--contorno k-botao--pequeno", icone }: {
  aoTentar: () => void; tentando?: boolean; className?: string; icone?: ReactNode;
}) {
  return (
    <button type="button" className={className} aria-busy={tentando || undefined} aria-disabled={tentando || undefined}
      onClick={() => { if (!tentando) aoTentar(); }}>
      {tentando ? <Girador /> : icone}Tentar novamente
    </button>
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
        <TentarNovamente aoTentar={aoTentar} tentando={tentando}
          className={cx("k-botao", variante === "compacta" ? "k-botao--texto" : "k-botao--contorno", "k-botao--pequeno", "k-falha__acao")} />
      )}
    </div>
  );
}

export type FormaEsqueleto = "curto" | "medio" | "longo" | "rotulo" | "titulo" | "numero" | "selo" | "botao" | "icone" | "redondo";

/** Uma barra de esqueleto (.k-esqueleto), decorativa. */
export function Esqueleto({ forma }: { forma?: FormaEsqueleto }) {
  return <span className={cx("k-esqueleto", forma && `k-esqueleto--${forma}`)} aria-hidden="true" />;
}

/** O texto do fim da carga, que o leitor de tela ouve quando o esqueleto sai (#1007). Neutro de proposito: se a leitura
 *  falhou, a <Falha> (role="alert") diz o motivo logo depois. */
export const FIM_DA_CARGA = "Carregamento concluído.";
const ID_ANUNCIO_CARGA = "k-anuncio-carga";
let cargasNaTela = 0;
let relogioDoAnuncio: number | undefined;

function regiaoDoAnuncio(): HTMLElement {
  let el = document.getElementById(ID_ANUNCIO_CARGA);
  if (!el) {
    el = document.createElement("div");
    el.id = ID_ANUNCIO_CARGA;
    el.className = "k-so-leitor";
    // sem role="status": so' a regiao viva (o role faria dela mais um "status" na pagina, alem do da tela)
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    document.body.appendChild(el);
  }
  return el;
}

/** O aviso da carga para o leitor de tela (#1007): o `rotulo` ("Carregando as obras…") enquanto a peca esta' na tela e,
 *  quando a ultima carga da tela sai, "Carregamento concluído." numa regiao viva unica do documento (a peca que
 *  anunciaria o fim ja' saiu da tela). Toda tela em esqueleto usa esta peca no lugar do proprio <p role="status">. */
export function AnuncioCarga({ rotulo }: { rotulo: string }) {
  useFimDaCarga();
  return <span className="k-so-leitor" role="status">{rotulo}</span>;
}

/** So' o fim: "Carregamento concluído." quando sair da tela a ultima carga de quem usa. */
function useFimDaCarga() {
  useEffect(() => {
    cargasNaTela += 1;
    window.clearTimeout(relogioDoAnuncio);
    const regiao = regiaoDoAnuncio();
    regiao.textContent = "";
    return () => {
      cargasNaTela -= 1;
      window.clearTimeout(relogioDoAnuncio);
      // a ultima carga: o fim vai depois de a tela trocar, para nao ser lido no meio do esqueleto que ainda sai
      relogioDoAnuncio = window.setTimeout(() => {
        if (cargasNaTela === 0) regiao.textContent = FIM_DA_CARGA;
      }, 100);
    };
  }, []);
}

/** "Conferindo…": a lista que abriu com a resposta de antes (memoria.ts) ainda espera o servidor depois de 1 s. Uma so', da
 *  moldura, presa embaixo da barra do topo: quem voltou para o meio da lista tambem a ve. A regiao viva fica sempre na
 *  pagina, para o leitor de tela ler o texto que entra nela. */
export function Conferindo() {
  const ha = useConferindo(true);
  return <div className="k-conferindo" aria-live="polite">{ha && <EmConferencia />}</div>;
}
function EmConferencia() {
  useFimDaCarga();
  return <span className="k-conferindo__texto"><Girador className="k-icone--16 k-girador--marca" />Conferindo…</span>;
}

/** O bloco em esqueleto enquanto a leitura nao chega: aria-busy, o aviso para o leitor de tela (AnuncioCarga) e a espera
 *  de 300 ms da casca (.k-esqueleto-espera) antes de aparecer. Na tela que tem forma conhecida, `children` desenha a
 *  forma final (EsqueletoLinhas, CartaoNumero carregando), para nada pular quando o dado chega. */
export function Carregando({ rotulo = "Carregando…", linhas = 3, children }: { rotulo?: string; linhas?: number; children?: ReactNode }) {
  const formas: FormaEsqueleto[] = ["longo", "medio", "curto"];
  return (
    <div className="k-esqueleto-espera" aria-busy="true">
      <AnuncioCarga rotulo={rotulo} />
      {children ?? Array.from({ length: linhas }, (_, i) => <Esqueleto key={i} forma={formas[i % formas.length]} />)}
    </div>
  );
}

/** As linhas em esqueleto de uma .k-tabela (#1007): o <tbody> com `linhas` linhas e `colunas` celulas, a primeira como a
 *  principal (nome e a linha de apoio), as numericas (`numericas`, indices) alinhadas a' direita e, com `acao`, a celula
 *  vazia do ato. O cabecalho de verdade fica com a tela (a tabela nunca aparece sem ele). */
export function EsqueletoLinhas({ linhas, colunas, numericas = [], acao, sub = true }: {
  linhas: number; colunas: number; numericas?: number[]; acao?: boolean; sub?: boolean;
}) {
  const formas: FormaEsqueleto[] = ["medio", "longo", "curto"];
  return (
    <tbody aria-hidden="true">
      {Array.from({ length: linhas }, (_, i) => (
        <tr key={i} className="k-tabela__linha">
          <td className="k-tabela__principal"><Esqueleto forma="longo" />{sub && <Esqueleto forma="rotulo" />}</td>
          {Array.from({ length: colunas - 1 }, (_, j) => (
            <td key={j} className={numericas.includes(j + 1) ? "k-tabela__num" : undefined}><Esqueleto forma={formas[(i + j) % formas.length]} /></td>
          ))}
          {acao && <td className="k-tabela__acao" />}
        </tr>
      ))}
    </tbody>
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

// ------------------------------------------------------------------------------------------- cabeca do cartao, pares

/** A cabeca do cartao (.k-cartao__cabeca): o titulo (.k-titulo-cartao) com o contador ao lado, a frase de apoio, as
 *  acoes a' direita (`esticar`: abaixo de 640 px descem e esticam, como a busca da lista) e a `linha` de baixo, na
 *  largura toda (fichas, chips). `id` vai no titulo, para o aria-labelledby do cartao. */
export function CabecaCartao({ titulo, contagem, tomContagem, rotuloContagem, apoio, acoes, esticar, linha, nivel = 2, id }: {
  titulo: ReactNode; contagem?: number; tomContagem?: "ruim" | "alerta" | "info"; rotuloContagem?: string; apoio?: ReactNode;
  acoes?: ReactNode; esticar?: boolean; linha?: ReactNode; nivel?: 2 | 3; id?: string;
}) {
  const Titulo = nivel === 3 ? "h3" : "h2";
  return (
    <header className="k-cartao__cabeca">
      <div className="k-cartao__titulos">
        <div className="k-cartao__titulo-linha">
          <Titulo className="k-titulo-cartao" id={id}>{titulo}</Titulo>
          {contagem !== undefined && <Contador tom={tomContagem} rotulo={rotuloContagem}>{contagem}</Contador>}
        </div>
        {apoio && <p className="k-apoio">{apoio}</p>}
      </div>
      {acoes && <div className={cx("k-cartao__acoes", esticar && "k-cartao__acoes--esticar")}>{acoes}</div>}
      {linha && <div className="k-cartao__linha">{linha}</div>}
    </header>
  );
}

export type Par = { rotulo: ReactNode; valor: ReactNode; num?: boolean; largo?: boolean };

/** Rotulo e valor (.k-pares, <dl>): `colunas={2}` em duas colunas a partir de 640 px (o par `largo` ocupa a linha);
 *  `linha`, rotulo a' esquerda e valor a' direita com fio. Valor vazio (null, undefined, "") vira o "—" do kit. */
export function Pares({ pares, colunas, linha, className }: { pares: Par[]; colunas?: 2; linha?: boolean; className?: string }) {
  return (
    <dl className={cx("k-pares", colunas === 2 && "k-pares--2", linha && "k-pares--linha", className)}>
      {pares.map((p, i) => (
        <div key={i} className={cx("k-pares__par", p.largo && "k-pares__par--largo")}>
          <dt className="k-pares__rotulo">{p.rotulo}</dt>
          <dd className={cx("k-pares__valor", p.num && "k-num")}>
            {p.valor === null || p.valor === undefined || p.valor === "" ? <span className="k-vazio-valor">—</span> : p.valor}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------------------------------------------- prazo, parada

/** Quanto falta para uma data (.k-prazo): em selo (o padrao, com o glifo do tom; o neutro sem glifo) ou `texto`, em
 *  texto corrido na linha de apoio (so' alerta e ruim tem cor). */
export function Prazo({ tom = "neutro", texto, children }: { tom?: TomSelo; texto?: boolean; children: ReactNode }) {
  if (texto) {
    return <span className={cx("k-prazo", "k-prazo--texto", (tom === "alerta" || tom === "ruim") && `k-prazo--${tom}`)}>{children}</span>;
  }
  return <Selo tom={tom} pequeno className="k-prazo">{children}</Selo>;
}

/** Ha' quantos dias uteis a coisa esta' no mesmo passo (.k-parada): o ponto e os dias no tom da regua da tela, e a linha de
 *  apoio ("desde 14/11"; `apoioRuim` para "prazo do orgao venceu em 01/08"). `semData`: nao se sabe desde quando (anel
 *  vazio); `nada`: nao se aplica ("—"). */
export function Parada({ dias, apoio, tom, apoioRuim, semData, nada }: {
  dias?: ReactNode; apoio?: ReactNode; tom?: "alerta" | "ruim" | "bom"; apoioRuim?: boolean; semData?: boolean; nada?: boolean;
}) {
  return (
    <span className={cx("k-parada", !nada && !semData && tom && `k-parada--${tom}`, semData && "k-parada--sem-data", nada && "k-parada--nada")}>
      <span className="k-parada__dias">{nada ? "—" : dias}</span>
      {apoio && !nada && <span className={cx("k-parada__apoio", apoioRuim && "k-parada__apoio--ruim")}>{apoio}</span>}
    </span>
  );
}

// as pecas de formulario e de filtro moram em pecasKitCampos.tsx; a tela importa tudo daqui
export {
  Campo, Dica, Escolha, Filtros, Marcar, Procura, Segmentos, Seletor, Soltar, Trava, VeuSoltar,
  type GrupoFiltro, type OpcaoEscolha, type OpcaoSeletor, type PosicaoDica, type Segmento,
} from "./pecasKitCampos";

// ------------------------------------------------------------------------------------------------------------ periodo

/** O periodo do kit (.k-periodo): o valor no meio e os dois passos (anterior e proximo). O passo sem destino fica
 *  desligado (disabled). */
export function Periodo({ rotulo, valor, anterior, proximo }: {
  rotulo: string; valor: ReactNode;
  anterior: { rotulo: string; aoIr?: () => void }; proximo: { rotulo: string; aoIr?: () => void };
}) {
  const passo = (p: { rotulo: string; aoIr?: () => void }, icone: NomeIconeKit) => (
    <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-periodo__passo" aria-label={p.rotulo}
      disabled={!p.aoIr} onClick={p.aoIr}>
      <IconeKit nome={icone} />
    </button>
  );
  return (
    <div className="k-periodo" role="group" aria-label={rotulo}>
      {passo(anterior, "esquerda")}
      <span className="k-periodo__valor">{valor}</span>
      {passo(proximo, "direita")}
    </div>
  );
}
