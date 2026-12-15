import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buscaDaOrdem, CabecaOrdenavel, ordemDaBusca, ordenarPor, proximaOrdem, useDeslize, type OrdemColuna } from "./ordenacao";

// A peca de base da tabela que ordena por coluna (#1010): a ordem no endereco, o ciclo do clique, a ordenacao estavel
// com o vazio no fim, o aria-sort e o deslize das linhas (sem deslize com movimento reduzido).

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("a ordem no endereço", () => {
  it("lê e escreve o sentido pelo sinal; coluna desconhecida não ordena", () => {
    expect(ordemDaBusca("-valor", ["valor", "nome"])).toEqual({ coluna: "valor", sentido: "descending" });
    expect(ordemDaBusca("nome", ["valor", "nome"])).toEqual({ coluna: "nome", sentido: "ascending" });
    expect(ordemDaBusca("xyz", ["valor"])).toBeNull();
    expect(ordemDaBusca(undefined, ["valor"])).toBeNull();
    expect(buscaDaOrdem({ coluna: "valor", sentido: "descending" })).toBe("-valor");
    expect(buscaDaOrdem(null)).toBeNull();
  });

  it("o clique: coluna nova no sentido dela, a mesma inverte, invertida volta à padrão", () => {
    const a = proximaOrdem(null, "valor", "descending");
    expect(a).toEqual({ coluna: "valor", sentido: "descending" });
    const b = proximaOrdem(a, "valor", "descending");
    expect(b).toEqual({ coluna: "valor", sentido: "ascending" });
    expect(proximaOrdem(b, "valor", "descending")).toBeNull();
    expect(proximaOrdem(b, "nome", "ascending")).toEqual({ coluna: "nome", sentido: "ascending" });
  });
});

describe("ordenarPor", () => {
  const xs = [{ n: "b", v: 2 }, { n: "a", v: null }, { n: "c", v: 2 }, { n: "á", v: 5 }];
  const chaves = { v: (x: { v: number | null }) => x.v, n: (x: { n: string }) => x.n };
  it("ordena nos dois sentidos, estável no empate, com o vazio sempre no fim", () => {
    expect(ordenarPor(xs, { coluna: "v", sentido: "descending" }, chaves).map(x => x.n)).toEqual(["á", "b", "c", "a"]);
    expect(ordenarPor(xs, { coluna: "v", sentido: "ascending" }, chaves).map(x => x.n)).toEqual(["b", "c", "á", "a"]);
    expect(ordenarPor(xs, { coluna: "n", sentido: "ascending" }, chaves).map(x => x.n)).toEqual(["a", "á", "b", "c"]);
  });
  it("sem ordem, a lista volta como veio (e a original não muda)", () => {
    const r = ordenarPor(xs, null, chaves);
    expect(r).toEqual(xs);
    expect(r).not.toBe(xs);
  });
});

describe("CabecaOrdenavel", () => {
  function Tabela() {
    const [ordem, setOrdem] = useState<OrdemColuna | null>(null);
    return (
      <table><thead><tr>
        <CabecaOrdenavel coluna="nome" rotulo="Obra" inicial="ascending" ordem={ordem} aoOrdenar={setOrdem} />
        <CabecaOrdenavel coluna="valor" rotulo="Valor" numero ordem={ordem} aoOrdenar={setOrdem} />
      </tr></thead></table>
    );
  }
  it("o botão no cabeçalho ordena e o th diz o sentido em aria-sort", () => {
    render(<Tabela />);
    const [obra, valor] = screen.getAllByRole("columnheader");
    expect(obra.getAttribute("aria-sort")).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "Valor" }));
    expect(valor.getAttribute("aria-sort")).toBe("descending");
    expect(obra.getAttribute("aria-sort")).toBe("none");
    expect(valor.className).toContain("k-tabela__num");
    fireEvent.click(screen.getByRole("button", { name: "Valor" }));
    expect(valor.getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(screen.getByRole("button", { name: "Valor" }));
    expect(valor.getAttribute("aria-sort")).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "Obra" }));
    expect(obra.getAttribute("aria-sort")).toBe("ascending");
  });
});

describe("useDeslize", () => {
  const ITENS = ["a", "b", "c"];
  function Lista({ ordem }: { ordem: string }) {
    const ref = useDeslize(ordem);
    const linhas = ordem === "inversa" ? [...ITENS].reverse() : ITENS;
    return <table ref={ref}><tbody>{linhas.map(x => <tr key={x} className="k-tabela__linha" data-deslize={x}><td><button type="button">{x}</button></td></tr>)}</tbody></table>;
  }
  // jsdom nao mede: cada linha "mede" pela posicao dela no tbody (40 px por linha)
  function medir() {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const i = this.tagName === "TR" ? [...(this.parentElement?.children ?? [])].indexOf(this) : 0;
      return { top: i * 40, bottom: i * 40 + 40, left: 0, right: 0, width: 0, height: 40, x: 0, y: i * 40, toJSON: () => ({}) } as DOMRect;
    });
  }
  function movimento(reduzido: boolean) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: reduzido }) as unknown as typeof window.matchMedia;
  }

  it("as linhas deslizam da posição antiga para a nova, e a linha tocada fica marcada", () => {
    medir(); movimento(false);
    const animate = vi.fn();
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    const { rerender, container } = render(<Lista ordem="padrao" />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "a" }));
    rerender(<Lista ordem="inversa" />);
    // "a" saiu de 0 para 80, "c" de 80 para 0; "b" ficou
    expect(animate).toHaveBeenCalledTimes(2);
    expect(animate.mock.calls[0][0][0]).toEqual({ transform: "translateY(80px)" });
    expect(container.querySelector('[data-deslize="a"]')?.hasAttribute("data-acompanhada")).toBe(true);
    expect(container.querySelector('[data-deslize="b"]')?.hasAttribute("data-acompanhada")).toBe(false);
  });

  it("com movimento reduzido, a ordem troca sem deslize", () => {
    medir(); movimento(true);
    const animate = vi.fn();
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    const { rerender } = render(<Lista ordem="padrao" />);
    act(() => { rerender(<Lista ordem="inversa" />); });
    expect(animate).not.toHaveBeenCalled();
  });
});
