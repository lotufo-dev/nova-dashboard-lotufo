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

/** O mesmo para o que termina recarregando a pagina (Sair, entrar com outra conta): os guardados tambem se perdem. */
export function confirmarRecarga(): boolean {
  return (sujos.size === 0 && guardados.size === 0) || window.confirm(AVISO_RASCUNHO);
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
  if (sujos.size + guardados.size > 0) window.addEventListener("beforeunload", antesDeFechar);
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

/** O que a pessoa escreveu sai da tela (outro passo, a janela que fecha) e volta como estava. `undefined`: nao ha' o que guardar. */
export function guardarRascunho(chave: string, valor: unknown): void {
  if (valor === undefined) guardados.delete(chave); else guardados.set(chave, valor);
  ouvirONavegador();
}
/** Enviado ou descartado: esquece a chave e as que nascem dela ("nota:12" leva "nota:12/justificativa"). */
export function esquecerRascunho(chave: string): void {
  for (const k of guardados.keys()) if (k === chave || k.startsWith(`${chave}/`)) guardados.delete(k);
  ouvirONavegador();
}
/** A pagina que recarrega comeca sem nada guardado (os testes, entre um e outro). */
export function esquecerTudo(): void { guardados.clear(); sujos.clear(); ouvirONavegador(); }
export function rascunhoGuardado<T>(chave: string | undefined): T | undefined {
  return chave === undefined ? undefined : guardados.get(chave) as T | undefined;
}
/** Um campo de texto que fica guardado com o e-mail que ele acompanha (a justificativa, o no do oficio). */
export function useGuardado(chave: string, inicial = ""): [string, (texto: string) => void] {
  const [texto, setTexto] = useState(() => rascunhoGuardado<string>(chave) ?? inicial);
  return [texto, novo => { setTexto(novo); guardarRascunho(chave, novo === inicial ? undefined : novo); }];
}
