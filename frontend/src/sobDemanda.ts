// #1008: as telas que chegam sob demanda (App.tsx) vem de arquivos com o hash da versao no nome. O deploy troca o
// `dist` inteiro: quem estava com a dashboard aberta antes dele pede, ao abrir uma dessas telas, um arquivo que nao
// existe mais (404), e a tela quebraria. Nesse caso a pagina recarrega uma vez, e o index novo aponta para os arquivos da
// versao no ar. A marca na sessao impede o laco: se o pedaco falhar de novo depois do recarregamento (servidor fora,
// rede caida), o erro segue para o ErrorBoundary.

import { lazy, type ComponentType } from "react";
import type { Rota } from "./rota";
import { contarPedido } from "./velocidade";

export const MARCA_RECARREGOU = "dashboard:recarregou-por-versao";

/** O arquivo de cada tela que chega sob demanda. Mora aqui, e nao no App, porque dois lugares pedem o mesmo: a tela que abre
 *  (`telaSobDemanda`) e a do endereco, antes da hora (`baixarTela`). O navegador baixa cada um uma vez so'. */
export const PEDACOS = {
  "notas-envio": () => import("./AbrirEnvio"),
  admin: () => import("./Admin"),
  "ancoras-docusign": () => import("./AncorasDocusign"),
  avisos: () => import("./AvisosPagina"),
  documentos: () => import("./Documentos"),
  financeiro: () => import("./Financeiro"),
  licitacoes: () => import("./Licitacoes"),
  "nova-medicao": () => import("./MedicaoNova"),
  medicao: () => import("./MedicaoPagina"),
  conta: () => import("./MinhaConta"),
  obra: () => import("./ObraPagina"),
  "siga-processo": () => import("./ProcessoPagina"),
  siga: () => import("./SigaPagina"),
} satisfies Partial<Record<Rota["tela"], () => Promise<unknown>>>;

type Pedaco<T> = () => Promise<T>;
// o que ja' chegou, por pedaco: a tela que ja' esta' na mao abre sem passar pela espera
const naMao = new Map<Pedaco<unknown>, unknown>();

/** Baixa o pedaco de uma tela e o guarda na mao. */
export async function baixarPedaco<T>(carregar: Pedaco<T>): Promise<T> {
  const modulo = await carregar();
  naMao.set(carregar, modulo);
  sessionStorage.removeItem(MARCA_RECARREGOU);
  return modulo;
}

/** O pedaco de uma tela antes de ela abrir (main.tsx, com `adiantar`). A falha fica para a tela, que ao abrir trata dela. */
export function baixarTela(tela: Rota["tela"]): void {
  const pedaco = (PEDACOS as Partial<Record<string, Pedaco<unknown>>>)[tela.replace(/^licitacoes-.*/, "licitacoes")];
  if (pedaco) baixarPedaco(pedaco).catch(() => {});
}

/** A tela de um pedaco (`PEDACOS`), para o App desenhar dentro do <Suspense>. */
export function telaSobDemanda<T extends ComponentType<any>>(carregar: Pedaco<{ default: T }>) {
  return lazy(() => {
    const pronta = naMao.get(carregar) as { default: T } | undefined;
    // o `lazy` aceita qualquer objeto com `then`: este responde na hora, e a tela aparece no mesmo quadro
    return pronta ? { then: (ok: (m: { default: T }) => void) => ok(pronta) } as Promise<{ default: T }> : carregarComRecarga(carregar);
  });
}

export function carregarComRecarga<T>(carregar: Pedaco<T>, recarregar: () => void = () => window.location.reload()): Promise<T> {
  // #1044: o pedaco da tela conta para o tempo de abertura dela (velocidade.ts)
  return contarPedido(baixarPedaco(carregar)).catch(erro => {
    if (sessionStorage.getItem(MARCA_RECARREGOU)) throw erro;
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    recarregar();
    return new Promise<T>(() => {});   // a pagina vai embora; a tela fica no "carregando" ate' la'
  });
}
