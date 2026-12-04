import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "./Login";
import MedicaoNova from "./MedicaoNova";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));
vi.mock("./Espelho", () => ({ default: ({ parte }: { parte?: string }) => <div data-espelho={parte} /> }));
// o formulario tem teste proprio (PlanilhaCarta.test.tsx); aqui so' importa que ele e' o primeiro passo
// o formulario tem teste proprio (PlanilhaCarta.test.tsx); aqui o duble devolve o resumo (nº, competencia e saldo) que
// a pagina mostra fora dele
vi.mock("./PlanilhaCarta", () => ({ NovaPlanilhaCarta: ({ contratoId, aoResumo, rotuloRegistrar }: {
  contratoId: number; rotuloRegistrar?: string; aoResumo?: (r: object) => void }) => {
  aoResumo?.({ numero: "13", competencia: "2026-11", anterior: 12, acumulado: 1486230418, saldo: 913769582, pedido: 128465040 });
  return <div data-nova-planilha={contratoId} data-botao={rotuloRegistrar} />;
} }));

const usuario = { id: 1, nome: "Leo", email: "l@l.com", perfil: "admin" } as Usuario;
const CAB = { obra: "Escola", orgao: "SINFRA", instrumento: "CT 1/2026", percentual_lotufo_bp: 10000 };
// a obra com regra de espelho ativa (a planilha/carta e' o 1o passo dela) ou a do fluxo antigo
function responder(situacao: string | null, cab: object = CAB) {
  api.mockImplementation(async (url: string) => (url.endsWith("/espelho") ? { regra: situacao ? { situacao } : null, espelhos: [] } : cab));
}

// #153: a tela Nova medição é o primeiro passo da medição; #925: na identidade TA, sem a barra de passos
describe("Medição que ainda não existe", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("#925: sem a barra de passos, preenchida pela anterior, com o Saldo a executar ao lado e o botão “Registrar e abrir a medição”", async () => {
    responder("ativa", { ...CAB, contratante: "SINFRA", contratante_chave: "sinfra" });
    const { container } = render(<MedicaoNova contratoId={7} usuario={usuario} origem={null} />);
    await waitFor(() => expect(container.querySelector("[data-nova-planilha='7']")).not.toBeNull());
    expect(screen.queryByRole("navigation", { name: "Passos da medição" })).toBeNull();
    expect(container.querySelector("[data-espelho]")).toBeNull();
    // o resumo chega pelo aoResumo do formulario, num render depois do formulario aparecer: espera o titulo
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent)
      .toBe("13ª medição · nova, competência novembro de 2026"));
    expect(screen.getByText("Preenchido a partir da 12ª medição. Confira e anexe a planilha.")).toBeTruthy();
    expect(container.querySelector("[data-nova-planilha]")!.getAttribute("data-botao")).toBe("Registrar e abrir a medição");
    const saldo = screen.getByRole("region", { name: "Saldo a executar" });
    expect([...saldo.querySelectorAll("dt")].map(d => d.textContent)).toEqual(["Acumulado anterior", "Saldo", "Saldo depois do pedido"]);
    expect(within(saldo).getByText("Saldo depois do pedido").nextElementSibling!.textContent!.replace(/\s/g, " ")).toBe("R$ 7.853.045,42");
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    expect(within(caminho).getAllByRole("listitem").map(li => li.textContent)).toEqual(["Obras", "SINFRA", "Escola", "Nova medição"]);
    expect(container.innerHTML).not.toMatch(/Faturamento|Envio ao órgão|Etapa \d|etapa-\d/);
  });

  it("obra fora do fluxo do espelho: sem o formulário, com o lançamento à mão (gate Sol, PR #382)", async () => {
    responder(null);
    const { container } = render(<MedicaoNova contratoId={7} usuario={usuario} origem={null} />);
    expect((await screen.findByRole("link", { name: "Lançar a medição à mão" })).getAttribute("href")).toBe("/obras/7/medicoes");
    expect(container.querySelector("[data-nova-planilha]")).toBeNull();
    expect(screen.queryByRole("region", { name: "Saldo a executar" })).toBeNull();
  });

  it("diretoria não vê o formulário da planilha/carta", async () => {
    responder("ativa");
    const { container } = render(<MedicaoNova contratoId={7} usuario={{ ...usuario, perfil: "diretoria" } as Usuario} origem={null} />);
    await screen.findByRole("heading", { name: "Nova medição", level: 1 });
    expect(container.querySelector("[data-nova-planilha]")).toBeNull();
  });
});
