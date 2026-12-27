import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "./Login";
import MedicoesLista from "./MedicoesLista";
import { esquecer } from "./memoria";
import { calado, jaLidas } from "./memoriaTeste";
import Moldura from "./Moldura";
import { FIM_DA_CARGA } from "./pecasKit";
import { ir } from "./rota";

// "Conferindo…" (memoria.ts, Moldura.tsx): a lista que abriu com a resposta de antes diz, em palavras, que ainda espera o
// servidor. O servidor e' simulado.
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const FILA = "/api/medicoes/lista";
const fila = () => ({
  hoje: "2026-12-02", em_trabalho: "2026-11", obras: [], limites: { dias_alerta: 10, dias_ruim: 20, dias_anexar_nota: 7 },
  numeros: { abertas: 0, com: { lotufo: 0, faturamento: 0, orgao: 0 }, concluidas: 0 }, grupos: [], concluidas: [],
});
const usuario = { id: 1, nome: "Pessoa de Exemplo", perfil: "diretoria", email: "pessoa@exemplo.com.br", permissoes: ["ver_paineis"] } as unknown as Usuario;
const tela = (dentro: React.ReactNode) => <Moldura usuario={usuario} rota={{ tela: "medicoes", aba: "fila" }} ir={ir}>{dentro}</Moldura>;
const abrir = () => render(tela(<MedicoesLista usuario={usuario} ir={ir} />));
const aviso = () => screen.queryByText("Conferindo…");
const passar = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** O servidor segura a Fila ate' o teste soltar (ou derrubar) a resposta. */
function segurarFila() {
  let soltar!: (d: unknown) => void, cair!: (e: Error) => void;
  const p = new Promise((ok, falha) => { soltar = ok; cair = falha; });
  api.mockImplementation((c: string) => (c === FILA ? p : Promise.resolve({})));
  return { soltar, cair };
}

beforeEach(async () => {
  window.history.replaceState(null, "", "/medicoes");
  await jaLidas({ [FILA]: fila() });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => { cleanup(); esquecer(); api.mockReset(); vi.useRealTimers(); });

describe("a conferência demorada diz que ainda está conferindo", () => {
  it("passado 1 s, 'Conferindo…' aparece numa região que o leitor de tela já ouvia; a resposta o tira e o fim é lido", async () => {
    const { soltar } = segurarFila();
    abrir();
    const regiao = document.querySelector(".k-conferindo");
    expect(regiao?.getAttribute("aria-live")).toBe("polite");
    passar(999);
    expect(aviso()).toBeNull();
    passar(1);
    expect(aviso()).not.toBeNull();
    expect(regiao!.contains(aviso())).toBe(true);
    await act(async () => { soltar(fila()); });
    expect(aviso()).toBeNull();
    passar(100);
    expect(document.getElementById("k-anuncio-carga")!.textContent).toBe(FIM_DA_CARGA);
  });

  it("a conferência rápida não escreve nada", async () => {
    const { soltar } = segurarFila();
    abrir();
    passar(900);
    await act(async () => { soltar(fila()); });
    passar(5_000);
    expect(aviso()).toBeNull();
  });

  it("a conferência que falha tira o aviso e mostra a falha", async () => {
    const { cair } = segurarFila();
    abrir();
    passar(2_000);
    await act(async () => { cair(new Error("caiu")); });
    expect(aviso()).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível ler as medições.");
  });

  it("sair da lista antes da resposta leva o aviso junto: a página seguinte não está conferindo nada", () => {
    segurarFila();
    const { rerender } = abrir();
    passar(2_000);
    expect(aviso()).not.toBeNull();
    rerender(tela(<p>A medição</p>));
    expect(aviso()).toBeNull();
    // e a que ainda nao tinha passado de 1 s nao aparece depois, na pagina dos outros
    rerender(tela(<MedicoesLista usuario={usuario} ir={ir} />));
    passar(500);
    rerender(tela(<p>A medição</p>));
    passar(5_000);
    expect(aviso()).toBeNull();
  });

  it("a primeira visita, sem resposta de antes, segue com o esqueleto e o aviso dele", () => {
    esquecer();
    api.mockImplementation(calado);
    abrir();
    passar(5_000);
    expect(aviso()).toBeNull();
    expect(screen.getByText("Carregando as medições")).toBeTruthy();
  });
});
