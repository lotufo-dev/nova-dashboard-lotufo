import { act } from "@testing-library/react";
import { MS_A_VISTA, MS_ATE_MOSTRAR } from "./arquivosKit";

// O andamento do arquivo (a ficha e a barra) so' aparece no que demora e, uma vez na tela, nao some na mesma hora
// (`useSemPiscar`): os testes das telas esperam por ele com o relogio de verdade.

const passar = (ms: number) => act(() => new Promise<void>(r => { setTimeout(r, ms + 20); }));

/** O envio em curso passou do tempo em que nada se mostra. */
export const demorar = () => passar(MS_ATE_MOSTRAR);
/** O envio que acabou ja' saiu da tela. */
export const sairDaVista = () => passar(MS_A_VISTA);
