/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

// #720: botao, campo, link, tabela e painel sao as pecas da fundacao, escritas uma vez em tokens.css sobre o proprio
// elemento. O jsdom nao aplica CSS: aqui as regras de cada peca e de cada estado (foco, desabilitado, erro).
const ler = (nome: string) => readFileSync(join(process.cwd(), "src", nome), "utf8");
const tokensCss = ler("tokens.css");
// tudo depois dos blocos de variaveis: as regras das pecas
const regras = tokensCss.slice(tokensCss.lastIndexOf("\n:root {")).replace(/^[^}]*\}/, "");
// fora das pecas do kit (moldura de 03/12/2026): o botao e o campo da fundacao valem para o elemento sem classe `k-`
const KIT = ':where(:not([class^="k-"], [class*=" k-"]))';
const regra = (seletor: string) =>
  new RegExp(`(?:^|\\n)${seletor.replace(/[.[\]()"=*+:^-]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(regras)?.[1] ?? "";

describe("botão", () => {
  afterEach(cleanup);

  it("o principal é tinta cheia e o secundário leva a borda grossa de tinta; o laranja não indica ação", () => {
    expect(regra(".btn--primario")).toMatch(/background:\s*var\(--cor-tinta\);\s*border-color:\s*var\(--cor-tinta\);\s*color:\s*var\(--cor-papel\)/);
    expect(regra(`button${KIT}, .btn`)).toMatch(/border:\s*var\(--borda-painel\)/);
    expect(regra(`button${KIT}, .btn`)).toMatch(/height:\s*var\(--alvo-minimo\)/);
    // o laranja da marca nao pinta regra nenhuma das folhas antigas (o menu antigo, que o usava no item ativo, saiu
    // com a moldura do kit)
    const comMarca = [...regras.matchAll(/([^{}]+)\{[^}]*var\(--cor-marca\)[^}]*\}/g)].map(m => m[1].trim());
    expect(comMarca).toEqual([]);
    for (const f of ["index.css", "passos.css", "notas.css", "documentos.css"])
      expect(ler(f), f).not.toContain("--cor-marca");
  });

  it("desabilitado: sai a tinta, fica o papel escuro com o texto apagado, também no principal e no destrutivo", () => {
    render(<>
      <button type="button" className="btn btn--primario" disabled>Enviar ao faturamento</button>
      <button type="button" className="btn">Cancelar</button>
    </>);
    expect((screen.getByRole("button", { name: "Enviar ao faturamento" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(false);
    const apagado = /background:\s*var\(--cor-papel-escuro\);\s*border-color:\s*var\(--cor-papel-escuro\)/;
    expect(regra(':where(button:not([class^="k-"], [class*=" k-"]), .btn):disabled')).toMatch(apagado);
    expect(regra(`button${KIT}:disabled, .btn:disabled`)).toMatch(/color:\s*var\(--cor-texto-terciario\);\s*cursor:\s*not-allowed/);
    expect(regra(".btn--primario:disabled, .btn--destrutivo:disabled")).toMatch(apagado);
    expect(regra(".btn--primario:disabled, .btn--destrutivo:disabled")).toMatch(/color:\s*var\(--cor-texto-terciario\)/);
    // o passar o mouse nao reacende o botao desligado
    expect(regras).toMatch(/\.btn--primario:hover:not\(:disabled\)/);
    expect(regras).not.toMatch(/\.btn--primario:hover\s*\{/);
  });
});

describe("campo, foco e link", () => {
  it("campo: borda fina de controle na altura do alvo mínimo, com os estados de erro e desabilitado", () => {
    expect(regra(`input${KIT}, select${KIT}, textarea${KIT}`)).toMatch(/height:\s*var\(--alvo-minimo\)/);
    expect(regra(`input${KIT}, select${KIT}, textarea${KIT}`)).toMatch(/border:\s*var\(--borda-campo\)/);
    expect(regra('input[aria-invalid="true"], select[aria-invalid="true"], textarea[aria-invalid="true"]')).toMatch(/border:\s*var\(--borda-erro\)/);
    expect(regra(":where(input, select, textarea):disabled")).toMatch(/background:\s*var\(--cor-papel-sombreado\)[^}]*cursor:\s*not-allowed/);
  });

  it("foco: o mesmo contorno de tinta em link, botão e campo; dentro do menu escuro, o da marca", () => {
    const foco = regra(":where(a, button, input, select, textarea, summary, [tabindex]):focus-visible");
    expect(foco).toMatch(/outline:\s*var\(--largura-foco\) solid var\(--cor-foco\)/);
    expect(foco).toMatch(/outline-offset:\s*var\(--afastamento-foco\)/);
    expect(regra(".menu :focus-visible")).toMatch(/outline:\s*var\(--largura-foco\) solid var\(--cor-menu-foco\)/);
  });

  it("link: a cor do texto em volta, sublinhado; o link de componente (.link) é a mesma peça", () => {
    expect(regra("a")).toMatch(/color:\s*inherit;\s*text-underline-offset:\s*var\(--afastamento-sublinhado\)/);
    expect(regra("a")).not.toMatch(/text-decoration:\s*none/);
    expect(regra("a:hover")).toMatch(/text-decoration-thickness:\s*var\(--borda-grossa\)/);
    const link = /(?:^|\n)\.link\s*\{([^}]*)\}/.exec(ler("index.css"))?.[1] ?? "";
    expect(link).toMatch(/text-decoration:\s*underline/);
  });
});

describe("tabela, painel e variáveis", () => {
  it("tabela: cabeçalho sobre a régua de tinta, linhas separadas por fio, sem zebra", () => {
    expect(regra(".tabela thead th")).toMatch(/border-bottom:\s*var\(--regua-secao\)/);
    expect(regra(".tabela tbody td")).toMatch(/border-bottom:\s*var\(--borda-linha\)/);
    expect(regra(".tabela tfoot td, .tabela tfoot th")).toMatch(/border-top:\s*var\(--regua-secao\)/);
    expect(regras).not.toMatch(/tr\.par\b/);
  });

  it("painel: borda grossa de tinta e sombra dura; o título fica dentro, sem régua", () => {
    expect(regra(".cartao")).toMatch(/border:\s*var\(--borda-painel\)/);
    expect(regra(".cartao")).toMatch(/box-shadow:\s*var\(--sombra-painel\)/);
    expect(regra(".cartao__cabeca")).not.toMatch(/border/);
  });

  it("o selo dentro de um título mantém a letra do texto", () => {
    for (const peca of [".selo", ".contador"]) {
      expect(regra(peca), peca).toMatch(/font-family:\s*var\(--fonte-texto\);\s*font-stretch:\s*var\(--largura-texto\);\s*text-transform:\s*none;\s*letter-spacing:\s*normal/);
    }
  });

  it("as sobras da etapa anterior saíram: misturas de contorno, medidas do trilho e a largura antiga da página", () => {
    for (const nome of ["--acao-forte", "--acao-linha", "--atencao-linha", "--ok-linha", "--trilho", "--conteudo"])
      expect(tokensCss, nome).not.toMatch(new RegExp(`${nome}\\b`));
    expect(tokensCss).not.toMatch(/color-mix\([^)]*situacao/);
    // o menu aberto tem a medida da fundacao; o recolhido e' derivada desta etapa
    expect(tokensCss).toMatch(/--largura-menu:\s*232px/);
    expect(tokensCss).toMatch(/--largura-menu-recolhido:\s*64px/);
    expect(regra(".pagina")).toMatch(/max-width:\s*var\(--pagina-largura-max\)/);
  });
});

// Identidade TA (docs/adr/0019): a camada nova mora em ta-tokens.css e nas folhas `ta-*.css`, sob a raiz `.ta`. As regras
// da fundacao antiga acima seguem como estao; aqui o que a TA impoe de si.
const folhasTa = readdirSync(join(process.cwd(), "src")).filter(f => /^ta-.*\.css$/.test(f) && f !== "ta-tokens.css");
const regrasTa = folhasTa.map(ler).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
const blocosTa = [...regrasTa.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(m => ({ seletor: m[1].trim(), corpo: m[2] }));

describe("identidade TA", () => {
  it("as variáveis da TA ficam fora de tokens.css, que não ganha outro :root (o recorte das peças depende do último)", () => {
    expect(tokensCss).not.toContain("--ta-");
    // desde a moldura do kit (03/12/2026) o :root das variáveis da TA e do kit é o de kit.css, a folha única
    expect(ler("kit.css")).toMatch(/\n:root\s*\{/);
    expect(ler("ta-tokens.css")).not.toMatch(/\n:root\s*\{/);
  });

  it("o laranja do logo só pinta o L do bloco da marca; o azul é a cor de ação e do item ativo, nunca de situação", () => {
    expect(folhasTa).toContain("ta-casca.css");
    // a marca é a peça do kit (.k-marca, 03/12/2026): só o bloco dela usa o laranja do logo
    expect(blocosTa.filter(b => b.corpo.includes("--ta-logo")).map(b => b.seletor)).toEqual([]);
    const blocosKit = [...ler("kit.css").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .map(m => ({ seletor: m[1].trim(), corpo: m[2] }));
    // a única exceção é o pulso do sino enquanto há notificação não vista (#957, docs/adr/0019)
    expect(blocosKit.filter(b => /var\(--ta-logo\)/.test(b.corpo)).map(b => b.seletor)).toEqual([".k-sino__pulso", ".k-marca__bloco"]);
    for (const b of blocosTa.filter(b => /\.ta-selo/.test(b.seletor))) expect(b.corpo, b.seletor).not.toContain("--ta-marca");
    // a fundação antiga não vaza para as folhas da TA; só a ilha da identidade antiga (`.ta-legado`, #925) volta a ela
    expect(blocosTa.filter(b => b.corpo.includes("--cor-")).map(b => b.seletor)).toEqual([".ta .ta-legado"]);
  });

  it("dentro de .ta cada elemento que tokens.css pinta tem a regra de reposição", () => {
    const seletores = blocosTa.flatMap(b => b.seletor.split(",").map(x => x.trim()));
    // #925: cada reposição vale fora da ilha da identidade antiga (`:not(.ta-legado *)`), com a força de uma classe. O botão,
    // o link e o campo também ficam fora das peças do kit (classe `k-`, 03/12/2026): a reposição deles com estado
    // (`:hover:not(:disabled)`) pesaria mais que a peça e apagaria o desenho dela. Título, parágrafo, tabela e código
    // continuam repostos dentro das peças do kit, para a letra antiga (caixa alta, largura) não vazar nelas.
    const fora = (el: string, resto = "") => `.ta :where(${el}:not(.ta-legado *))${resto}`;
    const foraDoKit = (el: string, resto = "") => `.ta :where(${el}:not(.ta-legado *):not([class^="k-"]):not([class*=" k-"]))${resto}`;
    const FOCO_TA = ".ta :focus-visible:where(:not(.ta-legado *))";
    const repostos = [foraDoKit("button"), foraDoKit("button", ":hover:not(:disabled)"), foraDoKit("button", ":disabled"), foraDoKit("a"),
      foraDoKit("a", ":hover"), fora("h1"), fora("h2"), fora("h3"), fora("p"), fora("table"), fora("code"), foraDoKit("input"),
      foraDoKit("input", ":hover"), foraDoKit("input", ":focus-visible"), FOCO_TA];
    for (const r of repostos) expect(seletores, r).toContain(r);
    // o foco da TA é o contorno azul da marca de ação
    expect(blocosTa.find(b => b.seletor === FOCO_TA)?.corpo).toMatch(/outline:\s*2px solid var\(--ta-marca\)/);
    // O foco da ilha antiga é o da fundação e o de cada página: a TA e o kit a deixam de fora no seletor, e ninguém usa
    // `revert` (que voltaria ao contorno do navegador e apagaria o foco próprio das páginas antigas).
    expect(ler("ta-casca.css")).not.toMatch(/outline:\s*revert/);
    expect(ler("kit.css")).toContain(".k-pagina :focus-visible:where(:not(.ta-legado *)), .k-pagina [data-estado~=\"foco\"] {");
    // e cada elemento da lista é de fato pintado por tokens.css (a reposição não é sobra)
    for (const el of ["button", "a", "h1", "table", "code", "input", "p"])
      expect(regras, el).toMatch(new RegExp(`\\n${el}[,\\s{:]`));
  });
});
