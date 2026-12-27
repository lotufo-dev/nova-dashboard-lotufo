import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Janela, { esquecerPedidoDoDia, type Novidade } from "./JanelaDoDia";
import { type Ir, ir as irPara, useRota } from "./rota";

// A janela do primeiro acesso do dia (#957, P18): o servidor decide se mostra e conta o acesso; a tela pede uma vez por
// carga da pagina e lista cada novidade com o link para a medicao. Obras ficticias.
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const ONTEM = new Date(Date.now() - 26 * 3600_000).toISOString();
const ITENS: Novidade[] = [
  { tipo: "resposta", titulo: "Órgão respondeu", medicao_id: 71, contrato_id: 8, medicao: "9ª Medição", obra: "Obra Beta", quando: ONTEM },
  { tipo: "nota_emitida", titulo: "Nota emitida", medicao_id: 70, contrato_id: 7, medicao: "15ª Medição", obra: "Obra Exemplo", quando: ONTEM },
];

const JanelaDoDia = (p: { ir: Ir; usuarioId: number }) => <Janela rota={useRota().rota} {...p} />;

function montar(resposta: unknown) {
  api.mockResolvedValue(resposta);
  const ir = vi.fn();
  render(<JanelaDoDia ir={ir} usuarioId={1} />);
  return ir;
}

describe("JanelaDoDia", () => {
  afterEach(() => { cleanup(); api.mockReset(); esquecerPedidoDoDia(); window.history.replaceState(null, "", "/"); });

  it("no primeiro acesso do dia lista o que entrou, cada item leva a' medicao", async () => {
    const ir = montar({ mostrar: true, desde: ONTEM, itens: ITENS });
    const janela = await screen.findByRole("dialog", { name: "Desde o seu último acesso" });
    expect(api).toHaveBeenCalledWith("/api/inicio/janela-do-dia", { method: "POST" });
    const lista = within(janela).getByRole("list", { name: "O que entrou em Ações pendentes" });
    expect(within(lista).getAllByRole("listitem")).toHaveLength(2);
    expect(within(lista).getByText("Obra Beta · 9ª Medição", { exact: false })).toBeTruthy();
    const link = within(lista).getByRole("link", { name: "Órgão respondeu: Obra Beta, 9ª Medição" });
    expect(link.getAttribute("href")).toBe("/obras/8/medicoes/71#respostas");
    fireEvent.click(link);
    expect(ir).toHaveBeenCalledWith({ tela: "medicao", obra: 8, id: 71 }, { secao: "respostas" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("o servidor diz que nao mostra: nada aparece", async () => {
    montar({ mostrar: false, desde: ONTEM, itens: [] });
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("montada de novo na mesma carga, nao pede outra vez (o pedido conta o acesso)", async () => {
    montar({ mostrar: true, desde: ONTEM, itens: ITENS });
    await screen.findByRole("dialog");
    cleanup();
    render(<JanelaDoDia ir={vi.fn()} usuarioId={1} />);
    await screen.findByRole("dialog");
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("a medicao aprovada abre a aba dos espelhos", async () => {
    montar({ mostrar: true, desde: ONTEM, itens: [{ ...ITENS[0], tipo: "aprovada", titulo: "Medição aprovada" }] });
    const janela = await screen.findByRole("dialog");
    expect(within(janela).getByRole("link", { name: "Medição aprovada: Obra Beta, 9ª Medição" }).getAttribute("href"))
      .toBe("/obras/8/medicoes/71#passo-3");
  });

  it("outra pessoa na mesma carga (Entrar com outra conta) pede o proprio acesso", async () => {
    montar({ mostrar: false, desde: ONTEM, itens: [] });
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    cleanup();
    api.mockResolvedValue({ mostrar: true, desde: ONTEM, itens: ITENS });
    render(<JanelaDoDia ir={vi.fn()} usuarioId={2} />);
    await screen.findByRole("dialog");
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("sem resposta (sessao expirada): ao voltar a' aba, pede de novo", async () => {
    api.mockRejectedValueOnce(new Error("401"));
    api.mockResolvedValue({ mostrar: true, desde: ONTEM, itens: ITENS });
    render(<JanelaDoDia ir={vi.fn()} usuarioId={1} />);
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    window.dispatchEvent(new Event("focus"));
    await screen.findByRole("dialog");
    expect(api).toHaveBeenCalledTimes(2);
  });

  it.each([["clicou", () => fireEvent.pointerDown(document.body)], ["digitou", () => fireEvent.keyDown(document.body, { key: "a" })],
    ["rolou", () => fireEvent.wheel(document.body)]])("a pessoa já %s na tela: a janela espera a próxima tela, e abre uma vez", async (_, mexer) => {
    window.history.replaceState(null, "", "/obras");
    let chegar = (_r: unknown) => {};
    api.mockReturnValue(new Promise(ok => { chegar = ok; }));
    render(<JanelaDoDia ir={vi.fn()} usuarioId={1} />);
    mexer();
    await act(async () => { chegar({ mostrar: true, desde: ONTEM, itens: ITENS }); });
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => irPara({ tela: "obras" }, { busca: { q: "exemplo" } }));      // o filtro e' a mesma tela
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => irPara({ tela: "financeiro" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Entendi" }));
    act(() => irPara({ tela: "obras" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("o que a pessoa fez para chegar (a senha, o link) não conta como uso da tela, nem o de ontem na aba que ficou aberta", async () => {
    window.history.replaceState(null, "", "/obras");
    fireEvent.keyDown(document.body, { key: "Enter" });      // na tela Entrar, no mesmo endereco
    montar({ mostrar: true, desde: ONTEM, itens: ITENS });
    await screen.findByRole("dialog");
    cleanup(); esquecerPedidoDoDia();                    // no dia seguinte, o pedido e' outro
    api.mockRejectedValueOnce(new Error("rede"));
    render(<JanelaDoDia ir={vi.fn()} usuarioId={1} />);
    await act(async () => {});
    fireEvent.pointerDown(document.body);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await screen.findByRole("dialog");
  });

  it("'Entendi' fecha", async () => {
    montar({ mostrar: true, desde: ONTEM, itens: ITENS });
    const janela = await screen.findByRole("dialog");
    fireEvent.click(within(janela).getByRole("button", { name: "Entendi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
