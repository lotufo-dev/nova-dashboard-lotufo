import { cleanup, render, screen } from "@testing-library/react";
import { createElement, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baixarPedaco, baixarTela, carregarComRecarga, MARCA_RECARREGOU, PEDACOS, telaSobDemanda } from "./sobDemanda";

describe("tela sob demanda depois de um deploy (#1008)", () => {
  beforeEach(() => sessionStorage.clear());

  it("carrega e limpa a marca de recarga", async () => {
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    const recarregar = vi.fn();
    await expect(carregarComRecarga(() => Promise.resolve({ default: "Tela" }), recarregar)).resolves.toEqual({ default: "Tela" });
    expect(recarregar).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(MARCA_RECARREGOU)).toBeNull();
  });

  it("o arquivo da versao antiga sumiu: recarrega a pagina uma vez", async () => {
    const recarregar = vi.fn();
    const pendente = carregarComRecarga(() => Promise.reject(new Error("404")), recarregar);
    await vi.waitFor(() => expect(recarregar).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(MARCA_RECARREGOU)).toBe("1");
    let resolveu = false;
    void pendente.then(() => { resolveu = true; });
    await Promise.resolve();
    expect(resolveu).toBe(false);
  });

  it("falhou de novo depois de recarregar: o erro segue, sem laco", async () => {
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    const recarregar = vi.fn();
    await expect(carregarComRecarga(() => Promise.reject(new Error("fora do ar")), recarregar)).rejects.toThrow("fora do ar");
    expect(recarregar).not.toHaveBeenCalled();
  });
});

describe("a tela que já está na mão", () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(cleanup);
  const pedaco = () => Promise.resolve({ default: () => "a tela" });
  const abrir = (carregar: typeof pedaco) => {
    let esperas = 0;
    const Espera = () => { esperas += 1; return "espera"; };
    const { container } = render(createElement(Suspense, { fallback: createElement(Espera) }, createElement(telaSobDemanda(carregar))));
    return { container, esperas: () => esperas };
  };

  it("abre no mesmo quadro, sem passar pela espera, e conta como recarga que deu certo", async () => {
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    const carregar = vi.fn(pedaco);
    await baixarPedaco(carregar);
    expect(sessionStorage.getItem(MARCA_RECARREGOU)).toBeNull();
    const { container, esperas } = abrir(carregar);
    expect(container.textContent).toBe("a tela");
    expect(esperas()).toBe(0);
    expect(carregar).toHaveBeenCalledTimes(1);
  });

  it("antes de abrir, baixa o arquivo da tela do endereço; a que já vem na entrada não tem arquivo", () => {
    const pedidos = (Object.keys(PEDACOS) as (keyof typeof PEDACOS)[]).map(t => vi.spyOn(PEDACOS, t).mockResolvedValue({} as never));
    for (const tela of ["inicio", "raiz", "medicoes", "obras"] as const) baixarTela(tela);
    expect(pedidos.flatMap(p => p.mock.calls)).toHaveLength(0);
    baixarTela("medicao");
    expect(PEDACOS.medicao).toHaveBeenCalledTimes(1);
    baixarTela("licitacoes-todas");                  // as quatro abas moram no mesmo arquivo
    expect(PEDACOS.licitacoes).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("sem ela na mão (a que foi pedida antes e não chegou), espera e baixa", async () => {
    const carregar = vi.fn(pedaco).mockRejectedValueOnce(new Error("rede"));
    await baixarPedaco(carregar).catch(() => {});
    expect(abrir(carregar).container.textContent).toBe("espera");
    expect(await screen.findByText("a tela")).toBeTruthy();
  });
});
