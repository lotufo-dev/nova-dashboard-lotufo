import { useEffect, useRef } from "react";

/** A resposta que nasce fora da vista de quem clicou (a recusa no fim do corpo de uma janela, com o botao no rodape'; a
 *  ficha do arquivo embaixo de uma lista comprida) vem para a vista; a que ja' aparece nao se mexe. `quando`: o que a faz
 *  nascer; `achar`: ela, depois de desenhada. */
export function useNaVista(quando: unknown, achar: () => Element | null | undefined): void {
  const onde = useRef(achar);
  useEffect(() => { onde.current = achar; });
  useEffect(() => { if (quando) onde.current()?.scrollIntoView?.({ block: "nearest" }); }, [quando]);
}

/** A frase ainda se le em alguma recusa da tela (na pagina, numa janela ou na mensagem flutuante)? */
export function recusaNaTela(frase: string): boolean {
  const limpa = (t: string) => t.replace(/\s+/g, " ").trim();
  const procurada = limpa(frase).replace(/\.$/, "");
  return [...document.querySelectorAll("[role=alert]")].some(x => limpa(x.textContent ?? "").includes(procurada));
}

/** A recusa mais recente dentro de `corpo` (a de baixo, junto do rodape'). */
export const recusaEm = (corpo: Element | null) => (corpo ? [...corpo.querySelectorAll("[role=alert]")].at(-1) : null);
