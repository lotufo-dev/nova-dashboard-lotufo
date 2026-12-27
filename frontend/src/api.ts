import { buscar, TELA } from "./adiantar";
import { ehDeLista, esquecer, lerLista, mudaListas } from "./memoria";
import { contarPedido } from "./velocidade";

let csrf: string | null = null;

export class ApiErro extends Error {
  status: number;
  // `detail` cru quando o servidor manda um objeto (10/10/2026: 409 de envio reservado traz `codigo`, quem e
  // quando). A tela decide por ele, nunca pelo texto da mensagem.
  corpo?: any;
  // Segundos do cabecalho `Retry-After` (o 429 do login manda quanto falta para a cota do computador liberar);
  // null sem o cabecalho ou com valor que nao se le.
  retryAfter: number | null;
  constructor(status: number, mensagem: string, corpo?: any, retryAfter: number | null = null) {
    super(mensagem);
    this.status = status;
    this.corpo = corpo;
    this.retryAfter = retryAfter;
  }
}

export const SEM_CONEXAO = "Sem conexão com o servidor.";
/** A recusa que a propria tela da', antes de qualquer pedido (o arquivo de tipo errado, ou que mudou no disco): a frase ja' vem pronta para a
 *  pessoa e `mensagemDeErro` a mostra como esta'. */
export class RecusaDaTela extends Error {}

/** O arquivo salvo por cima (ou apagado) depois de escolhido: o navegador se recusa a manda'-lo, e o mesmo `File` nunca mais da' certo. */
export const ARQUIVO_MUDOU = "O arquivo mudou no computador depois de escolhido. Escolha-o de novo.";
/** O pedido saiu e a resposta nao chegou (a rede caiu, o servidor reiniciou): nao se sabe se o servidor fez, e a tela nao diz
 *  que ele nao fez. */
export const semResposta = (e: unknown): boolean => e instanceof ApiErro && e.status === 0;

// A GERACAO DA SESSAO: soma a cada CSRF novo guardado (entrar pela tela, pela janela "Sessao expirada" ou pela conferencia
// de /api/auth/eu). Cada pedido guarda a geracao em que saiu: um 401 que ja' estava no ar quando a pessoa entrou de novo
// e' da sessao velha e nao reabre a janela.
let geracao = 0;
// Quem esta' logado nesta aba (o App diz, a cada usuario que entra): o 403 de CSRF velho decide por ele se a sessao nova
// do navegador e' da mesma pessoa ou de outra.
let pessoaDaSessao: number | null = null;

export function setCsrf(token: string | null) {
  if (token) geracao += 1;
  csrf = token;
}

/** O App diz quem esta' logado nesta aba (null ao sair). */
export function definirPessoaDaSessao(id: number | null) {
  if (pessoaDaSessao !== null && id !== pessoaDaSessao) esquecer();     // a memoria das listas e' de quem as leu
  pessoaDaSessao = id;
}

/** `Retry-After` em segundos: o numero de segundos ou a data HTTP (RFC 9110). */
export function lerRetryAfter(valor: string | null, agora = Date.now()): number | null {
  if (valor == null || valor.trim() === "") return null;
  const t = valor.trim();
  if (/^\d+$/.test(t)) return Number(t);
  const quando = Date.parse(t);
  return Number.isNaN(quando) ? null : Math.max(0, Math.round((quando - agora) / 1000));
}

// ---- 401 unico (tela Entrar, 03/12/2026: a janela "Sessao expirada" entra por cima de qualquer tela sem perder o que foi
// digitado). Todo pedido que volta 401 avisa quem ouve (o App, que abre a janela por cima da moldura), inclusive as
// leituras automaticas (sino, respostas do orgao), que antes engoliam o erro. Fora do aviso: o proprio login (401 ali e'
// senha recusada) e /api/auth/eu, que e' a pergunta "quem esta' logado?" da abertura, da conferencia depois de entrar e
// da janela quando a aba volta ao foco (401 ali e' a resposta, nao uma sessao que acabou no meio do trabalho).
const SEM_AVISO_DE_SESSAO = new Set(["/api/auth/login", "/api/auth/eu", "/api/auth/logout"]);
type OuvinteDeSessao = () => void;
const ouvintesDeSessao = new Set<OuvinteDeSessao>();

/** Registra quem abre a janela "Sessao expirada"; devolve a funcao que desfaz o registro. */
export function ouvirSessaoExpirada(fn: OuvinteDeSessao): () => void {
  ouvintesDeSessao.add(fn);
  return () => { ouvintesDeSessao.delete(fn); };
}

/** Avisa que a sessao acabou (o que um 401 de qualquer pedido faz). Exportada para os testes das telas, onde `api` e'
 *  substituida e o 401 nao passa por aqui. */
export function avisarSessaoExpirada(): void {
  for (const fn of [...ouvintesDeSessao]) fn();
}

/** Disparado na janela quando a sessao volta (a janela "Sessao expirada" fechou): as leituras automaticas que falharam
 *  no 401 (o sino) leem de novo na hora, sem esperar o proximo intervalo. */
export const EVENTO_SESSAO_VOLTOU = "sessao-voltou";

function caminhoSemBusca(caminho: string): string {
  const i = caminho.search(/[?#]/);
  return i < 0 ? caminho : caminho.slice(0, i);
}

/** A frase do 401 na tela que fez o pedido. O ato que levou o 401 nao foi feito e nada e' reenviado sozinho: quem gravava
 *  le que nada foi salvo; quem lia, que precisa entrar de novo. */
export const SESSAO_EXPIRADA_GRAVACAO = "Sessão expirada: nada foi salvo. Entre novamente e repita a ação.";
export const SESSAO_EXPIRADA_LEITURA = "Sessão expirada: entre novamente para continuar.";
/** A frase do 403 de CSRF velho: a pessoa entrou de novo em outra aba, o cookie desta aba ja' e' da sessao nova e o token
 *  ainda era o antigo. O token novo ja' foi lido; o ato nao foi feito e nao e' reenviado sozinho. */
export const SESSAO_RENOVADA = "A sessão foi renovada em outra aba: nada foi salvo. Repita a ação.";
// o texto do 403 do servidor (api_auth.exigir_csrf)
const CSRF_RECUSADO = "CSRF token ausente ou inválido";

// O FastAPI manda `detail` como string nos nossos HTTPException, mas como LISTA de
// objetos {loc, msg, ...} quando a validacao do Pydantic falha (ex.: campo obrigatorio
// em branco). Sem normalizar, a lista virava "[object Object]" na tela.
function mensagemErro(corpo: any, padrao: string, status = 0): string {
  const detail = corpo?.detail;
  // B-09 (10/10/2026): "Permissão necessária: editar_cadastros" e' codigo interno; quem so' consulta le o porque
  if (status === 403 && typeof detail === "string" && detail.startsWith("Permissão necessária")) {
    return "Seu perfil só consulta esta tela: a ação é da engenharia ou da administração.";
  }
  if (typeof detail === "string") return detail;
  if (typeof detail?.mensagem === "string") return detail.mensagem;      // detail estruturado (envio reservado)
  if (Array.isArray(detail)) {
    const itens = detail.map((e: any) => {
      const campo = Array.isArray(e?.loc) ? e.loc[e.loc.length - 1] : undefined;
      return campo ? `${campo} (${e?.msg})` : e?.msg;
    }).filter(Boolean);
    if (itens.length) return `Campos obrigatórios ausentes ou inválidos: ${itens.join("; ")}`;
  }
  return padrao;
}

// Sem `detail`, o fallback era o `r.statusText` cru: "Bad Gateway", "Service
// Unavailable", "Forbidden" — ingles tecnico do protocolo no meio de uma tela em
// portugues, e que nao diz o que fazer. A FAIXA do status ja diz o suficiente e e' a
// unica coisa confiavel aqui (proxy e servidor de arquivos respondem sem corpo): 5xx
// e' do lado do servidor e insistir costuma resolver; 4xx e' do pedido, e insistir
// nao resolve — por isso o codigo aparece, para quem for reportar ter o que dizer.
function padraoDoStatus(status: number): string {
  if (status >= 500) return "Servidor indisponível — tente novamente em instantes.";
  return `Pedido recusado (código ${status}).`;
}

// `fetch` so' REJEITA quando a requisicao nem chegou (rede caida, servidor fora, DNS,
// CORS): o erro nativo e' um TypeError com mensagem em ingles que as telas jogavam na
// tela via `String(e)`. Vira `ApiErro` com status 0 — nao ha resposta HTTP, e nenhum
// status real e' 0 — para as telas tratarem a falha de rede como qualquer outra.
// O pedido leva junto a geracao da sessao em que saiu (ver `geracao`).
interface Resposta { r: Response; geracao: number }

/** O tempo limite de um pedido que depende de fonte externa (#1007: o RM, o SIGA): passado `ms`, o pedido e' cancelado e
 *  a tela recebe `mensagem` (uma frase, o motivo em palavras da pessoa) num `ApiErro` de status 0 com o corpo
 *  `{ codigo: TEMPO_ESGOTADO }`, para mostrar a <Falha> com "Tentar novamente" no lugar da espera sem explicacao. */
export interface LimiteDoPedido { ms: number; mensagem: string }
export const TEMPO_ESGOTADO = "TEMPO_ESGOTADO";

async function pedir(caminho: string, init: RequestInit, limite?: LimiteDoPedido): Promise<Resposta> {
  const minha = geracao;
  // a gravacao apaga a memoria das listas (memoria.ts) antes de sair e, no fim, depois de voltar, de' certo ou nao
  const grava = mudaListas(caminho, init.method);
  if (grava) esquecer();
  const corte = limite ? new AbortController() : null;
  let esgotou = false;
  const relogio = corte && limite ? setTimeout(() => { esgotou = true; corte.abort(); }, limite.ms) : undefined;
  // o cancelamento de quem chamou continua valendo junto com o do tempo limite
  if (corte && init.signal) {
    if (init.signal.aborted) corte.abort();
    else init.signal.addEventListener("abort", () => corte.abort(), { once: true });
  }
  try {
    // #1044: o pedido conta para o tempo de abertura da tela (velocidade.ts)
    return { r: await contarPedido(buscar(caminho, corte ? { ...init, signal: corte.signal } : init)), geracao: minha };
  } catch {
    if (esgotou && limite) throw new ApiErro(0, limite.mensagem, { codigo: TEMPO_ESGOTADO });
    throw await porqueNaoFoi(init.body);
  } finally {
    clearTimeout(relogio);
    if (grava) esquecer();
  }
}

/** O pedido que nao saiu: a rede, ou um arquivo dele que o navegador nao le' mais. */
async function porqueNaoFoi(corpo: unknown): Promise<Error> {
  const arquivos = corpo instanceof FormData ? [...corpo.values()].filter(v => v instanceof File) : [];
  const mudou = await Promise.all(arquivos.map(f => f.slice(0, 1).arrayBuffer().then(() => false, e => e instanceof DOMException)));
  const nomes = arquivos.filter((_, i) => mudou[i]).map(f => f.name);
  if (nomes.length === 0) return new ApiErro(0, SEM_CONEXAO);
  // o arquivo unico a pessoa sabe qual e', e a ficha dele ja' diz o nome
  return new RecusaDaTela(arquivos.length === 1 ? ARQUIVO_MUDOU
    : nomes.length === 1 ? `O arquivo ${nomes[0]} mudou no computador depois de escolhido. Escolha-o de novo.`
    : `Os arquivos ${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)} mudaram no computador depois de escolhidos. Escolha-os de novo.`);
}

/** O `ApiErro` de uma resposta recusada. O 401 de sessao avisa a janela "Sessao expirada" e leva a frase geral; o 403 de
 *  CSRF velho le o token da sessao nova. */
async function erroDaResposta(caminho: string, { r, geracao: doPedido }: Resposta, metodo: string): Promise<ApiErro> {
  const corpo = await r.json().catch(() => ({}));
  const retry = lerRetryAfter(r.headers?.get?.("Retry-After") ?? null);
  if (r.status === 401) esquecer();
  const comAviso = !SEM_AVISO_DE_SESSAO.has(caminhoSemBusca(caminho));
  if (r.status === 401 && comAviso) {
    // 401 de um pedido que saiu antes de a pessoa entrar de novo: a sessao dele ja' acabou e a nova esta' valendo
    if (doPedido === geracao) avisarSessaoExpirada();
    const leitura = metodo === "GET" || metodo === "HEAD";
    return new ApiErro(401, leitura ? SESSAO_EXPIRADA_LEITURA : SESSAO_EXPIRADA_GRAVACAO, corpo?.detail, retry);
  }
  if (r.status === 403 && comAviso && corpo?.detail === CSRF_RECUSADO) {
    await renovarCsrf(doPedido);
    return new ApiErro(403, SESSAO_RENOVADA, corpo?.detail, retry);
  }
  return new ApiErro(r.status, mensagemErro(corpo, padraoDoStatus(r.status), r.status), corpo?.detail, retry);
}

/** O 403 de CSRF velho: a sessao do cookie e' outra que a do token (a pessoa entrou de novo em outra aba, e esta aba nao
 *  tinha a janela aberta). Pergunta quem esta' logado: a mesma pessoa leva o token novo; outra pessoa recarrega a pagina,
 *  no mesmo endereco, com a sessao dela (docs/adr/0022). Se o token ja' mudou desde o pedido, nao ha' o que ler. */
async function renovarCsrf(doPedido: number): Promise<void> {
  if (doPedido !== geracao) return;
  let eu: { id?: number; csrf?: string } | null = null;
  try {
    const r = await fetch("/api/auth/eu", { credentials: "include" });
    if (r.ok) eu = await r.json();
  } catch { /* sem resposta: a pessoa repete e o proximo pedido decide */ }
  if (!eu || doPedido !== geracao) return;
  if (pessoaDaSessao != null && eu.id !== pessoaDaSessao) { window.location.reload(); return; }
  if (eu.csrf) setCsrf(eu.csrf);
}

/** O numero de um clique que grava (`X-Pedido`): o pedido que o navegador repete sozinho quando a conexao cai leva a resposta do
 *  primeiro, sem gravar de novo (backend/app/pedido_repetido.py). O `crypto.randomUUID` so' existe em https. */
export const novoPedido = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");

export async function api<T = unknown>(caminho: string, opts: RequestInit & { limite?: LimiteDoPedido } = {}): Promise<T> {
  const { limite, ...init } = opts;
  const grava = !["GET", "HEAD"].includes((opts.method ?? "GET").toUpperCase());
  const headers: Record<string, string> = { "Content-Type": "application/json", ...TELA, ...(grava && { "X-Pedido": novoPedido() }), ...(init.headers as any) };
  if (csrf) headers["X-CSRF-Token"] = csrf;
  const metodo = (opts.method ?? "GET").toUpperCase();
  const responder = async () => {
    const resposta = await pedir(caminho, { credentials: "include", ...init, headers }, limite);
    if (!resposta.r.ok) throw await erroDaResposta(caminho, resposta, metodo);
    return resposta.r;
  };
  return metodo === "GET" && ehDeLista(caminho) ? lerLista<T>(caminho, responder) : (await responder()).json();
}

/** #1044: a medida de abertura da tela para o log do servidor. Pedido que ninguem espera: fora da contagem dos pedidos da
 *  tela, sem a janela "Sessao expirada" no 401 e com a falha ignorada; `keepalive` o leva mesmo se a pagina for embora. */
export function enviarMedida(caminho: string, corpo: unknown): void {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...TELA };
  if (!csrf) return;
  headers["X-CSRF-Token"] = csrf;
  try {
    void fetch(caminho, { method: "POST", credentials: "include", keepalive: true, headers, body: JSON.stringify(corpo) })
      .catch(() => {});
  } catch { /* nada: a medida e' dispensavel */ }
}

/** POST de multipart (upload de PDF e leitura do PDF). Irmao de `api`, nao atalho.
 *
 * Nao da' para reaproveitar `api` aqui por um detalhe que falha em SILENCIO: o
 * `Content-Type` do multipart carrega o `boundary`, e quem o gera e' o navegador —
 * mas so' se o header NAO tiver sido declarado. O `"application/json"` fixo do `api`
 * substituiria esse header, o servidor nao acharia o boundary e o upload chegaria
 * como corpo ilegivel. Por isso este helper nao declara `Content-Type` nenhum.
 *
 * O resto e' identico, de proposito: mesmo cookie de sessao, mesmo header de CSRF
 * (o token vive na mesma variavel de modulo) e mesmo `ApiErro` com status + mensagem
 * pt-BR — a tela de certidoes exibe essa mensagem tal como o servidor a mandou
 * (arquivo recusado: 415/413/422).
 */
/** O envio dos arquivos (#1078): `enviados` e `total` em bytes, do corpo inteiro do pedido. */
export type ProgressoDoEnvio = { enviados: number; total: number };

export async function apiForm<T = unknown>(caminho: string, dados: FormData, aoProgresso?: (p: ProgressoDoEnvio) => void): Promise<T> {
  const headers: Record<string, string> = { ...TELA, "X-Pedido": novoPedido() };
  if (csrf) headers["X-CSRF-Token"] = csrf;
  const resposta = aoProgresso && typeof XMLHttpRequest !== "undefined"
    ? await pedirComProgresso(caminho, dados, headers, aoProgresso)
    : await pedir(caminho, { method: "POST", credentials: "include", body: dados, headers });
  if (!resposta.r.ok) throw await erroDaResposta(caminho, resposta, "POST");
  return resposta.r.json();
}

/** #1078: o POST de multipart que diz quanto ja' subiu (o `fetch` nao conta o envio). A resposta vira um `Response`,
 *  para a recusa passar pelo mesmo `erroDaResposta` do `pedir`. */
function pedirComProgresso(caminho: string, dados: FormData, headers: Record<string, string>,
  aoProgresso: (p: ProgressoDoEnvio) => void): Promise<Resposta> {
  const minha = geracao;
  esquecer();
  return contarPedido(new Promise<Resposta>((resolver, rejeitar) => {
    const x = new XMLHttpRequest();
    x.open("POST", caminho);
    x.withCredentials = true;
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = ev => { if (ev.lengthComputable) aoProgresso({ enviados: ev.loaded, total: ev.total }); };
    x.onload = () => {
      const h = new Headers();
      for (const linha of x.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
        const i = linha.indexOf(":");
        if (i > 0) h.append(linha.slice(0, i).trim(), linha.slice(i + 1).trim());
      }
      // 204/304 nao levam corpo no Response
      const corpo = x.status === 204 || x.status === 304 ? null : x.responseText;
      resolver({ r: new Response(corpo, { status: x.status, headers: h }), geracao: minha });
    };
    x.onerror = () => void porqueNaoFoi(dados).then(rejeitar);
    x.onabort = () => rejeitar(new ApiErro(0, SEM_CONEXAO));
    x.send(dados);
  })).finally(esquecer);
}

/** Quanto do arquivo ja' chegou, em bytes, ao baixar (o envio e' o `ProgressoDoEnvio`). */
export type ProgressoAoBaixar = { recebidos: number; total: number };
type AoChegar = (p: ProgressoAoBaixar) => void;

/** Download que pode ser recusado (issue #169: FRC desatualizada). Um `<a href>` abriria o JSON do erro no lugar da
 * tela; aqui a recusa vira `ApiErro` com a mensagem do servidor, e o arquivo baixa com o nome que o servidor deu, que a
 * funcao devolve ("Baixado: <nome>"). `aoProgresso` conta o que chega, quando o servidor diz o tamanho. Na tela, quem
 * baixa e' a peca `Baixar` (arquivosKit.tsx), que ja' traz o retorno do clique. `no-cache`: a carta e a FRC se montam de
 * novo no mesmo endereco, e o navegador, sem perguntar ao servidor, entregava a copia guardada da versao anterior. */
export async function baixarArquivo(caminho: string, nomePadrao: string, aoProgresso?: AoChegar): Promise<string> {
  return salvarResposta(caminho, "GET", await pedir(caminho, { credentials: "include", cache: "no-cache" }), nomePadrao, aoProgresso);
}

/** Igual a `baixarArquivo`, mas o arquivo nasce de um POST de multipart (ferramentas que recebem PDFs e devolvem um PDF). */
export async function baixarArquivoForm(caminho: string, dados: FormData, nomePadrao: string, aoProgresso?: AoChegar): Promise<string> {
  const headers: Record<string, string> = { ...TELA };
  if (csrf) headers["X-CSRF-Token"] = csrf;
  return salvarResposta(caminho, "POST", await pedir(caminho, { method: "POST", credentials: "include", body: dados, headers }), nomePadrao, aoProgresso);
}

/** Igual a `baixarArquivo`, mas o arquivo nasce de um POST com corpo JSON (a previa da carta da medicao, #953). */
export async function baixarArquivoJson(caminho: string, corpo: string, nomePadrao: string, aoProgresso?: AoChegar): Promise<string> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...TELA };
  if (csrf) headers["X-CSRF-Token"] = csrf;
  return salvarResposta(caminho, "POST", await pedir(caminho, { method: "POST", credentials: "include", body: corpo, headers }), nomePadrao, aoProgresso);
}

/** O nome do Content-Disposition; sem ele, ou com ele mal escrito, o que a tela deu. */
function nomeDaResposta(r: Response, nomePadrao: string): string {
  const disp = r.headers.get("Content-Disposition") ?? "";
  const utf8 = /filename\*=utf-8''([^;]+)/i.exec(disp);
  if (utf8) { try { return decodeURIComponent(utf8[1]); } catch { return nomePadrao; } }
  return /filename="?([^";]+)"?/i.exec(disp)?.[1] ?? nomePadrao;
}

/** O corpo inteiro, avisando a cada pedaco que chega. O Content-Length da resposta comprimida e' o do comprimido, e aqui o
 *  corpo ja' vem aberto: sem conta certa, sem porcentagem. */
async function lerCorpo(r: Response, aoProgresso?: AoChegar): Promise<Blob> {
  const total = r.headers.get("Content-Encoding") ? 0 : Number(r.headers.get("Content-Length"));
  if (!aoProgresso || !r.body || !(total > 0)) return r.blob();
  const leitor = r.body.getReader();
  const pedacos: Uint8Array<ArrayBuffer>[] = [];
  let recebidos = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) return new Blob(pedacos, { type: r.headers.get("Content-Type") ?? "" });
    pedacos.push(value);
    recebidos += value.byteLength;
    aoProgresso({ recebidos, total });
  }
}

/** O arquivo chegou inteiro, mas o navegador so' o salva com outro clique. Quem baixa pelo `useBaixar` poe o botao; nas outras telas, a
 *  frase diz o que fazer. */
export class ArquivoEsperaClique extends RecusaDaTela {
  nome: string;
  salvar: () => void;
  constructor(nome: string, salvar: () => void) {
    super("O arquivo chegou, mas o navegador só salva um por clique. Baixe-o de novo.");
    this.nome = nome;
    this.salvar = salvar;
  }
}

// O navegador deixa a pagina salvar um arquivo a cada toque da pessoa. Com dois a caminho na rede lenta, ele segura o segundo e nao diz
// nada a' tela, que anunciava "Baixado" para os dois.
let semToque = false;
if (typeof window !== "undefined") for (const x of ["pointerdown", "keydown", "click"]) window.addEventListener(x, () => { semToque = false; }, true);

async function salvarResposta(caminho: string, metodo: string, resposta: Resposta, nomePadrao: string, aoProgresso?: AoChegar): Promise<string> {
  const { r } = resposta;
  if (!r.ok) throw await erroDaResposta(caminho, resposta, metodo);
  const nome = nomeDaResposta(r, nomePadrao);
  let corpo: Blob;
  // a rede que cai com o arquivo a caminho rejeita a leitura com um TypeError em ingles; pela metade, nada se salva
  try { corpo = await lerCorpo(r, aoProgresso); } catch { throw new ApiErro(0, "A conexão caiu antes do fim do arquivo."); }
  const salvar = () => {
    const url = URL.createObjectURL(corpo);
    const a = document.createElement("a");
    a.href = url; a.download = nome;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);     // Firefox e Safari cancelam se revogar ja' no clique
    semToque = true;
  };
  if (semToque) throw new ArquivoEsperaClique(nome, salvar);
  salvar();
  return nome;
}

/** Texto de erro para a tela. `ApiErro` ja traz mensagem em portugues (inclusive a falha de rede, status 0), e a
 * `RecusaDaTela` tambem; qualquer outra coisa lancada (bug de codigo, erro nativo, `new Error`) nao pode vazar
 * "TypeError: ..." em ingles. */
export function mensagemDeErro(e: unknown): string {
  if (e instanceof ApiErro || e instanceof RecusaDaTela) return e.message;
  console.error(e);
  return "Algo deu errado. Tente de novo.";
}

/** A mensagem com ponto final, para a frase que continua depois dela: o `detail` do servidor costuma vir sem
 *  pontuacao ("Contrato não encontrado") e emendaria na frase seguinte. */
export function comPontoFinal(texto: string): string {
  const t = texto.trim();
  return t === "" || /[.!?…]$/.test(t) ? t : `${t}.`;
}

/** Os tempos limite das fontes externas (#1007). A sincronizacao com o RM espera o RM responder (cada chamada tem
 *  120 s no servidor e a rodada faz varias); o pedido de leitura do
 *  SIGA so' entra na fila do robo e responde logo, entao o limite dele e' curto. */
export const LIMITE_RM: LimiteDoPedido = {
  ms: 300_000,
  mensagem: "O RM não respondeu em 5 minutos. A rodada pode ter seguido no servidor: veja as rodadas antes de tentar de novo.",
};
export const LIMITE_SIGA: LimiteDoPedido = {
  ms: 30_000,
  mensagem: "O servidor não confirmou o pedido de leitura do SIGA em 30 segundos.",
};
