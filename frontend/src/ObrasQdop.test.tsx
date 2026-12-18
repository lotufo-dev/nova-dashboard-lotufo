import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import ObrasQdop from "./ObrasQdop";

const { api, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async original => ({ ...(await original<typeof import("./api")>()), api, baixarArquivo }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("atualiza uma conferência vencida e só baixa a posição nova após outro clique", async () => {
  const linha = { contrato_id: 1, seq: 1, obra: "Alfa", empreita: "PRÓPRIA", direito: 1, pi: 10001, va: 0, pi_va: 10001,
    reajuste_recebido: 0, faturados: 0, saldo: 10001, pct_recebido: 0, pct_a_receber: 1 };
  api.mockResolvedValueOnce({ hoje: "2026-03-01", linhas: [linha], versao: "a" })
    .mockResolvedValueOnce({ hoje: "2026-03-02", linhas: [{ ...linha, saldo: 9000, faturados: 1001 }], versao: "b" });
  baixarArquivo.mockRejectedValueOnce(new ApiErro(409, "O QDOP mudou.")).mockResolvedValueOnce(undefined);
  render(<ObrasQdop aoFechar={() => {}} />);
  const baixar = screen.getByRole("button", { name: "Baixar .xlsx" });
  const totais = await screen.findByRole("table", { name: "Totais do arquivo" });
  expect(within(totais).getByRole("columnheader", { name: "Saldo do QDOP" }).getAttribute("scope")).toBe("col");
  expect(within(totais).getAllByRole("rowheader")).toHaveLength(3);
  expect(totais.querySelectorAll('td .ob-qdop__rotulo[aria-hidden="true"]')).toHaveLength(18);
  expect(screen.getByText(/pode sobrar saldo/)).toBeTruthy();
  expect(within(totais).getByRole("row", { name: /^Total/ }).textContent).toContain("100,01");
  fireEvent.click(baixar);
  const aviso = await screen.findByText(/O QDOP mudou/);
  expect(document.activeElement?.contains(aviso)).toBe(true);
  expect(baixarArquivo).toHaveBeenCalledTimes(1);
  expect(baixarArquivo.mock.calls[0][0]).toBe("/api/diretoria/qdop.xlsx?versao=a");
  const novos = within(screen.getByRole("table", { name: "Totais do arquivo" }));
  expect(novos.getByRole("row", { name: /^Total/ }).textContent).toContain("90,00");
  fireEvent.click(baixar);
  await waitFor(() => expect(screen.queryByText(/O QDOP mudou/)).toBeNull());
  expect(baixarArquivo).toHaveBeenLastCalledWith("/api/diretoria/qdop.xlsx?versao=b", expect.stringContaining("2026-03-02"));
});

it("não permite baixar sem uma conferência válida", async () => {
  api.mockRejectedValueOnce(new ApiErro(500, "Leitura indisponível."));
  render(<ObrasQdop aoFechar={() => {}} />);
  await screen.findByText(/Leitura indisponível/);
  const baixar = screen.getByRole("button", { name: "Baixar .xlsx" }) as HTMLButtonElement;
  expect(baixar.disabled).toBe(true);
  fireEvent.click(baixar);
  expect(baixarArquivo).not.toHaveBeenCalled();
});
