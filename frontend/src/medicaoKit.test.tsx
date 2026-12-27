import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Botao, MS_CONFIRMACAO, Soltar, Tirar, useConfirmacao } from "./medicaoKit";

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

  // "Baixando…" e' mais curto que "Baixar PDF com âncoras": o botao encolhia e o "Fechar" ao lado vinha para baixo do mouse
  it("ocupado, não encolhe: guarda a largura do clique, e a devolve no fim", () => {
    const { rerender } = render(<Botao style={{ width: "223.4px" }}>Baixar PDF com âncoras</Botao>);
    const botao = screen.getByRole("button");
    fireEvent.click(botao);
    expect(botao.style.minWidth).toBe("");
    rerender(<Botao style={{ width: "223.4px" }} ocupado gerundio="Baixando…">Baixar PDF com âncoras</Botao>);
    expect(botao.textContent).toBe("Baixando…");
    expect(botao.style.minWidth).toBe("223.4px");
    rerender(<Botao style={{ width: "223.4px" }}>Baixar PDF com âncoras</Botao>);
    expect(botao.style.minWidth).toBe("");
  });

  it("o clique que sobra do clique duplo não age, nem no botão que tomou o lugar do primeiro; no formulário, não envia", () => {
    const abrir = vi.fn(), descartar = vi.fn(), enviar = vi.fn((ev: { preventDefault: () => void }) => ev.preventDefault());
    const { rerender } = render(<Botao onClick={abrir}>Prévia do e-mail</Botao>);
    fireEvent.click(screen.getByRole("button"), { detail: 1 });
    rerender(<Botao key="outro" onClick={descartar}>Descartar</Botao>);
    fireEvent.click(screen.getByRole("button"), { detail: 2 });
    expect([abrir.mock.calls.length, descartar.mock.calls.length]).toEqual([1, 0]);
    fireEvent.click(screen.getByRole("button"), { detail: 1 });       // outro clique, depois
    expect(descartar).toHaveBeenCalledTimes(1);
    rerender(<form onSubmit={enviar}><Botao type="submit">Registrar</Botao></form>);
    fireEvent.click(screen.getByRole("button"), { detail: 1 });
    fireEvent.click(screen.getByRole("button"), { detail: 2 });
    expect(enviar).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button"), { detail: 0 });       // o Enter no campo
    expect(enviar).toHaveBeenCalledTimes(2);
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
});

// o X do arquivo seguinte sobe para o lugar do que saiu
describe("Tirar", () => {
  it("cada clique tira um, pelo mouse ou pelo teclado; o segundo de um clique duplo não tira o arquivo seguinte", () => {
    const aoTirar = vi.fn();
    render(<Tirar rotulo="Tirar a.pdf" aoTirar={aoTirar} />);
    const x = screen.getByRole("button", { name: "Tirar a.pdf" });
    for (const [detail, vezes] of [[1, 1], [2, 1], [1, 2], [0, 3]]) {
      fireEvent.click(x, { detail });
      expect(aoTirar).toHaveBeenCalledTimes(vezes);
    }
  });
});
