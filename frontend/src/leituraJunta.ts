import { useEffect, useState } from "react";
import { api } from "./api";

// A leitura junta da abertura de uma pagina. A pagina da medicao e o passo aberto nela pediam a mesma coisa ao servidor,
// cada um por si (o detalhe da medicao, o SIGA). Aqui o pedido sai uma vez e os dois recebem a mesma resposta; e a pagina
// pode pedir ja' no primeiro instante o que o desenho vai usar, antes de o passo existir na tela.
//
// So' vale na abertura: depois de `fechar`, toda leitura vai ao servidor. A releitura que segue um ato nunca recebe a
// resposta de antes dele.

/** Quanto uma parte da pagina espera pela outra, no maximo, ao abrir. */
export const ESPERA_MAXIMA_MS = 500;

/** Le um endereco do servidor (GET). */
export type Ler = <T>(caminho: string) => Promise<T>;

export function abrirLeituraJunta(): { ler: Ler; fechar: () => void } {
  let pedidas: Map<string, Promise<unknown>> | null = new Map();
  return {
    ler<T>(caminho: string): Promise<T> {
      const ja = pedidas?.get(caminho);
      if (ja) return ja as Promise<T>;
      const leitura = api<T>(caminho);
      if (pedidas) {
        pedidas.set(caminho, leitura);
        // a que falhou antes de alguem a usar nao se guarda: quem pedir depois tenta de novo
        leitura.catch(() => { pedidas?.delete(caminho); });
      }
      return leitura;
    },
    fechar() { pedidas = null; },
  };
}

/** O formulario aparece junto com o que vem acima dele (o processo no SIGA, a resposta do faturamento): chegando depois, o
 *  bloco de cima o empurrava na mao de quem ja' o usava. Verdadeiro quando `chegou`, ou passada a espera maxima; e dali em
 *  diante fica: uma releitura nao esconde o que a pessoa esta' usando. */
export function useApareceJunto(chegou: boolean): boolean {
  const [apareceu, setApareceu] = useState(false);
  useEffect(() => {
    if (apareceu) return;
    if (chegou) { setApareceu(true); return; }
    const limite = setTimeout(() => setApareceu(true), ESPERA_MAXIMA_MS);
    return () => clearTimeout(limite);
  }, [chegou, apareceu]);
  return chegou || apareceu;
}
