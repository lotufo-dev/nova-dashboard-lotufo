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
