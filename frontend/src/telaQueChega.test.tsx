import { act, cleanup, configure, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { FOLGA_MS } from "./velocidade";

// A tela cujo arquivo ainda nao chegou: o esqueleto da casa na area da pagina, e nao a caixa vazia. Dado ficticio.
const { api, arquivo } = vi.hoisted(() => {
  let chegar = () => {};
  const chegou = new Promise<void>(ok => { chegar = ok; });
  return { api: vi.fn(), arquivo: { chegou, chegar: () => chegar() } };
});
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));
// com a maquina cheia a tela passa do 1 s que a biblioteca espera
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 30_000 });
vi.mock("./AncorasDocusign", async () => { await arquivo.chegou; return { default: () => <h1>Âncoras de exemplo</h1> }; });

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

describe("a espera pelo arquivo da tela", () => {
  it("mostra o esqueleto e, quando a tela entra no lugar dele, o dela não some por outros 300 ms", async () => {
    api.mockImplementation(async (url: string) => url === "/api/auth/eu"
      ? { id: 1, nome: "Engenharia de Exemplo", email: "exemplo@exemplo.invalid", perfil: "engenharia", permissoes: [], csrf: "x" } : {});
    window.history.replaceState(null, "", "/ancoras-docusign");
    render(<App />);
    expect((await screen.findByText("Carregando a página…")).getAttribute("role")).toBe("status");
    const espera = document.querySelector("#conteudo > .k-cartao.k-esqueleto-espera[aria-busy=true]")!;
    expect(espera.querySelectorAll(".k-esqueleto").length).toBeGreaterThan(3);
    const daRaiz = () => document.documentElement.style.getPropertyValue("--k-espera-esqueleto");
    expect(daRaiz()).toBe("");
    // pela hora de cada escrita, e nao pelo valor lido agora: com a maquina cheia ele ja' saiu quando a tela aparece aqui
    const { style } = document.documentElement, escritas: { valor: string | null; em: number }[] = [];
    const [por, tirar] = [style.setProperty.bind(style), style.removeProperty.bind(style)];
    vi.spyOn(style, "setProperty").mockImplementation((nome, valor) => { escritas.push({ valor, em: performance.now() }); por(nome, valor); });
    vi.spyOn(style, "removeProperty").mockImplementation(nome => { escritas.push({ valor: null, em: performance.now() }); return tirar(nome); });
    await act(async () => { arquivo.chegar(); });
    expect(await screen.findByRole("heading", { name: "Âncoras de exemplo" })).toBeTruthy();
    await waitFor(() => expect(escritas.map(e => e.valor)).toEqual(["0s", null]));      // o jsdom nao anima: a espera conta como visivel
    expect(escritas[1].em - escritas[0].em).toBeGreaterThan(FOLGA_MS / 2);       // fica ate' os dados da tela chegarem
    expect(daRaiz()).toBe("");
  });
});
