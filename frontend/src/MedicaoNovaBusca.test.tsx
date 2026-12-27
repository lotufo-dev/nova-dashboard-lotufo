import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "./Login";
import MedicaoNova from "./MedicaoNova";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// O que a busca da URL (a Fila, a janela Nova medição e a janela Iniciar processo, #151) entrega à Nova medição. Obra
// inventada; a sugestão devolve o que o servidor sugeriria para o tipo e a competência pedidos.
const usuario = { id: 1, nome: "Admin Exemplo", email: "admin@exemplo.com.br", perfil: "admin" } as Usuario;
const CAB = { obra: "Obra Teste", orgao: "SINFRA", percentual_lotufo_bp: 10000, passos_medicao: [1, 2, 3, 4, 5] };

function montar(busca: Record<string, string>, regra: string | null = "ativa", ultima = "execucao") {
  api.mockImplementation(async (url: string) => {
    if (url.endsWith("/cabecalho")) return CAB;
    if (url.endsWith("/espelho")) return { regra: regra ? { situacao: regra } : null, espelhos: [] };
    if (url.includes("/planilhas/sugestao")) {
      const q = new URLSearchParams(url.split("?")[1] ?? "");
      const tipo = q.get("tipo") ?? ultima;
      const competencia = q.get("competencia") ?? "2026-11";
      return { tipo, numero: tipo === "projeto" ? 4 : 13, numero_orgao: null, competencia, periodo_inicio: `${competencia}-01`,
        periodo_fim: `${competencia}-28`, anterior: null, acumulado_anterior_centavos: 0, saldo_centavos: 100000 };
    }
    if (url.includes("/reajuste/sugestao")) return { competencia: "2026-11", bases: [], data_base_mes: null };
    return { avisos: [], numero_existente: null, prevista_de_outra_competencia: null, obra: { situacao: null, desde: null }, anterior: null,
      acumulado_anterior_centavos: 0, saldo_centavos: 100000 };
  });
  return render(<MedicaoNova contratoId={4} usuario={usuario} origem={null} busca={{ porta: "protocolar", ...busca }} />);
}
const sugestoes = () => api.mock.calls.map(([u]) => String(u)).filter(u => u.includes("/planilhas/sugestao"));
const valor = (rotulo: string) => (screen.getByLabelText(rotulo) as HTMLInputElement).value;

describe("Nova medição: número, competência e série vindos da busca (#151)", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("?numero=15&competencia=2027-01 abre preenchida, na série de execução", async () => {
    montar({ numero: "15", competencia: "2027-01" });
    await waitFor(() => expect(valor("Nº da medição")).toBe("15"));
    expect(sugestoes()).toEqual(["/api/contratos/4/planilhas/sugestao?tipo=execucao&competencia=2027-01"]);
    expect(valor("Competência")).toBe("01/2027");
    expect(valor("Tipo")).toBe("execucao");
  });

  it("número 0, fora do padrão ou competência inválida são ignorados", async () => {
    montar({ numero: "0", competencia: "2027-13" });
    await waitFor(() => expect(valor("Nº da medição")).toBe("13"));
    expect(sugestoes()).toEqual(["/api/contratos/4/planilhas/sugestao"]);
    expect(valor("Competência")).toBe("11/2026");
  });

  it("tipo=projeto: a série de Projeto e o título de Projeto", async () => {
    montar({ numero: "3", competencia: "2026-09", tipo: "projeto" });
    await waitFor(() => expect(valor("Nº da medição")).toBe("3"));
    expect(sugestoes()[0]).toBe("/api/contratos/4/planilhas/sugestao?tipo=projeto&competencia=2026-09");
    expect(valor("Tipo")).toBe("projeto");
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^3ª medição de Projeto ?· nova, competência setembro de 2026$/));
    expect(screen.getByText("Medição de projeto: não há saldo contra o valor do contrato.")).toBeTruthy();
  });

  it("issue #567: sem nada na busca, o tipo fica para o servidor escolher pela última medição", async () => {
    montar({});
    await waitFor(() => expect(valor("Nº da medição")).toBe("13"));
    expect(sugestoes()).toEqual(["/api/contratos/4/planilhas/sugestao"]);
  });

  it("obra sem a planilha e carta: o lançamento manual leva o número, a competência e a série", async () => {
    montar({ numero: "3", competencia: "2026-09", tipo: "projeto" }, null);
    expect(await screen.findByRole("heading", { name: "Lançamento manual" })).toBeTruthy();
    expect(valor("Nº")).toBe("3");
    expect(valor("Competência")).toBe("09/2026");
    expect(valor("Tipo")).toBe("projeto");
  });

  it("só com o mês no endereço, a obra que mede Projeto abre em Projeto, também no lançamento manual", async () => {
    montar({ competencia: "2026-12" }, "ativa", "projeto");
    await waitFor(() => expect(valor("Nº da medição")).toBe("4"));
    expect(sugestoes()).toEqual(["/api/contratos/4/planilhas/sugestao?competencia=2026-12"]);
    expect([valor("Tipo"), valor("Competência")]).toEqual(["projeto", "12/2026"]);
    cleanup();
    montar({ competencia: "2026-12" }, null, "projeto");
    await waitFor(() => expect(valor("Nº")).toBe("4"));
    expect([valor("Tipo"), valor("Competência")]).toEqual(["projeto", "12/2026"]);
  });

  it("trocar o Tipo mantém o mês escolhido na Fila; o mês que veio com o nº é da série dele e sai com ele", async () => {
    montar({ competencia: "2026-12" }, "ativa", "projeto");
    await waitFor(() => expect(valor("Nº da medição")).toBe("4"));
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "execucao" } });
    await waitFor(() => expect(valor("Nº da medição")).toBe("13"));
    expect(sugestoes()[1]).toBe("/api/contratos/4/planilhas/sugestao?tipo=execucao&competencia=2026-12");
    expect(valor("Competência")).toBe("12/2026");
    cleanup(); api.mockClear();
    montar({ numero: "3", competencia: "2026-09", tipo: "projeto" });
    await waitFor(() => expect(valor("Nº da medição")).toBe("3"));
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "execucao" } });
    await waitFor(() => expect(valor("Nº da medição")).toBe("13"));
    expect(valor("Competência")).toBe("11/2026");
  });

  it("lançamento manual: trocar o Tipo troca o nº sugerido, e o digitado fica", async () => {
    montar({}, null);
    await waitFor(() => expect(valor("Nº")).toBe("13"));
    const tipo = (t: string) => fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: t } });
    tipo("projeto");
    await waitFor(() => expect(valor("Nº")).toBe("4"));
    tipo("execucao");
    await waitFor(() => expect(valor("Nº")).toBe("13"));
    fireEvent.change(screen.getByLabelText("Nº"), { target: { value: "9" } });
    tipo("projeto");
    await waitFor(() => expect(sugestoes()).toHaveLength(4));
    await waitFor(() => expect((screen.getByRole("button", { name: "Registrar e abrir a medição" }) as HTMLButtonElement).disabled).toBe(false));
    expect(valor("Nº")).toBe("9");
  });

  it("lançamento manual: pede a seguinte à que já existe; no reajuste, a que já existe, que ele acompanha", async () => {
    montar({}, null);
    await waitFor(() => expect(valor("Nº")).toBe("13"));
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "reajuste" } });
    await waitFor(() => expect(sugestoes()).toHaveLength(2));
    expect(sugestoes()).toEqual(["/api/contratos/4/planilhas/sugestao?nova=true", "/api/contratos/4/planilhas/sugestao?tipo=execucao"]);
    await waitFor(() => expect(valor("Nº")).toBe("13"));
  });

  it("lançamento manual com o nº no endereço: ele vale na série dele, e a outra série traz o seu", async () => {
    montar({ numero: "25", competencia: "2026-10" }, null);
    await waitFor(() => expect(sugestoes()).toHaveLength(1));
    const tipo = (t: string) => fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: t } });
    tipo("reajuste");
    expect(valor("Nº")).toBe("25");
    tipo("projeto");
    await waitFor(() => expect(valor("Nº")).toBe("4"));
    expect(valor("Competência")).toBe("10/2026");
    tipo("execucao");
    await waitFor(() => expect(valor("Nº")).toBe("25"));
  });
});
