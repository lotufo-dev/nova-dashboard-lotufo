import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

import ObraContrato from "./ObraContrato";

const aditivo = (id: number, numero: string, delta: number, corrigido: string | null) => ({ id, tipo: "misto", forma: "termo_aditivo",
  numero, objeto: null, delta_valor_centavos: delta, nova_vigencia_fim: null, nova_execucao_fim: "2027-01-20", status: "assinado",
  data_assinatura: `2026-0${id}-10`, cancelado_em: null, corrigido });

beforeEach(() => {
  api.mockReset();
  api.mockImplementation((url: string) => {
    if (url.endsWith("/aditivos")) return Promise.resolve([aditivo(1, "TA 1", 500_000_01, "inteiro"), aditivo(2, "TA 2", 50_000_01, null),
      aditivo(3, "TA 3", 10_000_01, "valor"), aditivo(4, "TA 4", 10_000_03, "prazo"), aditivo(5, "TA 5", 10_000_05, "valor_e_prazo")]);
    if (url.endsWith("/cadastro")) return Promise.resolve({ datas_base: [], fiscais: [], instrumentos: [] });
    return Promise.reject(new Error("fora do teste"));
  });
});

it("a lista de instrumentos diz qual termo aditivo foi corrigido, e em quê", async () => {
  render(<ObraContrato contratoId={1} ir={() => {}} />);
  const linha = async (numero: string) => (await screen.findByText(numero)).closest("tr")!;
  const situacao = async (numero: string) => within(await linha(numero)).getAllByRole("cell").at(-1)!.textContent;
  expect(await situacao("TA 1")).toBe("corrigido");
  expect((await linha("TA 1")).className).toContain("k-tabela__linha--cancelada");
  expect(await situacao("TA 2")).toBe("Assinado");
  expect(await situacao("TA 3")).toBe("valor corrigido");
  expect(await situacao("TA 4")).toBe("prazo corrigido");
  expect(await situacao("TA 5")).toBe("valor e prazo corrigidos");
  expect((await linha("TA 3")).className).not.toContain("k-tabela__linha--cancelada");
});
