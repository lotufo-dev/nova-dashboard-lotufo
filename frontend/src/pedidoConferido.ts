import { useCallback, useEffect, useId, useRef } from "react";
import { api, ApiErro, comPontoFinal, mensagemDeErro, novoPedido, RecusaDaTela, SEM_CONEXAO, semResposta } from "./api";
import { useAvisarQuemSaiu, useHaQuemLeia, useMensagem, useRetirarMensagem, type Recado } from "./mensagemFlutuante";

// O pedido que grava e cuja resposta se perde (a rede cai, e o servidor pode ter gravado). Quem diz se ele entrou e' o servidor: a
// tela pergunta na hora e, com ele ainda fora, de novo ate' ele responder. Entrou: o ato termina como se a resposta tivesse
// chegado. Enquanto ninguem respondeu, a duvida fica, e o clique seguinte pergunta antes de gravar outra vez.

/** Le o servidor e devolve o que este pedido gravou, ou nada, se nao esta' la'. Vale so' o registro igual a tudo o que se mandou
 *  (valor, datas, textos, arquivo) e que nao estava la' antes do clique: o que outra pessoa registrou nao e' este. */
export type Entrou<T> = () => Promise<T | null | undefined>;

export type FimDoPedido<T> = {
  /** O que se grava (a rota, em geral), quando a tela tem mais de um ato: cada um tem a sua duvida. */
  ato?: string;
  /** O corpo do pedido. Outro conteudo no mesmo ato e' a correcao do primeiro, e vai de verdade: o servidor grava ou recusa. */
  leva?: string | FormData;
  /** O fim do ato, com o que o servidor tem: na hora, ou quando ele voltar a responder. `aberto`: o formulario do clique continua na
   *  tela (o que a pessoa ja' fechou nao fecha o que ela abriu depois, nem leva o foco dela). */
  feito?: (r: T, aberto: boolean) => unknown;
  /** Troca o motivo que esta' na tela pelo que se soube depois; "" o tira. */
  dizer?: (motivo: string) => void;
  /** `feito` fecha ou troca o que a pessoa preenche: quem ja' mexe nele quando o servidor volta nao o perde. `dizer` conta que o
   *  primeiro entrou, e `feito` espera o clique seguinte ou o formulario se fechar. */
  formulario?: boolean;
  /** A tentativa de antes entrou, e o que mudou depois nao: isto e' o que ela gravou, para a tela dar o caminho ate' la'. Vem antes do
   *  `dizer` e da recusa da correcao que falam dela. */
  jaEntrou?: (r: T) => void;
  /** Onde se preenche, quando nao e' onde se clica (a janela de confirmacao se fecha na recusa). */
  lugar?: Element | null;
  /** O ato, para quem ja' saiu da tela; lido na hora da recusa. */
  recado?: () => Recado;
  /** A pessoa desistiu: ninguem pergunta mais. */
  desistiu?: AbortSignal;
};

export const JA_ENTROU = "A primeira tentativa entrou, com os dados de antes. O que mudou depois ainda não foi salvo.";
/** O tom do motivo na tela: o que entrou nao e' falha. */
export const tomDaRecusa = (motivo: unknown) => (motivo === JA_ENTROU ? "alerta" as const : "ruim" as const);
export const NAO_ENTROU = "A conexão caiu antes de o pedido chegar ao servidor: nada foi feito. Tente novamente.";
/** O pedido chegou inteiro, e o servidor pode ainda estar lendo o arquivo: repetir gravaria duas vezes. */
export const AINDA_NAO = "O arquivo foi enviado, e o servidor ainda não mostra este registro. Confira antes de repetir.";
const chegou = (recusa: unknown) => recusa instanceof ApiErro && semResposta(recusa) && !!recusa.corpo?.entregue;

const AS_DUAS = { titulo: "A tentativa anterior também foi registrada", texto: "Ficaram as duas, a de antes da correção e a de agora: confira qual deve valer.",
  tom: "alerta", permanente: true } as const;

/** De quanto em quanto tempo se pergunta: de segundo em segundo no comeco, cada vez mais espacado depois. */
export const MS_PERGUNTA = 1000;
const espera = (vez: number) => MS_PERGUNTA * Math.min(Math.max(1, vez / 10), 30);
const dormir = (ms: number) => new Promise<void>(r => { setTimeout(r, ms); });
/** Quantas vezes o servidor diz que nao esta' la' antes de valer (ele pode ainda estar lendo o que recebeu). */
export const NEGATIVAS = 10;
/** Quando se para de perguntar: por uns dois minutos ele disse que nao, ou por umas duas horas nao respondeu. */
const NEGATIVAS_NO_FIM = 50, PERGUNTAS = 400;
/** Onde mora o que se preenche, e como se sabe que a pessoa voltou a ele. O clique so' num botao (o X do arquivo, a opcao da lista): num
 *  texto ou num campo, nada mudou ainda. O colar entra porque o `CampoValor` o trata, e o navegador nao manda o "input" dele. */
const FORMULARIO = "dialog, form, .k-cartao", MEXER = ["input", "change", "click", "drop", "paste"], BOTAO = "button, [role=button], [role=option]";

type Duvida = { ato: string; leva: string; entrou: Entrou<unknown>; fim: FimDoPedido<unknown>; lugar: Node; recusa: unknown; achado?: unknown;
  /** a tentativa anterior, com outro conteudo e tambem sem resposta */
  antes?: Duvida; mexeu: boolean; parar: () => void };

/** O corpo de um pedido, para comparar com o de outro. */
export const conteudo = (leva: string | FormData = "") => (typeof leva === "string" ? leva
  : JSON.stringify([...leva].map(([k, v]) => [k, typeof v === "string" ? v : [v.name, v.size, v.lastModified]])));
/** A pergunta falhou, mas vale a pena repetir: a rede, a sessao que venceu, o servidor ocupado. */
const passageiro = (e: ApiErro) => e.status >= 500 || [0, 401, 408, 429].includes(e.status);
const comChave = (recado: Recado, chave: string): Recado => (typeof recado === "function" ? e => ({ ...recado(e), chave }) : { ...recado, chave });
/** Das tentativas sem resposta, a que entrou: esta ou, com outro conteudo, uma de antes dela. O mesmo registro que responde pelas duas
 *  e' o da de antes: o que mudou nao esta' nele. */
async function aQueEntrou(d: Duvida): Promise<Duvida | undefined> {
  // o que ja' se achou nao se pergunta de novo: o arquivo pode ter mudado no computador, e ai' nada mais se acharia igual.
  // so' a falha do servidor deixa a pergunta sem resposta, ou o arquivo que mudou, quando perguntar e' manda'-lo de novo
  const achado = d.achado ?? await d.entrou().catch((e: unknown) => { if (e instanceof ApiErro || e instanceof RecusaDaTela) throw e; return null; });
  const antes = d.antes && await aQueEntrou(d.antes);
  if (!achado || (antes && JSON.stringify(antes.achado) === JSON.stringify(achado))) return antes;
  d.achado = achado;
  return d;
}

export function usePedidoConferido(): <T>(pedido: () => Promise<T>, entrou?: Entrou<T>, fim?: FimDoPedido<T>) => Promise<T> {
  const avisarQuemSaiu = useAvisarQuemSaiu(), retirar = useRetirarMensagem(), mostrar = useMensagem(), haQuemLeia = useHaQuemLeia(), id = useId();
  const duvidas = useRef(new Map<string, Duvida>()), naTela = useRef(false);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);

  const terminar = useCallback(async <T,>(ato: string, fim: FimDoPedido<T>, lugar: Node, r: T) => {
    duvidas.current.delete(ato);
    try { await fim.feito?.(r, naTela.current && lugar.isConnected); } catch { /* o ato esta' feito: a releitura que falha tem o aviso dela */ }
  }, []);

  /** `contada`: quem corrige ja' sabe que esta entrou. */
  const vigiar = useCallback(async function vigiar(d: Duvida, contada = false): Promise<void> {
    const { ato, lugar, fim: { dizer, recado, formulario, desistiu, jaEntrou } } = d;
    const mexer = (ev: Event) => { if (ev.type !== "click" || (ev.target as Element).closest?.(BOTAO)) d.mexeu = true; };
    let viva = !desistiu?.aborted;
    d.parar = () => { viva = false; for (const x of MEXER) lugar.removeEventListener(x, mexer, true); };
    if (!viva) return;
    desistiu?.addEventListener("abort", () => { if (viva) { d.parar(); duvidas.current.delete(ato); } });
    for (const x of MEXER) lugar.addEventListener(x, mexer, true);
    duvidas.current.set(ato, d);
    for (let vez = 1, nao = 0; !d.achado; vez += 1) {
      await dormir(espera(vez));
      if (!viva || !(naTela.current || haQuemLeia())) return;
      let motivo = "", basta = vez === PERGUNTAS, primeira: Duvida | undefined;
      try {
        const quem = await aQueEntrou(d);
        if (quem !== d) nao += 1;
        basta ||= nao === NEGATIVAS_NO_FIM;
        if (nao === NEGATIVAS) { primeira = quem; motivo = quem ? JA_ENTROU : chegou(d.recusa) ? AINDA_NAO : NAO_ENTROU; }
      } catch (e) {
        const recusa = e as ApiErro;
        if (!passageiro(recusa)) motivo = mensagemDeErro(e);
        basta ||= !!motivo || (recusa.status === 401 && !naTela.current);       // quem saiu da tela sem sessao nao volta a ela
      }
      if (!viva) return;                          // o clique seguinte ja' cuida dela
      if (primeira) jaEntrou?.(primeira.achado);
      if (motivo && !(recado && avisarQuemSaiu(motivo === AINDA_NAO ? new ApiErro(0, motivo) : new RecusaDaTela(motivo), comChave(recado(), id + ato)))) dizer?.(motivo);
      if (d.achado) break;
      if (primeira || basta) d.parar();
      if (primeira) return vigiar({ ...primeira, mexeu: true }, true);
      if (basta) return;
    }
    if (formulario && d.mexeu) {
      if (!contada && naTela.current && lugar.isConnected) { jaEntrou?.(d.achado); dizer?.(JA_ENTROU); }
      while (viva && naTela.current && lugar.isConnected) await dormir(MS_PERGUNTA);
    }
    if (!viva) return;
    d.parar();
    if (!contada) { retirar(id + ato); dizer?.(""); }
    await terminar(ato, d.fim, lugar, d.achado);
  }, [avisarQuemSaiu, haQuemLeia, id, retirar, terminar]);

  /** A correcao entrou, e a tentativa de antes dela, que ficou sem resposta, pode ter entrado tambem: sao dois registros, e a tela so'
   *  falaria do segundo. O mesmo registro que responde pelas duas e' um so'. */
  const falarDaDeAntes = useCallback(async (antes: Duvida, entrou: Entrou<unknown>, onde?: string) => {
    try {
      const velha = await aQueEntrou(antes), nova = velha && await entrou();
      if (nova && JSON.stringify(velha.achado) !== JSON.stringify(nova)) mostrar({ ...AS_DUAS, texto: `${onde ? `${onde}. ` : ""}${AS_DUAS.texto}` });
    } catch { /* sem resposta outra vez: o que se corrigiu esta' gravado */ }
  }, [mostrar]);

  return useCallback(async <T,>(pedido: () => Promise<T>, entrou?: Entrou<T>, fim: FimDoPedido<T> = {}): Promise<T> => {
    const ato = fim.ato ?? "", leva = conteudo(fim.leva), lugar = fim.lugar ?? document.activeElement?.closest(FORMULARIO) ?? document;
    const antes = duvidas.current.get(ato), mesmo = antes?.leva === leva;
    const terminou = async (r: T) => { await terminar(ato, fim, lugar, r); return r; };
    /** Sem resposta nem do pedido nem da pergunta, nao se diz que nao deu, e sim que nao se sabe. */
    const recusar = (e: unknown, sabe: boolean) => {
      const recado = fim.recado?.();
      if (recado) avisarQuemSaiu(e, comChave(recado, id + ato));
      const se = typeof recado === "object" && !sabe && mensagemDeErro(e) === SEM_CONEXAO && recado.se;
      return se ? new ApiErro(0, `Não foi possível confirmar ${se}. ${SEM_CONEXAO}`) : e;
    };
    const anterior = mesmo ? antes?.antes : antes;            // com outro conteudo
    antes?.parar();
    if (antes && mesmo) {
      // quem nao responde nao diz que nao entrou: nada se grava, e a duvida fica
      try { if (!antes.achado) await aQueEntrou(antes); } catch (e) {
        antes.mexeu = false;                      // o conteudo e' o mesmo: ninguem corrigiu nada
        void vigiar(antes);
        throw semResposta(e) ? antes.recusa : recusar(e, true);
      }
      if (antes.achado) return terminou(antes.achado as T);
    }
    let r: T;
    try { r = await pedido(); } catch (e) {
      const caiu = semResposta(e);
      if (!entrou || (!caiu && !antes)) throw recusar(e, false);
      const esta: Duvida = { ato, leva, entrou, fim: fim as FimDoPedido<unknown>, lugar, recusa: e, antes: anterior, mexeu: false, parar: () => {} };
      let quem: Duvida | undefined, sabe = true, erro = e;
      try { quem = await aQueEntrou(esta); } catch { sabe = false; }
      if (quem === esta) return terminou(esta.achado as T);
      // o servidor recusou a correcao, e o motivo pode ser a de antes, que entrou
      if (quem) fim.jaEntrou?.(quem.achado as T);
      if (!caiu && quem && e instanceof ApiErro) erro = new ApiErro(e.status, `${comPontoFinal(e.message)} ${JA_ENTROU}`, e.corpo, e.retryAfter);
      esta.recusa = recusar(erro, sabe);
      if (caiu) void vigiar(esta);
      else if (quem) void vigiar({ ...quem, mexeu: true }, true);
      else if (anterior && e instanceof ApiErro && passageiro(e)) void vigiar({ ...anterior, mexeu: true });
      throw esta.recusa;
    }
    if (anterior && entrou) {
      const recado = fim.recado?.();
      void falarDaDeAntes(anterior, entrou, typeof recado === "object" ? recado.onde : undefined);
    }
    return terminou(r);
  }, [avisarQuemSaiu, falarDaDeAntes, id, terminar, vigiar]);
}

/** Para o POST cujo resultado nenhuma leitura mostra (a senha trocada, o que a licitacao era antes): sem resposta, o clique seguinte com
 *  o mesmo conteudo repete o mesmo pedido, e o servidor devolve o que ja' fez, sem fazer de novo (backend/app/pedido_repetido.py). */
export function useMesmoPedido(): <T>(caminho: string, leva: string) => Promise<T> {
  const duvida = useRef<{ de: string; numero: string } | null>(null);
  return useCallback(async <T,>(caminho: string, leva: string): Promise<T> => {
    const de = `${caminho} ${leva}`, numero = duvida.current?.de === de ? duvida.current.numero : novoPedido();
    duvida.current = null;
    try { return await api<T>(caminho, { method: "POST", body: leva, headers: { "X-Pedido": numero } }); } catch (e) {
      if (semResposta(e)) duvida.current = { de, numero };
      throw e;
    }
  }, []);
}

/** O nº do oficio que o servidor completou ("301" vira "CT-301-LT-2026", `oficios.canonico`) e' o que se digitou? */
export function mesmoOficio(digitado: string, canonico: string | null | undefined): boolean {
  const numeros = digitado.match(/\d+/g) ?? [], anos = numeros.filter(x => /^20\d{2}$/.test(x)), partes = (canonico ?? "").split("-");
  const numero = numeros.find(x => x.length <= 4 && !anos.includes(x));
  return numero ? Number(partes[1]) === Number(numero) && (!anos.length || partes.at(-1) === anos.at(-1)) : !canonico;
}

const limpo = (t: string | null | undefined) => (t ?? "").replace(/\r\n?/g, "\n").trim();
/** O texto que o servidor guarda e' o que se escreveu? Ele apara as pontas, e o formulario com arquivo leva outra quebra de linha. */
export const mesmoTexto = (escrito: string, guardado: string | null | undefined) => limpo(escrito) === limpo(guardado);

/** O arquivo que o servidor guarda e' este? Pelo conteudo, quando ele diz o sha256; senao, pelo nome e pelo tamanho. Sem arquivo dos
 *  dois lados, tambem e'. */
export async function mesmoArquivo(f: File | null, x: { nome?: string | null; tamanho?: number | null; sha256?: string | null }): Promise<boolean> {
  if (!f) return !x.sha256 && !x.nome;
  if (x.sha256 === undefined) return x.nome === f.name.slice(-200) && x.tamanho === f.size;
  if (!crypto.subtle) return !!x.sha256;                // sem https o navegador nao faz a conta: vale haver um arquivo
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()));
  return x.sha256 === Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
