import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EtapaEnvio, useEnvios } from "./EtapaEnvio";
import type { Envio } from "./NotasAEnviar";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// O passo Envio da nota tem os testes do desenho em EnvioNotaTa.test.tsx; aqui ficam a leitura dos envios da medicao, a
// regra de "travado por certidao" e o EtapaEnvio, que empilha o e-mail e os anexos.
const envio = (extra: Partial<Envio> = {}): Envio => ({
  chave: "c20:m631", contrato_id: 20, obra: "Obra Exemplo", orgao: "SINFRA", orgao_sub: null, familia: "sinfra", grupo: "SINFRA", a_pedido: false,
  medicao_ids: [631], descricao: "7ª medição", notas: [{ numero: "2322", natureza: "execucao", valor_centavos: 100 }],
  valor_centavos: 123456, emitida_em: "2026-10-08", dias: 2, situacao: "pronto", aviso: null, protocolo_id: null, itens: [], ...extra });

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

describe("useEnvios", () => {
  it("separa os envios da medição dos outros da mesma obra; as outras obras ficam de fora", async () => {
    const daqui = envio();
    const outro = envio({ chave: "c20:m640", medicao_ids: [640], descricao: "8ª medição" });
    const deOutraObra = envio({ chave: "c30:m700", contrato_id: 30, medicao_ids: [700] });
    api.mockResolvedValue({ envios: [daqui, outro, deOutraObra] });
    const { result } = renderHook(() => useEnvios([631]));
    await waitFor(() => expect(result.current.envios).not.toBeNull());
    expect(result.current.envios?.map(e => e.chave)).toEqual(["c20:m631"]);
    expect(result.current.outros.map(e => e.chave)).toEqual(["c20:m640"]);
    expect(api).toHaveBeenCalledWith("/api/notas/a-enviar");
  });

  it("a lista sai antes de se saber quais são as medições, e não se pede de novo quando o par aparece", async () => {
    api.mockResolvedValue({ envios: [envio(), envio({ chave: "c20:m632", medicao_ids: [632] })] });
    const { result, rerender } = renderHook(({ ids }: { ids: number[] }) => useEnvios(ids), { initialProps: { ids: [] as number[] } });
    expect(api).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.erro).toBe(""));
    expect(result.current.envios).toBeNull();      // ainda sem as medicoes: o passo mostra que esta' lendo
    rerender({ ids: [631] });
    await waitFor(() => expect(result.current.envios?.map(e => e.chave)).toEqual(["c20:m631"]));
    rerender({ ids: [631, 632] });
    await waitFor(() => expect(result.current.envios?.map(e => e.chave)).toEqual(["c20:m631", "c20:m632"]));
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("erro ao ler a lista vira a mensagem e a lista vazia", async () => {
    api.mockRejectedValue(new Error("fora do ar"));
    const { result } = renderHook(() => useEnvios([631]));
    await waitFor(() => expect(result.current.erro).not.toBe(""));
    expect(result.current.envios).toEqual([]);
  });
});

describe("EtapaEnvio", () => {
  it("medição fora de Notas a enviar: diz o que houve e não monta e-mail", () => {
    render(<EtapaEnvio medicaoId={631} envios={[]} erro="" recarregarEnvios={async () => {}} podeEditar versaoDocs={0} aoAnexarItem={() => {}}
      aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} />);
    expect(screen.getByText(/não aparece em Notas a enviar/)).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it("erro ao ler os envios aparece no passo", () => {
    render(<EtapaEnvio medicaoId={631} envios={null} erro="Servidor fora do ar" recarregarEnvios={async () => {}} podeEditar versaoDocs={0}
      aoAnexarItem={() => {}} aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} />);
    expect(screen.getByText(/Servidor fora do ar/)).toBeTruthy();
  });
});
