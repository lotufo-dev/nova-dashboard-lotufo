import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRascunho } from "./rascunho";
import { ir, quandoFoiPedida, useRota } from "./rota";

// O lugar de cada pagina do historico: o Voltar e o Avancar devolvem a rolagem quando a pagina tem altura para ela. O
// jsdom nao rola nem mede: `y` e `alto` fazem as vezes da janela (768 px de altura).
let y = 0;
let alto = 3000;
const FILA = "/medicoes", MEDICAO = { tela: "medicao", obra: 7, id: 723 } as const;

function Pagina({ sujo = false }: { sujo?: boolean }) {
  const { rota } = useRota();
  useRascunho(sujo);
  return <main>{rota.tela}</main>;
}
/** O navegador vai e volta no historico de verdade; o popstate chega depois. */
const andar = async (passo: "back" | "forward") => {
  const chegou = new Promise(ok => window.addEventListener("popstate", ok, { once: true }));
  await act(async () => { window.history[passo](); await chegou; });
};
/** O Voltar com os relogios parados (o do jsdom e' um deles): a URL ja' trocou quando o popstate chega. */
const voltarPara = (estado: unknown, url: string) => {
  window.history.replaceState(estado, "", url);
  act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
};
/** A lista chega: a pagina cresce e o DOM muda. */
const chegar = async (altura: number) => { alto = altura; await act(async () => { document.body.appendChild(document.createElement("i")); }); };

beforeEach(() => {
  y = 0; alto = 3000;
  sessionStorage.clear();
  window.history.replaceState(null, "", FILA);
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockImplementation(() => alto);
  vi.spyOn(window, "scrollTo").mockImplementation(((o: ScrollToOptions) => { y = o.top ?? 0; }) as typeof window.scrollTo);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

describe("o instante em que a pessoa pediu a tela", () => {
  it("o do clique e o do Voltar, cada um uma vez; o Voltar entre filtros da mesma tela não conta", async () => {
    render(<Pagina />);
    act(() => ir({ tela: "medicoes" }, { busca: { competencia: "2026-10" } }));
    await andar("back");
    expect(quandoFoiPedida()).toBeNull();
    const antes = performance.now();
    act(() => ir(MEDICAO));
    expect(quandoFoiPedida()).toBeGreaterThanOrEqual(antes);
    expect(quandoFoiPedida()).toBeNull();
    await andar("back");
    expect(quandoFoiPedida()).toBeGreaterThanOrEqual(antes);
  });
});

describe("o lugar na página ao Voltar e ao Avançar", () => {
  it("espera a lista chegar e devolve a linha em que a pessoa estava; o Avançar devolve o da outra página", async () => {
    render(<Pagina />);
    y = 900;
    act(() => ir(MEDICAO));
    expect(y).toBe(0);                     // a tela nova continua comecando do alto
    y = 250;
    alto = 800;                            // a lista ainda em esqueleto: nao ha' altura para o lugar
    await andar("back");
    expect(window.location.pathname).toBe(FILA);
    expect(y).not.toBe(900);
    await chegar(3000);
    expect(y).toBe(900);
    await andar("forward");
    expect(y).toBe(250);
  });

  it("com a lista já na tela, o lugar volta antes de o navegador pintar", async () => {
    render(<Pagina />);
    y = 900;
    act(() => ir(MEDICAO));
    await andar("back");
    expect(y).toBe(900);
  });

  it("a página que se monta em pedaços: o lugar vale até ela assentar, 2 s, e depois é da pessoa", async () => {
    render(<Pagina />);
    const fila = window.history.state;
    y = 900;
    act(() => ir(MEDICAO));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    voltarPara(fila, FILA);
    await chegar(3000);
    expect(y).toBe(900);
    const ancora = () => document.documentElement.style.getPropertyValue("overflow-anchor");
    expect(ancora()).toBe("none");
    y = 32;                                // o esqueleto saiu, a pagina encolheu e o navegador puxou a rolagem
    await chegar(3500);                    // e o bloco de cima chegou
    expect(y).toBe(900);
    vi.advanceTimersByTime(2_000);
    expect(ancora()).toBe("");
    y = 32;
    await chegar(3600);
    expect(y).toBe(32);
  });

  it("a lista que voltou menor (a linha saiu dela) fica no fim, não no alto", async () => {
    render(<Pagina />);
    y = 2232;                              // o fim da lista: 3000 px de pagina, 768 de janela
    act(() => ir(MEDICAO));
    alto = 800;
    await andar("back");
    await chegar(2910);
    expect(y).toBe(2142);
  });

  it.each(["wheel", "touchstart", "keydown", "mousedown"])("quem mexe antes (%s) fica onde está", async gesto => {
    render(<Pagina />);
    y = 900;
    act(() => ir(MEDICAO));
    alto = 800;
    await andar("back");
    window.dispatchEvent(new Event(gesto));
    y = 40;
    await chegar(3000);
    expect(y).toBe(40);
  });

  it("passados 10 s sem a lista, desiste", async () => {
    render(<Pagina />);
    const fila = window.history.state;
    y = 900;
    act(() => ir(MEDICAO));
    alto = 800;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    voltarPara(fila, FILA);
    vi.advanceTimersByTime(10_000);
    y = 0;
    await chegar(3000);
    expect(y).toBe(0);
  });

  it("Voltar duas vezes seguidas não troca o lugar da página do meio", async () => {
    render(<Pagina />);
    y = 900;
    act(() => ir({ tela: "obras" }));
    y = 600;
    act(() => ir(MEDICAO));
    alto = 800;
    await andar("back");                   // Obras, ainda em esqueleto
    await andar("back");                   // e ja' a Fila
    await chegar(3000);
    expect(y).toBe(900);
    await andar("forward");
    expect(y).toBe(600);
  });

  it("o endereço com âncora fica com a regra dele: o roteador não rola", async () => {
    render(<Pagina />);
    act(() => ir(MEDICAO, { secao: "passo-5" }));
    y = 700;
    act(() => ir({ tela: "obras" }));
    y = 5;
    await andar("back");
    expect(window.location.hash).toBe("#passo-5");
    await chegar(3001);
    expect(y).toBe(5);
  });

  it("recusar a saída com rascunho aberto deixa a página e o lugar como estavam", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { rerender } = render(<Pagina />);
    act(() => ir(MEDICAO));
    rerender(<Pagina sujo />);
    y = 333;
    await andar("back");
    expect(window.location.pathname).toBe("/obras/7/medicoes/723");
    await chegar(3001);
    expect(y).toBe(333);
  });

  it("o F5 volta ao mesmo lugar, e o Voltar depois dele também", async () => {
    render(<Pagina />);
    y = 900;
    act(() => ir(MEDICAO));
    y = 250;
    window.dispatchEvent(new Event("pagehide"));
    cleanup();
    vi.resetModules();                     // a pagina recarregada: nada do que estava na memoria
    const nova = await import("./rota");
    const PaginaNova = () => <main>{nova.useRota().rota.tela}</main>;
    y = 0;
    render(<PaginaNova />);
    await waitFor(() => expect(y).toBe(250));
    await andar("back");
    expect(y).toBe(900);
  });
});
