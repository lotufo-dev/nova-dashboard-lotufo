import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Botao, MS_CONFIRMACAO, Soltar, useConfirmacao } from "./medicaoKit";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

// #1006: o botao que confirma no proprio lugar
function Salvar({ ocupado }: { ocupado?: boolean }) {
  const [confirmacao, confirmar] = useConfirmacao("Salvo", "Processo salvo.");
  return <Botao ocupado={ocupado} gerundio="Salvando…" confirmacao={confirmacao} onClick={confirmar}>Salvar</Botao>;
}

describe("Botao: resposta ao clique (#1006)", () => {
  it("confirma no próprio botão, anuncia na região viva e volta ao texto normal", () => {
    render(<Salvar />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");                     // a regiao viva existe antes do feito
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const botao = screen.getByRole("button", { name: "Salvo" });
    expect(botao.getAttribute("data-estado")).toBe("confirmado");
    expect(botao.querySelector(".k-botao__visto")).not.toBeNull();
    // o texto do feito vem na propria caixa, que sobe ao entrar (video 5); o visto se desenha depois dele (kit.css)
    expect(botao.querySelector(".k-botao__feito")?.textContent).toBe("Salvo");
    expect(status.textContent).toBe("Processo salvo.");
    act(() => { vi.advanceTimersByTime(MS_CONFIRMACAO); });
    expect(screen.getByRole("button", { name: "Salvar" }).getAttribute("data-estado")).toBeNull();
    expect(status.textContent).toBe("");
  });

  it("clicar de novo reinicia a conta", () => {
    render(<Salvar />);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    act(() => { vi.advanceTimersByTime(MS_CONFIRMACAO - 500); });
    fireEvent.click(screen.getByRole("button", { name: "Salvo" }));
    act(() => { vi.advanceTimersByTime(MS_CONFIRMACAO - 500); });
    expect(screen.getByRole("button", { name: "Salvo" })).toBeTruthy();
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getByRole("button", { name: "Salvar" })).toBeTruthy();
  });

  it("ocupado: o gerúndio no lugar do texto, aria-busy e sem segundo clique", () => {
    const clique = vi.fn();
    render(<Botao ocupado gerundio="Enviando…" onClick={clique}>Enviar</Botao>);
    const botao = screen.getByRole("button", { name: "Enviando…" });
    expect(botao.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(botao);
    expect(clique).not.toHaveBeenCalled();
  });

  it("sem confirmação, não desenha região viva", () => {
    render(<Botao>Abrir</Botao>);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("Soltar", () => {
  afterEach(() => cleanup());

  it("clicar em qualquer ponto da caixa abre a escolha, não só no “escolha” (pedido do dono, #1072)", () => {
    const aoEscolher = vi.fn();
    render(<Soltar texto="Arraste os PDFs" varios aceitar=".pdf" aoEscolher={aoEscolher} />);
    const caixa = document.querySelector(".k-soltar") as HTMLElement;
    const campo = caixa.querySelector("input[type=file]") as HTMLInputElement;
    const clique = vi.spyOn(campo, "click");
    fireEvent.click(caixa.querySelector(".k-soltar__icone")!);
    expect(clique).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "escolha" }));
    expect(clique).toHaveBeenCalledTimes(2);
    fireEvent.change(campo, { target: { files: [new File(["%PDF"], "a.pdf", { type: "application/pdf" })] } });
    expect(aoEscolher).toHaveBeenCalledTimes(1);
  });

  it("desligada, o clique na caixa não abre nada", () => {
    render(<Soltar texto="Arraste os PDFs" aoEscolher={() => {}} desligado />);
    const caixa = document.querySelector(".k-soltar") as HTMLElement;
    const clique = vi.spyOn(caixa.querySelector("input[type=file]") as HTMLInputElement, "click");
    fireEvent.click(caixa);
    expect(clique).not.toHaveBeenCalled();
  });

  it("dentro da trava desligada, o arquivo solto na caixa não entra; religada, entra", () => {
    const aoEscolher = vi.fn();
    const caixa = (desligada: boolean) => <fieldset disabled={desligada}><Soltar texto="Arraste os PDFs" aoEscolher={aoEscolher} /></fieldset>;
    const { rerender } = render(caixa(true));
    const soltar = () => fireEvent.drop(document.querySelector(".k-soltar")!, { dataTransfer: { files: [new File(["%PDF"], "a.pdf", { type: "application/pdf" })] } });
    soltar();
    expect(aoEscolher).not.toHaveBeenCalled();
    rerender(caixa(false));
    soltar();
    expect(aoEscolher).toHaveBeenCalledTimes(1);
  });
});
