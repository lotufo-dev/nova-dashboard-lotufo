import { useCallback, useEffect, useRef, useState, type PointerEvent as PointerEventReact, type RefObject } from "react";

// A AREA SEGURA do submenu e do cartao de previa abertos pela passagem do mouse (#1011, bloco 8 dos videos de UI/UX).
// O problema: o ponteiro sai do item rumo ao painel em diagonal, cruza o item vizinho e o painel troca ou fecha.
// A solucao escolhida (entre atraso fixo de 500 ms, que deixa o menu lento, e o triangulo seguro, que falha com o
// painel abaixo ou ao lado e deixa o item morto se o ponteiro para) e' o POLIGONO DE CINCO PONTOS: o envoltorio entre a
// posicao anterior do ponteiro e os quatro cantos do painel, redesenhado a cada movimento.
// - Movimento que cai dentro do poligono vai rumo ao painel: o item embaixo do ponteiro NAO e' ativado ainda.
// - Movimento que cai fora (a direcao mudou): ativa na hora o item embaixo do ponteiro (ou fecha, se nao houver item).
// - Ponteiro parado dentro por ESPERA_MS: ativa o item que esta' embaixo dele (nada fica morto).
// So' vale para mouse. Teclado e toque abrem e fecham pelos caminhos de sempre (clique, Enter, Esc), fora deste gancho.
// Uso: o mesmo gancho serve ao menu com submenu (alvo = o item sob o ponteiro) e ao cartao de previa (alvo = o nome da
// obra, do contrato ou da medicao; null = fechar o cartao).

export type Ponto = { x: number; y: number };
export type Retangulo = { left: number; top: number; right: number; bottom: number };

/** O tempo parado dentro da area que ativa o item embaixo do ponteiro (o numero do video). */
export const ESPERA_MS = 50;

function cruz(o: Ponto, a: Ponto, b: Ponto): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** O envoltorio convexo da posicao anterior do ponteiro com os quatro cantos do painel (ate' cinco pontos, em ordem
 *  anti-horaria na tela). Com o ponteiro dentro do painel, o envoltorio e' o proprio painel. */
export function poligonoSeguro(origem: Ponto, painel: Retangulo): Ponto[] {
  const pontos: Ponto[] = [
    origem,
    { x: painel.left, y: painel.top }, { x: painel.right, y: painel.top },
    { x: painel.right, y: painel.bottom }, { x: painel.left, y: painel.bottom },
  ].sort((a, b) => a.x - b.x || a.y - b.y);
  // cadeia monotona de Andrew
  const baixo: Ponto[] = [];
  for (const p of pontos) {
    while (baixo.length >= 2 && cruz(baixo[baixo.length - 2], baixo[baixo.length - 1], p) <= 0) baixo.pop();
    baixo.push(p);
  }
  const cima: Ponto[] = [];
  for (let i = pontos.length - 1; i >= 0; i--) {
    const p = pontos[i];
    while (cima.length >= 2 && cruz(cima[cima.length - 2], cima[cima.length - 1], p) <= 0) cima.pop();
    cima.push(p);
  }
  return baixo.slice(0, -1).concat(cima.slice(0, -1));
}

/** O ponto esta' dentro (ou na borda) do poligono convexo? */
export function dentroDoPoligono(p: Ponto, poligono: readonly Ponto[]): boolean {
  if (poligono.length < 3) return false;
  for (let i = 0; i < poligono.length; i++) {
    if (cruz(poligono[i], poligono[(i + 1) % poligono.length], p) < 0) return false;
  }
  return true;
}

/** O movimento de `anterior` para `atual` segue rumo ao painel? Dentro do painel conta como rumo a ele. */
export function rumoAoPainel(anterior: Ponto, atual: Ponto, painel: Retangulo): boolean {
  return dentroDoPoligono(atual, poligonoSeguro(anterior, painel));
}

type Temporizador = { agendar: (f: () => void, ms: number) => unknown; cancelar: (id: unknown) => void };
const RELOGIO: Temporizador = {
  agendar: (f, ms) => window.setTimeout(f, ms),
  cancelar: id => window.clearTimeout(id as number),
};

/** O controlador sem React: recebe cada movimento do mouse com o alvo embaixo do ponteiro e decide quando `ativar`.
 *  `painel()` devolve o retangulo do painel aberto, ou null quando nao ha' painel (ai' tudo ativa na hora). */
export function criarAreaSegura<T>(opcoes: {
  painel: () => Retangulo | null;
  ativar: (alvo: T | null) => void;
  esperaMs?: number;
  relogio?: Temporizador;
}) {
  const relogio = opcoes.relogio ?? RELOGIO;
  const espera = opcoes.esperaMs ?? ESPERA_MS;
  let anterior: Ponto | null = null;
  let pendente: unknown = null;
  let ativo: T | null = null;
  const cancelar = () => { if (pendente !== null) { relogio.cancelar(pendente); pendente = null; } };
  const ativar = (alvo: T | null) => { cancelar(); if (alvo !== ativo) { ativo = alvo; opcoes.ativar(alvo); } };
  return {
    /** Um movimento do mouse em `ponto`, com `alvo` embaixo do ponteiro (null: nenhum item, fora do gatilho). */
    mover(ponto: Ponto, alvo: T | null) {
      const painel = opcoes.painel();
      const de = anterior;
      anterior = ponto;
      if (!painel || !de || alvo === ativo || !rumoAoPainel(de, ponto, painel)) { ativar(alvo); return; }
      // rumo ao painel: o item cruzado no caminho espera; se o ponteiro parar, ele ganha
      cancelar();
      pendente = relogio.agendar(() => { pendente = null; ativar(alvo); }, espera);
    },
    /** O ponteiro entrou no proprio painel: o item aberto fica, e a espera pendente cai. */
    entrarNoPainel() { cancelar(); },
    /** Saiu de tudo (gatilho e painel): fecha. */
    sair() { anterior = null; ativar(null); },
    /** O item aberto mudou por outro caminho (teclado, clique). */
    definir(alvo: T | null) { cancelar(); ativo = alvo; },
    descartar() { cancelar(); },
  };
}

/** O gancho da area segura: `useAreaSegura(painel, ativar)`. Ligue `aoMover` no onPointerMove do gatilho (o menu ou o
 *  nome), `aoEntrarNoPainel` no onPointerEnter do painel e `aoSair` no onPointerLeave do conjunto. O alvo e' lido no
 *  atributo `data-area-segura` do elemento sob o ponteiro (ou de um ancestral dele); sem atributo, o alvo e' null.
 *  Ponteiro que nao e' mouse e' ignorado. `definir` avisa o gancho quando teclado ou clique trocam o item aberto. */
export function useAreaSegura(painel: RefObject<HTMLElement | null>, ativar: (alvo: string | null) => void) {
  const ativarRef = useRef(ativar);
  useEffect(() => { ativarRef.current = ativar; }, [ativar]);
  const [controle] = useState(() => criarAreaSegura<string>({
    painel: () => painel.current?.getBoundingClientRect() ?? null,
    ativar: alvo => ativarRef.current(alvo),
  }));
  useEffect(() => () => controle.descartar(), [controle]);

  const aoMover = useCallback((ev: PointerEventReact<HTMLElement>) => {
    if (ev.pointerType !== "mouse") return;
    const el = (ev.target as Element | null)?.closest?.("[data-area-segura]");
    controle.mover({ x: ev.clientX, y: ev.clientY }, el?.getAttribute("data-area-segura") ?? null);
  }, [controle]);
  const aoEntrarNoPainel = useCallback((ev: PointerEventReact<HTMLElement>) => {
    if (ev.pointerType === "mouse") controle.entrarNoPainel();
  }, [controle]);
  const aoSair = useCallback((ev: PointerEventReact<HTMLElement>) => {
    if (ev.pointerType === "mouse") controle.sair();
  }, [controle]);
  const definir = useCallback((alvo: string | null) => controle.definir(alvo), [controle]);
  return { aoMover, aoEntrarNoPainel, aoSair, definir };
}
