import { useLayoutEffect, useRef } from "react";

/** Quanto o e-mail tem de estar na tela antes de um clique o mandar, em milissegundos. Nos testes, zero (testesNavegador.ts). */
export const TEMPO_DE_VER = { ms: 1000 };

/** O botao que manda e-mail costuma nascer no lugar do que o montou, ou se ligar debaixo do ponteiro: o segundo Enter, ou o clique de
 *  quem achou que o primeiro nao pegou, mandaria o que ninguem viu, e o e-mail enviado nao volta. `manda`: o e-mail que o clique
 *  manda agora (nada, se ele ainda nao manda). Devolve se e' cedo demais para vale-lo: a conta recomeca a cada e-mail novo na tela. */
export function useCedoParaMandar(manda: unknown): () => boolean {
  const desde = useRef(-Infinity);
  useLayoutEffect(() => { desde.current = performance.now(); }, [manda]);
  return () => TEMPO_DE_VER.ms > 0 && !!manda && performance.now() - desde.current < TEMPO_DE_VER.ms;
}
