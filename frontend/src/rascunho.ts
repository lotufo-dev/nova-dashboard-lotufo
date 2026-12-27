import { useEffect, useRef, useState } from "react";

// Guarda de rascunho (issue #27): o que se digitou ou anexou e ainda nao foi salvo nem enviado nao some sem a pessoa querer.
// Cada formulario declara `useRascunho(sujo)`, e quem o tiraria da tela pergunta antes: o roteador (`ir`, Voltar), os passos da
// medicao, o Esc e o X da `Janela` e o navegador (recarregar, fechar a aba). A `Janela` ve sozinha o que se digita nela; o arquivo
// escolhido, ela so' sabe pelo `useRascunho`. O e-mail (`guardarRascunho`) fica na memoria da pagina e volta como estava: por ele so'
// se pergunta antes de recarregar.

/** `janela`: digitado na janela aberta. `pagina`: segue na tela entre as abas da mesma pagina (a fila de certidoes). `recarga`: o arquivo
 *  que sobe segue no servidor para quem sai da tela, e so' o recarregar o corta. */
type Marca = "tela" | "janela" | "pagina" | "recarga";
const sujos = new Map<symbol, Marca>();
const guardados = new Map<string, unknown>();

export const AVISO_RASCUNHO = "Há alterações que ainda não foram salvas ou enviadas. Sair desta tela e perder o que foi digitado?";
export const AVISO_JANELA = "Fechar esta janela e perder o que foi preenchido?";

const marcado = (...de: Marca[]) => [...sujos.values()].some(m => de.includes(m));

/** `janela`: tambem o digitado na janela aberta. O `ir` nao o conta: com ela por cima, quem navega e' o ato dela, ja' feito.
 *  `mesmaPagina`: so' a aba muda, e o que e' da pagina inteira fica. */
type Saida = { janela?: boolean; mesmaPagina?: boolean };
export function haRascunho({ janela, mesmaPagina }: Saida = {}): boolean {
  return marcado("tela", ...(janela ? ["janela" as const] : []), ...(mesmaPagina ? [] : ["pagina" as const]));
}

/** Pergunta antes de sair da tela (ou do passo da medicao); sem rascunho, deixa passar sem perguntar. */
export function confirmarSaida(saida: Saida = {}): boolean {
  return !haRascunho(saida) || window.confirm(AVISO_RASCUNHO);
}

/** Recarregar a pagina perderia algo: o digitado, o arquivo que sobe ou o e-mail guardado. */
export const recarregarPerde = (): boolean => sujos.size + guardados.size > 0;

/** O mesmo para o que termina recarregando a pagina (Sair, entrar com outra conta): os guardados tambem se perdem. */
export function confirmarRecarga(): boolean {
  return !recarregarPerde() || window.confirm(AVISO_RASCUNHO);
}

// A saida ja' perguntada e que termina recarregando a pagina (Sair, na moldura): o recarregar nao pergunta de novo pela caixa do
// navegador.
let liberada = false;

/** O recarregar que vem a seguir ja' foi confirmado: a caixa "sair do site?" do navegador nao aparece. */
export function liberarSaida(): void { liberada = true; }

function antesDeFechar(ev: BeforeUnloadEvent) {
  if (liberada) return;
  ev.preventDefault();
  ev.returnValue = "";
}

function ouvirONavegador() {
  if (recarregarPerde()) window.addEventListener("beforeunload", antesDeFechar);
  else window.removeEventListener("beforeunload", antesDeFechar);
}

/** Marca o formulario como sujo enquanto `sujo` for verdadeiro; ao desmontar, solta a marca. */
export function useRascunho(sujo: boolean, de: Exclude<Marca, "recarga"> = "tela") {
  const id = useRef(Symbol("rascunho"));
  useEffect(() => {
    if (!sujo) return;
    const marca = id.current;
    sujos.set(marca, de);
    ouvirONavegador();
    return () => { sujos.delete(marca); ouvirONavegador(); };
  }, [sujo, de]);
}

/** O arquivo que comeca a subir: ate' se soltar, recarregar pergunta. Vai com o envio, e nao com a tela que o comecou: ele segue para
 *  quem ja' foi a outra. */
export function segurarRecarga(): () => void {
  const marca = Symbol("subindo");
  sujos.set(marca, "recarga");
  ouvirONavegador();
  return () => { sujos.delete(marca); ouvirONavegador(); };
}

/** As marcas de agora: a `Janela` as guarda ao abrir, e o que se sujou depois e' dela. */
export const marcasDeRascunho = (): Set<symbol> => new Set(sujos.keys());
export const sujouDepois = (antes: Set<symbol>): boolean => [...sujos].some(([m, de]) => de !== "recarga" && !antes.has(m));

// A chave do que se guarda pode ser mais de uma, separadas por espaco: o e-mail da nota e' de todas as medicoes que ele leva, e se
// guarda, se acha e se esquece por qualquer uma delas.
const chavesDe = (chave: string) => chave.split(" ");
/** O e-mail da nota destas medicoes; a primeira e' a da pagina. */
export const rascunhoDaNota = (medicoes: number[]): string => [...new Set(medicoes)].map(id => `nota:${id}`).join(" ");
/** Um campo que acompanha o guardado (o no do oficio, a justificativa) e se esquece com ele. */
export const parteDoRascunho = (chave: string, parte: string): string => chavesDe(chave).map(k => `${k}/${parte}`).join(" ");

/** O que a pessoa escreveu sai da tela (outro passo, a janela que fecha) e volta como estava. `undefined`: nao ha' o que guardar. */
export function guardarRascunho(chave: string, valor: unknown): void {
  for (const k of chavesDe(chave)) if (valor === undefined) guardados.delete(k); else guardados.set(k, valor);
  ouvirONavegador();
}
/** Enviado ou descartado: esquece a chave e as partes dela ("nota:12" leva "nota:12/justificativa"). Devolve quem o traz de volta, para
 *  o ato que se desfaz. */
export function esquecerRascunho(chave: string): () => void {
  const foram = [...guardados].filter(([k]) => chavesDe(chave).some(c => k === c || k.startsWith(`${c}/`)));
  for (const [k] of foram) guardados.delete(k);
  ouvirONavegador();
  return () => { for (const [k, v] of foram) if (!guardados.has(k)) guardados.set(k, v); ouvirONavegador(); };
}
/** A pagina que recarrega comeca sem nada guardado (os testes, entre um e outro). */
export function esquecerTudo(): void { guardados.clear(); sujos.clear(); ouvirONavegador(); }
/** Tudo o que se guardou por estas chaves, sem repetir: dois e-mails que se juntaram podem ter, cada um, o seu. */
export const rascunhosGuardados = <T>(chave: string): T[] => [...new Set(chavesDe(chave).filter(k => guardados.has(k)).map(k => guardados.get(k) as T))];
export function rascunhoGuardado<T>(chave: string | undefined): T | undefined {
  return chave === undefined ? undefined : rascunhosGuardados<T>(chave)[0];
}
/** Um campo de texto que fica guardado com o e-mail que ele acompanha (a justificativa, o no do oficio). */
export function useGuardado(chave: string, inicial = ""): [string, (texto: string) => void] {
  const [texto, setTexto] = useState(() => rascunhoGuardado<string>(chave) ?? inicial);
  return [texto, novo => { setTexto(novo); guardarRascunho(chave, novo === inicial ? undefined : novo); }];
}
