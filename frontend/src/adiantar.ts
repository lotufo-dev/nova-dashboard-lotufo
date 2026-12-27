// Quem abre a dashboard por link, F5 ou celular esperava uma fila de idas ao servidor: a sessao responde, so' entao o pedaco da tela
// baixa, so' entao ela pede os dados. Com a rede ruim cada ida custa mais de meio segundo. Aqui as tres coisas saem juntas no primeiro
// instante (main.tsx), e a tela, ao pedir a leitura, recebe a resposta que ja' vinha a caminho.
//
// Este arquivo nao importa sobDemanda.ts: api.ts o usa, e com ele todas as telas. Os nomes dos arquivos delas, que mudam a cada versao,
// iriam para o pedaco que todas dividem, e cada atualizacao o faria baixar de novo.

import { COMPETENCIA } from "./listaMedicoes";
import { caminhoDe, parseRota, type Busca, type Rota } from "./rota";

const DO_INICIO = ["/api/inicio/painel", "/api/medicoes/lista", "/api/inicio?vencimentos=1"];

/** A LISTA, que mora so' aqui: as leituras sem as quais cada tela nao se desenha. O que chega depois sem segurar a pagina (o SIGA, os
 *  avisos e a fila, na medicao e na obra) fica de fora, para nao disputar com elas as seis ligacoes que o navegador abre por vez.
 *  `adiantar.test.tsx` abre cada tela e reprova a leitura adiantada que ela nao pede: mudou o endereco na tela, muda aqui. */
export const LEITURAS: { [T in Rota["tela"]]?: (rota: Extract<Rota, { tela: T }>, busca: Busca) => string[] } = {
  raiz: () => DO_INICIO,      // "/" abre o Inicio, em todo perfil
  inicio: () => DO_INICIO,
  medicoes: ({ aba }, { competencia, mes }) => {
    if (aba !== "mes") return [aba === "12-meses" ? "/api/medicoes/12-meses" : "/api/medicoes/lista"];
    const pedida = [competencia, mes].find(c => COMPETENCIA.test(c ?? ""));
    return [`/api/medicoes/mes${pedida ? `?competencia=${pedida}` : ""}`];
  },
  obras: () => ["/api/contratos", "/api/diretoria"],
  // a ficha antes do cabecalho, que libera o desenho: chegando depois dele, os numeros do alto empurravam a pagina
  obra: ({ id }) => [`/api/contratos/${id}/ficha`, `/api/contratos/${id}/cabecalho`, `/api/contratos/${id}/medicoes`,
    `/api/medicoes/andamento?contrato_id=${id}`],
  // as notas a enviar, que a pagina tambem pede de saida, ficam para ela: percorrem todas as obras e atrasariam o resto
  medicao: ({ obra, id }) => [`/api/contratos/${obra}/medicoes`, `/api/medicoes/andamento?contrato_id=${obra}`,
    `/api/contratos/${obra}/espelho`, `/api/medicoes/${id}/par`, `/api/contratos/${obra}/cabecalho`, `/api/medicoes/${id}`],
  documentos: () => ["/api/documentos"],
  financeiro: ({ aba }, { obra }) => [aba === "fechamento" ? "/api/fechamento" : `/api/a-receber${/^[1-9]\d{0,14}$/.test(obra ?? "") ? `?obra=${obra}` : ""}`],
  siga: (_, { processo }) => processo ? [] : ["/api/siga"],      // com ?processo= (o link de antes), abre a pagina do processo
  "siga-processo": ({ id }) => [`/api/siga/processos/${id}`],
  avisos: () => ["/api/inicio"],
};

const SESSAO = "/api/auth/eu";
const MARCA = "dashboard:sessao-valeu-em";
const SESSAO_DURA_MS = 12 * 3_600_000;      // `SESSAO_HORAS`, backend/app/auth.py
/** Quanto a resposta adiantada espera pela tela depois de chegar: o bastante para o pedaco dela baixar com a rede ruim. */
export const VALE_MS = 10_000;

/** A sessao vale neste navegador (o App, a cada pessoa que entra). So' a hora fica guardada, nada de quem entrou. */
export function marcarSessao(): void {
  try { localStorage.setItem(MARCA, String(Date.now())); } catch { /* sem armazenamento: a pagina abre como antes, em fila */ }
}
/** A sessao acabou: a proxima abertura vai cair no Entrar, e o que se adiantasse voltaria recusado. */
export function desmarcarSessao(): void {
  try { localStorage.removeItem(MARCA); } catch { /* idem */ }
}
function sessaoJaValeu(): boolean {
  try { return Date.now() - Number(localStorage.getItem(MARCA)) < SESSAO_DURA_MS; } catch { return false; }
}

/** A tela diz ao servidor que ja' le o Em aberto da obra em `/em-aberto` (aqui e em api.ts). O pedido sem esta marca e' da aba
 *  aberta antes da mudanca, que ainda o recebe em `/cabecalho` (api_contratos.py). Quem grava sem ela e sem um campo
 *  obrigatorio le que e' para recarregar a pagina (main.py). */
export const TELA = { "X-Dash-Tela": "2" };

const aCaminho = new Map<string, Promise<Response | null>>();
/** So' para os testes: o que saiu adiantado e ninguem pediu ainda. */
export const sobras = () => [...aCaminho.keys()];
export const esquecerAdiantadas = () => aCaminho.clear();

/** No Voltar e na aba que o navegador traz de volta (reaberta, tirada da memoria), ate' o fim do `load` o Chrome responde o `fetch` com a
 *  copia que guardou, por mais velha que seja, e ate' de outra pessoa. `no-store` sozinho nao basta: no navegador fechado e reaberto, a
 *  copia vem do mesmo jeito. Nessa pagina, toda leitura espera o `load`, que vem logo (os arquivos dela tambem saem do que ele guardou). */
function esperarCarga(): Promise<void> | null {
  const visita = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (visita?.type !== "back_forward" || visita.loadEventEnd > 0) return null;
  return new Promise(ok => {
    const depois = () => { setTimeout(ok); };
    if (document.readyState === "complete") depois(); else window.addEventListener("load", depois, { once: true });
  });
}
const levar = (caminho: string, init: RequestInit): Promise<Response> => esperarCarga()?.then(() => fetch(caminho, init)) ?? fetch(caminho, init);

function pedirAntes(caminho: string): void {
  aCaminho.set(caminho, levar(caminho, { credentials: "include", cache: "no-store", headers: { "Content-Type": "application/json", ...TELA } }).then(async r => {
    // o corpo ja' lido: na medicao cuja lista falhou, a tela nao chega a pedir o detalhe, e o navegador deixaria esse pedido aberto
    const corpo = await r.arrayBuffer();
    setTimeout(() => aCaminho.delete(caminho), VALE_MS);
    // o 401 da pergunta "quem esta' logado?" e' a resposta dela (ninguem), e nao uma falha
    return r.ok || (caminho === SESSAO && r.status === 401) ? new Response(corpo.byteLength ? corpo : null, { status: r.status, headers: r.headers }) : null;
  }).catch(() => null));
}

/** No primeiro instante da pagina: a pergunta da sessao, o pedaco da tela do endereco (`baixarTela`, sobDemanda.ts) e as leituras
 *  essenciais, juntos. So' onde a sessao valeu nas ultimas 12 horas, e so' no endereco de hoje: o antigo ainda vai ser trocado pelo App. */
export function adiantar(baixarTela: (tela: Rota["tela"]) => void): void {
  const { pathname, search } = window.location;
  const rota = parseRota(pathname);
  if (!sessaoJaValeu() || (rota.tela !== "raiz" && caminhoDe(rota) !== pathname)) return;
  // nesta ordem: com seis ligacoes por vez, a sessao libera a moldura, e o pedaco, o maior, comeca antes das leituras
  pedirAntes(SESSAO);
  baixarTela(rota.tela);
  const ler = LEITURAS[rota.tela] as ((r: Rota, b: Busca) => string[]) | undefined;
  ler?.(rota, Object.fromEntries(new URLSearchParams(search))).forEach(pedirAntes);
}

/** O `fetch` dos pedidos (api.ts). A leitura que saiu adiantada responde no lugar dele, uma vez so'; a que nao veio boa (recusa, erro,
 *  rede) e' jogada fora e o pedido sai de novo: e' a resposta dele que a tela trata, inclusive o 401 da "Sessao expirada". */
export function buscar(caminho: string, init: RequestInit): Promise<Response> {
  const adiantada = (init.method ?? "GET") === "GET" ? aCaminho.get(caminho) : undefined;
  if (!adiantada) return levar(caminho, init);
  aCaminho.delete(caminho);
  const resposta = adiantada.then(r => r ?? levar(caminho, init));
  const { signal } = init;
  // o cancelamento (o tempo limite) vale tambem para a que ja' estava a caminho
  return signal ? Promise.race([resposta, new Promise<never>((_, nao) => signal.addEventListener("abort", () => nao(signal.reason), { once: true }))]) : resposta;
}
