import { beforeEach, describe, expect, it, vi } from "vitest";
import { carregarComRecarga, MARCA_RECARREGOU } from "./sobDemanda";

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
