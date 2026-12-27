import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Janela } from "./pecasKit";
import { AVISO_JANELA, confirmarRecarga, confirmarSaida, esquecerRascunho, useGuardado, useRascunho } from "./rascunho";
import { ir, useRota } from "./rota";

function Formulario({ sujo }: { sujo: boolean }) {
  useRascunho(sujo);
  useRota();   // assina o roteador (o Voltar so' e' tratado enquanto ha' uma tela montada)
  return null;
}

describe("guarda de rascunho", () => {
  beforeEach(() => { window.history.replaceState(null, "", "/medicoes"); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("trocar de tela com formulário sujo pede confirmação; recusar fica na tela", () => {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Formulario sujo />);
    ir({ tela: "avisos" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/medicoes");
  });

  it("aceitar a confirmação troca de tela", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Formulario sujo />);
    ir({ tela: "avisos" });
    expect(window.location.pathname).toBe("/avisos");
  });

  it("sem rascunho, ou depois de limpo, não pergunta", () => {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { rerender } = render(<Formulario sujo />);
    rerender(<Formulario sujo={false} />);
    ir({ tela: "avisos" });
    expect(confirmar).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/avisos");
  });

  it("filtro da mesma tela e navegação concluída (forcar) não perguntam", () => {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Formulario sujo />);
    ir({ tela: "medicoes" }, { busca: { q: "mt" } });
    expect(window.location.search).toBe("?q=mt");
    ir({ tela: "avisos" }, { forcar: true });
    expect(confirmar).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/avisos");
  });

  it("Voltar do navegador com formulário sujo: recusar repõe a tela; aceitar segue", () => {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Formulario sujo />);
    window.history.pushState(null, "", "/avisos");   // o navegador ja' trocou a URL quando o popstate chega
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/medicoes");
    confirmar.mockReturnValue(true);
    window.history.pushState(null, "", "/avisos");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(window.location.pathname).toBe("/avisos");
  });

  it("o formulário sujo avisa o navegador ao recarregar ou fechar a aba", () => {
    const { unmount } = render(<Formulario sujo />);
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    unmount();
    const livre = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(livre);
    expect(livre.defaultPrevented).toBe(false);
  });
});

describe("a janela com coisa preenchida", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  function Tela({ arquivo = false, guarda = false }: { arquivo?: boolean; guarda?: boolean }) {
    const [aberta, setAberta] = useState(false), [texto, setTexto] = useState("");
    useRascunho(aberta && arquivo);
    return (
      <>
        <button onClick={() => setAberta(true)}>Abrir</button>
        {aberta && (
          <Janela titulo="Dar baixa" guarda={guarda} aoFechar={() => setAberta(false)} pe={<button onClick={() => setAberta(false)}>Cancelar</button>}>
            <label>Motivo <textarea value={texto} onChange={e => setTexto(e.target.value)} /></label>
            <label>Buscar <input type="search" /></label>
          </Janela>
        )}
      </>
    );
  }
  function abrir(props = {}) {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Tela {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    return confirmar;
  }
  const escrever = (rotulo: string, valor: string) => {
    screen.getByLabelText(rotulo).focus();
    fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
  };
  const esc = () => fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  const x = () => fireEvent.click(screen.getByRole("button", { name: "Fechar" }));

  it("o Esc e o X perguntam antes de perder o que se digitou; recusar fica com o texto, aceitar fecha", () => {
    const confirmar = abrir();
    escrever("Motivo", "medição refeita");
    esc();
    x();
    expect(confirmar.mock.calls).toEqual([[AVISO_JANELA], [AVISO_JANELA]]);
    expect((screen.getByLabelText("Motivo") as HTMLTextAreaElement).value).toBe("medição refeita");
    confirmar.mockReturnValue(true);
    esc();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sem nada digitado, com o texto apagado de volta, na busca ou no Cancelar, fecha sem perguntar", () => {
    const confirmar = abrir();
    escrever("Buscar", "obra");
    escrever("Motivo", "a");
    escrever("Motivo", "");
    esc();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    escrever("Motivo", "não era esta");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(confirmar).not.toHaveBeenCalled();
  });

  it("o arquivo escolhido conta como preenchido; a janela que guarda tudo não pergunta", () => {
    const confirmar = abrir({ arquivo: true });
    esc();
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeTruthy();
    cleanup();
    abrir({ arquivo: true, guarda: true });
    esc();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(confirmar).toHaveBeenCalledTimes(1);
  });

  it("o Voltar do navegador com a janela preenchida pergunta; o ato da própria janela que navega, não", () => {
    window.history.replaceState(null, "", "/medicoes");
    const confirmar = abrir();
    render(<Formulario sujo={false} />);
    escrever("Motivo", "medição refeita");
    window.history.pushState(null, "", "/avisos");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/medicoes");
    ir({ tela: "avisos" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/avisos");
  });
});

describe("o texto que fica guardado", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  function Campo() {
    const [texto, setTexto] = useGuardado("nota:12/justificativa");
    return <input aria-label="Justificativa" value={texto} onChange={e => setTexto(e.target.value)} />;
  }
  it("volta ao abrir de novo sem perguntar ao trocar de passo; recarregar pergunta; enviado, é esquecido", () => {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { unmount } = render(<Campo />);
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: "termo em trâmite" } });
    expect(confirmarSaida()).toBe(true);
    unmount();
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(confirmarRecarga()).toBe(false);
    render(<Campo />);
    expect((screen.getByLabelText("Justificativa") as HTMLInputElement).value).toBe("termo em trâmite");
    esquecerRascunho("nota:1");
    expect(confirmarRecarga()).toBe(false);
    esquecerRascunho("nota:12");
    expect(confirmarRecarga()).toBe(true);
    expect(confirmar).toHaveBeenCalledTimes(2);
  });
});
