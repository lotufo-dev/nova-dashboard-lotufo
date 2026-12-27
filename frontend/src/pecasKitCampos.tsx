import {
  cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState,
  type DragEvent, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject,
} from "react";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { useMarcaDeslizante } from "./movimentoQueOrienta";

// As pecas de formulario e de filtro do kit (04/12/2026, primeira revisao da frente 0a): as que se repetem em 6 a 8
// prototipos aprovados e ainda nao tinham componente. Mesmo HTML do catalogo, so' com as classes k- de kit.css. A tela
// importa de pecasKit.tsx, que reexporta tudo daqui. A tabela "Para... use..." esta' em docs/identidade-ta.md.

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");

// --------------------------------------------------------------------------------------------------------------- trava

/** Os campos do formulario enquanto ele grava (.k-form__trava): todos desligados de uma vez. O navegador tira o foco do campo que
 *  se desliga; ao destravar com o formulario ainda na tela (a recusa), ele volta a quem o tinha, para a pessoa corrigir de onde
 *  apertou Enter, a nao ser que ja' esteja em outro lugar. */
export function Trava({ fechada, children }: { fechada: boolean; children: ReactNode }) {
  // quem tem o foco aqui dentro. O Chrome o tira do campo no instante em que o React o desliga, e o React nao ouve o que acontece
  // enquanto ele mesmo mexe na pagina: este `blur` nao chega, e o do teclado e do mouse chega
  const comFoco = useRef<HTMLElement | null>(null), devolver = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (fechada) { devolver.current = comFoco.current; comFoco.current = null; return; }
    if (!document.activeElement || document.activeElement === document.body) devolver.current?.focus();
    devolver.current = null;
  }, [fechada]);
  return (
    <fieldset className="k-form__trava" disabled={fechada} onFocus={ev => { comFoco.current = ev.target; }} onBlur={() => { comFoco.current = null; }}>
      {children}
    </fieldset>
  );
}

// --------------------------------------------------------------------------------------------------------------- campo

type PropsDoControle = {
  id?: string; className?: string; required?: boolean; disabled?: boolean;
  "aria-describedby"?: string; "aria-invalid"?: boolean | "true" | "false";
};

/** O campo do kit (.k-campo): rotulo, o controle (o filho: input, select ou textarea, que ganha id, .k-campo__entrada,
 *  aria-describedby e aria-invalid), a mensagem de validacao e a ajuda. `erro` (vermelho, aria-invalid e role="alert"),
 *  `aviso` (ambar, nao impede gravar) e `certo` (verde) sao a mensagem; um so' por vez, nessa ordem. `variante`: lista
 *  (select com a seta), area, numero, reais (com "R$"), data, competencia, busca, senha. `prefixo`/`sufixo` e `icone` vao
 *  dentro da moldura. `cabeca`: o link ao lado do rotulo. `obrigatorio` poe o * (so' onde ha' opcionais misturados);
 *  `opcional`, o "(opcional)". */
export function Campo({
  rotulo, id: idDado, ajuda, erro, aviso, certo, obrigatorio, opcional, variante, prefixo, sufixo, icone, cabeca, contador,
  className, children,
}: {
  rotulo: ReactNode; id?: string; ajuda?: ReactNode; erro?: ReactNode; aviso?: ReactNode; certo?: ReactNode; obrigatorio?: boolean;
  opcional?: boolean; variante?: "lista" | "area" | "numero" | "reais" | "data" | "competencia" | "busca" | "senha";
  prefixo?: ReactNode; sufixo?: ReactNode; icone?: NomeIconeKit; cabeca?: ReactNode; contador?: ReactNode; className?: string;
  children: ReactElement<PropsDoControle>;
}) {
  const proprio = useId();
  const controle = isValidElement(children) ? children : null;
  const id = idDado ?? controle?.props.id ?? `${proprio}-c`;
  const [tom, mensagem] = erro ? ["erro", erro] as const : aviso ? ["aviso", aviso] as const : certo ? ["certo", certo] as const : [null, null];
  const idMensagem = mensagem ? `${id}-m` : undefined;
  const idAjuda = ajuda ? `${id}-a` : undefined;
  const desligado = !!controle?.props.disabled;
  const entrada = controle && cloneElement(controle, {
    id,
    className: cx("k-campo__entrada", controle.props.className),
    required: controle.props.required ?? (obrigatorio || undefined),
    "aria-describedby": cx(controle.props["aria-describedby"], idMensagem, idAjuda) || undefined,
    "aria-invalid": erro ? true : controle.props["aria-invalid"],
  });
  const seta = variante === "lista" ? "baixo" : icone;
  const comMoldura = !!(prefixo || sufixo || seta);
  const label = (
    <label className="k-campo__rotulo" htmlFor={id}>
      {rotulo}
      {obrigatorio && <> <span className="k-campo__obrigatorio" aria-hidden="true">*</span></>}
      {opcional && <> <span className="k-campo__opcional">(opcional)</span></>}
    </label>
  );
  return (
    <div className={cx("k-campo", variante && `k-campo--${variante}`, className)} data-estado={tom ?? undefined}
      aria-disabled={desligado || undefined}>
      {cabeca ? <div className="k-campo__cabeca">{label}{cabeca}</div> : label}
      {comMoldura ? (
        <div className="k-campo__controle">
          {prefixo && <span className="k-campo__prefixo" aria-hidden="true">{prefixo}</span>}
          {entrada}
          {sufixo && <span className="k-campo__sufixo" aria-hidden="true">{sufixo}</span>}
          {seta && <IconeKit nome={seta} className="k-campo__icone" />}
        </div>
      ) : entrada}
      {mensagem && (
        <p className="k-campo__mensagem" id={idMensagem} role={tom === "erro" ? "alert" : undefined}>
          <IconeKit nome={tom === "erro" ? "erro" : tom === "aviso" ? "alerta" : "feito"} className="k-icone--14" />{mensagem}
        </p>
      )}
      {(ajuda || contador) && (contador ? (
        <div className="k-campo__rodape">
          {ajuda && <p className="k-campo__ajuda" id={idAjuda}>{ajuda}</p>}
          <span className="k-campo__contador">{contador}</span>
        </div>
      ) : <p className="k-campo__ajuda" id={idAjuda}>{ajuda}</p>)}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ marcar e escolha

/** A caixa de marcar (.k-marcar): o texto e a `ajuda` embaixo. `misto`: algumas marcadas (aria-checked="mixed"). */
export function Marcar({ texto, ajuda, marcado, aoMudar, misto, invalido, desligado, nome, id }: {
  texto: ReactNode; ajuda?: ReactNode; marcado: boolean; aoMudar: (marcado: boolean) => void; misto?: boolean; invalido?: boolean;
  desligado?: boolean; nome?: string; id?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!misto; }, [misto]);
  return (
    <label className="k-marcar">
      <input ref={ref} className="k-marcar__caixa" type="checkbox" id={id} name={nome} checked={marcado} disabled={desligado}
        aria-checked={misto ? "mixed" : undefined} aria-invalid={invalido || undefined} onChange={ev => aoMudar(ev.target.checked)} />
      <span className="k-marcar__texto">{texto}{ajuda && <span className="k-marcar__ajuda">{ajuda}</span>}</span>
    </label>
  );
}

export type OpcaoEscolha = { valor: string; texto: ReactNode; ajuda?: ReactNode; desligado?: boolean };

/** A escolha unica (.k-escolha num .k-form__conjunto): 2 a 5 opcoes a' vista, com a legenda. `cartao`: cada opcao em
 *  cartao, com a frase da consequencia na `ajuda`. `arranjo` (o .k-form__opcoes do catalogo): "fileira" (quebra),
 *  "coluna", ou "cartoes" (os cartoes dois a dois lado a lado quando cabe; implica `cartao`). Sem `arranjo`, uma por
 *  linha. `erro`: nenhuma escolhida (aria-invalid nas bolas e a mensagem). */
export function Escolha({ legenda, nome, opcoes, valor, aoMudar, cartao, arranjo, erro }: {
  legenda: ReactNode; nome: string; opcoes: OpcaoEscolha[]; valor: string | null; aoMudar: (valor: string) => void;
  cartao?: boolean; arranjo?: "fileira" | "coluna" | "cartoes"; erro?: ReactNode;
}) {
  const id = useId();
  const emCartao = cartao || arranjo === "cartoes";
  const lista = opcoes.map(o => (
    <label key={o.valor} className={cx("k-escolha", emCartao && "k-escolha--cartao")}>
      <input className="k-escolha__bola" type="radio" name={nome} value={o.valor} checked={valor === o.valor} disabled={o.desligado}
        aria-invalid={erro ? true : undefined} onChange={() => aoMudar(o.valor)} />
      <span className="k-escolha__texto">{o.texto}{o.ajuda && <span className="k-escolha__ajuda">{o.ajuda}</span>}</span>
    </label>
  ));
  return (
    <fieldset className="k-form__conjunto" data-estado={erro ? "erro" : undefined} aria-describedby={erro ? `${id}-m` : undefined}>
      <legend className="k-form__legenda">{legenda}</legend>
      {arranjo ? <div className={cx("k-form__opcoes", arranjo !== "fileira" && `k-form__opcoes--${arranjo}`)}>{lista}</div> : lista}
      {erro && <p className="k-campo__mensagem" id={`${id}-m`} role="alert"><IconeKit nome="erro" className="k-icone--14" />{erro}</p>}
    </fieldset>
  );
}

// ------------------------------------------------------------------------------------------------------------ procura

/** A busca dentro da lista (.k-procura): lupa, o campo (type="search", nome pelo `rotulo`) e o ✕ "Limpar a busca", que
 *  volta o foco ao campo. `largo`: largura do pai; `menu`: 36 px, no alto de uma lista solta. */
export function Procura({ valor, aoMudar, rotulo, espera, largo, menu, desligado, id }: {
  valor: string; aoMudar: (valor: string) => void; rotulo: string; espera?: string; largo?: boolean; menu?: boolean;
  desligado?: boolean; id?: string;
}) {
  const campo = useRef<HTMLInputElement>(null);
  return (
    <label className={cx("k-procura", largo && "k-procura--largo", menu && "k-procura--menu")}>
      <span className="k-procura__lupa"><IconeKit nome="lupa" /></span>
      <input ref={campo} className="k-procura__campo" type="search" id={id} value={valor} placeholder={espera ?? `${rotulo}…`}
        aria-label={rotulo} disabled={desligado} onChange={ev => aoMudar(ev.target.value)} />
      {valor && (
        <button type="button" className="k-procura__limpar" aria-label="Limpar a busca" onClick={() => { aoMudar(""); campo.current?.focus(); }}>
          <IconeKit nome="x" className="k-icone--16" />
        </button>
      )}
    </label>
  );
}

// -------------------------------------------------------------------------------------- lista que abre (uso interno)

// o quanto a lista solta fica longe da beira da tela, no minimo: a margem da pagina, que corta o que passa dela (Início, Medições)
const BEIRA = 16;

/** Os limites da lista solta: a tela ou, dentro de uma .k-janela, a caixa da janela. */
export function limitesDaLista(el: Element) {
  const tela = { top: 0, left: 0, bottom: window.innerHeight, right: document.documentElement.clientWidth || window.innerWidth };
  return el.closest(".k-janela")?.getBoundingClientRect() ?? tela;
}

/** O lado esquerdo da lista de `largo` px que abriria em `esquerda`, preso entre os limites: nenhuma opcao fora da tela. */
export const dentroDosLimites = (esquerda: number, largo: number, b: { left: number; right: number }) =>
  Math.max(b.left + BEIRA, Math.min(esquerda, b.right - BEIRA - largo));

/** A lista ou o painel `solta` abre do lado que a folha manda, a partir da `raiz`; se passar da beira da tela (o gatilho
 *  perto dela, o celular, o zoom), e' preso dentro. Aberta, mede de novo a cada desenho: marcar uma opcao muda o texto do
 *  gatilho, e ele cresce ou cai de linha. A folha presa ao pe' da tela (position: fixed) fica como esta'. */
export function usePresoNaTela(aberto: boolean, raiz: RefObject<HTMLElement>, solta: RefObject<HTMLElement>) {
  useLayoutEffect(() => {
    if (!aberto) return;
    const prender = () => {
      const l = solta.current;
      const r = raiz.current?.getBoundingClientRect();
      if (!l || !r) return;
      l.style.left = l.style.right = "";
      if (getComputedStyle(l).position === "fixed") return;
      const esquerda = r.left + l.offsetLeft;      // offsetLeft: sem a escala da entrada
      const preso = dentroDosLimites(esquerda, l.offsetWidth, limitesDaLista(l));
      if (Math.abs(preso - esquerda) >= 1) { l.style.left = `${preso - r.left}px`; l.style.right = "auto"; }
    };
    prender();
    window.addEventListener("resize", prender);
    return () => window.removeEventListener("resize", prender);
  });
}

/** Abre, fecha no clique fora e no Esc (que devolve o foco ao gatilho). */
function useAbreFecha<G extends HTMLElement>() {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const gatilho = useRef<G>(null);
  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);
  const fechar = (devolver = true) => { setAberto(false); if (devolver) gatilho.current?.focus(); };
  const noEsc = (ev: KeyboardEvent) => {
    // o Esc fecha a lista e nao a Janela em volta (o "cancel" da <dialog> vem do keydown)
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); fechar(); }
  };
  // o foco que sai para outro controle (Tab) fecha sem puxar o foco de volta; o clique fora e' do mousedown. O clique
  // no nome de uma opcao leva o foco para a area em volta que aceita foco (o <main> da moldura): isso nao e' sair
  const noFoco = (ev: FocusEvent) => {
    const para = ev.relatedTarget as Node | null;
    if (aberto && para && !raiz.current?.contains(para) && !para.contains(raiz.current)) setAberto(false);
  };
  return { aberto, setAberto, raiz, gatilho, fechar, noEsc, noFoco };
}

// ------------------------------------------------------------------------------------------------------------ seletor

/** `grupo`: o titulo do bloco (.k-lista-solta__titulo) que a opcao abre quando muda do anterior ("Consórcios");
 *  `procura`: o que mais a busca acha alem do texto (o CNPJ so' com os digitos). */
export type OpcaoSeletor = {
  valor: string; texto: string; apoio?: ReactNode; contagem?: number; desligado?: boolean; grupo?: string; procura?: string;
};

/** O seletor (.k-seletor): o gatilho ("Farol: todos") e a lista solta que abre embaixo. Um valor (`valor` string,
 *  role="listbox": setas, Home/End, Enter escolhe e fecha) ou varios (`multiplo`, `valor` lista: caixas de marcar e o
 *  pe' "Marcar todas · Limpar"). `busca` poe a procura no alto da lista (lista longa). `prefixo` e' o rotulo do gatilho
 *  ("Farol:"); sem valor, a `espera`. `bloco`: largura toda. `invalido` + a .k-campo__mensagem de quem usa. */
export function Seletor({
  rotulo, prefixo, opcoes, valor, aoMudar, multiplo, espera = "Escolha", busca, bloco, esquerda, largo, invalido, desligado, icone, id,
}: {
  rotulo: string; prefixo?: string; opcoes: OpcaoSeletor[]; valor: string | string[]; aoMudar: (valor: string | string[]) => void;
  multiplo?: boolean; espera?: string; busca?: boolean; bloco?: boolean; esquerda?: boolean; largo?: boolean; invalido?: boolean;
  desligado?: boolean; icone?: NomeIconeKit; id?: string;
}) {
  const proprio = useId();
  const base = id ?? proprio;
  const { aberto, setAberto, raiz, gatilho, fechar, noEsc, noFoco } = useAbreFecha<HTMLButtonElement>();
  const [filtro, setFiltro] = useState("");
  const lista = useRef<HTMLDivElement>(null);
  const escolhidos = Array.isArray(valor) ? valor : valor ? [valor] : [];
  const digitos = filtro.replace(/\D/g, "");
  const visiveis = filtro ? opcoes.filter(o => o.texto.toLowerCase().includes(filtro.toLowerCase())
    || (!!digitos && !!o.procura && o.procura.includes(digitos))) : opcoes;
  const textoDoValor = multiplo
    ? escolhidos.length === 0 ? null : escolhidos.length === 1 ? opcoes.find(o => o.valor === escolhidos[0])?.texto : `${escolhidos.length} escolhidas`
    : opcoes.find(o => o.valor === escolhidos[0])?.texto;

  const opcoesDom = () => Array.from(lista.current?.querySelectorAll<HTMLElement>('[role="option"], .k-marcar__caixa') ?? []);
  useLayoutEffect(() => {
    if (!aberto) return;
    const l = opcoesDom();
    (l.find(el => el.getAttribute("aria-selected") === "true") ?? (busca ? lista.current?.querySelector<HTMLElement>(".k-procura__campo") : null) ?? l[0])?.focus();
  }, [aberto]);   // o foco entra na lista so' ao abrir

  usePresoNaTela(aberto, raiz, lista);

  const escolher = (v: string) => {
    if (multiplo) aoMudar(escolhidos.includes(v) ? escolhidos.filter(x => x !== v) : [...escolhidos, v]);
    else { aoMudar(v); fechar(); }
  };
  const noGatilho = (ev: KeyboardEvent<HTMLButtonElement>) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); setAberto(true); }
  };
  const naLista = (ev: KeyboardEvent<HTMLDivElement>) => {
    noEsc(ev);
    if (multiplo || ev.defaultPrevented) return;
    const l = opcoesDom();
    const i = l.indexOf(document.activeElement as HTMLElement);
    const alvo = ev.key === "ArrowDown" ? Math.min(i + 1, l.length - 1) : ev.key === "ArrowUp" ? Math.max(i - 1, 0)
      : ev.key === "Home" ? 0 : ev.key === "End" ? l.length - 1 : -1;
    if (alvo >= 0) { ev.preventDefault(); l[alvo]?.focus(); }
  };
  return (
    <div className={cx("k-seletor", bloco && "k-seletor--bloco")} ref={raiz} onBlur={noFoco}>
      <button ref={gatilho} type="button" className="k-seletor__gatilho" id={`${base}-g`} disabled={desligado}
        aria-haspopup={multiplo ? "true" : "listbox"} aria-expanded={aberto} aria-controls={`${base}-l`}
        aria-label={prefixo ? undefined : rotulo} aria-invalid={invalido || undefined}
        onClick={() => (aberto ? fechar() : setAberto(true))} onKeyDown={noGatilho}>
        {icone && <IconeKit nome={icone} className="k-seletor__icone" />}
        {prefixo && <span className="k-seletor__rotulo">{prefixo}</span>}
        {textoDoValor ? <span className="k-seletor__valor">{textoDoValor}</span> : <span className="k-seletor__espera">{espera}</span>}
        {multiplo && escolhidos.length > 1 && <span className="k-contador k-contador--ativo">{escolhidos.length}</span>}
        <IconeKit nome="baixo" className="k-seletor__seta" />
      </button>
      <div ref={lista} className={cx("k-lista-solta", esquerda && "k-lista-solta--esquerda", largo && "k-lista-solta--largo")} id={`${base}-l`}
        role={multiplo ? "group" : "listbox"} aria-label={rotulo} hidden={!aberto} onKeyDown={naLista}>
        {busca && <div className="k-seletor__busca"><Procura valor={filtro} aoMudar={setFiltro} rotulo={`Buscar em ${rotulo.toLowerCase()}`} menu /></div>}
        {visiveis.length === 0 && <p className="k-lista-solta__vazio">Nada com essa busca.</p>}
        {visiveis.map((o, i) => [o.grupo && o.grupo !== visiveis[i - 1]?.grupo
          && <p key={`g-${o.grupo}`} className="k-lista-solta__titulo" aria-hidden="true">{o.grupo}</p>, multiplo ? (
          <label key={o.valor} className="k-lista-solta__item">
            <input className="k-marcar__caixa" type="checkbox" checked={escolhidos.includes(o.valor)} disabled={o.desligado} onChange={() => escolher(o.valor)} />
            <span className="k-lista-solta__texto">{o.texto}{o.apoio && <span className="k-lista-solta__apoio">{o.apoio}</span>}</span>
            {o.contagem !== undefined && <span className="k-contador">{o.contagem}</span>}
          </label>
        ) : (
          <div key={o.valor} className="k-lista-solta__item" role="option" tabIndex={-1} aria-selected={escolhidos.includes(o.valor)}
            aria-disabled={o.desligado || undefined}
            onClick={() => { if (!o.desligado) escolher(o.valor); }}
            onKeyDown={ev => { if ((ev.key === "Enter" || ev.key === " ") && !o.desligado) { ev.preventDefault(); escolher(o.valor); } }}>
            <span className="k-lista-solta__texto">{o.texto}{o.apoio && <span className="k-lista-solta__apoio">{o.apoio}</span>}</span>
            {o.contagem !== undefined && <span className="k-contador">{o.contagem}</span>}
            <IconeKit nome="feito" className="k-lista-solta__visto" />
          </div>
        )])}
        {multiplo && (
          <div className="k-seletor__pe">
            <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno"
              onClick={() => aoMudar(opcoes.filter(o => !o.desligado).map(o => o.valor))}>Marcar todas</button>
            <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" disabled={!escolhidos.length} onClick={() => { aoMudar([]); opcoesDom()[0]?.focus(); }}>Limpar</button>
          </div>
        )}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------------------------------------------- dica

export type PosicaoDica = "baixo" | "direita" | "esquerda";

/** A dica do kit (.k-dica): o texto curto que completa o gatilho, com o mouse ou o foco; Esc esconde ate' o mouse sair
 *  ou o foco ir embora. O gatilho (o filho) ganha .k-dica__gatilho e aria-describedby; o texto e' role="tooltip". Sem
 *  botao nem link dentro do texto (isso e' balao). Sem `texto`, so' o gatilho, no mesmo lugar: a dica que vai e vem nao monta de
 *  novo o botao. */
export function Dica({ texto, posicao, alinhar, className, children }: {
  texto?: ReactNode; posicao?: PosicaoDica; alinhar?: "inicio" | "fim"; className?: string;
  children: ReactElement<{ className?: string; "aria-describedby"?: string }>;
}) {
  const id = useId();
  const [escondida, setEscondida] = useState(false);
  const gatilho = cloneElement(children, {
    className: cx(children.props.className, "k-dica__gatilho"),
    "aria-describedby": cx(children.props["aria-describedby"], !!texto && `${id}-dica`) || undefined,
  });
  return (
    <span className={cx("k-dica", posicao && `k-dica--${posicao}`, alinhar && `k-dica--${alinhar}`, className)}
      data-estado={escondida ? "escondido" : undefined}
      // o Esc que esconde a dica nao fecha tambem a Janela em volta (o "cancel" da <dialog> vem do keydown)
      onKeyDown={ev => { if (ev.key === "Escape" && !escondida) { ev.preventDefault(); setEscondida(true); } }}
      onMouseLeave={() => setEscondida(false)}
      onBlur={ev => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setEscondida(false); }}>
      {gatilho}
      {texto && <span className="k-dica__texto" role="tooltip" id={`${id}-dica`}>{texto}</span>}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------------------- segmentos

export type Segmento<C extends string = string> = {
  chave: C; rotulo: ReactNode; contagem?: number; desligado?: boolean;
  /** Por que a opcao esta' desligada ("Sem dados de 2025"): a opcao fica com aria-disabled, focavel, e o motivo numa
   *  <Dica> que abre com o mouse e com o foco do teclado. */
  motivo?: ReactNode;
};

/** Os segmentos (.k-segmentos): duas a quatro vistas do mesmo dado ("Gráfico | Tabela"), botoes com aria-pressed. Nao
 *  muda de pagina (isso e' <Abas>). `alto`: 44 px, ao lado de campo e botao de 44; `quebra`: quebra em linhas. A opcao
 *  desligada com `motivo` continua no Tab (aria-disabled, o clique nao escolhe) e explica o porque numa dica. */
export function Segmentos<C extends string>({ rotulo, opcoes, atual, aoEscolher, alto, quebra }: {
  rotulo: string; opcoes: Segmento<C>[]; atual: C; aoEscolher: (c: C) => void; alto?: boolean; quebra?: boolean;
}) {
  // o fundo branco da opcao escolhida desliza da antiga para a nova (#1009)
  const fileira = useRef<HTMLDivElement>(null);
  useMarcaDeslizante(fileira, atual);
  return (
    <div ref={fileira} className={cx("k-segmentos", alto && "k-segmentos--alto", quebra && "k-segmentos--quebra")} role="group" aria-label={rotulo}>
      {opcoes.map(o => {
        const comMotivo = !!o.desligado && o.motivo !== undefined;
        const botao = (
          <button key={o.chave} type="button" className="k-segmentos__opcao" aria-pressed={o.chave === atual}
            disabled={o.desligado && !comMotivo} aria-disabled={comMotivo || undefined}
            onClick={() => { if (!o.desligado) aoEscolher(o.chave); }}>
            {o.rotulo}{o.contagem !== undefined && <span className={cx("k-contador", o.chave === atual && "k-contador--ativo")}>{o.contagem}</span>}
          </button>
        );
        return comMotivo ? <Dica key={o.chave} texto={o.motivo}>{botao}</Dica> : botao;
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------ filtros

export type GrupoFiltro = {
  titulo: string; opcoes: { valor: string; texto: ReactNode; contagem?: number; desligado?: boolean }[];
  marcados: string[]; aoMudar: (marcados: string[]) => void;
};

/** O botao Filtrar e o painel (.k-filtros): grupos de caixas de marcar com a contagem, o pe' "Limpar filtros" e quantos
 *  filtros estao ligados no botao. O painel e' um dialogo nao modal: Esc e o clique fora fecham e o foco volta ao botao;
 *  abaixo de 640 px vira folha presa ao pe' da tela, com titulo e ✕. `extra`: o que mais vai no painel (chips, seletor). */
export function Filtros({ grupos, aoLimpar, esquerda, rotulo = "Filtros", extra }: {
  grupos: GrupoFiltro[]; aoLimpar: () => void; esquerda?: boolean; rotulo?: string; extra?: ReactNode;
}) {
  const id = useId();
  const { aberto, setAberto, raiz, gatilho, fechar, noEsc, noFoco } = useAbreFecha<HTMLButtonElement>();
  const painel = useRef<HTMLDivElement>(null);
  usePresoNaTela(aberto, raiz, painel);
  const ligados = grupos.reduce((n, g) => n + g.marcados.length, 0);
  // a primeira caixa (o ✕ do topo so' aparece no celular), ou o primeiro botao do pe'; tambem depois de limpar, que
  // desliga o botao em uso
  const focarPrimeiro = () => (painel.current?.querySelector<HTMLElement>("input:not([disabled])")
    ?? painel.current?.querySelector<HTMLElement>(".k-filtros__pe button:not([disabled])"))?.focus();
  useLayoutEffect(() => { if (aberto) focarPrimeiro(); }, [aberto]);
  return (
    <div className="k-filtros" ref={raiz} onBlur={noFoco}>
      <button ref={gatilho} type="button" className="k-botao k-botao--contorno" aria-haspopup="dialog" aria-expanded={aberto}
        aria-controls={`${id}-p`} onClick={() => (aberto ? fechar() : setAberto(true))}>
        <IconeKit nome="filtro" />Filtrar
        {ligados > 0 && <> <span className="k-contador k-contador--ativo"><span aria-hidden="true">{ligados}</span><span className="k-so-leitor">{ligados === 1 ? "1 filtro ligado" : `${ligados} filtros ligados`}</span></span></>}
      </button>
      <div ref={painel} className={cx("k-filtros__painel", esquerda && "k-filtros__painel--esquerda")} id={`${id}-p`} role="dialog"
        aria-label={rotulo} hidden={!aberto} onKeyDown={noEsc}>
        <div className="k-filtros__topo">
          <h2 className="k-titulo-cartao">{rotulo}</h2>
          <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" aria-label="Fechar os filtros" onClick={() => fechar()}>
            <IconeKit nome="x" />
          </button>
        </div>
        {grupos.map(g => (
          <fieldset key={g.titulo} className="k-filtros__grupo">
            <legend className="k-filtros__titulo">{g.titulo}</legend>
            {g.opcoes.map(o => (
              <label key={o.valor} className="k-filtros__opcao">
                <input className="k-marcar__caixa" type="checkbox" checked={g.marcados.includes(o.valor)} disabled={o.desligado}
                  onChange={ev => g.aoMudar(ev.target.checked ? [...g.marcados, o.valor] : g.marcados.filter(v => v !== o.valor))} />
                <span className="k-filtros__texto">{o.texto}</span>
                {o.contagem !== undefined && <span className="k-contador">{o.contagem}</span>}
              </label>
            ))}
          </fieldset>
        ))}
        {extra}
        <div className="k-filtros__pe">
          <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" disabled={!ligados} onClick={() => { aoLimpar(); focarPrimeiro(); }}>Limpar filtros</button>
          <span className="k-texto-fraco">{ligados === 1 ? "1 ligado" : `${ligados} ligados`}</span>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------- soltar

const arquivosDe = (ev: DragEvent) => Array.from(ev.dataTransfer?.files ?? []);
const temArquivo = (ev: { dataTransfer: DataTransfer | null }) => Array.from(ev.dataTransfer?.types ?? []).includes("Files");

/** A area de soltar (.k-soltar): arrastar ou clicar para escolher. E' um <label> com o input de arquivo para o leitor
 *  de tela (nome pelo `rotulo`); ao arrastar por cima troca o pedido por "Solte para anexar". `compacta` (~120 px, lado a
 *  lado) ou `linha` (faixa baixa dentro de uma janela). `erro` marca a area; `desligado`, enquanto envia. */
export function Soltar({
  aoEscolher, rotulo, titulo, texto = "Arraste o arquivo ou clique para escolher", solte = "Solte para anexar", tipos, acao,
  aceitar = "application/pdf", multiplo, variante, erro, desligado, icone = "nuvem", id,
}: {
  aoEscolher: (arquivos: File[]) => void; rotulo: string; titulo?: ReactNode; texto?: ReactNode; solte?: ReactNode; tipos?: ReactNode;
  acao?: ReactNode; aceitar?: string; multiplo?: boolean; variante?: "compacta" | "linha"; erro?: boolean; desligado?: boolean;
  icone?: NomeIconeKit; id?: string;
}) {
  const [arrastando, setArrastando] = useState(false);
  const estado = cx(arrastando && "arrastando", erro && "erro") || undefined;
  return (
    <label className={cx("k-soltar", variante && `k-soltar--${variante}`)} data-estado={estado} aria-disabled={desligado || undefined}
      onDragEnter={ev => { if (desligado) return; ev.preventDefault(); setArrastando(true); }}
      onDragOver={ev => { if (desligado) return; ev.preventDefault(); setArrastando(true); }}
      onDragLeave={ev => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setArrastando(false); }}
      onDrop={ev => { ev.preventDefault(); setArrastando(false); if (!desligado) { const a = arquivosDe(ev); if (a.length) aoEscolher(multiplo ? a : a.slice(0, 1)); } }}>
      <input className="k-so-leitor" type="file" id={id} accept={aceitar} multiple={multiplo} disabled={desligado} aria-label={rotulo}
        onChange={ev => { const a = Array.from(ev.currentTarget.files ?? []); ev.currentTarget.value = ""; if (a.length) aoEscolher(a); }} />
      <span className="k-soltar__icone"><IconeKit nome={icone} /></span>
      {variante === "linha" ? (
        <span className="k-soltar__miolo">
          <span className="k-soltar__pede"><span className="k-soltar__texto">{texto}</span></span>
          <span className="k-soltar__solte k-soltar__texto">{solte}</span>
        </span>
      ) : (
        <>
          {/* como no catalogo: com titulo, o pedido tem titulo e texto; sem, e' um span so' (__pede __texto) */}
          {titulo
            ? <span className="k-soltar__pede"><span className="k-soltar__titulo">{titulo}</span><span className="k-soltar__texto">{texto}</span></span>
            : <span className="k-soltar__pede k-soltar__texto">{texto}</span>}
          <span className={cx("k-soltar__solte", titulo ? "k-soltar__titulo" : "k-soltar__texto")}>{solte}</span>
          {tipos && <span className="k-soltar__tipos">{tipos}</span>}
        </>
      )}
      {acao && <span className="k-soltar__acao">{acao}</span>}
    </label>
  );
}

/** O veu da pagina inteira (.k-soltar--pagina): aparece quando arquivos sao arrastados sobre a pagina e entrega o que foi
 *  solto em qualquer lugar dela, menos o que outra area de soltar ja' recebeu. Decorativo para o leitor de tela (o caminho de teclado e' o botao Anexar da pagina).
 *  `ativo={false}` desliga (outra janela aberta, sem permissao). */
export function VeuSoltar({ aoSoltar, titulo = "Solte os PDFs para anexar", texto, ativo = true }: {
  aoSoltar: (arquivos: File[]) => void; titulo?: ReactNode; texto?: ReactNode; ativo?: boolean;
}) {
  const [arrastando, setArrastando] = useState(false);
  const aoSoltarRef = useRef(aoSoltar);
  aoSoltarRef.current = aoSoltar;
  useEffect(() => {
    if (!ativo) return;
    let dentro = 0;      // dragenter/dragleave chegam de cada filho: conta para saber quando saiu da janela
    const entra = (ev: globalThis.DragEvent) => { if (!temArquivo(ev)) return; ev.preventDefault(); dentro += 1; setArrastando(true); };
    const sobre = (ev: globalThis.DragEvent) => { if (temArquivo(ev)) ev.preventDefault(); };
    const sai = () => { dentro = Math.max(0, dentro - 1); if (!dentro) setArrastando(false); };
    const solta = (ev: globalThis.DragEvent) => {
      if (!temArquivo(ev)) return;
      const recebido = ev.defaultPrevented;      // uma area de soltar da pagina ou da janela aberta ja' ficou com ele
      ev.preventDefault();
      dentro = 0;
      setArrastando(false);
      if (recebido) return;
      const a = Array.from(ev.dataTransfer?.files ?? []);
      if (a.length) aoSoltarRef.current(a);
    };
    window.addEventListener("dragenter", entra);
    window.addEventListener("dragover", sobre);
    window.addEventListener("dragleave", sai);
    window.addEventListener("drop", solta);
    return () => {
      window.removeEventListener("dragenter", entra);
      window.removeEventListener("dragover", sobre);
      window.removeEventListener("dragleave", sai);
      window.removeEventListener("drop", solta);
    };
  }, [ativo]);
  return (
    <div className="k-soltar k-soltar--pagina" data-estado={arrastando ? "arrastando" : undefined} aria-hidden="true">
      <span className="k-soltar__moldura">
        <span className="k-soltar__icone"><IconeKit nome="nuvem" /></span>
        <span className="k-soltar__titulo">{titulo}</span>
        {texto && <span className="k-soltar__texto">{texto}</span>}
      </span>
    </div>
  );
}
