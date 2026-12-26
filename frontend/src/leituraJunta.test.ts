import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { abrirLeituraJunta, ESPERA_MAXIMA_MS, useApareceJunto } from "./leituraJunta";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

describe("leitura junta da abertura", () => {
  afterEach(() => api.mockReset());

  it("quem pede a mesma leitura na abertura recebe a mesma resposta, com um pedido só, mesmo depois de ela chegar", async () => {
    let n = 0;
    api.mockImplementation(async () => ({ vez: ++n }));
    const { ler } = abrirLeituraJunta();
    const antes = ler("/api/medicoes/5");
    expect(await antes).toEqual({ vez: 1 });
    expect(await ler("/api/medicoes/5")).toEqual({ vez: 1 });
    expect(await ler("/api/medicoes/6")).toEqual({ vez: 2 });      // outro endereco e' outra leitura
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("fechada a abertura, cada leitura vai ao servidor: a de depois de um ato nunca é a de antes dele", async () => {
    let n = 0;
    api.mockImplementation(async () => ({ vez: ++n }));
    const { ler, fechar } = abrirLeituraJunta();
    const noAr = ler("/api/medicoes/5");
    fechar();
    expect(await ler("/api/medicoes/5")).toEqual({ vez: 2 });
    expect(await ler("/api/medicoes/5")).toEqual({ vez: 3 });
    expect(await noAr).toEqual({ vez: 1 });
  });

  it("a falha chega a cada um que já tinha pedido; quem pede depois dela tenta de novo", async () => {
    api.mockRejectedValueOnce(new Error("fora do ar")).mockResolvedValue({ ok: true });
    const { ler } = abrirLeituraJunta();
    const um = ler("/api/siga"), outro = ler("/api/siga");
    await expect(um).rejects.toThrow("fora do ar");
    await expect(outro).rejects.toThrow("fora do ar");
    expect(api).toHaveBeenCalledTimes(1);
    expect(await ler("/api/siga")).toEqual({ ok: true });
  });
});

describe("useApareceJunto: o formulário espera o que vem acima dele", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const espera = (chegou: boolean) => renderHook(({ chegou }: { chegou: boolean }) => useApareceJunto(chegou), { initialProps: { chegou } });

  it("aparece quando chega e não some mais, nem numa releitura", () => {
    const { result, rerender } = espera(false);
    expect(result.current).toBe(false);
    rerender({ chegou: true });
    expect(result.current).toBe(true);
    rerender({ chegou: false });
    expect(result.current).toBe(true);
  });

  it("o que demora segura no máximo meio segundo", () => {
    const { result } = espera(false);
    act(() => { vi.advanceTimersByTime(ESPERA_MAXIMA_MS - 1); });
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current).toBe(true);
  });

  it("o que já chegou não espera nada", () => {
    expect(espera(true).result.current).toBe(true);
  });
});
