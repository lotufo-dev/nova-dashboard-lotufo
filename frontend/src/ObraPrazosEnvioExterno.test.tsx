import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JanelaEnvioExterno, type PleitoObra } from "./ObraPrazos";

// Issue #1082, item 1: a carta de prazo protocolada antes de existir na dashboard entra com a data real e a
// justificativa. O servidor e' simulado; o dado, inventado.

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// criado em 10/12 as 13h UTC (10/12 local); hoje e' 16/12
const PLEITO = { id: 5, rotulo: "Pedido de prorrogação", numero_oficio: "CT-001-EX-2026", criado_em: "2026-12-10 13:00:00" } as PleitoObra;

function abrir() {
  const aoGravar = vi.fn();
  render(<JanelaEnvioExterno p={PLEITO} hoje="2026-12-16" aoFechar={() => {}} aoGravar={aoGravar} />);
  fireEvent.click(screen.getByLabelText("SIGA/SEI"));
  return aoGravar;
}
const data = () => document.querySelector<HTMLInputElement>('input[type="date"]')!;
const botao = () => screen.getByRole("button", { name: "Registrar envio" });

afterEach(() => { cleanup(); apiForm.mockReset(); });

describe("Registrar envio externo da carta", () => {
  it("data no dia da criação ou depois: sem justificativa", () => {
    abrir();
    fireEvent.change(data(), { target: { value: "2026-12-10" } });
    expect(screen.queryByLabelText(/Justificativa/)).toBeNull();
    expect(botao().hasAttribute("disabled")).toBe(false);
  });

  it("data anterior à criação: pede a justificativa e a envia junto", async () => {
    apiForm.mockResolvedValue({});
    const aoGravar = abrir();
    fireEvent.change(data(), { target: { value: "2026-11-03" } });
    expect(screen.getByText(/anterior à criação do ofício na dashboard \(10\/12\/2026\)/)).toBeTruthy();
    expect(botao().hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText(/Justificativa/), { target: { value: "Protocolada no SIGA antes da dashboard" } });
    expect(botao().hasAttribute("disabled")).toBe(false);
    fireEvent.click(botao());
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
    const f = apiForm.mock.calls[0][1] as FormData;
    expect([f.get("data"), f.get("meio"), f.get("justificativa")]).toEqual(["2026-11-03", "siga_sei", "Protocolada no SIGA antes da dashboard"]);
  });
});
