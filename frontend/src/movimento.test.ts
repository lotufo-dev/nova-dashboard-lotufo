/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// #1005: tempo e curva de movimento moram so' nas variaveis de tokens.css (--duracao-*, --curva-*), e a regra de
// quando animar esta' em .claude/rules/frontend.md, secao "Movimento". Este teste barra, em src/**/*.css:
// - duracao escrita na transicao ou na animacao (".12s", "200ms"); "0s" passa, porque e' o truque de atraso sem movimento;
// - curva escrita (ease, ease-in, ease-out, ease-in-out, cubic-bezier); "linear" passa, so' para o giro continuo e o degrau;
// - transicao de propriedade que faz a tela recalcular (largura, altura, margem, posicao), fora das excecoes abaixo.
// O leitor e' por declaracao, depois de tirar comentarios e os blocos :root (onde o literal e' o lugar certo).

const SRC = join(process.cwd(), "src");

type Achado = { arquivo: string; linha: number; tipo: "duracao" | "curva" | "propriedade"; trecho: string };

// O que pode transitar sem recalcular a tela: posicao e escala (transform, e translate/rotate/scale soltos), opacidade, desfoque (filter) e pintura.
const PROPRIEDADES_LEVES = new Set(["transform", "translate", "rotate", "scale", "opacity", "filter", "backdrop-filter", "color", "background",
  "background-color", "border-color", "outline-color", "box-shadow", "visibility", "fill", "stroke", "all"]);

// Excecoes: arquivo + propriedade + motivo. Cada uma precisa continuar achando o que desculpa. As duas do menu do kit
// (largura da gaveta e margem da pagina) sairam no item 8 da #1004: o recolher troca a largura na hora e so' o conteudo
// do menu anima, por transform e opacity.
export const EXCECOES: { arquivo: string; propriedade: string; motivo: string }[] = [
  { arquivo: "kit.css", propriedade: "block-size", motivo: "o bloco que abre crescendo do proprio lugar (#1009): crescer e' mudar de altura; so' o <details>, raro de usar" },
];

const DURACAO = /(?<![\w-])(\d*\.?\d+)(m?s)\b/g;
const CURVA = /(?<![\w-])(?:ease(?:-in-out|-in|-out)?|cubic-bezier\()/;

const linhaDe = (texto: string, i: number) => texto.slice(0, i).split("\n").length;
const apagar = (s: string) => s.replace(/[^\n]/g, " ");

/** Separa uma lista de CSS pelas virgulas de fora dos parenteses. */
function partes(valor: string): string[] {
  const out: string[] = [];
  let nivel = 0, ini = 0;
  for (let i = 0; i < valor.length; i++) {
    const c = valor[i];
    if (c === "(") nivel++;
    else if (c === ")") nivel--;
    else if (c === "," && nivel === 0) { out.push(valor.slice(ini, i)); ini = i + 1; }
  }
  out.push(valor.slice(ini));
  return out.map(p => p.trim()).filter(Boolean);
}

export function achadosMovimento(arquivo: string, fonte: string): Achado[] {
  const css = fonte.replace(/\/\*[\s\S]*?\*\//g, apagar).replace(/(^|\n)\s*:root\s*\{[^}]*\}/g, apagar);
  const achados: Achado[] = [];
  const decl = /(?<![\w-])(transition|animation|transition-duration|transition-timing-function|animation-duration|animation-timing-function|transition-property)\s*:\s*([^;}]*)/g;
  for (const m of css.matchAll(decl)) {
    const prop = m[1];
    const valor = m[2].replace(/!important/, "").trim();
    const linha = linhaDe(css, m.index ?? 0);
    if (/^(?:none|inherit|initial|unset)$/.test(valor)) continue;
    // a duracao .01ms do bloco de menos movimento e' o "acabar ja'", nao um tempo
    const duracoes = [...valor.replace(/var\([^)]*\)/g, "").matchAll(DURACAO)].filter(d => Number(d[1]) !== 0 && valor !== ".01ms");
    if (duracoes.length) achados.push({ arquivo, linha, tipo: "duracao", trecho: m[0].trim() });
    if (CURVA.test(valor.replace(/var\([^)]*\)/g, ""))) achados.push({ arquivo, linha, tipo: "curva", trecho: m[0].trim() });
    if (prop === "transition" || prop === "transition-property") {
      for (const p of partes(valor)) {
        const nome = p.split(/\s+/)[0];
        if (prop === "transition" && /^(?:var\(|\d)/.test(nome)) continue; // sem nome: vale para "all"
        if (!PROPRIEDADES_LEVES.has(nome)) achados.push({ arquivo, linha, tipo: "propriedade", trecho: nome });
      }
    }
  }
  return achados;
}

function arquivos(): string[] {
  return (readdirSync(SRC, { recursive: true, encoding: "utf8" }) as string[]).filter(f => f.endsWith(".css"));
}

function todos(): Achado[] {
  return arquivos().flatMap(f => achadosMovimento(f, readFileSync(join(SRC, f), "utf8")));
}

const nomeBase = (f: string) => f.split(/[\\/]/).pop() ?? f;
const desculpado = (a: Achado) => a.tipo === "propriedade"
  && EXCECOES.some(e => e.arquivo === nomeBase(a.arquivo) && e.propriedade === a.trecho);

function raiz(): string {
  const tokens = readFileSync(join(SRC, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...tokens.matchAll(/(?:^|\n):root\s*\{([^}]*)\}/g)].map(m => m[1]).join("\n");
}

describe("movimento por variavel (#1005)", () => {
  it("nenhuma transicao ou animacao com tempo, curva ou propriedade fora da base", () => {
    expect(todos().filter(a => !desculpado(a))).toEqual([]);
  });

  it("cada excecao ainda desculpa algum achado (a lista nao guarda sobra)", () => {
    const achados = todos();
    for (const e of EXCECOES) {
      expect(achados.some(a => a.tipo === "propriedade" && nomeBase(a.arquivo) === e.arquivo && a.trecho === e.propriedade),
        `${e.arquivo}: ${e.propriedade}`).toBe(true);
    }
  });

  it("o leitor acha tempo, curva e propriedade pesada (o teste falha de verdade)", () => {
    const tipos = achadosMovimento("x.css", ".a { transition: height .2s ease; }\n.b { animation: x 200ms cubic-bezier(0,0,1,1); }")
      .map(a => a.tipo);
    expect(tipos).toEqual(["duracao", "curva", "propriedade", "duracao", "curva"]);
    expect(achadosMovimento("x.css", ".a { transition: opacity var(--duracao-curta) var(--curva-entrar), visibility 0s linear var(--duracao-media); }"))
      .toEqual([]);
    expect(achadosMovimento("x.css", ":root { --d: 150ms; --c: ease; }\n/* transition: width 1s ease */")).toEqual([]);
  });

  it("as duracoes e as curvas tem nome em tokens.css, e a resposta ao clique fica em ate' 40 ms", () => {
    const r = raiz();
    for (const nome of ["--duracao-imediata", "--duracao-curta", "--duracao-media", "--duracao-longa",
      "--curva-entrar", "--curva-sair", "--curva-mover"]) {
      expect(r, nome).toMatch(new RegExp(`${nome}\\s*:`));
    }
    const imediata = /--duracao-imediata\s*:\s*(\d+)ms/.exec(r);
    expect(Number(imediata?.[1])).toBeLessThanOrEqual(40);
    const tempo = (n: string) => Number(new RegExp(`${n}\\s*:\\s*(\\d+)ms`).exec(r)?.[1]);
    expect(tempo("--duracao-imediata")).toBeLessThan(tempo("--duracao-curta"));
    expect(tempo("--duracao-curta")).toBeLessThan(tempo("--duracao-media"));
    expect(tempo("--duracao-media")).toBeLessThan(tempo("--duracao-longa"));
  });

  it("o bloco que abre crescendo segue o video 2: ~680 ms, devagar no comeco e no fim (decisao do dono, 16/12/2026)", () => {
    const r = raiz();
    expect(Number(/--duracao-crescer\s*:\s*(\d+)ms/.exec(r)?.[1])).toBe(680);
    expect(r).toMatch(/--curva-crescer\s*:\s*cubic-bezier\(\.45, 0, \.55, 1\)/);
    const kit = readFileSync(join(SRC, "kit.css"), "utf8");
    expect(kit).toMatch(/details::details-content \{[^}]*block-size var\(--duracao-crescer\) var\(--curva-crescer\)/);
  });

  it("com menos movimento, as duracoes vao a zero e as animacoes param em todo o sistema", () => {
    const tokens = readFileSync(join(SRC, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const blocos = [...tokens.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)].map(m => m[1]).join("\n");
    for (const nome of ["--duracao-imediata", "--duracao-curta", "--duracao-media", "--duracao-longa", "--duracao-crescer"]) {
      expect(blocos, nome).toMatch(new RegExp(`${nome}\\s*:\\s*0ms`));
    }
    expect(blocos).toMatch(/\*, \*::before, \*::after \{ transition-duration: \.01ms !important;/);
    expect(blocos).toMatch(/\*:not\(\.k-girador\), \*::before, \*::after \{ animation: none !important; \}/);
  });
});
