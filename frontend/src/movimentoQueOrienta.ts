import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { haRascunho } from "./rascunho";

// O movimento que orienta (#1009): o destaque da aba que desliza, o numero que conta ate' o novo valor, a direcao do
// passo, a janela que nasce de quem a abriu e o cartao que vira a pagina seguinte. Tudo aqui e' da peca de base; a tela
// so' usa a peca. Com movimento reduzido (ou sem matchMedia, como no jsdom dos testes) nada se move: troca na hora.

/** Pode mexer: o navegador tem matchMedia e requestAnimationFrame e a pessoa nao pediu menos movimento. */
export function podeAnimar(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && typeof window.requestAnimationFrame === "function"
    && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** A duracao com nome do kit, em ms, para o movimento que so' o script faz (o numero que conta). */
export function duracaoDoKit(nome = "--duracao-media", padrao = 200): number {
  if (typeof getComputedStyle !== "function") return padrao;
  const v = getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
  const n = v.endsWith("ms") ? parseFloat(v) : v.endsWith("s") ? parseFloat(v) * 1000 : NaN;
  return Number.isFinite(n) && n > 0 ? n : padrao;
}

// ---------------------------------------------------------------------------------------------- destaque que desliza

const SELETOR_ESCOLHIDO = '[aria-selected="true"], [aria-current="page"], [aria-pressed="true"]';

/** O destaque da escolha (aba, segmento) que desliza da antiga para a nova, posicao e largura juntas. A fileira ganha
 *  `data-marca` e as variaveis --k-marca-x (px), --k-marca-w (px) e --k-marca-escala (largura / 100, para o fio que
 *  escala em vez de mudar de largura); o CSS desenha a marca. Na primeira medida ela aparece parada
 *  (`data-marca="parada"`) e so' depois passa a deslizar ("pronta"): abrir a pagina nao anima. Medida a cada troca da
 *  escolha (`atual`) e quando a fileira ou a escolhida mudam de tamanho; a transicao do CSS parte de onde a marca esta',
 *  entao dois cliques seguidos em abas diferentes terminam na ultima. Sem escolhida, a marca some (sem `data-marca`) e
 *  a escolha volta ao destaque proprio dela. */
export function useMarcaDeslizante(ref: RefObject<HTMLElement | null>, atual: unknown) {
  const pronta = useRef(false);
  useLayoutEffect(() => {
    const lista = ref.current;
    if (!lista) return;
    let quadro = 0;
    const medir = () => {
      const alvo = lista.querySelector<HTMLElement>(SELETOR_ESCOLHIDO);
      if (!alvo) { lista.removeAttribute("data-marca"); return; }
      const l = lista.getBoundingClientRect();
      const a = alvo.getBoundingClientRect();
      lista.style.setProperty("--k-marca-x", `${a.left - l.left + lista.scrollLeft}px`);
      lista.style.setProperty("--k-marca-w", `${a.width}px`);
      lista.style.setProperty("--k-marca-escala", String(a.width / 100));
      if (!pronta.current) {
        lista.setAttribute("data-marca", "parada");
        if (podeAnimar() && !quadro) {
          quadro = requestAnimationFrame(() => { pronta.current = true; lista.setAttribute("data-marca", "pronta"); });
        }
      }
    };
    medir();
    if (typeof ResizeObserver === "undefined") return () => { if (quadro) cancelAnimationFrame(quadro); };
    // a fileira e cada filho dela: a aba antes da escolhida que muda de largura (a contagem que chega depois, o
    // numero que conta) empurra a escolhida sem mudar o tamanho dela
    const observador = new ResizeObserver(() => { medir(); });
    observador.observe(lista);
    for (const filho of Array.from(lista.children)) observador.observe(filho);
    return () => { observador.disconnect(); if (quadro) cancelAnimationFrame(quadro); };
  }, [ref, atual]);
}

// ------------------------------------------------------------------------------------------------ numero que conta

/** O ultimo valor mostrado por chave, para o numero que some durante a leitura (troca de ano) contar a partir dele. */
const lembrados = new Map<string, { valor: number; quando: number }>();
/** Ate' quanto tempo depois de sumir o numero conta a partir do valor antigo: mais que isso e' outra visita a' tela. */
const LEMBRA_MS = 8000;

/** O numero que conta ate' o novo valor (inteiro: centavos, quantidade). Nao conta na primeira carga, so' quando o
 *  valor muda com a peca na tela, ou volta dentro de poucos segundos com a mesma `chave` (a peca que sai da tela
 *  enquanto o ano novo carrega). Interrompivel: um valor novo no meio da contagem parte do que esta' na tela. */
export function useNumeroQueConta(valor: number | null, chave?: string): number | null {
  const lembrado = () => {
    const l = chave ? lembrados.get(chave) : undefined;
    return l && Date.now() - l.quando < LEMBRA_MS ? l.valor : null;
  };
  const [mostrado, setMostrado] = useState<number | null>(() => (podeAnimar() && valor !== null ? lembrado() ?? valor : valor));
  const naTela = useRef(mostrado);
  useLayoutEffect(() => { naTela.current = mostrado; });
  useLayoutEffect(() => {
    if (chave && valor !== null) lembrados.set(chave, { valor, quando: Date.now() });
    const de = naTela.current;
    if (valor === null || de === null || de === valor || !podeAnimar()) { setMostrado(valor); return; }
    const duracao = duracaoDoKit("--duracao-contar", 900);
    const inicio = performance.now();
    let quadro = 0;
    const passo = (agora: number) => {
      // o primeiro quadro pode vir com a hora de antes do inicio (o rAF passa a hora do comeco do quadro): sem o piso,
      // a curva daria negativo e o numero recuaria antes de contar
      const t = Math.min(1, Math.max(0, (agora - inicio) / duracao));
      const suave = 1 - Math.pow(1 - t, 3);      // sai rapido e assenta: a curva de entrada
      setMostrado(t >= 1 ? valor : Math.round(de + (valor - de) * suave));
      if (t < 1) quadro = requestAnimationFrame(passo);
    };
    quadro = requestAnimationFrame(passo);
    return () => cancelAnimationFrame(quadro);
  }, [valor, chave]);
  useLayoutEffect(() => () => {
    if (chave && naTela.current !== null) lembrados.set(chave, { valor: naTela.current, quando: Date.now() });
  }, [chave]);
  return mostrado;
}

/** So' para os testes: esquece os numeros lembrados. */
export function esquecerNumeros() { lembrados.clear(); }

// ------------------------------------------------------------------------------------------------- direcao do passo

export type Direcao = "avanca" | "volta";

/** Para que lado foi a ultima troca de posicao: avanca (entra pela direita) ou volta (entra pela esquerda). Sem troca
 *  ainda (a pagina abrindo), nada: o conteudo aparece parado. */
export function useDirecao(posicao: number): Direcao | undefined {
  // a posicao anterior guardada no estado (o padrao do React para "o valor de antes"), acertada durante o desenho
  const [visto, setVisto] = useState<{ posicao: number; direcao?: Direcao }>({ posicao });
  if (posicao !== visto.posicao) {
    const direcao: Direcao = posicao > visto.posicao ? "avanca" : "volta";
    setVisto({ posicao, direcao });
    return direcao;
  }
  return visto.direcao;
}

// ------------------------------------------------------------------------------------------------------ continuidade

type ComTransicao = Document & { startViewTransition?: (atualizar: () => void) => { finished: Promise<void> } };

/** A linha que vira a pagina seguinte (match cut): o navegador fotografa a linha clicada e a faz crescer ate' o conteudo
 *  da pagina nova, pela API de transicao de vista. Sem a API (ou com movimento reduzido), so' navega. A linha e o
 *  conteudo novo levam o mesmo nome de transicao, um de cada vez: a linha na foto de antes, o conteudo
 *  ([data-continuidade] .k-conteudo, kit.css) na de depois. */
export function navegarComContinuidade(origem: HTMLElement, navegar: () => void) {
  const doc = document as ComTransicao;
  // com rascunho, a saida pergunta antes (window.confirm): sem transicao, para a pergunta nao vir com a tela congelada
  if (typeof doc.startViewTransition !== "function" || !podeAnimar() || haRascunho()) { navegar(); return; }
  const linha = origem.closest<HTMLElement>("tr, li, .k-cartao") ?? origem;
  const raiz = document.documentElement;
  linha.style.setProperty("view-transition-name", "k-continuidade");
  const transicao = doc.startViewTransition(() => {
    linha.style.removeProperty("view-transition-name");
    raiz.setAttribute("data-continuidade", "");
    flushSync(navegar);
  });
  transicao.finished.catch(() => {}).finally(() => raiz.removeAttribute("data-continuidade"));
}

// --------------------------------------------------------------------------------------------- o que sai (fantasma)

/** O elemento que o React acabou de tirar da pagina volta como fantasma, so' para sair andando (#1004): sem ids (nao
 *  duplica o do conteudo novo), inerte e escondido do leitor de tela. Sai de vez no fim da animacao (ou, se ela nao
 *  vier, pouco depois da duracao). O React nao toca mais nesse no': ele ja' o deu por removido. */
function soltarFantasma(el: HTMLElement, lugar: () => void, duracao: number, aoTirar?: () => () => void) {
  el.removeAttribute("id");
  for (const c of el.querySelectorAll("[id]")) c.removeAttribute("id");
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("inert", "");
  // o botao de enviar do passo velho nao pode virar dono do formulario do novo (atributo form) nem mandar nada
  for (const c of el.querySelectorAll<HTMLElement>("button, input, select, textarea")) {
    c.removeAttribute("form");
    c.removeAttribute("name");
    c.setAttribute("disabled", "");
  }
  lugar();
  let foi = false;
  const tirar = () => {
    if (foi) return;
    foi = true;
    const depois = aoTirar?.();
    el.remove();
    depois?.();
  };
  el.addEventListener("animationend", ev => { if (ev.target === el) tirar(); });
  window.setTimeout(tirar, duracao + 150);
}

/** O corpo do passo que sai (#1004, video 2 "Step transition"): quando o passo troca, o corpo velho sai para o lado de
 *  onde se veio enquanto o novo entra pelo outro, os dois por cima um do outro. `atual` e' o corpo na tela; `palco`, uma
 *  caixa vazia por cima dele (o React nunca poe filho nela), onde o velho sai. Abrindo a pagina, ou com menos movimento,
 *  nada sai: troca na hora. */
export function useSaidaDoPasso(atual: RefObject<HTMLElement | null>, palco: RefObject<HTMLElement | null>, chave: unknown,
  direcao: Direcao | undefined) {
  const visto = useRef<{ chave: unknown; el: HTMLElement | null }>({ chave, el: null });
  useLayoutEffect(() => {
    const antes = visto.current;
    visto.current = { chave, el: atual.current };
    const velho = antes.el;
    if (antes.chave === chave || !velho || velho.isConnected || !direcao || !palco.current || !podeAnimar()) return;
    const caixa = palco.current;
    velho.setAttribute("data-saindo", direcao);
    soltarFantasma(velho, () => caixa.appendChild(velho), duracaoDoKit());
  }, [chave, direcao, atual, palco]);
}

// ------------------------------------------------------------------------------------- a linha que sai e a que volta

/** As linhas que sairam ha' pouco (chave -> quando), para a que voltar pelo Desfazer entrar crescendo no mesmo lugar. */
const sairam = new Map<string, number>();
/** O Desfazer do servidor dura 60 s (`desfazer.JANELA`): uma linha que volta depois disso nao e' mais "a que voltou". */
const JANELA_DA_VOLTA = 60_000;
/** Mais de tres linhas sumindo de uma vez e' filtro, aba ou recarga, nao uma decisao: troca na hora (um filtro que tira
 *  ate' tres tambem anima; so' aparencia). */
const MAXIMO_QUE_SAI = 3;

/** So' para os testes: esquece as linhas que sairam. */
export function esquecerLinhas() { sairam.clear(); }

type LinhaVista = { el: HTMLElement; pai: HTMLElement; seguinte: string | null; topo: number };

/** A linha que sai encolhendo e a que volta crescendo (#1004, video 2 "Undo"): cada `tr[data-linha={chave}]` dentro do
 *  elemento do ref. A linha que some (ate' tres de uma vez) fica no lugar como fantasma, encolhe e some, e as de baixo
 *  sobem deslizando; a que reaparece dentro da janela do Desfazer entra crescendo no mesmo lugar, e as de baixo descem
 *  deslizando. Linha nova de verdade, filtro e pagina trocam na hora; com menos movimento, tudo troca na hora. */
export function useLinhasQueSaem<T extends HTMLElement>(): RefObject<T> {
  const raiz = useRef<T>(null);
  const antes = useRef<Map<string, LinhaVista> | null>(null);
  // quem tira a linha e' quase sempre um filho que redesenha sozinho (a lista recarregada): alem de conferir a cada
  // desenho de quem usa o hook, um MutationObserver confere a cada linha que entra ou sai. Ele roda antes da pintura
  // (microtarefa logo depois do commit do React): a linha nao chega a piscar.
  useLayoutEffect(() => {
    const r = raiz.current;
    if (!r || typeof MutationObserver === "undefined") return;
    const ehLinha = (n: Node) => n instanceof HTMLElement && n.matches("tr[data-linha], tbody, table") && !n.hasAttribute("data-saindo");
    const obs = new MutationObserver(ms => {
      if (ms.some(m => [...m.addedNodes, ...m.removedNodes].some(ehLinha))) conferirLinhas(r, antes);
    });
    obs.observe(r, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, []);
  useLayoutEffect(() => {
    const r = raiz.current;
    if (!r) { antes.current = null; return; }
    conferirLinhas(r, antes);
  });
  return raiz;
}

/** Compara as linhas de agora com as da ultima conferencia: a que saiu vira fantasma, a que voltou cresce. */
function conferirLinhas(r: HTMLElement, antes: { current: Map<string, LinhaVista> | null }) {
  const linhas = [...r.querySelectorAll<HTMLElement>("tr[data-linha]:not([data-saindo])")];
  const agora = new Map(linhas.map(l => [l.dataset.linha ?? "", l]));
  const anterior = antes.current;
  const medir = () => {
    const topo = r.getBoundingClientRect().top;
    const m = new Map<string, LinhaVista>();
    linhas.forEach((l, i) => m.set(l.dataset.linha ?? "", {
      el: l, pai: l.parentElement as HTMLElement, seguinte: linhas[i + 1]?.dataset.linha ?? null, topo: l.getBoundingClientRect().top - topo,
    }));
    return m;
  };
  if (anterior === null || !podeAnimar()) { antes.current = medir(); return; }
  const foram = [...anterior].filter(([k, v]) => !agora.has(k) && !v.el.isConnected);
  const vieram = linhas.filter(l => {
    const k = l.dataset.linha ?? "";
    const quando = sairam.get(k);
    return !anterior.has(k) && quando !== undefined && Date.now() - quando < JANELA_DA_VOLTA;
  });
  const duracao = duracaoDoKit();
  // as que ficaram e mudaram de altura (a que voltou empurrou): saem de onde estavam e deslizam ate' o lugar novo
  const deslizar = (de: Map<string, LinhaVista>) => {
    const topo = r.getBoundingClientRect().top;
    for (const l of r.querySelectorAll<HTMLElement>("tr[data-linha]:not([data-saindo]):not([data-volta])")) {
      const v = de.get(l.dataset.linha ?? "");
      const d = v ? v.topo - (l.getBoundingClientRect().top - topo) : 0;
      if (!v || Math.abs(d) < 1) continue;
      l.removeAttribute("data-desliza");
      l.style.transform = `translateY(${d}px)`;
      void l.offsetHeight;
      l.setAttribute("data-desliza", "");   // a transicao do transform (kit.css)
      l.style.transform = "";
      window.setTimeout(() => l.removeAttribute("data-desliza"), duracao + 50);
    }
  };
  if (foram.length > 0 && foram.length <= MAXIMO_QUE_SAI) {
    for (const [k, v] of foram) {
      if (!v.pai.isConnected) continue;   // a tabela inteira saiu (outra aba): nao e' a linha que sai
      sairam.set(k, Date.now());
      const depois = v.seguinte ? agora.get(v.seguinte) : undefined;
      v.el.setAttribute("data-saindo", "");
      // quando o fantasma vai embora, as de baixo sobem deslizando de onde estavam
      soltarFantasma(v.el, () => v.pai.insertBefore(v.el, depois?.parentElement === v.pai ? depois : null), duracao, () => {
        const de = medirDe(r);
        return () => deslizar(de);
      });
    }
  } else if (foram.length > 0) {
    for (const [k] of foram) sairam.delete(k);
  }
  for (const l of vieram) {
    sairam.delete(l.dataset.linha ?? "");
    l.setAttribute("data-volta", "");
    const fim = (ev: AnimationEvent) => {
      if (ev.target !== l) return;   // a animacao de um filho (selo, numero) nao encerra a da linha
      l.removeAttribute("data-volta");
      l.removeEventListener("animationend", fim);
    };
    l.addEventListener("animationend", fim);
    window.setTimeout(() => l.removeAttribute("data-volta"), duracao + 150);
  }
  if (vieram.length > 0) deslizar(anterior);
  antes.current = medir();
}

/** O topo de cada linha (relativo a' raiz), com o fantasma ainda no lugar. */
function medirDe(r: HTMLElement): Map<string, LinhaVista> {
  const topo = r.getBoundingClientRect().top;
  const m = new Map<string, LinhaVista>();
  for (const l of r.querySelectorAll<HTMLElement>("tr[data-linha]:not([data-saindo])")) {
    m.set(l.dataset.linha ?? "", { el: l, pai: l.parentElement as HTMLElement, seguinte: null, topo: l.getBoundingClientRect().top - topo });
  }
  return m;
}
