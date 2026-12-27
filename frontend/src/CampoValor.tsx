import { useLayoutEffect, useRef, useState } from "react";
import ErroCampo from "./ErroCampo";
import { coladoParaBrl, digitosParaBrl, MAX_DIGITOS_VALOR } from "./formato";

// Campo unico de valor em dinheiro (issue #190): espelho (medicao e reajuste), nota manual e valor da medicao.
// Os digitos entram pela direita com 2 casas ("5000000" -> "50.000,00"); apagar tira o ultimo digito; colar
// "50.000,00", "50000,5" ou "50000" le em reais. O valor que sai e' o texto "50.000,00" (ou "" quando vazio),
// o mesmo formato que as telas ja' mandavam ao servidor.
// O valor que nao foi digitado aqui (o previsto, o lido da planilha, o ja' gravado) sai inteiro no primeiro digito ou sinal,
// esteja selecionado ou nao: sem isso os digitos entravam depois dele, e virava outro numero. A selecao so' mostra isso a'
// pessoa; o navegador pode desfaze-la depois do clique, por isso a regra nao depende dela.

const ERRO_COLADO = "Valor colado em formato inválido: use vírgula nos centavos, ex.: 1.234,56";
const ERRO_SO_SINAL = "Digite o valor depois do sinal";

const soDigitos = (texto: string) => texto.replace(/\D/g, "").replace(/^0+/, "");

type Resultado = string | null | { erro: true };   // `null`: a edicao nao entra; `erro`: formato que o servidor recusa

/** Um digito no fim, como caixa registradora. */
function acrescentar(antes: string, digito: string): Resultado {
  const digitos = soDigitos(antes + digito);
  if (digitos.length > MAX_DIGITOS_VALOR) return null;   // acima do teto do servidor: o digito nao entra
  return digitosParaBrl(digitos || "0");   // "0" digitado e' R$ 0,00 (glosa total), nao vazio (S3)
}

/** Texto inteiro em reais (colar, arrastar, preenchimento automatico, teclado que insere varios de uma vez). */
const emReais = (texto: string): Resultado => coladoParaBrl(texto) ?? { erro: true };

/** Novo texto do campo pelo TIPO da edicao (InputEvent.inputType), nao pela diferenca entre os textos (rodada 2
 *  da PR #193): o digito entra sempre no fim, apagar tira sempre um digito do fim, onde quer que esteja o cursor. */
function editar(antes: string, depois: string, tipo: string | undefined, dado: string | null): Resultado {
  if (tipo === "insertText" && dado !== null) {
    if (dado.length > 1) return emReais(dado);
    if (!/\d/.test(dado)) return null;   // letra, virgula ou ponto digitados: nao entram
    // o campo inteiro selecionado e substituido pelo digito: comeca do zero com ele
    return depois === dado ? acrescentar("", dado) : acrescentar(antes, dado);
  }
  if (tipo?.startsWith("delete")) {
    if (!depois) return "";   // tudo selecionado e apagado
    const digitos = soDigitos(antes).slice(0, -1);   // um digito so', com ou sem selecao parcial
    return digitos ? digitosParaBrl(digitos) : "";   // apagar ate' o fim volta a vazio
  }
  if (tipo?.startsWith("history")) return null;   // desfazer/refazer do navegador nao conhece o formato: recusa
  // colar ou arrastar: o texto que entrou substitui o campo (sem ele, o campo inteiro)
  if (tipo === "insertFromPaste" || tipo === "insertFromDrop") return emReais(dado || depois);
  // troca de texto, preenchimento automatico ou tipo desconhecido: o campo inteiro, em reais
  return depois ? emReais(depois) : "";
}

const SINAIS = ["-", "\u2212"];
const negativo = (texto: string) => SINAIS.includes(texto.charAt(0));
const semSinal = (texto: string) => (negativo(texto) ? texto.slice(1).trimStart() : texto);

/** Issue #589 (`comSinal`, so' o reajuste): o "-" digitado troca o sinal do valor, em qualquer ponto; colar
 *  "-1.234,56" entra negativo; o resto da edicao vale sobre os digitos, como sem sinal. O texto que sai leva o "-"
 *  na frente ("-1.234,56"), o formato que o servidor aceita no reajuste. Apagar todos os digitos volta a vazio. */
function editarComSinal(antes: string, depois: string, tipo: string | undefined, dado: string | null): Resultado {
  const neg = negativo(antes);
  if (tipo === "insertText" && dado !== null && SINAIS.includes(dado)) {
    if (depois === dado) return "-";   // o campo inteiro selecionado e substituido pelo sinal: comeca do zero com ele
    return neg ? semSinal(antes) : `-${semSinal(antes)}`;
  }
  const digitado = tipo === "insertText" && (dado?.length ?? 0) === 1;
  if (digitado || tipo?.startsWith("delete") || tipo?.startsWith("history")) {
    // um digito no fim ou apagar: vale sobre os digitos, e o sinal fica (apagar tudo volta a vazio)
    const r = editar(semSinal(antes), semSinal(depois), tipo, dado);
    return typeof r === "string" && r && neg ? `-${r}` : r;
  }
  // texto inteiro (colar, arrastar, preenchimento automatico): o sinal e' o do texto que entrou
  const texto = (tipo === "insertFromPaste" || tipo === "insertFromDrop" || tipo === "insertText" ? dado || depois : depois).trim();
  if (!texto) return "";
  const r = emReais(semSinal(texto));
  return typeof r === "string" && r && negativo(texto) ? `-${r}` : r;
}

export default function CampoValor({ id, name, value, onChange, className = "entrada--media entrada--num num",
  placeholder = "Ex.: 50.000,00…", required, autoFocus, comSinal = false, "aria-describedby": descrito, "aria-invalid": invalido, "aria-label": rotuloAria }: {
  id: string; name: string; value: string; onChange: (valor: string) => void;
  className?: string; placeholder?: string; required?: boolean; autoFocus?: boolean; comSinal?: boolean;
  // o Campo do kit (pecasKitCampos) liga a mensagem e a ajuda dele ao controle por estes dois
  "aria-describedby"?: string; "aria-invalid"?: boolean | "true" | "false";
  /** o campo sem <label> (celula da tabela de valores do espelho, #1084) */
  "aria-label"?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const tudoSelecionado = useRef(false);   // o campo inteiro estava selecionado quando a composicao comecou
  const [erro, setErro] = useState("");
  // o valor que mudou por fora (a leitura da planilha, "Usar o calculado") tira o aviso do que se colou antes
  const [doCampo, setDoCampo] = useState(value);
  if (value !== doCampo) { setDoCampo(value); setErro(""); }
  const digitado = useRef<string | null>(null);   // o ultimo valor que saiu deste campo
  const [, redesenhar] = useState(0);
  const deFora = () => value !== "" && value !== digitado.current;
  const selecionarSeDeFora = (el: HTMLInputElement) => { if (deFora()) el.select(); };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // enquanto houver erro, o formulario nao envia (validacao nativa): nada de gravar o valor antigo calado (C3)
    el.setCustomValidity(erro);
    // o cursor fica no fim: e' la' que o digito entra
    if (document.activeElement === el) { el.setSelectionRange(el.value.length, el.value.length); selecionarSeDeFora(el); }
  });
  const aplicar = (r: Resultado) => {
    if (r === null) { redesenhar(n => n + 1); return; }   // a tecla recusada tira a selecao: o efeito a refaz
    if (typeof r === "object") { setErro(ERRO_COLADO); return; }
    // issue #589: o sinal sozinho nao e' valor; o formulario nao envia ate' entrar o digito (ou o sinal sair)
    setErro(r === "-" ? ERRO_SO_SINAL : "");
    setDoCampo(r);
    digitado.current = r;
    onChange(r);
  };
  return (
    <>
      <input ref={ref} id={id} name={name} aria-label={rotuloAria} autoComplete="off" spellCheck={false} className={className} inputMode={comSinal ? "text" : "numeric"}
        placeholder={placeholder} required={required} autoFocus={autoFocus} value={value}
        aria-invalid={erro ? true : invalido} aria-describedby={[erro ? `${id}-erro` : "", descrito ?? ""].filter(Boolean).join(" ") || undefined}
        onFocus={ev => selecionarSeDeFora(ev.currentTarget)} onClick={ev => selecionarSeDeFora(ev.currentTarget)}
        onMouseUp={ev => { if (deFora()) ev.preventDefault(); }}   // num campo ja' selecionado, soltar o botao tiraria a selecao
        onChange={ev => {
          const nativo = ev.nativeEvent as Partial<InputEvent>;
          if (nativo.isComposing) return;   // composicao (IME): so' no fim dela
          const umaTecla = nativo.inputType === "insertText" && nativo.data?.length === 1;
          aplicar((comSinal ? editarComSinal : editar)(umaTecla && deFora() ? "" : value, ev.target.value, nativo.inputType, nativo.data ?? null));
        }}
        onCompositionStart={ev => {
          // teclado que manda numeros por composicao (Firefox Android + SwiftKey): o campo inteiro selecionado no
          // comeco dela e' substituido, como no insertText (gate Sol, rodada extra da PR #193)
          const el = ev.currentTarget;
          tudoSelecionado.current = el.selectionStart === 0 && el.selectionEnd === el.value.length;
        }}
        onCompositionEnd={ev => {
          const base = tudoSelecionado.current || deFora() ? "" : value;
          tudoSelecionado.current = false;
          if (ev.data) aplicar(ev.data.length === 1 ? (/\d/.test(ev.data) ? acrescentar(base, ev.data) : null) : emReais(ev.data));
        }}
        onPaste={ev => {
          // colar substitui o campo inteiro; texto que o servidor recusaria (ex.: "1234.56") nao entra e avisa
          ev.preventDefault();
          const colado = ev.clipboardData.getData("text");
          aplicar(comSinal ? editarComSinal(value, colado, "insertFromPaste", colado) : emReais(colado));
        }} />
      <ErroCampo id={`${id}-erro`} erro={erro} />
    </>
  );
}
