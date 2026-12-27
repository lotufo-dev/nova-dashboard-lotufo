import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CelulaDoze, DozeMeses } from "./listaMedicoes";
import Medicoes12Meses from "./Medicoes12Meses";
import { esquecer } from "./memoria";
import { calado, jaLidas, piscouEsqueleto } from "./memoriaTeste";
import { ir, useRota } from "./rota";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// Obras inventadas. A resposta é a de GET /api/medicoes/12-meses (`medicoes_mes.doze_meses`).
const COMPS = Array.from({ length: 12 }, (_, i) => {
  const t = 2025 * 12 + 11 + i;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
});
const cel = (situacao: "recebida" | "andamento" | "breve" | "critico", etapa: "recebido" | "em_analise" | "boletim" | "protocolado", id: number | null,
             extra: Partial<Exclude<CelulaDoze, null | { sem_medicao: true } | { baixada: true }>> = {}): CelulaDoze =>
  ({ etapa, situacao, medicao_id: id, numero: id, medicao: id ? `${id}ª medição` : null, nao_iniciada: false, passo: null, desde: null, dias_uteis: null, ...extra });
const DOZE: DozeMeses = {
  hoje: "2026-12-02", em_trabalho: "2026-11", competencias: COMPS, limites: { dias_alerta: 10, dias_ruim: 20 },
  grupos: [
    { contratante: "SINFRA", obras: [
      { contrato_id: 12, obra: "012/2024 · Rodovia Gama", obra_numero: "012/2024", encerrando: false, inicio: "2024-03-01",
        celulas: [...Array.from({ length: 9 }, (_, i) => cel("recebida", "recebido", 100 + i)), { sem_medicao: true },
          cel("breve", "boletim", 110, { passo: "Espelhos", desde: "2026-11-13", dias_uteis: 12 }),
          cel("critico", "em_analise", 111, { passo: "Análise do órgão", desde: "2026-11-01", dias_uteis: 22 })] },
      { contrato_id: 7, obra: "Ponte Mu", encerrando: true, inicio: "2026-08-01",
        celulas: [...Array.from({ length: 8 }, () => null), cel("recebida", "recebido", 1), cel("andamento", "protocolado", 2),
          cel("andamento", "em_analise", 3), cel("andamento", "em_analise", null, { nao_iniciada: true })] },
    ] },
    { contratante: "SES-MT", obras: [
      { contrato_id: 21, obra: "Hospital Delta", encerrando: false, inicio: null,
        celulas: [...Array.from({ length: 11 }, () => ({ sem_medicao: true as const })), { baixada: true as const }] },
    ] },
  ],
};

function Tela() {
  const { busca } = useRota();
  return <Medicoes12Meses busca={busca} ir={ir} />;
}
async function abrir(endereco = "/medicoes/12-meses") {
  window.history.replaceState(null, "", endereco);
  render(<Tela />);
  return await screen.findByRole("table", { name: "Situação por obra e competência" });
}
const texto = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const linhaDa = (tabela: HTMLElement, obra: string) =>
  [...tabela.querySelectorAll("tr.k-tabela__linha")].find(tr => tr.querySelector(".k-tabela__titulo")?.textContent?.endsWith(obra)) as HTMLElement;

describe("Medições: os 12 meses no kit (#925)", () => {
  beforeEach(() => { api.mockResolvedValue(DOZE); });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("mostra o encerramento sem cobrança sem o símbolo de baixa", async () => {
    const dados = structuredClone(DOZE);
    dados.grupos[0].obras[0].celulas[0] = cel("recebida", "recebido", 100, { etapa: "sem_valor", situacao: "sem_valor" });
    api.mockResolvedValueOnce(dados);
    const tabela = await abrir();
    const link = within(tabela).getByRole("link", { name: /Encerrada sem valor/ });
    expect(link.textContent).toBe("Sem valor");
  });

  it("o título diz o período; os meses no cabeçalho, com o ano no primeiro e em janeiro; a legenda com as quatro situações", async () => {
    const tabela = await abrir();
    expect(api).toHaveBeenCalledWith("/api/medicoes/12-meses");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Dezembro de 2025 a novembro de 2026");
    const meses = within(tabela.querySelector("thead")!).getAllByRole("button").map(b => b.textContent);
    expect(meses).toEqual(["dez/25", "jan/26", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov"]);
    const legenda = within(screen.getByRole("list", { name: "Legenda" })).getAllByRole("listitem").map(li => texto(li.querySelector(".med-gatilho-texto")));
    expect(legenda).toEqual(["Recebida", "Em andamento", "Vence em breve", "Crítico", "Sem medição"]);
    expect(texto(screen.getByRole("list", { name: "Legenda" }))).not.toMatch(/atraso|régua/i);
  });

  it("o mês do cabeçalho abre o Mês naquela competência", async () => {
    const tabela = await abrir();
    await act(async () => { fireEvent.click(within(tabela).getByRole("button", { name: "Abrir o Mês em março de 2026" })); });
    expect(window.location.pathname).toBe("/medicoes/mes");
    expect(window.location.search).toBe("?competencia=2026-03");
  });

  it("as células: o glifo e a etapa curta pelo critério, com o link para a medição; antes do contrato, vazia; sem medição, o traço", async () => {
    const tabela = await abrir();
    const gama = within(linhaDa(tabela, "Rodovia Gama")).getAllByRole("cell");
    expect(gama.map(c => texto(c))).toEqual([...Array(9).fill("✓Receb."), "—", "▲Boletim", "!Análise"]);
    const breve = within(gama[10]).getByRole("link");
    expect(breve.className).toContain("k-selo--alerta");
    expect(breve.getAttribute("href")).toBe("/obras/12/medicoes/110");
    expect(breve.getAttribute("aria-label")).toBe("012/2024 · Rodovia Gama · out/2026 · 110ª medição · Boletim (Espelhos) desde 13/11 · sem movimentação há 12 dias úteis · vence em breve");
    expect(within(gama[11]).getByRole("link").className).toContain("k-selo--ruim");
    const mu = within(linhaDa(tabela, "Ponte Mu")).getAllByRole("cell");
    expect(mu.slice(0, 8).map(c => texto(c))).toEqual(Array(8).fill("antes do contrato"));
    expect(mu[0].querySelector(".k-so-leitor")).not.toBeNull();
    expect(texto(mu[9])).toBe("◐Protoc.");
    // a não iniciada leva à aba de medições da obra
    expect(within(mu[11]).getByRole("link").getAttribute("href")).toBe("/obras/7/medicoes");
    expect(texto(linhaDa(tabela, "Ponte Mu").querySelector("th"))).toBe("Ponte Muencerrando");
    expect(within(linhaDa(tabela, "Hospital Delta")).getAllByRole("cell").map(c => texto(c))).toEqual(Array(12).fill("—"));
  });

  it("a competência que só tem medição com baixa: o traço, com a dica \"medição com baixa\"", async () => {
    const tabela = await abrir();
    const delta = within(linhaDa(tabela, "Hospital Delta")).getAllByRole("cell");
    expect(texto(delta[11])).toBe("—");
    expect(delta[11].querySelector(".k-vazio-valor")?.getAttribute("title")).toBe("Hospital Delta · nov/2026 · medição com baixa");
    expect(delta[10].querySelector(".k-vazio-valor")?.getAttribute("title")).toBe("Hospital Delta · out/2026 · sem medição");
  });

  it("os grupos por contratante; o chip e a busca filtram; sem resultado, o vazio por filtro limpa", async () => {
    const tabela = await abrir("/medicoes/12-meses?contratante=SINFRA");
    expect([...tabela.querySelectorAll(".k-tabela__grupo-nome")].map(texto)).toEqual(["SINFRA · 2 obras"]);
    cleanup();
    const outra = await abrir("/medicoes/12-meses?busca=012/2024");
    expect([...outra.querySelectorAll(".k-tabela__titulo")].map(a => a.textContent)).toEqual(["012/2024 · Rodovia Gama"]);
    cleanup();
    const nada = await abrir("/medicoes/12-meses?busca=xyz");
    expect(texto(nada.querySelector(".k-vazio__texto"))).toBe("Nenhuma medição com esses filtros: “xyz”.");
    fireEvent.click(within(nada).getByRole("button", { name: "Limpar filtros" }));
    expect(window.location.search).toBe("");
  });

  it("sem obra: o vazio; a falha tem o \"Tentar novamente\"", async () => {
    api.mockResolvedValue({ ...DOZE, grupos: [] });
    window.history.replaceState(null, "", "/medicoes/12-meses");
    render(<Tela />);
    expect(await screen.findByText("Nenhuma obra ativa nas últimas 12 competências.")).toBeTruthy();
    cleanup();
    api.mockReset();
    api.mockRejectedValueOnce(new Error("falhou")).mockResolvedValue(DOZE);
    render(<Tela />);
    const alerta = await screen.findByRole("alert");
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("table", { name: "Situação por obra e competência" })).toBeTruthy();
  });
});

describe("Medições: os 12 meses com a resposta de antes (memoria.ts)", () => {
  afterEach(() => { cleanup(); esquecer(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("volta com a matriz na tela antes de o servidor responder, e pergunta de novo", async () => {
    await jaLidas({ "/api/medicoes/12-meses": DOZE });
    api.mockImplementation(calado);
    window.history.replaceState(null, "", "/medicoes/12-meses");
    expect(piscouEsqueleto(() => render(<Tela />))).toBe(false);
    expect(screen.getByRole("table", { name: "Situação por obra e competência" })).toBeTruthy();
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/medicoes/12-meses"]);
  });

  it("a conferência que falha aparece, no lugar da matriz de antes", async () => {
    await jaLidas({ "/api/medicoes/12-meses": DOZE });
    api.mockRejectedValue(new Error("falhou"));
    window.history.replaceState(null, "", "/medicoes/12-meses");
    render(<Tela />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Situação por obra e competência" })).toBeNull();
  });
});
