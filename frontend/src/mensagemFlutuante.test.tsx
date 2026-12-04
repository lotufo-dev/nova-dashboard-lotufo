import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProvedorMensagens, useMensagem, type Mensagem } from "./mensagemFlutuante";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function Disparo({ mensagem, rotulo = "Disparar" }: { mensagem: Mensagem; rotulo?: string }) {
  const mostrar = useMensagem();
  return <button type="button" onClick={() => mostrar(mensagem)}>{rotulo}</button>;
}

// um segundo por vez: cada segundo e' um novo setTimeout, marcado depois que o React aplica o anterior
const passar = (s: number) => { for (let i = 0; i < s; i++) act(() => { vi.advanceTimersByTime(1000); }); };

describe("mensagem flutuante", () => {
  it("a pilha é região viva desde o início; a mensagem é status com título, texto e X", () => {
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Envio registrado.", texto: "BRT · medição 12" }} /></ProvedorMensagens>);
    const pilha = document.querySelector(".k-toast-pilha")!;
    expect(pilha.getAttribute("aria-live")).toBe("polite");
    expect(pilha.children).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    const toast = screen.getByRole("status");
    expect(toast.className).toBe("k-toast");
    expect(toast.textContent).toContain("Envio registrado.BRT · medição 12");
    fireEvent.click(screen.getByRole("button", { name: "Fechar a mensagem" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("some sozinha em 6 s e para com o mouse em cima", () => {
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Processo acompanhado." }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(3);
    fireEvent.mouseEnter(screen.getByRole("status"));
    passar(10);
    expect(screen.getByRole("status")).toBeTruthy();
    fireEvent.mouseLeave(screen.getByRole("status"));
    passar(2);
    expect(screen.getByRole("status")).toBeTruthy();
    passar(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("com Desfazer: 15 s contando no botão (sem parar), e o clique chama o desfazer e fecha", () => {
    const desfazer = vi.fn();
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Nota marcada como recebida.", desfazer }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    const botao = screen.getByRole("button", { name: "Desfazer" });
    expect(botao.textContent).toBe("Desfazer (15 s)");
    expect(botao.className).toBe("k-botao k-botao--contorno k-botao--pequeno");
    fireEvent.mouseEnter(screen.getByRole("status"));       // o prazo do desfazer nao para
    passar(4);
    expect(botao.textContent).toBe("Desfazer (11 s)");
    fireEvent.click(botao);
    expect(desfazer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("o Desfazer some aos 15 s sem chamar nada", () => {
    const desfazer = vi.fn();
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Arquivada.", desfazer }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(14);
    expect(screen.getByRole("button", { name: "Desfazer" }).textContent).toBe("Desfazer (1 s)");
    passar(1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(desfazer).not.toHaveBeenCalled();
  });

  it("uma por vez: a nova troca a anterior e recomeça o tempo", () => {
    render(<ProvedorMensagens>
      <Disparo rotulo="Um" mensagem={{ titulo: "Primeira." }} /><Disparo rotulo="Dois" mensagem={{ titulo: "Segunda." }} />
    </ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Um" }));
    passar(5);
    fireEvent.click(screen.getByRole("button", { name: "Dois" }));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("Segunda.");
    passar(5);
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("acima da faixa de instalação, quando ela existe; fora do provedor, não faz nada", () => {
    render(<ProvedorMensagens acimaDoRodape><span /></ProvedorMensagens>);
    expect(document.querySelector(".k-toast-pilha")!.className).toBe("k-toast-pilha k-toast-pilha--acima-do-rodape");
    cleanup();
    render(<Disparo mensagem={{ titulo: "Sem provedor." }} />);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
