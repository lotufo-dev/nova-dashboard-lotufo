import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { lazy, type ReactNode, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LimiteDaTela from "./LimiteDaTela";
import { TENTA_DE_NOVO_MS } from "./SemServidor";
import { TelaSemConexao } from "./sobDemanda";

// A tela que chega sob demanda e nao chegou porque o servidor nao responde: a falha fica no lugar da pagina, com a moldura de pe'.

const Quebra = ({ erro }: { erro: unknown }): never => { throw erro; };
const versao = vi.fn<() => Promise<"mesma" | "outra" | null>>();
const recarregar = vi.fn();
const limite = (chave: string, dentro: ReactNode) =>
  <LimiteDaTela chave={chave} versao={versao} recarregar={recarregar}><Suspense fallback={<p>espera</p>}>{dentro}</Suspense></LimiteDaTela>;
const passar = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); vi.spyOn(console, "error").mockImplementation(() => {}); versao.mockResolvedValue(null); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); versao.mockReset(); recarregar.mockReset(); });

describe("a tela sob demanda que não chegou por falta de conexão", () => {
  it("de uma tela aberta para outra que não chega: o motivo no lugar da página, e some ao ir para outra", async () => {
    const Outra = lazy(() => Promise.reject(new TelaSemConexao()));
    const { rerender } = render(limite("/inicio", <p>Início</p>));
    rerender(limite("/financeiro", <Outra />));
    await passar();
    expect(screen.getByRole("alert").textContent).toContain("Sem conexão com o servidor.");
    rerender(limite("/inicio", <p>Início</p>));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Início")).toBeTruthy();
  });

  it("Tentar novamente, e a tentativa sozinha, só recarregam quando o servidor responde", async () => {
    render(limite("/financeiro", <Quebra erro={new TelaSemConexao()} />));
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await passar();
    expect(versao).toHaveBeenCalledTimes(1);
    expect(recarregar).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeTruthy();
    versao.mockResolvedValue("mesma");
    await passar(TENTA_DE_NOVO_MS);
    expect(recarregar).toHaveBeenCalledTimes(1);
  });

  it("a tentativa que ainda esperava o servidor não recarrega a página depois de a pessoa ir para outra tela", async () => {
    let responder = (_v: "mesma" | null) => {};
    versao.mockReturnValue(new Promise(ok => { responder = ok; }));
    const { rerender } = render(limite("/financeiro", <Quebra erro={new TelaSemConexao()} />));
    await passar(TENTA_DE_NOVO_MS);
    expect(versao).toHaveBeenCalledTimes(1);
    rerender(limite("/inicio", <p>Início</p>));
    expect(screen.getByText("Início")).toBeTruthy();
    responder("mesma");
    await passar();
    expect(recarregar).not.toHaveBeenCalled();
  });

  it("outro erro segue para o limite de fora (ErrorBoundary)", () => {
    expect(() => render(limite("/x", <Quebra erro={new Error("defeito")} />))).toThrow("defeito");
  });
});
