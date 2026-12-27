/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { estiloPronto } from "./abertura";
import { Girador } from "./iconesKit";
import { Abrindo } from "./Login";

// A abertura da pagina: o index.html desenha o girador antes de o JS e a folha de estilo chegarem, entao escreve os valores do kit por
// extenso; aqui eles sao conferidos com os do kit, para um nao mudar sem o outro.

const ler = (nome: string) => readFileSync(join(process.cwd(), nome), "utf8");
const pagina = new DOMParser().parseFromString(ler("index.html"), "text/html");
const estilo = pagina.querySelector("style")!.textContent!;
const kit = ler("src/kit.css");
const valor = (nome: string) => new RegExp(`${nome}:\\s*([^;]+);`).exec(kit)![1];

afterEach(() => { cleanup(); vi.useRealTimers(); document.head.innerHTML = ""; document.body.innerHTML = ""; });

describe("o girador do index.html e' o do kit", () => {
  it("o mesmo desenho, no lugar em que o React monta a tela", () => {
    const { container } = render(<Girador />);
    const abertura = pagina.querySelector("#root > .abertura[role=status]")!;
    expect(abertura.querySelector("svg path")!.getAttribute("d")).toBe(container.querySelector("path")!.getAttribute("d"));
    expect(abertura.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 24 24");
  });

  it("a mesma cor, tamanho, traço e volta, também com menos movimento", () => {
    // o traço que vale e' o da ultima regra do kit (.k-icone vem depois de .k-girador, com a mesma forca)
    const traco = [...kit.matchAll(/^\.k-(?:icone|girador) \{[^}]*stroke-width: ([\d.]+)/gm)].at(-1)![1];
    const lado = /\.k-icone--24 \{ width: (\d+px)/.exec(kit)![1];
    expect(estilo).toContain(`stroke: ${valor("--ta-marca")}; stroke-width: ${traco};`);
    expect(estilo).toContain(`width: ${lado}; height: ${lado};`);
    expect(estilo).toContain(`abertura-girar ${valor("--k-duracao-giro")} linear infinite`);
    expect(estilo).toMatch(new RegExp(`prefers-reduced-motion: reduce\\) \\{ \\.abertura svg \\{ animation-duration: ${valor("--k-duracao-giro-lento")},`));
    expect(estilo).toContain(`background: ${valor("--ta-branco")};`);
  });

  it("em branco no primeiro segundo", () => {
    expect(estilo).toMatch(/abertura-esperar 0s linear 1s both/);
    expect(estilo).toMatch(/@keyframes abertura-esperar \{ from \{ visibility: hidden; \} to \{ visibility: visible; \} \}/);
  });

  it("a letra das telas é pedida já na página inicial", () => {
    const letra = /url\("([^"]+)"\)/.exec(ler("src/ta-tokens.css"))![1];
    const pedido = pagina.querySelector('link[rel="preload"][as="font"]')!;
    expect(pedido.getAttribute("href")).toBe(letra);
    expect(pedido.hasAttribute("crossorigin")).toBe(true);      // sem ele o navegador baixa a letra duas vezes
  });
});

describe("Abrindo continua a conta do index.html", () => {
  /** O index.html na tela ha' `ms`: o jsdom nao anima, entao a animacao do girador dele e' de mentira. */
  const paginaHa = (ms: number) => {
    document.body.innerHTML = '<div class="abertura"><svg></svg></div>';
    document.querySelector("svg")!.getAnimations = () => [{ currentTime: ms }] as unknown as Animation[];
  };
  const girador = () => screen.getByRole("status", { name: "Conferindo a sessão" }).querySelector("svg.k-girador");

  it("o segundo em branco não recomeça quando o React chega", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    paginaHa(600);
    render(<Abrindo />);
    expect(girador()).toBeNull();
    act(() => { vi.advanceTimersByTime(399); });
    expect(girador()).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(girador()).not.toBeNull();
  });

  it("o girador que já girava não some nem volta ao começo da volta", () => {
    paginaHa(1_250);
    const giro = { currentTime: 0 };
    SVGElement.prototype.getAnimations = () => [giro] as unknown as Animation[];
    try {
      render(<Abrindo />);
      expect(girador()).not.toBeNull();
      expect(giro.currentTime).toBe(1_250);
    } finally { Reflect.deleteProperty(SVGElement.prototype, "getAnimations"); }
  });
});

describe("a tela espera a folha de estilo", () => {
  const pronta = async () => { let foi = false; void estiloPronto().then(() => { foi = true; }); await Promise.resolve(); return () => foi; };

  it("desenha quando a folha passa a valer, ou se ela não chegar", async () => {
    for (const fim of ["load", "error"]) {
      document.head.innerHTML = '<link rel="stylesheet" media="print" data-entrada>';
      const foi = await pronta();
      expect(foi()).toBe(false);
      document.querySelector("link")!.dispatchEvent(new Event(fim));
      await Promise.resolve();
      expect(foi(), fim).toBe(true);
    }
  });

  it("a folha de impressão de outro programa (um complemento do navegador) não segura a tela", async () => {
    const deFora = '<link rel="stylesheet" media="print" href="data:text/css,">';
    document.head.innerHTML = `${deFora}<link rel="stylesheet" media="print" data-entrada>`;
    const foi = await pronta();
    document.querySelector("link[data-entrada]")!.dispatchEvent(new Event("load"));
    await Promise.resolve();
    expect(foi()).toBe(true);
    document.head.innerHTML = `${deFora}<link rel="stylesheet" media="all" data-entrada>`;
    expect((await pronta())()).toBe(true);
  });

  it("não espera a folha que já vale (nem no servidor de desenvolvimento, que não tem folha)", async () => {
    document.head.innerHTML = '<link rel="stylesheet" media="all" data-entrada>';
    expect((await pronta())()).toBe(true);
    document.head.innerHTML = "";
    expect((await pronta())()).toBe(true);
  });
});
