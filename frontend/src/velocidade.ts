// #1044 (dica 30 do video 6): o tempo de abertura de cada tela medido no navegador de quem usa, gravado no log do proprio
// servidor ao lado do tempo das rotas (#1008, backend/app/tempo_rotas.py). Sem servico de fora e sem biblioteca nova.
//
// A tela "abriu" quando os pedidos dela acabaram: a medida comeca no clique que levou a ela (na entrada pelo endereco, no inicio
// da pagina, `performance.now() = 0`), conta os pedidos da API e o pedaco de JS da tela sob demanda (`pedidoComecou` /
// `pedidoAcabou`, chamados por api.ts e sobDemanda.ts) e termina no primeiro quadro pintado depois do ultimo pedido,
// quando nada novo comecou por SILENCIO_MS. Na entrada vai junto o maior conteudo pintado (LCP) do navegador. Os pedidos da
// moldura nao sao da tela e ficam fora da conta (`semContar`): eles saem depois dela (`depoisDaTela`), e a leitura da caixa de
// e-mail, que pode levar segundos, fazia uma tela pronta em 0,1 s constar como lenta.
//
// A lista que abre com a resposta de antes (memoria.ts) ja' serve enquanto o servidor confere: a conferencia (`conferir`) nao
// segura o `abrir_ms`, so' o `dados_ms`, que continua indo ate' a ultima resposta. Uma linha do log com `dados` maior que o
// tempo de abertura e' uma dessas voltas.
//
// A medida nunca atrasa nem quebra a tela: sai depois de a tela abrir, por um pedido que ninguem espera, e a falha e'
// ignorada. Aba escondida no meio (o navegador freia os relogios dela), outra navegacao ou mais de LIMITE_MS: descartada.

import { quandoFoiPedida, type Rota } from "./rota";

export const SILENCIO_MS = 500;
export const LIMITE_MS = 60_000;

export type TipoAbertura = "entrada" | "navegacao";
export interface Medida { tela: string; tipo: TipoAbertura; abrir_ms: number; dados_ms: number; conteudo_ms: number | null }

let pendentes = 0;          // todos os pedidos no ar
let conferencias = 0;       // destes, os que conferem uma lista que ja' esta' na tela
const ouvintes = new Set<() => void>();
const avisar = () => { for (const f of [...ouvintes]) f(); };

export function pedidoComecou(confere = false): void { pendentes += 1; if (confere) conferencias += 1; avisar(); }
export function pedidoAcabou(confere = false): void {
  pendentes = Math.max(0, pendentes - 1);
  if (confere) conferencias = Math.max(0, conferencias - 1);
  avisar();
}
/** So' para os testes: zera o contador entre um caso e outro. */
export function zerarPedidos(): void { pendentes = 0; conferencias = 0; ouvintes.clear(); }

let conferindo = false;
/** Os pedidos que `ler` faz na hora conferem uma lista que ja' esta' na tela. */
export function conferir<T>(ler: () => T): T {
  conferindo = true;
  try { return ler(); } finally { conferindo = false; }
}

let deFundo = false;

/** Conta a promessa como um pedido da tela enquanto ela nao termina. */
export function contarPedido<T>(p: Promise<T>): Promise<T> {
  if (deFundo) return p;
  const confere = conferindo;
  pedidoComecou(confere);
  return p.finally(() => pedidoAcabou(confere));
}

/** O pedido que `pedir` faz e' da moldura (sino, conta de e-mail, janela do dia, respostas), nao da tela: fica fora da conta. */
export function semContar<T>(pedir: () => T): T {
  deFundo = true;
  try { return pedir(); } finally { deFundo = false; }
}

export const FOLGA_MS = 100;
export const TETO_DA_MOLDURA_MS = 6_000;

/** Roda `f` quando os dados da tela chegaram (FOLGA_MS sem pedido dela no ar) ou, se ela demorar, passado o `teto` (null: espera quanto
 *  for). O navegador abre seis ligacoes por vez, e a moldura disputava com o que a pessoa esta' esperando. Devolve o cancelamento. */
export function depoisDaTela(f: () => void, teto: number | null = TETO_DA_MOLDURA_MS): () => void {
  let folga: ReturnType<typeof setTimeout> | undefined;
  const desistir = () => { clearTimeout(folga); clearTimeout(limite); ouvintes.delete(olhar); };
  const sair = () => { desistir(); f(); };
  function olhar() {
    clearTimeout(folga);
    if (pendentes === 0) folga = setTimeout(sair, FOLGA_MS);
  }
  const limite = teto === null ? undefined : setTimeout(sair, teto);
  ouvintes.add(olhar);
  olhar();
  return desistir;
}

/** O nome da tela no log: a tela e a aba, pagina ou vista; nunca o id da obra nem a chave do contratante. */
export function nomeDaTela(rota: Rota): string {
  const r = rota as Rota & { aba?: string; pagina?: string; vista?: string };
  const sub = r.aba ?? r.pagina ?? r.vista;
  return sub ? `${rota.tela}/${sub}` : rota.tela;
}

/** Chama `fn` uma vez, quando nenhum pedido da tela estiver no ar ou passados `teto` ms: a vez do que so' completa a tela,
 *  depois do que ela mostra primeiro. Devolve o cancelamento. */
export function quandoSossegar(fn: () => void, teto: number): () => void {
  let vez: ReturnType<typeof setTimeout> | undefined;
  const parar = () => { ouvintes.delete(ver); clearTimeout(limite); clearTimeout(vez); };
  const acabar = () => { parar(); fn(); };
  // uma volta do relogio depois do zero: os efeitos do desenho ainda estao pedindo, e quem le uma coisa depois da outra
  // pede a seguinte assim que a primeira chega
  const ver = () => { clearTimeout(vez); if (pendentes === 0) vez = setTimeout(acabar, 0); };
  const limite = setTimeout(acabar, teto);
  ouvintes.add(ver);
  ver();
  return parar;
}

let lcp: number | null = null;
let observando = false;
/** O maior conteudo pintado da entrada (o navegador so' o mede ate' a primeira interacao). */
function observarLcp(): void {
  if (observando || typeof PerformanceObserver === "undefined") return;
  observando = true;
  try {
    new PerformanceObserver(lista => {
      const ultimo = lista.getEntries().at(-1);
      if (ultimo) lcp = ultimo.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch { /* navegador sem LCP: a medida sai sem ele */ }
}

const proximoQuadro = (f: () => void) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(f, 0));
  else setTimeout(f, 0);
};

/** Mede a abertura da tela e chama `enviar` uma vez, ao fim. Devolve o cancelamento (a tela mudou antes de abrir).
 *  `aoDesistir`: a medida foi jogada fora por aba escondida ou por passar do limite (a tela abriu, so' nao se mediu). */
export function medirAbertura(tela: string, tipo: TipoAbertura, enviar: (m: Medida) => void,
                              aoDesistir: () => void = () => {}): () => void {
  if (tipo === "entrada") observarLcp();
  const doClique = quandoFoiPedida();
  const inicio = tipo === "entrada" ? 0 : doClique ?? performance.now();
  let ultimoFim = performance.now();
  let pintado = ultimoFim;
  let fim = false;
  let silencio: ReturnType<typeof setTimeout> | undefined;

  const parar = () => {
    fim = true;
    clearTimeout(silencio);
    clearTimeout(limite);
    ouvintes.delete(mudou);
    document.removeEventListener("visibilitychange", escondeu);
  };
  const concluir = () => {
    if (fim) return;
    parar();
    const ms = (t: number) => Math.max(0, Math.round(t - inicio));
    enviar({ tela, tipo, abrir_ms: ms(pintado), dados_ms: ms(ultimoFim),
             conteudo_ms: tipo === "entrada" && lcp != null ? Math.round(lcp) : null });
  };
  let vez = 0;               // a pintura marcada antes de outro pedido mexer na tela nao vale
  const aguardar = () => {
    clearTimeout(silencio);
    if (pendentes === 0) silencio = setTimeout(concluir, SILENCIO_MS);
  };
  const pintar = () => {
    const minha = ++vez;
    if (pendentes === conferencias) proximoQuadro(() => { if (!fim && minha === vez) pintado = performance.now(); });
  };
  let antes = pendentes, conferindoAntes = conferencias;
  function mudou() {
    if (fim) return;
    if (pendentes < antes || pendentes === 0) ultimoFim = performance.now();
    // o fim de uma conferencia nao abre a tela: a lista ja' estava nela
    if (conferencias >= conferindoAntes) pintar();
    antes = pendentes;
    conferindoAntes = conferencias;
    aguardar();
  }
  const desistir = () => { if (!fim) { parar(); aoDesistir(); } };
  function escondeu() { if (document.visibilityState === "hidden") desistir(); }
  const limite = setTimeout(desistir, LIMITE_MS);
  ouvintes.add(mudou);
  document.addEventListener("visibilitychange", escondeu);
  if (document.visibilityState === "hidden") { desistir(); return parar; }
  pintar();
  aguardar();
  return parar;
}
