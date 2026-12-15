// #1008: as telas que chegam sob demanda (App.tsx) vem de arquivos com o hash da versao no nome. O deploy troca o
// `dist` inteiro: quem estava com a dashboard aberta antes dele pede, ao abrir uma dessas telas, um arquivo que nao
// existe mais (404), e a tela quebraria. Nesse caso a pagina recarrega uma vez, e o index novo aponta para os arquivos da
// versao no ar. A marca na sessao impede o laco: se o pedaco falhar de novo depois do recarregamento (servidor fora,
// rede caida), o erro segue para o ErrorBoundary.

import { contarPedido } from "./velocidade";

export const MARCA_RECARREGOU = "dashboard:recarregou-por-versao";

export function carregarComRecarga<T>(carregar: () => Promise<T>, recarregar: () => void = () => window.location.reload()): Promise<T> {
  // #1044: o pedaco da tela conta para o tempo de abertura dela (velocidade.ts)
  return contarPedido(carregar()).then(
    modulo => {
      sessionStorage.removeItem(MARCA_RECARREGOU);
      return modulo;
    },
    erro => {
      if (sessionStorage.getItem(MARCA_RECARREGOU)) throw erro;
      sessionStorage.setItem(MARCA_RECARREGOU, "1");
      recarregar();
      return new Promise<T>(() => {});   // a pagina vai embora; a tela fica no "carregando" ate' la'
    },
  );
}
