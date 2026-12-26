import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Botao, CampoRotulo, LinhaLista, Lista, Soltar, Tirar } from "./medicaoKit";
import { Vazio } from "./pecasKit";

// O foco do teclado quando o controle em uso sai da tela: fica na caixa dele, e nao no corpo da pagina.

afterEach(cleanup);
const depois = () => act(async () => { await new Promise(ok => setTimeout(ok, 5)); });

describe("o foco não se perde", () => {
  it("o Anexar que vira Remover: o foco fica na linha do arquivo, não no botão de remover", async () => {
    function Tela() {
      const [tem, setTem] = useState(false);
      return <Lista><LinhaLista icone="arquivo" titulo="Registro fotográfico" acao={tem
        ? <Tirar rotulo="Remover fotos.pdf" aoTirar={() => setTem(false)} />
        : <Botao onClick={() => setTem(true)}>Anexar</Botao>} /></Lista>;
    }
    render(<Tela />);
    screen.getByRole("button", { name: "Anexar" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Anexar" }));
    expect(document.activeElement).toBe(screen.getByRole("listitem"));
    // e a volta; a linha so' aceita foco enquanto o tem
    act(() => { screen.getByRole("button", { name: "Remover fotos.pdf" }).focus(); });
    expect(screen.getByRole("listitem").hasAttribute("tabindex")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Remover fotos.pdf" }));
    expect(document.activeElement).toBe(screen.getByRole("listitem"));
  });

  it("quem já saiu dali não é puxado de volta", async () => {
    const { rerender } = render(<><Lista><LinhaLista icone="arquivo" titulo="Fotos" acao={<Botao>Anexar</Botao>} /></Lista><input aria-label="Outro" /></>);
    screen.getByRole("button", { name: "Anexar" }).focus();
    act(() => { screen.getByLabelText("Outro").focus(); });
    rerender(<><Lista><LinhaLista icone="feito" titulo="Fotos" /></Lista><input aria-label="Outro" /></>);
    await depois();
    expect(document.activeElement).toBe(screen.getByLabelText("Outro"));
  });

  it("o botão que espera outra ação terminar fica com o foco e não age", () => {
    const tirar = vi.fn();
    render(<Tirar rotulo="Remover fotos.pdf" desligado aoTirar={tirar} />);
    const botao = screen.getByRole("button", { name: "Remover fotos.pdf" });
    botao.focus();
    fireEvent.click(botao);
    expect(tirar).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(botao);
    expect(botao.getAttribute("aria-disabled")).toBe("true");
  });

  it("a área de soltar que vira o arquivo escolhido: o foco fica no campo", () => {
    function Tela() {
      const [f, setF] = useState<File | null>(null);
      return <CampoRotulo rotulo="E-mail enviado">{f ? <span>{f.name}</span> : <Soltar linha texto="Arraste o .eml" aceitar=".eml" aoEscolher={a => setF(a[0])} />}</CampoRotulo>;
    }
    const { container } = render(<Tela />);
    screen.getByRole("button", { name: /escolha/ }).focus();
    fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "envio.eml")] } });
    expect(document.activeElement).toBe(container.querySelector(".k-campo"));
  });

  it("Limpar filtros some com o vazio: o foco fica no cartão da lista", async () => {
    function Tela() {
      const [vazio, setVazio] = useState(true);
      return <section className="k-cartao">{vazio ? <Vazio tipo="filtro" aoLimparFiltros={() => setVazio(false)}>Nada com esses filtros.</Vazio> : <p>Lista</p>}</section>;
    }
    const { container } = render(<Tela />);
    screen.getByRole("button", { name: "Limpar filtros" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await depois();
    expect(document.activeElement).toBe(container.querySelector("section"));
  });
});
