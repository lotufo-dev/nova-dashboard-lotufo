import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Botao } from "./medicaoKit";
import { TEMPO_DE_VER } from "./tempoDeVer";

describe("o botão que manda e-mail", () => {
  beforeEach(() => { vi.useFakeTimers(); TEMPO_DE_VER.ms = 1000; });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("só vale depois de um segundo do e-mail na tela, e a conta recomeça quando ele muda; sem e-mail, o clique vale na hora", () => {
    const mandou = vi.fn(), UM = { corpo: "a" }, OUTRO = { corpo: "b" };
    const botao = (manda: object | null) => <Botao manda={manda} onClick={mandou}>Enviar</Botao>;
    const { rerender } = render(botao(null));
    const clicar = () => fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    clicar();
    expect(mandou).toHaveBeenCalledTimes(1);              // ele diz o que falta para montar
    rerender(botao(UM));
    act(() => { vi.advanceTimersByTime(700); });
    clicar();
    expect(mandou).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button").getAttribute("aria-disabled")).toBe("true");
    act(() => { vi.advanceTimersByTime(400); });
    clicar();
    expect(mandou).toHaveBeenCalledTimes(2);
    rerender(botao(OUTRO));
    clicar();
    expect(mandou).toHaveBeenCalledTimes(2);
  });

  it("o Enter que continua apertado não clica de novo em botão nenhum", () => {
    render(<Botao>Montar o e-mail</Botao>);
    const botao = screen.getByRole("button"), apertar = (repeat: boolean) => {
      const ev = createEvent.keyDown(botao, { key: "Enter", repeat });
      fireEvent(botao, ev);
      return ev.defaultPrevented;
    };
    expect([apertar(false), apertar(true)]).toEqual([false, true]);
  });
});
