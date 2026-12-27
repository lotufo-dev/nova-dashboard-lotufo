import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EmpresaDoc } from "./documentosTela";
import JanelaZip from "./JanelaZip";

const { api, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, baixarArquivo }));

afterEach(() => { cleanup(); api.mockReset(); baixarArquivo.mockReset(); });

const EMPRESA = { entidade_id: 1, entidade: "Construtora Alfa Ltda", cnpj: "31200101000130", papel: "lotufo", certidoes: [] } as unknown as EmpresaDoc;

it("a data digitada no teclado não volta para hoje no meio, e só a data inteira vira ZIP", () => {
  api.mockReturnValue(new Promise(() => {}));
  render(<JanelaZip empresas={[EMPRESA]} hoje="2026-12-26" filtro={EMPRESA} grava aoFechar={() => {}} aoAnexarFaltam={() => {}} />);
  const data = screen.getByLabelText("Vigentes em") as HTMLInputElement;
  expect(data.value).toBe("2026-12-26");
  api.mockClear();
  // o navegador entrega "" enquanto o mes esta' em "0", e o ano 0002 enquanto ele esta' pela metade
  for (const pelaMetade of ["", "0002-02-05"]) {
    fireEvent.change(data, { target: { value: pelaMetade } });
    expect(data.value).toBe(pelaMetade);
    fireEvent.click(screen.getByRole("button", { name: "Baixar ZIP" }));
    expect(screen.getByRole("alert").textContent).toBe("Informe a data inteira, com o ano de quatro números.");
    expect(document.activeElement).toBe(data);
  }
  expect(api).not.toHaveBeenCalled();
  fireEvent.change(data, { target: { value: "2027-02-05" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api).toHaveBeenCalledWith("/api/documentos/zip/conteudo?entidades=1&data=2027-02-05");
});
