import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import JanelaDoDia, { esquecerPedidoDoDia, type Novidade } from "./JanelaDoDia";

// A janela do primeiro acesso do dia (#957, P18): o servidor decide se mostra e conta o acesso; a tela pede uma vez por
// carga da pagina e lista cada novidade com o link para a medicao. Obras ficticias.
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const ONTEM = new Date(Date.now() - 26 * 3600_000).toISOString();
const ITENS: Novidade[] = [
  { tipo: "resposta", titulo: "Órgão respondeu", medicao_id: 71, contrato_id: 8, medicao: "9ª Medição", obra: "Obra Beta", quando: ONTEM },
  { tipo: "nota_emitida", titulo: "Nota emitida", medicao_id: 70, contrato_id: 7, medicao: "15ª Medição", obra: "Obra Exemplo", quando: ONTEM },
];

function montar(resposta: unknown) {
  api.mockResolvedValue(resposta);
  const ir = vi.fn();
  render(<JanelaDoDia ir={ir} />);
  return ir;
}

describe("JanelaDoDia", () => {
  afterEach(() => { cleanup(); api.mockReset(); esquecerPedidoDoDia(); });

  it("no primeiro acesso do dia lista o que entrou, cada item leva a' medicao", async () => {
    const ir = montar({ mostrar: true, desde: ONTEM, itens: ITENS });
    const janela = await screen.findByRole("dialog", { name: "Desde o seu último acesso" });
    expect(api).toHaveBeenCalledWith("/api/inicio/janela-do-dia", { method: "POST" });
    const lista = within(janela).getByRole("list", { name: "O que entrou em Ações pendentes" });
    expect(within(lista).getAllByRole("listitem")).toHaveLength(2);
    expect(within(lista).getByText("Obra Beta · 9ª Medição", { exact: false })).toBeTruthy();
    const link = within(lista).getByRole("link", { name: "Órgão respondeu" });
    expect(link.getAttribute("href")).toBe("/obras/8/medicoes/71#respostas");
    fireEvent.click(link);
    expect(ir).toHaveBeenCalledWith({ tela: "medicao", obra: 8, id: 71 }, { secao: "respostas" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("o servidor diz que nao mostra: nada aparece", async () => {
    montar({ mostrar: false, desde: ONTEM, itens: [] });
    await Promise.resolve();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("montada de novo na mesma carga, nao pede outra vez (o pedido conta o acesso)", async () => {
    montar({ mostrar: true, desde: ONTEM, itens: ITENS });
    await screen.findByRole("dialog");
    cleanup();
    render(<JanelaDoDia ir={vi.fn()} />);
    await screen.findByRole("dialog");
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("'Entendi' fecha", async () => {
    montar({ mostrar: true, desde: ONTEM, itens: ITENS });
    const janela = await screen.findByRole("dialog");
    fireEvent.click(within(janela).getByRole("button", { name: "Entendi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
