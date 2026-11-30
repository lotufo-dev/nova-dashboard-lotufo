import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { caminhoDoArco, GraficoArco, GraficoArea, GraficoBarras, milhoes, quebrar, tetoDoEixo } from "./GraficosTa";

afterEach(() => { cleanup(); window.innerWidth = 1024; });

const MESES = Array.from({ length: 12 }, (_, i) => ({ competencia: `${i < 2 ? 2025 : 2026}-${String((i + 10) % 12 + 1).padStart(2, "0")}`,
  medidoCentavos: (i + 4) * 100_000_000, protocoladoCentavos: (i + 3) * 100_000_000 }));
const limpo = (t: string | null | undefined) => (t ?? "").replace(/\s/g, " ");

describe("tetoDoEixo", () => {
  it("é o menor teto redondo, em intervalos iguais, acima do maior valor", () => {
    expect(tetoDoEixo(421_030_000, 4)).toBe(460_000_000);      // 4,21 mi: passo de 1,15 mi (o teto do protótipo)
    expect(tetoDoEixo(930_000_000, 5)).toBe(1_000_000_000);    // 9,3 mi em 5 intervalos: passo de 2 mi
    expect(tetoDoEixo(1_000_000_000, 5)).toBe(1_000_000_000);  // o valor redondo nao sobe
    expect(tetoDoEixo(1_100_000_000, 5)).toBeGreaterThan(1_100_000_000);
  });
  it("sem valor positivo vale um por intervalo", () => {
    expect(tetoDoEixo(0, 4)).toBe(4);
    expect(tetoDoEixo(-5, 5)).toBe(5);
  });
  it("nunca fica abaixo do maior nem passa do dobro dele", () => {
    for (const v of [1, 7, 99, 1234, 56_789, 4_210_300, 987_654_321]) {
      const t = tetoDoEixo(v, 4);
      expect(t).toBeGreaterThanOrEqual(v);
      expect(t).toBeLessThan(v * 2);
    }
  });
});

describe("caminhoDoArco", () => {
  it("a trilha vai da esquerda à direita por cima, com raio constante", () => {
    expect(caminhoDoArco(100, 100, 50, 1)).toBe("M 50 100 A 50 50 0 0 1 150 100");
  });
  it("114 graus de 180 terminam no ponto do protótipo medido (raio 138,5, centro 165 x 164; ele arredondava o ângulo)", () => {
    const partes = caminhoDoArco(165, 164, 138.5, 114 / 180).split(" ").map(Number);
    expect(partes[9]).toBeCloseTo(221.33, 0);
    expect(partes[10]).toBeCloseTo(37.47, 0);
  });
  it("metade da volta termina no topo", () => {
    const partes = caminhoDoArco(100, 100, 50, 0.5).split(" ").map(Number);
    expect(partes[9]).toBeCloseTo(100, 6);
    expect(partes[10]).toBeCloseTo(50, 6);
  });
});

describe("milhoes e quebrar", () => {
  it("escreve milhões com duas casas, com e sem R$", () => {
    expect(limpo(milhoes(421_030_000, { rs: true }))).toBe("R$ 4,21 mi");
    expect(limpo(milhoes(47_800_000))).toBe("0,48 mi");
  });
  it("abaixo de R$ 10.000 vale o valor inteiro em reais, e nunca sai zero negativo", () => {
    expect(limpo(milhoes(300_000, { rs: true }))).toBe("R$ 3.000,00");
    expect(limpo(milhoes(499))).toBe("R$ 4,99");
    expect(limpo(milhoes(0, { rs: true }))).toBe("R$ 0,00");
    expect(limpo(milhoes(-0))).toBe("R$ 0,00");
    expect(limpo(milhoes(-1))).toBe("−R$ 0,01");
    expect(limpo(milhoes(-999_999))).toBe("−R$ 9.999,99");
    expect(limpo(milhoes(1_000_000))).toBe("0,01 mi");
    expect(limpo(milhoes(-1_000_000, { rs: true }))).toBe("R$ -0,01 mi");
  });
  it("quebra o nome por palavra e parte a palavra que não cabe", () => {
    expect(quebrar("Prefeitura de Exemplo", 14)).toEqual(["Prefeitura de", "Exemplo"]);
    expect(quebrar("Intermunicipalidade", 8)).toEqual(["Intermun", "icipalid", "ade"]);
    expect(quebrar("DNIT", 10)).toEqual(["DNIT"]);
  });
});

describe("GraficoBarras", () => {
  const barras = [{ rotulo: "SINFRA", centavos: 421_030_000, porMil: 500 }, { rotulo: "MT-PAR", centavos: 186_390_000, porMil: 222 },
    { rotulo: "Outros", centavos: 0, porMil: 0 }];
  it("desenha uma barra por valor positivo e um rótulo por barra, com o eixo calculado", () => {
    const { container } = render(<GraficoBarras barras={barras} titulo="Medido" />);
    expect(container.querySelectorAll("rect.ta-g-barra").length).toBe(2);
    expect(container.querySelectorAll(".ta-g-rotulo").length).toBe(3);
    expect(container.querySelectorAll("line.ta-g-grade").length).toBe(5);          // quatro intervalos
    const alturas = [...container.querySelectorAll("rect.ta-g-barra")].map(r => Number(r.getAttribute("height")));
    expect(alturas[0]).toBeCloseTo(133.3 * 421_030_000 / 460_000_000, 3);          // teto 4,6 mi
    expect(alturas[0]).toBeGreaterThan(alturas[1]);
  });
  it("a barra tem canto de 8 px e as cores vêm de classe, não de literal", () => {
    const { container } = render(<GraficoBarras barras={barras} titulo="Medido" />);
    const r = container.querySelector("rect.ta-g-barra");
    expect(r?.getAttribute("rx")).toBe("8");
    expect(r?.getAttribute("fill")).toMatch(/^url\(#barra[^:]+\)$/);
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i.source.length ? /rgba?\(|="#[0-9a-f]{3,6}"/i : /x/);
  });
  it("no celular o rótulo perde o R$", () => {
    window.innerWidth = 390;
    const { container } = render(<GraficoBarras barras={barras} titulo="Medido" />);
    expect([...container.querySelectorAll(".ta-g-rotulo")].map(t => limpo(t.textContent))).toEqual(["4,21 mi", "1,86 mi", "R$ 0,00"]);
  });
  it("a dica mostra o valor inteiro e a participação; sai ao tirar o mouse", () => {
    const { container } = render(<GraficoBarras barras={barras} titulo="Medido" />);
    const alvo = container.querySelectorAll("rect.ta-g-alvo")[1];
    fireEvent.mouseMove(alvo, { clientY: 80 });
    expect(limpo(container.querySelector(".ta-dica")?.textContent)).toBe("Medido: R$ 1.863.900,00 · 22,2%");
    fireEvent.mouseLeave(alvo);
    expect(container.querySelector(".ta-dica")).toBeNull();
  });
  it("dois contratantes de mesmo nome não repetem a chave da tabela para leitor de tela", () => {
    const erros: unknown[][] = [];
    const espia = vi.spyOn(console, "error").mockImplementation((...a) => { erros.push(a); });
    const { container } = render(<GraficoBarras titulo="Medido" barras={[{ rotulo: "Autarquia", centavos: 100, porMil: 500 },
      { rotulo: "Autarquia", centavos: 100, porMil: 500 }]} />);
    espia.mockRestore();
    expect(container.querySelectorAll("tbody tr").length).toBe(2);
    expect(erros.filter(a => String(a[0]).includes("same key")).length).toBe(0);
  });
  it("sem participação, a dica traz só o valor; o gráfico tem role img e tabela com todos os valores", () => {
    const { container } = render(<GraficoBarras barras={[{ rotulo: "SINFRA", centavos: 100, porMil: null }]} titulo="Medido" />);
    fireEvent.click(container.querySelector("rect.ta-g-alvo") as Element);
    expect(limpo(container.querySelector(".ta-dica")?.textContent)).toBe("Medido: R$ 1,00");
    expect(container.querySelector("svg")?.getAttribute("role")).toBe("img");
    expect(container.querySelectorAll("tbody tr").length).toBe(1);
  });
});

describe("GraficoArco", () => {
  it("mostra o percentual com uma casa e resume no aria-label", () => {
    const { container } = render(<GraficoArco porMil={636} protocoladas={14} ativas={22} />);
    expect(container.querySelector(".ta-g-valor")?.textContent).toBe("63,6%");
    expect(container.querySelector("svg")?.getAttribute("aria-label")).toBe("63,6% das obras ativas: 14 de 22");
    expect(container.querySelectorAll("path").length).toBe(2);
    expect(container.querySelector("path.ta-g-arco")?.getAttribute("stroke")).toMatch(/^url\(#arco/);
  });
  it("o arco termina no grau inteiro, como o protótipo, e o texto continua com o percentual exato", () => {
    const { container } = render(<GraficoArco porMil={636} protocoladas={14} ativas={22} />);
    const d = container.querySelector("path.ta-g-arco")?.getAttribute("d") ?? "";
    expect(d).toBe(caminhoDoArco(300, 165, 138.5, 114 / 180));
    expect(container.querySelector(".ta-g-valor")?.textContent).toBe("63,6%");
  });
  it("0% desenha só a trilha", () => {
    const { container } = render(<GraficoArco porMil={0} protocoladas={0} ativas={22} />);
    expect(container.querySelectorAll("path").length).toBe(1);
    expect(container.querySelector(".ta-g-valor")?.textContent).toBe("0,0%");
  });
});

describe("GraficoArea", () => {
  const cheio = { medido: true, protocolado: true };
  it("desenha as duas séries, 12 pontos por linha, grade de cinco intervalos e rótulos dos 12 meses", () => {
    const { container } = render(<GraficoArea meses={MESES} visiveis={cheio} />);
    expect(container.querySelectorAll("path.ta-g-linha").length).toBe(2);
    expect(container.querySelector("path.ta-g-linha--medido")?.getAttribute("d")?.split("L").length).toBe(12);
    expect(container.querySelectorAll("line.ta-g-grade").length).toBe(6);
    expect([...container.querySelectorAll("text.ta-g-eixo")].slice(6).map(t => t.textContent))
      .toEqual(["Nov", "Dez", "Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out"]);
  });
  it("tirar uma série tira a linha e a área dela e deixa o eixo como estava", () => {
    const a = render(<GraficoArea meses={MESES} visiveis={cheio} />);
    const eixo = [...a.container.querySelectorAll("text.ta-g-eixo")].slice(0, 6).map(t => t.textContent);
    a.unmount();
    const { container } = render(<GraficoArea meses={MESES} visiveis={{ medido: false, protocolado: true }} />);
    expect(container.querySelectorAll("path.ta-g-linha").length).toBe(1);
    expect(container.querySelectorAll("path.ta-g-linha--protocolado").length).toBe(1);
    expect(container.querySelectorAll("path.ta-g-area").length).toBe(1);
    expect([...container.querySelectorAll("text.ta-g-eixo")].slice(0, 6).map(t => t.textContent)).toEqual(eixo);
  });
  it("no celular o eixo mostra um mês sim, outro não, terminando na última competência", () => {
    window.innerWidth = 390;
    const { container } = render(<GraficoArea meses={MESES} visiveis={cheio} />);
    expect([...container.querySelectorAll("text.ta-g-eixo")].slice(6).map(t => t.textContent)).toEqual(["Dez", "Fev", "Abr", "Jun", "Ago", "Out"]);
  });
  it("a dica lista o mês e cada série visível; a guia aparece com ela", () => {
    const { container } = render(<GraficoArea meses={MESES} visiveis={cheio} />);
    fireEvent.mouseMove(container.querySelector("rect.ta-g-alvo") as Element, { clientX: 0 });
    expect(limpo(container.querySelector(".ta-dica")?.textContent)).toBe("nov/2025MedidoR$ 4,00 miProtocoladoR$ 3,00 mi");
    expect(container.querySelector("rect.ta-g-guia")).toBeTruthy();
    expect(container.querySelectorAll("circle.ta-g-marca").length).toBe(2);
  });
  it("a dica vai para a esquerda do ponto quando não cabe à direita, também no meio do gráfico estreito", () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 316 });
    try {
      window.innerWidth = 390;
      const { container } = render(<GraficoArea meses={MESES} visiveis={cheio} />);
      const alvo = container.querySelector("rect.ta-g-alvo") as Element;
      fireEvent.mouseMove(alvo, { clientX: 0 });
      expect(container.querySelector(".ta-dica--esquerda")).toBeNull();
      fireEvent.mouseMove(alvo, { clientX: 134 });         // o sexto mês: 48 + 134 + 12 + 180 passa dos 316
      expect(container.querySelector(".ta-dica--esquerda")).toBeTruthy();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });
  it("tem role img e a tabela escondida com o valor inteiro de todas as competências", () => {
    const { container } = render(<GraficoArea meses={MESES} visiveis={{ medido: false, protocolado: true }} />);
    expect(container.querySelector("svg")?.getAttribute("role")).toBe("img");
    const linhas = [...container.querySelectorAll("tbody tr")].map(l => limpo(l.textContent));
    expect(linhas.length).toBe(12);
    expect(linhas[0]).toBe("11/2025R$ 4.000.000,00R$ 3.000.000,00");
  });
});
