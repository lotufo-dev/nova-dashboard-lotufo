import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { desfazerRegistro, RecusaDoDesfazer, type TentarDesfazer } from "./desfazerRegistro";

// O Desfazer sem resposta do servidor (docs/adr/0025): a falha fica no passo, com outra chance ate' o prazo do servidor.

const PRAZO = 55_000;
const semRede = () => new ApiErro(0, "Sem conexão com o servidor.");

function Passo({ pedir, jaDesfeito, aoDesfazer }: { pedir: () => Promise<unknown>; jaDesfeito?: () => Promise<boolean>; aoDesfazer: () => void }) {
  const [falha, setFalha] = useState<{ frase: string; tentar: TentarDesfazer | null } | null>(null);
  const [ate] = useState(() => Date.now() + PRAZO);
  return (
    <>
      <button type="button" onClick={() => void desfazerRegistro({ pedir, jaDesfeito, ate, oQue: "o registro do envio",
        aoFalhar: (frase, tentar) => setFalha({ frase, tentar: tentar ?? null }), aoDesfazer: () => { setFalha(null); aoDesfazer(); } })}>Desfazer</button>
      {falha && <RecusaDoDesfazer frase={falha.frase} tentar={falha.tentar} />}
    </>
  );
}
const trazidos: Element[] = [];
const clicar = async (nome: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: nome })); }); };

beforeEach(() => { vi.useFakeTimers(); trazidos.length = 0; Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); }; });
afterEach(() => { cleanup(); vi.useRealTimers(); Reflect.deleteProperty(Element.prototype, "scrollIntoView"); });

describe("Desfazer sem resposta do servidor", () => {
  it("a falha vem para a vista e oferece tentar de novo; a segunda vez desfaz", async () => {
    const pedir = vi.fn().mockRejectedValueOnce(semRede()).mockResolvedValue({});
    const feito = vi.fn();
    render(<Passo pedir={pedir} jaDesfeito={async () => false} aoDesfazer={feito} />);
    await clicar("Desfazer");
    const alerta = screen.getByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível desfazer o registro do envio. Sem conexão com o servidor.");
    expect(trazidos).toEqual([alerta]);
    await clicar("Tentar novamente");
    expect(pedir).toHaveBeenCalledTimes(2);
    expect(feito).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("enquanto tenta, o segundo clique não manda outro pedido; falhando de novo, a chance continua", async () => {
    let falhar: (e: Error) => void = () => {};
    const pedir = vi.fn().mockRejectedValueOnce(semRede()).mockImplementation(() => new Promise((_, nao) => { falhar = nao; }));
    render(<Passo pedir={pedir} aoDesfazer={() => {}} />);
    await clicar("Desfazer");
    await clicar("Tentar novamente");
    await clicar("Tentar novamente");
    expect(pedir).toHaveBeenCalledTimes(2);
    await act(async () => { falhar(semRede()); });
    expect(screen.getByRole("button", { name: "Tentar novamente" }).getAttribute("aria-busy")).toBeNull();
  });

  it("o servidor desfez e só a resposta se perdeu: a tela diz que desfez", async () => {
    const feito = vi.fn();
    render(<Passo pedir={() => Promise.reject(semRede())} jaDesfeito={async () => true} aoDesfazer={feito} />);
    await clicar("Desfazer");
    expect(feito).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("no prazo do servidor a chance sai e o motivo fica; a recusa do servidor não tem segunda chance", async () => {
    const { unmount } = render(<Passo pedir={() => Promise.reject(semRede())} aoDesfazer={() => {}} />);
    await clicar("Desfazer");
    await act(async () => { await vi.advanceTimersByTimeAsync(PRAZO + 10); });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    unmount();
    render(<Passo pedir={() => Promise.reject(new ApiErro(409, "O prazo para desfazer passou."))} aoDesfazer={() => {}} />);
    await clicar("Desfazer");
    expect(screen.getByRole("alert").textContent).toBe("O prazo para desfazer passou.");
  });
});
