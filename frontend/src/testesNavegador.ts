// O que o jsdom nao tem e o navegador tem, para os testes passarem pelo caminho de verdade das pecas (04/12/2026,
// primeira revisao da frente 0a): a <dialog> modal. showModal() abre e empilha; close() fecha e dispara "close"; o Esc
// (keydown que ninguem cancelou) dispara "cancel" na janela de cima e, se o "cancel" nao for cancelado, fecha. O foco
// preso dentro da janela e' do navegador e nao e' simulado. O "close" aqui e' sincrono; o navegador o dispara depois
// (teste que depende disso troca o close, como o de reabrir a Janela do kit).
import { afterEach } from "vitest";
import { esquecerTudo } from "./rascunho";
import { TEMPO_DE_VER } from "./tempoDeVer";

// o clique que manda e-mail espera a pessoa ver o e-mail; quem prova essa espera a liga (tempoDeVer.test.tsx)
TEMPO_DE_VER.ms = 0;

// cada teste abre uma pagina nova: o e-mail escrito num nao volta no seguinte
if (typeof window !== "undefined") afterEach(() => { esquecerTudo(); TEMPO_DE_VER.ms = 0; });

if (typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal !== "function") {
  const modais: HTMLDialogElement[] = [];
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    if (this.hasAttribute("open")) throw new DOMException("A janela já está aberta", "InvalidStateError");
    if (!this.isConnected) throw new DOMException("A janela não está no documento", "InvalidStateError");
    this.setAttribute("open", "");
    modais.push(this);
  };
  HTMLDialogElement.prototype.show = function show(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement, valor?: string) {
    if (!this.hasAttribute("open")) return;
    if (valor !== undefined) this.returnValue = valor;
    this.removeAttribute("open");
    const i = modais.indexOf(this);
    if (i >= 0) modais.splice(i, 1);
    this.dispatchEvent(new Event("close"));
  };
  document.addEventListener("keydown", ev => {
    if (ev.key !== "Escape" || ev.defaultPrevented) return;
    const cima = [...modais].reverse().find(d => d.isConnected && d.hasAttribute("open"));
    if (!cima) return;
    const cancel = new Event("cancel", { cancelable: true });
    cima.dispatchEvent(cancel);
    if (!cancel.defaultPrevented) cima.close();
  });
}
