import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { desfazerRegistro, RecusaDoDesfazer, useAoDesfazerDeFora, type TentarDesfazer } from "./desfazerRegistro";
import { ProvedorMensagens, useMensagem, useRetirarMensagem } from "./mensagemFlutuante";

// O Desfazer sem resposta do servidor (docs/adr/0025): a falha fica no passo, com outra chance ate' o prazo do servidor.

const PRAZO = 55_000;
const semRede = () => new ApiErro(0, "Sem conexão com o servidor.");

function Passo({ pedir, jaDesfeito = async () => false, aoDesfazer }: { pedir: () => Promise<unknown>; jaDesfeito?: () => Promise<boolean>; aoDesfazer: () => void }) {
  const mostrar = useMensagem(), retirar = useRetirarMensagem();
  const naTela = useRef(true);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);
  const [falha, setFalha] = useState<{ frase: string; tentar: TentarDesfazer | null } | null>(null);
  const [ate] = useState(() => Date.now() + PRAZO);
  return (
    <>
      <button type="button" onClick={() => void desfazerRegistro({ pedir, jaDesfeito, ate, oQue: "o registro do envio",
        onde: "Obra de Exemplo, 3ª medição", medicaoId: 3, mostrar, retirar, feito: { titulo: "Registro do envio desfeito." },
        aoFalhar: (frase, tentar) => { setFalha({ frase, tentar: tentar ?? null }); return naTela.current; },
        aoDesfazer: () => { setFalha(null); aoDesfazer(); return naTela.current; } })}>Desfazer</button>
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

  it("sem resposta e sem conseguir conferir, a tela não nega; a recusa seguinte também se confere e vira “desfeito”", async () => {
    const pedir = vi.fn().mockRejectedValueOnce(semRede()).mockRejectedValue(new ApiErro(409, "O envio já foi desfeito."));
    const jaDesfeito = vi.fn().mockRejectedValueOnce(semRede()).mockResolvedValue(true);
    const feito = vi.fn();
    render(<Passo pedir={pedir} jaDesfeito={jaDesfeito} aoDesfazer={feito} />);
    await clicar("Desfazer");
    expect(screen.getByRole("alert").textContent).toContain("O servidor não respondeu. Não dá para saber se o registro do envio foi desfeito.");
    expect(screen.getByRole("alert").textContent).not.toContain("Não foi possível desfazer");
    await clicar("Tentar novamente");
    expect(feito).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sem saber se desfez, o botão segue depois do prazo: só confere, sem pedir de novo", async () => {
    const pedir = vi.fn().mockRejectedValue(semRede());
    render(<Passo pedir={pedir} jaDesfeito={vi.fn().mockRejectedValueOnce(semRede()).mockResolvedValue(false)} aoDesfazer={() => {}} />);
    await clicar("Desfazer");
    await act(async () => { await vi.advanceTimersByTimeAsync(PRAZO + 10); });
    await clicar("Tentar novamente");
    expect(pedir).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe("O prazo para desfazer passou.");
  });

  function Reler({ aoReler }: { aoReler: () => void }) { useAoDesfazerDeFora(aoReler); return null; }
  const comPagina = (passo: boolean, pedir: () => Promise<unknown>, reler = vi.fn()) => (
    <ProvedorMensagens><Reler aoReler={reler} />{passo && <Passo pedir={pedir} aoDesfazer={() => {}} />}</ProvedorMensagens>
  );
  it("o primeiro clique já diz que está desfazendo; o resultado toma o lugar, e a falha que aparece no passo tira a mensagem", async () => {
    let responder: (v?: unknown) => void = () => {}, falhar: (e: Error) => void = () => {};
    const pedir = () => new Promise((sim, nao) => { responder = sim; falhar = nao; });
    const { container } = render(comPagina(true, pedir));
    const mensagens = () => [...document.querySelectorAll(".k-toast")].map(t => t.textContent);
    await clicar("Desfazer");
    expect(mensagens()).toEqual([expect.stringContaining("Desfazendo…Obra de Exemplo, 3ª medição")]);
    await act(async () => { responder(); });
    expect(mensagens()).toEqual([expect.stringContaining("Registro do envio desfeito.")]);
    fireEvent.click(screen.getByRole("button", { name: "Fechar a mensagem" }));
    await clicar("Desfazer");
    await act(async () => { falhar(new ApiErro(409, "O prazo para desfazer passou.")); });
    expect(mensagens()).toEqual([]);
    expect(container.querySelector("[role=alert]")!.textContent).toContain("O prazo para desfazer passou.");
  });

  it("com a pessoa em outra página, a falha fica no canto com a obra e a medição, e o botão tenta de novo", async () => {
    let falhar: (e: Error) => void = () => {};
    const reler = vi.fn();
    const pedir = vi.fn().mockImplementationOnce(() => new Promise((_, nao) => { falhar = nao; })).mockResolvedValue({});
    const { rerender } = render(comPagina(true, pedir, reler));
    await clicar("Desfazer");
    rerender(comPagina(false, pedir, reler));
    await act(async () => { falhar(semRede()); });
    const alerta = screen.getByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível desfazer o registro do envio");
    expect(alerta.textContent).toContain("Obra de Exemplo, 3ª medição. Sem conexão com o servidor.");
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.getByRole("alert")).toBeTruthy();                 // nao some sozinha
    await clicar("Tentar novamente");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Registro do envio desfeito.")).toBeTruthy();
    expect(reler.mock.calls).toEqual([[3]]);                         // a pagina aberta agora sabe de qual medicao e'
  });

  it("em outra página, a recusa do servidor diz o motivo, sem segunda chance", async () => {
    let falhar: (e: Error) => void = () => {};
    const pedir = () => new Promise((_, nao) => { falhar = nao; });
    const { rerender } = render(comPagina(true, pedir));
    await clicar("Desfazer");
    rerender(comPagina(false, pedir));
    await act(async () => { falhar(new ApiErro(409, "Outro envio foi registrado depois")); });
    expect(screen.getByRole("alert").textContent).toContain("Obra de Exemplo, 3ª medição. Outro envio foi registrado depois.");
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });
});
