import { lerLista } from "./memoria";

/** Para os testes das telas, que trocam `api`: poe na memoria da aba a resposta de antes, como se a tela ja' a tivesse
 *  lido. Quem usa chama `esquecer` no fim do teste. */
export async function jaLidas(respostas: Record<string, unknown>) {
  for (const [caminho, dados] of Object.entries(respostas)) await lerLista(caminho, async () => new Response(JSON.stringify(dados)));
}
/** O servidor que ainda nao respondeu: a tela so' tem a resposta de antes para mostrar. */
export const calado = () => new Promise<never>(() => {});

/** Passou algum esqueleto pela pagina enquanto `abrir` a desenhava? Conta tambem o que entrou e saiu na mesma hora: no
 *  navegador, seria um quadro de barras cinza. */
export function piscouEsqueleto(abrir: () => void): boolean {
  const visto = new MutationObserver(() => {});
  visto.observe(document.body, { childList: true, subtree: true });
  abrir();
  const nos = visto.takeRecords().flatMap(r => [...r.addedNodes, ...r.removedNodes]);
  visto.disconnect();
  return nos.some(n => n instanceof Element && (n.matches(".k-esqueleto") || n.querySelector(".k-esqueleto") !== null));
}
