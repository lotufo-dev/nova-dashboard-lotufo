import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
    const tirar = vi.spyOn(document.documentElement.style, "removeProperty");
    await act(async () => { arquivo.chegar(); });
    expect(await screen.findByRole("heading", { name: "Âncoras de exemplo" })).toBeTruthy();
    expect(daRaiz()).toBe("0s");                      // o jsdom nao anima: a espera conta como visivel
    expect(tirar).not.toHaveBeenCalled();
    await waitFor(() => expect(daRaiz()).toBe(""), { timeout: FOLGA_MS * 10 });
  });
});
