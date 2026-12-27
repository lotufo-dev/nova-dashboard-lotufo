// #1008: as telas que chegam sob demanda (App.tsx) vem de arquivos com o hash da versao no nome. O deploy troca o
// `dist` inteiro: quem estava com a dashboard aberta antes dele pede, ao abrir uma dessas telas, um arquivo que nao
// existe mais (404), e a tela quebraria. Nesse caso a pagina recarrega uma vez, e o index novo aponta para os arquivos da
// versao no ar. A marca na sessao impede o laco: se o pedaco falhar de novo depois do recarregamento, o erro segue para o
// ErrorBoundary. Com o servidor fora ou a rede caida nao se recarrega: a falha fica no lugar da pagina (LimiteDaTela.tsx). A tela antiga que o navegador ja' tinha guardado (`guardarNaFolga`) nao da' 404: por
// isso a primeira abertura da tela que saiu do que ele guardou tambem confere a versao no ar.

import { lazy, type ComponentType } from "react";
import { pode } from "./permissoes";
import { recarregarPerde } from "./rascunho";
import type { Rota } from "./rota";
import { telaEmUso } from "./usoDaTela";
import { contarPedido, depoisDaTela } from "./velocidade";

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

/** A pagina aberta e' a que o servidor entrega agora? A inicial diz o arquivo da entrada, com o hash da versao no nome. `null`: sem resposta. */
export async function versaoNoAr(): Promise<"mesma" | "outra" | null> {
  const entrada = document.querySelector('script[src^="/assets/"]')?.getAttribute("src");
  try {
    const r = await fetch("/", { cache: "no-cache", priority: "low", signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    return !entrada || (await r.text()).includes(`"${entrada}"`) ? "mesma" : "outra";
  } catch { return null; }
}

/** O pedaco da tela nao chegou porque o servidor nao responde. */
export class TelaSemConexao extends Error {
  constructor() { super("Sem conexão com o servidor."); }
}

/** Os arquivos da tela pedidos desde `t` vieram todos do servidor? Entao a versao e' a do ar: o arquivo de antes daria 404. O que saiu do
 *  que o navegador guardou tem `transferSize` 0; sem nenhum arquivo na lista nao da' para saber, e a resposta e' nao. */
function vieramDoServidor(t: number): boolean {
  const arquivos = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter(e => e.startTime >= t && e.name.includes("/assets/"));
  return arquivos.length > 0 && arquivos.every(e => e.transferSize > 0);
}

export function carregarComRecarga<T>(carregar: Pedaco<T>, recarregar: () => void = () => window.location.reload(), versao = versaoNoAr): Promise<T> {
  // #1044: o pedaco da tela conta para o tempo de abertura dela (velocidade.ts)
  const inicio = performance.now();
  return contarPedido(baixarPedaco(carregar)).then(modulo => {
    // so' o arquivo que saiu do que o navegador guardou pode ser de antes; a conferencia ocupa uma das seis ligacoes, e por isso espera as
    // leituras da tela. Se a pessoa ja' comecou a usar a tela, a recarga fica para uma proxima
    if (!vieramDoServidor(inicio)) depoisDaTela(() => { void versao().then(v => { if (v === "outra" && !telaEmUso() && !recarregarPerde()) recarregar(); }); });
    return modulo;
  }, async erro => {
    // recarregar sem servidor trocaria a dashboard inteira pela pagina de erro do navegador
    if (await versao() === null) throw new TelaSemConexao();
    if (sessionStorage.getItem(MARCA_RECARREGOU)) throw erro;
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    recarregar();
    return new Promise<T>(() => {});   // a pagina vai embora; a tela fica no "carregando" ate' la'
  });
}

/** As outras telas que a pessoa pode abrir, pelo nome do arquivo, as do dia a dia primeiro. As raras (Ancoras, a abertura do envio) nao entram. */
export function telasDe(pessoa: { perfil: string; permissoes?: readonly string[] }): string[] {
  return ["MedicaoPagina", "ObraPagina", "Financeiro", "Documentos", ...(pode(pessoa, "ver_siga") ? ["SigaPagina", "ProcessoPagina"] : []),
    ...(pessoa.perfil !== "diretoria" ? ["MedicaoNova"] : []), ...(pode(pessoa, "ver_licitacoes") ? ["Licitacoes"] : []),
    ...(pessoa.perfil === "admin" ? ["Admin"] : []), "AvisosPagina", "MinhaConta"];
}

const ESPERA_DA_FOLGA_MS = 2_000;

const ENTRADA_VISTA = "dashboard:entrada-vista";
let guarda: boolean | undefined;      // uma resposta por pagina
/** O navegador guarda o que baixa? No aparelho sem o certificado da dashboard instalado, nao: o que viesse na folga seria baixado a' toa a
 *  cada abertura, disputando a rede com o clique. Sabe-se pelo arquivo da entrada, que leva o hash da versao no nome: o mesmo de uma visita
 *  anterior, e baixado de novo. */
function navegadorGuarda(): boolean {
  const entrada = document.querySelector<HTMLScriptElement>('script[src^="/assets/"]')?.src;
  if (!entrada) return true;
  try {
    const jaVista = localStorage.getItem(ENTRADA_VISTA) === entrada;
    localStorage.setItem(ENTRADA_VISTA, entrada);
    const baixada = performance.getEntriesByName(entrada)[0] as PerformanceResourceTiming | undefined;
    return !(jaVista && baixada && baixada.transferSize > 0);
  } catch { return true; }
}

/** Com a tela aberta pronta, guarda no navegador os arquivos das outras: o primeiro clique em cada uma nao espera o download. Comeca 2 s
 *  depois (a moldura e o clique de quem ja' sabe aonde vai passam na frente), um arquivo por vez e com pouca pressa: o clique feito no meio
 *  encontra a rede livre. Nao com a economia de dados ligada, nem no navegador que nao guarda nada (`navegadorGuarda`). Para no primeiro que
 *  falhar (rede caida, arquivos trocados por um deploy): os outros falhariam igual. Devolve o cancelamento. */
export function guardarNaFolga(telas: string[]): () => void {
  if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData || !(guarda ??= navegadorGuarda())) return () => {};
  // a construcao escreve no index.html os arquivos de cada tela (`arquivosDasTelas`, vite.config.ts); no desenvolvimento nao ha' nenhum
  const arquivos = JSON.parse(document.getElementById("arquivos-das-telas")?.textContent ?? "{}") as Record<string, string[]>;
  const fila = [...new Set(telas.flatMap(t => arquivos[t] ?? []))];
  let desistir = () => {};
  const proximo = () => {
    const arquivo = fila.shift();
    if (!arquivo) return;
    desistir = depoisDaTela(() => {
      fetch(arquivo, { priority: "low" }).then(async r => { if (r.ok) { await r.blob(); proximo(); } }).catch(() => {});
    }, null);
  };
  const espera = setTimeout(proximo, ESPERA_DA_FOLGA_MS);
  return () => { clearTimeout(espera); fila.length = 0; desistir(); };
}
