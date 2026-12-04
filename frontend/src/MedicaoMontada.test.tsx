import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FaixaPasso, PassoCartao, Passos } from "./Passos";

// #722: a pagina da medicao como o dono montou (16/11/2026). As pecas do alto e da barra, sem a pagina em volta:
// as abas dos passos, o valor grande com o rotulo dele, o Resumo em faixa e a Linha do tempo.


afterEach(cleanup);

describe("abas dos passos (#722)", () => {
  const barra = (extra: Partial<Parameters<typeof Passos>[0]> = {}) => {
    const aoIr = vi.fn();
    render(<Passos passos={[1, 2, 3, 4, 5, 6]} atual={3} vendo={3} datas={{ 1: "19/10", 2: "09/11" }} aoIr={aoIr} {...extra} />);
    return aoIr;
  };
  const aba = (nome: RegExp) => screen.getByRole("button", { name: nome }).closest("li")!;

  it("cada aba traz o número do passo, o nome e a situação: feito com a data, o da vez em andamento, o futuro sem sinal", () => {
    barra();
    const feito = aba(/^Passo 1: Planilha e carta, feito em 19\/10$/);
    expect(feito.className).toBe("passo passo--feito");
    expect(feito.querySelector(".passo__num")!.textContent).toBe("1");
    expect(feito.querySelector(".glifo--feito")).not.toBeNull();
    expect(feito.querySelector(".passo__data")!.textContent).toBe("19/10");
    const atual = aba(/^Passo 3: Espelhos$/);
    expect(atual.className).toBe("passo passo--atual passo--aberto");
    expect(atual.getAttribute("aria-current")).toBe("step");
    expect(atual.querySelector(".glifo--andamento")).not.toBeNull();
    expect(atual.querySelector(".passo__data")).toBeNull();
    const futuro = aba(/^Passo 6: Pagamento$/);
    expect(futuro.className).toBe("passo passo--futuro");
    expect(futuro.querySelector(".glifo")).toBeNull();
    expect(futuro.querySelector(".passo__num")!.textContent).toBe("6");
  });

  it("o clique na aba pede o passo dela; a aba aberta pode ser outra que não a da vez", () => {
    const aoIr = barra({ vendo: 1 });
    expect(aba(/^Passo 1: /).className).toContain("passo--aberto");
    expect(aba(/^Passo 3: /).className).not.toContain("passo--aberto");
    fireEvent.click(screen.getByRole("button", { name: /^Passo 2: Análise do órgão/ }));
    expect(aoIr).toHaveBeenCalledWith(2);
  });

  it("na obra sem planilha/carta as quatro abas levam os números 1 a 4; a metade em espera leva o sinal de atenção", () => {
    barra({ passos: [3, 4, 5, 6], atual: 5, vendo: 5, datas: {}, espera: true });
    expect(screen.getAllByRole("listitem").map(li => li.querySelector(".passo__num")!.textContent)).toEqual(["1", "2", "3", "4"]);
    const espera = aba(/^Passo 3: Envio da nota · em espera$/);
    expect(espera.className).toBe("passo passo--espera passo--aberto");
    expect(espera.querySelector(".glifo--breve")).not.toBeNull();
  });

  it("medição cancelada no passo 3: só os passos com data levam o visto; os que não aconteceram ficam sem sinal", () => {
    // `atual` 0 = encerrada por excecao; a planilha foi enviada e o boletim chegou, e nada mais aconteceu
    barra({ atual: 0, vendo: 1, datas: { 1: "19/10", 2: "09/11", 3: null, 4: null, 5: null, 6: null } });
    for (const n of [1, 2]) {
      const feito = aba(new RegExp(`^Passo ${n}: .*, feito em`));
      expect(feito.className).toContain("passo--feito");
      expect(feito.querySelector(".glifo--feito")).not.toBeNull();
    }
    for (const nome of ["Espelhos", "Notas", "Envio da nota", "Pagamento"]) {
      const li = screen.getByRole("button", { name: new RegExp(`^Passo \\d: ${nome}$`) }).closest("li")!;
      expect(li.className).toBe("passo passo--encerrado");
      expect(li.querySelector(".glifo")).toBeNull();
      expect(li.getAttribute("aria-current")).toBeNull();
    }
    // nenhum passo e' "o da vez" numa medicao encerrada
    expect(document.querySelectorAll(".glifo--andamento")).toHaveLength(0);
    cleanup();
    // fora da excecao, o passo feito sem data conhecida continua com o visto
    barra({ atual: 4, vendo: 4, datas: { 1: "19/10" } });
    expect(aba(/^Passo 2: Análise do órgão$/).className).toBe("passo passo--feito");
    expect(aba(/^Passo 2: Análise do órgão$/).querySelector(".glifo--feito")).not.toBeNull();
  });

  it("o passo futuro abre dentro do painel com o nome e “Libera depois do passo N”; a faixa oferece voltar ao passo da vez", () => {
    const aoVoltar = vi.fn();
    render(<>
      <FaixaPasso vendo={5} atual={3} passos={[1, 2, 3, 4, 5, 6]} aoVoltar={aoVoltar} />
      <PassoCartao n={5} atual={3} passos={[1, 2, 3, 4, 5, 6]} />
    </>);
    const passo = screen.getByRole("region", { name: "Envio da nota" });
    expect(within(passo).getByRole("heading", { name: "Envio da nota", level: 2 })).toBeTruthy();
    expect(within(passo).getByText("Passo 5")).toBeTruthy();
    expect(within(passo).getByText("Libera depois do passo 4")).toBeTruthy();
    expect(screen.getByText("Você está vendo o passo 5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Voltar ao passo atual" }));
    expect(aoVoltar).toHaveBeenCalled();
  });
});
