import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { partesDaObra } from "./listaObras";
import NomeObra from "./NomeObra";

describe("NomeObra", () => {
  it("põe o número do contrato em cinza e o nome no destaque de quem o cerca", () => {
    const { container } = render(<a className="nome-link" href="/obras/1"><NomeObra obra="001/2025 · Pavimentação Obra Própria" numero="001/2025" /></a>);
    expect(container.textContent).toBe("001/2025 · Pavimentação Obra Própria");
    expect(container.querySelector(".nome-obra__numero")?.textContent).toBe("001/2025 ·");
    // o nome inteiro e' o nome acessivel do link (o leitor de tela diz o numero e o nome, com o espaco entre eles)
    expect(screen.getByRole("link", { name: "001/2025 · Pavimentação Obra Própria" })).toBeTruthy();
  });

  it("sem número, mostra o nome como veio, sem marca nenhuma", () => {
    const { container } = render(<p><NomeObra obra="Obra Própria" numero={null} /></p>);
    expect(container.querySelector("p")?.innerHTML).toBe("Obra Própria");
  });

  it("não adivinha o número pelo texto: só separa o que o servidor disse que é o número", () => {
    expect(partesDaObra("001/2025 · Pavimentação Obra Própria")).toEqual({ numero: null, nome: "001/2025 · Pavimentação Obra Própria" });
    expect(partesDaObra("001/2025 · Pavimentação Obra Própria", "001/2025")).toEqual({ numero: "001/2025", nome: "Pavimentação Obra Própria" });
    // número que não abre o nome (resposta de antes, obra trocada): o nome fica inteiro
    expect(partesDaObra("Obra Própria", "001/2025")).toEqual({ numero: null, nome: "Obra Própria" });
  });
});
